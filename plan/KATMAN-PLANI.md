---
# KATMAN PLANI. Ön bölümü kit.py okur (katman-kapisi, geri-al). Kök: plan/ → komutlarda `--kok plan`.
proje: proofvault
ana_dal: gelistirme
katmanlar:
  - n: 0
    etiket: katman-0-bas
    kapi: "{python} scripts/kapi.py test --match-path \"test/proofvault/K0_*\" && {python} scripts/kapi.py test --no-match-path \"test/proofvault/*\""
    kartlar: [G0-01, G0-02]
  - n: 1
    etiket: katman-1-bas
    kapi: "{python} scripts/kapi.py test --no-match-path \"test/proofvault/K2_*\""
    kartlar: [G1-01, G1-02, G1-03, G1-04]
  - n: 2
    etiket: katman-2-bas
    kapi: "{python} scripts/kapi.py test --no-match-path \"test/proofvault/K2_*\" && {python} scripts/kapi.py script script/DeployProofVault.s.sol && cd web && npm ci --no-audit --no-fund && npm run build"
    kartlar: [G1B-01, G1B-02]
  - n: 3
    etiket: katman-3-bas
    kapi: "{python} scripts/kapi.py test && {python} -I -B -m unittest discover -s keeper/tests"
    kartlar: [G2-01, G2-02, G2-03]
  - n: 4
    etiket: katman-4-bas
    kapi: "{python} scripts/kapi.py test && {python} -I -B -m unittest discover -s keeper/tests"
    kartlar: [G3-01]
---

# Katman planı · ProofVault

Kural: bütün katman 0-1 testleri baştan yazıldı (şef), `katman-0-bas` etiketiyle başlar. Katman n'in kapısı 0..n testlerini koşar.
Kapı yeşil olmadan katman n+1'in kartı dağıtılmaz. Etiketi kit atar (`katman-kapisi . <n> --kok plan --uygula`).

Ürün katmanı ↔ kit numarası (kit tam sayı ister): **0 = K0**, **1 = K1**, **2 = K1b**, **3 = K2**, **4 = K3**. Kart id'leri ürün
katmanını taşır (G1B-xx, G2-xx, G3-xx); etiketler kit numarasıyla (`katman-2-bas` = K1b başı).

Ortak notlar
- Kapılar `scripts/kapi.py` üzerinden koşar: kitin geçici worktree'sine `contracts/lib`'i ana checkout'tan kopyalar, forge PATH'te
  yoksa `~/.foundry/bin`'den bulur, forge'u `contracts/` içinde çalıştırır. Ana dal `gelistirme` (main'e yalnız Serdar'ın onayıyla).
  Kapı `app/` klasöründen koşulur: `python <kit.py> katman-kapisi . <n> --kok plan [--uygula]`.
- Bu planla gelen tek ortak değişiklik: `contracts/foundry.toml` `fs_permissions`'a `./out` okuma izni (Morpho `deployCode` için; LienLink
  testi bu olmadan kırmızıydı).
- `K1_ProofVaultIntegration.t.sol` kapı testidir, kart sahibi yok: kırmızıysa şef karar verir (test düzeltmesi ya da yeni kart).

