import { createHash, randomUUID } from "node:crypto";
import { createSupabaseServerClient } from "./supabase-server";
import { isR2Configured, uploadToR2 } from "./r2-storage";

const IMAGE_BUCKET =
  process.env.INSTACOMP_DRAFT_IMAGE_BUCKET || "tcos-product-images";
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;

type SupabaseServerClient = ReturnType<typeof createSupabaseServerClient>;
type StoredImageRow = {
  image_url: string | null;
  alt_text: string | null;
  sort_order: number | null;
  is_primary: boolean | null;
};

export type InstaCompImageOrientationReceipt = {
  status: string;
  model: string | null;
  source?: string | null;
  frontRotation: number;
  backRotation: number;
  frontConfidence: number;
  backConfidence: number;
  frontEvidenceText?: string[];
  backEvidenceText?: string[];
  backStandalonePrizm?: boolean | null;
  backDesignationConfidence?: number;
  reason: string;
};

function safePart(value: string) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80) || "card";
}

function text(value: unknown) {
  const cleaned = String(value ?? "").trim();
  return cleaned || null;
}

function extension(file: File) {
  if (file.type === "image/png") return "png";
  if (file.type === "image/webp") return "webp";
  return "jpg";
}

async function ensureBucket(supabase: SupabaseServerClient) {
  const { data, error } = await supabase.storage.getBucket(IMAGE_BUCKET);
  if (!error && data) return;
  const { error: createError } = await supabase.storage.createBucket(
    IMAGE_BUCKET,
    {
      public: true,
      fileSizeLimit: `${MAX_IMAGE_BYTES}`,
      allowedMimeTypes: ["image/jpeg", "image/png", "image/webp"],
    },
  );
  if (
    createError &&
    !createError.message.toLowerCase().includes("already exists")
  ) {
    throw createError;
  }
}

async function upload(params: {
  supabase: SupabaseServerClient;
  storeId: string;
  inventoryItemId: string;
  side: "front" | "back";
  file: File;
}) {
  if (!params.file.size || params.file.size > MAX_IMAGE_BYTES) {
    throw new Error(`${params.side} normalized image is empty or too large.`);
  }
  const path = [
    safePart(params.storeId),
    "instacomp-auto-oriented",
    safePart(params.inventoryItemId),
    `${params.side}-${Date.now()}-${randomUUID()}.${extension(params.file)}`,
  ].join("/");
  const bytes = Buffer.from(await params.file.arrayBuffer());
  const contentType = params.file.type || "image/jpeg";
  if (isR2Configured()) {
    return uploadToR2({
      key: `${IMAGE_BUCKET}/${path}`,
      body: bytes,
      contentType,
      cacheControl: "31536000",
    });
  }
  await ensureBucket(params.supabase);
  const { error } = await params.supabase.storage
    .from(IMAGE_BUCKET)
    .upload(path, bytes, {
      contentType,
      cacheControl: "31536000",
      upsert: false,
    });
  if (error) throw error;
  return params.supabase.storage.from(IMAGE_BUCKET).getPublicUrl(path).data
    .publicUrl;
}

export async function persistKingmakerListingPhotoPair(params: {
  inventoryItemId: string;
  front: { bytes: ArrayBuffer; sha256: string | null };
  back: { bytes: ArrayBuffer; sha256: string | null };
}): Promise<[string, string]> {
  const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");
  const images = [params.front, params.back].map((image) => {
    const bytes = Buffer.from(image.bytes);
    const hash = sha256(bytes);
    if (
      bytes.length < 1_000 || bytes.length > MAX_IMAGE_BYTES ||
      !bytes.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])) ||
      (image.sha256 && image.sha256 !== hash)
    ) throw new Error("The archived card photo did not match its JPEG receipt.");
    return { bytes, hash };
  });
  if (images[0].hash === images[1].hash) {
    throw new Error("Card front and back must be distinct photos.");
  }
  const pairHash = createHash("sha256").update(images.map(({ hash }) => hash).join("")).digest("hex");
  const prefix = `kingmaker-listing-pairs/${safePart(params.inventoryItemId)}/${pairHash}`;

  if (isR2Configured()) {
    const urls = await Promise.all(images.map(async ({ bytes, hash }, index) => {
      const side = index === 0 ? "front" : "back";
      const url = await uploadToR2({
        key: `${IMAGE_BUCKET}/${prefix}/${side}.jpg`,
        body: bytes,
        contentType: "image/jpeg",
        cacheControl: "31536000",
      });
      const response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
      if (
        !response.ok ||
        response.headers.get("content-type")?.split(";")[0] !== "image/jpeg" ||
        sha256(new Uint8Array(await response.arrayBuffer())) !== hash
      ) throw new Error(`The public card ${side} photo failed R2 read-back.`);
      return url;
    }));
    return [urls[0], urls[1]];
  }

  const supabase = createSupabaseServerClient({ admin: true });
  const bucket = supabase.storage.from(IMAGE_BUCKET);

  const urls = await Promise.all(images.map(async ({ bytes, hash }, index) => {
    const side = index === 0 ? "front" : "back";
    const path = `${prefix}/${side}.jpg`;
    const { error } = await bucket.upload(path, bytes, {
      contentType: "image/jpeg",
      cacheControl: "31536000",
      upsert: false,
    });
    // The same pair can be uploaded by a previous request or a concurrent retry.
    const url = bucket.getPublicUrl(path).data.publicUrl;
    const response = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(10_000) });
    if (
      !response.ok ||
      response.headers.get("content-type")?.split(";")[0] !== "image/jpeg" ||
      sha256(new Uint8Array(await response.arrayBuffer())) !== hash
    ) throw new Error(error?.message || `The public card ${side} photo failed read-back.`);
    return url;
  }));
  return [urls[0], urls[1]];
}

