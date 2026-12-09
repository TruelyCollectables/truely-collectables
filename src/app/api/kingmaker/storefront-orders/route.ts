import {
  ensureAccountStoreMembership,
  getAuthenticatedAccountFromRequest,
} from "../../../../lib/kingmaker-local-auth";
import { listD1Orders, markD1OrderShipped, syncPaidStripeOrdersToD1 } from "../../../../lib/d1-orders-server";
import { getActiveStoreId } from "../../../../lib/stores";

export const dynamic = "force-dynamic";

async function requireSeller(request: Request) {
  const localKey = process.env.INSTACOMP_AI_LOCAL_KEY?.trim();
  const reqKey = request.headers.get("x-instacomp-ai-key")?.trim();
  if (localKey && reqKey && reqKey === localKey) {
    return { id: "kingmaker-local-owner", email: "sales@truelycollectables.com" };
  }
  const account = await getAuthenticatedAccountFromRequest(request);
  if (!account) return null;
  await ensureAccountStoreMembership({
    accountId: account.id,
    role: "seller",
    status: "active",
  });
  return account;
}

export async function GET(request: Request) {
  try {
    const account = await requireSeller(request);
    if (!account) {
      return Response.json({ ok: false, error: "Seller login is required." }, { status: 401 });
    }
    const storeId = getActiveStoreId();
    const { searchParams } = new URL(request.url);
    const shouldSync = searchParams.get("sync") !== "0";
    let syncResult: { synced: number; checked: number; error?: string } | null = null;
    if (shouldSync) {
      syncResult = await syncPaidStripeOrdersToD1(storeId).catch((err) => ({
        synced: 0,
        checked: 0,
        error: err instanceof Error ? err.message : "Stripe sync warning",
      }));
    }
    const orders = await listD1Orders(storeId);
    return Response.json({ ok: true, orders, sync: syncResult });
  } catch (error) {
    return Response.json(
      { ok: false, error: error instanceof Error ? error.message : "Failed to load TruelyCollectables.com orders." },
      { status: 500 },
    );
  }
}

export async function POST(request: Request) {
  try {
    const account = await requireSeller(request);
    if (!account) {
      return Response.json({ ok: false, error: "Seller login is required." }, { status: 401 });
    }
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    const orderId = Number(body.orderId);
    const carrier = String(body.carrier || "USPS").trim();
    const trackingNumber = String(body.trackingNumber || "").trim();
    if (!orderId || !trackingNumber) {
      return Response.json({ ok: false, error: "Order ID and tracking number are required." }, { status: 400 });
    }
    const result = await markD1OrderShipped({
      orderId,
      carrier,
      trackingNumber,
      sendEmail: body.sendEmail !== false,
    });
    return Response.json({ ok: true, ...result });
  } catch (error) {
    return Response.json(
      { ok: false, error: error instanceof Error ? error.message : "Failed to mark order shipped." },
      { status: 500 },
    );
  }
}
