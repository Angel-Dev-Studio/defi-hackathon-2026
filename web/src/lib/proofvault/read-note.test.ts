// F-45: ProofVault server render must not claim "Not deployed yet" for a deployed contract.
import assert from "node:assert/strict";
import test from "node:test";
import { initialPollStatus, readNote } from "./read-note.ts";

test("first state of an existing read is loading, so the server render says Reading chain", () => {
  const status = initialPollStatus(async () => 1);
  assert.equal(status, "loading");
  assert.equal(readNote(status), "Reading chain…");
  assert.notEqual(readNote(status), "Not deployed yet");
});

test("'Not deployed yet' only when there is no read (address missing)", () => {
  assert.equal(initialPollStatus(null), "waiting");
  assert.equal(readNote("waiting"), "Not deployed yet");
});

test("error and success states", () => {
  assert.equal(readNote("error"), "Read unavailable · retrying");
  assert.equal(readNote("loading"), "Reading chain…");
});
