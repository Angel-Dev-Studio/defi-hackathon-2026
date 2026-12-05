// F-42: a deployed contract must never be reported as "Not deployed yet" before the client has read the chain.
import assert from "node:assert/strict";
import test from "node:test";
import { LOADING_NOTE, addressSlot, readNoteFor } from "./read-state.ts";

test("server render / first paint (mode unknown) with a known deployment is a loading state", () => {
  assert.equal(readNoteFor({ mode: null, deployed: true, snapStatus: "idle" }), LOADING_NOTE);
  assert.notEqual(readNoteFor({ mode: null, deployed: true, snapStatus: "idle" }), "Not deployed yet");
});

test("every state with a known deployment avoids 'Not deployed yet'", () => {
  for (const mode of [null, "live", "mock"] as const) {
    for (const snapStatus of ["idle", "loading", "error", "success"]) {
      assert.notEqual(readNoteFor({ mode, deployed: true, snapStatus }), "Not deployed yet", `${mode}/${snapStatus}`);
    }
  }
});

test("'Not deployed yet' only when the address is absent from the deployment config", () => {
  assert.equal(readNoteFor({ mode: null, deployed: false, snapStatus: "idle" }), "Not deployed yet");
  assert.equal(readNoteFor({ mode: "live", deployed: false, snapStatus: "idle" }), "Not deployed yet");
});

test("live read states keep their wording", () => {
  assert.equal(readNoteFor({ mode: "live", deployed: true, snapStatus: "error" }), "Read unavailable · retrying");
  assert.equal(readNoteFor({ mode: "live", deployed: true, snapStatus: "loading" }), "Reading Fuji…");
  assert.equal(readNoteFor({ mode: "live", deployed: true, snapStatus: "success" }), null);
});

test("a known address is always shown", () => {
  for (const snapLoaded of [false, true]) {
    for (const fromConfig of [false, true]) assert.equal(addressSlot("0xabc", { fromConfig, deployed: true, snapLoaded }), "address");
  }
});

test("chain-derived addresses are loading until the snapshot lands, then truly absent", () => {
  assert.equal(addressSlot(null, { fromConfig: false, deployed: true, snapLoaded: false }), "loading");
  assert.equal(addressSlot(null, { fromConfig: false, deployed: true, snapLoaded: true }), "not-deployed");
  assert.equal(addressSlot(null, { fromConfig: false, deployed: false, snapLoaded: false }), "not-deployed");
});

test("config addresses missing from deployment.json are not deployed", () => {
  assert.equal(addressSlot(null, { fromConfig: true, deployed: true, snapLoaded: false }), "not-deployed");
});
