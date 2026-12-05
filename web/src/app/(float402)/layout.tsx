import type { Metadata } from "next";
import { Funnel_Display, Funnel_Sans, Martian_Mono } from "next/font/google";
import { Float402Provider } from "./_components/data";
import { I18nProvider } from "./_components/i18n";
import s from "./float402.module.css";

// TASARIM-v2 §2: Funnel Display (display), Funnel Sans (UI), Martian Mono (receipts, hashes), self-hosted at build time.
const display = Funnel_Display({ subsets: ["latin"], variable: "--f402-display", display: "swap" });
const sans = Funnel_Sans({ subsets: ["latin"], variable: "--f402-sans", display: "swap" });
const mono = Martian_Mono({ subsets: ["latin"], axes: ["wdth"], variable: "--f402-mono", display: "swap" });

export const metadata: Metadata = {
  title: "Float402 · corporate cards for AI agents, settled on Avalanche",
  description:
    "Collateral-backed credit for AI agents: the treasury keeps earning, agents pay per call over x402, a contract enforces the limits. Avalanche Fuji testnet.",
};

/** Float402 pages (/ and /panel/*). globals.css stays for /proofvault; this wrapper sets the light Float402 ground. */
export default function Float402Layout({ children }: Readonly<{ children: React.ReactNode }>) {
  return (
    <div className={`${s.root} ${display.variable} ${sans.variable} ${mono.variable}`}>
      {/* root rem scale of the design (1920 -> 18 px, 1280 -> 14 px); only present while a Float402 page is mounted */}
      <style>{"html{font-size:clamp(14px,calc(.625vw + 6px),18px);-webkit-text-size-adjust:100%}body{background:#F3F4EE}"}</style>
      <I18nProvider><Float402Provider>{children}</Float402Provider></I18nProvider>
    </div>
  );
}
