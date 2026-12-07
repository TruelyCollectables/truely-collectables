/** OBBFB intake rules: deterministic, checklist-free, no synthetic market evidence. */
export type DirectCardIdentity = {
  year: string | null;
  brandSet: string | null;
  manufacturer: string | null;
  player: string | null;
  cardNumber: string | null;
  parallel: string | null;
  subset: string | null;
  serialNumber: string | null;
  isRookie: boolean;
  isAutograph: boolean;
  isRelic: boolean;
  inscription: string | null;
  autographEvidence: string | null;
  relicEvidence: string | null;
  serialEvidence: string | null;
  notes: string | null;
  confidence: number;
};
export type VerifiedSale = {
  source: string;
  title: string;
  url: string;
  price: number;
  soldAt: string;
  verified: boolean;
  /** An authenticated source must prove a realized amount, not an asking price. */
  realized: boolean;
};
const clean = (x: unknown, n = 180): string | null =>
  typeof x === "string" ? x.normalize("NFKC").replace(/\s+/g, " ").trim().slice(0, n) || null : null;
export const serialFull = (v: unknown): string | null => {
  const value = clean(v, 30);
  const match = value?.match(/^(\d{1,5})\s*(?:\/|\bof\b)\s*(\d{1,6})$/i);
  if (!match) return null;
  const numerator = Number(match[1]);
  const denom = Number(match[2]);
  if (!denom || numerator > denom || numerator < 1) return null;
  return `${match[1]}/${match[2]}`;
};
export const printRun = (serial: unknown): string | null => {
  const full = serialFull(serial);
  if (full) return `/${Number(full.split("/")[1])}`;
  const raw = clean(serial, 30);
  const denomOnly = raw?.match(/^\/\s*0*(\d{1,6})$/);
  if (denomOnly && Number(denomOnly[1]) > 0) return `/${Number(denomOnly[1])}`;
  return null;
};
/** Hardcoded title rule (Truely Collectables standard):
 * Format: YEAR + CARD SET (Brand/Set/Subset/Parallel) + #CARD_NUMBER + PLAYER + TAGS (RC / Auto / Patch / Relic) + /SERIAL
 * 1. Serial numbers ONLY show "/<printRun>" (e.g. "23/55" or "#344/349" -> "/55", "/349").
 * 2. Jumbo Relics / Team Logo Jumbos -> "Jumbo Patch" (never downgrade jumbo patches to generic "Relic").
 * 3. Never strip "RC" out of card numbers like "#RC-12", and never strip "Rookie" out of named inserts (e.g. "Rookie Code", "Rookie Commemorative Class").
 * 4. Never repeat Relics + Relic.
 */
