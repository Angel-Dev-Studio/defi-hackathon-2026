// F-20: "Where Float402 sits". Two discrete axes whose levels can be checked on each product's own public pages/docs.
// Pure data (no React, no imports) so node --test can check it. Every position was read on the product's own page on
// CHECKED; `quote` is the sentence on that page the position rests on. Anything the page did not state is "not seen",
// never "does not exist". A position that the product's own page does not settle is `verified: false` (hollow dot).
//
// y: where the agent's spending rule is enforced
//   0 = no per-agent spending rule (manual)
//   1 = by the provider's servers or custody policy engine (off chain)
//   2 = by a smart contract on chain (the chain checks the limit / brake)
// x: does the money behind agent spending work while it waits
//   0 = idle prefunded balance
//   1 = one of: the capital earns yield, OR agents get credit, OR vendors can be paid early
//   2 = collateral earns yield AND vendors can be paid early (receivable financing), in the same product

export type Level = 0 | 1 | 2;
export type Text2 = { en: string; tr: string };
export type Source = { url: string; quote: string };
export type Position = {
  id: string;
  name: string;
  x: Level;
  y: Level;
  reason: { x: Text2; y: Text2 };
  sources: Source[];
  checked: string;
  verified: boolean;
  /** why the dot is hollow (only when verified is false) */
  unverified?: Text2;
};

export const AXIS_LEVELS: readonly Level[] = [0, 1, 2];
export const CHECKED = "2026-12-05";
export const SELF_ID = "float402";

const REPO = "https://github.com/Angel-Dev-Studio/defi-hackathon-2026/blob/main/contracts/src";

