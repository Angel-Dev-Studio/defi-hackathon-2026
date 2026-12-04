# ProofVault Jev keeper

Keeper tek çalıştırmada Lens'ten `allMarkets()` ile piyasa görünümlerini okur ve her piyasa için Jev'e Hold, Reduce veya Exit sorar. Lens devre kesici koşulunun sağlandığını bildirirse önce `poke` planlanır. Jev yanıtı geçerliyse ardından `submitDecision` planlanır. Jev yanıtı kullanılamazsa devre kesici koşulu kendi başına geçerlidir.

## Kurulum

Python 3.8 veya üzeri, PATH üzerinde Foundry `cast` ve Jev için erişilebilir bir `jev.py` kullanılır. Depo kökündeki yerel `.env` dosyasında aşağıdaki değerler kullanılır.

| Değişken | Değer |
| --- | --- |
| `RPC_URL` | Dağıtımın RPC adresi. |
| `LENS` | ProofVaultLens sözleşme adresi. |
| `BREAKER` | `poke` gönderilirken kullanılan CircuitBreaker adresi. |
| `JEV_SENTINEL` | Jev kararı gönderilirken kullanılan JevSentinel adresi. |
| `JEV_PY` | TypeSafe aracındaki `jev.py` dosyasının yolu. Boşsa devre kesici kuralı tek başına çalışır. |
| `TYPESAFE_API_KEY` | Jev erişim anahtarı. Çalıştıran sürecin ortamından da alınabilir. |
| `PRIVATE_KEY` | Yalnız gönderim için Fuji imzalayıcısının özel anahtarı. Jev kararı için bu adresin Sentinel'da `analyst` olarak atanmış olması gerekir. |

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
