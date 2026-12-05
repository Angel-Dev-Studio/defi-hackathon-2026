# KATALOG · ProofVault

Proje bilgisi numaralı, kısa, tek konulu bölümlerde. Kart "zorunlu" bölümleri tam, "ilişkili" bölümlerin yalnız `Özet:` satırını verir.
Kurallar: bölüm başına en çok ~40 satır; her bölümde `Özet:` ve `İlişkili:` satırı; bölümü güncelleyen kart `Son güncelleyen:` satırını
değiştirir ve raporda `katalog_guncelleme`ye yazar. Numara bir kez verilir. Kök: `plan/` (kit `--kok plan`).

## K01 · Ürün ve kapsam
Özet: ProofVault: kurumun boştaki USDC'sini Fuji'de 3 Morpho Blue piyasasında değerlendiren, yatırım politikasını zincirde zorunlu kılan ERC-4626 kasa.
- Slogan: "Your capital. Your rules. Your yield."
- Çekirdek (katman 0-1, kesin): kasa (ERC-4626, USDC 6 ondalık), politika (rezerv, piyasa tavanı, stres bütçesi, onaylı varlık/piyasa),
  varlık doğrulama, dinamik limit, izinsiz `poke` devre kesici, her para hareketi ve politika değişikliği için olay + sebep kodu.
- Roller: policy admin (politikayı yazar, para taşımaz), allocator (para taşır, politikayı değiştiremez), breaker kontratı (yalnız durdurur
  ve rezerve çeker), herkes (`poke`). Keeper'a güvenilmez; karar kontratta.
- Katman 2 (büyük olasılıkla): ACP-204 passkey ile politika onayı, kurumun izinli L1'inde politika/denetim + ICM ile C-Chain'e emir,
  DT Cloud keeper, Jev yapay zekâ risk analisti (tek yönlü kapı: yalnız durdur + rezerve çek, K11). Katman 3 (açılır-kapanır): eERC
  gizli pozisyon, Boundless risk hesabı kanıtı.
- Dışarıda: ana ağ, gerçek para, getiri optimizasyonu, çoklu varlık kasası.
- İlişkili: K02, K03, K10, K11
- Son güncelleyen: şef

## K02 · Politika modeli ve sebep kodları
Özet: PolicyRegistry: Policy{minReserveBps, stressBudgetBps, priceDropTripBps, utilizationTripBps} + piyasa başına MarketConfig; her ihlal PolicyViolation(Violation).
- Dosyalar: `contracts/src/proofvault/IPolicyRegistry.sol`, `ProofVaultTypes.sol` (şef, değişmez), `PolicyRegistry.sol` (G0-01).
- Policy (bps, ≤ 10_000, aksi `InvalidBps`): asgari likit rezerv, portföy stres kaybı bütçesi, devre kesici fiyat düşüş eşiği, kullanım eşiği.
- MarketConfig: approved, paused, capBps (politika tavanı), shockBps, liquidityPenaltyBps (K05). Piyasa kimliği = Morpho `Id` (bytes32).
- Varlık listesi: `setAssetApproval(token, bool)`. Piyasa listesi `marketIds()`: onaylanan her piyasa bir kez, onay sırasıyla; iptal edilen
  listede kalır (içinde para olabilir). Bu sıra aynı zamanda kullanıcı çekim kuyruğudur (K03).
- Yetki: policy admin dışı her yazma → `NotPolicyAdmin`; `pauseMarket` yalnız breaker → `NotBreaker`; `unpauseMarket` yalnız admin.
  Admin devri iki adımlı: `transferPolicyAdmin` → `acceptPolicyAdmin` (yalnız bekleyen adres; aksi `NotPolicyAdmin`). Rol adresi 0 → `ZeroAddress`.
