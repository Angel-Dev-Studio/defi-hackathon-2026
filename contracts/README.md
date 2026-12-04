# contracts/ (LienLink, Foundry)

| Contract | Chain | Role |
|---|---|---|
| `src/l1/PermissionedRWA.sol` | issuer's L1 | Test tokenized bond (`tBOND`); only allowlisted (KYC'd) addresses can hold it |
| `src/l1/LienEscrow.sol` | issuer's L1 | Locks `tBOND`, sends `LIEN_OPENED` / `NAV` / `KYC` over ICM, releases on `REDEEM` |
| `src/LienReceiver.sol` | Fuji C-Chain | ICM receiver; mints the non-transferable collateral receipt `llBOND`, mirrors the L1 allowlist, forwards NAV, sends `REDEEM` |
| `src/NavGuardOracle.sol` | Fuji C-Chain | Morpho `IOracle`; NAV price with staleness and single-update deviation fuse |
| `src/mocks/TestUSDC.sol` | Fuji C-Chain | MOCK 6-decimal loan asset with an open faucet |
| Morpho Blue + AdaptiveCurveIrm (`lib/`, unmodified) | Fuji C-Chain | Lending market |

```sh
forge build
forge test -vv
```

ICM: Teleporter v1 interfaces copied from `ava-labs/icm-contracts` (`src/icm/ITeleporter.sol`); messenger
`0x253b2784c75e510dD0fF1da844684a1aC0aa5fcf` on every chain. Tests use two linked `MockTeleporter`s
(`test/mocks/`) as the L1 and the C-Chain; `relay()` plays the relayer.
