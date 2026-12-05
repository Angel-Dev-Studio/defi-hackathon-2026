// F-17: EN/TR dictionaries. Key parity is also enforced by the compiler (tr: Record<keyof en, string>); this adds the runtime view.
import assert from "node:assert/strict";
import test from "node:test";
import { dateLocale, dictionaries, formatDueTime, interpolate, parseLang, translate } from "./index.ts";
import { en } from "./en.ts";
import { tr } from "./tr.ts";

const enKeys = Object.keys(en).sort();
const trKeys = Object.keys(tr).sort();
const params = (s: string) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();

test("en and tr have exactly the same keys", () => {
  assert.deepEqual(trKeys, enKeys);
  assert.ok(enKeys.length > 400, "the dictionary covers every page");
});

test("no empty strings, no untranslated copies of long sentences", () => {
  for (const k of enKeys) {
    const e = (en as Record<string, string>)[k];
    const t = (tr as Record<string, string>)[k];
    assert.ok(e.trim().length > 0, `en ${k} is empty`);
    assert.ok(t.trim().length > 0, `tr ${k} is empty`);
    if (e.split(/\s+/).length >= 6) assert.notEqual(t, e, `tr ${k} is still the English sentence`);
  }
});

test("both languages use the same {placeholders} and the same **bold** pairs for every key", () => {
  for (const k of enKeys) {
    const e = (en as Record<string, string>)[k];
    const t = (tr as Record<string, string>)[k];
    assert.deepEqual(params(t), params(e), `placeholders differ in ${k}`);
    assert.equal((t.match(/\*\*/g) ?? []).length, (e.match(/\*\*/g) ?? []).length, `bold markers differ in ${k}`);
  }
});

test("plural keys come in _one/_other pairs in both languages", () => {
  for (const d of [en, tr] as Record<string, string>[]) {
    for (const k of Object.keys(d)) {
      if (k.endsWith("_one")) assert.ok(`${k.slice(0, -4)}_other` in d, `${k} has no _other`);
      if (k.endsWith("_other")) assert.ok(`${k.slice(0, -6)}_one` in d, `${k} has no _one`);
    }
  }
});

const PROTECTED = ["x402", "passkey", "ERC-8004", "ERC-4626", "ERC-721", "ProofVault", "Float402", "L1", "ICM", "C-Chain", "Fuji", "USDC", "AVAX", "token bucket", "keeper", "LP", "timelock", "P-256", "Morpho", "Chainlink", "Avalanche"];
const has = (s: string, term: string) => new RegExp(`(^|[^A-Za-z0-9])${term.replace(/[-.]/g, (m) => "\\" + m)}(?![A-Za-z0-9])`, "i").test(s);

test("protected technical terms that appear in en appear unchanged in tr", () => {
  let checked = 0;
  for (const k of enKeys) {
    const e = (en as Record<string, string>)[k];
    const t = (tr as Record<string, string>)[k];
    for (const term of PROTECTED) {
      if (has(e, term)) {
        checked++;
        assert.ok(t.toLowerCase().includes(term.toLowerCase()), `${k}: "${term}" was translated away in tr: ${t}`);
      }
    }
  }
  assert.ok(checked > 40, `only ${checked} term occurrences checked`);
});

test("the company label stays out of the dictionaries (it is a parameter)", () => {
  for (const d of [en, tr] as Record<string, string>[]) for (const v of Object.values(d)) assert.ok(!v.includes("Drobe"));
});

test("parseLang: ?lang=tr / en, case-insensitive, anything else is null", () => {
  assert.equal(parseLang("?lang=tr"), "tr");
  assert.equal(parseLang("?lang=en"), "en");
  assert.equal(parseLang("?x=1&lang=TR"), "tr");
  assert.equal(parseLang("lang=en"), "en");
  assert.equal(parseLang("?lang=de"), null);
  assert.equal(parseLang("?lang="), null);
  assert.equal(parseLang("?mock=1"), null);
  assert.equal(parseLang(""), null);
  assert.equal(parseLang(null), null);
  assert.equal(parseLang(undefined), null);
});

test("translate: interpolation, plural pairs, fallback", () => {
  assert.equal(interpolate("a {x} b {y}", { x: 1 }), "a 1 b {y}");
  assert.equal(translate("en", "calls", { n: 1 }), "1 call");
  assert.equal(translate("en", "calls", { n: 2 }), "2 calls");
  assert.equal(translate("en", "calls", { n: 0 }), "0 calls");
  assert.equal(translate("tr", "calls", { n: 1 }), "1 çağrı");
  assert.equal(translate("tr", "calls", { n: 5 }), "5 çağrı");
  assert.equal(translate("tr", "ven.demoUnit", { s: "60" }), "Demo: 1 vade günü = 60 sn");
  assert.equal(translate("en", "ven.demoUnit", { s: "60" }), "Demo: 1 term day = 60 s");
  assert.equal(translate("tr", "tre.paysNet", { vendor: "Term vendor", days: 30 }), "Term vendor satıcısına Net 30 vadeyle öder");
});

test("numbers are not localized: amounts passed in as text come out untouched in both languages", () => {
  assert.equal(translate("tr", "audit.bought", { rid: "1", amount: "0.02991" }).includes("0.02991"), true);
  assert.equal(translate("tr", "audit.swept", { amount: "1,234.56" }).includes("1,234.56"), true);
  assert.equal(dateLocale("tr"), "tr-TR");
  assert.equal(dateLocale("en"), "en-GB");
  assert.deepEqual(Object.keys(dictionaries), ["en", "tr"]);
});

test("formatDueTime shows the time of day, so a 60-second term day is not hidden behind a date", () => {
  const t = BigInt(Date.UTC(2026, 11, 5, 7, 9, 30) / 1000);
  assert.equal(formatDueTime(t, "en"), "07:09 UTC, 5 Dec");
  assert.match(formatDueTime(t, "tr"), /^5 Ara, 07:09 UTC$/);
});
