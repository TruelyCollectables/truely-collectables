import "server-only";
import { getStorefrontD1, ensureStorefrontD1Schema } from "./storefront-d1";
import { getActiveStoreId } from "./stores";

export type D1OrderItem = {
  id?: number | null;
  title: string;
  qty: number;
  price: number;
};

export type D1ShippingAddress = {
  name?: string | null;
  line1?: string | null;
  line2?: string | null;
  city?: string | null;
  state?: string | null;
  postal_code?: string | null;
  country?: string | null;
};

export type D1OrderRecord = {
  id: number;
  store_id: string;
  stripe_session_id: string;
  stripe_payment_intent_id: string | null;
  customer_email: string | null;
  customer_name: string | null;
  shipping_method: string | null;
  shipping_cents: number;
  subtotal_cents: number;
  total_cents: number;
  currency: string;
  payment_status: string;
  fulfillment_status: string;
  tracking_number: string | null;
  carrier: string | null;
  label_pdf_url: string | null;
  shipped_at: string | null;
  shipping_address: D1ShippingAddress | null;
  items: D1OrderItem[];
  created_at: string;
  updated_at: string;
};

let ordersColsMigrated = false;

async function ensureD1OrdersColumns() {
  const db = await getStorefrontD1();
  if (!db) throw new Error("STOREFRONT_D1 binding is not configured.");
  await ensureStorefrontD1Schema(db);
  if (ordersColsMigrated) return db;
  const cols = await db.prepare("PRAGMA table_info(d1_orders)").all<{ name: string }>();
  const existing = new Set((cols.results || []).map((c) => c.name));
  for (const [col, def] of [
    ["tracking_number", "TEXT"],
    ["carrier", "TEXT"],
    ["label_pdf_url", "TEXT"],
    ["shipped_at", "TEXT"],
  ] as const) {
    if (!existing.has(col)) {
      await db.prepare(`ALTER TABLE d1_orders ADD COLUMN ${col} ${def}`).run().catch(() => {});
    }
  }
  ordersColsMigrated = true;
  return db;
}

function getStripeKey(): string {
  return (
    process.env.STRIPE_LIVE_SECRET_KEY?.trim() ||
    process.env.STRIPE_SECRET_KEY?.trim() ||
    ""
  );
}

