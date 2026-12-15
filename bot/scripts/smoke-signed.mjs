// Sepolia smoke match with bids signed off-chain, against the bot at BOT_URL (default: the
// deployed one). The deployer's
// throwaway wallet plays a naive player that never looks at its dice: it raises the quantity and
// challenges at 4+. It does not help with stake checks or reveals, so the bot must finish them.
// Prints table state and public moves only.
import { createPublicClient, createWalletClient, http, parseAbi, parseEventLogs } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { BID_TYPES, bidDomain, bidMessage, nextBid, position, toCall } from "../../web/src/game/onchain/signedBids.ts";
import { gameAddress, liarsDiceAbi, tokenAddress, underlyingAddress, tokenDecimals } from "../../web/src/chain/generated/liarsDice.ts";

const rpc = process.env.SEPOLIA_RPC_URL;
const dk = process.env.DEPLOYER_PRIVATE_KEY;
const bot = process.env.NEXT_PUBLIC_BOT_ADDRESS;
if (!rpc || !dk || !bot) throw new Error("SEPOLIA_RPC_URL, DEPLOYER_PRIVATE_KEY, NEXT_PUBLIC_BOT_ADDRESS required");
const account = privateKeyToAccount(dk.startsWith("0x") ? dk : `0x${dk}`);
const pub = createPublicClient({ chain: sepolia, transport: http(rpc) });
const wallet = createWalletClient({ account, chain: sepolia, transport: http(rpc) });
const UNIT = 10n ** BigInt(tokenDecimals);
const STATUS = ["None", "Waiting", "Funding", "Active", "Revealing", "Finished", "Cancelled"];
const t0 = Date.now();
const say = (m) => console.log(`[${((Date.now() - t0) / 1000).toFixed(0).padStart(4)}s] ${m}`);

async function tx(req) {
  const hash = await wallet.writeContract({ account, chain: sepolia, ...req });
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== "success") throw new Error(`${req.functionName} reverted`);
  return r;
}

const wrapper = parseAbi([
  "function wrap(address to, uint256 amount)",
  "function setOperator(address operator, uint48 until)",
  "function isOperator(address holder, address spender) view returns (bool)",
]);
const erc20 = parseAbi([
  "function mint(address to, uint256 amount)",
  "function approve(address spender, uint256 amount) returns (bool)",
]);

const stake = 10;
// Fresh stake each run: wrapping 20 more is cheaper than decrypting the balance here.
await tx({ address: underlyingAddress, abi: erc20, functionName: "mint", args: [account.address, 20n * UNIT] });
await tx({ address: underlyingAddress, abi: erc20, functionName: "approve", args: [tokenAddress, 20n * UNIT] });
await tx({ address: tokenAddress, abi: wrapper, functionName: "wrap", args: [account.address, 20n * UNIT] });
if (!(await pub.readContract({ address: tokenAddress, abi: wrapper, functionName: "isOperator", args: [account.address, gameAddress] })))
  await tx({ address: tokenAddress, abi: wrapper, functionName: "setOperator", args: [gameAddress, Math.floor(Date.now() / 1000) + 7 * 86400] });
say("player funded");

const rc = await tx({ address: gameAddress, abi: liarsDiceAbi, functionName: "createTable", args: [stake, 3, bot] });
const id = parseEventLogs({ abi: liarsDiceAbi, eventName: "TableCreated", logs: rc.logs })[0].args.tableId;
say(`table ${id} created, invitee = bot`);

const url = (process.env.BOT_URL ?? process.env.NEXT_PUBLIC_BOT_URL).replace(/\/$/, "");
const domain = bidDomain(sepolia.id, gameAddress);
let last = "";
const deadline = Date.now() + 30 * 60_000;
while (Date.now() < deadline) {
  const t = await pub.readContract({ address: gameAddress, abi: liarsDiceAbi, functionName: "getTable", args: [id] });
  const s = STATUS[t.status];
  let relayed = [];
  let challenging = false;
  if (s === "Active") {
    const r = await fetch(`${url}/bids?table=${id}&round=${t.round}`).then((x) => x.json());
    relayed = r.bids ?? [];
    challenging = r.challenging === true;
  }
  const pos = s === "Active" ? position(t, relayed) : null;
  const line = `${s} round ${t.round} dice ${t.diceLeft[0]}:${t.diceLeft[1]} chain bid ${t.bidQty}x${t.bidFace} #${t.bidSeq}` +
    (pos ? ` | latest ${pos.latest ? `${pos.latest.quantity}x${pos.latest.face} #${pos.latest.seq} by ${pos.latest.by}` : "none"} turn ${pos.turn}${challenging ? " (bot challenging)" : ""}` : "");
  if (line !== last) say(line);
  last = line;
  if (s === "Finished") {
    say(`winner ${t.winner.toLowerCase() === bot.toLowerCase() ? "BOT" : "player"}; settled ${t.settled}`);
    process.exit(0);
  }
  if (s === "Cancelled") throw new Error("table cancelled");
  if (pos && pos.turn === 0 && !challenging) {
    if ((pos.latest?.quantity ?? 0) >= 4) {
      say(`player: challenge ${pos.latestSigned ? "(signed bid goes on-chain with it)" : "(bid already on-chain)"}`);
      await tx(
        pos.latestSigned
          ? { address: gameAddress, abi: liarsDiceAbi, functionName: "challengeSigned", args: [id, toCall(pos.latestSigned)] }
          : { address: gameAddress, abi: liarsDiceAbi, functionName: "challenge", args: [id] },
      );
    } else {
      const q = pos.latest ? pos.latest.quantity + 1 : 1;
      const f = pos.latest ? pos.latest.face : 3;
      const unsigned = nextBid(pos, q, f);
      const signature = await account.signTypedData({ domain, types: BID_TYPES, primaryType: "Bid", message: bidMessage(id, Number(t.round), unsigned) });
      const at = Date.now();
      const res = await fetch(`${url}/bids`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ tableId: id.toString(), round: Number(t.round), bid: { ...unsigned, signature } }),
      });
      const body = await res.json();
      const reply = (body.bids ?? []).find((b) => b.seq === unsigned.seq + 1);
      say(`player: bid ${q}x${f} (signed) -> ${res.status} in ${Date.now() - at} ms; bot ${reply ? `bid ${reply.quantity}x${reply.face}` : body.challenging ? "is challenging" : `said ${body.reason ?? "nothing yet"}`}`);
    }
    continue;
  }
  await new Promise((r) => setTimeout(r, 1500));
}
throw new Error("match did not finish in 30 minutes");
