// F-39: the /pitch deck. Eleven slides s1..s11, and every figure on them comes from a source module (cost.ts,
// deployment.json, competitors.ts), a contract constant or a README measurement, never retyped in the dictionaries.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { parseUnits } from "viem";
import { en } from "../i18n/en.ts";
import { tr } from "../i18n/tr.ts";
import { CHECKED } from "./competitors.ts";
import { MEASURED, redeemCostE8, usdSig } from "./cost.ts";
import { BATCH_CALLS, CONTRACT, DECK_PATH, FULL_TX_GAS, PER_CALL_CEILING_E8, PITCH_SLIDES, README_FACTS, SITE_HOST, bpsPct, deckDate, pitchFigures, shortHex } from "./pitch.ts";
import { REPO_URL } from "./site.ts";

const dep = JSON.parse(readFileSync(new URL("./deployment.json", import.meta.url), "utf8"));
const readme = readFileSync(new URL("../../../../README.md", import.meta.url), "utf8");
const manifest = JSON.parse(readFileSync(new URL("../../../../hackathon.json", import.meta.url), "utf8"));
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
  assert.ok(readme.includes(`about $${F.perRedeem} per redemption`));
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
  assert.equal(readme.match(/^\| `Float402Treasury` \| \[`(0x[\da-f]{40})`\]/mi)?.[1].toLowerCase(), F.treasuryFull.toLowerCase());
  assert.equal(F.treasuryUrl, `https://testnet.snowtrace.io/address/${F.treasuryFull}`);
  assert.equal(F.fujiChainId, String(dep.chainId));
  assert.equal(F.fujiChainId, "43113");
  assert.equal(F.l1ChainId, String(dep.l1.chainId));
  assert.ok(readme.includes(`| **EVM chain ID** | ${F.l1ChainId} |`));
  assert.equal(F.l1Name, dep.l1.name);
  assert.equal(F.l1Order, shortHex(dep.l1.orderTx));
  assert.equal(F.l1Order, "0x3b38…ae82");
  assert.equal(F.feePct, bpsPct(dep.feeBps));
  assert.equal(F.feePct, "0.3");
  assert.equal(F.sharePct, bpsPct(dep.protocolShareBps));
  assert.equal(F.sharePct, "10");

  const round = manifest.demoTransactions.find((tx: { what: string }) => tx.what.includes("paid call to Boundless"));
  assert.ok(round, "the live Boundless redemption is in the hackathon manifest");
  assert.equal(round.chainId, dep.chainId);
  assert.equal(F.boundlessUrl, `https://testnet.snowtrace.io/tx/${round.txHash}`);
  assert.equal(F.boundlessTx, "0x8e64…466e");
  assert.ok(readme.includes(F.boundlessUrl), "README §3.2 links the same redemption");
  assert.ok(round.what.includes(`${F.boundlessPaid} USDC paid`));
  assert.ok(round.what.includes(`${F.boundlessVendor} USDC to VendorTreasury`));
  const paid = parseUnits(F.boundlessPaid, 6);
  const vendor = parseUnits(F.boundlessVendor, 6);
  assert.equal(paid - vendor, paid * BigInt(dep.feeBps) / 10_000n);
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
  assert.ok(readme.includes(`${F.feePct}% settlement fee (cap ${F.maxFeePct}%, live on Fuji)`));
  assert.ok(readme.includes(`${F.sharePct}% of its realized discount profit (cap ${F.maxSharePct}%, changed only through the timelock)`));
});

