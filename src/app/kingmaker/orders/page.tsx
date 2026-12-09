"use client";

import { useEffect, useState } from "react";
import { getFreshAccountSession } from "../../account/account-session";

type OrderItem = {
  id?: number | null;
  title: string;
  qty: number;
  price: number;
};

type ShippingAddress = {
  name?: string | null;
  line1?: string | null;
  line2?: string | null;
  city?: string | null;
  state?: string | null;
  postal_code?: string | null;
  country?: string | null;
};

type D1Order = {
  id: number;
  stripe_session_id: string;
  customer_email: string | null;
  customer_name: string | null;
  shipping_method: string | null;
  shipping_cents: number;
  subtotal_cents: number;
  total_cents: number;
  payment_status: string;
  fulfillment_status: string;
  tracking_number: string | null;
  carrier: string | null;
  label_pdf_url?: string | null;
  shipped_at: string | null;
  shipping_address: ShippingAddress | null;
  items: OrderItem[];
  created_at: string;
};

function cents(val: number | null | undefined) {
  return `$${(Number(val || 0) / 100).toFixed(2)}`;
}

function formatAddressBlock(order: D1Order): string {
  const a = order.shipping_address;
  const lines = [
    a?.name || order.customer_name || "",
    a?.line1 || "",
    a?.line2 || "",
    [a?.city, a?.state, a?.postal_code].filter(Boolean).join(", "),
    a?.country && a.country !== "US" ? a.country : "",
  ].filter(Boolean);
  return lines.join("\n");
}

