// Static site facts for the Float402 pages (card F-07). Nothing here is a balance or a live value.

export const REPO_URL = "https://github.com/Angel-Dev-Studio/defi-hackathon-2026";
/** Public demo video; the link stays hidden while this is null (set it at submission). */
export const VIDEO_URL: string | null = null;

/** The example company shown in the panel (TASARIM-v2: Drobe). */
export const COMPANY = "Drobe";

/** ERC-8004 Reputation registry on Fuji, measured with cast (hazirlik/DURUM.md, 4 Dec 2026). The panel prefers
 *  treasury.reputationRegistry() when the treasury is deployed. */
export const ERC8004_FUJI_REPUTATION = "0x8004B663056A597Dffe9eCcC1965A193B7388713";

/** x402 v2 on Fuji: network id and package version measured 4 Dec 2026 (DURUM.md). */
export const X402_NETWORK = "eip155:43113";

/** The Float402 L1 control plane (Why Avalanche). Until a real L1 transaction exists, the plate carries a "preview" chip.
 *  Set txUrl to the explorer link of a real L1 transaction to drop the chip and link the plate. */
export const L1_CONTROL_PLANE: { txUrl: string | null; label: string } = { txUrl: null, label: "Float402 L1" };

/** Optional human names for registered passkeys (PasskeyApprover.keyAt). qx in lowercase hex. Unknown keys show "Key n". */
export const KEY_LABELS: { qx: string; label: string }[] = [];
