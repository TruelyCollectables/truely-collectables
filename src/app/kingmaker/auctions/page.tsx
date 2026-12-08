"use client";

import { useRef, useState } from "react";
import { getFreshAccountSession } from "../../account/account-session";

type AuctionCard = {
  id: string;
  selected: boolean;
  frontImageUrl: string;
  backImageUrl: string | null;
  title: string;
  player: string;
  sport: string;
  year: string;
  cardNumber: string;
  description: string;
  startPrice: string;
  status: "ready" | "launching" | "live" | "error";
  ebayListingId?: string | null;
  ebayUrl?: string | null;
  scheduledStartUtc?: string | null;
  error?: string | null;
};

type FilePair = { front: File; back: File | null };

function sortFilesNaturally(files: File[]): File[] {
  return [...files].sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }),
  );
}

function pairDroppedFiles(files: File[], pairedMode: boolean): FilePair[] {
  const images = sortFilesNaturally(
    files.filter((f) => f.type.startsWith("image/") || /\.(jpe?g|png|webp|heic)$/i.test(f.name)),
  );
  if (!pairedMode) {
    return images.map((front) => ({ front, back: null }));
  }
  const pairs: FilePair[] = [];
  for (let i = 0; i < images.length; i += 2) {
    pairs.push({ front: images[i], back: images[i + 1] || null });
  }
  return pairs;
}

