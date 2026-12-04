import { fixed } from "../format.ts";

/** USDC and the vault share both use 6 decimals (K08). */
export const USDC_DECIMALS = 6;
const BPS = 10_000n;

export function usdc(value: bigint, places = 2) {
  return fixed(value, USDC_DECIMALS, places);
}

/** Basis points as a percentage string, e.g. 1250n -> "12.50%". */
export function pct(bps: bigint, places = 2) {
  return `${fixed(bps, 2, places)}%`;
}

/** Bps clamped to 0..100% for bar widths. Stress caps can be far above 100% (or max uint when risk is 0). */
export function barWidth(bps: bigint) {
  const clamped = bps < 0n ? 0n : bps > BPS ? BPS : bps;
  return `${Number(clamped) / 100}%`;
}

export function capText(bps: bigint) {
  return bps >= BPS ? "≥ 100%" : pct(bps);
}

/** Morpho oracle price (1e36 + loanDecimals - collateralDecimals; 1e24 for 6-dec USDC & 18-dec collateral) in USD. */
export function usdPrice(price: bigint, collateralDecimals = 18, places = 2) {
  return `$${fixed(price, 36 + USDC_DECIMALS - collateralDecimals, places)}`;
}

/** Price drop vs the breaker reference, in bps. Scale-free, so the 1e36 oracle scale never shows. */
export function dropBps(price: bigint, ref: bigint): bigint | null {
  if (ref === 0n) return null;
  return price >= ref ? 0n : (ref - price) * BPS / ref;
}

type Label = { en: string; tr: string };

/** MoveReason (K07), same order as ProofVaultTypes.sol. */
export const MOVE_REASONS: Label[] = [
  { en: "User deposit", tr: "Kullanıcı yatırdı" },
  { en: "User withdraw", tr: "Kullanıcı çekti" },
  { en: "Withdraw queue pull", tr: "Çekim için piyasadan geri çekildi" },
  { en: "Allocate", tr: "Piyasaya yatırıldı" },
  { en: "Deallocate", tr: "Piyasadan geri alındı" },
  { en: "Circuit breaker", tr: "Devre kesici çekti" },
];

/** PolicyField (K07), same order as ProofVaultTypes.sol. */
export const POLICY_FIELDS: (Label & { kind: "bps" | "address" | "bool" })[] = [
  { en: "Min reserve", tr: "Asgari rezerv", kind: "bps" },
  { en: "Stress budget", tr: "Stres bütçesi", kind: "bps" },
  { en: "Price-drop trip", tr: "Fiyat düşüşü eşiği", kind: "bps" },
  { en: "Utilization trip", tr: "Kullanım eşiği", kind: "bps" },
  { en: "Allocator", tr: "Dağıtıcı", kind: "address" },
  { en: "Breaker", tr: "Devre kesici", kind: "address" },
  { en: "Risk engine", tr: "Risk motoru", kind: "address" },
  { en: "Policy admin", tr: "Politika yöneticisi", kind: "address" },
  { en: "Asset approval", tr: "Varlık onayı", kind: "bool" },
  { en: "Market approval", tr: "Piyasa onayı", kind: "bool" },
  { en: "Market cap", tr: "Piyasa tavanı", kind: "bps" },
  { en: "Market shock", tr: "Piyasa şoku", kind: "bps" },
  { en: "Liquidity penalty", tr: "Likidite cezası", kind: "bps" },
  { en: "Market pause", tr: "Piyasa durdurma", kind: "bool" },
];

/** TripCause (K06). */
export const TRIP_CAUSES: Label[] = [
  { en: "Healthy", tr: "Sağlıklı" },
  { en: "Price drop", tr: "Fiyat düştü" },
  { en: "Utilization", tr: "Kullanım çok yüksek" },
  { en: "AI signal", tr: "Yapay zekâ sinyali" },
  { en: "Oracle deviation", tr: "Fiyat kaynakları uyuşmuyor" },
];

/** Violation codes of PolicyViolation(code) (K02), same order as ProofVaultTypes.sol. */
export const VIOLATIONS: Label[] = [
  { en: "None", tr: "Yok" },
  { en: "Not the policy admin", tr: "Politika yöneticisi değil" },
  { en: "Not the allocator", tr: "Dağıtıcı değil" },
  { en: "Not the breaker", tr: "Devre kesici değil" },
  { en: "Invalid bps value", tr: "Geçersiz baz puan" },
  { en: "Market not approved", tr: "Piyasa onaylı değil" },
  { en: "Asset not approved", tr: "Varlık onaylı değil" },
  { en: "Market paused", tr: "Piyasa durduruldu" },
  { en: "Insufficient idle USDC", tr: "Yetersiz boşta USDC" },
  { en: "Below minimum reserve", tr: "Asgari rezervin altında" },
  { en: "Exceeds policy cap", tr: "Politika tavanını aşıyor" },
  { en: "Exceeds stress cap", tr: "Stres tavanını aşıyor" },
  { en: "Stress budget exceeded", tr: "Stres bütçesi aşıldı" },
  { en: "Not the sentinel", tr: "Gözcü değil" },
  { en: "Not the analyst", tr: "Analist değil" },
  { en: "Trip condition active", tr: "Fren koşulu var" },
];

export function label(list: Label[], index: number): Label {
  return list[index] ?? { en: `Unknown (${index})`, tr: `Bilinmiyor (${index})` };
}

/** Shorten a 32-byte hex hash for display, e.g. 0xabababab…ababab. */
export function shortHash(hash: string): string {
  if (hash.length <= 16) return hash;
  return `${hash.slice(0, 10)}…${hash.slice(-6)}`;
}

/** Format a unix timestamp (seconds) as UTC text for decision panels. */
export function utcTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "—";
  return `${new Date(seconds * 1000).toISOString().replace("T", " ").slice(0, 19)} UTC`;
}
