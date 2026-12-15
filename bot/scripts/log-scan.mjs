// FR-006 log scan (spec 006 T015): every JSON line of the bot's output carries only the LogLine
// keys, and every other line is a known line from npm or the SDK. Usage: node scripts/log-scan.mjs <log>
import { readFileSync } from "node:fs";

const KEYS = new Set(["ts", "level", "tableId", "action", "txHash", "error"]);
const KNOWN = [/^> /, /^$/, /^`createInstance` is deprecated/];
const lines = readFileSync(process.argv[2], "utf8").split("\n");
const bad = [];
let json = 0;
for (const [i, raw] of lines.entries()) {
  const line = raw.trim();
  if (line.startsWith("{")) {
    json++;
    const o = JSON.parse(line);
    for (const k of Object.keys(o)) if (!KEYS.has(k)) bad.push(`line ${i + 1}: key ${k}`);
    for (const v of Object.values(o)) if (typeof v !== "string") bad.push(`line ${i + 1}: non-string value`);
  } else if (!KNOWN.some((re) => re.test(line))) bad.push(`line ${i + 1}: unknown line`);
}
console.log(`${json} JSON lines, ${bad.length} problems`);
for (const b of bad) console.log(b);
process.exit(bad.length ? 1 : 0);
