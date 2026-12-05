// F-24: the redesigned home page. Section order, the flow animation's timing, proof links from deployment.json, the new
// headline in both languages, and the honesty rules the home page copy must keep (README §6, §3.3, §13).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { en } from "../i18n/en.ts";
import { tr } from "../i18n/tr.ts";
import { AXIS_LEVELS, COMPETITORS, SELF_ID, inCell } from "./competitors.ts";
import { BRANCH_DELAY_MS, FLOW, FLOW_CYCLE_MS, FLOW_STEPS, EDGE, LEVEL_POS, SECTION_IDS, SPREAD, flowTiming, pct, placeCell, proofLinks, x402PackageUrl } from "./landing.ts";

const E = en as Record<string, string>;
const T = tr as Record<string, string>;
const deployment = JSON.parse(readFileSync(new URL("./deployment.json", import.meta.url), "utf8")) as Record<string, unknown> & { l1?: { orderTx?: string | null; deliveryTx?: string | null } };
const css = readFileSync(new URL("../../app/(float402)/float402.module.css", import.meta.url), "utf8");

test("the headline is B in both languages", () => {
  assert.equal(E["land.h1"], "Your agents spend. Your capital keeps earning.");
  assert.equal(T["land.h1"], "Ajanların harcar. Sermayen kazanmaya devam eder.");
  // the hero splits it into two lines at the sentence break
  for (const s of [E["land.h1"], T["land.h1"]]) assert.equal(s.split(/(?<=\.)\s+/).length, 2);
});

test("eight sections in order: positioning right after the proof strip, engines and money flow are one section", () => {
  assert.equal(new Set(SECTION_IDS).size, SECTION_IDS.length, "duplicate section id");
  assert.deepEqual([...SECTION_IDS], ["top", "proof", "positioning", "engines", "controls", "avalanche", "dev", "start"]);
});

test("quadrant: F-20's three levels sit evenly, axes cross at level 1, Float402 alone in the top-right corner", () => {
  assert.deepEqual(LEVEL_POS.map((v) => Math.round(v * 10) / 10), [16.7, 50, 83.3]);
  const self = COMPETITORS.find((p) => p.id === SELF_ID)!;
  const [pt] = placeCell(self.x, self.y, [self.id]);
  assert.ok(pt.left > 50 && pt.top < 50, "Float402 is not in the top-right quadrant");
  assert.equal(pt.left, Math.round(LEVEL_POS[2] * 100) / 100);
});

test("quadrant: products in one cell never overlap and never leave their level band or the plot", () => {
  for (const y of AXIS_LEVELS) {
    for (const x of AXIS_LEVELS) {
      const cell = inCell(x, y);
      const placed = placeCell(x, y, cell.map((p) => p.id));
      assert.equal(placed.length, cell.length);
      for (let k = 0; k < placed.length; k++) {
        const p = placed[k];
        assert.ok(p.left >= EDGE && p.left <= 100 - EDGE, `${p.id} leaves the plot: ${p.left}`);
        assert.ok(p.left > (x * 100) / 3 && p.left < ((x + 1) * 100) / 3, `${p.id} left its money level ${x}: ${p.left}`);
        assert.equal(p.top, Math.round((100 - LEVEL_POS[y]) * 100) / 100, `${p.id} left its rule level ${y}`);
        if (k) assert.ok(p.left - placed[k - 1].left >= SPREAD - 0.01, `${p.id} overlaps ${placed[k - 1].id}`);
      }
    }
  }
  // the busiest cell today (Circle, Nevermined, Skyfire at rule 1, money 0) fits; four would not silently overlap
  assert.equal(inCell(0, 1).length, 3);
  assert.throws(() => placeCell(0, 1, ["a", "b", "c", "d"]));
  assert.deepEqual(placeCell(1, 1, []), []);
});
test("flow: company, treasury, agent, vendor; one step lit at a time, each packet lands before the next step lights", () => {
  assert.deepEqual([...FLOW_STEPS], ["company", "treasury", "agent", "vendor"]);
  assert.ok(FLOW.litMs <= FLOW.stepMs, "a highlight runs into the next step");
  for (let i = 0; i < FLOW_STEPS.length; i++) {
    const { litDelayMs, linkDelayMs } = flowTiming(i);
    assert.equal(litDelayMs, i * FLOW.stepMs);
    if (i === FLOW_STEPS.length - 1) { assert.equal(linkDelayMs, null); continue; }
    assert.ok(linkDelayMs !== null && linkDelayMs > litDelayMs, "the packet leaves after the step lights");
    assert.ok(linkDelayMs + FLOW.linkMs <= flowTiming(i + 1).litDelayMs, `packet ${i} lands after step ${i + 1} lights`);
  }
  assert.ok(BRANCH_DELAY_MS >= flowTiming(FLOW_STEPS.length - 1).litDelayMs + FLOW.litMs, "the early-pay branch overlaps the vendor step");
  assert.ok(BRANCH_DELAY_MS + FLOW.litMs <= FLOW_CYCLE_MS, "the branch runs past the cycle");
  assert.throws(() => flowTiming(FLOW_STEPS.length));
  assert.throws(() => flowTiming(-1));
});

