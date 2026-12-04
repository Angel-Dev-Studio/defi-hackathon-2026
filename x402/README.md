# Float402 x402 paketi

`float402`, x402 v2'nin `batch-settlement` modelini zincir üstü krediyle uygular. Ajan her istek için biriken toplamı içeren bir EIP-712 makbuzu imzalar. Satıcı, makbuzu ve hazine sözleşmesinin kullanılabilir kredi tutarını doğruladıktan sonra hizmeti verir. Bozdurma sırasında son makbuz yeterlidir. Hazine, makbuzdaki toplam ile daha önce ödediği toplam arasındaki farkı öder.

## Ajan istemcisi

`Float402Client` örneğine ajan imzalama anahtarını ve tokenin en küçük birimiyle `maxAmountPerRequest` sınırını verin. `float402Fetch(client)`, standart `fetch` gibi çağrılır. İstemci Avalanche Fuji (`eip155:43113`) ve Avalanche C-Chain (`eip155:43114`) ağlarını destekler.

1. İlk istek 402 alırsa istemci `PAYMENT-REQUIRED` içindeki fiyatı, ağı ve şemayı kontrol eder.
2. İstemci makbuzu imzalar ve aynı isteği `PAYMENT-SIGNATURE` ile bir kez daha gönderir. İkinci 402, istemcinin kanal durumunu son imzadan önceki hâline döndürür.
3. Başarılı yanıtın gövde özeti sonraki makbuza girer. Satıcının `PAYMENT-RESPONSE` başlığı tahsil edilen tutarı ve biriken toplamı içerir. Bozdurma daha sonra yapılacağı için `transaction` alanı boştur.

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

## Doğrulama

Node 24 ile `x402/` dizininde çalıştırın.

```sh
npm install --no-audit --no-fund
npm test
```

Kabul testi, Solidity hazinesiyle ortak EIP-712 vektörünü ve yerel HTTP üzerinde ödeme akışını doğrular.
