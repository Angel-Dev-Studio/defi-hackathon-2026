// Card F-07 (shef check, no dependency). Run right after `npm run build`: the production build must not contain the mock
// dataset. The mock module carries the marker string below; it may only be reached through a dynamic import inside a
// `process.env.NODE_ENV !== "production"` branch, so a production build drops it. Exit 1 if the marker is found.
// (`next dev` writes dev chunks into the same .next folder, so build again before running this.)
/* global process, console */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const MARKER = "float402-mock-dataset";
const root = join(process.cwd(), ".next");
if (!existsSync(join(root, "BUILD_ID"))) {
  console.error("No production build in .next (BUILD_ID missing). Run `npm run build` first.");
  process.exit(2);
}

const hits = [];
let scanned = 0;
function walk(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path);
    else if (/\.(js|mjs|cjs|html|rsc|json|body|txt)$/.test(name)) {
      scanned++;
      if (readFileSync(path, "utf8").includes(MARKER)) hits.push(path);
    }
  }
}
for (const sub of ["static", "server"]) if (existsSync(join(root, sub))) walk(join(root, sub));

if (hits.length) {
  console.error(`Mock data is in the production build (${hits.length} file(s)):`);
  for (const h of hits) console.error(`  ${h}`);
  process.exit(1);
}
console.log(`ok: no mock dataset in the production build (${scanned} files scanned)`);
