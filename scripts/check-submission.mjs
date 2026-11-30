#!/usr/bin/env node
// check-submission.mjs — is this repo ready to submit to the DeFi Hackathon (4Vision × Team1 Türkiye)?
//
// Checks README.md and hackathon.json, then verifies every onchain claim against the chain itself:
// contracts have code, transactions exist and succeeded, source is verified, an L1 answers on its RPC.
//
//   node scripts/check-submission.mjs            human-readable report
//   node scripts/check-submission.mjs --json     machine-readable report (used by the judge tool)
//   node scripts/check-submission.mjs --offline  skip network checks
//
// Node 18+ and no dependencies. Exit code 1 when anything fails; warnings do not fail.

import { readFileSync, existsSync } from "node:fs";
import { execSync } from "node:child_process";

const KICKOFF = Date.parse("2026-12-02T16:00:00Z");
const DEADLINE = Date.parse("2026-12-05T13:30:00Z");
const TRACKS = ["trading", "lending", "payments", "infra", "rwa", "tokenization"];
const KNOWN = {
  43113: { name: "Avalanche Fuji", rpc: "https://api.avax-test.network/ext/bc/C/rpc", explorer: "https://testnet.snowtrace.io", verify: "https://api.routescan.io/v2/network/testnet/evm/43113/etherscan/api" },
  43114: { name: "Avalanche C-Chain", rpc: "https://api.avax.network/ext/bc/C/rpc", explorer: "https://snowtrace.io", verify: "https://api.routescan.io/v2/network/mainnet/evm/43114/etherscan/api" },
};
const ADDR = /^0x[0-9a-fA-F]{40}$/, TX = /^0x[0-9a-fA-F]{64}$/, URL_RE = /^https?:\/\/\S+$/;

const args = new Set(process.argv.slice(2));
const JSON_OUT = args.has("--json"), OFFLINE = args.has("--offline");
const results = [];
const add = (status, area, msg) => results.push({ status, area, msg });
const ok = (a, m) => add("ok", a, m), warn = (a, m) => add("warn", a, m), fail = (a, m) => add("fail", a, m);

