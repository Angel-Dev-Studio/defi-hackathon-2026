# ProofVault Jev keeper

Keeper tek çalıştırmada Lens'ten `allMarkets()` ile piyasa görünümlerini okur ve her piyasa için Jev'e Hold, Reduce veya Exit sorar. Lens devre kesici koşulunun sağlandığını bildirirse önce `poke` planlanır. Jev yanıtı geçerliyse ardından `submitDecision` planlanır. Jev yanıtı kullanılamazsa devre kesici koşulu kendi başına geçerlidir.

## Kurulum

Python 3.8 veya üzeri ve PATH üzerinde Foundry `cast` gerekir. Depo kökündeki yerel `.env` dosyasında aşağıdaki değerler kullanılır.

| Değişken | Değer |
| --- | --- |
| `RPC_URL` | Dağıtımın RPC adresi. |
| `LENS` | ProofVaultLens sözleşme adresi. |
| `BREAKER` | `poke` gönderilirken kullanılan CircuitBreaker adresi. |
| `JEV_SENTINEL` | Jev kararı gönderilirken kullanılan JevSentinel adresi. |
| `BOUNDLESS_API_KEY` | Boundless erişim anahtarı. Doluysa keeper Jev kararını Boundless üzerinden ister. |
| `BOUNDLESS_MODEL` | Boundless'ta kullanılacak model adı. Boundless anahtarı girildiğinde zorunludur. |
| `BOUNDLESS_BASE_URL` | OpenAI uyumlu API'nin taban adresi. Varsayılan `https://api.boundlessapi.com/v1` henüz doğrulanmadı. Gerekiyorsa hesabınız için verilen taban adresini kullanın. |
| `JEV_PY` | Yerel TypeSafe `jev.py` dosyasının yolu. Boundless anahtarı boşsa kullanılır. |
| `TYPESAFE_API_KEY` | Jev erişim anahtarı. Çalıştıran sürecin ortamından da alınabilir. |
| `PRIVATE_KEY` | Yalnız gönderim için Fuji imzalayıcısının özel anahtarı. Jev kararı için bu adresin Sentinel'da `analyst` olarak atanmış olması gerekir. |

Öncelik sırası Boundless, yerel `jev.py` ve yalnız devre kesici kuralıdır. Boundless seçiliyken yanıt alınamazsa veya yanıt geçersizse keeper devre kesici kuralıyla devam eder.

## Kuru koşu

Depo kökünden çalıştırın.

```powershell
python -B keeper/jev_keeper.py
```

Kuru koşu RPC ve Jev çağrıları yapar ve piyasa başına işlem planını gösterir. Karar dosyası ve zincir işlemi yalnız açıkça `--send` seçildiğinde oluşur.

## Gönderim

Serdar, Fuji RPC adresi, sözleşmeler ve imzalayıcı doğrulandıktan sonra açıkça gönderim seçebilir.

```powershell
python -B keeper/jev_keeper.py --send
```

`poke` gerekiyorsa keeper başarılı işlem makbuzunu bekler. Ardından Jev kararının piyasa durumu, seçimi, güveni ve modelini içeren özeti `keeper/kararlar/<zaman>-<piyasa>.json` dosyasına kaydeder. Zincire özetin UTF-8 metninden hesaplanan Keccak-256 özeti, model kimliği ve aşağı yuvarlanmış güven puanı gider. Reduce öneri olarak kaydedilir. Exit için güven eşiğini JevSentinel uygular.

- `.env` ve karar dosyalarını Git dışında tutun. Cast, imzalama anahtarını işlem argümanı olarak alır. Gönderimi güvenilir bir makineden çalıştırın.
- Zaman aşımı olursa aynı işlemi yeniden başlatmadan önce zincirdeki durumunu kontrol edin. Başarısız gönderimin yerel karar kaydı inceleme için kalabilir.

## Test

```powershell
python -I -B -m unittest discover -s keeper/tests
```

Testler için ağ, Cast veya Jev anahtarı gerekmez.

---

## Float402 hazine keeper'ı (`float402_keeper.py`)

Float402 keeper tek çalıştırmada hazine sözleşmesi üzerinde üç görevi sabit sırayla yürütür:

