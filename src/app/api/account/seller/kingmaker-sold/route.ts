import {
  ensureAccountStoreMembership,
  getAuthenticatedAccountFromRequest,
} from "../../../../../lib/kingmaker-local-auth";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function resolveMacBaseUrl() {
  const raw = String(
    process.env.INSTACOMP_AI_LOCAL_URL ||
      "https://instacomp.truelycollectables.com",
  )
    .trim()
    .replace(/\/+$/, "");
  return raw;
}

export async function GET(request: Request) {
  try {
    const account = await getAuthenticatedAccountFromRequest(request);
    if (!account) {
      return Response.json({ ok: false, error: "Unauthorized" }, { status: 401 });
    }
    await ensureAccountStoreMembership({
      accountId: account.id,
      role: "seller",
      status: "active",
    });

    const baseUrl = resolveMacBaseUrl();
    const apiKey = String(
      process.env.INSTACOMP_AI_LOCAL_KEY ||
        process.env.INSTACOMP_AI_API_KEY ||
        "",
    ).trim();
    const headers: Record<string, string> = { Accept: "application/json" };
    if (apiKey) headers["X-InstaComp-AI-Key"] = apiKey;

    const resp = await fetch(`${baseUrl}/v1/obbfb-market-comp/sold-history`, {
      method: "GET",
      headers,
      cache: "no-store",
      signal: AbortSignal.timeout(20_000),
    });
    const data = await resp.json().catch(() => null);
    if (!resp.ok || !data || data.ok !== true) {
      return Response.json(
        {
          ok: false,
          error:
            (data && (data.error || data.detail)) ||
            `Sold history unavailable (HTTP ${resp.status})`,
        },
        { status: resp.status >= 400 ? resp.status : 502 },
      );
    }

    return Response.json(data, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (error) {
    return Response.json(
      {
        ok: false,
        error:
          error instanceof Error
            ? error.message
            : "Could not load Kingmaker sold history.",
      },
      { status: 500 },
    );
  }
}
