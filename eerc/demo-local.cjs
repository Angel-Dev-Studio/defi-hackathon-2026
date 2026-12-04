// Run from any directory: node eerc/demo-local.cjs
const fs = require("node:fs");
const path = require("node:path");
const { createHash } = require("node:crypto");
const { createRequire } = require("node:module");
const { execFileSync } = require("node:child_process");

const vendor = path.join(__dirname, "vendor", "EncryptedERC");
const cache = path.join(__dirname, ".cache");
const revision = "8dc98cd4d63ad3aa6d86b70b8f4bbcd70f1e8be1";
const circuits = {
  "registration/registration.wasm": "4c79b4d561b81c7ab3a516a57d71f941e4e5f7722b401eaf71b0a01aea2e4e39",
  "registration/circuit_final.zkey": "c55b573699363d6103bb8e3b3292e84dd175afce1bbb23e0ba785cef8c2eec43",
  "transfer/transfer.wasm": "0197ef3d8f74d6024d5431417f6a20a03f444389e44c462c8f2e7d9d94fe2072",
  "transfer/transfer.zkey": "450a850d649c44dd01d89b5fe09c4fd9282560ee35da9821a9f84d683d65dfeb",
  "withdraw/withdraw.wasm": "c94756e6b422646396d0a7f1498bb0799866f4367e562ee569b1e84b1579bc47",
  "withdraw/circuit_final.zkey": "9d687453c9d1819beb2da02591cbac97f8d1832c7d45423c2fdea10fb5104da0",
};
const build = path.join(vendor, "circom", "build");

async function prepare() {
  fs.mkdirSync(cache, { recursive: true });
  if (!fs.existsSync(path.join(vendor, "node_modules", ".package-lock.json"))) {
    const windows = process.platform === "win32";
    const args = ["ci", "--ignore-scripts", "--no-audit", "--no-fund", "--include=dev"];
    execFileSync(windows ? "cmd.exe" : "npm", windows ? ["/d", "/c", "npm.cmd", ...args] : args, {
      cwd: vendor, stdio: "inherit", env: { ...process.env, npm_config_cache: path.join(cache, "npm") },
    });
  }
  for (const [name, checksum] of Object.entries(circuits)) {
    const target = path.join(build, name);
    const available = fs.existsSync(target);
    let data;
    if (available) {
      data = fs.readFileSync(target);
    } else {
      const response = await fetch(`https://raw.githubusercontent.com/ava-labs/EncryptedERC/${revision}/circom/build/${name}`);
      if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);
      data = Buffer.from(await response.arrayBuffer());
    }
    if (createHash("sha256").update(data).digest("hex") !== checksum) throw new Error(`SHA-256: ${name}`);
    if (!available) {
      fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, data);
    }
  }
}

async function main() {
  if (process.argv.length !== 2) throw new Error("Bu komut yalnız yerel bellekte çalışır ve parametre almaz.");
  await prepare();
  process.chdir(vendor);
  // Use an in-process network. Never import the upstream dotenv/fork configuration.
  process.env.HARDHAT_CONFIG = path.join(__dirname, "hardhat-local.cjs");
  process.env.HARDHAT_NETWORK = "hardhat";
  for (const key of ["LOCALAPPDATA", "APPDATA", "XDG_CACHE_HOME", "XDG_CONFIG_HOME", "XDG_DATA_HOME"]) {
    process.env[key] = cache;
  }
  const upstream = createRequire(path.join(vendor, "package.json"));
  const hre = upstream("hardhat");
  await hre.run("compile", { concurrency: 1 });
  upstream("ts-node").register({ transpileOnly: true, project: path.join(vendor, "tsconfig.json") });
  await require("./scenario.cjs")({ hre, upstream, build, cache, revision });
}

// snarkjs worker threads can keep Node alive after the last receipt.
main().then(() => process.exit(0)).catch(error => { console.error(error); process.exit(1); });
