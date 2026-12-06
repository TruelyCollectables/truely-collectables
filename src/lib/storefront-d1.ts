/**
 * Cloudflare D1 storefront product storage (zero egress fees).
 *
 * Product IDs in Cloudflare D1 start at 1,000,000 so they never collide with
 * legacy Supabase product IDs (< 1,000,000). The storefront seamlessly merges
 * both databases while legacy inventory remains on Supabase and all new cards
 * publish directly to Cloudflare D1.
 */
import type { StorefrontProductRow } from "./storefront-publication-server";

export const D1_PRODUCT_ID_FLOOR = 1_000_000;

type D1PreparedStatement = {
  bind(...values: unknown[]): D1PreparedStatement;
  first<T = Record<string, unknown>>(): Promise<T | null>;
  all<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
  run(): Promise<{ success?: boolean; meta?: { last_row_id?: number; changes?: number } }>;
};

type D1Database = {
  prepare(query: string): D1PreparedStatement;
  exec(query: string): Promise<unknown>;
};

let schemaReadyPromise: Promise<void> | null = null;

export async function getStorefrontD1(): Promise<D1Database | null> {
  try {
    const { getCloudflareContext } = await import("@opennextjs/cloudflare");
    const env = getCloudflareContext().env as { STOREFRONT_D1?: D1Database };
    return env?.STOREFRONT_D1 ?? null;
  } catch {
    return null;
  }
}

export async function ensureStorefrontD1Schema(db: D1Database): Promise<void> {
  if (!schemaReadyPromise) {
    schemaReadyPromise = (async () => {
      await db
        .prepare(
          `CREATE TABLE IF NOT EXISTS products (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            store_id TEXT NOT NULL,
            seller_account_id TEXT,
            sku TEXT,
            title TEXT NOT NULL,
            description TEXT,
            player TEXT,
            sport TEXT,
            price REAL NOT NULL DEFAULT 0,
            quantity INTEGER NOT NULL DEFAULT 0,
            image_url TEXT,
            back_image_url TEXT,
            listing_status TEXT NOT NULL DEFAULT 'live',
            archived_at TEXT,
            ebay_item_id TEXT,
            mercari_item_id TEXT,
            last_seen_at TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          )`,
        )
        .run();
      await db
        .prepare(
          `CREATE INDEX IF NOT EXISTS idx_products_store_sku ON products(store_id, sku)`,
        )
        .run();
      await db
        .prepare(
          `CREATE INDEX IF NOT EXISTS idx_products_store_status ON products(store_id, listing_status, archived_at)`,
        )
        .run();
      await db
        .prepare(
          `CREATE TABLE IF NOT EXISTS d1_orders (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            store_id TEXT NOT NULL,
            stripe_session_id TEXT NOT NULL UNIQUE,
            stripe_payment_intent_id TEXT,
            customer_email TEXT,
            customer_name TEXT,
            shipping_method TEXT,
            shipping_cents INTEGER NOT NULL DEFAULT 0,
            subtotal_cents INTEGER NOT NULL DEFAULT 0,
            total_cents INTEGER NOT NULL DEFAULT 0,
            currency TEXT NOT NULL DEFAULT 'usd',
            payment_status TEXT NOT NULL DEFAULT 'paid',
            fulfillment_status TEXT NOT NULL DEFAULT 'unfulfilled',
            shipping_address_json TEXT,
            items_json TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          )`,
        )
        .run();
      await db
        .prepare(
          `CREATE TABLE IF NOT EXISTS d1_webhook_events (
            event_id TEXT PRIMARY KEY,
            event_type TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'processed',
            created_at TEXT NOT NULL
          )`,
        )
        .run();
      // Seed AUTOINCREMENT sequence at 1,000,000 so D1 IDs never collide with Supabase IDs (< 1,000,000).
      const seq = await db
        .prepare(`SELECT seq FROM sqlite_sequence WHERE name = 'products'`)
        .first<{ seq: number }>();
      if (!seq) {
        await db
          .prepare(`INSERT INTO sqlite_sequence (name, seq) VALUES ('products', ?)`)
          .bind(D1_PRODUCT_ID_FLOOR)
          .run();
      } else if (Number(seq.seq) < D1_PRODUCT_ID_FLOOR) {
        await db
          .prepare(`UPDATE sqlite_sequence SET seq = ? WHERE name = 'products'`)
          .bind(D1_PRODUCT_ID_FLOOR)
          .run();
      }
    })().catch((err) => {
      schemaReadyPromise = null;
      throw err;
    });
  }
  await schemaReadyPromise;
}

