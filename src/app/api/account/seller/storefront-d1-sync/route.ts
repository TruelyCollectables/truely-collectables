import { getActiveStoreId } from "../../../../../lib/stores";
import {
  d1CreateProduct,
  d1FindProductsBySku,
  d1ListAllStoreProducts,
  d1UpdateProduct,
  getStorefrontD1,
} from "../../../../../lib/storefront-d1";

async function authorized(request: Request): Promise<boolean> {
  const provided = (
    request.headers.get("x-instacomp-ai-key") ||
    request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ||
    ""
  ).trim();
  if (!provided) return false;
  const envKeys = new Set<string>(
    [
      process.env.INSTACOMP_AI_API_KEY,
      process.env.INSTACOMP_AI_LOCAL_KEY,
      process.env.CRON_SECRET,
      process.env.TCOS_CRON_SECRET,
    ]
      .map((v) => String(v || "").trim())
      .filter(Boolean),
  );
  try {
    const { getCloudflareContext } = await import("@opennextjs/cloudflare");
    const env = getCloudflareContext().env as Record<string, unknown>;
    for (const k of [
      "INSTACOMP_AI_API_KEY",
      "INSTACOMP_AI_LOCAL_KEY",
      "CRON_SECRET",
      "TCOS_CRON_SECRET",
    ]) {
      const v = String(env?.[k] || "").trim();
      if (v) envKeys.add(v);
    }
  } catch {
    // ignore outside worker
  }
  return envKeys.has(provided);
}

export async function GET(request: Request) {
  if (!(await authorized(request))) {
    return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  const d1 = await getStorefrontD1();
  if (!d1) {
    return Response.json({ ok: false, error: "STOREFRONT_D1 not bound" }, { status: 503 });
  }
  const storeId = getActiveStoreId();
  const rows = await d1ListAllStoreProducts(storeId, false);
  return Response.json({ ok: true, count: rows.length, storeId });
}

export async function POST(request: Request) {
  if (!(await authorized(request))) {
    return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
  }
  const d1 = await getStorefrontD1();
  if (!d1) {
    return Response.json({ ok: false, error: "STOREFRONT_D1 not bound" }, { status: 503 });
  }
  const body = (await request.json().catch(() => ({}))) as {
    items?: Array<{
      sku: string;
      title: string;
      description?: string;
      player?: string | null;
      sport?: string | null;
      price: number;
      quantity?: number;
      imageUrl?: string | null;
      backImageUrl?: string | null;
      ebayItemId?: string | null;
      mercariItemId?: string | null;
      listingStatus?: string;
    }>;
  };
  const items = Array.isArray(body.items) ? body.items : [];
  const storeId = getActiveStoreId();
  const results: Array<{ sku: string; id: number; action: "created" | "updated" }> = [];
  for (const item of items) {
    const sku = String(item.sku || "").trim();
    const title = String(item.title || "").trim();
    if (!sku || !title) continue;
    const existing = await d1FindProductsBySku(storeId, sku, 1);
    if (existing[0]) {
      const updated = await d1UpdateProduct(storeId, existing[0].id, {
        title,
        description: item.description || title,
        player: item.player || null,
        sport: item.sport || null,
        price: Number(item.price || 1.49),
        quantity: Math.max(0, Math.floor(Number(item.quantity ?? 1))),
        image_url: item.imageUrl || null,
        back_image_url: item.backImageUrl || null,
        listing_status: item.listingStatus || "live",
        archived_at: null,
        ebay_item_id: item.ebayItemId || null,
        mercari_item_id: item.mercariItemId || null,
        last_seen_at: new Date().toISOString(),
      });
      results.push({ sku, id: updated.id, action: "updated" });
    } else {
      const created = await d1CreateProduct({
        storeId,
        sellerAccountId: "2b87ace8-9ca7-4094-a0a8-4fe9c666a847",
        sku,
        title,
        description: item.description || title,
        player: item.player || null,
        sport: item.sport || null,
        price: Number(item.price || 1.49),
        quantity: Math.max(0, Math.floor(Number(item.quantity ?? 1))),
        imageUrl: item.imageUrl || null,
        backImageUrl: item.backImageUrl || null,
        listingStatus: item.listingStatus || "live",
        ebayItemId: item.ebayItemId || null,
        mercariItemId: item.mercariItemId || null,
      });
      results.push({ sku, id: created.id, action: "created" });
    }
  }
  return Response.json({ ok: true, count: results.length, results });
}