- Bilinmeyen piyasada `setMarketCap/setMarketRisk/revokeMarket` → `MarketNotApproved`.
- `ProofVault.allocate` denetim SIRASI (testler buna dayanır): NotAllocator → MarketNotApproved → AssetNotApproved (loanToken ya da
  collateralToken onaysız; tokenlar `adapter.marketTokens`'tan, işlem anında) → MarketPaused → InsufficientIdle (assets > idle) →
  BelowReserve (idle - assets < minReserveBps·TA) → ExceedsPolicyCap (assetsIn + assets > capBps·TA) → ExceedsStressCap (> stressCapBps·TA)
  → StressBudgetExceeded (risk.stressLossAfter(m, assets) > stressBudgetBps·TA). TA = işlem öncesi totalAssets, ·X = X·TA/10_000.
- Violation enum: None, NotPolicyAdmin, NotAllocator, NotBreaker, InvalidBps, MarketNotApproved, AssetNotApproved, MarketPaused,
  InsufficientIdle, BelowReserve, ExceedsPolicyCap, ExceedsStressCap, StressBudgetExceeded, NotSentinel, NotAnalyst (son ikisi K11,
  sona eklendi; önceki kodların numarası değişmez).
- İlişkili: K03, K05, K07
- Son güncelleyen: şef

## K03 · Kasa ve muhasebe
Özet: ProofVault = OZ ERC4626(USDC) + allocate/deallocate (allocator) + breakerWithdraw (breaker); çekimler önce rezervden, sonra marketIds sırasıyla.
- Dosyalar: `IProofVault.sol` (şef), `ProofVault.sol` (G0-02). Kurucu: (asset, policyRegistry, adapter, name, symbol), değişmez.
- `totalAssets = idle + Σ adapter.assetsIn(m)` (m ∈ registry.marketIds()). `idle = USDC bakiyesi`. `allocation(m) = adapter.assetsIn(m)`.
- Yatırma: USDC rezervde kalır, otomatik tahsis yok. `AuditMove(UserDeposit, 0, caller, a, a, 0, idleAfter)`.
- Çekme (`_withdraw`): idle ≥ a ise piyasaya dokunulmaz. Değilse eksik, marketIds sırasıyla `adapter.withdraw` ile çekilir; her çekim
  `AuditMove(WithdrawQueuePull, m, caller, istenen, gelen, eksik, idleAfter)`; sonra `AuditMove(UserWithdraw, 0, caller, a, a, 0, idleAfter)`.
- `maxWithdraw(o) = min(convertToAssets(bakiye), idle + Σ min(assetsIn(m), availableLiquidity(m)))`; `maxRedeem` buna göre. Aşım OZ
  `ERC4626ExceededMaxWithdraw`.
- `allocate(m, a)`: K02 denetimleri; USDC'yi adaptöre `forceApprove` + `adapter.supply`. Olay `Allocate`.
- `deallocate(m, a)`: yalnız allocator; durdurulmuş/iptal piyasada da serbest; kısmi olabilir, revert etmez. Olay `Deallocate` (eksik dahil).
- `breakerWithdraw(m)`: yalnız `registry.breaker()`; istenen = assetsIn(m); dönen (withdrawn, shortfall); olay `CircuitBreaker`.
- Para taşıyan her fonksiyon `nonReentrant`; SafeERC20.
- İlişkili: K02, K04, K07
- Son güncelleyen: şef

## K04 · Morpho piyasaları ve adaptör
Özet: MorphoMarketAdapter: Morpho Blue pozisyonlarını adaptör adına tutar; supply/withdraw yalnız kasa; withdraw likiditeyle sınırlı, revert etmez.
- Dosyalar: `IMarketAdapter.sol` (şef), `MorphoMarketAdapter.sol` (G1-01). Kurucu (morpho, asset); `deployer = msg.sender`.
- `setVault(v)`: bir kez, yalnız deployer (`NotDeployer`, `VaultAlreadySet`, `ZeroAddress`), olay `VaultSet`.
- `marketTokens(id)`: `morpho.idToMarketParams(Id.wrap(id))`; loanToken 0 ise `UnknownMorphoMarket(id)`.
- `collateralPrice(id) = IOracle(mp.oracle).price()` (1e36 ölçek; 18→6 ondalıkta $P = P·1e24).
- `assetsIn` = MorphoBalancesLib.expectedSupplyAssets(adaptör); `availableLiquidity = totalSupplyAssets - totalBorrowAssets`;
  `utilizationBps = totalBorrow·10_000/totalSupply` (arz 0 ise 0). Faiz tahakkuku için `expectedMarketBalances` kullan.
- `supply(id, a)`: kasadan transferFrom, `morpho.supply(mp, a, 0, address(this), "")`, olay `Supplied`.
- `withdraw(id, a)`: w = min(a, assetsIn, availableLiquidity); w = 0 → 0 döner; w = assetsIn ise payla (shares) çek (toz kalmasın);
  alıcı kasa; olay `Withdrawn(id, a, w)`.
- Fuji piyasaları (K10): ortak USDC, 3 teminat (düşük/orta/yüksek risk mock token), her biri kendi MockOracle'ı, IRM `address(0)`
  (faizsiz, tam sayılar) ya da AdaptiveCurveIrm, LLTV 0.86. Kurulum deseni: `contracts/script/DeployCChain.s.sol`.
- İlişkili: K03, K05, K06, K10
- Son güncelleyen: şef

## K05 · Risk ve dinamik limit formülü
Özet: stressLoss = shock + penalty·util; stressCap = budget/stressLoss; efektif tavan = min(politika tavanı, stres tavanı); portföy stres kaybı ≤ bütçe.
- Dosyalar: `IRiskEngine.sol` (şef), `RiskEngine.sol` (G1-02). Kurucu (registry, adapter). Yalnız view.
- `stressLossBps(m) = min(10_000, shockBps + liquidityPenaltyBps · utilizationBps / 10_000)`  (oynaklık + çıkış riski)
- `stressCapBps(m) = stressLoss == 0 ? 10_000 : min(10_000, stressBudgetBps · 10_000 / stressLoss)` (aşağı yuvarla)
- `effectiveCapBps(m) = (approved && !paused) ? min(capBps, stressCapBps) : 0`
- `stressLossAfter(m, x) = Σ_j (assetsIn(j) + (j == m ? x : 0)) · stressLossBps(j) / 10_000` (j ∈ marketIds; m listede yoksa x·loss(m) eklenir)
- Örnek (bütçe 300 bps): düşük 5000/500/1000 → util 0: kayıp 500, stres tavanı 6000, efektif 5000; util %80: 1300 → 2307.
  Orta 3000/1500/2000 → util 0: 2000; util %50: kayıp 2500 → 1200. Yüksek 1500/3000/3000 → util 0: 1000.
- Neden: tavanlar canlı kullanım oranıyla daralır (Cervile fikri); kasa tahsis anındaki durumu kullanır.
- İlişkili: K02, K04, K08
- Son güncelleyen: şef

## K06 · Devre kesici
Özet: CircuitBreaker.poke(m) herkese açık; fiyat ≥ eşik kadar düştüyse ya da kullanım ≥ eşikse piyasayı durdurur ve likidite kadarını rezerve çeker.
- Dosyalar: `ICircuitBreaker.sol` (şef), `CircuitBreaker.sol` (G1-03). Kurucu (registry, adapter, vault).
- `arm(m)`: yalnız policy admin (`NotPolicyAdmin`), piyasa onaylı (`MarketNotApproved`); refPrice = collateralPrice; olay `Armed`.
- `check(m)`: PriceDrop: refPrice > 0 ve `price·10_000 ≤ refPrice·(10_000 - priceDropTripBps)`; yoksa Utilization: `util ≥ utilizationTripBps`;
  yoksa None. PriceDrop önceliklidir.
- `poke(m)`: (a) durdurulmamış ve check ≠ None → `registry.pauseMarket(m, cause)`, `Tripped(m, cause, price, refPrice, util, caller)`,
  `vault.breakerWithdraw(m)`, `ExitProgress(m, w, s)`, döner (cause, w, s). (b) zaten durdurulmuş ve assetsIn > 0 → yalnız çekim +
  `ExitProgress`, döner (None, w, s). (c) aksi halde durum değişmez, OLAY YOK, döner (None, 0, 0).
- Kısmi çekimde kalan (`shortfall`) hem `ExitProgress`'te hem kasanın `AuditMove(CircuitBreaker)` olayında yazılır; sonraki poke kalanı dener.
- Yeniden açma: admin `unpauseMarket` + `arm` (katman 2'de passkey onayı).
- Katman 2 eki (K11, G2-02, `ICircuitBreakerSentinel`): `sentinel` rolü + `sentinelTrip(m)` = koşulsuz poke, cause `AiSignal`;
  `check` asla AiSignal döndürmez. G1-03 bu bloğa dokunmaz; poke davranışı değişmez.
- İlişkili: K02, K03, K04, K07, K11
- Son güncelleyen: şef

## K07 · Olaylar ve denetim kaydı
Özet: Para hareketi = tek olay AuditMove(MoveReason, marketId, actor, requested, moved, shortfall, idleAfter); politika = PolicyChanged(PolicyField, key, eski, yeni, by).
- `IProofVault.AuditMove`: MoveReason {UserDeposit, UserWithdraw, WithdrawQueuePull, Allocate, Deallocate, CircuitBreaker}; marketId 0 =
  yalnız rezerv. OZ `Deposit/Withdraw` olayları da yayılır.
- `IPolicyRegistry.PolicyChanged`: PolicyField {MinReserveBps, StressBudgetBps, PriceDropTripBps, UtilizationTripBps, Allocator, Breaker,
  RiskEngine, PolicyAdmin, AssetApproval, MarketApproval, MarketCapBps, MarketShockBps, MarketLiquidityPenaltyBps, MarketPause}.
  key: global 0, piyasa id, varlık `bytes32(uint256(uint160(token)))`. Değer: bps, bool 0/1, adres uint160. `setPolicy` yalnız değişen
  alanlar için, struct sırasıyla birer olay. `setMarketRisk` önce shock sonra penalty.
- Diğer: `MarketPaused(m, cause, by)`, `MarketUnpaused(m, by)`, `PolicyAdminTransferStarted`, adaptör `VaultSet/Supplied/Withdrawn`,
  kesici `Armed/Tripped/ExitProgress`.
- Katman 2 (K11): `JevDecision(m, modelId, confidenceBps, summaryHash, action, executed, reason)` her Jev kararında; ayar olayları
  `AnalystSet`, `MinConfidenceSet` (JevSentinel), `SentinelSet` (kesici). PolicyField'e eklenmedi (registry değişmez).
- Frontend denetim akışı bu olaylardan okunur (K08).
- İlişkili: K02, K03, K06, K08, K11
- Son güncelleyen: şef

## K08 · Frontend sözleşmesi
Özet: Frontend yalnız ProofVaultLens (vaultView, marketView, allMarkets), ERC-4626 deposit/withdraw ve olay günlüğünü kullanır.
- Dosyalar: `IProofVaultLens.sol` (şef, struct'lar), `ProofVaultLens.sol` (G1-04), `web/` (G1B-02).
- `vaultView()`: totalAssets, totalSupply, idle, reserveBps (= idle·1e4/TA, TA 0 ise 0), minReserveBps, stressBudgetBps,
  portfolioStressBps (= risk.stressLossAfter(0,0)·1e4/TA, TA 0 ise 0).
- `marketView(m)`: approved, paused, allocated, policyCapBps, stressLossBps, stressCapBps, effectiveCapBps, utilizationBps,
  availableLiquidity, price, refPrice, wouldTrip. `allMarkets()`: marketIds sırasıyla.
- Ekranlar: Politika (admin), Kasa (yatır/çek), Piyasalar (tavan çubukları: politika vs stres), Denetim (AuditMove/PolicyChanged akışı,
  sebep kodu Türkçe/İngilizce etiket), "Poke" düğmesi (herkes).
- Adresler `contracts/deployments/43113.json`'dan (K10). Tutarlar 6 ondalık.
- İlişkili: K05, K07, K10
- Son güncelleyen: şef

## K09 · Test ve komutlar
Özet: Bütün testler şefin; `contracts/test/proofvault/K0_*` ve `K1_*`; forge (Windows tam yol), ağsız; ajan testi değiştirmez.
- Forge: `C:/Users/Serdar Arif/.foundry/bin/forge.exe` (PATH'te `forge`). Hepsi `contracts/` içinden.
- K0 + K1 tek kit kapısı (n=0): `forge test --no-match-path "test/proofvault/K2_*"` (K0, K1, entegrasyon ve eski testler).
  Eski ürün: `forge test --no-match-path "test/proofvault/*"` yeşil kalmalı (LienLink, NavGuardOracle).
- Katman 2 testleri `K2_*` önceden yazıldı (Jev, K11): kit 0-1 kapıları bunları `--no-match-path` ile dışlar, kit 2 kapısı kapsar.
  Python keeper testi: `python -I -B -m unittest discover -s keeper/tests -v` (depo kökünden, ağsız).
- Kart testi: kartın `testler` komutu (`--match-contract K0_PolicyRegistryTest` vb.).
- Kart bağımsızlığı: kasa/risk/kesici/lens testleri `test/proofvault/mocks/` ile koşar; gerçek yığın yalnız
  `K1_ProofVaultIntegration.t.sol`'da (kapı testi, kart sahibi yok; kırmızıysa şef düzeltir ya da kart açar).
- Morpho `deployCode("Morpho.sol:Morpho")` ister: `foundry.toml` `fs_permissions`'ta `./out` okuma izni var.
- Kurallar: test dosyaları kimsenin `sahip_dosyalar`'ında değil; `vm.expectRevert()` çıplak kullanılmaz (iskelet NotImplemented ile
  yanlışlıkla yeşil olmasın).
- İlişkili: K02, K03, K10, K11
- Son güncelleyen: şef

## K10 · Deploy ve demo akışı
Özet: Fuji: DeployProofVault.s.sol (Morpho + 3 piyasa + MockOracle'lar + kasa yığını) → deployments/43113.json; 2,5 dk video senaryosu.
- Sıra: Morpho (deployCode) → enableIrm/enableLltv → 3 teminat + 3 MockOracle + 3 createMarket → PolicyRegistry(admin) →
  MorphoMarketAdapter → ProofVault → adapter.setVault → RiskEngine → CircuitBreaker → ProofVaultLens → registry ayarları (K05 örnek
  değerleri, rezerv %20, bütçe 300, fiyat eşiği %20, kullanım %90) → arm ×3 → demo borçlusu/likidite (ayrı script adımı).
- USDC: hackathon Fuji USDC `0x4B0a…562a` (6 ondalık; `LOAN_TOKEN=0` → mock). Oracle: MockOracle (demo fiyat akışı, MOCK olarak
  README §13 ve hackathon.json `mocked`'a yazılır). Anahtar `.env`'den; deploy yalnız Serdar onayıyla.
- Video (2:30): 0:00 sorun (kurum USDC'si boşta, risk komitesi DeFi'ye güvenmiyor) · 0:20 politika ekranı: rezerv %20, tavanlar, stres
  bütçesi; admin kaydeder (PolicyChanged) · 0:45 kurum 1M yatırır; allocator düşük riske 400k (geçer), ortaya 100k (StressBudgetExceeded,
  revert sebebi ekranda) · 1:10 onaysız token piyasasına deneme → AssetNotApproved · 1:25 kullanım artar, orta piyasa tavan çubuğu
  2000→1200 daralır · 1:45 demo oracle fiyatı -%25; jüri "Poke"a basar; piyasa durur, 100k rezerve döner, 300k eksik olayda · 2:10
  denetim akışı + Snowtrace işlemleri · 2:25 slogan.
- İlişkili: K01, K04, K08, K09
- Son güncelleyen: şef

## K11 · Jev risk analisti (katman 2, tek yönlü kapı)
Özet: Jev (TypeSafe System One) piyasa başına Hold/Reduce/Exit + güven verir; JevSentinel kararı zincire yazar, yalnız Exit + güven ≥ eşik ise kesiciden durdur + rezerve çek.
- Dosyalar: `IJevSentinel.sol`, `ICircuitBreakerSentinel.sol` (şef); `JevSentinel.sol` + `CircuitBreaker.sol` sentinel bloğu (G2-02);
  `keeper/jev_keeper.py` (G2-03). Testler (sahipsiz): `contracts/test/proofvault/K2_JevSentinel.t.sol`, `keeper/tests/test_jev_keeper.py`.
- Roller: `analyst` = Jev keeper adresi (policy admin atar, 0 = Jev kapalı). JevSentinel kesicinin `sentinel`'i (policy admin atar).
  `minConfidenceBps` (policy admin; başlangıç 10_000; > 10_000 `InvalidBps`).
- `submitDecision(m, action, confidenceBps, modelId, summaryHash)`, yalnız analyst. Sıra: NotAnalyst → InvalidBps → MarketNotApproved.
  Hold → kayıt (HoldAction). Güven < eşik → kayıt (BelowConfidence, advisory). Reduce → kayıt (ReduceAdvisory). Exit ≥ eşik →
  `cb.sentinelTrip(m)`: AiSignal → Exited; çekim/eksik > 0 → ExitRetried; boş → NothingToDo (executed false). Her çağrı: decisionCount++,
  `lastDecision[m]` (JevRecord + timestamp), tek `JevDecision` (kesici olaylarından sonra).
- `sentinelTrip(m)`, yalnız sentinel (`NotSentinel`): poke'un üç dalı, koşul denetimi yok; Tripped'de caller = JevSentinel.
- Tek yönlü kapı kanıtı (yetki yapısı): JevSentinel'in tek dış yazma çağrısı `sentinelTrip`; kesicinin tek gücü `pauseMarket` +
  `breakerWithdraw` (para yalnız Morpho → kasa rezervi). Jev tarafında YOK: allocate/deallocate (NotAllocator), deposit/mint, transfer/
  approve, unpauseMarket ve her politika ayarı (NotPolicyAdmin), kendi eşiği/analyst/sentinel ayarı, `arm`. Test bunu çağrıyla ve
  bytecode'da seçici aramayla doğrular.
- Reduce neden advisory: kısmi çekim kesicide yok; eklemek kasaya yeni para yolu demek. Allocator olaya bakıp `deallocate` edebilir.
- Yedek: Jev yok/yanıtsız → kural aynen: `poke` herkese açık, Jev'den bağımsız (analyst 0 ya da sentinel 0 olsa da). Keeper Jev başarısızsa
  `lens.marketView(m).wouldTrip` true ise `poke`; Jev yanıt verse de wouldTrip true ise önce `poke`, sonra kararı yazar.
- Keeper akışı (G2-03): her piyasa → `marketView` → `jev.py raw` (choice {Hold, Reduce, Exit}; `answers.risk.choice/confidence`, `model`)
  → güven·10_000 aşağı yuvarla → özet metni (durum + yanıt) `keeper/kararlar/<zaman>-<m>.json`, summaryHash = keccak256(metin UTF-8)
  → `cast send submitDecision`. modelId = bytes32 metin ("jev-latest"). Anahtar `.env`'den; yazdırılmaz, hata metinlerinde maskelenir.
  Varsayılan kuru koşu (yalnız plan yazdırır); `--send` ile gönderir (yalnız Serdar).
- Olaylar: `JevDecision(m, modelId, confidenceBps, summaryHash, action, executed, reason)`, `AnalystSet`, `MinConfidenceSet`,
  `SentinelSet`; Exit'te ayrıca registry `MarketPaused(m, AiSignal, cb)`, kesici `Tripped/ExitProgress`, kasa `AuditMove(CircuitBreaker)`.
- Demo (K10'a eklenir, kart değil): eşik %70; Jev "Exit 0.81" → piyasa durur, JevDecision + denetim akışında model/güven/hash görünür.
- İlişkili: K01, K02, K06, K07, K08
- Son güncelleyen: şef

## F1 · Float402 hazinesi (ajan bütçesi, makbuz ödemesi, Harcama Kapısı, Fiyat Kapısı)
- Şartname: `contracts/src/float402/IFloat402Treasury.sol` NatSpec (redeem kontrol sırası dahil). Testler `contracts/test/float402/F1_Treasury.t.sol`.
- x402 `batch-settlement` şemasının zincir üstü kredi destekli bağlaması: güven çapası aracı değil, kurallı hazine.
- Para: nakit çekmecesi (floatTarget = aktif günlük limitlerin toplamı) + ProofVault payı (sweep/refill, operatör).
- Hız aşımı geri dönmez: ajan frenlenir, ödeme yapılmaz, makbuz geçerli kalır (sahip inceleyip freni çözer).
- Mimari: `../hazirlik/FLOAT402-MIMARI.md` (repo dışı, şef notu).
- Son güncelleyen: şef 6

## F2 · Float402 alacak (ERC-721) ve ödeme kanıtlı puan
- Şartname: kart F-02 + `contracts/test/float402/F2_Credit.t.sol`. Hazine `Float402Receivables`'ı kurucuda kendisi kurar (`receivables()`).
- Vadeli satıcının bozdurduğu makbuz → alacak jetonu; `encumbered` nakdi ayırır; %10 tutma payı = itiraz tavanı + LP ilk zarar
  (ayrı satıcı teminatı yok). Kapanış parayı jetonun sahibine öder.
- Puan yalnız hazineden, gerçek ERC-8004 Fuji Reputation `0x8004B663…8713`'e: kapanışta +, itirazda −.
- Son güncelleyen: şef 8

## F3 · Float402 alacak havuzu (ERC-4626 LP, iskonto, tutma payı, zaman kilidi)
- Şartname: kart F-03 + `contracts/src/float402/IFloat402ReceivablePool.sol` NatSpec + `contracts/test/float402/F3_Pool.t.sol`; sonra K-01
  (likidite kasanın gerçekten verebildiğiyle sınırlı), K-02 (`K3_Collateral.t.sol`: NAV oransal değer düşürme, `treasuryCoverage`), K-04
  (`K5_Timelock.t.sol`: sahip OZ `TimelockController`, havuza `transferOwnership`).
- LP USDC yatırır (`f402LP`). `sell` yalnız hazinenin bastığı alacağı alır; avans = entitled − iskonto, entitled = tutar − tutma payı (itiraz
  tavanı, LP'nin önündeki ilk zarar); iskonto = (`baseRateBps` 800 + risk primi) × gün / 365, gün yukarı yuvarlanır; risk primi = geçmiş
  terimi (500 − 50 × kapanış, 10 kapanışta 0) + itiraz terimi (2.000 × itiraz / toplam), bps.
- Sınırlar: `MAX_OPEN` 50, `maxTenorDays` 90, hazine başına `maxExposure`, `TreasuryUnderwater`; bekleyen satıcı iadesi ne NAV'a ne likiditeye
  sayılır. Boştaki nakit ProofVault'ta (`parkIdle`/`unpark` operatör, gecikmesiz); diğer tüm sahip işleri gecikmeli (demo 120 sn, üretim 2 gün).
- Son güncelleyen: F-09

## F4 · PasskeyApprover (CFO passkey hazineyi yönetir)
- Şartname: kart F-05 + `contracts/src/float402/IPasskeyApprover.sol` NatSpec + `contracts/test/float402/F5_PasskeyApprover.t.sol`.
- Hazinenin sahibi bu sözleşme; yönetim çağrısı yalnız WebAuthn P-256 imzasıyla, işlemi herkes gönderir. Kontrol sırası: süre → hedef → imza.
- Kararlar (şef 8 onayı): UP+UV zorunlu (web `userVerification: "required"`), `InvalidKey`, `actionHash` görünümü. Fuji'de 0x100
  ön derlemesi var; forge'da yok → testler OZ P256 yedeğiyle (~380k gaz/execute).
- Son güncelleyen: şef 8

## F5 · Float402 x402 bağlaması (TypeScript)
- Şartname: kart F-04 + `x402/test/float402.test.ts`. Biçim x402 v2 (PAYMENT-REQUIRED / PAYMENT-SIGNATURE / PAYMENT-RESPONSE, base64 JSON).
- Şema `float402`; makbuz özeti F1 ile aynı (ortak test vektörü). Teslim kanıtı: istek/yanıt özet zinciri.
- Son güncelleyen: şef 6

## F6 · x402 satıcı vekili (OpenAI uyumlu API'nin önünde)
- Şartname: kart F-06 (A) + `x402/test/proxy.test.ts`; kod `x402/src/proxy.ts`, `x402/bin/vendor-proxy.ts` (ortam değişkenleri `PROXY_*`).
- Yalnız `POST /v1/chat/completions`. Ödeme başlığı yoksa 402 (`PAYMENT-REQUIRED`); ajan başına tek istek sırası; `verifyPayment` zincirde
  `available(agent, vendor)` okur, yetmezse 402 `insufficient_available` (ajan frenliyse `agent_braked`). Hizmetten önce ücret sayılmaz.
- Üst API 2xx ise ücret sayılır; değilse 502, ücret yok. İstek yolu hiç işlem göndermez; `redeemDue` tek uçuşlu, kanal başına en çok bir
  işlem, eşik N makbuz ya da T saniye; yalnız son birikimli makbuz bozdurulur.
- Boundless x402 almıyor → 402'yi bizim vekil döndürür. Demoda üst API sabit cevaplı taslak (F-08 sürücüsü; `mocked` listesinde).
- Son güncelleyen: F-09

## F7 · Keeper ve Jev (bakım, danışmanlı fren)
- Şartname: kart F-06 (B) + K-02b + K-05b (+ F-10: BrakeCause 4); kod `keeper/float402_keeper.py`, testler `keeper/tests/test_float402.py`.
- Sıra: fren (kural VE Jev evet derse) → `rebalance` (`rebalanceNeeded() > 0` ise, %110 kuralı) → vadesi gelen alacakları en eskiden `settle` →
  çekmeceyi bantta tut (`refill`, ya da kurala göre boyutlu `sweep`; güvenli tutar 0 ise atla).
- Spike kuralı: saatlik kovanın ≥ %20'si kullanılmış VE bu kullanım günlük kovadan kullanılanın ≥ %80'i (`hourlyAvailable`/`dailyAvailable`,
  UTC saati yok). Kural tek başına frenlemez, Jev tek başına frenletemez; sert durdurucu sözleşmedeki saatlik kova. Varsayılan kuru çalıştırma.
- Son güncelleyen: F-09

## F8 · Web paneli (landing + /panel)
- Şartname: kart F-07 + `hazirlik/tasarim/TASARIM-v2.md`; kod `web/src/app/(float402)/`, `web/src/lib/float402/`; testler `cd web && npm test`.
- Rotalar: `/` landing, `/panel` hazine ve teminat, `/panel/payments` ödeme akışı + hız sayacı + fren, `/panel/vendor` toplu tahsil + alacak +
  havuz + zaman kilidi + ERC-8004, `/panel/cost` neden Avalanche (`cost.ts` `MEASURED`, kaynaklı), `/panel/passkey` k-of-M onaylar.
- Her sayı Fuji okumasından; adres yoksa "Not deployed yet". Mock yalnız `npm run dev` + `?mock=1`, etiketli; üretim derlemesinde yok
  (`npm run check:no-mock`). Video sahne anahtarları `data-beat-key`: hero, treasury-money, agents, receipt-stream, speed-meter, brake,
  passkey, redeem-batch, receivable, reputation, cost.
- Son güncelleyen: F-09
