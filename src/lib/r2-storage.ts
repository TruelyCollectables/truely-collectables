import { createHash, createHmac } from "node:crypto";

export const DEFAULT_R2_BUCKET =
  process.env.R2_PRODUCT_IMAGES_BUCKET || "truely-product-images";

export const DEFAULT_R2_PUBLIC_BASE_URL = (
  process.env.R2_PUBLIC_BASE_URL ||
  process.env.NEXT_PUBLIC_R2_PRODUCT_IMAGES_URL ||
  "https://pub-440e62de604a4115a2d8d6a77b7a7149.r2.dev"
).replace(/\/+$/, "");

export function isR2Configured() {
  return Boolean(
    process.env.R2_ACCOUNT_ID &&
      process.env.R2_ACCESS_KEY_ID &&
      process.env.R2_SECRET_ACCESS_KEY,
  );
}

export function r2PublicUrl(key: string) {
  const cleanKey = key.replace(/^\/+/, "");
  return `${DEFAULT_R2_PUBLIC_BASE_URL}/${cleanKey}`;
}

export function parseR2ObjectKey(url: string): string | null {
  const trimmed = String(url || "").trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    const base = new URL(DEFAULT_R2_PUBLIC_BASE_URL);
    if (parsed.origin === base.origin) {
      return decodeURIComponent(parsed.pathname.replace(/^\/+/, ""));
    }
  } catch {
    return null;
  }
  return null;
}

const LEGACY_SUPABASE_STORAGE_PATH = "/storage/v1/object/public/";

export function rewriteLegacySupabaseImageUrl(url: string | null | undefined): string | null {
  const trimmed = String(url || "").trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.hostname.endsWith(".supabase.co") &&
      parsed.pathname.startsWith(LEGACY_SUPABASE_STORAGE_PATH)
    ) {
      const rest = parsed.pathname.slice(LEGACY_SUPABASE_STORAGE_PATH.length).replace(/^\/+/, "");
      return rest ? `${DEFAULT_R2_PUBLIC_BASE_URL}/${rest}` : trimmed;
    }
  } catch {
    return trimmed;
  }
  return trimmed;
}

function sha256Hex(data: Buffer | Uint8Array | string) {
  return createHash("sha256").update(data).digest("hex");
}

function hmac(key: Buffer | string, data: string) {
  return createHmac("sha256", key).update(data).digest();
}

function encodeS3Key(key: string) {
  return key
    .replace(/^\/+/, "")
    .split("/")
    .map((seg) => encodeURIComponent(seg))
    .join("/");
}

async function signedR2Fetch(params: {
  method: "PUT" | "DELETE";
  bucket: string;
  key: string;
  body?: Buffer | Uint8Array;
  headers?: Record<string, string>;
}) {
  const accountId = process.env.R2_ACCOUNT_ID;
  const accessKeyId = process.env.R2_ACCESS_KEY_ID;
  const secretAccessKey = process.env.R2_SECRET_ACCESS_KEY;
  if (!accountId || !accessKeyId || !secretAccessKey) {
    throw new Error(
      "Cloudflare R2 credentials (R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY) are not configured.",
    );
  }

  const host = `${accountId}.r2.cloudflarestorage.com`;
  const canonicalUri = `/${params.bucket}/${encodeS3Key(params.key)}`;
  const now = new Date();
  const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
  const dateStamp = amzDate.slice(0, 8);
  const payloadHash = sha256Hex(params.body || "");

  const hdrs: Record<string, string> = {
    host,
    "x-amz-content-sha256": payloadHash,
    "x-amz-date": amzDate,
    ...(params.headers || {}),
  };

  const sortedNames = Object.keys(hdrs)
    .map((k) => k.toLowerCase())
    .sort();
  const canonicalHeaders = sortedNames
    .map((k) => {
      const origKey = Object.keys(hdrs).find((h) => h.toLowerCase() === k)!;
      return `${k}:${hdrs[origKey].trim()}\n`;
    })
    .join("");
  const signedHeaders = sortedNames.join(";");
  const canonicalRequest = [
    params.method,
    canonicalUri,
    "",
    canonicalHeaders,
    signedHeaders,
    payloadHash,
  ].join("\n");

  const scope = `${dateStamp}/auto/s3/aws4_request`;
  const stringToSign = [
    "AWS4-HMAC-SHA256",
    amzDate,
    scope,
    sha256Hex(canonicalRequest),
  ].join("\n");

  const kDate = hmac(`AWS4${secretAccessKey}`, dateStamp);
  const kRegion = hmac(kDate, "auto");
  const kService = hmac(kRegion, "s3");
  const kSigning = hmac(kService, "aws4_request");
  const signature = createHmac("sha256", kSigning)
    .update(stringToSign)
    .digest("hex");

  const authorization = `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`;

  const res = await fetch(`https://${host}${canonicalUri}`, {
    method: params.method,
    headers: {
      ...hdrs,
      Authorization: authorization,
    },
    body: params.body ? (params.body as BodyInit) : undefined,
  });

  if (!res.ok) {
    const msg = await res.text().catch(() => "");
    throw new Error(`R2 ${params.method} ${params.key} failed (${res.status}): ${msg.slice(0, 200)}`);
  }
}

export async function uploadToR2(params: {
  key: string;
  body: Buffer | Uint8Array;
  contentType: string;
  cacheControl?: string;
  bucket?: string;
}) {
  const cleanKey = params.key.replace(/^\/+/, "");
  await signedR2Fetch({
    method: "PUT",
    bucket: params.bucket || DEFAULT_R2_BUCKET,
    key: cleanKey,
    body: params.body,
    headers: {
      "content-type": params.contentType || "application/octet-stream",
      "cache-control": params.cacheControl || "public, max-age=31536000, immutable",
    },
  });
  return r2PublicUrl(cleanKey);
}

export async function deleteFromR2(keys: string[], bucket = DEFAULT_R2_BUCKET) {
  const cleanKeys = Array.from(
    new Set(keys.map((k) => k.replace(/^\/+/, "")).filter(Boolean)),
  );
  await Promise.all(
    cleanKeys.map((key) =>
      signedR2Fetch({
        method: "DELETE",
        bucket,
        key,
      }),
    ),
  );
}