function assignedPair(rows: StoredImageRow[]) {
  const sorted = rows
    .filter((row) => text(row.image_url))
    .sort((left, right) => {
      if (Boolean(left.is_primary) !== Boolean(right.is_primary)) {
        return left.is_primary ? -1 : 1;
      }
      return Number(left.sort_order || 0) - Number(right.sort_order || 0);
    });
  const front =
    sorted.find((row) => /\bfront\b/i.test(row.alt_text || "")) ||
    sorted.find((row) => row.is_primary === true) ||
    sorted[0] ||
    null;
  const back =
    sorted.find(
      (row) =>
        /\bback\b/i.test(row.alt_text || "") &&
        row.image_url !== front?.image_url,
    ) ||
    sorted.find(
      (row) =>
        row.is_primary !== true && row.image_url !== front?.image_url,
    ) ||
    sorted.find((row) => row.image_url !== front?.image_url) ||
    null;
  return {
    frontImageUrl: text(front?.image_url),
    backImageUrl: text(back?.image_url),
  };
}

async function updateExistingRow(params: {
  supabase: SupabaseServerClient;
  inventoryItemId: string;
  previousUrl: string;
  nextUrl: string;
  altText: string;
  sortOrder: number;
  isPrimary: boolean;
}) {
  const { data, error } = await params.supabase
    .from("inventory_images")
    .update({
      image_url: params.nextUrl,
      alt_text: params.altText,
      sort_order: params.sortOrder,
      is_primary: params.isPrimary,
    })
    .eq("inventory_item_id", params.inventoryItemId)
    .eq("image_url", params.previousUrl)
    .select("image_url");
  if (error) throw error;
  return Array.isArray(data) && data.length > 0;
}

async function insertAssignedRow(params: {
  supabase: SupabaseServerClient;
  inventoryItemId: string;
  imageUrl: string;
  altText: string;
  sortOrder: number;
  isPrimary: boolean;
}) {
  const { error } = await params.supabase.from("inventory_images").insert({
    inventory_item_id: params.inventoryItemId,
    image_url: params.imageUrl,
    alt_text: params.altText,
    sort_order: params.sortOrder,
    is_primary: params.isPrimary,
  });
  if (error) throw error;
}

