// Creates the bot's throwaway Sepolia wallet (spec 006 T013). Fills only EMPTY variables in the
// root .env: BOT_PRIVATE_KEY, NEXT_PUBLIC_BOT_ADDRESS, NEXT_PUBLIC_BOT_URL. Prints the address
// only; the key never leaves the file. A backup .env.bak-<time> is written first.
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

const file = path.resolve(import.meta.dirname, "../../.env");
let text = readFileSync(file, "utf8");
const value = (k) => text.match(new RegExp(`^${k}=(.*)$`, "m"))?.[1]?.split("#")[0]?.trim() ?? "";
function set(k, v) {
  if (value(k)) return false;
  const re = new RegExp(`^${k}=.*$`, "m");
  text = re.test(text) ? text.replace(re, `${k}=${v}`) : `${text.replace(/\n?$/, "\n")}${k}=${v}\n`;
  return true;
}

let key = value("BOT_PRIVATE_KEY");
if (!key) key = generatePrivateKey();
const address = privateKeyToAccount(key.startsWith("0x") ? key : `0x${key}`).address;

copyFileSync(file, `${file}.bak-${Date.now()}`);
const changed = [
  set("BOT_PRIVATE_KEY", key) && "BOT_PRIVATE_KEY",
  set("NEXT_PUBLIC_BOT_ADDRESS", address) && "NEXT_PUBLIC_BOT_ADDRESS",
  set("NEXT_PUBLIC_BOT_URL", "http://localhost:8787") && "NEXT_PUBLIC_BOT_URL",
].filter(Boolean);
writeFileSync(file, text, { mode: 0o600 });
console.log(`bot address ${address}; filled: ${changed.join(", ") || "nothing"}`);
