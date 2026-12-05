// F-20: the "Where Float402 sits" chart data. Every dot must be checkable: levels on the two discrete axes, sources, check date.
import assert from "node:assert/strict";
import test from "node:test";
import { AXIS_LEVELS, CHECKED, COMPETITORS, SELF_ID } from "./competitors.ts";

const LEVELS = [0, 1, 2];

test("every position is a whole level 0..2 on both axes", () => {
  assert.deepEqual([...AXIS_LEVELS], LEVELS);
  for (const p of COMPETITORS) {
    assert.ok(LEVELS.includes(p.x), `${p.name} x=${p.x}`);
    assert.ok(LEVELS.includes(p.y), `${p.name} y=${p.y}`);
  }
});

test("names and ids are unique", () => {
  const names = COMPETITORS.map((p) => p.name.toLowerCase());
  const ids = COMPETITORS.map((p) => p.id);
  assert.equal(new Set(names).size, names.length, "duplicate name");
  assert.equal(new Set(ids).size, ids.length, "duplicate id");
});

test("Float402 is (2,2), verified, and the only self entry", () => {
  const self = COMPETITORS.filter((p) => p.id === SELF_ID);
  assert.equal(self.length, 1);
  assert.equal(self[0].name, "Float402");
  assert.equal(self[0].x, 2);
  assert.equal(self[0].y, 2);
  assert.equal(self[0].verified, true);
});

test("every verified entry has at least one https source; every source is https with a quote", () => {
  for (const p of COMPETITORS) {
    if (p.verified) assert.ok(p.sources.length >= 1, `${p.name} is verified but has no source`);
    for (const s of p.sources) {
      assert.match(s.url, /^https:\/\/[^\s/]+\.[^\s/]+/, `${p.name}: ${s.url}`);
      assert.ok(s.quote.trim().length > 0, `${p.name}: source ${s.url} has no quote`);
    }
  }
});

test("all six named competitors are present, each checked on the same date", () => {
  const names = COMPETITORS.map((p) => p.name);
  for (const n of ["t54", "Nevermined", "Skyfire", "Morpho", "Circle", "Coinbase"]) assert.ok(names.includes(n), `${n} missing`);
  assert.equal(CHECKED, "2026-12-05");
  for (const p of COMPETITORS) assert.equal(p.checked, CHECKED, `${p.name} checked ${p.checked}`);
});

test("one-line reasons in EN and TR for both axes; unverified entries say why", () => {
  for (const p of COMPETITORS) {
    for (const axis of ["x", "y"] as const) {
      const r = p.reason[axis];
      assert.ok(r.en.trim().length > 0 && r.tr.trim().length > 0, `${p.name} ${axis} reason empty`);
      assert.ok(!r.en.includes("\n") && !r.tr.includes("\n"), `${p.name} ${axis} reason is not one line`);
      assert.notEqual(r.tr, r.en, `${p.name} ${axis} TR reason is the English one`);
    }
    if (!p.verified) {
      assert.ok(p.unverified && p.unverified.en.trim() && p.unverified.tr.trim(), `${p.name} is unverified without a reason`);
    }
  }
});
