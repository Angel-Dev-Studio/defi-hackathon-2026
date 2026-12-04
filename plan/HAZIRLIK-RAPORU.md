# Hazırlık raporu · ProofVault planı

Tarih: 2026-12-04 · Dal: `plan/proofvault` · Hazırlayan: şef (Claude Code) · Push/deploy/para yok.

## Üretilenler
- `plan/KATALOG.md` (K01-K10), `plan/KATMAN-PLANI.md` (5 kit katmanı: K0, K1, K1b, K2, K3; futures-sim listesi), `plan/kartlar/` 10 kart
  (G0-01, G0-02, G1-01..04, G1B-01, G1B-02, G2-01 başlık, G3-01 başlık), `plan/raporlar/` (boş, ajan raporları için).
- Arayüz/tipler (şef, değişmez): `contracts/src/proofvault/{ProofVaultTypes, IPolicyRegistry, IProofVault, IMarketAdapter, IRiskEngine,
  ICircuitBreaker, IProofVaultLens}.sol`.
- İskeletler (kurucu bağlantısı gerçek, gövdeler `revert NotImplemented()`): `PolicyRegistry`, `ProofVault` (OZ ERC4626),
  `MorphoMarketAdapter`, `RiskEngine`, `CircuitBreaker`, `ProofVaultLens`.
- Testler: `contracts/test/proofvault/` 7 dosya, **60 test** (K0: 30, K1: 30). Mock'lar: `test/proofvault/mocks/MockTokens.sol`
  (MockERC20, MockOracle), `MockProofVaultDeps.sol` (registry, adapter, risk, vault, breaker test dublörleri → kartlar birbirini beklemez).

## Doğrulama çıktıları
| Komut (contracts/ içinden) | Sonuç |
|---|---|
| `forge build` | `Compiler run successful with warnings` (uyarılar: iskeletteki `revert` sonrası erişilemez OZ kodu) |
| `forge test --match-path "test/proofvault/*"` | 7 suite, **0 passed, 55 failed** (beklenen KIRMIZI). 54 test `NotImplemented()` ya da "Error != expected error: NotImplemented() != PolicyViolation(...)"; entegrasyon suite'i `setUp()` içinde NotImplemented ile tek hata (6 testi kapsar) → 54 + 6 = 60 |
| `forge test --no-match-path "test/proofvault/*"` | 2 suite, **31 passed, 0 failed** (LienLinkFlow 18, NavGuardOracle 13) |
| `python kit.py kart-denetle plan/kartlar` | `kart-denetle: 10 kart, 0 hata, 0 uyarı` |
| `python kit.py baglam plan/kartlar/G0-02.md` | ~2117 token (8467 karakter) |
| `python kit.py baglam plan/kartlar/G0-01.md` / `G1-03.md` | ~1644 / ~1477 token |
| `python kit.py is-listesi plan/kartlar` | 15 satır (KATMAN-PLANI'nda) |

## Bilinmesi gerekenler
1. **foundry.toml değişti (tek mevcut dosya değişikliği):** `fs_permissions`'a `{ access = "read", path = "./out" }` eklendi. Bu forge
   sürümünde `deployCode("Morpho.sol:Morpho")` `out/` okuma izni istiyor; eklenmeden önce **LienLinkFlow testi de kırmızıydı**
   (`vm.getCode: ... not allowed`). README, hackathon.json, LienLink kontratları dokunulmadı.
2. Kit kökü `koordinasyon/` değil `plan/`: `katman-kapisi`/`geri-al` için `--kok plan` ver. `kart-denetle`/`baglam` yol aldığı için sorunsuz.
3. Kit katmanı tam sayı istediği için K1b = kit n=2, K2 = n=3, K3 = n=4 (eşleme KATMAN-PLANI başında).
4. Bu worktree'de `git status` alt modül (`contracts/lib/forge-std`) hatası veriyor; `--ignore-submodules=all` ile çalışıyor. Kapı
   geçici worktree açtığında `contracts/lib` orada da gerekli.
5. `IProofVault` IERC4626'yı miras almıyor (OZ ERC4626 ile elmas çakışması); ERC-4626 yüzeyi OZ'den gelir, K03'te yazılı.
6. Testler `vm.expectRevert()`'i çıplak kullanmıyor; iskelet NotImplemented ile yanlışlıkla yeşil olamaz.
7. Tasarım kararları (Serdar onayına açık): tek denetim olayı `AuditMove`; revert sebebi `PolicyViolation(Violation)`; stres kaybı =
   shock + penalty·kullanım; poke koşulsuzken olay da yaymaz; durdurulan piyasada tekrar poke kalan parayı çekmeyi dener.