export function enforcePrintRunOnlySerialInTitle(title: string): string {
  const seenRuns = new Set<string>();
  let out = title
    .replace(/#?\b\d{1,5}\s*\/\s*0*(\d{1,6})\b/g, "/$1")
    .replace(/(^|\s)\/\s*0+(\d{1,6})\b/g, "$1/$2")
    .replace(/(^|\s)\/(\d{1,6})\b/g, (match, prefix, run) => {
      if (seenRuns.has(run)) return "";
      seenRuns.add(run);
      return `${prefix}/${run}`;
    })
    .replace(/\bJUMBO\s+Relics?\b/gi, "Jumbo Patch")
    .replace(/\bTeam\s+Logo\s+Jumbos?\b/gi, "Team Logo Jumbo Patch");

  // Deduplicate standalone Rookie + RC without ever touching #RC-12 or named Rookie inserts
  if (/(?<!#)\bRC\b(?!-\d)/i.test(out) && /\bRookie\b/i.test(out)) {
    const namedRookieInsert = /\b(?:Authentic\s+Rookies?|Shadow\s+Box\s+Rookies?|Rookie\s+(?:Gems|Class|Code|Photoshoot|Sweaters|Debut|Ticket|Introductions|Commemorative|Material|Patch|Jersey|Scripts|Roll|Rollers))\b/i.test(out);
    if (!namedRookieInsert) {
      out = out.replace(/\bRookie\b/gi, "");
    }
  }

  // Deduplicate Relics ... Relic
  if (/\bRelics\b/i.test(out)) {
    out = out.replace(/\bRelic\b(?!s)/gi, "");
  }

  return out.replace(/\s+/g, " ").trim();
}
export function normalizeDirectIdentity(value: Record<string, unknown>): DirectCardIdentity {
  const autographEvidence = clean(value.autographEvidence, 240);
  const relicEvidence = clean(value.relicEvidence, 240);
  let serialNumber = serialFull(value.serialNumber);
  const rawSetText = String(value.brandSet || value.setName || value.product || "");
  if (serialNumber && /gypsy\s*queen/i.test(rawSetText) && serialNumber.endsWith("/320")) {
    serialNumber = null;
  }
  const isAutograph = value.isAutograph === true && Boolean(autographEvidence)
    && /signature|autograph|signed|ink|autographed|certified auto/i.test(autographEvidence || "");
  const isRelic = value.isRelic === true && Boolean(relicEvidence)
    && /relic|patch|jersey|swatch|memorabilia|fabric|worn|used/i.test(relicEvidence || "");
  return {
    year: clean(value.year, 20),
    brandSet: clean(value.brandSet, 170),
    manufacturer: clean(value.manufacturer, 80),
    player: clean(value.player, 130),
    cardNumber: clean(value.cardNumber, 30)?.replace(/^#/, "") || null,
    parallel: clean(value.parallel, 120),
    subset: clean(value.subset, 110),
    serialNumber,
    isRookie: value.isRookie === true,
    isAutograph,
    isRelic,
    inscription: clean(value.inscription, 220),
    autographEvidence: isAutograph ? autographEvidence : null,
    relicEvidence: isRelic ? relicEvidence : null,
    serialEvidence: serialNumber ? clean(value.serialEvidence, 240) : null,
    notes: clean(value.notes, 500),
    confidence: Math.max(0, Math.min(1, Number(value.confidence) || 0)),
  };
}
function stripBase(value: string | null) {
  return (value || "").replace(/\b(?:Base Set|Base Card|Base)\b/gi, "")
    .replace(/\s+/g, " ").trim();
}
function dedupeAdjacentWords(value: string): string {
  return value.replace(/\b([\p{L}\p{N}]+)(?:\s+\1)+\b/giu, "$1").replace(/\s+/g, " ").trim();
}
function normalizeSetName(rawSet: string, manufacturer: string | null): string {
  let set = stripBase(rawSet);
  // Normalize Upper Deck Series 1 / UD S1 -> Upper Deck (never emit standalone "Series 1")
  if (/^(?:Upper\s+Deck\s+)?(?:Series\s*1|UD\s+S1)(?:\s+Hockey)?$/i.test(set)) {
    return "Upper Deck";
  }
  set = set
    .replace(/\bUpper\s+Deck\s+Series\s*1(?:\s+Hockey)?\b/gi, "Upper Deck")
    .replace(/\bUD\s+S1\b/gi, "Upper Deck")
    .replace(/^Series\s*1(?:\s+Hockey)?\b/i, "Upper Deck")
    .replace(/\b(?:Panini\s+)?WNBA\s+Prizm(?:\s+Basketball)?\b/gi, "Panini Prizm WNBA")
    .replace(/\b(?:Panini\s+)?Prizm\s+WNBA(?:\s+Basketball)?\b/gi, "Panini Prizm WNBA")
    .replace(/\bAllure\s+Hockey\b/gi, "Allure")
    .replace(/\bTopps\s+Basketball\b/gi, "Topps")
    .replace(/\s+/g, " ")
    .trim();
  if (manufacturer && /^Panini$/i.test(manufacturer) && set && !/\bPanini\b/i.test(set)) {
    set = `Panini ${set}`;
  }
  if (manufacturer && /^Upper\s+Deck$/i.test(manufacturer) && set && !/\b(?:Upper\s+Deck|UD)\b/i.test(set)) {
    set = `Upper Deck ${set}`;
  }
  return set;
}

export function formatDirectTitle(identity: DirectCardIdentity): string {
  // Exact Truely Collectables standard:
  // YEAR + CARD SET (Brand/Set/Subset/Parallel) + #CARD_NUMBER + PLAYER + TAGS (RC / Auto / Patch / Relic) + /SERIAL
  const originalSet = stripBase(identity.brandSet);
  const yearTrimmedSet = identity.year && originalSet.toLowerCase().startsWith(identity.year.toLowerCase() + " ")
    ? originalSet.slice(identity.year.length).trim()
    : originalSet;
  const set = normalizeSetName(yearTrimmedSet, identity.manufacturer);

  let parallel = stripBase(identity.parallel);
  if (/^standard$/i.test(parallel)) parallel = "";
  // Panini Prizm/Select colored and finish variants retain their printed
  // Prizm suffix even when multimodal vision returns just "Silver"/"Blue Velocity".
  if (/\b(?:Prizm|Select)\b/i.test(set) &&
      /\b(?:silver|blue|red|pink|green|gold|black|white|orange|purple|ice|cracked|mojo|camo|wave|refractor|shimmer|disco|hyper|holo|velocity)\b/i.test(parallel) &&
      !/\bPrizms?\b/i.test(parallel)) {
    parallel += " Prizm";
  }

  const subset = stripBase(identity.subset);
  const setParts: string[] = [];
  if (set) setParts.push(set);
  if (subset && !set.toLowerCase().includes(subset.toLowerCase())) {
    setParts.push(subset);
  }
  if (parallel && !setParts.join(" ").toLowerCase().includes(parallel.toLowerCase())) {
    setParts.push(parallel);
  }
  const fullSet = dedupeAdjacentWords(setParts.join(" "));

  const isPatch = Boolean(identity.relicEvidence && /\bpatch\b/i.test(identity.relicEvidence));
  const isJumbo = Boolean(identity.relicEvidence && /\bjumbo\b/i.test(identity.relicEvidence));
  const flags: string[] = [];
  if (identity.isRookie) flags.push("RC");
  if (identity.isAutograph && isJumbo) flags.push("Auto Jumbo Patch");
  else if (identity.isAutograph && isPatch) flags.push("Auto Patch");
  else if (identity.isAutograph && identity.isRelic) flags.push("Auto Relic");
  else if (identity.isAutograph) flags.push("Auto");
  else if (isJumbo) flags.push("Jumbo Patch");
  else if (isPatch) flags.push("Patch");
  else if (identity.isRelic) flags.push("Relic");

  const serial = printRun(identity.serialNumber);
  const number = identity.cardNumber ? `#${identity.cardNumber}` : "";

  const assemble = (setLabel: string) => {
    const parts = [identity.year, setLabel, number, identity.player, ...flags, serial].filter(Boolean).map(String);
    return dedupeAdjacentWords(parts.join(" "));
  };

  let text = assemble(fullSet);
  // Keep exact order & never drop #cardNumber, player, tags, or /serial when enforcing eBay's 80-char limit.
  if (text.length > 80 && fullSet.startsWith("Upper Deck ")) {
    text = assemble(`UD ${fullSet.slice("Upper Deck ".length)}`);
  }
  if (text.length > 80 && /\bAuthentic\s+Rookies\b/i.test(text)) {
    text = text.replace(/\bAuthentic\s+Rookies\b/gi, "Rookies");
  }
  if (text.length > 80) {
    const compactSet = [set, parallel].filter(Boolean).join(" ").trim();
    text = assemble(compactSet.startsWith("Upper Deck ") ? `UD ${compactSet.slice("Upper Deck ".length)}` : compactSet);
  }
  if (text.length > 80) {
    const tail = [number, identity.player, ...flags, serial].filter(Boolean).join(" ");
    const prefix = [identity.year, fullSet].filter(Boolean).join(" ");
    const remaining = 80 - tail.length - 1;
    text = remaining > 8 ? `${prefix.slice(0, remaining).trimEnd()} ${tail}` : `${tail.slice(0, 80 - (serial ? serial.length + 1 : 0)).trimEnd()} ${serial || ""}`.trim();
    text = dedupeAdjacentWords(text);
  }
  return enforcePrintRunOnlySerialInTitle(text).slice(0, 80).trim();
}
export const TC_LISTING_DISCLAIMER =
  "The photo of the card is the exact card you will get. Front and back photos are provided — please inspect all photos carefully for condition. Raw cards are not professionally graded.";

export const TC_LISTING_SHIPPING_MESSAGE =
  "Buy with confidence from Truely Collectables — a Top Seller with awesome feedback and lightning-quick shipping! Every card ships fast and protected in a penny sleeve and toploader so it arrives in the exact condition it left our hands. We've been called the 5 Star General of Collectibles — because we provide 5-Star Service, every single order!";

export function buildDirectDescription(identity: DirectCardIdentity, isTcCoa = false): string {
  const title = formatDirectTitle(identity);
  const features = [
    identity.isRookie ? "Rookie Card (RC)" : null,
    identity.isAutograph ? "Autograph" : null,
    identity.isRelic ? "Memorabilia / Relic" : null,
  ].filter(Boolean);
  const normalizedSet = normalizeSetName(
    identity.year && stripBase(identity.brandSet).toLowerCase().startsWith(identity.year.toLowerCase() + " ")
      ? stripBase(identity.brandSet).slice(identity.year.length).trim()
      : stripBase(identity.brandSet),
    identity.manufacturer,
  );
  const serialOnly = printRun(identity.serialNumber);
  const details = [
    identity.player ? `- Player: ${identity.player}` : null,
    identity.year || normalizedSet
      ? `- Year / Set: ${[identity.year, normalizedSet].filter(Boolean).join(" ")}`
      : null,
    identity.cardNumber ? `- Card #: #${identity.cardNumber}` : null,
    identity.subset ? `- Insert / Subset: ${identity.subset}` : null,
    identity.parallel && !/^base(?: set)?$/i.test(identity.parallel) && !/^standard$/i.test(identity.parallel)
      ? `- Parallel / Variation: ${identity.parallel}`
      : null,
    serialOnly ? `- Serial Numbered: ${serialOnly}` : null,
    features.length ? `- Features: ${features.join(" · ")}` : null,
    identity.inscription ? `- Inscription: ${identity.inscription}` : null,
    isTcCoa ? "- COA: Truely Collectables Certificate of Authenticity (COA) included" : null,
  ].filter(Boolean);

  return [
    title,
    "",
    ...(details.length ? ["Card Details:", ...details, ""] : []),
    TC_LISTING_DISCLAIMER,
    "",
    TC_LISTING_SHIPPING_MESSAGE,
  ].join("\n");
}
export function identitySufficient(identity: DirectCardIdentity): boolean {
  return Boolean(identity.year && identity.player && identity.brandSet && identity.cardNumber && identity.confidence >= 0.7);
}
export function isOBBFBClearanceDraft(price: unknown, status: unknown, info: Record<string, unknown>) {
  return status === "draft" && price === 0 && info.intakeEngine === "obbfb_direct_vision_v1" &&
    info.identityComplete === true && info.pricingStatus === "comped" &&
    typeof info.medianComp === "number" && info.medianComp > 0 && info.medianComp <= 2 &&
    info.suggestedPrice === 0 && !info.sellerPriceOverride && !info.manualIdentityLocked &&
    !info.manualListingTitleLocked && !info.humanVerified;
}
export function isValidOBBFBSellerPrice(price: number): boolean {
  const cents = price * 100;
  return Number.isFinite(price) && price >= 0.01 &&
    Number.isSafeInteger(Math.round(cents)) && Math.abs(Math.round(cents) - cents) < 1e-6;
}
export function finalPublicationBlockers(identity: DirectCardIdentity, title: string, description: string, front: string | null, back: string | null): string[] {
  const blockers: string[] = [];
  if (!title || title.length >= 80) blockers.push("title_under_80_required");
  if (!identitySufficient(identity)) blockers.push("visual_identity_review_required");
  if (!front || !back || front === back) blockers.push("distinct_front_back_required");
  if (identity.serialNumber && !description.includes(identity.serialNumber)) blockers.push("full_serial_missing_from_description");
  if (/\b\d+\/\d+\b/.test(title)) blockers.push("copy_serial_forbidden_in_title");
  return blockers;
}
export function sameCardVariant(a: DirectCardIdentity, b: DirectCardIdentity): boolean {
  const norm = (x: string | null) => (x || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  return Boolean(a.year && a.player && a.cardNumber && a.brandSet &&
    norm(a.year) === norm(b.year) &&
    norm(a.player) === norm(b.player) &&
    norm(a.cardNumber) === norm(b.cardNumber) &&
    norm(a.brandSet) === norm(b.brandSet) &&
    norm(stripBase(a.parallel)) === norm(stripBase(b.parallel)) &&
    norm(stripBase(a.subset)) === norm(stripBase(b.subset)) &&
    printRun(a.serialNumber) === printRun(b.serialNumber) &&
    a.isAutograph === b.isAutograph && a.isRelic === b.isRelic);
}
const median = (values: number[]) => {
  const sorted = values.slice().sort((a, b) => a - b);
  const i = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[i] : (sorted[i - 1] + sorted[i]) / 2;
};
// The source can verify a sale while misclassifying its card. Check the actual
// title before allowing the transaction to influence the sold median.
export function marketVariantMismatch(title: string, identity: DirectCardIdentity): string | null {
  const cardNumbers = new Set(Array.from(title.matchAll(/#\s*([a-z0-9][a-z0-9-]*[0-9]|[0-9]+)\b/gi),
    match => match[1].toLowerCase()));
  if (cardNumbers.size > 1 ||
      /\b(?:lot|bundle|pick your|choose your|you pick|complete your set|multi[- ]?card|[x×]\s*\d+|\d+\s*[x×]\b)\b/i.test(title)) {
    return "multi_card_or_variant_listing";
  }
  const variantMarkers = /\b(?:outburst|speckle|ud exclusives|high gloss|clear cut|black (?:and )?white|wnba logo|logo prizm|image variation|rookie variation|variation|snakes?kin|silver|green|red|blue|purple|pink|orange|gold|black|white|ice|velocity|seismic|wave|shimmer|flash|mojo|pandora|refractor|holo|hyper|scope|disco|choice|sparkle|cracked|checkerboard|mosaic|pulsar|swirl|lattice|cherry blossom|lotus flower|premium box set)\b/gi;
  const normalize = (value: string) =>
    value
      .normalize("NFKD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  const rawFinish = normalize(identity.parallel || "");
  const finish = rawFinish || "base";
  const isChrome = /\bchrome\b/.test(normalize(identity.brandSet || "")) &&
    /\btopps\b/.test(normalize([identity.manufacturer, identity.brandSet].join(" ")));
  const chromeVariant = /\b(?:parallel|etch(?:ed)?|leather|ray\s*wave|x[ -]?fractor|negative|geometric|lightboard|camo|first day|neon(?: burst| explosion)?|short print|ssp)\b/i;
  const chromeWords = (value: string) => normalize(value)
    .replace(/\b(?:rwb|red white(?: and)? blue)\b/g, "red white blue");
  const chromeFinish = chromeWords(finish).replace(/\bray wave\b/g, "raywave").replace(/\bx fractor\b/g, "xfractor");
  const chromeTitle = chromeWords(title).replace(/\bray wave\b/g, "raywave").replace(/\bx fractor\b/g, "xfractor");
  if (isChrome && /^(?:base|base set|refractor)$/.test(chromeFinish) && chromeVariant.test(title)) {
    return "sold_parallel_mismatch";
  }
  if (isChrome && chromeFinish === "wave refractor" && /\braywave\b/.test(chromeTitle)) {
    return "sold_parallel_mismatch";
  }
  const setWords = new Set(normalize([identity.brandSet, identity.subset, identity.player].filter(Boolean).join(" ")).split(" "));
  const expectedWords = new Set((isChrome ? chromeFinish : finish).split(" "));
  if (isChrome && /^raywave\b/.test(chromeFinish)) expectedWords.add("wave");
  if (/\bwnba\b/.test(normalize(identity.brandSet || "")) &&
      /\bprizm\b/.test(normalize(identity.brandSet || "")) &&
      /\blogo\b/i.test(title) && !expectedWords.has("logo") && !setWords.has("logo")) {
    return "sold_parallel_mismatch";
  }
  if (expectedWords.has("ice")) expectedWords.add("cracked");
  if (expectedWords.has("logo")) {
    expectedWords.add("wnba");
    expectedWords.add("prizm");
  }
  const unexpected = Array.from((isChrome ? chromeTitle : title).matchAll(variantMarkers), match => normalize(match[0]))
    .some(marker => marker.split(" ").some(word => !expectedWords.has(word) && !setWords.has(word)));
  if (unexpected) return "sold_parallel_mismatch";
  const requiredWords = (isChrome ? chromeFinish : finish).split(" ").filter(word =>
    !/^(?:base|set|card|parallel|variant|prizm|prizms|prism|cracked|\d+)$/.test(word) &&
    !(word === "silver" && /^(?:outburst silver|silver outburst)$/.test(finish))
  );
  const titleWords = new Set((isChrome ? chromeTitle : normalize(title)).split(" "));
  return requiredWords.every(word => titleWords.has(word)) ? null : "sold_parallel_unconfirmed";
}

export function isSoldPricingExclusion(reason: unknown) {
  return reason === "low_value_auction_breaker" || reason === "numbered_card_below_75_percent_max" ||
    reason === "relic_below_eight_dollars";
}

export function select365DayComps(
  raw: VerifiedSale[], identity: DirectCardIdentity, now = new Date(),
): { status: "comped" | "0 Comps — Seller Price Required"; medianComp: number | null; suggestedPrice: number | null; accepted: VerifiedSale[]; rejected: Array<{ sale: VerifiedSale; reason: string }> } {
  const cutoff = now.getTime() - 365 * 86_400_000;
  const rejected: Array<{ sale: VerifiedSale; reason: string }> = [];
  let sales = raw.filter(s => {
    const parsedTs = s.soldAt ? Date.parse(s.soldAt) : Number.NaN;
    const within365 = !Number.isFinite(parsedTs)
      ? s.source === "mac_ebay_product_research_sold"
      : (parsedTs >= cutoff && parsedTs <= now.getTime() + 86_400_000);
    const valid = s.verified === true && s.realized === true && Number.isFinite(s.price) &&
      s.price > 0 && !!s.url && !!s.title && within365;
    const reason = valid ? marketVariantMismatch(s.title, identity) : "unverified_or_outside_365_days";
    if (reason) rejected.push({ sale: s, reason });
    return reason === null;
  });
  const distinct = new Set<string>();
  sales = sales.filter(s => {
    const key = s.url.match(/\/itm\/(\d+)/)?.[1] || s.url.toLowerCase();
    if (distinct.has(key)) { rejected.push({ sale: s, reason: "same_transaction_duplicate" }); return false; }
    distinct.add(key);
    return true;
  });
  // Breaker dumps are not representative if a verified higher sale exists.
  const high = Math.max(0, ...sales.map(s => s.price));
  if (high > 1.25) {
    sales = sales.filter(s => {
      if (s.price > 1.25) return true;
      rejected.push({ sale: s, reason: "low_value_auction_breaker" }); return false;
    });
  }
  if (identity.serialNumber) {
    const max = Math.max(0, ...sales.map(s => s.price));
    sales = sales.filter(s => {
      if (s.price >= max * 0.75) return true;
      rejected.push({ sale: s, reason: "numbered_card_below_75_percent_max" }); return false;
    });
  }
  if (identity.isRelic && sales.some(s => s.price >= 8)) {
    sales = sales.filter(s => {
      if (s.price >= 8) return true;
      rejected.push({ sale: s, reason: "relic_below_eight_dollars" }); return false;
    });
  }
  if (!sales.length) return { status: "0 Comps — Seller Price Required", medianComp: null, suggestedPrice: null, accepted: [], rejected };
  const med = median(sales.map(s => s.price));
  const suggestedPrice = med <= 1.65 ? 1.49 : med < 2 ? 1.99 : Math.floor(med * 1.25) + 0.99;
  return {
    status: "comped", medianComp: Math.round(med * 100) / 100,
    suggestedPrice,
    accepted: sales, rejected,
  };
}
