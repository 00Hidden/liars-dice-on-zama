// Zama relayer SDK in the browser (spec 003 research R1). Client-only: loaded on first use.
// Only the player's own handles are ever user-decrypted, through the player's own permit; the
// session (keypair + signature) lives in memory only and nothing decrypted is logged or stored.
import type { Address, Hex, WalletClient } from "viem";
import type { FhevmInstance } from "@zama-fhe/relayer-sdk/web";
import { rpcUrl } from "./config";

let instancePromise: Promise<FhevmInstance> | null = null;

/** One SDK instance per tab, single-threaded (no COOP/COEP, research R1). */
export function getInstance(): Promise<FhevmInstance> {
  if (!instancePromise) {
    instancePromise = (async () => {
      const sdk = await import("@zama-fhe/relayer-sdk/web");
      await sdk.initSDK();
      return sdk.createInstance({ ...sdk.SepoliaConfig, network: rpcUrl });
    })();
    instancePromise.catch(() => {
      instancePromise = null; // retry on the next call
    });
  }
  return instancePromise;
}

export type DecryptionSession = {
  readonly user: Address;
  readonly contracts: readonly Address[];
  readonly publicKey: string;
  readonly privateKey: string;
  readonly signature: string;
  readonly start: number;
  readonly durationDays: number;
};

/** Creates the session with one EIP-712 signature ("Throw your dice", privacy model). */
export async function createSession(
  wallet: WalletClient,
  contracts: readonly Address[],
): Promise<DecryptionSession> {
  const account = wallet.account;
  if (!account) throw new Error("No wallet account");
  const instance = await getInstance();
  const { publicKey, privateKey } = instance.generateKeypair();
  const start = Math.floor(Date.now() / 1000);
  const durationDays = 1;
  const eip712 = instance.createEIP712(publicKey, [...contracts], start, durationDays);
  const signature = await wallet.signTypedData({
    account,
    domain: eip712.domain,
    types: { UserDecryptRequestVerification: eip712.types.UserDecryptRequestVerification },
    primaryType: "UserDecryptRequestVerification",
    // The SDK gives uint256 fields as decimal strings; viem wants bigints for the same values.
    message: {
      ...eip712.message,
      startTimestamp: BigInt(eip712.message.startTimestamp),
      durationDays: BigInt(eip712.message.durationDays),
    },
  });
  return { user: account.address, contracts, publicKey, privateKey, signature, start, durationDays };
}

export function sessionValid(s: DecryptionSession | null): s is DecryptionSession {
  return s !== null && Date.now() / 1000 < s.start + s.durationDays * 86_400 - 60;
}

/** Decrypts the session owner's own handles on one contract. Values come back in the order given. */
export async function decryptOwn(
  session: DecryptionSession,
  handles: readonly Hex[],
  contract: Address,
): Promise<bigint[]> {
  if (handles.length === 0) return [];
  const instance = await getInstance();
  const clear = await instance.userDecrypt(
    handles.map((handle) => ({ handle, contractAddress: contract })),
    session.privateKey,
    session.publicKey,
    session.signature,
    [...session.contracts],
    session.user,
    session.start,
    session.durationDays,
  );
  return handles.map((h) => {
    const v = clear[h];
    if (typeof v === "bigint") return v;
    if (typeof v === "boolean") return v ? 1n : 0n;
    throw new Error("Decryption returned no value for a handle");
  });
}

/** Public decryption (challenge count, stake flags). */
export async function publicDecrypt(
  handles: readonly Hex[],
): Promise<{ values: (bigint | boolean)[]; proof: Hex }> {
  const instance = await getInstance();
  const res = await instance.publicDecrypt([...handles]);
  const values = handles.map((h) => {
    const v = res.clearValues[h];
    if (typeof v === "bigint" || typeof v === "boolean") return v;
    throw new Error("Public decryption returned no value for a handle");
  });
  return { values, proof: res.decryptionProof };
}