export const COMPETITORS: readonly Position[] = [
  {
    id: SELF_ID,
    name: "Float402",
    x: 2,
    y: 2,
    reason: {
      y: {
        en: "Per-agent hourly + daily token buckets and the brake are checked by Float402Treasury on Fuji, in the payment transaction.",
        tr: "Ajan başına saatlik + günlük token bucket limitleri ve fren, Fuji'deki Float402Treasury tarafından ödeme işleminin içinde denetlenir.",
      },
      x: {
        en: "Company collateral sits in ProofVault (ERC-4626) and earns; vendors sell ERC-721 receivables to an ERC-4626 LP pool to be paid early.",
        tr: "Şirket teminatı ProofVault'ta (ERC-4626) durur ve kazanır; satıcılar ERC-721 alacaklarını ERC-4626 LP havuzuna satıp erken ödeme alır.",
      },
    },
    sources: [
      { url: `${REPO}/float402/Float402Treasury.sol`, quote: "Token buckets in scaled units: hourScaled = tokens * 3600, dayScaled = tokens * 86400" },
      { url: `${REPO}/proofvault/ProofVault.sol`, quote: "ERC4626 vault with policy-gated market allocations and reserve-first withdrawals." },
      { url: `${REPO}/float402/Float402ReceivablePool.sol`, quote: "contract Float402ReceivablePool is ERC4626" },
      { url: "https://testnet.snowtrace.io/address/0xDE7E0d7d04655B466FFbfC1F64CBE4B8b133F51D", quote: "deployment.json: Float402Treasury 0xDE7E0d7d04655B466FFbfC1F64CBE4B8b133F51D, chainId 43113 (Fuji)" },
    ],
    checked: CHECKED,
    verified: true,
  },
  {
    id: "coinbase",
    name: "Coinbase",
    x: 0,
    y: 2,
    reason: {
      y: {
        en: "Spend Permissions: the SpendPermissionManager contract checks each spend against the signed allowance (token, period, amount).",
        tr: "Spend Permissions: SpendPermissionManager sözleşmesi her harcamayı imzalı izne (token, dönem, tutar) karşı denetler.",
      },
      x: {
        en: "The spender draws on the user's own Smart Account balance; x402 settles each payment. No yield, credit or early vendor pay seen.",
        tr: "Harcayan, kullanıcının kendi Smart Account bakiyesinden çeker; x402 her ödemeyi kapatır. Getiri, kredi ya da satıcıya erken ödeme görülmedi.",
      },
    },
    sources: [
      { url: "https://docs.cdp.coinbase.com/wallet-api/v2/evm-features/spend-permissions", quote: "Spend Permissions utilize the Spend Permission Manager contract deployed on Base and other networks." },
      { url: "https://github.com/coinbase/spend-permissions", quote: "SpendPermissionManager will then validate the spend is within the approved permission's allowance" },
      { url: "https://github.com/coinbase/x402", quote: "Facilitator server submits the payment to the blockchain based on the scheme and network of the Payment Payload." },
    ],
    checked: CHECKED,
    verified: true,
  },
  {
    id: "circle",
    name: "Circle",
    x: 0,
    y: 1,
    reason: {
      y: {
        en: "Agent Wallets policies run in Circle's request layer: Circle rejects requests over a limit; spends outside Circle are not checked.",
        tr: "Agent Wallets politikaları Circle'ın istek katmanında çalışır: limiti aşan isteği Circle reddeder; Circle dışındaki harcama denetlenmez.",
      },
      x: {
        en: "USDC sits in the agent wallet for transfers and x402 payments. No yield, credit or early vendor pay seen on these pages.",
        tr: "USDC, transfer ve x402 ödemeleri için ajan cüzdanında durur. Bu sayfalarda getiri, kredi ya da satıcıya erken ödeme görülmedi.",
      },
    },
    sources: [
      { url: "https://developers.circle.com/agent-stack/agent-wallets/wallet-operations/custom-policies", quote: "When a policy applies, Circle rejects requests that exceed a limit or violate an address rule." },
      { url: "https://developers.circle.com/agent-stack/agent-wallets.md", quote: "Set USDC spending limits for outbound transfers and x402 payments." },
    ],
    checked: CHECKED,
    verified: true,
  },
  {
    id: "nevermined",
    name: "Nevermined",
    x: 0,
    y: 1,
    reason: {
      y: {
        en: "Daily, monthly and per-call caps are checked by the Nevermined router, server-side, in the transaction that records the spend.",
        tr: "Günlük, aylık ve çağrı başı tavanları Nevermined router'ı sunucu tarafında, harcamayı kaydeden işlemin içinde denetler.",
      },
      x: {
        en: "Agents spend prepaid credits or a delegated budget. No yield, credit line or early vendor pay seen.",
        tr: "Ajanlar ön ödemeli kredi birimi ya da devredilmiş bütçe harcar. Getiri, kredi limiti ya da satıcıya erken ödeme görülmedi.",
      },
    },
    sources: [
      { url: "https://nevermined.ai/docs/products/catalog/router/agent-autonomy.md", quote: "The cap is enforced server-side inside the same transaction that records the spend" },
      { url: "https://nevermined.ai/blog/agent-spending-limits", quote: "Before anything is reserved, the router compares the call's live price with your limit" },
    ],
    checked: CHECKED,
    verified: true,
  },
  {
    id: "skyfire",
    name: "Skyfire",
    x: 0,
    y: 1,
    reason: {
      y: {
        en: "Advertises per-agent spending limits; agent wallets are managed by Skyfire, and a token created through Skyfire's API must fit the wallet's available balance.",
        tr: "Ajan başına harcama limiti duyuruyor; ajan cüzdanlarını Skyfire yönetir ve Skyfire API'siyle oluşturulan token cüzdanın kullanılabilir bakiyesine sığmalıdır.",
      },
      x: {
        en: "Wallets are prefunded by card, ACH/wire or USDC deposit; seller settlement can take up to 51 hours. No yield, credit or early vendor pay seen.",
        tr: "Cüzdanlar kart, ACH/havale ya da USDC yatırarak önceden doldurulur; satıcıya ödeme 51 saate kadar sürebilir. Getiri, kredi ya da satıcıya erken ödeme görülmedi.",
      },
    },
    sources: [
      { url: "https://www.skyfire.xyz/product", quote: "Set spending limits per agent to ensure cost control." },
      { url: "https://docs.skyfire.xyz/docs/platform-structure.md", quote: "Every agent account comes with a wallet managed by Skyfire." },
      { url: "https://docs.skyfire.xyz/docs/payments-settlement.md", quote: "token creation requires the amount to be within the buyer's available balance" },
      { url: "https://web.archive.org/web/20250207110844/https://docs.skyfire.xyz/docs/features", quote: "Payment Rules allow developers to implement granular control over their agent expenditures on the Skyfire platform." },
      { url: "https://docs.skyfire.xyz/docs/wallet-funding.md", quote: "Buyers on Skyfire can fund their agent wallets with USD using a variety of methods." },
      { url: "https://docs.skyfire.xyz/reference/settlement-of-payments.md", quote: "Settlement of payments can therefore take up to 51 hours." },
    ],
    checked: CHECKED,
    verified: false,
    unverified: {
      en: "Skyfire's pages advertise per-agent limits but none says where they are enforced: the spending-limits docs page is 404 on 5 Dec 2026, with no replacement in the docs index. Server-side is our reading: wallets are Skyfire-managed and no on-chain limit is described.",
      tr: "Skyfire'ın sayfaları ajan başına limit duyuruyor ama hiçbiri limitin nerede uygulandığını söylemiyor: harcama limiti belge sayfası 5 Ara 2026'da 404 veriyor, belge dizininde yerine geçen sayfa yok. Sunucu tarafı bizim okumamız: cüzdanları Skyfire yönetir, zincirde limit anlatılmıyor.",
    },
  },
  {
    id: "t54",
    name: "t54",
    x: 1,
    y: 1,
    reason: {
      y: {
        en: "Trustline's risk engine allows, reviews or denies each agent action before execution; Claw Credit settles custodially. No on-chain limit described.",
        tr: "Trustline'ın risk motoru her ajan işlemine yürütmeden önce izin verir, incelemeye alır ya da reddeder; Claw Credit emanetçi olarak öder. Zincirde limit anlatılmıyor.",
      },
      x: {
        en: "Claw Credit gives agents a credit line from behaviour and repayment history, so x402 calls need no prefunding. No yield or early vendor pay seen.",
        tr: "Claw Credit, ajanlara davranış ve geri ödeme geçmişine göre kredi limiti verir; x402 çağrıları için önceden para yatırmak gerekmez. Getiri ya da satıcıya erken ödeme görülmedi.",
      },
    },
    sources: [
      { url: "https://docs.t54.ai/docs/products/claw-credit", quote: "Claw Credit gives OpenClaw agents controlled credit access for x402 services, powered by Trustline underwriting." },
      { url: "https://docs.t54.ai/docs/trustline/risk-engine", quote: "Trustline then determines whether the action should be allowed, reviewed, denied, or recorded for future underwriting." },
      { url: "https://t54.ai/docs/trustline/overview", quote: "a risk and underwriting engine that evaluates agent-mediated financial actions before they become irreversible outcomes" },
      { url: "https://claw.credit", quote: "Your agent earns its first agent-native credit line." },
    ],
    checked: CHECKED,
    verified: true,
  },
  {
    id: "morpho",
    name: "Morpho",
    x: 1,
    y: 0,
    reason: {
      y: {
        en: "Morpho's agent tools only prepare unsigned transactions; no per-agent spending rule is described.",
        tr: "Morpho'nun ajan araçları yalnız imzasız işlem hazırlar; ajan başına bir harcama kuralı anlatılmıyor.",
      },
      x: {
        en: "Deposits in Morpho vaults and markets earn lending yield. No agent spending or vendor payment product seen.",
        tr: "Morpho vault ve piyasalarındaki mevduat borç verme getirisi kazanır. Ajan harcaması ya da satıcı ödemesi ürünü görülmedi.",
      },
    },
    sources: [
      { url: "https://morpho.org", quote: "Lend and borrow from markets or deposit in vaults to earn on your assets." },
      { url: "https://docs.morpho.org/developers/agents/get-started/", quote: "Nothing signs and nothing broadcasts — you always review and submit the transaction yourself." },
    ],
    checked: CHECKED,
    verified: true,
  },
];

/** Products in one grid cell, Float402 first, then by name (stable order for the chart and the list). */
export function inCell(x: Level, y: Level, list: readonly Position[] = COMPETITORS): Position[] {
  return list.filter((p) => p.x === x && p.y === y).sort((a, b) => (a.id === SELF_ID ? -1 : b.id === SELF_ID ? 1 : a.name.localeCompare(b.name)));
}
