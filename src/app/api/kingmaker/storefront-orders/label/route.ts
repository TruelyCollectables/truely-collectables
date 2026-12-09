import {
  ensureAccountStoreMembership,
  getAuthenticatedAccountFromRequest,
} from "../../../../../lib/kingmaker-local-auth";
import { getD1OrderById, markD1OrderShipped } from "../../../../../lib/d1-orders-server";

export const dynamic = "force-dynamic";

const CARRIER_BY_SERVICE: Record<string, { carrierId: string; carrierName: string }> = {
  usps_ground_advantage: { carrierId: "se-6657211", carrierName: "USPS" },
  usps_priority_mail: { carrierId: "se-6657211", carrierName: "USPS" },
  usps_first_class_mail: { carrierId: "se-6657211", carrierName: "USPS" },
  ups_ground: { carrierId: "se-6657212", carrierName: "UPS" },
};

export async function POST(request: Request) {
  try {
    const account = await getAuthenticatedAccountFromRequest(request);
    if (!account) {
      return Response.json({ ok: false, error: "Seller login is required." }, { status: 401 });
    }
    await ensureAccountStoreMembership({
      accountId: account.id,
      role: "seller",
      status: "active",
    });

    const apiKey = process.env.SHIPSTATION_API_KEY?.trim();
    if (!apiKey) {
      return Response.json({ ok: false, error: "SHIPSTATION_API_KEY is not configured." }, { status: 500 });
    }

    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const orderId = Number(body.orderId);
    const serviceCode = String(body.serviceCode || "usps_ground_advantage").trim();
    const weightOz = Math.max(1, Number(body.weightOz || 4));
    const lengthIn = Math.max(1, Number(body.lengthIn || 7));
    const widthIn = Math.max(1, Number(body.widthIn || 5));
    const heightIn = Math.max(1, Number(body.heightIn || 1));

    if (!orderId) {
      return Response.json({ ok: false, error: "Order ID is required." }, { status: 400 });
    }

    const order = await getD1OrderById(orderId);
    if (!order) {
      return Response.json({ ok: false, error: `Order #${orderId} not found in Cloudflare D1.` }, { status: 404 });
    }
    const addr = order.shipping_address;
    if (!addr?.line1 || !addr?.city || !addr?.state || !addr?.postal_code) {
      return Response.json(
        { ok: false, error: "Order is missing a complete ship-to street address." },
        { status: 400 },
      );
    }

    const carrierInfo = CARRIER_BY_SERVICE[serviceCode] || {
      carrierId: process.env.SHIPSTATION_CARRIER_ID?.trim() || "se-6657211",
      carrierName: "USPS",
    };

    const shipPayload = {
      shipment: {
        carrier_id: carrierInfo.carrierId,
        service_code: serviceCode,
        ship_to: {
          name: addr.name || order.customer_name || "Customer",
          phone: "720-555-0100",
          address_line1: addr.line1,
          address_line2: addr.line2 || "",
          city_locality: addr.city,
          state_province: addr.state,
          postal_code: addr.postal_code,
          country_code: addr.country || "US",
          address_residential_indicator: "yes",
        },
        ship_from: {
          name: process.env.TCOS_SHIP_FROM_NAME?.trim() || "Truely Collectables",
          company_name: process.env.TCOS_SHIP_FROM_COMPANY?.trim() || "Truely Collectables",
          phone: process.env.TCOS_SHIP_FROM_PHONE?.trim() || "720-555-0100",
          address_line1: process.env.TCOS_SHIP_FROM_ADDRESS_LINE1?.trim() || "17606 Peyton Dr",
          city_locality: process.env.TCOS_SHIP_FROM_CITY?.trim() || "Parker",
          state_province: process.env.TCOS_SHIP_FROM_STATE?.trim() || "CO",
          postal_code: process.env.TCOS_SHIP_FROM_POSTAL_CODE?.trim() || "80134",
          country_code: "US",
          address_residential_indicator: "no",
        },
        packages: [
          {
            weight: { value: weightOz, unit: "ounce" },
            dimensions: { unit: "inch", length: lengthIn, width: widthIn, height: heightIn },
          },
        ],
      },
      label_format: "pdf",
      label_layout: "4x6",
    };

    const ssRes = await fetch("https://api.shipstation.com/v2/labels", {
      method: "POST",
      headers: {
        "API-Key": apiKey,
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify(shipPayload),
    });
    const ssData = (await ssRes.json().catch(() => ({}))) as Record<string, any>;
    if (!ssRes.ok || !ssData.tracking_number) {
      const errMsg =
        ssData?.errors?.[0]?.message ||
        ssData?.message ||
        `ShipStation label purchase failed (HTTP ${ssRes.status}).`;
      return Response.json({ ok: false, error: errMsg, details: ssData?.errors || null }, { status: 400 });
    }

    const trackingNumber = String(ssData.tracking_number);
    const labelPdfUrl = String(ssData.label_download?.pdf || ssData.label_download?.href || "");
    const postageAmount = Number(ssData.shipment_cost?.amount || 0);

    const saved = await markD1OrderShipped({
      orderId,
      carrier: carrierInfo.carrierName,
      trackingNumber,
      labelPdfUrl,
      sendEmail: true,
    });

    return Response.json({
      ok: true,
      labelId: ssData.label_id,
      trackingNumber,
      carrier: carrierInfo.carrierName,
      labelPdfUrl,
      postageAmount,
      emailSent: saved.emailSent,
      order: saved.order,
    });
  } catch (error) {
    return Response.json(
      { ok: false, error: error instanceof Error ? error.message : "Could not purchase ShipStation label." },
      { status: 500 },
    );
  }
}
