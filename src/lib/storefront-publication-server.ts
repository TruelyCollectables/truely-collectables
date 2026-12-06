import { createSupabaseServerClient } from "./supabase-server";
import { getActiveStoreId } from "./stores";
import {
  d1CreateProduct,
  d1FindProductsBySku,
  d1GetProductById,
  d1UpdateProduct,
  getStorefrontD1,
  isD1ProductId,
} from "./storefront-d1";

export type StorefrontProductRow = {
  id: number;
  sku: string | null;
  title: string | null;
  player: string | null;
  sport?: string | null;
  description?: string | null;
  price: number | null;
  quantity: number | null;
  image_url: string | null;
  listing_status: string | null;
  archived_at: string | null;
  ebay_item_id?: string | null;
};

function client() {
  return {
    supabase: createSupabaseServerClient({ admin: true }),
    storeId: getActiveStoreId(),
  };
}

export async function findStorefrontProductsBySku(
  sku: string,
  limit = 2,
): Promise<StorefrontProductRow[]> {
  const storeId = getActiveStoreId();
  const d1Rows = await d1FindProductsBySku(storeId, sku, limit);
  if (d1Rows.length >= limit) return d1Rows.slice(0, limit);
  try {
    const { supabase } = client();
    const { data, error } = await supabase
      .from("products")
      .select(
        "id,sku,title,player,sport,description,price,quantity,image_url,listing_status,archived_at,ebay_item_id",
      )
      .eq("store_id", storeId)
      .eq("sku", sku)
      .limit(limit);
    if (error) throw error;
    const merged = [...d1Rows, ...((data || []) as StorefrontProductRow[])];
    return merged.slice(0, limit);
  } catch {
    // If Supabase is unavailable/over-quota, rely on Cloudflare D1 so new cards still publish.
    return d1Rows;
  }
}

export async function getStorefrontProduct(
  productId: number,
): Promise<StorefrontProductRow | null> {
  if (!Number.isFinite(productId) || productId <= 0) return null;
  const storeId = getActiveStoreId();
  if (isD1ProductId(productId)) {
    const row = await d1GetProductById(storeId, productId);
    return (row as unknown as StorefrontProductRow | null) || null;
  }
  const { supabase } = client();
  const { data, error } = await supabase
    .from("products")
    .select(
      "id,sku,title,player,sport,description,price,quantity,image_url,listing_status,archived_at,ebay_item_id",
    )
    .eq("store_id", storeId)
    .eq("id", productId)
    .maybeSingle();
  if (error) throw error;
  return (data as StorefrontProductRow | null) || null;
}

export async function createStorefrontProduct(input: {
  sellerAccountId: string;
  sku: string;
  title: string;
  description: string;
  player?: string | null;
  sport?: string | null;
  price: number;
  quantity?: number;
  imageUrl?: string | null;
}): Promise<StorefrontProductRow> {
  const storeId = getActiveStoreId();
  // All new website products go to Cloudflare D1 (zero egress) when bound.
  const d1 = await getStorefrontD1();
  if (d1) {
    return d1CreateProduct({
      storeId,
      sellerAccountId: input.sellerAccountId,
      sku: input.sku,
      title: input.title,
      description: input.description,
      player: input.player || null,
      sport: input.sport || null,
      price: input.price,
      quantity: input.quantity ?? 0,
      imageUrl: input.imageUrl || null,
      listingStatus: "draft",
    });
  }
  const { supabase } = client();
  const { data, error } = await supabase
    .from("products")
    .insert({
      store_id: storeId,
      seller_account_id:
        typeof input.sellerAccountId === "string" &&
        /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
          input.sellerAccountId,
        )
          ? input.sellerAccountId
          : "2b87ace8-9ca7-4094-a0a8-4fe9c666a847",
      sku: input.sku,
      title: input.title,
      description: input.description,
      player: input.player || null,
      sport: input.sport || null,
      price: input.price,
      quantity: Math.max(0, Math.floor(Number(input.quantity || 0))),
      image_url: input.imageUrl || null,
      listing_status: "draft",
      archived_at: null,
    })
    .select(
      "id,sku,title,player,sport,description,price,quantity,image_url,listing_status,archived_at,ebay_item_id",
    )
    .single();
  if (error || !data) {
    throw error || new Error("Website product could not be created.");
  }
  return data as StorefrontProductRow;
}

export async function updateStorefrontProduct(
  productId: number,
  patch: Record<string, unknown>,
): Promise<StorefrontProductRow> {
  const storeId = getActiveStoreId();
  if (isD1ProductId(productId)) {
    return d1UpdateProduct(storeId, productId, patch);
  }
  const { supabase } = client();
  const { data, error } = await supabase
    .from("products")
    .update(patch)
    .eq("store_id", storeId)
    .eq("id", productId)
    .select(
      "id,sku,title,player,sport,description,price,quantity,image_url,listing_status,archived_at,ebay_item_id",
    )
    .single();
  if (error || !data) {
    throw error || new Error("Website product could not be updated.");
  }
  return data as StorefrontProductRow;
}

export async function archiveStorefrontProduct(productId: number) {
  return updateStorefrontProduct(productId, {
    quantity: 0,
    listing_status: "draft",
    archived_at: new Date().toISOString(),
  });
}

export async function ensureStorefrontProduct(input: {
  sellerAccountId: string;
  sku: string;
  title: string;
  description: string;
  player?: string | null;
  sport?: string | null;
  price: number;
  imageUrl?: string | null;
}) {
  const existing = await findStorefrontProductsBySku(input.sku, 2);
  if (existing.length > 1) {
    const error = new Error(
      "Multiple website product rows already use this KINGMAKER SKU.",
    ) as Error & { code?: string; productIds?: number[] };
    error.code = "MULTIPLE_WEBSITE_PRODUCTS_FOR_SKU";
    error.productIds = existing.map((row) => row.id);
    throw error;
  }
  if (existing[0]) return existing[0];
  return createStorefrontProduct({
    ...input,
    quantity: 0,
  });
}

export async function publishStorefrontProduct(input: {
  productId: number;
  sku: string;
  title: string;
  description: string;
  player?: string | null;
  sport?: string | null;
  price: number;
  quantity: number;
  imageUrl?: string | null;
}) {
  return updateStorefrontProduct(input.productId, {
    sku: input.sku,
    title: input.title,
    description: input.description,
    player: input.player || null,
    sport: input.sport || null,
    price: input.price,
    quantity: Math.max(0, Math.floor(input.quantity)),
    image_url: input.imageUrl || null,
    archived_at: null,
    listing_status: "live",
  });
}

export async function verifyStorefrontProduct(input: {
  productId: number;
  sku: string;
  title: string;
  price: number;
  quantity: number;
  imageUrl?: string | null;
}) {
  const product = await getStorefrontProduct(input.productId);
  const checks = {
    exists: Boolean(product),
    sku: product?.sku === input.sku,
    title: String(product?.title || "").trim() === input.title.trim(),
    quantity: Number(product?.quantity || 0) === input.quantity,
    price: Math.abs(Number(product?.price || 0) - input.price) < 0.011,
    live:
      product?.listing_status === "live" &&
      product?.archived_at == null &&
      Number(product?.quantity || 0) > 0,
    image:
      !input.imageUrl ||
      String(product?.image_url || "").trim() === input.imageUrl.trim(),
  };
  const failed = Object.entries(checks)
    .filter(([, passed]) => passed !== true)
    .map(([name]) => name);
  return {
    verified: failed.length === 0,
    checkedAt: new Date().toISOString(),
    source: "storefront_product_readback",
    productId: input.productId,
    checks,
    failed,
    product,
  };
}
