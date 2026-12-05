// F-39: the /pitch deck. Eleven slides s1..s11, and every figure on them comes from a source module (cost.ts,
// deployment.json, competitors.ts), a contract constant or a README measurement, never retyped in the dictionaries.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { en } from "../i18n/en.ts";
import { tr } from "../i18n/tr.ts";
import { CHECKED } from "./competitors.ts";
import { MEASURED, redeemCostE8, usdSig } from "./cost.ts";
import { BATCH_CALLS, CONTRACT, DECK_PATH, FULL_TX_GAS, PER_CALL_CEILING_E8, PITCH_SLIDES, README_FACTS, SITE_HOST, bpsPct, deckDate, pitchFigures, shortHex } from "./pitch.ts";

const dep = JSON.parse(readFileSync(new URL("./deployment.json", import.meta.url), "utf8"));
const readme = readFileSync(new URL("../../../../README.md", import.meta.url), "utf8");
const sol = (name: string) => readFileSync(new URL(`../../../../contracts/src/float402/${name}`, import.meta.url), "utf8");
const F = pitchFigures(dep);
const E = en as Record<string, string>;
const T = tr as Record<string, string>;

test("eleven slides with ids s1..s11, in order", () => {
  assert.equal(PITCH_SLIDES.length, 11);
  assert.deepEqual([...PITCH_SLIDES], Array.from({ length: 11 }, (_, i) => `s${i + 1}`));
});

test("cost figures are what cost.ts computes from the measured inputs", () => {
  const perRedeem = redeemCostE8(MEASURED.redeemGasMedian, MEASURED.gasPriceWei, MEASURED.avaxUsdE8);
  assert.equal(F.perRedeem, usdSig(perRedeem));
  assert.equal(F.perCall, usdSig(perRedeem / BATCH_CALLS));
  assert.equal(F.perRedeem, "0.0044"); // README §6 step 4: about $0.0044 per redemption
  assert.equal(F.perCall, "0.000044"); // README §6 step 4: about $0.000044 per call for 100 calls
  assert.equal(F.batchCalls, "100");
  // full transaction (s4): 205,581 gas from README §6, under $0.0001 per call for 100 calls
  assert.ok(readme.includes("205,581 gas"), "README states the full-transaction gas");
  assert.equal(FULL_TX_GAS, 205_581n);
  assert.equal(F.perCallFullE8, redeemCostE8(FULL_TX_GAS, MEASURED.gasPriceWei, MEASURED.avaxUsdE8) / BATCH_CALLS);
  assert.ok(F.perCallFullE8 < PER_CALL_CEILING_E8, `full tx per call ${F.perCallFullE8} e8 is not under the ceiling`);
  assert.equal(F.perCallCeiling, "0.0001");
  assert.ok(readme.includes("under $0.0001 per call"));
});

test("addresses, chain ids and rates come from deployment.json", () => {
  assert.equal(F.treasury, shortHex(dep.Float402Treasury));
  assert.equal(F.treasury, "0xde7e…f51d");
  assert.equal(F.treasuryFull, dep.Float402Treasury);
  assert.equal(F.fujiChainId, String(dep.chainId));
  assert.equal(F.l1ChainId, String(dep.l1.chainId));
  assert.equal(F.l1Name, dep.l1.name);
  assert.equal(F.l1Order, shortHex(dep.l1.orderTx));
  assert.equal(F.l1Order, "0x3b38…ae82");
  assert.equal(F.feePct, bpsPct(dep.feeBps));
  assert.equal(F.feePct, "0.3");
  assert.equal(F.sharePct, bpsPct(dep.protocolShareBps));
  assert.equal(F.sharePct, "10");
});

test("contract maxima and the collateral rule match the Solidity constants", () => {
  assert.match(sol("Float402Treasury.sol"), new RegExp(`MAX_FEE_BPS = ${CONTRACT.maxFeeBps};`));
  assert.match(sol("Float402Treasury.sol"), /MIN_VAULT_COVERAGE_BPS = 11_000;/);
  assert.equal(CONTRACT.minVaultCoverageBps, 11_000);
  assert.match(sol("Float402ReceivablePool.sol"), /MAX_PROTOCOL_SHARE_BPS = 2_000;/);
  assert.equal(CONTRACT.maxProtocolShareBps, 2_000);
  assert.equal(F.maxFeePct, "1");
  assert.equal(F.maxSharePct, "20");
  assert.equal(F.coveragePct, "110");
});

test("README measurements are quoted, not re-measured", () => {
  assert.ok(readme.includes(`about ${README_FACTS.p256PrecompileGas} gas`), "P-256 precompile gas (README §2)");
  assert.ok(readme.includes(`about ${README_FACTS.p256SolidityGas} gas per \`execute\``), "Solidity P-256 gas (README §2)");
  assert.ok(readme.includes(`${README_FACTS.foundryTests} Foundry tests`), "Foundry test count (README header)");
  assert.ok(/Slither[^\n]*: 0 high/.test(readme) && README_FACTS.slitherHigh === 0, "Slither 0 high (README §8.1)");
  assert.equal(F.checked, CHECKED);
  assert.equal(deckDate(CHECKED, "en-GB"), "5 Dec 2026");
  assert.equal(SITE_HOST, "float402.vercel.app");
  assert.equal(DECK_PATH, "/pitch");
});

test("the dictionaries carry {placeholders} for the figures, never the figures themselves", () => {
  const keys = Object.keys(E).filter((k) => k.startsWith("pitch."));
  assert.ok(keys.length > 80, `only ${keys.length} pitch keys`);
  const figures = ["0.0044", "0.000044", "0.0001", "0xde7e", "0x3b38", "43113", "161901", "766", "110%", "0.3%", "10%", "20%", "30.8k", "380k", "ProofVault Policy"];
  for (const k of keys) {
    assert.ok(k in T, `${k} missing in tr`);
    for (const f of figures) {
      assert.ok(!E[k].includes(f), `en ${k} retypes ${f}`);
      assert.ok(!T[k].includes(f), `tr ${k} retypes ${f}`);
    }
  }
  for (const k of ["pitch.s3.n4p", "pitch.s4.r3b", "pitch.s5.p2"]) assert.ok(E[k].includes("${usd}") && T[k].includes("${usd}"), k);
  assert.ok(E["pitch.s4.r4b"].includes("{pct}") && E["pitch.s6.treasurySub"].includes("{pct}"));
  assert.ok(E["pitch.s7.r1c"].includes("{max}") && E["pitch.s7.r2c"].includes("{max}"));
  assert.ok(E["pitch.s6.tests"].includes("{tests}") && E["pitch.s6.tests"].includes("{high}"));
  // passkey counts are not on the slides (v3: 4 keys, 1 operational / 2 critical); never "two of three"
  for (const k of keys) assert.ok(!/two of three|üçte iki/i.test(E[k] + T[k]), k);
});
