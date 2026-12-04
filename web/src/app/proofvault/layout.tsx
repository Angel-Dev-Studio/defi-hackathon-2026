import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "ProofVault | Policy-governed USDC vault",
  description: "Institutional USDC yield vault on Avalanche Fuji: on-chain investment policy, dynamic stress caps, a public circuit breaker and a full audit trail.",
};

export default function ProofVaultLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return children;
}