// ── README ────────────────────────────────────────────────────────────────
function checkReadme() {
  if (!existsSync("README.md")) return fail("README", "README.md is missing.");
  const raw = readFileSync("README.md", "utf8");
  const visible = raw.replace(/<!--[\s\S]*?-->/g, (c) => "\n".repeat((c.match(/\n/g) || []).length));
  const todos = visible.split("\n").map((l, i) => [i + 1, l]).filter(([, l]) => l.includes("TODO"));
  if (todos.length) fail("README", `${todos.length} TODO placeholder(s) left, first on line ${todos.slice(0, 5).map(([n]) => n).join(", ")}.`);
  else ok("README", "No TODO placeholders.");
  if (raw.includes("**Participant?** Fork this repo")) fail("README", "Delete the participant notice at the top.");
  for (const row of ["Demo video", "Repository", "Live demo"]) {
    const line = visible.split("\n").find((l) => l.startsWith(`| **${row}**`));
    if (!line) fail("README", `Row "${row}" is missing from the At a glance table.`);
    else if (!/https?:\/\//.test(line)) fail("README", `Row "${row}" has no link.`);
  }
  for (const h of ["## 2. Event partner technologies", "## 3. Onchain deployments", "### 8.1 Security and risks", "## 13. What works, what does not"])
    if (!raw.includes(h)) fail("README", `Section "${h.replace(/^#+ /, "")}" is missing; keep the template's sections.`);
}

// ── hackathon.json ────────────────────────────────────────────────────────
function loadManifest() {
  if (!existsSync("hackathon.json")) { fail("hackathon.json", "hackathon.json is missing."); return null; }
  try { return JSON.parse(readFileSync("hackathon.json", "utf8")); }
  catch (e) { fail("hackathon.json", `Not valid JSON: ${e.message}`); return null; }
}
function checkManifest(m) {
  const p = m.project || {}, l = m.links || {};
  if (!p.name || /TODO/.test(p.name)) fail("hackathon.json", "project.name is empty.");
  if (!p.oneLiner || p.oneLiner.length < 20) fail("hackathon.json", "project.oneLiner needs at least 20 characters.");
  const tracks = Array.isArray(p.tracks) ? p.tracks : [];
  if (!tracks.length || tracks.some((t) => !TRACKS.includes(t))) fail("hackathon.json", `project.tracks must use these ids: ${TRACKS.join(", ")}.`);
  if (!Array.isArray(m.team) || !m.team.length || m.team.length > 3) fail("hackathon.json", "team needs 1 to 3 members.");
  if (!URL_RE.test(l.repository || "")) fail("hackathon.json", "links.repository must be the public repository URL.");
  if (!URL_RE.test(l.demoVideo || "")) fail("hackathon.json", "links.demoVideo is required (2.5 minutes at most).");
  if (!URL_RE.test(l.liveDemo || "")) fail("hackathon.json", "links.liveDemo is required: a deployed frontend that talks to your contracts (Q-012).");
  else if (/localhost|127\.0\.0\.1|ngrok|trycloudflare|loca\.lt/.test(l.liveDemo)) fail("hackathon.json", "links.liveDemo must be a public deployment, not localhost or a tunnel.");
  if (!["fuji", "c-chain", "l1"].includes(m.network)) fail("hackathon.json", 'network must be "fuji", "c-chain" or "l1".');
  if (!Array.isArray(m.deployments) || !m.deployments.length) fail("hackathon.json", "deployments is empty. List every contract the product uses.");
  if (!Array.isArray(m.demoTransactions) || !m.demoTransactions.length) warn("hackathon.json", "demoTransactions is empty. Add the transactions your demo shows; judges use them to verify the flow.");
  if (!Array.isArray(m.mocked)) fail("hackathon.json", 'mocked must be a list (use [] if nothing is mocked).');
  if (typeof m.aiTools !== "string" || !m.aiTools || /TODO/.test(m.aiTools)) fail("hackathon.json", 'aiTools must say which AI tools you used and what for, or "None".');
  if ("priorWork" in m || (m.deployments || []).some((d) => d.preExisting)) fail("hackathon.json", "Existing projects and pre-kickoff code are not accepted (Q-001, Q-002); remove priorWork / preExisting.");
  if (m.l1Bonus) {
    const L = m.l1 || {};
    for (const k of ["name", "chainId", "rpcUrl", "explorer", "whyNotCChain"]) if (!L[k]) fail("L1", `l1Bonus is true but l1.${k} is missing.`);
    if (L.whyNotCChain && L.whyNotCChain.length < 40) warn("L1", "l1.whyNotCChain is short; the jury decides the bonus on this reason.");
  }
  for (const d of m.deployments || []) {
    if (!ADDR.test(d.address || "")) fail("deployments", `${d.name || "?"}: address is not a 0x… address.`);
    if (!d.chainId) fail("deployments", `${d.name || "?"}: chainId is missing.`);
    if (!TX.test(d.deployTx || "")) fail("deployments", `${d.name || "?"}: deployTx is required (the deploy transaction proves it was deployed after kickoff).`);
  }
  for (const t of m.demoTransactions || []) if (!TX.test(t.txHash || "")) fail("demoTransactions", `"${t.what || "?"}": txHash is not a 0x… transaction hash.`);
}

// ── git ───────────────────────────────────────────────────────────────────
function sh(cmd) { try { return execSync(cmd, { stdio: ["ignore", "pipe", "ignore"] }).toString().trim(); } catch { return ""; } }
function checkGit() {
  if (!sh("git rev-parse --is-inside-work-tree")) return warn("git", "Not a git repository; skipped git checks.");
  const commits = Number(sh(`git rev-list --count --since=${Math.floor(KICKOFF / 1000)} HEAD`) || 0);
  // A fork starts with the template's own commits; only pre-kickoff changes to project files count as earlier work.
  const TEMPLATE_FILES = /^(README\.md|AGENTS\.md|CLAUDE\.md|LICENSE|hackathon(\.schema)?\.json|\.gitignore|\.env\.example|\.mcp\.json|\.cursor\/|\.vscode\/|\.github\/|scripts\/|docs\/|contracts\/README\.md)/;
  const early = [...new Set(sh(`git log --until=${Math.floor(KICKOFF / 1000)} --name-only --format=`).split("\n").filter(Boolean))].filter((f) => !TEMPLATE_FILES.test(f));
  if (early.length) fail("git", `${early.length} project file(s) were committed before kickoff (e.g. ${early.slice(0, 3).join(", ")}). Code from before kickoff is not accepted (Q-001).`);
  else ok("git", "No project code committed before kickoff.");
  if (Date.now() > KICKOFF) (commits >= 5 ? ok : warn)("git", `${commits} commit(s) since kickoff.`);
  const tracked = sh("git ls-files").split("\n").filter(Boolean);
  if (tracked.some((f) => /(^|\/)\.env$/.test(f))) fail("secrets", ".env is committed. Remove it and rotate every key in it.");
  const hits = [];
  for (const f of tracked) {
    if (/\.(png|jpe?g|gif|webp|pdf|ico|lock)$|package-lock\.json$|(^|\/)(broadcast|out|cache|node_modules|lib)\//.test(f)) continue;
    let s; try { s = readFileSync(f, "utf8"); } catch { continue; }
    if (s.length > 400000) continue;
    if (/(private[_-]?key|PRIVATE_KEY|DEPLOYER_KEY)\s*[:=]\s*["']?(0x)?[0-9a-fA-F]{64}\b/.test(s) || /\b(mnemonic|seed[_ ]?phrase)\s*[:=]\s*["'][a-z]+( [a-z]+){11,23}["']/i.test(s)) hits.push(f);
  }
  hits.length ? fail("secrets", `Possible private key or seed phrase in: ${hits.join(", ")}. Remove it and rotate the key.`) : ok("secrets", "No private keys or seed phrases found in tracked files.");
}

// ── onchain ───────────────────────────────────────────────────────────────
async function rpc(url, method, params) {
  const r = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }), signal: AbortSignal.timeout(15000) });
  const j = await r.json(); if (j.error) throw new Error(j.error.message); return j.result;
}
function chainOf(m, chainId) {
  if (KNOWN[chainId]) return KNOWN[chainId];
  if (m.l1 && Number(m.l1.chainId) === Number(chainId)) return { name: m.l1.name, rpc: m.l1.rpcUrl, explorer: m.l1.explorer };
  return null;
}
async function blockTime(c, blockHex) { const b = await rpc(c.rpc, "eth_getBlockByNumber", [blockHex, false]); return parseInt(b.timestamp, 16) * 1000; }