export default function KingmakerOrdersPage() {
  const [orders, setOrders] = useState<D1Order[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [tab, setTab] = useState<"ready" | "shipped" | "all">("ready");
  const [trackingInputs, setTrackingInputs] = useState<Record<number, { carrier: string; tracking: string }>>({});
  const [labelInputs, setLabelInputs] = useState<Record<number, { serviceCode: string; weightOz: string }>>({});
  const [busyId, setBusyId] = useState<number | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  async function authHeaders(json = false) {
    const h: Record<string, string> = {};
    try {
      const session = await getFreshAccountSession(5 * 60, false);
      if (session?.access_token) {
        h.Authorization = `Bearer ${session.access_token}`;
      }
    } catch {
      // Kingmaker admin session cookie authenticates directly without Bearer token
    }
    if (json) h["Content-Type"] = "application/json";
    return h;
  }

  async function loadOrders(syncFromStripe = true) {
    setError("");
    if (syncFromStripe) setSyncing(true);
    else setLoading(true);
    try {
      const h = await authHeaders(false);
      const res = await fetch(`/api/kingmaker/storefront-orders?sync=${syncFromStripe ? "1" : "0"}`, {
        headers: h,
        credentials: "include",
        cache: "no-store",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) {
        throw new Error(data.error || `Could not load TruelyCollectables.com orders (HTTP ${res.status}).`);
      }
      setOrders(data.orders || []);
      if (data.sync?.synced > 0) {
        setNotice(`Synced ${data.sync.synced} paid TruelyCollectables.com order(s) live from Stripe into Cloudflare D1.`);
      } else if (data.sync?.error) {
        setError(`Stripe sync warning: ${data.sync.error}`);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load TruelyCollectables.com orders.");
    } finally {
      setLoading(false);
      setSyncing(false);
    }
  }

  useEffect(() => {
    void loadOrders(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function markShipped(orderId: number) {
    const entry = trackingInputs[orderId] || { carrier: "USPS", tracking: "" };
    if (!entry.tracking.trim()) {
      setError(`Enter a tracking number for Order #${orderId} first.`);
      return;
    }
    setBusyId(orderId);
    setError("");
    setNotice("");
    try {
      const h = await authHeaders(true);
      const res = await fetch("/api/kingmaker/storefront-orders", {
        method: "POST",
        headers: h,
        credentials: "include",
        body: JSON.stringify({
          orderId,
          carrier: entry.carrier || "USPS",
          trackingNumber: entry.tracking.trim(),
          sendEmail: true,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || "Failed to save tracking.");
      setNotice(
        `Order #${orderId} marked SHIPPED (${entry.carrier} ${entry.tracking.trim()})${data.emailSent ? " · Customer tracking email sent!" : ""}.`,
      );
      await loadOrders(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not mark shipped.");
    } finally {
      setBusyId(null);
    }
  }

  function defaultLabelConfig(order: D1Order) {
    const isEnvelope =
      (order.shipping_method || "").toUpperCase().includes("ENVELOPE") ||
      (order.shipping_method || "").toLowerCase().includes("letter") ||
      Number(order.shipping_cents || 0) <= 250;
    return isEnvelope
      ? { serviceCode: "usps_first_class_letter", weightOz: "1" }
      : { serviceCode: "usps_ground_advantage", weightOz: "4" };
  }

  async function buyShipStationLabel(order: D1Order) {
    const cfg = labelInputs[order.id] || defaultLabelConfig(order);
    const isLetter = cfg.serviceCode === "usps_first_class_letter" || cfg.serviceCode === "usps_first_class_flat";
    const oz = Math.max(0.5, Number(cfg.weightOz || (isLetter ? 1 : 4)));
    if (!window.confirm(`Purchase LIVE ShipStation 4x6 PDF label for Order #${order.id} (${cfg.serviceCode.replaceAll("_", " ")}, ${oz} oz) and email ${order.customer_email || "buyer"}?`)) {
      return;
    }
    setBusyId(order.id);
    setError("");
    setNotice("");
    try {
      const h = await authHeaders(true);
      const res = await fetch("/api/kingmaker/storefront-orders/label", {
        method: "POST",
        headers: h,
        credentials: "include",
        body: JSON.stringify({
          orderId: order.id,
          serviceCode: cfg.serviceCode,
          weightOz: oz,
          ...(isLetter ? { lengthIn: 6, widthIn: 4, heightIn: 0.25 } : { lengthIn: 7, widthIn: 5, heightIn: 1 }),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.ok) throw new Error(data.error || "ShipStation label purchase failed.");
      setNotice(
        `Label purchased! ${data.carrier} ${data.trackingNumber} ($${Number(data.postageAmount || 0).toFixed(2)})${data.emailSent ? " · Buyer emailed!" : ""}`,
      );
      if (data.labelPdfUrl) {
        window.open(data.labelPdfUrl, "_blank", "noopener,noreferrer");
      }
      await loadOrders(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not buy ShipStation label.");
    } finally {
      setBusyId(null);
    }
  }

  function copyAddress(order: D1Order) {
    const txt = formatAddressBlock(order);
    if (!txt) return;
    void navigator.clipboard.writeText(txt);
    setNotice(`Copied shipping address for Order #${order.id} (${order.customer_name || order.customer_email || ""}).`);
  }

  const readyOrders = orders.filter((o) => o.fulfillment_status !== "shipped");
  const shippedOrders = orders.filter((o) => o.fulfillment_status === "shipped");
  const visible = tab === "ready" ? readyOrders : tab === "shipped" ? shippedOrders : orders;

  return (
    <main className="mx-auto max-w-[1250px] space-y-6 p-6 text-white">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <p className="text-xs font-black uppercase tracking-[0.24em] text-emerald-300">
            TRUELYCOLLECTABLES.COM ORDERS · CLOUDFLARE D1 + STRIPE LIVE
          </p>
          <h1 className="mt-1 text-2xl font-black">Website Orders & Shipping Fulfillment</h1>
        </div>
        <button
          type="button"
          disabled={syncing}
          onClick={() => void loadOrders(true)}
          className="rounded-xl bg-emerald-400 px-4 py-2 text-sm font-black text-slate-950 disabled:opacity-50"
        >
          {syncing ? "Syncing from Stripe…" : "Sync Paid Orders from Stripe"}
        </button>
      </div>

      <div className="flex flex-wrap gap-2">
        {(
          [
            ["ready", `Ready to Ship (${readyOrders.length})`],
            ["shipped", `Shipped (${shippedOrders.length})`],
            ["all", `All Orders (${orders.length})`],
          ] as const
        ).map(([k, lbl]) => (
          <button
            key={k}
            type="button"
            onClick={() => setTab(k)}
            className={`rounded-xl px-4 py-2 text-xs font-black ${
              tab === k ? "bg-emerald-400 text-slate-950" : "border border-slate-700 bg-slate-900 text-slate-300"
            }`}
          >
            {lbl}
          </button>
        ))}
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

      {loading && orders.length === 0 ? (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-8 text-center text-sm text-slate-400">
          Loading live TruelyCollectables.com orders from Cloudflare D1 & Stripe…
        </div>
      ) : visible.length === 0 ? (
        <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-8 text-center text-sm text-slate-400">
          No orders in this tab.
        </div>
      ) : (
        <div className="space-y-4">
          {visible.map((order) => {
            const addrText = formatAddressBlock(order);
            const inp = trackingInputs[order.id] || {
              carrier: order.carrier || "USPS",
              tracking: order.tracking_number || "",
            };
            const lcfg = labelInputs[order.id] || defaultLabelConfig(order);
            const isShipped = order.fulfillment_status === "shipped";
            return (
              <section
                key={order.id}
                className={`rounded-2xl border p-5 ${
                  isShipped
                    ? "border-slate-800 bg-slate-900/50"
                    : "border-emerald-600/60 bg-slate-900/90"
                }`}
              >
                <div className="flex flex-wrap items-start justify-between gap-4">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-lg font-black">Order #{order.id}</h2>
                      <span
                        className={`rounded-full px-3 py-0.5 text-xs font-black ${
                          isShipped
                            ? "bg-sky-950 text-sky-300 border border-sky-700/60"
                            : "bg-amber-300 text-slate-950"
                        }`}
                      >
                        {isShipped ? "SHIPPED" : "READY TO SHIP"}
                      </span>
                      <span className="text-xs text-slate-400">
                        {order.created_at ? new Date(order.created_at).toLocaleString() : ""}
                      </span>
                    </div>
                    <p className="mt-1 text-sm font-bold text-slate-200">
                      {order.customer_name || "Customer"} · {order.customer_email || "No email"}
                    </p>
                  </div>
                  <div className="text-right">
                    <p className="text-xl font-black text-emerald-300">{cents(order.total_cents)}</p>
                    <p className="text-xs text-slate-400">
                      Subtotal {cents(order.subtotal_cents)} · Shipping {cents(order.shipping_cents)} ({order.shipping_method || "Standard"})
                    </p>
                  </div>
                </div>

                <div className="mt-4 grid gap-4 md:grid-cols-2">
                  {/* Items */}
                  <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
                    <p className="text-xs font-black uppercase tracking-wide text-slate-400">Items Ordered</p>
                    <ul className="mt-2 space-y-1.5 text-sm">
                      {order.items.length === 0 ? (
                        <li className="text-slate-400">See Stripe session {order.stripe_session_id}</li>
                      ) : (
                        order.items.map((it, idx) => (
                          <li key={idx} className="flex justify-between gap-2 font-bold">
                            <span>
                              {it.title} {it.qty > 1 ? `×${it.qty}` : ""}
                            </span>
                            <span className="shrink-0 text-emerald-300">${Number(it.price || 0).toFixed(2)}</span>
                          </li>
                        ))
                      )}
                    </ul>
                  </div>

                  {/* Shipping Address + Buy Label */}
                  <div className="rounded-xl border border-slate-800 bg-slate-950/70 p-3">
                    <div className="flex items-center justify-between gap-2">
                      <p className="text-xs font-black uppercase tracking-wide text-slate-400">Ship To Address</p>
                      <button
                        type="button"
                        onClick={() => copyAddress(order)}
                        className="rounded-lg border border-slate-600 bg-slate-800 px-2.5 py-1 text-xs font-black text-white hover:bg-slate-700"
                      >
                        Copy Address
                      </button>
                    </div>
                    <pre className="mt-2 whitespace-pre-wrap font-sans text-sm font-bold text-slate-200">
                      {addrText || "Address not attached in session — check Stripe receipt"}
                    </pre>
                  </div>
                </div>

                {/* 1-Click ShipStation Label Purchase */}
                <div className="mt-4 flex flex-wrap items-center gap-3 rounded-xl border border-sky-800/60 bg-sky-950/30 p-3">
                  <span className="text-xs font-black uppercase tracking-wide text-sky-300">ShipStation 4x6 Label</span>
                  <select
                    value={lcfg.serviceCode}
                    onChange={(e) =>
                      setLabelInputs((prev) => ({
                        ...prev,
                        [order.id]: { ...lcfg, serviceCode: e.target.value },
                      }))
                    }
                    style={{ backgroundColor: "#ffffff", color: "#000000" }}
                    className="rounded-lg border border-sky-700 bg-white px-2.5 py-1.5 text-xs font-black text-black"
                  >
                    <option value="usps_first_class_letter">USPS First Class Letter (~$0.78)</option>
                    <option value="usps_first_class_flat">USPS Large Envelope / Flat (~$1.69)</option>
                    <option value="usps_ground_advantage">USPS Ground Advantage (~$4–$6)</option>
                    <option value="usps_priority_mail">USPS Priority Mail</option>
                    <option value="ups_ground">UPS Ground</option>
                  </select>
                  <label className="flex items-center gap-1.5 text-xs font-bold text-sky-200">
                    Weight (oz):
                    <input
                      type="number"
                      min={1}
                      value={lcfg.weightOz}
                      onChange={(e) =>
                        setLabelInputs((prev) => ({
                          ...prev,
                          [order.id]: { ...lcfg, weightOz: e.target.value },
                        }))
                      }
                      style={{ backgroundColor: "#ffffff", color: "#000000" }}
                      className="w-16 rounded-lg border border-sky-700 bg-white px-2 py-1.5 text-xs font-black text-black"
                    />
                  </label>
                  <button
                    type="button"
                    disabled={busyId === order.id}
                    onClick={() => void buyShipStationLabel(order)}
                    className="rounded-xl bg-sky-300 px-4 py-2 text-xs font-black text-slate-950 disabled:opacity-50"
                  >
                    {busyId === order.id ? "Buying Label…" : "Buy & Print ShipStation Label"}
                  </button>
                  {order.label_pdf_url ? (
                    <a
                      href={order.label_pdf_url}
                      target="_blank"
                      rel="noreferrer"
                      className="rounded-xl bg-emerald-400 px-4 py-2 text-xs font-black text-slate-950"
                    >
                      Open 4x6 PDF Label →
                    </a>
                  ) : null}
                </div>

                {/* Tracking & Mark Shipped */}
                <div className="mt-4 flex flex-wrap items-center gap-3 border-t border-slate-800 pt-4">
                  <select
                    value={inp.carrier}
                    onChange={(e) =>
                      setTrackingInputs((prev) => ({
                        ...prev,
                        [order.id]: { ...inp, carrier: e.target.value },
                      }))
                    }
                    style={{ backgroundColor: "#ffffff", color: "#000000" }}
                    className="rounded-xl border border-slate-700 bg-white px-3 py-2 text-xs font-black text-black"
                  >
                    <option value="USPS">USPS</option>
                    <option value="UPS">UPS</option>
                    <option value="FedEx">FedEx</option>
                  </select>
                  <input
                    type="text"
                    placeholder="Paste tracking number here…"
                    value={inp.tracking}
                    onChange={(e) =>
                      setTrackingInputs((prev) => ({
                        ...prev,
                        [order.id]: { ...inp, tracking: e.target.value },
                      }))
                    }
                    style={{ backgroundColor: "#ffffff", color: "#000000" }}
                    className="min-w-[260px] flex-1 rounded-xl border border-slate-700 bg-white px-3 py-2 text-xs font-mono font-bold text-black placeholder:text-slate-500"
                  />
                  <button
                    type="button"
                    disabled={busyId === order.id}
                    onClick={() => void markShipped(order.id)}
                    className="rounded-xl bg-emerald-400 px-4 py-2 text-xs font-black text-slate-950 disabled:opacity-50"
                  >
                    {busyId === order.id
                      ? "Saving…"
                      : isShipped
                        ? "Update Tracking & Re-Email"
                        : "Save Tracking & Email Customer"}
                  </button>
                </div>
              </section>
            );
          })}
        </div>
      )}
    </main>
  );
}
