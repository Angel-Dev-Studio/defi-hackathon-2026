#!/usr/bin/env node
// Run the Float402 rehearsal against the already running local Avalanche network.
import { spawnSync } from "node:child_process";
import { createECDH } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const key = process.env.F402_LOCAL_PRIVATE_KEY;
if (!/^0x[0-9a-fA-F]{64}$/.test(key ?? "")) {
  console.error("Set F402_LOCAL_PRIVATE_KEY to the published avalanche-cli ewoq test key before running this command.");
  process.exit(1);
}

const tempRoot = realpathSync.native(tmpdir());
const envDir = mkdtempSync(join(tempRoot, "f53-local-icm-"));
const deploymentsRoot = realpathSync.native(join(root, "contracts", "deployments"));
const deploymentDir = join(deploymentsRoot, `local-${basename(envDir)}`);
let createdDeploymentDir = false;
try {
  mkdirSync(deploymentDir);
  createdDeploymentDir = true;
  const passkey = createECDH("prime256v1");
  passkey.generateKeys();
  writeFileSync(join(envDir, ".env"), [
    `PRIVATE_KEY=${key}`,
    "DEPLOYER_ADDRESS=0x8db97C7cEcE249c2b98bDC0226Cc4C2A57BF52FC",
    "FUJI_RPC_URL=http://127.0.0.1:9650/ext/bc/C/rpc",
    "L1_RPC_URL=http://127.0.0.1:9654/ext/bc/UiqcMT7GqAGseLhrYoHKcc4N8h4WQXAEMhDUEPrUBB6Z3LVa5/rpc",
    `PASSKEY_TEST_KEY=0x${passkey.getPrivateKey("hex").padStart(64, "0")}`,
    "",
  ].join("\n"), { mode: 0o600 });

  // Keep platform/tool settings without importing another deployment's credentials or addresses.
  const inherited = new Set([
    "PATH", "PATHEXT", "HOME", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "SYSTEMROOT", "WINDIR", "COMSPEC",
    "TMP", "TEMP", "TMPDIR", "APPDATA", "LOCALAPPDATA", "FOUNDRY_SOLC", "FOUNDRY_LINT_ON_BUILD",
  ]);
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => inherited.has(name.toUpperCase())));
  Object.assign(env, {
    F402_ENV_DIR: envDir,
    F402_REHEARSAL: "1",
    F402_FUJI_CHAIN_ID: "1337",
    F402_L1_CHAIN_ID: "161902",
  });
  for (const args of [["keys"], ["deploy", "--go"], ["l1", "--go", "--icm-wait"]]) {
    console.log(`\n== f402-fuji-run ${args.join(" ")} ==`);
    const result = spawnSync(process.execPath, ["scripts/f402-fuji-run.mjs", ...args], { cwd: root, env, stdio: "inherit" });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`${args[0]} failed (${result.signal ?? `exit ${result.status}`})`);
  }
  console.log("\nLOCAL AVALANCHE ICM VERIFIED");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  if (createdDeploymentDir && dirname(realpathSync.native(deploymentDir)) === deploymentsRoot) {
    rmSync(deploymentDir, { recursive: true, force: true });
  }
  if (dirname(realpathSync.native(envDir)) === tempRoot) rmSync(envDir, { recursive: true, force: true });
}
