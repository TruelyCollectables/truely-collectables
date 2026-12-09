import {
  ensureAccountStoreMembership,
  getAuthenticatedAccountFromRequest,
} from "../../../../../lib/kingmaker-local-auth";
import { getD1OrderById, markD1OrderShipped } from "../../../../../lib/d1-orders-server";

export const dynamic = "force-dynamic";

const SERVICE_CONFIG: Record<
  string,
  { carrierId: string; carrierName: string; apiServiceCode: string; packageCode?: string; defaultDims: [number, number, number] }
> = {
  usps_first_class_letter: {
    carrierId: "se-6657211",
    carrierName: "USPS",
    apiServiceCode: "usps_first_class_mail",
    packageCode: "letter",
    defaultDims: [6, 4, 0.25],
  },
  usps_first_class_flat: {
    carrierId: "se-6657211",
    carrierName: "USPS",
    apiServiceCode: "usps_first_class_mail",
    packageCode: "large_envelope_or_flat",
    defaultDims: [9, 6, 0.25],
  },
  usps_first_class_mail: {
    carrierId: "se-6657211",
    carrierName: "USPS",
    apiServiceCode: "usps_first_class_mail",
    packageCode: "letter",
    defaultDims: [6, 4, 0.25],
  },
  usps_ground_advantage: {
    carrierId: "se-6657211",
    carrierName: "USPS",
    apiServiceCode: "usps_ground_advantage",
    packageCode: "package",
    defaultDims: [7, 5, 1],
  },
  usps_priority_mail: {
    carrierId: "se-6657211",
    carrierName: "USPS",
    apiServiceCode: "usps_priority_mail",
    packageCode: "package",
    defaultDims: [7, 5, 1],
  },
  ups_ground: {
    carrierId: "se-6657212",
    carrierName: "UPS",
    apiServiceCode: "ups_ground",
    packageCode: "package",
    defaultDims: [8, 6, 2],
  },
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

    const easyPostKey = process.env.EASYPOST_API_KEY?.trim();
    const shipStationKey = process.env.SHIPSTATION_API_KEY?.trim();
    if (!easyPostKey && !shipStationKey) {
      return Response.json(
        { ok: false, error: "EASYPOST_API_KEY is not configured yet. Paste your EasyPost key to activate 1-click labels." },
        { status: 500 },
      );
    }

    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const orderId = Number(body.orderId);
    const serviceCode = String(body.serviceCode || "usps_first_class_letter").trim();
    const svc = SERVICE_CONFIG[serviceCode] || {
      carrierId: process.env.SHIPSTATION_CARRIER_ID?.trim() || "se-6657211",
      carrierName: "USPS",
      apiServiceCode: serviceCode,
      packageCode: "package",
      defaultDims: [7, 5, 1] as [number, number, number],
    };
    const isLetter = svc.packageCode === "letter" || svc.packageCode === "large_envelope_or_flat";
    const weightOz = Math.max(0.5, Number(body.weightOz || (isLetter ? 1 : 4)));
    const lengthIn = Math.max(0.25, Number(body.lengthIn || svc.defaultDims[0]));
    const widthIn = Math.max(0.25, Number(body.widthIn || svc.defaultDims[1]));
    const heightIn = Math.max(0.1, Number(body.heightIn || svc.defaultDims[2]));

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

    // Primary provider: EasyPost (supports $0.74-$0.78 USPS First Class Letters + Flats + Ground Advantage + Priority + UPS)
    if (easyPostKey) {
      const epAuth = `Basic ${btoa(`${easyPostKey}:`)}`;
      const epParcel =
        svc.packageCode === "letter"
          ? { predefined_package: "Letter", weight: weightOz }
          : svc.packageCode === "large_envelope_or_flat"
            ? { predefined_package: "Flat", weight: weightOz }
            : { length: lengthIn, width: widthIn, height: heightIn, weight: weightOz };

      const createRes = await fetch("https://api.easypost.com/v2/shipments", {
        method: "POST",
        headers: {
          Authorization: epAuth,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          shipment: {
            to_address: {
              name: addr.name || order.customer_name || "Customer",
              street1: addr.line1,
              ...(addr.line2 ? { street2: addr.line2 } : {}),
              city: addr.city,
              state: addr.state,
              zip: addr.postal_code,
              country: addr.country || "US",
              phone: "7205550100",
            },
            from_address: {
              name: process.env.TCOS_SHIP_FROM_NAME?.trim() || "Truely Collectables",
              company: process.env.TCOS_SHIP_FROM_COMPANY?.trim() || "Truely Collectables",
              street1: process.env.TCOS_SHIP_FROM_ADDRESS_LINE1?.trim() || "17606 Peyton Dr",
              city: process.env.TCOS_SHIP_FROM_CITY?.trim() || "Parker",
              state: process.env.TCOS_SHIP_FROM_STATE?.trim() || "CO",
              zip: process.env.TCOS_SHIP_FROM_POSTAL_CODE?.trim() || "80134",
              country: "US",
              phone: process.env.TCOS_SHIP_FROM_PHONE?.trim() || "7205550100",
            },
            parcel: epParcel,
            options: {
              label_format: "PDF",
              label_size: "4x6",
            },
          },
        }),
      });
      const shipment = (await createRes.json().catch(() => ({}))) as Record<string, any>;
      if (!createRes.ok || !shipment.id) {
        const errMsg =
          shipment?.error?.message ||
          shipment?.message ||
          `EasyPost shipment creation failed (HTTP ${createRes.status}).`;
        return Response.json({ ok: false, error: errMsg, details: shipment?.error || null }, { status: 400 });
      }

      const rates = (Array.isArray(shipment.rates) ? shipment.rates : []) as Array<Record<string, any>>;
      const wantCarrier = svc.carrierName.toUpperCase();
      const targetService =
        svc.packageCode === "letter" || svc.packageCode === "large_envelope_or_flat"
          ? "first"
          : serviceCode === "usps_ground_advantage"
            ? "groundadvantage"
            : serviceCode === "usps_priority_mail"
              ? "priority"
              : "ground";

      const matchedRates = rates
        .filter((r) => {
          const c = String(r.carrier || "").toUpperCase();
          const s = String(r.service || "").toLowerCase().replace(/[^a-z]/g, "");
          return c.includes(wantCarrier) && (s === targetService || s.includes(targetService));
        })
        .sort((a, b) => Number(a.rate || 999) - Number(b.rate || 999));

      const chosen = matchedRates[0];
      if (!chosen?.id) {
        const available = rates
          .slice(0, 8)
          .map((r) => `${r.carrier} ${r.service} ($${r.rate})`)
          .join(", ");
        return Response.json(
          {
            ok: false,
            error: `No EasyPost rate matched ${serviceCode} (${weightOz} oz). Available: ${available || "none"}`,
          },
          { status: 400 },
        );
      }

      const buyRes = await fetch(`https://api.easypost.com/v2/shipments/${encodeURIComponent(shipment.id)}/buy`, {
        method: "POST",
        headers: {
          Authorization: epAuth,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ rate: { id: chosen.id } }),
      });
      const bought = (await buyRes.json().catch(() => ({}))) as Record<string, any>;
      if (!buyRes.ok || !bought.postage_label?.label_url) {
        const errMsg =
          bought?.error?.message ||
          bought?.message ||
          `EasyPost label purchase failed (HTTP ${buyRes.status}).`;
        return Response.json({ ok: false, error: errMsg, details: bought?.error || null }, { status: 400 });
      }

      const trackingNumber = String(
        bought.tracking_code ||
          (isLetter ? `USPS First Class Letter (${bought.id})` : bought.id || ""),
      );
      const labelPdfUrl = String(bought.postage_label.label_pdf_url || bought.postage_label.label_url || "");
      const postageAmount = Number(bought.selected_rate?.rate || chosen.rate || 0);
      const carrierLabel = String(bought.selected_rate?.carrier || svc.carrierName);

      const saved = await markD1OrderShipped({
        orderId,
        carrier: carrierLabel,
        trackingNumber,
        labelPdfUrl,
        sendEmail: true,
      });

      return Response.json({
        ok: true,
        provider: "easypost",
        labelId: bought.id,
        trackingNumber,
        carrier: carrierLabel,
        labelPdfUrl,
        postageAmount,
        emailSent: saved.emailSent,
        order: saved.order,
      });
    }

    const apiKey = shipStationKey!;

    const shipPayload = {
      shipment: {
        carrier_id: svc.carrierId,
        service_code: svc.apiServiceCode,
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
            ...(svc.packageCode ? { package_code: svc.packageCode } : {}),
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
    if (!ssRes.ok || (!ssData.label_id && !ssData.tracking_number)) {
      const errMsg =
        ssData?.errors?.[0]?.message ||
        ssData?.message ||
        `ShipStation label purchase failed (HTTP ${ssRes.status}).`;
      return Response.json({ ok: false, error: errMsg, details: ssData?.errors || null }, { status: 400 });
    }

    const trackingNumber = String(
      ssData.tracking_number || (isLetter ? `USPS First Class Letter (${ssData.label_id || "Metered"})` : ssData.label_id || ""),
    );
    const labelPdfUrl = String(ssData.label_download?.pdf || ssData.label_download?.href || "");
    const postageAmount = Number(ssData.shipment_cost?.amount || 0);

    const saved = await markD1OrderShipped({
      orderId,
      carrier: svc.carrierName,
      trackingNumber,
      labelPdfUrl,
      sendEmail: true,
    });

    return Response.json({
      ok: true,
      labelId: ssData.label_id,
      trackingNumber,
      carrier: svc.carrierName,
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
