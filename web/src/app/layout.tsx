import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "LienLink | Cross-chain collateral console",
  description: "Permissioned bond collateral on its own Avalanche L1. Liquidity on Fuji C-Chain. Read-only testnet dashboard.",
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en"><body>{children}</body></html>;
}