export async function syncPaidStripeOrdersToD1(storeId = getActiveStoreId()): Promise<{
  synced: number;
  checked: number;
  error?: string;
}> {
  const stripeKey = getStripeKey();
  if (!stripeKey) {
    return { synced: 0, checked: 0, error: "STRIPE_LIVE_SECRET_KEY not configured." };
  }
  const db = await ensureD1OrdersColumns();
  const stripeRes = await fetch(
    "https://api.stripe.com/v1/checkout/sessions?limit=25&expand[]=data.line_items",
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${stripeKey}`,
        Accept: "application/json",
      },
      cache: "no-store",
    },
  );
  const sessions = (await stripeRes.json().catch(() => ({}))) as {
    data?: Array<Record<string, any>>;
    error?: { message?: string };
  };
  if (!stripeRes.ok) {
    return {
      synced: 0,
      checked: 0,
      error: sessions.error?.message || `Stripe checkout sessions fetch failed (HTTP ${stripeRes.status}).`,
    };
  }

  let synced = 0;
  let checked = 0;

  for (const s of sessions.data || []) {
    checked += 1;
    if (s.payment_status !== "paid") continue;

    const existing = await db
      .prepare("SELECT id FROM d1_orders WHERE stripe_session_id = ? LIMIT 1")
      .bind(String(s.id))
      .first<{ id: number }>();
    if (existing) continue;

    const cd = s.customer_details;
    const rawShipping =
      s.shipping_details ||
      s.collected_information?.shipping_details ||
      null;

    const addr: D1ShippingAddress | null = rawShipping?.address
      ? {
          name: rawShipping.name || cd?.name || null,
          line1: rawShipping.address.line1 || null,
          line2: rawShipping.address.line2 || null,
          city: rawShipping.address.city || null,
          state: rawShipping.address.state || null,
          postal_code: rawShipping.address.postal_code || null,
          country: rawShipping.address.country || "US",
        }
      : cd?.address
        ? {
            name: cd.name || null,
            line1: cd.address.line1 || null,
            line2: cd.address.line2 || null,
            city: cd.address.city || null,
            state: cd.address.state || null,
            postal_code: cd.address.postal_code || null,
            country: cd.address.country || "US",
          }
        : null;

    const lineItems: D1OrderItem[] = (s.line_items?.data || []).map((li: Record<string, any>) => ({
      title: String(li.description || "Truely Collectables Item"),
      qty: Number(li.quantity || 1),
      price: Number(((Number(li.amount_total || 0)) / 100 / Math.max(1, Number(li.quantity || 1))).toFixed(2)),
    }));

    const shippingCents = Number(s.shipping_cost?.amount_total || 0);
    const totalCents = Number(s.amount_total || 0);
    const subtotalCents = Number(s.amount_subtotal || Math.max(0, totalCents - shippingCents));
    const createdIso = s.created ? new Date(s.created * 1000).toISOString() : new Date().toISOString();
    const nowIso = new Date().toISOString();

    await db
      .prepare(
        `INSERT INTO d1_orders (
          store_id, stripe_session_id, stripe_payment_intent_id, customer_email,
          customer_name, shipping_method, shipping_cents, subtotal_cents, total_cents,
          currency, payment_status, fulfillment_status, shipping_address_json,
          items_json, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'paid', 'unfulfilled', ?, ?, ?, ?)`,
      )
      .bind(
        s.metadata?.store_id || storeId,
        s.id,
        typeof s.payment_intent === "string" ? s.payment_intent : null,
        cd?.email || s.customer_email || null,
        rawShipping?.name || cd?.name || null,
        s.metadata?.shipping_method || (shippingCents <= 250 ? "Standard Envelope" : "USPS Ground Advantage"),
        shippingCents,
        subtotalCents,
        totalCents,
        s.currency || "usd",
        addr ? JSON.stringify(addr) : null,
        JSON.stringify(lineItems),
        createdIso,
        nowIso,
      )
      .run();
    synced += 1;
  }

  return { synced, checked };
}

function hydrateRow(row: Record<string, unknown>): D1OrderRecord {
  let addr: D1ShippingAddress | null = null;
  let items: D1OrderItem[] = [];
  try {
    if (row.shipping_address_json) addr = JSON.parse(String(row.shipping_address_json));
  } catch {
    addr = null;
  }
  try {
    if (row.items_json) items = JSON.parse(String(row.items_json));
  } catch {
    items = [];
  }
  return {
    id: Number(row.id),
    store_id: String(row.store_id || ""),
    stripe_session_id: String(row.stripe_session_id || ""),
    stripe_payment_intent_id: row.stripe_payment_intent_id ? String(row.stripe_payment_intent_id) : null,
    customer_email: row.customer_email ? String(row.customer_email) : null,
    customer_name: row.customer_name ? String(row.customer_name) : null,
    shipping_method: row.shipping_method ? String(row.shipping_method) : null,
    shipping_cents: Number(row.shipping_cents || 0),
    subtotal_cents: Number(row.subtotal_cents || 0),
    total_cents: Number(row.total_cents || 0),
    currency: String(row.currency || "usd"),
    payment_status: String(row.payment_status || "paid"),
    fulfillment_status: String(row.fulfillment_status || "unfulfilled"),
    tracking_number: row.tracking_number ? String(row.tracking_number) : null,
    carrier: row.carrier ? String(row.carrier) : null,
    label_pdf_url: row.label_pdf_url ? String(row.label_pdf_url) : null,
    shipped_at: row.shipped_at ? String(row.shipped_at) : null,
    shipping_address: addr,
    items,
    created_at: String(row.created_at || ""),
    updated_at: String(row.updated_at || ""),
  };
}

export async function listD1Orders(storeId = getActiveStoreId()): Promise<D1OrderRecord[]> {
  const db = await ensureD1OrdersColumns();
  const res = await db
    .prepare("SELECT * FROM d1_orders WHERE store_id = ? OR store_id IS NOT NULL ORDER BY created_at DESC LIMIT 100")
    .bind(storeId)
    .all<Record<string, unknown>>();
  return (res.results || []).map(hydrateRow);
}

export async function getD1OrderById(orderId: number): Promise<D1OrderRecord | null> {
  const db = await ensureD1OrdersColumns();
  const row = await db
    .prepare("SELECT * FROM d1_orders WHERE id = ? LIMIT 1")
    .bind(orderId)
    .first<Record<string, unknown>>();
  return row ? hydrateRow(row) : null;
}

export async function markD1OrderShipped(params: {
  orderId: number;
  carrier: string;
  trackingNumber: string;
  labelPdfUrl?: string | null;
  sendEmail?: boolean;
}): Promise<{ order: D1OrderRecord; emailSent: boolean }> {
  const db = await ensureD1OrdersColumns();
  const now = new Date().toISOString();
  await db
    .prepare(
      `UPDATE d1_orders
       SET fulfillment_status = 'shipped',
           carrier = ?,
           tracking_number = ?,
           label_pdf_url = COALESCE(?, label_pdf_url),
           shipped_at = ?,
           updated_at = ?
       WHERE id = ?`,
    )
    .bind(
      params.carrier.trim(),
      params.trackingNumber.trim(),
      params.labelPdfUrl || null,
      now,
      now,
      params.orderId,
    )
    .run();

  const row = await db
    .prepare("SELECT * FROM d1_orders WHERE id = ? LIMIT 1")
    .bind(params.orderId)
    .first<Record<string, unknown>>();
  if (!row) throw new Error(`Order #${params.orderId} not found.`);
  const order = hydrateRow(row);

  let emailSent = false;
  const resendKey = process.env.RESEND_API_KEY?.trim();
  if (params.sendEmail !== false && resendKey && order.customer_email) {
    try {
      const itemsText = order.items.map((i) => `- ${i.title} (x${i.qty})`).join("\n");
      const res = await fetch("https://api.resend.com/emails", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${resendKey}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          from: "Truely Collectables <orders@truelycollectables.com>",
          to: [order.customer_email],
          subject: `Your Truely Collectables order #${order.id} has shipped!`,
          text: [
            `Hi ${order.customer_name || "Collector"},`,
            "",
            `Great news — your Truely Collectables order #${order.id} has shipped!`,
            `Carrier: ${order.carrier}`,
            `Tracking Number: ${order.tracking_number}`,
            "",
            "Items:",
            itemsText || "- Your order items",
            "",
            "Thank you for collecting with Truely Collectables!",
          ].join("\n"),
        }),
      });
      emailSent = res.ok;
    } catch {
      emailSent = false;
    }
  }

  return { order, emailSent };
}
