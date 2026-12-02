// Run with NODE_PATH="$PWD/node_modules/next/dist/compiled" node --conditions=react-server --import tsx
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { POST as intake } from "../src/app/api/kingmaker/obbfb-intake/route";
import { ADMIN_SESSION_COOKIE_NAME, createAdminSessionValue } from "../src/lib/admin-session";
import { POST as lockDraft } from "../src/app/api/kingmaker/obbfb-lock/route";
import { identifyOBBFBVision, parseOBBFBVisionJson } from "../src/lib/obbfb-direct-vision";
import { GET, POST } from "../src/app/api/kingmaker/bulk-recomp/route";

async function run() {
  process.env.ADMIN_SESSION_SECRET = "kingmaker-test-only-session-secret";
  process.env.INSTACOMP_AI_LOCAL_KEY = "test-only-mac-key";
  process.env.INSTACOMP_AI_LOCAL_URL = "https://instacomp.truelycollectables.com";
  process.env.GEMINI_API_KEY = "test-only-gemini-key";
  const endpoint = "https://truelycollectables.com/api/kingmaker/bulk-recomp";
  const cookie = ADMIN_SESSION_COOKIE_NAME + "=" + await createAdminSessionValue();
  const identity = {
    year: "2024-25", printedReleaseYear: "2024-25", copyrightYear: "2025", brandSet: "Upper Deck", player: "Lane Hutson", cardNumber: "229",
    parallel: "Base", isAutograph: false, isRelic: false, confidence: 0.94,
  };
  const row = {
    inventoryItemId: "internal-1", ebayItemId: "111111111111", price: 42,
    metadata: { instacomp: { manualListingTitleLocked: true, humanVerified: true, ai: identity } },
  };
  let geminiStatus = 200;
  let researchCalls = 0;
  let cloudflareCalls = 0;
  let locked = false;
  let partial = false;
  let webFinish: "match" | "conflict" | null = null;
  let blueFinish: "match" | "ambiguous" | null = null;
  let noSold = false;
  let clearance = false;
  let clearanceWrites = 0;
  let created = 0;
  let archived = 0;
  let lockableDraft: Record<string, unknown> | null = null;
  const scanId = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
  Reflect.set(globalThis, Symbol.for("__cloudflare-context__"), {
    env: { ASSETS: { fetch: async (request: Request) => {
      assert.ok(blueFinish);
      assert.match(new URL(request.url).pathname, /^\/kingmaker-references\/(velocity-rice|velocity-bueckers|seismic-nogic)\.jpg$/);
      return new Response(new Uint8Array([255, 216, 255, 3]));
    } }, AI: { run: async () => {
      cloudflareCalls++;
      return { response: JSON.stringify(identity) };
    } } },
  });
  const original = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.hostname === "i.ebayimg.com") assert.fail("Mac reference photos should arrive inline");
    if (url.pathname.startsWith(`/v1/obbfb-market-comp/upright-scan/${scanId}/`)) {
      assert.equal(init?.method, "GET");
      const bytes = new Uint8Array(1100);
      bytes.set([255, 216, 255, url.pathname.endsWith("/front") ? 1 : 2]);
      return new Response(bytes, { headers: { "Content-Type": "image/jpeg" } });
    }
    if (url.pathname.startsWith(`/v1/scans/${scanId}/images/`)) {
      const bytes = new Uint8Array(1100);
      bytes.set([255, 216, 255, url.pathname.endsWith("/front") ? 1 : 2]);
      return new Response(bytes, { headers: { "Content-Type": "image/jpeg" } });
    }
    assert.equal(init?.method, "POST");
    if (url.pathname === "/v1/scans/supervised-archive") {
      assert.ok(init?.body instanceof FormData);
      archived++;
      return Response.json({ scan_id: scanId, card_uuid: scanId, status: "supervised_archive_pending_lesson", front_sha256: "a".repeat(64), back_sha256: "b".repeat(64), image_pair_sha256: "c".repeat(64) });
    }
    const body = JSON.parse(String(init?.body));
    if (url.pathname === "/v1/obbfb-market-comp/recovery") {
      assert.equal(body.owner, "kingmaker-local-owner");
      if (body.action === "get" && body.scanId !== scanId) return Response.json({}, { status: 404 });
      return Response.json({ scans: [{
        scan_id: scanId, card_uuid: scanId, front_sha256: "a".repeat(64),
        back_sha256: "b".repeat(64), image_pair_sha256: "c".repeat(64),
      }] });
    }
    if (url.pathname === "/v1/obbfb-market-comp/parallel-photos") {
      assert.equal(body.identity.cardNumber, "57");
      return Response.json({ photos: [
        { id: "ebay:111111111111", parallel: "Ice Prizm", imageUrl: "https://i.ebayimg.com/images/ice.jpg", dataUrl: "data:image/jpeg;base64,/9j/" },
        { id: "ebay:222222222222", parallel: "Silver Prizm", imageUrl: "https://i.ebayimg.com/images/silver.jpg", dataUrl: "data:image/jpeg;base64,/9j/" },
      ] });
    }
    if (url.hostname === "generativelanguage.googleapis.com") {
      assert.equal(new Headers(init?.headers).get("x-goog-api-key"), "test-only-gemini-key");
      assert.equal(url.search, "");
      const parts = body.contents[0].parts;
      if (webFinish && parts[1].text === "TARGET BACK") {
        return Response.json({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify({
          printedProductLine: "2024 PANINI – WNBA PRIZM BASKETBALL", player: "Paige Bueckers", cardNumber: "57",
          matchedReferenceIds: webFinish === "match" ? ["ebay:111111111111"] : ["ebay:111111111111", "ebay:222222222222"],
          visiblePattern: "Large angular shards", confidence: 0.96,
        }) }] } }] });
      }
      if (blueFinish && parts[1].text === "TARGET BACK") {
        assert.equal(parts[3].text, "TARGET FRONT");
        assert.equal(parts.filter((part: { inlineData?: object }) => part.inlineData).length, 5);
        return Response.json({
          candidates: [{ finishReason: "STOP", content: { parts: [{ text: JSON.stringify({
            printedProductLine: "2026 PANINI – WNBA PRIZM BASKETBALL",
            player: "Napheesa Collier", cardNumber: "41",
            matchedReferenceIds: blueFinish === "match" ? ["velocity-rice", "velocity-bueckers"] : ["velocity-rice"],
            visiblePattern: "Intersecting angular blue foil lines", confidence: 0.94,
          }) }] } }],
        });
      }
      assert.equal(parts[1].text, "FRONT CARD PHOTO");
      assert.equal(parts[3].text, "BACK CARD PHOTO");
      assert.notEqual(parts[2].inlineData.data, parts[4].inlineData.data);
      return Response.json({
        candidates: [{ finishReason: "STOP", content: { parts: [{
          text: JSON.stringify(webFinish ? {
            ...identity, year: "2026", printedReleaseYear: "2026", copyrightYear: "2026",
            player: "Paige Bueckers", cardNumber: "57", brandSet: "WNBA Prizm Basketball",
            parallel: "Silver Prizm",
          } : blueFinish ? {
            ...identity, year: "2024", printedReleaseYear: "2024", copyrightYear: "2024",
            player: "Napheesa Collier", cardNumber: "41", brandSet: "WNBA Prizm Basketball",
            parallel: null, notes: "Blue crossed foil",
          } : partial ? { ...identity, parallel: null } : identity),
        }] } }],
      }, { status: geminiStatus });
    }
    if (url.pathname === "/v1/obbfb-inventory/commercial") {
      switch (body.action) {
        case "ebay_asking_prices":
          return Response.json({ ok: true, listings: [
            { itemId: row.ebayItemId, title: "Lane Hutson", price: 10 },
            { itemId: "222222222222", title: "Unlinked", price: 999.99 },
            { itemId: "333333333333", title: "Threshold", price: 1000 },
          ] });
        case "find_image_pair":
          return Response.json({ ok: true, items: [] });
        case "create":
          assert.equal(body.items[0].price, clearance || noSold || partial ? 0 : 12.99);
          if (noSold) {
            assert.equal(body.items[0].metadata.listingWorkflow.publishAllowed, false);
            assert.deepEqual(body.items[0].metadata.instacomp.soldCompEvidence, []);
          }
          created++;
          lockableDraft = body.items[0];
          return Response.json({ ok: true, items: body.items });
        case "project_master":
          return Response.json({ ok: true });
        case "master_update":
          assert.equal(body.items[0].price, clearance ? 1.25 : 1);
          if (clearance) {
            assert.equal(body.items[0].obbfbOperatorSave, false);
            clearanceWrites++;
          }
          assert.equal(body.items[0].updateEbay, false);
          assert.equal(body.items[0].metadata.instacomp.sellerPriceOverride, true);
          return Response.json({ ok: true, results: [{ success: true, item: body.items[0] }] });
        case "master_get":
          if (body.items[0].inventoryItemId === scanId) {
            return Response.json({ ok: true, items: lockableDraft ? [lockableDraft] : [] });
          }
        // falls through: both fixture paths return the same active card
        case "master_list":
          return Response.json({ ok: true, items: [{
            ...row, sellerPriceOverride: locked ? 42 : false,
          }] });
      }
    }
    if (url.pathname === "/v1/obbfb-market-comp/search") {
      researchCalls++;
      if (noSold) return Response.json({ sold: [] });
      assert.equal(body.identity.player, identity.player);
      return Response.json({ sold: (clearance ? [1.50, 1.55] : [12, 8]).map((price, index) => ({
        title: "Lane Hutson #229", source: "mac_130point_exact_sold", sourceCategory: "sold",
        url: "https://www.ebay.com/itm/" + (222222222221 + index),
        price, soldAt: new Date(Date.now() - 86_400_000).toISOString(),
      })), active: [
        { title: "Lane Hutson #229", price: 11 },
        { title: "Lane Hutson #229 Rookie Variation", price: 17 },
      ] });
    }
    assert.fail("Unexpected external call or write: " + url.pathname);
  };

  try {
    const front = new File([new Uint8Array([255, 216, 255, 1])], "front.jpg", { type: "image/jpeg" });
    const back = new File([new Uint8Array([255, 216, 255, 2])], "back.jpg", { type: "image/jpeg" });
    assert.equal((await identifyOBBFBVision(front, back)).model, "gemini-3.1-flash-lite");
    assert.equal(parseOBBFBVisionJson(JSON.stringify({
      ...identity, year: "2024", printedReleaseYear: "2026", copyrightYear: "2026",
    })).year, null);
    assert.equal(parseOBBFBVisionJson(JSON.stringify({
      ...identity, year: "2026", printedReleaseYear: "2026", copyrightYear: "2026",
    })).year, "2026");
    const chrome = { ...identity, year: "2026", printedReleaseYear: "2026", copyrightYear: "2026",
      manufacturer: "Topps", brandSet: "Chrome Football", player: "George Kittle", cardNumber: "260" };
    assert.equal(parseOBBFBVisionJson(JSON.stringify({ ...chrome, chromeSurface: "patterned" })).parallel, null);
    assert.equal(parseOBBFBVisionJson(JSON.stringify({ ...chrome, chromeSurface: "plain", printedFinish: "REFRACTOR" })).parallel, null);
    assert.equal(parseOBBFBVisionJson(JSON.stringify({ ...chrome, chromeSurface: "plain", printedFinish: null })).parallel, "Base");
    const prism = { ...chrome, manufacturer: "Panini", brandSet: "WNBA Prizm Basketball", player: "Paige Bueckers" };
    for (const reading of [
      { ...prism, chromeSurface: "plain", parallel: "Prizm" },
      { ...prism, chromeSurface: "plain", printedFinish: "PRIZM" },
      { ...prism, chromeSurface: "patterned", notes: "White Seismic repeating foil" },
      { ...prism, chromeSurface: "smooth_reflective", notes: "Silver Prizm rainbow foil" },
    ]) assert.equal(parseOBBFBVisionJson(JSON.stringify(reading)).parallel, null);
    assert.ok(parseOBBFBVisionJson(JSON.stringify({ ...prism, parallel: "White Seismic Prizm",
      frontBackAgreement: "different_card" })).confidence < 0.7);
    const collier = parseOBBFBVisionJson(JSON.stringify({
      ...identity, year: null, printedReleaseYear: null, copyrightYear: null,
      player: "Napheesa Collier", cardNumber: "41", brandSet: "WNBA Prizm Basketball",
      parallel: "Blue Prizm", notes: "The back explicitly states '2026 PANINI – WNBA PRIZM BASKETBALL' and '© 2026'.",
    }));
    assert.equal(collier.year, "2026");
    assert.equal(collier.parallel, null);
    assert.ok(collier.confidence < 0.7);
    blueFinish = "match";
    const compared = (await identifyOBBFBVision(front, back)).identity;
    assert.equal(compared.year, "2026");
    assert.equal(compared.parallel, "Blue Velocity Prizm");
    blueFinish = "ambiguous";
    const ambiguous = (await identifyOBBFBVision(front, back)).identity;
    assert.equal(ambiguous.year, "2026");
    assert.equal(ambiguous.parallel, null);
    assert.ok(ambiguous.confidence < 0.7);
    blueFinish = null;
    webFinish = "match";
    const webCompared = (await identifyOBBFBVision(front, back)).identity;
    assert.equal(webCompared.year, "2026");
    assert.equal(webCompared.parallel, "Ice Prizm");
    webFinish = "conflict";
    assert.equal((await identifyOBBFBVision(front, back)).identity.parallel, null);
    webFinish = null;
    partial = true;
    assert.ok((await identifyOBBFBVision(front, back)).identity.confidence < 0.7);
    assert.equal(cloudflareCalls, 0);
    geminiStatus = 429;
    assert.match((await identifyOBBFBVision(front, back)).model, /^@cf\//);
    assert.equal(cloudflareCalls, 1);

    assert.equal((await GET(new Request(endpoint))).status, 401);
    const preview = async (query: string) => (await GET(new Request(endpoint + query, { headers: { cookie } }))).json();
    const low = await preview("?max=10");
    assert.equal(low.listings.length, 1);
    assert.equal(low.listings[0].askingPrice, 10);
    assert.equal((await preview("?max=1000&exclusiveMax=1")).listings.length, 2);
    assert.equal((await preview("?min=1000")).listings.length, 1);
    assert.equal((await preview("?min=5&max=10")).listings.length, 1);
    const token = low.listings[0].token;
    const research = (token: string) => POST(new Request(endpoint, {
      method: "POST", headers: { cookie, "Content-Type": "application/json" }, body: JSON.stringify({ token }),
    }));
    assert.equal((await research("a" + token)).status, 400);
    locked = true;
    assert.equal((await (await research(token)).json()).status, "Seller locked");
    assert.equal((await preview("?max=10")).listings[0].token, null);
    assert.equal(researchCalls, 0);
    locked = false;
    const result = await (await research(token)).json();
    assert.equal(result.status, "comped");
    assert.equal(result.medianComp, 10);
    assert.equal(result.suggestedPrice, 12.99);
    assert.equal(result.evidence.length, 2);
    assert.equal(researchCalls, 1);
    geminiStatus = 200;
    const stagedUpload = new FormData();
    stagedUpload.set("front", front);
    stagedUpload.set("back", back);
    stagedUpload.set("phase", "archive");
    const archivedReceipt = await (await intake(new NextRequest("https://truelycollectables.com/api/kingmaker/obbfb-intake", {
      method: "POST", headers: { cookie }, body: stagedUpload,
    }))).json();
    assert.equal(archivedReceipt.stage, "archived");
    assert.equal(archivedReceipt.scanId, scanId);
    assert.equal(created, 0);
    archived = 0;
    const hockeySeason = parseOBBFBVisionJson(JSON.stringify({ ...identity,
      year: "2024-25", printedReleaseYear: "2024-25", brandSet: "2024-25 Series 1 Hockey", frontBackAgreement: "same_card",
    }), "2026-27");
    assert.equal(hockeySeason.year, "2026-27");
    assert.equal(hockeySeason.brandSet, "Upper Deck Series 1 Hockey");
    const scanPair = () => {
      const form = new FormData();
      form.set("front", front);
      form.set("back", back);
      return intake(new NextRequest("https://truelycollectables.com/api/kingmaker/obbfb-intake",
        { method: "POST", headers: { cookie }, body: form }));
    };
    partial = true;
    const partialRes = await (await scanPair()).json();
    assert.equal(partialRes.success, true);
    assert.equal(partialRes.stage, "review_required");
    assert.equal(partialRes.identityComplete, false);
    assert.ok(partialRes.inventoryItemId);
    assert.equal(created, 1);
    lockableDraft = null;
    created = 0;
    partial = false;
    noSold = true;
    const unpriced = await (await scanPair()).json();
    assert.equal(unpriced.stage, "complete");
    assert.equal(unpriced.pricingSucceeded, false);
    assert.equal(unpriced.pricing.suggestedPrice, null);
    assert.equal(created, 1);
    const manualWithoutComps = await lockDraft(new NextRequest("https://truelycollectables.com/api/kingmaker/obbfb-lock", {
      method: "POST", headers: { cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ confirmed: true, inventoryItemId: scanId, price: 1,
        identity: unpriced.ai, title: unpriced.title, description: unpriced.description }),
    }));
    assert.equal(manualWithoutComps.status, 200);
    assert.equal((await manualWithoutComps.json()).published, false);
    lockableDraft = null;
    created = 0;
    noSold = false;
    const retryPair = (id: string) => intake(new NextRequest("https://truelycollectables.com/api/kingmaker/obbfb-intake", {
      method: "POST", headers: { cookie, "Content-Type": "application/json" }, body: JSON.stringify({ scanId: id }),
    }));
    assert.equal((await retryPair("aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeef")).status, 404);
    const archiveCount = archived;
    const staged = await (await retryPair(scanId)).json();
    assert.equal(archived, archiveCount);
    assert.equal(staged.pricingSucceeded, true);
    assert.deepEqual(staged.pricing.activeCompetition, [{ title: "Lane Hutson #229", price: 11 }]);
    const save = await lockDraft(new NextRequest("https://truelycollectables.com/api/kingmaker/obbfb-lock", {
      method: "POST", headers: { cookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        confirmed: true, inventoryItemId: scanId, price: 1,
        identity: staged.ai, title: staged.title, description: staged.description,
      }),
    }));
    assert.equal(save.status, 200);
    const saved = await save.json();
    assert.equal(saved.price, 1);
    assert.equal(saved.published, false);
    assert.equal(created, 1);
    assert.equal(archived, 2);
    lockableDraft = null;
    clearance = true;
    const stagedLow = await (await scanPair()).json();
    assert.equal(stagedLow.pricing.suggestedPrice, 0);
    const bulkLock = () => lockDraft(new NextRequest("https://truelycollectables.com/api/kingmaker/obbfb-lock", {
      method: "POST", headers: { cookie, "Content-Type": "application/json" },
      body: JSON.stringify({ confirmed: true, inventoryItemId: scanId, price: 1.25, mode: "bulk_clearance" }),
    }));
    const bulkSaved = await (await bulkLock()).json();
    assert.equal(bulkSaved.price, 1.25);
    lockableDraft = { ...lockableDraft as unknown as Record<string, unknown>, price: 1.25 };
    assert.equal((await bulkLock()).status, 409);
    assert.equal(clearanceWrites, 1);
    console.log("PASS: paired Gemini, quota fallback, seller review, live-ask boundaries, price locks and read-only re-comp");
  } finally {
    globalThis.fetch = original;
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
