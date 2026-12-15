import { WalletProvider } from "@/chain/wallet";

// Routes that need a wallet. The landing page and /demo stay free of Privy and wagmi.
export default function GameLayout({ children }: { children: React.ReactNode }) {
  return <WalletProvider>{children}</WalletProvider>;
}
