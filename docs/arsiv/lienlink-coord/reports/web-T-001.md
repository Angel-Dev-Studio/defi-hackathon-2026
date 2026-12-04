### RAPOR web T-001 2026-12-04 12:53:59 +03:00

durum: BLOCKED
branch@commit: doğrulanmadı; görev kartı gereği doğrudan git komutu çalıştırılmadı, commit/push yapılmadı.
yapılan:
1. Next.js 15 App Router + TypeScript + viem ile koyu lacivert, iki zincirli salt okunur LienLink ekranı oluşturuldu. Cüzdan, işlem gönderimi veya yayın eklenmedi. Test token açıklaması ve GitHub/ICM bağlantıları görünür.
2. L1 blok/escrow/bond arzı, Fuji oracle/receipt/Morpho okumaları ayrı kancalara bağlandı. Eksik adres, bağlantı hatası ve yükleme durumları ayrıldı. RPC zincir kimliği kontrol ediliyor; hata alan değer temizleniyor. Okumalar tamamlandıktan 4 saniye sonra yenileniyor; üst üste istek birikmiyor. Oracle durumları, fiyat, tazelik, eşik, gecikme, bekleyen NAV, yüzde değişim ve onay sayacı işlendi. Büyük tutarlar bigint ile biçimleniyor.
3. Mobil ve 1280×720 için CSS düzenleri, kurulum belgesi, bağımlılık kilidi ve sayı/sayaç testleri eklendi. Mevcut ABI ve deployments.json dosyaları değiştirilmedi.

kontroller:
- `cd web; npm install --cache .npm-cache --logs-dir .npm-cache/_logs` → çıkış 0. Next.js 15.5.29, React 19.3.1, viem 2.58.10 kuruldu. Önbellek ve loglar izinli web/ altında tutuldu.
- `npm run build` → çıkış 1; ortam alt süreç açmayı reddetti. Son komutun çıktı sonu:
  ```text
  > lienlink-web@0.1.0 build
  > next build
     ▲ Next.js 15.5.29
     Creating an optimized production build ...
  > Build error occurred
  [Error: spawn EPERM] { errno: -4048, code: 'EPERM', syscall: 'spawn' }
  ```
  Geçici iş parçacığı denemesinde `Compiled successfully in 6.7s`, lint/tip aşaması ve sayfa verisi toplama görüldü; statik sayfa üretimi `DataCloneError: ()=>null could not be cloned` ile durdu. Bu deneysel ayarlar geri alındı; son next.config.ts yalnız poweredByHeader ayarını içeriyor. Üretim derlemesi GEÇTİ denmiyor.
- `npm run lint` → çıkış 0, uyarı/hata yok:
  ```text
  > lienlink-web@0.1.0 lint
  > eslint . --max-warnings=0
  ```
- `npx --no-install tsc --noEmit` → çıkış 0, çıktı yok; temiz tip denetimi.
- `npm test` → çıkış 0:
  ```text
  ✔ formats token and NAV scales without losing large integer precision
  ✔ handles empty markets and signed NAV changes
  ✔ countdowns stop at zero
  ℹ tests 3
  ℹ pass 3
  ℹ fail 0
  ```
  Testler 18/8/6 basamak, büyük tamsayı hassasiyeti, boş piyasa, pozitif/negatif NAV değişimi ve süresi dolan sayaçları kapsıyor. Alt süreç engeli nedeniyle Node test koşucusunda `--test-isolation=none` kullanılıyor.
- `npm run start -- --port 3101` → üretim çıktısı bulunamadığı için başarısız; üretim sunucusu doğrulanamadı.
- Alternatif çalışma kontrolü: Next'in yerel geliştirme sunucusu aynı süreçte `node -e "require('next/dist/server/lib/start-server').startServer({dir:process.cwd(),isDev:true,port:3101,hostname:'127.0.0.1'})"` ile başlatıldı. Node fetch ile `/` istendi; sonuç:
  ```text
  HTTP 200
  LienLink true
  Not deployed yet true
  RWA L1 (permissioned) true
  Avalanche C-Chain (Fuji) true
  tUSDC is a mock test token true
  ```
  Her iki zincirdeki tüm kontrat adreslerinin ve marketId'nin null olduğu dosyadan ayrıca doğrulandı. Sunucu logu: `Compiled / in 5.4s (1456 modules)` ve `GET / 200`. Yerel sunucu durduruldu.
