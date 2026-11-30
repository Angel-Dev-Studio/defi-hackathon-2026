# Participant guide

Every project at the DeFi Hackathon by 4Vision × Team1 Türkiye starts from this repository. This page explains how to use it and what the jury expects. The full rules are in [HACKATHON.md](https://avax-defi-hackathon.vercel.app/HACKATHON.md).

## The rules in short

1. **Apply first.** Every team member applies through the 4Vision form: https://4visiontalks.com/etkinlikler/hackathon. Luma registration is not an application.
2. **Fork this repo** and build your project in your fork. Use the **Fork** button, not "Use this template": the fork is how the jury links your project to the event. You can rename the fork.
3. **Build from kickoff**, 2 Dec 2026 19:00 Istanbul, as much as you like. Code from before kickoff and existing projects are not accepted: the oldest project commit and every deployment must be after kickoff. An earlier idea is fine.
4. **Deploy on Avalanche and ship a live demo.** Fuji testnet is enough (mainnet optional). Deploy a frontend (Vercel or similar) that talks to your contracts. Every contract goes into README section 3 and `hackathon.json`.
5. **Keep the repo public** from submission until judging is over.
6. **Fill in the README and `hackathon.json` completely**, then run the check (below).
7. **Submit the link to your fork** on the submission dashboard (link shared at kickoff) before **5 Dec 2026 16:30 Istanbul**.

## Step by step

```bash
# 1. Fork on GitHub, then clone your fork
git clone https://github.com/<your-username>/<your-fork> my-project
cd my-project

# 2. If you work with an AI coding agent, it already has the Avalanche MCP
#    server configured (.mcp.json, .cursor/mcp.json, .vscode/mcp.json).
#    Tell it: "Read AGENTS.md and https://avax-defi-hackathon.vercel.app/HACKATHON.md"

# 3. Build. Commit early and often: the commit history is part of the evidence
#    that the project was built during the hackathon.

# 4. Before you submit
node scripts/check-submission.mjs
```

`check-submission.mjs` fails while any `TODO` is left in the README, while `hackathon.json` is incomplete, or while a contract or transaction you list cannot be found on chain. It also warns about unverified source, contracts deployed before kickoff, and anything that looks like a committed private key. If you enable GitHub Actions on your fork, the same check runs on every push.

## `hackathon.json`

A small file with the facts the jury and the judge tool need, in a form a program can check. The schema is in [`hackathon.schema.json`](../hackathon.schema.json); a filled-in example is in [`example.hackathon.json`](example.hackathon.json).

| Field | What goes in it |
|---|---|
| `project` | Name, one-line description, track ids |
| `team` | 1 to 3 people: name, GitHub, role |
| `links` | Repository, demo video and live demo (required); pitch deck (optional) |
| `network` | `fuji`, `c-chain` or `l1` |
| `deployments` | Every contract, deployed after kickoff: name, role, `chainId`, `address`, `deployTx`, `verified` |
| `demoTransactions` | The transactions your demo shows: what happens, `chainId`, `txHash` |
| `l1Bonus`, `l1` | Only if you claim the +5 L1 bonus: chain ID, RPC URL, explorer, why not C-Chain |
| `mocked` | Every part of the demo that is not real (`[]` if none; we want a live product) |
| `aiTools` | Which AI tools you used and what for, or `"None"` |

## What the jury looks for

| Where | Why it matters |
|---|---|
| README section 1, At a glance | The first thing every judge reads. It must stand on its own. |
| Section 2, Event partner technologies (Avalanche Integration, 20%) | What Avalanche does in the product and what you would lose elsewhere. Checked against the code and the chain. |
| Section 3, Onchain deployments | Contracts with code, verified source, deploy dates in the hackathon week, real demo transactions. |
| Section 4, Built at the event | Honesty about earlier code and tools. Declaring is fine; hiding is not. |
| Section 8.1, Security and risks (part of 25%) | Reentrancy, oracles, liquidation, access control, rounding: handled and tested. |
| Section 13, What works, what does not | Mocked parts declared as mocked are fine. Mocked parts presented as real are not. |

Scoring: Technical Execution & Security 25%, Market Need & Problem 20%, Avalanche Integration 20%, Business Plan 10%, UI/UX 10%, Pitching 10%, Innovation 5%, plus a +5 L1 bonus. Details in HACKATHON.md.

## Links that must work

- **Demo video:** 2.5 minutes at most, viewable without asking for access.
- **Live demo (required):** a deployed frontend that talks to your contracts and stays up until results are announced. Not `localhost`, not a temporary tunnel.
- **Explorer links:** every address and transaction in section 3.

## Secrets

Never commit private keys, seed phrases or API keys. `.env` is already in `.gitignore`; put dummy values in `.env.example`. Use a fresh deployer key that only ever holds Fuji test AVAX. A key leaked in a public repo is compromised even if you delete the commit later: rotate it.
