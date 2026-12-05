# Float402 günlük kullanım örnekleri

## Beş API sağlayıcısı olan bir yapay zekâ girişimi

Girişimin beş hizmete ihtiyacı var. Dil modeli, görsel üretimi, ses, arama ve çeviri. Bu hizmetlere API üzerinden, yani yazılımdan çağrı göndererek erişiyor.

**Bugün.** Girişim beş sağlayıcıya da peşin ödeme yapıyor. Gece saat üçte çeviri kredisi bitiyor ve çeviri duruyor. Diyelim ki arama sağlayıcısında 3.000 dolarlık kullanılmamış kredi var. Şirket bu krediyi çeviriye aktaramıyor. Sağlayıcıya ödediği para şirketin kasasından çıkmış durumda ve şirkete getiri sağlamıyor.

**Float402 ile.** Beş sağlayıcı da bu ödeme yöntemini kabul ederse girişim hiçbirine peşin ödeme yapmaz. Para Avalanche üzerinde tek kasada durur. Şirket adına iş yapan her yapay zekâ ajanı, saatlik ve günlük limitleri içinde, çağrı başına x402 makbuzu imzalar. Bu makbuz sağlayıcının ödemeyi tahsil etmesini sağlar. Peşin krediye ihtiyaç kalmadığı için kredi bitmesi yüzünden hizmet durmaz.

Harcanmayı bekleyen para ProofVault kasasında ödeme sözlerinin güvencesi olur. ProofVault getiri sağlamak üzere tasarlandı ve Avalanche’ın Fuji test ağında bugün %0 getiri sağlıyor. Fuji gösterimindeki ödemeler zincirde işleniyor ve aracı yazılımın arkasındaki örnek API hazır bir test yanıtı döndürüyor.

## Yedi senaryo

1. **Destek ajanı gece üçte çeviriyi tekrar tekrar çağırıyor.** Ödemeleri denetleyen program, saatlik limiti aşan ödemeyi reddeder ve ajanı aynı işlemde durdurur. Ajanı yeniden çalıştırmak için şirketin geçiş anahtarıyla onay vermesi gerekir. Geçiş anahtarı, telefon gibi bir cihazla işlem imzalamaya yarar. (README 3.2, `AgentBraked`.)
2. **Ajanın anahtarı çalınıyor.** Hırsız yalnızca izinli sağlayıcılarda ve o ajanın saatlik ve günlük limitleri içinde harcayabilir. Şirket kasasından para çekmek için iki geçiş anahtarı onayı gerekir. (README 8.1.)
3. **Üç kişilik bir API şirketi 30 gün vadeyle satış yapıyor.** Alacağını havuza satıp ödemeyi aynı dakika alıyor. Havuzun yatırımcıları alacak tahsil edildiğinde aradaki fiyat farkından kazanıyor. Fuji gösteriminde vade 30 dakika, havuzun tahsil adımı ise yalnızca yerel provada çalıştırıldı. (README 3.2.)
4. **Bir görsel üretim sağlayıcısı masraflı bir iş yapacak.** Önce ödeme tutarının kendisi için ayrılmasını ister. Tutarın ayrıldığını görünce işe başlar. Ayrılan para, rezervasyon geçerli olduğu sürece o sağlayıcının ödemesini karşılar. (README 6, adım 2.)
5. **USDC’nin dolar karşılığı bozuluyor.** USDC, bir ABD dolarını izlemek üzere tasarlanmış bir dijital para. Fiyat belirlenen aralığın dışına çıkınca fiyat kontrolü yeni ödemeleri otomatik durdurur. Durdurmayı herkes tetikleyebilir. (README 8.1.)
6. **Bir yatırımcı gerçek ticaretten getiri istiyor.** Havuza USDC yatırır. Getiri, havuzun indirimli aldığı alacakların tahsilinden gelir ve gösterimde havuzun tahsil adımı yalnızca yerel provada çalıştırıldı. Havuzun kural değişiklikleri herkese açık bir bekleme süresinden geçer. Yatırımcılar bu sırada çekilebilir paralarını alabilir. (README 8.1.)
7. **Finans yöneticisi ofis dışında.** Telefonundaki geçiş anahtarıyla ajanı durdurma veya limitini düşürme emrini imzalar. Emir ayrı Avalanche zincirimizde (L1) kayda geçer ve asıl ödeme zincirine (C-Chain) iletim henüz canlı değil. (README 3.3.)

## Dört benzetme

1. **Ajan başına bütçe.** Çalışana verilen limitli şirket kartı gibi. Her ajan kendi limiti içinde harcar.
2. **Alacağı satmak.** Faktoring ya da çek kırdırma gibi. Vadesi gelmemiş alacağı bugün nakde çevirmektir.
3. **İki geçiş anahtarı onayı.** Bankadaki çift imza yetkisi gibi. Para çekmek için iki ayrı onay gerekir.
4. **Fiyat kontrolü.** Kur bozulunca işlemi durduran bir sigorta gibi. Fiyat izin verilen aralığın dışına çıkarsa yeni ödemeleri keser.
