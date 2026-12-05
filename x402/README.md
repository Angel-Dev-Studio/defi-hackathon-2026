# Float402 x402 paketi

`float402`, x402 v2'nin `batch-settlement` modelini zincir üstü krediyle uygular. Ajan her istek için biriken toplamı içeren bir EIP-712 makbuzu imzalar. Satıcı, makbuzu ve hazine sözleşmesinin kullanılabilir kredi tutarını doğruladıktan sonra hizmeti verir. Bozdurma sırasında son makbuz yeterlidir. Hazine, makbuzdaki toplam ile daha önce ödediği toplam arasındaki farkı öder.

## Ajan istemcisi

`Float402Client` örneğine ajan imzalama anahtarını ve tokenin en küçük birimiyle `maxAmountPerRequest` sınırını verin. `float402Fetch(client)`, standart `fetch` gibi çağrılır. İstemci Avalanche Fuji (`eip155:43113`) ve Avalanche C-Chain (`eip155:43114`) ağlarını destekler.

1. İlk istek 402 alırsa istemci `PAYMENT-REQUIRED` içindeki fiyatı, ağı ve şemayı kontrol eder.
2. İstemci makbuzu imzalar ve aynı isteği `PAYMENT-SIGNATURE` ile bir kez daha gönderir. Yalnız `PAYMENT-RESPONSE` başlığında `success: true` gelen yanıtlar tahsil edilmiş sayılır ve gövde özeti kanala işlenir; 402, 502, 500 ya da eksik/başarısız başlıklarda istemci makbuzu son imzadan önceki hâline geri alır (`rollback`).
3. Başarılı tahsilde yanıtın gövde özeti sonraki makbuza girer. Satıcının `PAYMENT-RESPONSE` başlığı tahsil edilen tutarı ve biriken toplamı içerir. Bozdurma daha sonra yapılacağı için `transaction` alanı boştur.

Üç ödeme başlığı, UTF-8 JSON'un Base64 kodlamasını taşır. Tutar ve makbuzun son geçerlilik zamanı ondalık dize olarak gider. İmzalanan istek zinciri şu şekilde hesaplanır.

```text
requestDigest  = keccak256(UTF8(UPPERCASE_METHOD + " " + pathname + search))
responseDigest = keccak256(responseBodyBytes)
requestHash    = keccak256(previousRequestHash || requestDigest || previousResponseDigest)
```

İlk istekte iki önceki özet de sıfırdır. Her yeni makbuz, bir önceki yanıtın alındığına dair kanıt içerir. `pay` ve `onResponse` doğrudan çağrıldığında aynı satıcı için bu adımları sırayla tamamlayın. `float402Fetch` bu sırayı aynı istemciyi kullanan çağrılarda korur.

## Satıcı sunucusu

Aşağıdaki örnekte `publicClient` ilan edilen hazinenin ağına bağlı bir viem istemcisidir. `serve` satıcının mevcut servis işleyicisidir.

```ts
import { createServer } from "node:http";
import { parseAbi } from "viem";
import type { PublicClient } from "viem";
import { buildPaymentRequired, createFloat402Handler } from "./src/index.ts";
import type { ChannelState, HandlerOptions, PaymentRequiredOptions } from "./src/index.ts";

const treasuryViews = parseAbi([
  "function available(address agent, address vendor) view returns (uint256)",
  "function paidCumulative(address agent, address vendor) view returns (uint256)",
]);

export function vendorServer(
  config: Omit<PaymentRequiredOptions, "url">,
  publicClient: PublicClient,
  serve: HandlerOptions["serve"],
) {
  const channels = new Map<string, ChannelState>();
  const handler = createFloat402Handler({
    paymentRequired: (url) => buildPaymentRequired({ ...config, url }),
    deps: {
      readAvailable: (agent, vendor) => publicClient.readContract({
        address: config.treasury, abi: treasuryViews, functionName: "available", args: [agent, vendor],
      }),
      readPaid: (agent, vendor) => publicClient.readContract({
        address: config.treasury, abi: treasuryViews, functionName: "paidCumulative", args: [agent, vendor],
      }),
    },
    channels,
    serve,
  });
  return { server: createServer(handler), channels };
}
```

