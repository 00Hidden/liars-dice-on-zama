// Creates the gas drip's throwaway Sepolia wallet: fills DRIP_PRIVATE_KEY in the root .env only
// when it is empty, backs the file up first, and prints the address only.
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const file = path.resolve(import.meta.dirname, "../../.env");
let text = readFileSync(file, "utf8");
const current = text.match(/^DRIP_PRIVATE_KEY=(.*)$/m)?.[1]?.split("#")[0]?.trim() ?? "";
const key = current || generatePrivateKey();
if (!current) {
  copyFileSync(file, `${file}.bak-${Date.now()}`);
  text = /^DRIP_PRIVATE_KEY=.*$/m.test(text)
    ? text.replace(/^DRIP_PRIVATE_KEY=.*$/m, `DRIP_PRIVATE_KEY=${key}`)
    : `${text.replace(/\n?$/, "\n")}DRIP_PRIVATE_KEY=${key}\n`;
  writeFileSync(file, text, { mode: 0o600 });
}
console.log(`drip address ${privateKeyToAccount(key.startsWith("0x") ? key : `0x${key}`).address}; ${current ? "kept existing key" : "new key written"}`);