test("the CSS keyframes and the reduced-motion rule match the flow timing", () => {
  assert.match(css, new RegExp(`@keyframes f402-lit\\{0%,${pct(FLOW.litMs)}%\\{`), "highlight stop");
  assert.match(css, new RegExp(`@keyframes f402-pkt-x\\{0%\\{[^}]*\\}(?:[\\d.]+%\\{[^}]*\\})*${pct(FLOW.linkMs)}%,100%\\{`), "packet stop (row)");
  assert.match(css, new RegExp(`@keyframes f402-pkt-y\\{0%\\{[^}]*\\}(?:[\\d.]+%\\{[^}]*\\})*${pct(FLOW.linkMs)}%,100%\\{`), "packet stop (column)");
  assert.match(css, new RegExp(`--flow-cycle:${FLOW_CYCLE_MS}ms`), "cycle length");
  assert.match(css, /@media \(prefers-reduced-motion:reduce\)\{[^@]*\.mflow [^@]*animation:none/, "reduced motion stops the flow");
});

test("every contract in deployment.json is linked on the explorer, and the L1 order opens in our viewer", () => {
  const links = proofLinks({
    explorer: "https://testnet.snowtrace.io/",
    treasury: deployment.Float402Treasury as string,
    pool: deployment.Float402ReceivablePool as string,
    vendorTreasury: deployment.VendorTreasury as string,
    controlReceiver: deployment.Float402ControlReceiver as string,
    l1OrderTx: deployment.l1?.orderTx ?? null,
  });
  const byId = new Map(links.map((l) => [l.id, l]));
  for (const [id, key] of [["treasury", "Float402Treasury"], ["pool", "Float402ReceivablePool"], ["vendorTreasury", "VendorTreasury"], ["controlReceiver", "Float402ControlReceiver"]] as const) {
    assert.equal(byId.get(id)?.href, `https://testnet.snowtrace.io/address/${deployment[key]}`, id);
    assert.equal(byId.get(id)?.internal, false);
  }
  assert.equal(byId.get("l1Order")?.href, `/l1/tx/${deployment.l1?.orderTx}`);
  assert.equal(byId.get("l1Order")?.internal, true);
  // no delivery tx in deployment.json: nothing on the page may claim ICM delivery
  assert.equal(deployment.l1?.deliveryTx ?? null, null);
});

test("proof links: missing, zero or malformed values are left out; no explorer means no external link", () => {
  const links = proofLinks({ explorer: null, treasury: "0xcdd6Ce42dCFb5598080Bc8FA90054B78f985D1f0", pool: `0x${"0".repeat(40)}`, vendorTreasury: "0x123", controlReceiver: null, l1OrderTx: "0xabc" });
  assert.deepEqual(links, [{ id: "treasury", value: "0xcdd6Ce42dCFb5598080Bc8FA90054B78f985D1f0", href: null, internal: false }]);
  assert.equal(x402PackageUrl("https://github.com/o/r/"), "https://github.com/o/r/tree/main/x402");
});

test("every home key exists in both languages and is translated", () => {
  const home = Object.keys(E).filter((k) => k.startsWith("home."));
  assert.ok(home.length >= 40, `only ${home.length} home keys`);
  for (const k of home) {
    assert.ok(k in T, `tr is missing ${k}`);
    if (E[k].split(/\s+/).length >= 4) assert.notEqual(T[k], E[k], `tr ${k} is still English`);
  }
});

test("home copy stays inside the README facts", () => {
  const keys = Object.keys(E).filter((k) => k.startsWith("home.") || k.startsWith("land."));
  for (const d of [E, T]) {
    for (const k of keys) {
      const s = d[k];
      // the 110% rule covers moves into the vault and out to the owner, not a new receivable (README §6)
      if (s.includes("110")) assert.ok(!/receivable|alacak/i.test(s), `${k} ties the 110% buffer to receivables: ${s}`);
      // the L1 order was recorded, its ICM delivery to C-Chain was not shown (README §3.3)
      if (/\bICM\b/.test(s)) assert.match(s, /not shown|gösterilmedi/i, `${k} mentions ICM without saying delivery is not shown`);
      assert.doesNotMatch(s, /\baudited\b|guarantee|risk-free|denetlendi|garanti|risksiz/i, `${k} overclaims: ${s}`);
      // no reservation between vendors exists (README §13 known limitations)
      assert.doesNotMatch(s, /reserved for (each|a) vendor|satıcıya ayrılmış/i, `${k} claims per-vendor reservation`);
    }
  }
});