Dönen `server` üzerinde `listen` çağırın. Satıcı, geçerli bir makbuzla ürettiği yanıtın özetini kanala yazar. Hizmet üretilemediğinde `serve` hata fırlatabilir. İşleyici bu durumda 500 döndürür ve kanalı ilerletmez.

## Makbuz bozdurma

1. Düzenli aralıklarla her kanalın `latest` makbuzunu ve hazinenin `paidCumulative(agent, vendor)` tutarını okuyun. `shouldRedeem` ile tutar ve bekleme süresi eşiklerini uygulayın. Süre eşiğini makbuzun son geçerlilik zamanından önce işlem onayına pay bırakarak seçin.
2. Koşul sağlandığında `redeemCalldata(latest.receipt, latest.signature)` ile işlem verisini üretin ve satıcı veya aracı cüzdanından aynı hazine sözleşmesinin `redeem` fonksiyonuna gönderin.
3. İşlem onaylanınca zincirdeki toplamı yeniden okuyun. Güncel kanalın tamamı ödendiyse `firstUnredeemedAt` alanını sıfırlayın. Arada yeni makbuz geldiyse onu ve bekleme süresini koruyun. Kanalın biriken toplamı ve hash zinciri bozdurma sonrasında da devam eder.

Örnekteki kanal haritası bellektedir. Yeniden başlatmadan sonra aynı kanalları sürdürmek için son makbuzu, biriken toplamı ve iki özeti kalıcı olarak saklayın.

## Satıcı vekili

Boundless gibi OpenAI uyumlu LLM uç noktaları doğrudan x402 kabul etmez. Satıcı vekili (`createVendorProxy` ve `bin/vendor-proxy.ts`), `POST /v1/chat/completions` önüne geçerek istek başına Float402 makbuzu karşılığında bu hizmeti satar:

- Ödeme başlığı yoksa `402` ve `PAYMENT-REQUIRED` döner; geçerli makbuzda gövdeyi bayt bayt kendi `PROXY_UPSTREAM_API_KEY` anahtarımızla üst sunucuya iletir (ajanın `Authorization` ve `PAYMENT-SIGNATURE` başlıkları asla dışarı çıkmaz).
- **Tahsil kuralı:** İstek yalnız üst sunucu `2xx` yanıt döndüğünde ücretlendirilir (`PAYMENT-RESPONSE` içinde `success: true`). Üst sunucu `5xx`/hata/zaman aşımı döndürdüğünde vekil `502` (`PAYMENT-RESPONSE` içinde `success: false, errorReason: "upstream_error"`) döner, kanala dokunmaz ve ajan istemcisi makbuzunu geri alır. Frenlenmiş ajanlar `insufficient_available` yerine `agent_braked` nedeni alır.
- **Toplu bozdurma döngüsü (`redeemDue`):** İstek yolu zincire asla işlem göndermez; yalnız `available`, `paidCumulative` ve `brakeCause` görünümlerini okur. Ayrı döngü her `PROXY_REDEEM_POLL_SECONDS` saniyede kanal başına biriken makbuzları kontrol eder; bozdurulmamış tutar `PROXY_REDEEM_EVERY × PROXY_PRICE` sınırına ulaştığında veya en eski bozdurulmamış makbuz `PROXY_REDEEM_MAX_AGE_SECONDS` süresini doldurduğunda yalnız son makbuzu tek işlemle zincire gönderir (tek uçuş / single-flight). Harcama kapısı `0` öderse veya işlem hata verirse vekil hata fırlatmaz, sonucu kaydeder ve o kanal için `PROXY_REDEEM_MAX_AGE_SECONDS` kadar geri çekilir (back-off).
- **Oturum rezervasyonu (F-27, isteğe bağlı, hazine v3):** `PROXY_RESERVATION_AMOUNT` ayarlıysa `402` yanıtı `accepts[0].extra.reservation = { amount, ttlSeconds }` ile bir tutma (hold) ister. Ajan istemcisi (`maxReservation` sınırı içinde) makbuzla birlikte EIP-712 `Reservation{agent, vendor, amount, expiry, nonce}` imzalar (`payload.reservation`; makbuzla aynı alan adı, özet `Float402Treasury.hashReservation` ile aynı, ortak vektör `contracts/test/float402/K11_ReservationVector.t.sol`). Zincirde canlı tutması olmayan bir ajan için vekil rezervasyonu zincir dışında denetler, `reserve()` gönderir ve işlem onaylanmadan üst sunucuyu ÇAĞIRMAZ (`PAYMENT-RESPONSE.extra.reservationTransaction`); sonraki çağrılar canlı tutmayı kullanır. Rezervasyon yoksa `reservation_required`, geçersizse `invalid_reservation`, hazine reddederse `reservation_failed` ile `402`. Bozdurma önce tutmadan çeker (`ReservationUsed`); vekil tutmayı süresi dolmadan (`expiry - 60 s`) bozdurur. `endSession(agent)` kalan makbuzları bozdurup tutmanın kalanını bırakır (`release`, `ReservationReleased`); bin döngüsü süresi dolan oturumları `endExpiredSessions()` ile kapatır, süresi dolan tutmaları keeper da bırakır. İstemci yeni rezervasyonu yalnız ilk istekte, eskisinin süresi dolmak üzereyken veya imzalanan makbuzlar tutarı aştığında imzalar (kova düşümü `release` ile geri verilmediği için satıcı istediği kadar rezervasyon toplayamaz). Ayarsızsa akış birebir eskisi gibidir.
- **Bellek içi kanal sınırı:** Kanal durumu (`channels`) süreç belleğindedir; vekil yeniden başlatılırsa henüz zincirde bozdurulmamış makbuzlar ve istek/yanıt özet zinciri kaybolur.

