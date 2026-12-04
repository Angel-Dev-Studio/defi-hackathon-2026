// Copies the ABIs the web app needs from contracts/out into web/src/abi/ (run after `forge build`).
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "contracts", "out");
const dest = join(root, "web", "src", "abi");
mkdirSync(dest, { recursive: true });

const pick = {
  NavGuardOracle: "NavGuardOracle.sol/NavGuardOracle.json",
  LienReceiver: "LienReceiver.sol/LienReceiver.json",
  LienEscrow: "LienEscrow.sol/LienEscrow.json",
  PermissionedRWA: "PermissionedRWA.sol/PermissionedRWA.json",
  TestUSDC: "TestUSDC.sol/TestUSDC.json",
  Morpho: "Morpho.sol/Morpho.json",
};
for (const [name, rel] of Object.entries(pick)) {
  const { abi } = JSON.parse(readFileSync(join(out, rel), "utf8"));
  writeFileSync(join(dest, `${name}.json`), JSON.stringify(abi, null, 2) + "\n");
  console.log(`${name}: ${abi.length} entries`);
}
