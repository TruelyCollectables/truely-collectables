import {
  ensureAccountStoreMembership,
  getAuthenticatedAccountFromRequest,
} from "../../../../lib/kingmaker-local-auth";
import { kingmakerMacRequest } from "../../../../lib/kingmaker-mac-server";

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

export async function GET(request: Request) {
  try {
    const account = await requireSeller(request);
    if (!account) {
      return Response.json({ ok: false, error: "Seller login is required." }, { status: 401 });
    }
    const { searchParams } = new URL(request.url);
    const tool = String(searchParams.get("tool") || "").trim();
    if (tool === "smart-repricer") {
      const data = await kingmakerMacRequest<Record<string, unknown>>(
        "/v1/kingmaker/accounting/smart-repricer",
      );
      return Response.json(data);
    }
    if (tool === "pull-sheet") {
      const hours = Math.max(1, Math.min(720, Number(searchParams.get("hours") || 48)));
      const data = await kingmakerMacRequest<Record<string, unknown>>(
        `/v1/kingmaker/accounting/pull-sheet?hours=${encodeURIComponent(String(hours))}`,
      );
      return Response.json(data);
    }
    return Response.json({ ok: false, error: "Unknown tool." }, { status: 400 });
  } catch (error) {
    return Response.json(
      { ok: false, error: error instanceof Error ? error.message : "Power tool request failed." },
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
    const tool = String(body.tool || "").trim();
    const allowed: Record<string, string> = {
      "merge-pending-dupes": "/v1/kingmaker/accounting/merge-pending-dupes",
      "refresh-stale": "/v1/kingmaker/accounting/refresh-stale",
      "bulk-auction": "/v1/kingmaker/accounting/bulk-auction",
    };
    const path = allowed[tool];
    if (!path) {
      return Response.json({ ok: false, error: "Unknown tool action." }, { status: 400 });
    }
    const data = await kingmakerMacRequest<Record<string, unknown>>(path, {
      method: "POST",
      body: JSON.stringify(body),
    });
    return Response.json(data);
  } catch (error) {
    return Response.json(
      { ok: false, error: error instanceof Error ? error.message : "Power tool action failed." },
      { status: 500 },
    );
  }
}
