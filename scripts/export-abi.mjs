// Copies the ABIs the web app needs from contracts/out into web/src/abi/ (LienLink) and web/src/abi/float402/ (Float402)
// (run after `forge build`). Same format for both: the forge `abi` array, 2-space JSON, trailing newline.
// A file whose ABI content is already identical is left alone (no line-ending churn).
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const out = join(root, "contracts", "out");
const dest = join(root, "web", "src", "abi");

const pick = {
  NavGuardOracle: "NavGuardOracle.sol/NavGuardOracle.json",
  LienReceiver: "LienReceiver.sol/LienReceiver.json",
  LienEscrow: "LienEscrow.sol/LienEscrow.json",
  PermissionedRWA: "PermissionedRWA.sol/PermissionedRWA.json",
  TestUSDC: "TestUSDC.sol/TestUSDC.json",
  Morpho: "Morpho.sol/Morpho.json",
};

// Float402 (cards K-01..K-06, F-10). There is no separate VendorTreasury contract: a vendor is any address.
const float402 = {
  Float402Treasury: "Float402Treasury.sol/Float402Treasury.json",
  Float402Receivables: "Float402Receivables.sol/Float402Receivables.json",
  Float402ReceivablePool: "Float402ReceivablePool.sol/Float402ReceivablePool.json",
  IFloat402ReceivablePool: "IFloat402ReceivablePool.sol/IFloat402ReceivablePool.json",
  IFloat402Settlement: "IFloat402Settlement.sol/IFloat402Settlement.json",
  PasskeyApprover: "PasskeyApprover.sol/PasskeyApprover.json",
  Float402ControlReceiver: "Float402ControlReceiver.sol/Float402ControlReceiver.json",
  TimelockController: "TimelockController.sol/TimelockController.json",
};

function copy(table, to) {
  mkdirSync(to, { recursive: true });
  for (const [name, rel] of Object.entries(table)) {
    const { abi } = JSON.parse(readFileSync(join(out, rel), "utf8"));
    const file = join(to, `${name}.json`);
    const same = existsSync(file) && JSON.stringify(JSON.parse(readFileSync(file, "utf8"))) === JSON.stringify(abi);
    if (!same) writeFileSync(file, JSON.stringify(abi, null, 2) + "\n");
    console.log(`${name}: ${abi.length} entries${same ? " (unchanged)" : ""}`);
  }
}

copy(pick, dest);
copy(float402, join(dest, "float402"));
