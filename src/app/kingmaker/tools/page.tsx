"use client";

import { useEffect, useState } from "react";
import { getFreshAccountSession } from "../../account/account-session";

type PullItem = {
  orderLineId: string;
  ebayListingId?: string | null;
  mercariId?: string | null;
  quantity: number;
  delistState: string;
  soldAt: string;
  title: string;
  sku?: string | null;
  salePrice?: number | null;
  channel: string;
  imageUrl?: string | null;
};

type RepricerCandidate = {
  inventory_item_id: string;
  title: string;
  current_price: number;
  recommended_price: number;
  gain: number;
  lowest_active_shipped: number;
  comp_count: number;
};

type RepricerData = {
  ready?: boolean;
  generated_at?: string;
  audited_recent_count?: number;
  lift_candidates_count?: number;
  lift_total_upside?: number;
  lift_candidates?: RepricerCandidate[];
  stale_active_count?: number;
  stale_days_threshold?: number;
  message?: string;
};

type DupeGroup = {
  title: string;
  keeperId: string;
  mergedIds: string[];
  newQuantity: number;
};

function money(val: number | null | undefined) {
  const n = Number(val || 0);
  return Number.isFinite(n) ? `$${n.toFixed(2)}` : "$0.00";
}

export default function KingmakerPowerToolsPage() {
  const [hours, setHours] = useState(48);
  const [pullItems, setPullItems] = useState<PullItem[]>([]);
  const [repricer, setRepricer] = useState<RepricerData | null>(null);
  const [dupes, setDupes] = useState<DupeGroup[]>([]);
  const [staleSample, setStaleSample] = useState<Array<{ id: string; title: string; price: number; created_at: string }>>([]);
  const [staleCount, setStaleCount] = useState<number | null>(null);
  const [auctionIds, setAuctionIds] = useState("");
  const [auctionStart, setAuctionStart] = useState("0.01");
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  async function authHeaders(json = false) {
    const session = await getFreshAccountSession(5 * 60, false);
    if (!session?.access_token) throw new Error("Kingmaker seller login is required.");
    const h: Record<string, string> = { Authorization: `Bearer ${session.access_token}` };
    if (json) h["Content-Type"] = "application/json";
    return h;
  }

  async function loadAll(selectedHours = hours) {
    setBusy("load");
    setError("");
    try {
      const h = await authHeaders(false);
      const [pullRes, repRes, dupeRes, staleRes] = await Promise.all([
        fetch(`/api/kingmaker/power-tools?tool=pull-sheet&hours=${selectedHours}`, { headers: h, cache: "no-store" }),
        fetch("/api/kingmaker/power-tools?tool=smart-repricer", { headers: h, cache: "no-store" }),
        fetch("/api/kingmaker/power-tools", {
          method: "POST",
          headers: { ...h, "Content-Type": "application/json" },
          body: JSON.stringify({ tool: "merge-pending-dupes", apply: false }),
        }),
        fetch("/api/kingmaker/power-tools", {
          method: "POST",
          headers: { ...h, "Content-Type": "application/json" },
          body: JSON.stringify({ tool: "refresh-stale", stale_days: 45, limit: 25, apply: false }),
        }),
      ]);
      const pullData = await pullRes.json().catch(() => ({}));
      const repData = await repRes.json().catch(() => ({}));
      const dupeData = await dupeRes.json().catch(() => ({}));
      const staleData = await staleRes.json().catch(() => ({}));
      if (pullData.ok) setPullItems(pullData.items || []);
      if (repData.ok) setRepricer(repData);
      if (dupeData.ok) setDupes(dupeData.groups || []);
      if (staleData.ok) {
        setStaleCount(Number(staleData.eligible_count || 0));
        setStaleSample(staleData.sample || []);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load Power Tools.");
    } finally {
      setBusy(null);
    }
  }

  useEffect(() => {
    void loadAll(48);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function runMergeDupes() {
    if (!window.confirm(`Merge ${dupes.length} duplicate group(s) in Resale Pending into combined quantities?`)) return;
    setBusy("merge");
    setError("");
    setNotice("");
    try {
      const h = await authHeaders(true);
      const res = await fetch("/api/kingmaker/power-tools", {
        method: "POST",
        headers: h,
        body: JSON.stringify({ tool: "merge-pending-dupes", apply: true }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || "Merge failed.");
      setNotice(`Merged ${data.duplicate_groups} duplicate group(s) cleanly.`);
      await loadAll(hours);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Merge failed.");
    } finally {
      setBusy(null);
    }
  }

  async function runRefreshStale() {
    if (!window.confirm("End & Sell Similar up to 25 stale 45d+ eBay listings now?")) return;
    setBusy("stale");
    setError("");
    setNotice("");
    try {
      const h = await authHeaders(true);
      const res = await fetch("/api/kingmaker/power-tools", {
        method: "POST",
        headers: h,
        body: JSON.stringify({ tool: "refresh-stale", stale_days: 45, limit: 25, apply: true }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || "Stale refresh failed.");
      setNotice(`Refreshed ${data.refreshed_count} stale eBay listing(s) (${data.failed_count} failed).`);
      await loadAll(hours);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Stale refresh failed.");
    } finally {
      setBusy(null);
    }
  }

  async function runBulkAuction(apply: boolean) {
    const ids = auctionIds.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
    if (!ids.length) {
      setError("Paste one or more inventory item IDs first.");
      return;
    }
    if (apply && !window.confirm(`Launch ${ids.length} LIVE 7-day eBay auction(s) starting at $${auctionStart}?`)) return;
    setBusy("auction");
    setError("");
    setNotice("");
    try {
      const h = await authHeaders(true);
      const res = await fetch("/api/kingmaker/power-tools", {
        method: "POST",
        headers: h,
        body: JSON.stringify({
          tool: "bulk-auction",
          inventory_item_ids: ids,
          start_price: Number(auctionStart || 0.01),
          apply,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.ok) throw new Error(data.error || "Auction request failed.");
      setNotice(
        apply
          ? `Launched ${data.launched} LIVE eBay auction(s) (${data.failed} failed).`
          : `Preview ready: ${data.count} card(s) queued for 7-day eBay auctions.`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Auction action failed.");
    } finally {
      setBusy(null);
    }
  }

  return (
    <main className="mx-auto max-w-[1250px] space-y-6 p-6 text-white">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-xs font-black uppercase tracking-[0.24em] text-emerald-300">KINGMAKER POWER TOOLS</p>
          <h1 className="mt-1 text-2xl font-black">Pull Sheet, Smart Repricer, Dupe Merge & Stale Refresh</h1>
        </div>
        <button
          type="button"
          disabled={Boolean(busy)}
          onClick={() => void loadAll(hours)}
          className="rounded-xl bg-emerald-400 px-4 py-2 text-sm font-black text-slate-950 disabled:opacity-50"
        >
          {busy === "load" ? "Refreshing…" : "Refresh All"}
        </button>
      </div>

      {notice ? (
        <div className="rounded-xl border border-emerald-500/50 bg-emerald-950/60 px-4 py-3 text-sm font-bold text-emerald-200">
          {notice}
        </div>
      ) : null}
      {error ? (
        <div className="rounded-xl border border-red-500/50 bg-red-950/60 px-4 py-3 text-sm font-bold text-red-200">
          {error}
        </div>
      ) : null}

      {/* 1. Live Sales Pull Sheet */}
      <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-lg font-black">Sales Pull Sheet & Delist Proof</h2>
            <p className="text-xs text-slate-400">Recent sales with photos, SKUs, and cross-marketplace delist confirmation.</p>
          </div>
          <div className="flex items-center gap-2">
            {[24, 48, 168].map((hOpt) => (
              <button
                key={hOpt}
                type="button"
                onClick={() => {
                  setHours(hOpt);
                  void loadAll(hOpt);
                }}
                className={`rounded-lg px-3 py-1.5 text-xs font-black ${
                  hours === hOpt ? "bg-emerald-400 text-slate-950" : "border border-slate-700 bg-slate-950 text-slate-300"
                }`}
              >
                {hOpt === 168 ? "7 Days" : `${hOpt}h`}
              </button>
            ))}
            <button
              type="button"
              onClick={() => window.print()}
              className="rounded-lg border border-slate-600 bg-slate-800 px-3 py-1.5 text-xs font-black text-white"
            >
              Print Pull Sheet
            </button>
          </div>
        </div>
        <div className="mt-4 space-y-2">
          {pullItems.length === 0 ? (
            <p className="text-sm text-slate-400">No sold items in the selected window.</p>
          ) : (
            pullItems.slice(0, 30).map((it) => (
              <div key={it.orderLineId} className="flex items-center justify-between gap-4 rounded-xl border border-slate-800 bg-slate-950/70 p-3">
                <div className="flex items-center gap-3 min-w-0">
                  {it.imageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={it.imageUrl} alt="" className="h-12 w-10 rounded object-cover border border-slate-700 shrink-0" />
                  ) : null}
                  <div className="min-w-0">
                    <p className="truncate text-sm font-bold">{it.title}</p>
                    <p className="text-xs text-slate-400">
                      {it.channel} · Qty {it.quantity} · {money(it.salePrice)} · SKU {it.sku || "—"} · {it.soldAt?.slice(0, 16).replace("T", " ")}
                    </p>
                  </div>
                </div>
                <span className="shrink-0 rounded-full bg-emerald-950 px-3 py-1 text-xs font-black text-emerald-300 border border-emerald-700/60">
                  {it.delistState}
                </span>
              </div>
            ))
          )}
        </div>
      </section>

      {/* 2. Nightly Smart Repricer */}
      <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
        <h2 className="text-lg font-black">Nightly Smart Repricer (Runs Daily at 7:30 AM)</h2>
        {!repricer || !repricer.ready ? (
          <p className="mt-2 text-sm text-slate-400">
            {repricer?.message || "Waiting for the first 7:30 AM repricer snapshot (also included in your 8:00 AM Unsworth email)."}
          </p>
        ) : (
          <div className="mt-3 space-y-3">
            <p className="text-sm font-bold text-emerald-300">
              {repricer.lift_candidates_count || 0} underpriced cards found across {repricer.audited_recent_count || 0} audited (
              +{money(repricer.lift_total_upside)} upside) · {repricer.stale_active_count || 0} stale 45d+ cards
            </p>
            {(repricer.lift_candidates || []).slice(0, 15).map((c) => (
              <div key={c.inventory_item_id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-800 bg-slate-950/70 px-3 py-2 text-xs">
                <span className="font-bold">{c.title}</span>
                <span className="font-black text-emerald-300">
                  {money(c.current_price)} → {money(c.recommended_price)} (+{money(c.gain)} · lowest active {money(c.lowest_active_shipped)})
                </span>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* 3. Auto-Merge Pending Duplicates + 4. Stale 45d+ Refresher */}
      <div className="grid gap-6 md:grid-cols-2">
        <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-black">Auto-Merge Pending Dupes</h2>
              <p className="text-xs text-slate-400">{dupes.length} duplicate draft group(s) detected in Resale Pending.</p>
            </div>
            <button
              type="button"
              disabled={Boolean(busy) || dupes.length === 0}
              onClick={() => void runMergeDupes()}
              className="rounded-xl bg-amber-300 px-4 py-2 text-xs font-black text-slate-950 disabled:opacity-40"
            >
              {busy === "merge" ? "Merging…" : `Merge ${dupes.length} Group(s)`}
            </button>
          </div>
          <div className="mt-3 space-y-2">
            {dupes.length === 0 ? (
              <p className="text-xs text-slate-400">Zero duplicates in Resale Pending.</p>
            ) : (
              dupes.map((g) => (
                <div key={g.keeperId} className="rounded-lg border border-slate-800 bg-slate-950/70 p-2.5 text-xs">
                  <p className="font-bold">{g.title}</p>
                  <p className="text-amber-300 font-semibold">Combines into Qty {g.newQuantity}</p>
                </div>
              ))
            )}
          </div>
        </section>

        <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="text-lg font-black">End & Sell Similar (45d+ Stale)</h2>
              <p className="text-xs text-slate-400">{staleCount ?? 0} active eBay listings eligible for fresh relist boost.</p>
            </div>
            <button
              type="button"
              disabled={Boolean(busy) || !staleCount}
              onClick={() => void runRefreshStale()}
              className="rounded-xl bg-sky-300 px-4 py-2 text-xs font-black text-slate-950 disabled:opacity-40"
            >
              {busy === "stale" ? "Refreshing…" : "Refresh Stale (Up to 25)"}
            </button>
          </div>
          <div className="mt-3 space-y-2">
            {staleSample.length === 0 ? (
              <p className="text-xs text-slate-400">No 45d+ stale eBay offers right now.</p>
            ) : (
              staleSample.slice(0, 8).map((s) => (
                <div key={s.id} className="flex justify-between gap-2 rounded-lg border border-slate-800 bg-slate-950/70 p-2.5 text-xs">
                  <span className="truncate font-bold">{s.title}</span>
                  <span className="shrink-0 text-slate-300">{money(s.price)} · {s.created_at}</span>
                </div>
              ))
            )}
          </div>
        </section>
      </div>

      {/* 5. 1-Click Bulk Auction Launcher */}
      <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5">
        <h2 className="text-lg font-black">1-Click Bulk eBay Auction Launcher (7-Day Combined Shipping)</h2>
        <p className="mt-1 text-xs text-slate-400">
          Paste Kingmaker inventory item IDs (comma or newline separated) to launch 7-day eBay auctions with Auction Cards Combined Shipping ($1.99).
        </p>
        <textarea
          value={auctionIds}
          onChange={(e) => setAuctionIds(e.target.value)}
          rows={3}
          placeholder="Paste inventory_item_id values here..."
          className="mt-3 w-full rounded-xl border border-slate-700 bg-slate-950 p-3 text-xs font-mono text-white"
        />
        <div className="mt-3 flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-xs font-bold text-slate-300">
            Default Start ($)
            <input
              type="text"
              value={auctionStart}
              onChange={(e) => setAuctionStart(e.target.value)}
              className="w-20 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs font-black text-white"
            />
          </label>
          <button
            type="button"
            disabled={Boolean(busy)}
            onClick={() => void runBulkAuction(false)}
            className="rounded-xl border border-slate-600 bg-slate-800 px-4 py-2 text-xs font-black text-white"
          >
            Preview Auction Batch
          </button>
          <button
            type="button"
            disabled={Boolean(busy)}
            onClick={() => void runBulkAuction(true)}
            className="rounded-xl bg-emerald-400 px-4 py-2 text-xs font-black text-slate-950"
          >
            Launch Live eBay Auctions
          </button>
        </div>
      </section>
    </main>
  );
}