export function isD1ProductId(id: number): boolean {
  return Number.isFinite(id) && id >= D1_PRODUCT_ID_FLOOR;
}

export async function d1FindProductsBySku(
  storeId: string,
  sku: string,
  limit = 2,
): Promise<StorefrontProductRow[]> {
  const db = await getStorefrontD1();
  if (!db) return [];
  await ensureStorefrontD1Schema(db);
  const res = await db
    .prepare(
      `SELECT id, sku, title, player, sport, description, price, quantity,
              image_url, back_image_url, listing_status, archived_at, ebay_item_id
       FROM products
       WHERE store_id = ? AND sku = ?
       LIMIT ?`,
    )
    .bind(storeId, sku, limit)
    .all<StorefrontProductRow>();
  return (res.results || []) as StorefrontProductRow[];
}

export async function d1GetProductById(
  storeId: string,
  productId: number,
): Promise<Record<string, unknown> | null> {
  const db = await getStorefrontD1();
  if (!db) return null;
  await ensureStorefrontD1Schema(db);
  return db
    .prepare(`SELECT * FROM products WHERE store_id = ? AND id = ? LIMIT 1`)
    .bind(storeId, productId)
    .first<Record<string, unknown>>();
}

export async function d1GetProductsByIds(
  storeId: string,
  ids: number[],
): Promise<Record<string, unknown>[]> {
  const d1Ids = ids.filter((id) => isD1ProductId(id));
  if (!d1Ids.length) return [];
  const db = await getStorefrontD1();
  if (!db) return [];
  await ensureStorefrontD1Schema(db);
  const placeholders = d1Ids.map(() => "?").join(",");
  const res = await db
    .prepare(`SELECT * FROM products WHERE store_id = ? AND id IN (${placeholders})`)
    .bind(storeId, ...d1Ids)
    .all<Record<string, unknown>>();
  return res.results || [];
}

export async function d1ListAllStoreProducts(
  storeId: string,
  positivePriceOnly = false,
): Promise<Record<string, unknown>[]> {
  const db = await getStorefrontD1();
  if (!db) return [];
  await ensureStorefrontD1Schema(db);
  const sql = positivePriceOnly
    ? `SELECT * FROM products WHERE store_id = ? AND price > 0 ORDER BY id DESC`
    : `SELECT * FROM products WHERE store_id = ? ORDER BY id DESC`;
  const res = await db.prepare(sql).bind(storeId).all<Record<string, unknown>>();
  return res.results || [];
}

export async function d1CreateProduct(input: {
  storeId: string;
  sellerAccountId: string;
  sku: string;
  title: string;
  description: string;
  player?: string | null;
  sport?: string | null;
  price: number;
  quantity?: number;
  imageUrl?: string | null;
  backImageUrl?: string | null;
  listingStatus?: string;
  ebayItemId?: string | null;
  mercariItemId?: string | null;
}): Promise<StorefrontProductRow> {
  const db = await getStorefrontD1();
  if (!db) throw new Error("STOREFRONT_D1 binding is not configured.");
  await ensureStorefrontD1Schema(db);
  const now = new Date().toISOString();
  const sellerId =
    typeof input.sellerAccountId === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(input.sellerAccountId)
      ? input.sellerAccountId
      : "2b87ace8-9ca7-4094-a0a8-4fe9c666a847";
  const res = await db
    .prepare(
      `INSERT INTO products (
        store_id, seller_account_id, sku, title, description, player, sport,
        price, quantity, image_url, back_image_url, listing_status, archived_at,
        ebay_item_id, mercari_item_id, last_seen_at, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`,
    )
    .bind(
      input.storeId,
      sellerId,
      input.sku,
      input.title,
      input.description,
      input.player || null,
      input.sport || null,
      Number(input.price || 0),
      Math.max(0, Math.floor(Number(input.quantity || 0))),
      input.imageUrl || null,
      input.backImageUrl || null,
      input.listingStatus || "draft",
      input.ebayItemId || null,
      input.mercariItemId || null,
      now,
      now,
      now,
    )
    .run();
  const insertedId = Number(res.meta?.last_row_id || 0);
  if (!insertedId) {
    throw new Error("Cloudflare D1 product insert did not return an ID.");
  }
  const row = await d1GetProductById(input.storeId, insertedId);
  if (!row) throw new Error("Cloudflare D1 product could not be read back.");
  return row as unknown as StorefrontProductRow;
}

