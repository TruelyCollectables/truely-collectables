import "server-only";

import { searchMacMarketForIdentity } from "./kingmaker-mac-scan-server";
import { createSupabaseServerClient } from "./supabase-server";
import { getActiveStoreId } from "./stores";
import {
  marketVariantMismatch, normalizeDirectIdentity, sameCardVariant, select365DayComps,
  type DirectCardIdentity, type VerifiedSale,
} from "./obbfb-intake-rules";

type Json = Record<string, unknown>;
const record = (v: unknown): Json => v && typeof v === "object" && !Array.isArray(v) ? v as Json : {};
const str = (v: unknown) => String(v || "").trim();
const LOOKBACK_MS = 365 * 86_400_000;
const SPORTSCARDSPRO_LINK = "https://www.sportscardspro.com/search-products?q=";
export type CompetitionStats = {
  count: number;
  low: number | null;
  median: number | null;
  high: number | null;
  average: number | null;
};

export type OBBFBComps = {
  status: "comped" | "0 Comps — Seller Price Required";
  medianComp: number | null;
  suggestedPrice: number | null;
  accepted: VerifiedSale[];
  rejected: ReturnType<typeof select365DayComps>["rejected"];
  providerCoverage: Json[];
  priceGuide: Json | null;
  activeListings: Json[];
  competitionStats: CompetitionStats;
  source: string;
};

function activeTotalPrice(row: Json): number {
  const explicitTotal = Number(row.totalPrice ?? 0);
  if (Number.isFinite(explicitTotal) && explicitTotal > 0) return Math.round(explicitTotal * 100) / 100;
  const itemPrice = Number(row.itemPrice ?? row.price ?? 0);
  if (!Number.isFinite(itemPrice) || itemPrice <= 0) return Number.POSITIVE_INFINITY;
  if (row.priceIncludesShipping === true && row.price != null) {
    const p = Number(row.price);
    if (Number.isFinite(p) && p > 0) return Math.round(p * 100) / 100;
  }
  const ship = Number(row.shippingPrice ?? row.shipping ?? row.shippingCost ?? 0);
  const total = Number.isFinite(ship) && ship > 0 ? itemPrice + ship : itemPrice;
  return Math.round(total * 100) / 100;
}

function roundRetailPrice(value: number): number {
  if (value <= 1.65) return 1.49;
  if (value >= 25) return Math.round(value) - 0.01;
  if (value >= 5) return Math.max(4.99, Math.round(value) - 0.01);
  return Math.max(1.49, Math.round(value * 2) / 2 - 0.01);
}

function summarizeCompetition(rows: Json[]): { sorted: Json[]; stats: CompetitionStats } {
  const sorted = [...rows].sort((a, b) => activeTotalPrice(a) - activeTotalPrice(b));
  const prices = sorted
    .map(activeTotalPrice)
    .filter((v) => Number.isFinite(v) && v > 0);
  if (!prices.length) {
    return { sorted, stats: { count: 0, low: null, median: null, high: null, average: null } };
  }
  const mid = Math.floor(prices.length / 2);
  const median = prices.length % 2 === 1 ? prices[mid] : (prices[mid - 1] + prices[mid]) / 2;
  const avg = prices.reduce((s, v) => s + v, 0) / prices.length;
  const round2 = (n: number) => Math.round(n * 100) / 100;
  return {
    sorted,
    stats: {
      count: prices.length,
      low: round2(prices[0]),
      median: round2(median),
      high: round2(prices[prices.length - 1]),
      average: round2(avg),
    },
  };
}

export async function getPreviousVerifiedCopySale(_identity: DirectCardIdentity, _now = new Date()): Promise<VerifiedSale | null> {
  // Supabase retired: never block intake waiting on legacy Supabase tables.
  return null;
}