export async function persistNormalizedInstaCompImagePair(params: {
  supabase: SupabaseServerClient;
  storeId: string;
  inventoryItemId: string;
  title: string;
  frontFile: File;
  backFile: File;
  orientation: InstaCompImageOrientationReceipt;
  previousFrontImageUrl?: string | null;
  previousBackImageUrl?: string | null;
}) {
  const [frontImageUrl, backImageUrl] = await Promise.all([
    upload({
      supabase: params.supabase,
      storeId: params.storeId,
      inventoryItemId: params.inventoryItemId,
      side: "front",
      file: params.frontFile,
    }),
    upload({
      supabase: params.supabase,
      storeId: params.storeId,
      inventoryItemId: params.inventoryItemId,
      side: "back",
      file: params.backFile,
    }),
  ]);

  const { data: currentRows, error: currentError } = await params.supabase
    .from("inventory_images")
    .select("image_url,alt_text,sort_order,is_primary")
    .eq("inventory_item_id", params.inventoryItemId)
    .order("sort_order", { ascending: true });
  if (currentError) throw currentError;
  const current = (currentRows || []) as StoredImageRow[];
  const currentPair = assignedPair(current);
  const previousFront =
    text(params.previousFrontImageUrl) || currentPair.frontImageUrl;
  const previousBack =
    text(params.previousBackImageUrl) || currentPair.backImageUrl;

  if (!current.length) {
    const { error: insertError } = await params.supabase
      .from("inventory_images")
      .insert([
        {
          inventory_item_id: params.inventoryItemId,
          image_url: frontImageUrl,
          alt_text: `${params.title} front`,
          sort_order: 0,
          is_primary: true,
        },
        {
          inventory_item_id: params.inventoryItemId,
          image_url: backImageUrl,
          alt_text: `${params.title} back`,
          sort_order: 1,
          is_primary: false,
        },
      ]);
    if (insertError) throw insertError;
  } else {
    const { error: primaryResetError } = await params.supabase
      .from("inventory_images")
      .update({ is_primary: false })
      .eq("inventory_item_id", params.inventoryItemId);
    if (primaryResetError) throw primaryResetError;

    const frontUpdated = previousFront
      ? await updateExistingRow({
          supabase: params.supabase,
          inventoryItemId: params.inventoryItemId,
          previousUrl: previousFront,
          nextUrl: frontImageUrl,
          altText: `${params.title} front`,
          sortOrder: 0,
          isPrimary: true,
        })
      : false;
    if (!frontUpdated) {
      await insertAssignedRow({
        supabase: params.supabase,
        inventoryItemId: params.inventoryItemId,
        imageUrl: frontImageUrl,
        altText: `${params.title} front`,
        sortOrder: 0,
        isPrimary: true,
      });
    }

    const backUpdated = previousBack
      ? await updateExistingRow({
          supabase: params.supabase,
          inventoryItemId: params.inventoryItemId,
          previousUrl: previousBack,
          nextUrl: backImageUrl,
          altText: `${params.title} back`,
          sortOrder: 1,
          isPrimary: false,
        })
      : false;
    if (!backUpdated) {
      await insertAssignedRow({
        supabase: params.supabase,
        inventoryItemId: params.inventoryItemId,
        imageUrl: backImageUrl,
        altText: `${params.title} back`,
        sortOrder: 1,
        isPrimary: false,
      });
    }
  }

  const { data: verifiedRows, error: verifyError } = await params.supabase
    .from("inventory_images")
    .select("image_url,alt_text,sort_order,is_primary")
    .eq("inventory_item_id", params.inventoryItemId)
    .order("sort_order", { ascending: true });
  if (verifyError) throw verifyError;
  const verified = assignedPair((verifiedRows || []) as StoredImageRow[]);
  if (
    verified.frontImageUrl !== frontImageUrl ||
    verified.backImageUrl !== backImageUrl
  ) {
    throw new Error(
      "Normalized image persistence failed its front/back read-back verification.",
    );
  }

  const { data: item, error: itemError } = await params.supabase
    .from("inventory_items")
    .select("metadata")
    .eq("id", params.inventoryItemId)
    .eq("store_id", params.storeId)
    .maybeSingle();
  if (itemError) throw itemError;
  const metadata =
    item?.metadata &&
    typeof item.metadata === "object" &&
    !Array.isArray(item.metadata)
      ? (item.metadata as Record<string, unknown>)
      : {};
  const instacomp =
    metadata.instacomp &&
    typeof metadata.instacomp === "object" &&
    !Array.isArray(metadata.instacomp)
      ? (metadata.instacomp as Record<string, unknown>)
      : {};
  const checkedAt = new Date().toISOString();
  const { error: metadataError } = await params.supabase
    .from("inventory_items")
    .update({
      metadata: {
        ...metadata,
        instacomp: {
          ...instacomp,
          frontImageUrl,
          backImageUrl,
          hasBackImage: true,
          imageOrientation: params.orientation,
          imageOrientationVerified: params.orientation.status === "completed",
          imageOrientationNormalizedAt:
            params.orientation.status === "completed" ? checkedAt : null,
          imageOrientationPersisted: params.orientation.status === "completed",
          imagePersistenceVerified: true,
        },
      },
      updated_at: checkedAt,
    })
    .eq("id", params.inventoryItemId)
    .eq("store_id", params.storeId);
  if (metadataError) throw metadataError;

  return {
    frontImageUrl,
    backImageUrl,
    verified: true,
    preservedAdditionalImages: Math.max(0, current.length - 2),
  };
}
