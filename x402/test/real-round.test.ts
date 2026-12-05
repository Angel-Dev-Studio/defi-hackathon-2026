// Card F-48: offline tests for x402/demo/real-round.ts (--dry-run CLI, channel resume, preflight guards, --redeem, scrubbing).
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { padHex } from "viem";
import type { Hex } from "viem";
import { DEMO_PRICE, createScrubber, pickChatModel, runRealRound } from "../demo/real-round.ts";
import type { ChainAdapter } from "../demo/real-round.ts";

const AGENT_PK = padHex("0xa6e47", { size: 32 });
const KEEPER_PK = padHex("0xbee5", { size: 32 });
const FAKE_TX = padHex("0xf48", { size: 32 });
const T0 = 1_800_000_000_000;

function makeChain(init: {
  brakeCause?: number;
  vendorAllowed?: boolean;
  available?: bigint;
  paid?: bigint;
} = {}): { chain: ChainAdapter; redeemed: number } {
  let paid = init.paid ?? 0n;
  const holder = {
    redeemed: 0,
    chain: {
      chainId: 43113,
      now: () => T0,
      async readPreflight() {
        return {
          brakeCause: init.brakeCause ?? 0,
          vendorAllowed: init.vendorAllowed ?? true,
          available: init.available ?? 100_000n,
          paidCumulative: paid,
          paymentsPaused: false,
          priceGateOk: true,
          relayerBalanceWei: 100_000_000_000_000_000n,
        };
      },
      readAvailable: async () => init.available ?? 100_000n,
      readPaid: async () => paid,
      readBrakeCause: async () => init.brakeCause ?? 0,
      async redeem(receipt) {
        holder.redeemed++;
        paid = receipt.cumulative;
        return { txHash: FAKE_TX, status: "success" as const };
      },
    } satisfies ChainAdapter,
  };
  return holder;
}

test("real-round CLI --dry-run runs offline against local stub upstream and prints every required field", () => {
  const script = fileURLToPath(new URL("../demo/real-round.ts", import.meta.url));
  const env: Record<string, string> = {};
  for (const name of ["PATH", "SystemRoot", "TEMP", "TMP"]) {
    const val = process.env[name];
    if (val) env[name] = val;
  }
  const r = spawnSync(process.execPath, ["--experimental-strip-types", script, "--dry-run"], {
    env,
    encoding: "utf8",
    timeout: 30_000,
  });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /treasury:\s+0xDE7E0d7d04655B466FFbfC1F64CBE4B8b133F51D/i);
  assert.match(r.stdout, /vendor:\s+0x28edd25C1A72785EED27B58e0220ea80B18441Ea/i);
  assert.match(r.stdout, /selected model:\s+boundless-stub-chat-v1/);
  assert.match(r.stdout, /402 received:\s+price 5000/);
  assert.match(r.stdout, /receipt signed:\s+cumulative 5000/);
  assert.match(r.stdout, /proxy available:\s+100000/);
  assert.match(r.stdout, /upstream status:\s+200/);
  assert.match(r.stdout, /answer \(<=200c\):\s+Hello there from Float402 today!/);
  assert.match(r.stdout, /\[redeem\] skipped/);
});

test("runRealRound: resumes channel from paidCumulative, settles only with --redeem, and resolves 43113.json sibling", async () => {
  const logs: string[] = [];
  const c1 = makeChain({ paid: 55_000n });
  const proofVaultDepPath = fileURLToPath(new URL("../../contracts/deployments/43113.json", import.meta.url));
  const env = { AGENT_PRIVATE_KEY: AGENT_PK, KEEPER_PRIVATE_KEY: KEEPER_PK };

  const withoutRedeem = await runRealRound({
    env,
    deploymentPath: proofVaultDepPath,
    dryRun: true,
    redeem: false,
    chain: c1.chain,
    log: (l) => logs.push(l),
  });
  assert.equal(withoutRedeem.price402, DEMO_PRICE);
  assert.equal(withoutRedeem.signedCumulative, 60_000n, "continues from Fuji paidCumulative 55_000");
  assert.equal(withoutRedeem.redeem, undefined);
  assert.equal(c1.redeemed, 0);

  const c2 = makeChain({ paid: 55_000n });
  const withRedeem = await runRealRound({
    env,
    dryRun: true,
    redeem: true,
    chain: c2.chain,
    log: (l) => logs.push(l),
  });
  assert.equal(c2.redeemed, 1);
  assert.deepEqual(withRedeem.redeem, { txHash: FAKE_TX, status: "success", paid: 5_000n });
});

test("runRealRound: preflight stops on braked agent, disallowed vendor or zero available, and scrubs secrets", async () => {
  const env = {
    AGENT_PRIVATE_KEY: AGENT_PK,
    KEEPER_PRIVATE_KEY: KEEPER_PK,
    PROXY_UPSTREAM_API_KEY: "sk-SUPER-SECRET-BOUNDLESS-999",
  };
  await assert.rejects(
    () => runRealRound({ env, dryRun: true, chain: makeChain({ brakeCause: 1 }).chain, log: () => {} }),
    /braked on chain.*velocity/i,
  );
  await assert.rejects(
    () => runRealRound({ env, dryRun: true, chain: makeChain({ vendorAllowed: false }).chain, log: () => {} }),
    /not allowed/i,
  );
  await assert.rejects(
    () => runRealRound({ env, dryRun: true, chain: makeChain({ available: 0n }).chain, log: () => {} }),
    /Insufficient available/i,
  );

  assert.equal(
    pickChatModel([{ id: "text-embedding-3-small" }, { id: "qwen-2.5-chat" }]),
    "qwen-2.5-chat",
  );
  assert.equal(
    pickChatModel([{ id: "qwen-2.5-chat" }], "custom-model"),
    "custom-model",
  );

  const scrub = createScrubber(env as Record<string, string>);
  const scrubbed = scrub(`leaked ${env.PROXY_UPSTREAM_API_KEY} and ${(AGENT_PK as Hex).slice(2)}`);
  assert.equal(scrubbed.includes("SUPER-SECRET"), false);
  assert.equal(scrubbed.includes((AGENT_PK as Hex).slice(2)), false);
});
