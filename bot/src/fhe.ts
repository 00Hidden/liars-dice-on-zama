// Zama relayer SDK in Node (spec 006 research R2). The bot decrypts only handles it owns (its own
// dice, its own token balance) through its own EIP-712 permit, and public handles. The session
// lives in memory only; nothing decrypted is logged.
import { createInstance, SepoliaConfig, type FhevmInstance } from "@zama-fhe/relayer-sdk/node";
import type { Address, Hex, LocalAccount } from "viem";

type Session = {
  publicKey: string;
  privateKey: string;
  signature: string;
  start: number;
  durationDays: number;
};

export function makeFhe(rpcUrl: string, account: LocalAccount, contracts: readonly Address[]) {
  let instance: Promise<FhevmInstance> | null = null;
  let session: Session | null = null;

  function getInstance(): Promise<FhevmInstance> {
    if (!instance) {
      instance = createInstance({ ...SepoliaConfig, network: rpcUrl });
      instance.catch(() => {
        instance = null;
      });
    }
    return instance;
  }

  async function getSession(): Promise<Session> {
    const now = Math.floor(Date.now() / 1000);
    if (session && now < session.start + session.durationDays * 86_400 - 60) return session;
    const fhe = await getInstance();
    const { publicKey, privateKey } = fhe.generateKeypair();
    const durationDays = 1;
    const eip712 = fhe.createEIP712(publicKey, [...contracts], now, durationDays);
    const signature = await account.signTypedData({
      domain: eip712.domain as Parameters<LocalAccount["signTypedData"]>[0]["domain"],
      types: { UserDecryptRequestVerification: eip712.types.UserDecryptRequestVerification },
      primaryType: "UserDecryptRequestVerification",
      message: {
        ...eip712.message,
        startTimestamp: BigInt(eip712.message.startTimestamp),
        durationDays: BigInt(eip712.message.durationDays),
      },
    });
    session = { publicKey, privateKey, signature, start: now, durationDays };
    return session;
  }

  /** User decryption of the bot's own handles on one contract, in the order given. */
  async function decryptOwn(handles: readonly Hex[], contract: Address): Promise<bigint[]> {
    if (handles.length === 0) return [];
    const fhe = await getInstance();
    const s = await getSession();
    const clear = await fhe.userDecrypt(
      handles.map((handle) => ({ handle, contractAddress: contract })),
      s.privateKey,
      s.publicKey,
      s.signature,
      [...contracts],
      account.address,
      s.start,
      s.durationDays,
    );
    return handles.map((h) => {
      const v = clear[h];
      if (typeof v === "bigint") return v;
      if (typeof v === "boolean") return v ? 1n : 0n;
      throw new Error("Decryption returned no value for a handle");
    });
  }

  /** Public decryption (challenge count, stake flags) with the KMS proof. */
  async function publicDecrypt(handles: readonly Hex[]): Promise<{ values: (bigint | boolean)[]; proof: Hex }> {
    const fhe = await getInstance();
    const res = await fhe.publicDecrypt([...handles]);
    const values = handles.map((h) => {
      const v = res.clearValues[h];
      if (typeof v === "bigint" || typeof v === "boolean") return v;
      throw new Error("Public decryption returned no value for a handle");
    });
    return { values, proof: res.decryptionProof as Hex };
  }

  return { decryptOwn, publicDecrypt };
}

export type Fhe = ReturnType<typeof makeFhe>;
