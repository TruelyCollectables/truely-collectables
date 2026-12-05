import { NextRequest, NextResponse } from "next/server";
import { getAuthenticatedAccountFromRequest } from "../../../../lib/kingmaker-local-auth";
import {
  fetchInstaCompAiLocalInventoryImage,
  fetchInstaCompAiLocalScanImage,
} from "../../../../lib/instacomp-ai-local";
import {
  DEFAULT_R2_PUBLIC_BASE_URL,
  rewriteLegacySupabaseImageUrl,
} from "../../../../lib/r2-storage";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  const account = await getAuthenticatedAccountFromRequest(request);
  if (!account) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const rawExternalUrl = String(request.nextUrl.searchParams.get("url") || "").trim();
  if (rawExternalUrl) {
    const normalizedUrl = rewriteLegacySupabaseImageUrl(rawExternalUrl) || rawExternalUrl;
    if (!normalizedUrl.startsWith(`${DEFAULT_R2_PUBLIC_BASE_URL}/`)) {
      return NextResponse.json({ error: "Only R2 product image URLs are allowed." }, { status: 400 });
    }
    try {
      const upstream = await fetch(normalizedUrl, {
        cache: "no-store",
        signal: AbortSignal.timeout(15_000),
      });
      if (!upstream.ok) {
        return NextResponse.json(
          { error: `R2 image returned HTTP ${upstream.status}.` },
          { status: upstream.status === 404 ? 404 : 502, headers: { "Cache-Control": "no-store" } },
        );
      }
      const contentType = String(upstream.headers.get("content-type") || "image/jpeg");
      return new NextResponse(await upstream.arrayBuffer(), {
        status: 200,
        headers: {
          "content-type": contentType.startsWith("image/") ? contentType : "image/jpeg",
          "cache-control": "private, max-age=300",
          "x-content-type-options": "nosniff",
        },
      });
    } catch (error) {
      return NextResponse.json(
        { error: error instanceof Error ? error.message : "Could not load R2 image." },
        { status: 502, headers: { "Cache-Control": "no-store" } },
      );
    }
  }

  const scanId = String(request.nextUrl.searchParams.get("scanId") || "").trim();
  const inventoryItemId = String(request.nextUrl.searchParams.get("inventoryItemId") || "").trim();
  const side = String(request.nextUrl.searchParams.get("side") || "")
    .trim()
    .toLowerCase();
  if ((!scanId && !inventoryItemId) || (side !== "front" && side !== "back")) {
    return NextResponse.json(
      { error: "scanId or inventoryItemId and side=front|back are required." },
      { status: 400 },
    );
  }

  try {
    const file = scanId
      ? request.nextUrl.searchParams.get("view") === "upright"
        ? await fetchInstaCompAiLocalScanImage({ scanId, side, timeoutMs: 10_000, upright: "manual" }).catch(() =>
            fetchInstaCompAiLocalScanImage({ scanId, side, timeoutMs: 10_000 }),
          )
        : await fetchInstaCompAiLocalScanImage({ scanId, side, timeoutMs: 10_000 })
      : await fetchInstaCompAiLocalInventoryImage({
          inventoryItemId,
          side,
          timeoutMs: 10_000,
        });
    return new NextResponse(await file.arrayBuffer(), {
      status: 200,
      headers: {
        "content-type": file.type || "image/jpeg",
        "cache-control": "private, max-age=300",
        "x-content-type-options": "nosniff",
      },
    });
  } catch (error) {
    return NextResponse.json(
      {
        error:
          error instanceof Error
            ? error.message
            : "Mac-local scan image could not be loaded.",
      },
      { status: 404, headers: { "Cache-Control": "no-store" } },
    );
  }
}