- `npm audit --json --cache .npm-cache --logs-dir .npm-cache/_logs` → son denetimde toplam 0 açık raporlandı. İlk kurulum özeti 2 açık bildirmişti; sonraki audit sonucu farklıdır, ikisi birbirine karıştırılmadı.
- `node scripts/check-submission.mjs` → 15 sorun, 1 uyarı. Kök README'de 80 TODO, katılımcı bildirimi ve eksik bağlantılar; hackathon.json içinde eksik proje/track/bağlantı/AI bilgileri, örnek deploy/işlem kayıtları ve zincirde bulunamayan örnek adres bildirildi. Kart bu dosyalara yazmayı yasakladığından değiştirilmedi. Betik kendi git denetimini “Not a git repository; skipped git checks” şeklinde raporladı.
- Yarışma kuralları URL'si web aracı, Invoke-WebRequest ve curl ile okunmaya çalışıldı; erişim hatası alındı. Kuralların uzak güncel metni doğrulanamadı; yerel AGENTS.md esas alındı.
- Çalıştırılmayanlar: tarayıcıda görsel/etkileşim denetimi, gerçek adreslerle canlı kontrat okumaları, Vercel yayını. Mobil ve 1280×720 görünümü için CSS yazıldı; ekran görüntüsüyle doğrulanmadı. HTTP testi istemci tarafındaki tüm okumaların çalıştığı anlamına gelmez.

dosyalar:
- `web/package.json`, `web/package-lock.json`
- `web/tsconfig.json`, `web/next-env.d.ts`, `web/next.config.ts`
- `web/eslint.config.mjs`, `web/.gitignore`, `web/README.md`
- `web/src/app/layout.tsx`, `web/src/app/page.tsx`, `web/src/app/globals.css`
- `web/src/lib/use-polling.ts`, `web/src/lib/use-chain-data.ts`
- `web/src/lib/format.ts`, `web/src/lib/format.test.ts`
- Bu rapor: `coord/reports/web-T-001.md`

istek: dağıtıcı, alt süreç açılabilen ortamda `cd web; npm install; npm run build; npm run lint; npm test` kabulünü ve ardından üretim HTTP kontrolünü tamamlamalı. Kök README/hackathon.json içindeki frontend, AI kullanımı ve mevcut çalışma durumu bilgilerini kendi yetkisiyle güncellemeli. Yayın veya merge yapılmadı.
engel: standart üretim derlemesinde `spawn EPERM`; üretim kabulü tamamlanamadı. Otomatik izin denetimi, yalnız bu görevde oluşturulan `web/node_modules`, `web/.next`, `web/.npm-cache` klasörlerine yönelik temizliği `blocked by policy` gerekçesiyle reddetti. Alternatif yolla silme denenmedi.
sıradaki ilk adım: dağıtıcı tarafından üretim derlemesini izinli ortamda çalıştırmak ve tarayıcıda 1280×720/mobil görünümünü doğrulamak.
varsayımlar: kartın İngilizce ürün metni ve koyu tema tarifi esas alındı. Boş adresler beklenen dağıtım öncesi durumdur; örnek bakiye veya NORMAL durumu üretilmedi. LLTV deployments.json içinden alınıyor. “Collateral receipts” LienReceiver toplam arzıdır; Morpho'ya yatırılmış teminat toplamı diye sunulmadı. Sayaçlar tarayıcı saatini kullanır; gerçek işlem uygunluğunun kaynağı kontrattır. Morpho değerleri market() depolama verisidir; istemcide faiz tahmini eklenmedi.
öneri: adresler dağıtıcı tarafından doldurulduğunda hatalı RPC, NORMAL→STALE ve FUSED onay sayacı için tarayıcı kabul kontrolü eklenmeli; blok canlılığıyla tek tek kontrat okumalarının başarısı ayrı değerlendirilmelidir.
Hatalarım: ilk kurulum çağrısının ara dönüşündeki süreç kimliği ilk okumada korunmadı; kurulum sürerken bağımlılıklar yok sanılarak erken kontrol yapıldı. Devam eden kurulumun logu ve başarılı ikinci kurulumla durum düzeltildi. Geçici workerThreads çözümü statik üretimde DataCloneError verdi; son ayarlarda bırakılmadı.
dersler: uzun araç komutlarında yalnız output değil session_id ve exit_code da korunmalı. Bu ortamda Next üretim derlemesi için alt süreç izni gerekli; geliştirme HTTP yanıtı üretim kabulünün yerine geçirilmemeli.
kopyalar silindi: 0 klasör, 0 GB. Temizlik otomatik izin denetimince reddedildi. Kalan oluşturulmuş klasörler ölçümü: node_modules 420829031 bayt; .next 139446357 bayt; .npm-cache 496491116 bayt; toplam 1056766504 bayt (0,984 GiB). Ayrı proje/worktree kopyası açılmadı. Oluşturulmuş klasörler .gitignore kapsamındadır.
Görünen: iki zincirli LienLink ekranı boş adreslerle HTTP 200 veriyor; dağıtım bekleme durumları ve mock token açıklaması mevcut.
Görünmeyen: salt okunur viem veri katmanı, RPC kimlik kontrolü, hassas sayı biçimleme ve temiz lint/tip/test sonuçları var; üretim derleme kabulü engelli.
