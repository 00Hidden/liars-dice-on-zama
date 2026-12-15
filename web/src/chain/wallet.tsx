"use client";

// Wallet layer (spec 003 FR-001, research R2): Privy login (email, external wallets) with an
// embedded EOA, bridged to wagmi. The rest of the app only sees useWallet().
import {
  PrivyProvider,
  useCreateWallet,
  usePrivy,
  useWallets,
  type LoginModalOptions,
} from "@privy-io/react-auth";
import { WagmiProvider, createConfig, useSetActiveWallet } from "@privy-io/wagmi";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useAccount, useSwitchChain, useWalletClient } from "wagmi";
import type { Address, WalletClient } from "viem";
import { chain, rpcTransport } from "./config";

const PRIVY_APP_ID = process.env.NEXT_PUBLIC_PRIVY_APP_ID ?? "";

const wagmiConfig = createConfig({
  chains: [chain],
  transports: { [chain.id]: rpcTransport() },
});

export function WalletProvider({ children }: { children: ReactNode }) {
  const [queryClient] = useState(() => new QueryClient());
  if (!PRIVY_APP_ID) {
    return (
      <main style={{ padding: 24, maxWidth: 560, margin: "0 auto" }}>
        <h1 style={{ fontFamily: "var(--font-display)", fontWeight: 400 }}>Login is not configured</h1>
        <p>Set NEXT_PUBLIC_PRIVY_APP_ID in the repository root .env and restart the app.</p>
      </main>
    );
  }
  return (
    <PrivyProvider
      appId={PRIVY_APP_ID}
      config={{
        loginMethods: ["email", "wallet"], // Google is off in the Privy dashboard for now
        // Owner's choice (2026-11-22): email first, then the wallets installed in this browser (they
        // announce themselves via EIP-6963), then WalletConnect for mobile wallets. Nothing else.
        loginMethodsAndOrder: {
          // "wallet_connect_qr" is one WalletConnect button with a QR code; plain "wallet_connect" would
          // list WalletConnect's catalogue of mobile wallets (1inch and others) instead.
          primary: ["email", "detected_ethereum_wallets", "wallet_connect_qr"],
        },
        // Owner decision 2026-12-15: every player gets a Privy embedded wallet and plays with it,
        // whatever they logged in with; it signs moves without pop-ups (headless). An external
        // wallet such as MetaMask is only the login. Test network only.
        embeddedWallets: { ethereum: { createOnLogin: "all-users" }, showWalletUIs: false },
        defaultChain: chain,
        supportedChains: [chain],
        // Cream of the game UI (--ui-cream in globals.css) instead of Privy's default purple.
        appearance: { theme: "dark", accentColor: "#F6F1DE" },
      }}
    >
      <QueryClientProvider client={queryClient}>
        <WagmiProvider config={wagmiConfig}>
          <UseEmbeddedWallet />
          {children}
        </WagmiProvider>
      </QueryClientProvider>
    </PrivyProvider>
  );
}

/** How long Privy gets to create the embedded wallet itself (createOnLogin) before we ask for one. */
const CREATE_AFTER_MS = 10_000;

/**
 * The player's game wallet: the Privy embedded wallet. An account can end up with more than one
 * (found by the browser test 2026-12-15: our own createWallet raced Privy's createOnLogin and the
 * player got two, the active one flipping between them, so a seat taken with one was not seen with
 * the other). The choice is therefore fixed by the account's own list, not by connection order:
 * lowest wallet index, then the earliest verified, then the address.
 */
function useGameWallet() {
  const { user } = usePrivy();
  const { ready, wallets } = useWallets();
  const linked = (user?.linkedAccounts ?? [])
    .filter((a) => a.type === "wallet" && "walletClientType" in a && a.walletClientType === "privy")
    .map((a) => a as { address: string; walletIndex?: number | null; firstVerifiedAt?: Date | null })
    .sort(
      (x, y) =>
        (x.walletIndex ?? 0) - (y.walletIndex ?? 0) ||
        (x.firstVerifiedAt ? +new Date(x.firstVerifiedAt) : 0) -
          (y.firstVerifiedAt ? +new Date(y.firstVerifiedAt) : 0) ||
        x.address.toLowerCase().localeCompare(y.address.toLowerCase()),
    );
  const primary = linked[0]?.address.toLowerCase();
  const connected = wallets.filter((w) => w.walletClientType === "privy");
  const embedded = primary
    ? connected.find((w) => w.address.toLowerCase() === primary)
    : connected.length === 1
      ? connected[0]
      : undefined;
  return { ready, embedded, hasAny: linked.length > 0 || connected.length > 0 };
}

/** Keeps the game wallet as wagmi's active wallet, and creates one for accounts that have none. */
function UseEmbeddedWallet() {
  const { authenticated } = usePrivy();
  const { ready, embedded, hasAny } = useGameWallet();
  const { setActiveWallet } = useSetActiveWallet();
  const { createWallet } = useCreateWallet();
  const { address } = useAccount();
  const creating = useRef(false);

  // Privy creates the wallet on login. Only an account that still has none after a while (one made
  // before embedded wallets were switched on) gets one from us; never both at once.
  useEffect(() => {
    if (!authenticated || !ready || hasAny || creating.current) return;
    const timer = setTimeout(() => {
      creating.current = true;
      createWallet().catch(() => {
        creating.current = false;
      });
    }, CREATE_AFTER_MS);
    return () => clearTimeout(timer);
  }, [authenticated, ready, hasAny, createWallet]);

  useEffect(() => {
    if (!authenticated || !ready || !embedded) return;
    if (address?.toLowerCase() !== embedded.address.toLowerCase()) void setActiveWallet(embedded);
  }, [authenticated, ready, embedded, address, setActiveWallet]);
  return null;
}

export type Wallet = {
  ready: boolean;
  authenticated: boolean;
  address: Address | undefined;
  walletClient: WalletClient | undefined;
  onSepolia: boolean;
  /** Opens the Privy login; the start card narrows it to email (prefilled) or a wallet. */
  login: (options?: LoginModalOptions) => void;
  logout: () => Promise<void>;
  switchToSepolia: () => void;
  /** Privy access token, for the gas drip. */
  getAccessToken: () => Promise<string | null>;
  /** True while the game wallet is not the embedded one yet. */
  settingUp: boolean;
};

export function useWallet(): Wallet {
  const { ready, authenticated, login, logout, getAccessToken } = usePrivy();
  const { embedded } = useGameWallet();
  const { address, chainId } = useAccount();
  const { data: walletClient } = useWalletClient();
  const { switchChain } = useSwitchChain();
  const settingUp = authenticated && (!embedded || address?.toLowerCase() !== embedded.address.toLowerCase());
  return {
    ready,
    authenticated,
    address,
    walletClient: walletClient ?? undefined,
    onSepolia: chainId === chain.id,
    login: (options?: LoginModalOptions) => login(options),
    logout,
    switchToSepolia: () => switchChain({ chainId: chain.id }),
    getAccessToken,
    settingUp,
  };
}
