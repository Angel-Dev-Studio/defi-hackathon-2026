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