function defaultScheduleInputValue() {
  const d = new Date(Date.now() + 2 * 60 * 60 * 1000);
  d.setMinutes(0, 0, 0);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function KingmakerStandaloneAuctionsPage() {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [pairedMode, setPairedMode] = useState(true);
  const [cards, setCards] = useState<AuctionCard[]>([]);
  const [defaultStartPrice, setDefaultStartPrice] = useState("0.01");
  const [duration, setDuration] = useState<"DAYS_3" | "DAYS_5" | "DAYS_7" | "DAYS_10">("DAYS_7");
  const [scheduleEnabled, setScheduleEnabled] = useState(false);
  const [scheduleLocal, setScheduleLocal] = useState(defaultScheduleInputValue);
  const [staggerMinutes, setStaggerMinutes] = useState(0);
  const [prepProgress, setPrepProgress] = useState<{ done: number; total: number } | null>(null);
  const [launching, setLaunching] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  async function authHeaders(json = false) {
    const session = await getFreshAccountSession(5 * 60, false);
    if (!session?.access_token) throw new Error("Kingmaker seller login is required.");
    const h: Record<string, string> = { Authorization: `Bearer ${session.access_token}` };
    if (json) h["Content-Type"] = "application/json";
    return h;
  }

  async function handleFiles(fileList: FileList | File[]) {
    const pairs = pairDroppedFiles(Array.from(fileList), pairedMode);
    if (!pairs.length) {
      setError("Drop image files (.jpg, .png, .webp) for your auction cards.");
      return;
    }
    setError("");
    setNotice("");
    setPrepProgress({ done: 0, total: pairs.length });

    try {
      const h = await authHeaders(false);
      let done = 0;
      const concurrency = 4;
      let cursor = 0;
      const prepped: AuctionCard[] = [];
      const prepErrors: string[] = [];

      async function worker() {
        while (cursor < pairs.length) {
          const idx = cursor++;
          const pair = pairs[idx];
          try {
            const fd = new FormData();
            fd.append("front", pair.front);
            if (pair.back) fd.append("back", pair.back);
            const res = await fetch("/api/kingmaker/standalone-auction", {
              method: "POST",
              headers: h,
              body: fd,
            });
            const data = await res.json().catch(() => ({}));
            if (!res.ok || !data.ok || !data.card) {
              throw new Error(data.error || `Failed on ${pair.front.name}`);
            }
            const c = data.card;
            prepped[idx] = {
              id: c.id,
              selected: true,
              frontImageUrl: c.frontImageUrl,
              backImageUrl: c.backImageUrl || null,
              title: c.title || pair.front.name,
              player: c.player || "",
              sport: c.sport || "Baseball",
              year: c.year || "",
              cardNumber: c.cardNumber || "",
              description: c.description || "",
              startPrice: defaultStartPrice,
              status: "ready",
            };
          } catch (err) {
            prepErrors.push(`${pair.front.name}: ${err instanceof Error ? err.message : "prep failed"}`);
          } finally {
            done += 1;
            setPrepProgress({ done, total: pairs.length });
          }
        }
      }

      await Promise.all(Array.from({ length: Math.min(concurrency, pairs.length) }, () => worker()));
      const valid = prepped.filter(Boolean);
      if (valid.length) {
        setCards((prev) => [...prev, ...valid]);
        setNotice(`Prepped ${valid.length} auction card${valid.length === 1 ? "" : "s"} (NOT added to Kingmaker inventory).`);
      }
      if (prepErrors.length) {
        setError(prepErrors.slice(0, 4).join(" | "));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not prep dropped cards.");
    } finally {
      setPrepProgress(null);
    }
  }

  function applyStartPriceToAll(priceStr: string) {
    setDefaultStartPrice(priceStr);
    setCards((prev) =>
      prev.map((c) => (c.status === "live" ? c : { ...c, startPrice: priceStr })),
    );
  }

  async function launchSelectedAuctions() {
    const targets = cards.filter((c) => c.selected && c.status !== "live");
    if (!targets.length) {
      setError("Select at least one ready card to launch.");
      return;
    }

    let baseStartMs: number | null = null;
    if (scheduleEnabled) {
      const parsed = new Date(scheduleLocal);
      if (Number.isNaN(parsed.getTime()) || parsed.getTime() < Date.now() + 60_000) {
        setError("Scheduled start time must be at least 1 minute in the future.");
        return;
      }
      baseStartMs = parsed.getTime();
    }

    const actionWord = scheduleEnabled
      ? `SCHEDULE ${targets.length} eBay auction(s) starting ${new Date(baseStartMs!).toLocaleString()}`
      : `LAUNCH ${targets.length} LIVE eBay auction(s) immediately`;
    if (!window.confirm(`${actionWord} (${duration.replace("DAYS_", "")}-day duration, Combined Shipping $1.99)? These will NOT enter Kingmaker inventory.`)) {
      return;
    }

    setLaunching(true);
    setError("");
    setNotice("");
    const targetIds = new Set(targets.map((t) => t.id));
    setCards((prev) =>
      prev.map((c) => (targetIds.has(c.id) ? { ...c, status: "launching", error: null } : c)),
    );

    try {
      const h = await authHeaders(true);
      let liveCount = 0;
      let failCount = 0;
      const chunkSize = 5;

      for (let i = 0; i < targets.length; i += chunkSize) {
        const slice = targets.slice(i, i + chunkSize);
        const payloadItems = slice.map((c, offset) => {
          const globalIdx = i + offset;
          let scheduledStartUtc: string | undefined;
          if (baseStartMs !== null) {
            scheduledStartUtc = new Date(baseStartMs + globalIdx * staggerMinutes * 60_000).toISOString();
          }
          return {
            title: c.title,
            description: c.description,
            frontImageUrl: c.frontImageUrl,
            backImageUrl: c.backImageUrl,
            startPrice: Number(c.startPrice || defaultStartPrice || 0.01),
            duration,
            scheduledStartUtc,
            player: c.player,
            sport: c.sport,
            year: c.year,
            cardNumber: c.cardNumber,
          };
        });

        const res = await fetch("/api/kingmaker/standalone-auction", {
          method: "POST",
          headers: h,
          body: JSON.stringify({ action: "launch", items: payloadItems }),
        });
        const data = await res.json().catch(() => ({}));
        const resList = Array.isArray(data.results) ? data.results : [];

        setCards((prev) =>
          prev.map((c) => {
            const sliceIdx = slice.findIndex((s) => s.id === c.id);
            if (sliceIdx === -1) return c;
            const r = resList[sliceIdx];
            if (r?.ok) {
              liveCount += 1;
              return {
                ...c,
                status: "live",
                selected: false,
                ebayListingId: r.ebayListingId,
                ebayUrl: r.ebayUrl,
                scheduledStartUtc: r.scheduledStartUtc || null,
                error: null,
              };
            }
            failCount += 1;
            return {
              ...c,
              status: "error",
              error: r?.error || data.error || "eBay auction launch failed",
            };
          }),
        );
      }

      setNotice(
        `${scheduleEnabled ? "Scheduled" : "Launched"} ${liveCount}/${targets.length} eBay auction(s)${failCount ? ` (${failCount} failed)` : " — 0 failures"}!`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Auction launch failed.");
    } finally {
      setLaunching(false);
    }
  }

  const readySelectedCount = cards.filter((c) => c.selected && c.status !== "live").length;

  return (
    <main className="mx-auto max-w-[1280px] space-y-6 p-6 text-white">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-xs font-black uppercase tracking-[0.24em] text-amber-300">
            STANDALONE EBAY AUCTIONS · ZERO KINGMAKER INVENTORY
          </p>
          <h1 className="mt-1 text-2xl font-black">Drag & Drop Auction Builder & Scheduler</h1>
          <p className="mt-1 text-sm text-slate-300">
            Drop card scans here to prep and launch/schedule straight to eBay with Combined Shipping ($1.99). Nothing here enters Kingmaker inventory, Mercari, or your website.
          </p>
        </div>
        {cards.length > 0 ? (
          <button
            type="button"
            disabled={launching || Boolean(prepProgress)}
            onClick={() => {
              setCards([]);
              setNotice("");
              setError("");
            }}
            className="rounded-xl border border-slate-700 bg-slate-900 px-4 py-2 text-xs font-black text-slate-300 hover:bg-slate-800"
          >
            Clear Batch
          </button>
        ) : null}
      </div>

      {/* Drag & Drop Zone */}
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          if (e.dataTransfer.files?.length) void handleFiles(e.dataTransfer.files);
        }}
        onClick={() => fileInputRef.current?.click()}
        className={`cursor-pointer rounded-2xl border-2 border-dashed p-8 text-center transition ${
          dragging
            ? "border-amber-300 bg-amber-950/30"
            : "border-slate-700 bg-slate-900/60 hover:border-emerald-400/70"
        }`}
      >
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept="image/*"
          className="hidden"
          onChange={(e) => {
            if (e.target.files?.length) void handleFiles(e.target.files);
            e.target.value = "";
          }}
        />
        <p className="text-lg font-black text-white">
          {prepProgress
            ? `Identifying & uploading ${prepProgress.done} / ${prepProgress.total} auction cards…`
            : "Drop front & back card scans here (or click to choose files)"}
        </p>
        <p className="mt-1 text-xs text-slate-400">
          Auto-reads card title, player, sport, year & card # via Vision and uploads photos straight to R2.
        </p>
        <div
          className="mt-4 inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-950 px-3 py-1.5 text-xs"
          onClick={(e) => e.stopPropagation()}
        >
          <button
            type="button"
            onClick={() => setPairedMode(true)}
            className={`rounded-lg px-2.5 py-1 font-black ${pairedMode ? "bg-emerald-400 text-slate-950" : "text-slate-400"}`}
          >
            Front + Back Pairs (Scanner)
          </button>
          <button
            type="button"
            onClick={() => setPairedMode(false)}
            className={`rounded-lg px-2.5 py-1 font-black ${!pairedMode ? "bg-emerald-400 text-slate-950" : "text-slate-400"}`}
          >
            Front-Only Singles
          </button>
        </div>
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

      {/* Auction Controls Bar */}
      <section className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4">
        <div className="grid gap-4 md:grid-cols-3">
          {/* Start Price */}
          <div>
            <p className="text-xs font-black uppercase tracking-wide text-slate-400">Start Price (All Cards)</p>
            <div className="mt-2 flex flex-wrap items-center gap-1.5">
              {["0.01", "0.99", "1.99", "4.99"].map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => applyStartPriceToAll(p)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-black ${
                    defaultStartPrice === p
                      ? "bg-amber-300 text-slate-950"
                      : "border border-slate-700 bg-slate-950 text-slate-300"
                  }`}
                >
                  ${p}
                </button>
              ))}
              <input
                type="text"
                value={defaultStartPrice}
                onChange={(e) => applyStartPriceToAll(e.target.value)}
                className="w-20 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs font-black text-white"
              />
            </div>
          </div>

          {/* Duration */}
          <div>
            <p className="text-xs font-black uppercase tracking-wide text-slate-400">Auction Length</p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {(
                [
                  ["DAYS_3", "3 Days"],
                  ["DAYS_5", "5 Days"],
                  ["DAYS_7", "7 Days"],
                  ["DAYS_10", "10 Days"],
                ] as const
              ).map(([val, lbl]) => (
                <button
                  key={val}
                  type="button"
                  onClick={() => setDuration(val)}
                  className={`rounded-lg px-3 py-1.5 text-xs font-black ${
                    duration === val
                      ? "bg-emerald-400 text-slate-950"
                      : "border border-slate-700 bg-slate-950 text-slate-300"
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
          </div>

          {/* Start Now vs Schedule */}
          <div>
            <p className="text-xs font-black uppercase tracking-wide text-slate-400">Start Time</p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => setScheduleEnabled(false)}
                className={`rounded-lg px-3 py-1.5 text-xs font-black ${
                  !scheduleEnabled
                    ? "bg-emerald-400 text-slate-950"
                    : "border border-slate-700 bg-slate-950 text-slate-300"
                }`}
              >
                Start Immediately
              </button>
              <button
                type="button"
                onClick={() => setScheduleEnabled(true)}
                className={`rounded-lg px-3 py-1.5 text-xs font-black ${
                  scheduleEnabled
                    ? "bg-sky-300 text-slate-950"
                    : "border border-slate-700 bg-slate-950 text-slate-300"
                }`}
              >
                Schedule Start
              </button>
            </div>
          </div>
        </div>

        {scheduleEnabled ? (
          <div className="flex flex-wrap items-center gap-4 rounded-xl border border-sky-800/60 bg-sky-950/30 p-3">
            <label className="flex items-center gap-2 text-xs font-bold text-sky-200">
              Start Date & Time (Your Local Time):
              <input
                type="datetime-local"
                value={scheduleLocal}
                onChange={(e) => setScheduleLocal(e.target.value)}
                className="rounded-lg border border-sky-700 bg-slate-950 px-3 py-1.5 text-xs font-black text-white"
              />
            </label>
            <label className="flex items-center gap-2 text-xs font-bold text-sky-200">
              Stagger Between Cards:
              <select
                value={staggerMinutes}
                onChange={(e) => setStaggerMinutes(Number(e.target.value))}
                className="rounded-lg border border-sky-700 bg-slate-950 px-2.5 py-1.5 text-xs font-black text-white"
              >
                <option value={0}>None (all same time)</option>
                <option value={1}>1 min apart</option>
                <option value={2}>2 min apart</option>
                <option value={5}>5 min apart</option>
                <option value={10}>10 min apart</option>
              </select>
            </label>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800 pt-3">
          <p className="text-xs text-slate-400">
            Shipping: <span className="font-bold text-slate-200">Auction Cards - Combined Shipping ($1.99)</span> · Selected:{" "}
            <span className="font-black text-white">{readySelectedCount}</span> / {cards.length}
          </p>
          <button
            type="button"
            disabled={launching || Boolean(prepProgress) || readySelectedCount === 0}
            onClick={() => void launchSelectedAuctions()}
            className="rounded-xl bg-amber-300 px-6 py-2.5 text-sm font-black text-slate-950 disabled:opacity-40"
          >
            {launching
              ? "Publishing to eBay…"
              : scheduleEnabled
                ? `Schedule ${readySelectedCount} eBay Auction${readySelectedCount === 1 ? "" : "s"}`
                : `Launch ${readySelectedCount} Live eBay Auction${readySelectedCount === 1 ? "" : "s"}`}
          </button>
        </div>
      </section>

      {/* Prepped Cards List */}
      {cards.length > 0 ? (
        <section className="space-y-3">
          {cards.map((card, idx) => (
            <div
              key={card.id}
              className={`rounded-2xl border p-4 ${
                card.status === "live"
                  ? "border-emerald-600/60 bg-emerald-950/20"
                  : card.status === "error"
                    ? "border-red-600/60 bg-red-950/20"
                    : "border-slate-800 bg-slate-900/70"
              }`}
            >
              <div className="flex flex-wrap items-start gap-4">
                <input
                  type="checkbox"
                  checked={card.selected}
                  disabled={card.status === "live" || launching}
                  onChange={(e) =>
                    setCards((prev) =>
                      prev.map((c) => (c.id === card.id ? { ...c, selected: e.target.checked } : c)),
                    )
                  }
                  className="mt-2 h-4 w-4 accent-emerald-400"
                />
                <div className="flex gap-2 shrink-0">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={card.frontImageUrl}
                    alt="Front"
                    className="h-20 w-16 rounded-lg border border-slate-700 object-cover"
                  />
                  {card.backImageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={card.backImageUrl}
                      alt="Back"
                      className="h-20 w-16 rounded-lg border border-slate-700 object-cover"
                    />
                  ) : null}
                </div>

                <div className="min-w-[260px] flex-1 space-y-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-black text-slate-400">#{idx + 1}</span>
                    <input
                      type="text"
                      maxLength={80}
                      disabled={card.status === "live"}
                      value={card.title}
                      onChange={(e) =>
                        setCards((prev) =>
                          prev.map((c) => (c.id === card.id ? { ...c, title: e.target.value } : c)),
                        )
                      }
                      className="flex-1 rounded-lg border border-slate-700 bg-slate-950 px-3 py-1.5 text-sm font-bold text-white"
                    />
                    <span className="text-xs text-slate-500">{card.title.length}/80</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-xs text-slate-400">
                    <span>Sport: <strong className="text-slate-200">{card.sport}</strong></span>
                    {card.player ? <span>Player: <strong className="text-slate-200">{card.player}</strong></span> : null}
                    {card.year ? <span>Year: <strong className="text-slate-200">{card.year}</strong></span> : null}
                    {card.cardNumber ? <span>Card #: <strong className="text-slate-200">#{card.cardNumber}</strong></span> : null}
                  </div>
                  {card.status === "live" && card.ebayUrl ? (
                    <p className="text-xs font-black text-emerald-300">
                      {card.scheduledStartUtc
                        ? `SCHEDULED (${new Date(card.scheduledStartUtc).toLocaleString()})`
                        : "LIVE ON EBAY"}{" "}
                      ·{" "}
                      <a href={card.ebayUrl} target="_blank" rel="noreferrer" className="underline">
                        Item #{card.ebayListingId}
                      </a>
                    </p>
                  ) : null}
                  {card.error ? <p className="text-xs font-bold text-red-300">{card.error}</p> : null}
                </div>

                <div className="flex items-center gap-2 shrink-0">
                  <label className="text-xs font-bold text-slate-400">
                    Start $
                    <input
                      type="text"
                      disabled={card.status === "live"}
                      value={card.startPrice}
                      onChange={(e) =>
                        setCards((prev) =>
                          prev.map((c) => (c.id === card.id ? { ...c, startPrice: e.target.value } : c)),
                        )
                      }
                      className="ml-1.5 w-20 rounded-lg border border-slate-700 bg-slate-950 px-2.5 py-1.5 text-xs font-black text-amber-300"
                    />
                  </label>
                  {card.status !== "live" ? (
                    <button
                      type="button"
                      onClick={() => setCards((prev) => prev.filter((c) => c.id !== card.id))}
                      className="rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs font-bold text-slate-400 hover:text-red-300"
                    >
                      Remove
                    </button>
                  ) : null}
                </div>
              </div>
            </div>
          ))}
        </section>
      ) : null}
    </main>
  );
}
