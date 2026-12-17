// Checks a flow Claude wrote on claude.ai before you bring it into Masq.
//   node --experimental-strip-types scripts/claude-ai/check.ts my-flow.masqflow.json
//   node --experimental-strip-types scripts/claude-ai/check.ts          (reads what you copied, on a Mac)
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { checkText } from "./checkFlow.ts";

const file = process.argv[2];
let text: string;
if (file) text = fs.readFileSync(file, "utf8");
else {
  try {
    text = execFileSync("pbpaste", { encoding: "utf8" });
  } catch {
    console.error("Give the file to check: check.ts my-flow.masqflow.json");
    process.exit(2);
  }
}

const r = checkText(text);
const what = r.shape === "file" ? "a flow file (Flows → Import…)" : r.shape === "steps" ? "steps to paste (⌘V in an open flow)" : r.shape === "flow" ? "one flow" : "not a flow";
console.log(`${file ?? "Copied text"}: ${what}, ${r.flows} flow(s), ${r.steps} step(s).`);
for (const p of r.problems) console.log(`  ✗ ${p}`);
for (const w of r.warnings) console.log(`  ! ${w}`);
if (r.problems.length === 0) console.log(r.warnings.length === 0 ? "  ✓ No problems." : "  ✓ No problems that stop it; read the notes above.");
process.exit(r.problems.length > 0 ? 1 : 0);