export async function researchOBBFBComps(identity: DirectCardIdentity, title: string): Promise<OBBFBComps> {
  const query = [identity.year, identity.brandSet, identity.player, identity.cardNumber && `#${identity.cardNumber}`, identity.parallel, identity.serialNumber && `/${identity.serialNumber.split("/")[1]}`].filter(Boolean).join(" ");
  const sportsCardsPro = {
    source: "sportscardspro", label: "SportsCardsPro",
    status: "historical_sales_api_unavailable",
    message: "Official SportsCardsPro prices API has current guide values, not individual historical sales; excluded from 365-day raw median.",
    searchUrl: SPORTSCARDSPRO_LINK + encodeURIComponent(query) + "&type=prices",
    resultCount: 0,
  };
  const providerCoverage: Json[] = [sportsCardsPro];
  let prior: VerifiedSale | null = null;
  try {
    prior = await getPreviousVerifiedCopySale(identity);
    if (prior) providerCoverage.push({ source: "tcos_verified_sale", status: "live", resultCount: 1 });
  } catch (error) {
    providerCoverage.push({ source: "tcos_verified_sale", status: "error", message: String(error instanceof Error ? error.message : error).slice(0, 140) });
  }
  try {
    const market = record(await searchMacMarketForIdentity({
      exactTitle: title,
      identity: {
        year: identity.year, manufacturer: identity.manufacturer, brand: identity.manufacturer,
        product: identity.brandSet, setName: identity.brandSet,
        subset: identity.subset, player: identity.player, cardNumber: identity.cardNumber,
        parallel: identity.parallel, serialNumber: identity.serialNumber,
        isAuto: identity.isAutograph, isRelic: identity.isRelic,
      },
      operatorCertifiedIdentity: false,
      // Fast primary path: Mac backend runs Seller Hub 365d + Browse API Active in parallel with
      // multi-tier query relaxation, and only falls back to 130point when Seller Hub returns 0 exact solds.
      include130point: false,
      includeFanatics: false,
    }));
    providerCoverage.push(...(Array.isArray(market.providerCoverage) ? market.providerCoverage.map(record) : []));
    const raw = Array.isArray(market.sold) ? market.sold.map(record) : [];
    const sales: VerifiedSale[] = raw.map(row => {
      const source = str(row.source);
      // 130point is a recorded *accepted* sold price even when the separate
      // shipping charge was not provided. eBay sold best-offer unknowns are
      // different and remain excluded unless the actual accepted amount is known.
      const exact130pointRealized = source === "mac_130point_exact_sold";
      const fanaticsRealized = source === "mac_fanatics_exact_sold";
      const ebayResearchRealized = source === "mac_ebay_product_research_sold";
      const rawEligible = Array.isArray(row.flags) && row.flags.includes("pricing eligible");
      const allInPrice = activeTotalPrice(row);
      return {
        source, title: str(row.title), url: str(row.url),
        price: Number.isFinite(allInPrice) ? allInPrice : Number(row.price), soldAt: str(row.soldAt),
        verified: row.sourceCategory === "sold"
          && (rawEligible || exact130pointRealized || ebayResearchRealized),
        realized: row.priceIncludesShipping === true || fanaticsRealized || exact130pointRealized || ebayResearchRealized,
      };
    });
    const priorComps = prior ? select365DayComps([prior], identity) : null;
    const selected = priorComps?.status === "comped" ? priorComps : select365DayComps(sales, identity);
    const rawActive = Array.isArray(market.active) ? market.active.map(record).filter(row => str(row.title)) : [];
    const exactActive = rawActive.filter(row =>
      str(row.source) === "mac_ebay_comparable_comp" ||
      !marketVariantMismatch(str(row.title), identity)
    );
    const isOneOfOne = Boolean(identity.serialNumber && /\/1$/.test(identity.serialNumber.trim()));
    // If exact-parallel filter left 0 active rows on a non-1/1 card, fall back to raw non-lot active rows
    const filteredActive = exactActive.length > 0
      ? exactActive
      : (!isOneOfOne ? rawActive.filter(row => !/\b(?:lot|pick your|choose your|you pick|psa\s*\d|bgs\s*\d|sgc\s*\d|cgc\s*\d)\b/i.test(str(row.title))) : []);
    const { sorted: rawSortedActive, stats: competitionStats } = summarizeCompetition(filteredActive);
    const activeListings = rawSortedActive.map((row) => {
      const tot = activeTotalPrice(row);
      return Number.isFinite(tot) ? { ...row, price: tot, totalPrice: tot, priceIncludesShipping: true } : row;
    });

    // When verified sold comps are unavailable (e.g. brand-new releases), price cleanly from live
    // Competitive Comps (all-in shipped). When sold comps exist BUT the lowest active listing on the
    // entire market is >= 1.5x our sold-based price (and >= $6), lift our price to ~85% of the lowest
    // active so we stay the cheapest on the market without leaving huge money on the table!
    let finalStatus = selected.status;
    let finalMedian = selected.medianComp;
    let finalSuggested = selected.suggestedPrice;
    let finalSource = priorComps?.status === "comped" ? "verified_prior_sale_different_serial" : "mac_verified_365_day_sold_comps";

    if (finalStatus === "comped" && finalSuggested != null && competitionStats.count > 0 && competitionStats.low != null) {
      if (competitionStats.low >= finalSuggested * 1.5 && competitionStats.low >= 2.5) {
        const lifted = Math.round(roundRetailPrice(competitionStats.low * 0.85) * 100) / 100;
        if (lifted > finalSuggested) {
          finalSuggested = lifted;
          finalSource = "sold_plus_active_floor_lift";
        }
      }
    }

    if (finalStatus !== "comped" && competitionStats.count > 0) {
      const compPrices = activeListings
        .map(activeTotalPrice)
        .filter((v) => Number.isFinite(v) && v > 0)
        .slice(0, 7);
      if (compPrices.length > 0) {
        const mid = Math.floor(compPrices.length / 2);
        const lowMed = compPrices.length % 2 === 1 ? compPrices[mid] : (compPrices[mid - 1] + compPrices[mid]) / 2;
        const cleanPrice = roundRetailPrice(lowMed * 0.9);
        finalStatus = "comped";
        finalMedian = competitionStats.median;
        finalSuggested = Math.round(cleanPrice * 100) / 100;
        finalSource = activeListings.some((r) => str(r.source) === "mac_ebay_comparable_comp")
          ? "ebay_comparable_comp_comp"
          : "ebay_competitive_active_comps";
      }
    }

    return {
      ...selected,
      status: finalStatus,
      medianComp: finalMedian,
      suggestedPrice: finalSuggested,
      providerCoverage,
      priceGuide: Object.keys(record(market.priceGuide)).length ? record(market.priceGuide) : null,
      activeListings,
      competitionStats,
      source: finalSource,
    };
  } catch (error) {
    providerCoverage.push({ source: "mac_direct_market", status: "error", message: String(error instanceof Error ? error.message : error).slice(0, 200) });
    const priorComps = prior ? select365DayComps([prior], identity) : null;
    const emptyCompStats: CompetitionStats = { count: 0, low: null, median: null, high: null, average: null };
    if (priorComps?.status === "comped") {
      return { ...priorComps, providerCoverage, priceGuide: null, activeListings: [], competitionStats: emptyCompStats, source: "verified_prior_sale_different_serial" };
    }
    return {
      status: "0 Comps — Seller Price Required", medianComp: null, suggestedPrice: null,
      accepted: [], rejected: [], providerCoverage, priceGuide: null, activeListings: [], competitionStats: emptyCompStats, source: "no_verified_sales",
    };
  }
}