export async function d1UpdateProduct(
  storeId: string,
  productId: number,
  patch: Record<string, unknown>,
): Promise<StorefrontProductRow> {
  const db = await getStorefrontD1();
  if (!db) throw new Error("STOREFRONT_D1 binding is not configured.");
  await ensureStorefrontD1Schema(db);
  const allowed = [
    "sku",
    "title",
    "description",
    "player",
    "sport",
    "price",
    "quantity",
    "image_url",
    "back_image_url",
    "archived_at",
    "listing_status",
    "ebay_item_id",
    "mercari_item_id",
    "last_seen_at",
  ] as const;
  const sets: string[] = [];
  const vals: unknown[] = [];
  for (const col of allowed) {
    if (col in patch && patch[col] !== undefined) {
      sets.push(`${col} = ?`);
      vals.push(patch[col]);
    }
  }
  sets.push("updated_at = ?");
  vals.push(new Date().toISOString());
  vals.push(storeId, productId);
  await db
    .prepare(`UPDATE products SET ${sets.join(", ")} WHERE store_id = ? AND id = ?`)
    .bind(...vals)
    .run();
  const row = await d1GetProductById(storeId, productId);
  if (!row) throw new Error(`Cloudflare D1 product ${productId} not found after update.`);
  return row as unknown as StorefrontProductRow;
}

export async function d1ClaimWebhookEvent(
  eventId: string,
  eventType: string,
): Promise<boolean> {
  const db = await getStorefrontD1();
  if (!db) return false;
  await ensureStorefrontD1Schema(db);
  const existing = await db
    .prepare(`SELECT event_id FROM d1_webhook_events WHERE event_id = ? LIMIT 1`)
    .bind(eventId)
    .first<{ event_id: string }>();
  if (existing) return false;
  await db
    .prepare(
      `INSERT OR IGNORE INTO d1_webhook_events (event_id, event_type, status, created_at) VALUES (?, ?, 'processing', ?)`,
    )
    .bind(eventId, eventType, new Date().toISOString())
    .run();
  return true;
}

export async function d1FinalizeOrder(input: {
  storeId: string;
  stripeSessionId: string;
  stripePaymentIntentId?: string | null;
  customerEmail?: string | null;
  customerName?: string | null;
  shippingMethod?: string | null;
  shippingCents: number;
  subtotalCents: number;
  totalCents: number;
  currency?: string;
  shippingAddress?: unknown;
  items: Array<{ id: number; qty: number; title?: string; price?: number }>;
}): Promise<{ orderId: number; decremented: number }> {
  const db = await getStorefrontD1();
  if (!db) throw new Error("STOREFRONT_D1 binding is not configured.");
  await ensureStorefrontD1Schema(db);
  const now = new Date().toISOString();

  const existing = await db
    .prepare(`SELECT id FROM d1_orders WHERE stripe_session_id = ? LIMIT 1`)
    .bind(input.stripeSessionId)
    .first<{ id: number }>();
  if (existing) {
    return { orderId: Number(existing.id), decremented: 0 };
  }

  const ins = await db
    .prepare(
      `INSERT INTO d1_orders (
        store_id, stripe_session_id, stripe_payment_intent_id, customer_email,
        customer_name, shipping_method, shipping_cents, subtotal_cents, total_cents,
        currency, payment_status, fulfillment_status, shipping_address_json,
        items_json, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'paid', 'unfulfilled', ?, ?, ?, ?)`,
    )
    .bind(
      input.storeId,
      input.stripeSessionId,
      input.stripePaymentIntentId || null,
      input.customerEmail || null,
      input.customerName || null,
      input.shippingMethod || null,
      Math.max(0, Math.round(input.shippingCents)),
      Math.max(0, Math.round(input.subtotalCents)),
      Math.max(0, Math.round(input.totalCents)),
      input.currency || "usd",
      input.shippingAddress ? JSON.stringify(input.shippingAddress) : null,
      JSON.stringify(input.items),
      now,
      now,
    )
    .run();

  let decremented = 0;
  for (const item of input.items) {
    const prod = await d1GetProductById(input.storeId, item.id);
    if (!prod) continue;
    const curQty = Number(prod.quantity || 0);
    const nextQty = Math.max(0, curQty - Math.max(1, Math.floor(item.qty || 1)));
    await d1UpdateProduct(input.storeId, item.id, {
      quantity: nextQty,
      listing_status: nextQty > 0 ? "live" : "sold",
    });
    decremented += 1;
  }

  return { orderId: Number(ins.meta?.last_row_id || 0), decremented };
}

