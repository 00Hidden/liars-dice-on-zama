// Sends Sepolia test ETH from the deployer to the bot, or to FUND_TO (spec 006 T013, gas drip). Sepolia only; prints
// addresses, balances and the transaction hash, never a key.
import { createPublicClient, createWalletClient, formatEther, http, parseEther } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";

const amount = parseEther(process.argv[2] ?? "0.3");
const rpc = process.env.SEPOLIA_RPC_URL;
const dk = process.env.DEPLOYER_PRIVATE_KEY;
const bot = process.env.FUND_TO || process.env.NEXT_PUBLIC_BOT_ADDRESS;
if (!rpc || !dk || !bot) throw new Error("SEPOLIA_RPC_URL, DEPLOYER_PRIVATE_KEY and NEXT_PUBLIC_BOT_ADDRESS are required");
const deployer = privateKeyToAccount(dk.startsWith("0x") ? dk : `0x${dk}`);
const pub = createPublicClient({ chain: sepolia, transport: http(rpc) });
if ((await pub.getChainId()) !== sepolia.id) throw new Error("Not Sepolia");
const before = await pub.getBalance({ address: deployer.address });
console.log(`deployer ${deployer.address} ${formatEther(before)} ETH; bot ${bot} ${formatEther(await pub.getBalance({ address: bot }))} ETH`);
if (process.argv[3] !== "--send") process.exit(0);
if (before < amount + parseEther("0.02")) throw new Error("Deployer balance too low");
const wallet = createWalletClient({ account: deployer, chain: sepolia, transport: http(rpc) });
const hash = await wallet.sendTransaction({ to: bot, value: amount });
await pub.waitForTransactionReceipt({ hash });
console.log(`sent ${formatEther(amount)} ETH, tx ${hash}; bot now ${formatEther(await pub.getBalance({ address: bot }))} ETH`);
