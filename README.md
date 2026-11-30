<!--
╔══════════════════════════════════════════════════════════════════════════╗
  DEFI HACKATHON TEMPLATE · 4Vision × Team1 Türkiye · Avalanche

  How to use it:
  1. Fork this repository (fork, do not "Use this template": the jury links
     your project to the event through the fork). Rename it if you like.
  2. Build your project in the fork from kickoff, 2 Dec 2026 19:00 Istanbul.
  3. Fill in every section of this README and hackathon.json. Replace each
     "TODO" with real content. A section that does not apply gets "N/A"
     plus one line saying why.
  4. Before you submit, run:  node scripts/check-submission.mjs
     It checks this README, hackathon.json, git history, secrets, and every
     contract and transaction you list, against the chain itself.
  5. Delete this comment block and the participant notice below.

  The jury and the judge tool read this README and hackathon.json first.
  If something is not written here, assume the jury will not know it.
  A filled-in example lives in docs/EXAMPLE_README.md.
╚══════════════════════════════════════════════════════════════════════════╝
-->

> [!IMPORTANT]
> **Participant?** Fork this repo, build your project in the fork and fill in this README and `hackathon.json`. Full instructions are in [docs/PARTICIPANT_GUIDE.md](docs/PARTICIPANT_GUIDE.md) and the hackathon rules are in [HACKATHON.md](https://avax-defi-hackathon.vercel.app/HACKATHON.md). Delete this notice when you start.

# TODO: Project name

**TODO: One sentence that says what the project does and for whom.**

<!-- Optional: a logo or a hero screenshot. Put images in docs/assets/. -->

---

## 1. At a glance

<!-- The jury reads this table first. Every row is required unless marked optional. Use full URLs. -->

| | |
|---|---|
| **Event** | DeFi Hackathon · 4Vision × Team1 Türkiye · 2–5 Dec 2026 · Arkhaus İstanbul |
| **Track** | TODO: Trading & Liquidity / Lending & Yield / Payments & Stablecoins / DeFi Infrastructure & Risk / Real-World Assets / Tokenization |
| **Short description** | TODO: 2 to 3 sentences. The user, the problem, what you built. |
| **Repository** | TODO: URL of this fork |
| **Demo video** | TODO: public link, 2.5 minutes at most |
| **Live demo** | TODO: deployed URL, or "N/A" (optional; not localhost, not a tunnel) |
| **Network** | TODO: Avalanche Fuji (43113) / Avalanche C-Chain (43114) / own Avalanche L1 (chain ID) |
| **L1 bonus claimed** | TODO: Yes / No. If yes, fill in section 3.3 |
| **Status** | TODO: Working end to end / Partially working / Prototype with mocked parts |
| **Team** | TODO: names, linked to the [Team](#15-team) section |

## 2. Avalanche integration

<!--
Avalanche Integration is 20% of the score. Say what Avalanche does in the
product, not "we deployed on Avalanche". A project that would work the same
on any EVM chain scores in the middle; that is fine if it is true.
-->

**What Avalanche does in this product:** TODO: the feature that relies on it.

**What you would lose on another EVM chain:** TODO: one or two concrete points, or "Nothing specific; we chose it because …".

| Avalanche feature | What it does in your project | How central is it? |
|---|---|---|
| TODO: e.g. C-Chain, own L1, ICM, ICTT, Chainlink / Pyth feeds on Avalanche | TODO | TODO: Core / Supporting / Minor |

**Supporters' products used (optional):** TODO: DT Cloud, Boundless inference, or "None".

## 3. Onchain deployments

<!--
Every contract the product uses, also listed in hackathon.json → deployments.
scripts/check-submission.mjs checks each address for code, each deploy
transaction for its date, and the explorer for verified source.
-->

### 3.1 Contracts

| Network | Contract | What it does | Address | Explorer | Verified source |
|---|---|---|---|---|---|
| TODO: Avalanche Fuji | TODO | TODO | `0x…` | TODO | TODO: Yes / No |

### 3.2 Transactions the demo shows

| What happens | Network | Transaction |
|---|---|---|
| TODO: e.g. user deposits 100 USDC | TODO | TODO: explorer link |

### 3.3 Own Avalanche L1 (only if you claim the L1 bonus)

<!-- Otherwise write "N/A: we run on C-Chain." -->

| | |
|---|---|
| **Name / chain ID** | TODO |
| **RPC URL** | TODO: must stay reachable through judging |
| **Explorer** | TODO |
| **Gas token / validators / allowlists** | TODO |
| **Why not C-Chain** | TODO: the technical reason (own gas token, permissioned access, compliance, fee model, custom VM) |

## 4. Built at the hackathon

<!--
Only work done from kickoff (2 Dec 2026, 19:00 Istanbul) is scored. Declaring
earlier work is fine; hiding it is not. Libraries, starter kits and AI coding
tools are fine; list them.
-->

- **First commit of the project:** TODO: date and time, with timezone
- **Pre-existing code you reused:** TODO: your own earlier code, boilerplates, copied snippets, or "None". If any, tag the last pre-kickoff commit `pre-hackathon` and link the diff: TODO
- **Third-party templates / starter kits:** TODO: name and link, or "None".
- **AI tools used while building:** TODO: e.g. Claude Code with the Avalanche MCP server, Cursor, Codex, or "None".

---

## 5. Problem

TODO: Who has this problem, how they deal with it today, and why that is not good enough. One real scenario beats three abstract claims.

## 6. Solution

TODO: What you built and how it solves the problem. The user's path, step by step.

1. TODO: The user does …
2. TODO: The contract / system does …
3. TODO: The result is …

**What makes it different:** TODO: one or two points that set this apart from existing protocols.

**Business model:** TODO: who pays, for what, how much.

## 7. Demo

<!-- Screenshots or GIFs of the real product. Put the files in docs/assets/. -->

TODO: Screenshots of the key screens.

**How to try it:** TODO: "do X - see Y" steps a judge can finish in under two minutes, plus any test wallet, faucet link or sample input. Never put real secrets or private keys here.

## 8. Architecture

```mermaid
flowchart LR
    User([User]) --> Frontend[TODO: Frontend]
    Frontend --> Wallet[TODO: Wallet]
    Wallet --> Contracts[(TODO: Contracts on Fuji / L1)]
    Contracts --> Oracle[TODO: Oracle]
    Frontend --> Backend[TODO: Backend / indexer, if any]
```

**Components**

| Component | Responsibility | Tech |
|---|---|---|
| TODO | TODO | TODO |

**Key flows:** TODO: the most important transaction end to end, e.g. "When the user deposits, the vault mints shares, reads the price from X, and …"

**Design decisions:** TODO: the two or three choices that shaped the system and why.

## 9. Tech stack

| Layer | Technology | Why this choice |
|---|---|---|
| Contracts | TODO: Solidity, Foundry / Hardhat, OpenZeppelin | TODO |
| Frontend | TODO | TODO |
| Backend / indexing | TODO | TODO |
| Oracles / data | TODO | TODO |
| Network | TODO: Fuji / C-Chain / own L1 (Avalanche CLI, Builder Console) | TODO |
| AI (if any) | TODO | TODO |

## 10. Security and risks

<!--
Technical Execution & Security is 25% of the score. For each risk: does it
apply, how is it handled, which test covers it. "N/A" plus a reason is a
valid answer; silence is not.
-->

| Risk | Applies? | How it is handled | Test |
|---|---|---|---|
| Reentrancy | TODO | TODO | TODO |
| Oracle manipulation / stale prices | TODO | TODO | TODO |
| Liquidation / insolvency / bad debt | TODO | TODO | TODO |
| Access control (admin, upgrade, pause) | TODO | TODO | TODO |
| Decimals and rounding | TODO | TODO | TODO |
| Front-running / MEV | TODO | TODO | TODO |
| First-depositor / share inflation (vaults) | TODO | TODO | TODO |

**Tests:** TODO: how to run them and what they cover, e.g. `forge test` → 24 tests, every fund-moving path.

**Static analysis:** TODO: e.g. `slither .` results, or "Not run".

## 11. AI and agents

<!-- If your project has no AI component, write "N/A". -->

- **Model(s) and provider:** TODO
- **What the AI decides on its own:** TODO, and what still needs a human.
- **Onchain actions available to the agent:** TODO, with their limits (spending caps, allowlists, session keys).
- **Guardrails:** TODO: what happens when the model is wrong.

## 12. Getting started

<!-- Never put real API keys, private keys or seed phrases in this repo. -->

**Prerequisites:** TODO: runtimes and versions (e.g. Node.js 22+, Foundry), a wallet with Fuji test AVAX from https://build.avax.network/console/primary-network/faucet.

```bash
git clone TODO: your repo URL
cd TODO: repo folder
cp .env.example .env   # then add your own keys
TODO: install command
TODO: test command
TODO: run command
```

**Environment variables**

| Variable | Required | What it is for |
|---|---|---|
| `FUJI_RPC_URL` | Yes | Fuji RPC endpoint |
| `PRIVATE_KEY` | Only to deploy | Fuji-only deployer key |
| TODO | TODO | TODO |

## 13. Project structure

```text
TODO: a short tree of the important folders, e.g.
.
├── contracts/     Solidity, tests, deploy scripts
├── app/           frontend
├── hackathon.json machine-readable facts for the jury
└── docs/          diagrams and screenshots
```

## 14. What works, what does not

<!-- The jury rewards honesty. Mocked parts declared as mocked are fine; presented as real, they cost more. Keep hackathon.json → mocked in sync. -->

| Feature | Status | Notes |
|---|---|---|
| TODO | ✅ Working / 🟡 Partial / 🧪 Mocked / ❌ Not started | TODO |

**Known limitations:** TODO

**Next 3 months:** TODO: what you would build next, and what you need for it.

## 15. Team

| Name | Role in this project | GitHub | Contact (X / LinkedIn) |
|---|---|---|---|
| TODO | TODO | TODO | TODO |

**After the hackathon:** TODO: will you keep building, and how much time can the team give it?

## 16. Anything else

TODO: user interviews, research, market size, lessons learned. Or delete this section.

## 17. License

TODO: e.g. MIT, see [LICENSE](LICENSE).

---

<sub>Built at the DeFi Hackathon by 4Vision × Team1 Türkiye. Started from the DeFi Hackathon template, based on the <a href="https://github.com/Team1-Turkiye/hackathon-template">Team1 Türkiye hackathon template</a>.</sub>