| Değişken | Kural | Açıklama |
| --- | --- | --- |
| `PROXY_UPSTREAM_BASE_URL` | Zorunlu, `http(s)` URL | Üst OpenAI uyumlu API taban adresi (ör. `https://api.boundlessapi.com/v1`). |
| `PROXY_UPSTREAM_API_KEY` | Zorunlu | Vekilin üst sunucuya kimlik doğrulaması için kullandığı API anahtarı. |
| `PROXY_PRICE` | Zorunlu, tam sayı > 0 | İstek başına ücret (varlığın en küçük birimi, ör. USDC 6 ondalıkta `10000` = 0,01 USDC). |
| `PROXY_VENDOR_PRIVATE_KEY` | Zorunlu, `0x` + 64 hex | `redeem` işlem gazını ödeyen satıcı anahtarı (`payTo` bu anahtarın adresidir). |
| `FLOAT402_TREASURY` | Zorunlu, adres | Float402Treasury sözleşme adresi. |
| `FLOAT402_ASSET` | Zorunlu, adres | Ödeme varlığı (USDC) sözleşme adresi. |
| `RPC_URL` | Zorunlu, URL | Zincir okuma ve bozdurma işlemleri için RPC uç noktası. |
| `FLOAT402_CHAIN_ID` | Varsayılan `43113` | Ağ kimliği (`43113` Fuji, `43114` Avalanche C-Chain). |
| `PROXY_HOST` | Varsayılan `127.0.0.1` | Dinlenecek yerel adres. |
| `PROXY_PORT` | Varsayılan `8402` | Dinlenecek port. |
| `PROXY_REDEEM_EVERY` | Varsayılan `10` | Bozdurma tutar eşiği için makbuz adedi (`maxUnredeemed = adet × PROXY_PRICE`). |
| `PROXY_REDEEM_MAX_AGE_SECONDS` | Varsayılan `600` | Bozdurulmamış makbuzun azami bekleme ve hata sonrası geri çekilme süresi (saniye). |
| `PROXY_REDEEM_POLL_SECONDS` | Varsayılan `5` | Bozdurma döngüsü yoklama aralığı (saniye). |
| `PROXY_RESERVATION_AMOUNT` | İsteğe bağlı, tam sayı > 0 | F-27: oturum rezervasyonu tutarı (en küçük birim, ör. `20000` = 0,02 USDC); ayarsızsa rezervasyon istenmez. |
| `PROXY_RESERVATION_TTL_SECONDS` | Varsayılan `600`, `300`..`3600` | F-27: istenen rezervasyon ömrü (hazine en çok 1 saat kabul eder). |

Çalıştırma komutu (`x402/` dizininden):

```sh
node --env-file=../.env --experimental-strip-types bin/vendor-proxy.ts
```

## Doğrulama

Node 24 ile `x402/` dizininde çalıştırın.

```sh
npm install --no-audit --no-fund
npm test
```

Kabul testi, Solidity hazinesiyle ortak EIP-712 vektörünü ve yerel HTTP üzerinde ödeme akışını doğrular.
