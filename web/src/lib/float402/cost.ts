// "Why Avalanche": the cost of one redeem from measured inputs only (card F-07, hazirlik/FLOAT402-VIDEO.md beat 4).
export const MEASURED = {
  /** median gas of `redeem` over 3,546 calls in the forge gas report */
  redeemGasMedian: 99_877n,
  redeemSamples: 3_546n,
  /** C-Chain mainnet base fee, 7.5 nAVAX */
  gasPriceWei: 7_500_000_000n,
  /** Chainlink AVAX/USD on mainnet, 5.8816 USD (8 decimals) */
  avaxUsdE8: 588_160_000n,
  measuredAt: "4 Dec 2026, 20:48 UTC",
  source:
    "Measured 4 Dec 2026, 20:48 UTC on C-Chain mainnet: median 99,877 gas for one redeem (3,546 calls, forge gas report), 7.5 nAVAX gas price, AVAX at 5.8816 USD (Chainlink).",
} as const;

/** gas * gasPrice (wei) * AVAX/USD (1e8) / 1e18 -> USD * 1e8, floor. */
export function redeemCostE8(gas: bigint, gasPriceWei: bigint, avaxUsdE8: bigint): bigint {
  return (gas * gasPriceWei * avaxUsdE8) / 10n ** 18n;
}

/** USD * 1e8 -> decimal USD rounded half up to `sig` significant digits; "0" for 0. */
export function usdSig(valueE8: bigint, sig = 2): string {
  if (valueE8 <= 0n) return "0";
  const digits = valueE8.toString();
  let rounded = valueE8;
  if (digits.length > sig) {
    const scale = 10n ** BigInt(digits.length - sig);
    const keep = valueE8 / scale;
    const rest = valueE8 % scale;
    rounded = (rest * 2n >= scale ? keep + 1n : keep) * scale;
  }
  const whole = rounded / 100_000_000n;
  const frac = (rounded % 100_000_000n).toString().padStart(8, "0").replace(/0+$/, "");
  return frac ? `${whole}.${frac}` : whole.toString();
}