test("security, yield, test counts and links match the current evidence", () => {
  assert.ok(readme.includes(`about ${F.p256Gas} gas`), "P-256 precompile gas (README §2)");
  assert.ok(readme.includes(`whole \`execute\` call (verification plus the action) costs about ${F.solidityGas} gas`), "Solidity P-256 gas (README §2)");
  for (const [count, suite] of [[F.foundryTests, "Foundry"], [F.keeperTests, "keeper"], [F.x402Tests, "x402"], [F.relayerTests, "relayer"]]) {
    assert.ok(readme.includes(`${count} ${suite} tests`), `${suite} test count (README header)`);
  }
  assert.equal(F.webTests, "125", "measured by npm test on this branch");
  assert.equal(README_FACTS.slitherHigh, 0);
  assert.match(readme, /Slither[^\n]*: 0 high/);
  assert.ok(readme.includes(`earns ${F.fujiYieldPct}% on Fuji today`));
  assert.ok(readme.includes(`operational threshold of ${F.unbrakeApprovals}, the critical threshold of ${F.criticalApprovals}`));
  assert.equal(F.deviceApprovals, "1");
  assert.ok(readme.includes("at least one device passkey must approve"));
  assert.equal(F.weeklyHours, "20", "weekly availability from the jury notes, answer 8");
  assert.equal(F.checked, CHECKED);
  assert.equal(deckDate(CHECKED, "en-GB"), "5 Dec 2026");
  assert.equal(deckDate(F.eventDate, "tr-TR"), "5 Ara 2026");
  assert.equal(`https://${SITE_HOST}`, manifest.links.liveDemo);
  assert.equal(REPO_URL, manifest.links.repository);
  assert.equal(DECK_PATH, "/pitch");
});

test("both pitch dictionaries use source-backed figures and show current limitations", () => {
  const keys = Object.keys(E).filter((k) => k.startsWith("pitch."));
  assert.deepEqual(keys.sort(), Object.keys(T).filter((k) => k.startsWith("pitch.")).sort());
  const placeholders: Record<string, string[]> = {
    "pitch.s1.foot": ["date"],
    "pitch.s3.n4p": ["usd"],
    "pitch.s3.foot": ["yield"],
    "pitch.s4.r3b": ["usd", "calls"],
    "pitch.s4.r4b": ["pct", "yield"],
    "pitch.s5.p1": ["gas", "sol"],
    "pitch.s5.p2": ["usd"],
    "pitch.s5.p3": ["name", "id"],
    "pitch.s5.order": ["tx"],
    "pitch.s6.l1": ["id"],
    "pitch.s6.treasurySub": ["pct"],
    "pitch.s6.admin": ["unbrake", "critical", "device"],
    "pitch.s6.tests": ["foundry", "keeper", "x402"],
    "pitch.s6.otherTests": ["web", "relayer", "high"],
    "pitch.s7.r1c": ["pct", "max"],
    "pitch.s7.r2c": ["pct", "max"],
    "pitch.s8.line": ["date", "yield"],
    "pitch.s9.p": ["hours"],
    "pitch.s10.boundless": ["paid", "vendor", "fee", "tx"],
  };
  for (const [lang, dict] of [["en", E], ["tr", T]] as const) {
    for (const [key, names] of Object.entries(placeholders)) {
      assert.deepEqual([...dict[key].matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort(), [...names].sort(), `${lang} ${key}`);
    }
    for (const key of keys) {
      assert.doesNotMatch(dict[key], /\b(?:0\.0044|0\.000044|0\.0001|0\.005|0\.004985|43113|161901|766|781|119|125|30\.8k|380k)\b|0x[\da-f]{4,}|\d+(?:[.,]\d+)?\s*%|%\s*\d|ProofVault Policy/i, `${lang} ${key} repeats a source figure`);
      assert.doesNotMatch(dict[key], /keeps earning|getiri kazanmaya devam|setup key|kurulum anahtarı|live delivery not shown|canlı teslim gösterilmiyor/i, `${lang} ${key} contains an outdated claim`);
    }
    assert.match(dict["pitch.s5.honest"], /Teleporter.*icm-relayer.*Fuji/);
    assert.match(dict["pitch.s6.approverSub"], /CFO.*CEO/i);
    assert.match(dict["pitch.s9.after"], /Team1\/ScaleX/);
  }
});
