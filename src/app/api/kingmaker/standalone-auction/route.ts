import { randomUUID } from "node:crypto";
import { ensureAccountStoreMembership, getAuthenticatedAccountFromRequest } from "../../../../lib/kingmaker-local-auth";
import { kingmakerMacRequest } from "../../../../lib/kingmaker-mac-server";
import { uploadToR2 } from "../../../../lib/r2-storage";

export const dynamic = "force-dynamic";

async function requireSeller(request: Request) {
  const account = await getAuthenticatedAccountFromRequest(request);
  if (!account) return null;
  await ensureAccountStoreMembership({
    accountId: account.id,
    role: "seller",
    status: "active",
  });
  return account;
}

async function identifyAuctionCard(frontBytes: Uint8Array, frontMime: string, backBytes?: Uint8Array | null, backMime?: string) {
  const apiKey = process.env.GEMINI_API_KEY?.trim() || process.env.GOOGLE_GEMINI_API_KEY?.trim();
  if (!apiKey) {
    return {
      title: "Sports Trading Card",
      player: "",
      sport: "Baseball",
      year: "",
      cardNumber: "",
      description: "Exact card shown in photos. Combined shipping available on all auction wins!",
    };
  }

  const parts: Array<Record<string, unknown>> = [
    {
      text: [
        "You are reading a raw sports trading card (front and optional back) for a standalone eBay auction listing.",
        "Return ONLY valid JSON with keys: title, player, sport, year, cardNumber, description.",
        "- title: clean eBay auction title <= 80 characters: {Year} {Brand/Set} {Parallel/Insert if any} #{CardNumber} {Player} {RC if rookie} {Auto if autographed}.",
        "- sport: one of Baseball, Ice Hockey, Basketball, Football, Soccer.",
        "- year: exact season/year on card (e.g. 2026 or 2025-26).",
        "- cardNumber: exact card number without # (e.g. H123 or 45).",
        "- description: 1-2 short sentences describing the exact card shown in photos with combined shipping note.",
      ].join("\n"),
    },
    {
      inline_data: {
        mime_type: frontMime || "image/jpeg",
        data: Buffer.from(frontBytes).toString("base64"),
      },
    },
  ];

  if (backBytes && backBytes.length > 0) {
    parts.push({
      inline_data: {
        mime_type: backMime || "image/jpeg",
        data: Buffer.from(backBytes).toString("base64"),
      },
    });
  }

  const model = process.env.OBBFB_GEMINI_MODEL?.trim() || "gemini-3.1-flash-lite";
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ role: "user", parts }],
        generationConfig: {
          temperature: 0.1,
          responseMimeType: "application/json",
        },
      }),
      signal: AbortSignal.timeout(25_000),
    },
  );
  if (!res.ok) {
    throw new Error(`Card vision failed (${res.status}).`);
  }
  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text || "{}";
  const parsed = JSON.parse(rawText.replace(/^```json\s*|\s*```$/g, "").trim()) as Record<string, unknown>;
  const title = String(parsed.title || "Sports Trading Card").replace(/\s+/g, " ").trim().slice(0, 80);
  return {
    title,
    player: String(parsed.player || "").trim(),
    sport: String(parsed.sport || "Baseball").trim(),
    year: String(parsed.year || "").trim(),
    cardNumber: String(parsed.cardNumber || "").replace(/^#/, "").trim(),
    description:
      String(parsed.description || "").trim() ||
      `${title}. Exact card shown in photos. Combined shipping available on all auction wins!`,
  };
}

export async function POST(request: Request) {
  try {
    const account = await requireSeller(request);
    if (!account) {
      return Response.json({ ok: false, error: "Seller login is required." }, { status: 401 });
    }

    const contentType = request.headers.get("content-type") || "";

    // Mode 1: Prep a dropped front/back image pair (R2 upload + Vision read, ZERO Kingmaker DB writes)
    if (contentType.includes("multipart/form-data")) {
      const form = await request.formData();
      const frontFile = form.get("front");
      const backFile = form.get("back");
      if (!(frontFile instanceof File)) {
        return Response.json({ ok: false, error: "Front card image is required." }, { status: 400 });
      }
      const frontBytes = new Uint8Array(await frontFile.arrayBuffer());
      const frontMime = frontFile.type || "image/jpeg";
      const backBytes = backFile instanceof File ? new Uint8Array(await backFile.arrayBuffer()) : null;
      const backMime = backFile instanceof File ? backFile.type || "image/jpeg" : undefined;

      const dropId = randomUUID();
      const dateTag = new Date().toISOString().slice(0, 10);
      const frontExt = frontMime.includes("png") ? "png" : frontMime.includes("webp") ? "webp" : "jpg";
      const backExt = backMime?.includes("png") ? "png" : backMime?.includes("webp") ? "webp" : "jpg";

      const [frontImageUrl, backImageUrl, vision] = await Promise.all([
        uploadToR2({
          key: `auction-drops/${dateTag}/${dropId}/front.${frontExt}`,
          body: frontBytes,
          contentType: frontMime,
        }),
        backBytes
          ? uploadToR2({
              key: `auction-drops/${dateTag}/${dropId}/back.${backExt}`,
              body: backBytes,
              contentType: backMime || "image/jpeg",
            })
          : Promise.resolve(null),
        identifyAuctionCard(frontBytes, frontMime, backBytes, backMime),
      ]);

      return Response.json({
        ok: true,
        card: {
          id: dropId,
          frontImageUrl,
          backImageUrl,
          ...vision,
        },
      });
    }

    // Mode 2: Launch / Schedule selected standalone auctions directly on eBay
    const body = (await request.json().catch(() => ({}))) as Record<string, unknown>;
    if (body.action === "launch") {
      const items = Array.isArray(body.items) ? body.items : [];
      if (!items.length) {
        return Response.json({ ok: false, error: "No auction cards selected." }, { status: 400 });
      }
      const data = await kingmakerMacRequest<Record<string, unknown>>(
        "/v1/kingmaker/accounting/standalone-auction-launch",
        {
          method: "POST",
          body: JSON.stringify({ items }),
        },
      );
      return Response.json(data);
    }

    return Response.json({ ok: false, error: "Unsupported request." }, { status: 400 });
  } catch (error) {
    return Response.json(
      { ok: false, error: error instanceof Error ? error.message : "Standalone auction error." },
      { status: 500 },
    );
  }
}