## Katman 0 · İskelet, politika, kasa (K0)
| Kart | Başlık | Sahip dosyalar | Bağımlı | Testler |
|---|---|---|---|---|
| G0-01 | PolicyRegistry | contracts/src/proofvault/PolicyRegistry.sol | - | test/proofvault/K0_PolicyRegistry.t.sol (11) |
| G0-02 | ProofVault ERC-4626 + tahsis denetimi | contracts/src/proofvault/ProofVault.sol | - | test/proofvault/K0_ProofVault.t.sol (19, mock'larla) |
Şef dosyaları (hazır, değişmez): `IPolicyRegistry`, `IProofVault`, `IMarketAdapter`, `IRiskEngine`, `ICircuitBreaker`, `IProofVaultLens`,
`ProofVaultTypes`, `test/proofvault/**`.
Kapı: `forge test --match-path "test/proofvault/K0_*"` + eski testler yeşil · etiket sonra: `katman-1-bas`

## Katman 1 · Morpho adaptörü, dinamik limit, devre kesici, denetim (K1)
| Kart | Başlık | Sahip dosyalar | Bağımlı | Testler |
|---|---|---|---|---|
| G1-01 | MorphoMarketAdapter | contracts/src/proofvault/MorphoMarketAdapter.sol | - | K1_MorphoMarketAdapter.t.sol (7, gerçek Morpho) |
| G1-02 | RiskEngine | contracts/src/proofvault/RiskEngine.sol | - | K1_RiskEngine.t.sol (7) |
| G1-03 | CircuitBreaker | contracts/src/proofvault/CircuitBreaker.sol | - | K1_CircuitBreaker.t.sol (7) |
| G1-04 | ProofVaultLens | contracts/src/proofvault/ProofVaultLens.sol | - | K1_ProofVaultLens.t.sol (3) |
Kapı testi (sahipsiz): K1_ProofVaultIntegration.t.sol (6): 3 Morpho piyasası, gerçek yığın, fiyat düşüşü/kullanım tetikleri, kısmi çıkış.
Kapı: `forge test --no-match-path "test/proofvault/K2_*"` (K2 dışı bütün testler) · etiket sonra: `katman-2-bas`

## Katman 1b · Deploy, frontend, demo (kit n=2)
| Kart | Başlık | Sahip dosyalar | Bağımlı | Testler |
|---|---|---|---|---|
| G1B-01 | Fuji deploy + demo betiği | contracts/script/DeployProofVault.s.sol, DemoProofVault.s.sol | - | entegrasyon + yerel simülasyon |
| G1B-02 | /proofvault ekranları | web/src/{app,lib,abi}/proofvault/** | - | `npm run build` |
Sonra (şef + Serdar, kart değil): Fuji deploy, README §2/§3/§8.1/§13 ve hackathon.json güncellemesi, video (K10).
Kapı: forge test (K2 dışı) + script simülasyonu + web build · etiket sonra: `katman-3-bas`

## Katman 2 · Passkey, politika L1 + ICM, DT Cloud keeper, Jev risk analisti (kit n=3)
| Kart | Başlık | Sahip dosyalar | Bağımlı | Testler |
|---|---|---|---|---|
| G2-01 | BAŞLIK: passkey, politika L1 + ICM, DT Cloud keeper | contracts/src/proofvault/l2/**, relayer/proofvault/** | - | bölününce yazılır |
| G2-02 | JevSentinel + CircuitBreaker sentinel eki (K11) | contracts/src/proofvault/JevSentinel.sol, CircuitBreaker.sol | - | K2_JevSentinel.t.sol (13) + K1_CircuitBreaker yeşil kalır |
| G2-03 | jev_keeper (Python, stdlib + cast) | keeper/jev_keeper.py, keeper/README.md | - | keeper/tests/test_jev_keeper.py (10, ağsız) |
Jev testleri önceden yazıldı (şef, sahipsiz): `K2_JevSentinel.t.sol`, `keeper/tests/test_jev_keeper.py`. Şef dosyaları: `IJevSentinel`,
`ICircuitBreakerSentinel`, `ProofVaultTypes` (Violation sonuna NotSentinel/NotAnalyst, TripCause sonuna AiSignal eklendi).
`CircuitBreaker.sol` katman 1'de G1-03'ün, katman 2'de G2-02'nin: G1-03 yalnız `ICircuitBreaker`'ı yazar, "layer 2" bloğu iskelet kalır.
Kit 1-2 kapıları `K2_*`'i dışlar (kırmızı Jev testleri erken kapıları kapatmasın); kit 3 kapısı hepsini + keeper testini koşar.
G2-01 bölününce passkey/ICM testleri `K2_*` adıyla yazılır; kendi kartları `--match-contract` ile koşar (Jev testine bağlanmasın).
Kapı: `forge test` (K0-K2) + `python -I -B -m unittest discover -s keeper/tests` · etiket sonra: `katman-4-bas`

## Katman 3 · eERC, Boundless (kit n=4, açılır-kapanır)
Başlık kartı G3-01; yetişmezse README'de yol haritası.

## futures-sim iş listesi
`python kit.py is-listesi plan/kartlar` çıktısı (saat = butce_dk/60):
```
id,saat,bagimlilik,kaynak
G0-01,1.0,,ajan
G0-02,1.5,,ajan
KAPI-0,0.25,G0-01;G0-02,sef
G1-01,1.0,KAPI-0,ajan
G1-02,0.67,KAPI-0,ajan
G1-03,0.83,KAPI-0,ajan
G1-04,0.5,KAPI-0,ajan
KAPI-1,0.25,G1-01;G1-02;G1-03;G1-04,sef
G1B-01,1.0,KAPI-1,ajan
G1B-02,2.0,KAPI-1,ajan
KAPI-2,0.25,G1B-01;G1B-02,sef
G2-01,4.0,KAPI-2,ajan
G2-02,1.0,KAPI-2,ajan
G2-03,1.0,KAPI-2,ajan
KAPI-3,0.25,G2-01;G2-02;G2-03,sef
G3-01,4.0,KAPI-3,ajan
KAPI-4,0.25,G3-01,sef
```
Kritik yol (5 ajan paralel): K0 1.5 + 0.25 → K1 1.0 + 0.25 → K1b 2.0 + 0.25 ≈ 5.25 saat çekirdek + demo.