async function checkLiveDemo(m) {
  const url = m.links && m.links.liveDemo;
  if (!URL_RE.test(url || "")) return;
  try {
    const r = await fetch(url, { redirect: "follow", signal: AbortSignal.timeout(15000), headers: { "user-agent": "defi-hackathon-check" } });
    r.ok ? ok("live demo", `${url} loads (HTTP ${r.status}).`) : fail("live demo", `${url} answered HTTP ${r.status}. Judges must be able to open it.`);
  } catch (e) { fail("live demo", `${url} did not load: ${e.message}`); }
}

async function checkOnchain(m) {
  if (m.l1 && m.l1.rpcUrl) {
    try {
      const id = parseInt(await rpc(m.l1.rpcUrl, "eth_chainId", []), 16);
      id === Number(m.l1.chainId) ? ok("L1", `${m.l1.name} answers on its RPC (chain ID ${id}).`) : fail("L1", `RPC answers with chain ID ${id}, hackathon.json says ${m.l1.chainId}.`);
    } catch (e) { fail("L1", `L1 RPC ${m.l1.rpcUrl} did not answer: ${e.message}`); }
  }
  for (const d of m.deployments || []) {
    const c = chainOf(m, d.chainId), label = `${d.name} (${d.address})`;
    if (!c) { fail("deployments", `${label}: unknown chainId ${d.chainId}. Use 43113, 43114 or your L1's chain ID.`); continue; }
    try {
      const code = await rpc(c.rpc, "eth_getCode", [d.address, "latest"]);
      if (!code || code === "0x") { fail("deployments", `${label}: no contract code on ${c.name}.`); continue; }
      ok("deployments", `${label}: contract found on ${c.name}.`);
      if (d.deployTx) {
        const rc = await rpc(c.rpc, "eth_getTransactionReceipt", [d.deployTx]);
        if (!rc) fail("deployments", `${label}: deployTx not found on ${c.name}.`);
        else {
          const t = await blockTime(c, rc.blockNumber);
          if (rc.contractAddress && rc.contractAddress.toLowerCase() !== d.address.toLowerCase()) warn("deployments", `${label}: deployTx created ${rc.contractAddress}, not this address (fine for proxies or factories; say so in README).`);
          if (t < KICKOFF) fail("deployments", `${label}: deployed ${new Date(t).toISOString()}, before kickoff. Redeploy after kickoff (Q-002).`);
          if (t > DEADLINE) warn("deployments", `${label}: deployed after the submission deadline.`);
        }
      }
      if (c.verify) {
        const r = await fetch(`${c.verify}?module=contract&action=getsourcecode&address=${d.address}`, { signal: AbortSignal.timeout(15000) }).then((x) => x.json()).catch(() => null);
        const verified = !!(r && Array.isArray(r.result) && r.result[0] && r.result[0].SourceCode);
        verified ? ok("verified", `${label}: source verified on the explorer.`) : warn("verified", `${label}: source not verified. Verify it so judges can read the code onchain.`);
        if (d.verified === true && !verified) fail("verified", `${label}: hackathon.json says verified, the explorer says no.`);
      }
    } catch (e) { fail("deployments", `${label}: ${c.name} RPC error: ${e.message}`); }
  }
  for (const t of m.demoTransactions || []) {
    const c = chainOf(m, t.chainId), label = `demo tx "${t.what}"`;
    if (!c) { fail("demoTransactions", `${label}: unknown chainId ${t.chainId}.`); continue; }
    try {
      const rc = await rpc(c.rpc, "eth_getTransactionReceipt", [t.txHash]);
      if (!rc) { fail("demoTransactions", `${label}: not found on ${c.name}.`); continue; }
      if (rc.status !== "0x1") { fail("demoTransactions", `${label}: transaction reverted.`); continue; }
      const time = await blockTime(c, rc.blockNumber);
      ok("demoTransactions", `${label}: succeeded on ${c.name} at ${new Date(time).toISOString()}.`);
      if (time < KICKOFF) fail("demoTransactions", `${label}: happened before kickoff.`);
      if (m.l1Bonus && m.l1 && Number(t.chainId) === Number(m.l1.chainId)) ok("L1", `Real transaction on the L1: ${label}.`);
    } catch (e) { fail("demoTransactions", `${label}: ${e.message}`); }
  }
  if (m.l1Bonus && !(m.demoTransactions || []).some((t) => m.l1 && Number(t.chainId) === Number(m.l1.chainId)))
    fail("L1", "l1Bonus is true but no demo transaction is on the L1. The bonus needs real transactions on it.");
}

// ── run ───────────────────────────────────────────────────────────────────
checkReadme();
const m = loadManifest();
if (m) checkManifest(m);
checkGit();
if (m && !OFFLINE) { await checkLiveDemo(m); await checkOnchain(m); }

const failed = results.filter((r) => r.status === "fail").length, warned = results.filter((r) => r.status === "warn").length;
if (JSON_OUT) {
  console.log(JSON.stringify({ ready: failed === 0, failed, warned, project: m?.project?.name ?? null, network: m?.network ?? null, l1Bonus: !!m?.l1Bonus, results }, null, 2));
} else {
  const icon = { ok: "✓", warn: "!", fail: "✗" };
  for (const r of results) console.log(`${icon[r.status]} [${r.area}] ${r.msg}`);
  console.log(failed ? `\n✗ ${failed} problem(s) to fix before submitting${warned ? `, ${warned} warning(s)` : ""}.` : `\n✓ Ready to submit${warned ? ` (${warned} warning(s) worth a look)` : ""}.`);
}
process.exit(failed ? 1 : 0);