1. **Hız freni (`brake`):** Önce aktif ve henüz frenlenmemiş ajanların zincir üstü harcama hızını denetler. Yalnız kural tetiklendiğinde Jev'e danışır; Jev en az `%70` güvenle `Brake` derse ajanı frenler. Normal çalışmada hiçbir LLM çağrısı yapılmaz. Jev tek başına ya da kural tek başına keeper freni çektirmez (zincirdeki saatlik harcama kapısı zaten sert durdurucudur).
2. **Vadesi gelen alacaklar (`settle`):** `ReceivableCreated` ve `ReceivableSettled` olaylarından vadesi dolmuş (`dueAt <= block.timestamp`) ve kapatılmamış alacakları en eskiden (`(dueAt, id)`) başlayarak sırayla öder.
2b. **Teminat kuralı (K-02):** Her koşuda `rebalanceNeeded() > 0` ise izinsiz `rebalance()` önce (frenlerden sonra, `settle`'lerden önce) çağrılır. `sweep` tutarı, işlem sonrası durum `V·10000 ≥ CV·11000` (CV = max(0, encumbered − nakit)) kuralını bozmayacak şekilde, sözleşmeyle aynı tamsayı mantığıyla (alta yuvarlama, eşitlik serbest) kısılır; güvenli tutar 0 ise `sweep` gönderilmez, `sweep skipped` günlüğü yazılır.
3. **Nakit çekmecesi bandı (`refill` / `sweep`):** Alacak ödemeleri nakit çekmecesinden çıktığı için bakiyeleri `settle` işlemlerinden **sonra** yeniden okur. Nakit `floatTarget` altındaysa farkı (ProofVault `maxWithdraw(treasury)` sınırına kadar) kasadan çekmeceye doldurur (`refill`). Nakit `floatTarget + buffer` bandının üstündeyse fazlayı `floatTarget` düzeyine kadar kasaya yatırır (`sweep`).

### Hız kuralı (yalnız zincir görünümleriyle herkesçe doğrulanabilir)

Pasif ajanlar (`dailyLimit == 0` veya `hourlyLimit == 0`) atlanır. Aktif ajanlarda önce `near_limit`, değilse `spike` kontrol edilir:

- **Limide yakın (`near_limit`):** Saatlik kovanın kullanılan kısmı (`used_hour = hourlyLimit - hourlyAvailable`) saatlik limitin en az `%80`'ine ulaştıysa (`used_hour × 10_000 >= hourlyLimit × 8_000`).
- **Ani sıçrama (`spike`):** Saatlik kova limitin en az `%20`'si kadar boşaldıysa (`used_hour × 10_000 >= hourlyLimit × 2_000`) ve günlük kovanın boşalmasının en az `%80`'i saatlik kovadaki boşalmayla örtüşüyorsa (`used_hour × 10_000 >= used_day × 8_000`, `used_day = dailyLimit - dailyAvailable`); yani günlük tüketimin neredeyse tamamı yakın zamandaki bir patlamadan geliyor.

Kurallar K-05 jeton kovasını okur (`hourlyAvailable`, `dailyAvailable`); sabit saat/gün penceresi, UTC saati ya da "önceki saatlerin ortalaması" yoktur. Keeper tek koşuluk ve durumsuzdur (önceki koşunun okumasını saklamaz), bu yüzden kural tek okumayla çalışır: saatlik kova günlüğe göre çok daha hızlı dolar (saatte `hourlyLimit`), dolayısıyla günlük boşalmanın büyük kısmının saatlik kovada da görünmesi tüketimin yeni olduğunu gösterir. Sürekli ve eski harcama günlük kovada kalır, saatlik kova onu çabuk geri doldurur; bu yüzden oran düşer ve alarm vermez. Durum tutmak (iki koşu arasındaki düşüş hızı) daha kesin olurdu ama keeper'a kalıcı depo ekler; bu iş için gereksiz karmaşıklık sayıldı. Her iki kural da yalnız zincir görünümlerine dayanır, herkes doğrulayabilir.

Bilinen sınır: tek okumayla, bir ajanın günün ilk aktif saati de patlama gibi görünür; `spike` yalnızca danışmana sorar (kendi başına asla frenlemez), bedeli fazladan bir danışmadır. (Known limit: with a single reading, an agent's first active hour of the day also looks like a burst; spike only asks the advisor (it never brakes by itself), so the cost is an extra consultation.)

### Ortam değişkenleri ve roller

| Değişken | Değer |
| --- | --- |
| `RPC_URL` | Zorunlu. Hazine okuma, log tarama ve gönderim için RPC adresi. |
| `FLOAT402_TREASURY` | Zorunlu. Float402Treasury sözleşme adresi. |
| `FLOAT402_FROM_BLOCK` | Zorunlu. Hazine sözleşmesinin dağıtıldığı blok numarası (tek parçalı log taraması başlangıcı). |
| `FLOAT402_SWEEP_BUFFER_BPS` | İsteğe bağlı (varsayılan `1000` = `%10`). Nakit çekmecesi üst bant payı (`[target, target + buffer]`). |
| `FLOAT402_LOG_CHUNK` | İsteğe bağlı (varsayılan `100`). `cast logs --query-size` blok dilimi büyüklüğü. Genel Fuji RPC `eth_getLogs` aralığını 100 blokla sınırlar (-32602 "block range too large", 5 Ara ölçüldü); cast N için N bloklu kapalı aralık ister (0-99, 100-199...). |
| `FLOAT402_LOG_TIMEOUT` | İsteğe bağlı (varsayılan `600` saniye). Bütün parçalı log taramasının süresi (her 100 blok bir istek); tarama kısa kalsın diye `FLOAT402_FROM_BLOCK` hazinenin dağıtıldığı blok olmalı. cast `--json` hata verince hatayı stdout'a JSON olarak yazar; keeper artık bu metni gösterir ("çıkış kodu 1: ... block range too large ..."). |
| `BOUNDLESS_API_KEY` | İsteğe bağlı. Doluysa hız danışmanı Jev'i Boundless üzerinden çağırır (`BOUNDLESS_MODEL` gerekir). |
| `BOUNDLESS_MODEL` | Boundless model kimliği (`BOUNDLESS_API_KEY` varken zorunlu). |
| `BOUNDLESS_BASE_URL` | İsteğe bağlı (varsayılan `https://api.boundlessapi.com/v1`). |
| `JEV_PY` / `TYPESAFE_API_KEY` | İsteğe bağlı. Boundless anahtarı yokken yerel `jev.py` üzerinden hız danışmanı çağrısı. |
| `PRIVATE_KEY` | Yalnız `--send` için zorunlu. Hesabın hazinede `operator` (`refill`, `sweep`) ve `sentinel` (`brake`) rollerine sahip olması gerekir; `settle` herkese açıktır. |

### Kuru koşu ve gönderim

Varsayılan mod kuru koşudur; yalnız planlanan eylemleri yazdırır ve zincire hiçbir işlem göndermez:

```powershell
python -B keeper/float402_keeper.py
```

İşlemleri zincire göndermek için açıkça `--send` verilir:

```powershell
python -B keeper/float402_keeper.py --send
```
