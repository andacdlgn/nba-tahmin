// NBA Tahmin — her gecenin maçlarına tahmin: kazanan, fark, en skorer.
// Seçimler Firebase'de (Firestore) tutulur, maç verisi ESPN'den canlı okunur,
// geçmiş puanlar GitHub'daki data/ dosyalarından gelir.
import { initializeApp } from "https://www.gstatic.com/firebasejs/12.4.0/firebase-app.js";
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword, signOut, connectAuthEmulator }
  from "https://www.gstatic.com/firebasejs/12.4.0/firebase-auth.js";
import { getFirestore, doc as fsDoc, getDoc, getDocs, setDoc, updateDoc, deleteDoc, collection as fsColl, query, where, writeBatch, serverTimestamp, increment, Timestamp, arrayUnion, connectFirestoreEmulator, onSnapshot, orderBy, limit, startAfter, deleteField }
  from "https://www.gstatic.com/firebasejs/12.4.0/firebase-firestore.js";

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const TZ = "Europe/Istanbul";
// 1.41.1: İngilizce kaldırıldı; daha önce İngilizce seçmiş olan da Türkçeye döner
const UI_EN = (()=>{ try{ if(localStorage.getItem("lang")==="en") localStorage.setItem("lang","tr"); }catch(e){} return false; })();
const LOC = UI_EN ? "en-US" : "tr-TR";
const Q = new URLSearchParams(location.search);
/* ====================================================== Lig katmanı (1.55.0)
   Aynı uygulama iki lig için çalışır: NBA (varsayılan) ve EuroLeague (?lg=el). EuroLeague modunda
   - maç verisi EuroLeague'in servislerinden gelir ve ESPN biçimine çevrilir (elEspn), böylece bütün ekranlar aynı kalır;
   - ligle ilgili Firestore koleksiyonları "el_" önekiyle ayrı tutulur (tahminler, günlük seçimler, sohbet, lig ayarları…);
     hesap, profil ve LetterBasket ortaktır;
   - tarayıcıda saklanan ayarlar "el:" önekiyle ayrılır. */
const IS_EL = Q.get("lg")==="el";
const LG = IS_EL ? "el" : "nba";
const EL_NS = new Set(["picks","daily","progress","league","talk","series","chat","chatpin","chatlim","typing","dm","polls","lt","ltResults","ft","reports","lockExt"]);
const nsName = n => IS_EL && EL_NS.has(n) ? "el_"+n : n;
const nsPath = p => { const [h,...t]=String(p).split("/"); return [nsName(h),...t].join("/"); };
// Firestore yollarını lige göre çevir: doc(db,"picks",id) EuroLeague'de el_picks/id olur. İlk argüman bir koleksiyon/
// belge referansıysa (alt koleksiyon, doc(collRef,id)) dokunulmaz.
function doc(a, ...r){ if(a?.type==="firestore" && typeof r[0]==="string") r[0]=nsPath(r[0]); return fsDoc(a, ...r); }
function collection(a, ...r){ if(a?.type==="firestore" && typeof r[0]==="string") r[0]=nsPath(r[0]); return fsColl(a, ...r); }
// tarayıcıda iki ligin ortak kullandığı ayarlar; geri kalan her şey EuroLeague'de "el:" önekiyle ayrı tutulur
const LS_SHARED = new Set(["newsSeen","newsPopAt","installDone","installAsk","installPopN","installPopAt","lastUser","beta","betaOff","betaInvLater","realName","mailAsk","mailNudge","resetReq","theme","lang","guideDone","bIntroSeen","bIntro","lg"]);
const lsKey = k => IS_EL && !LS_SHARED.has(String(k).split(/[_:]/)[0]) ? "el:"+k : k;
const DATA = IS_EL ? "data/el/" : "data/";
const EL_START = "20261117";                                   // EuroLeague tahmin liginin ilk gecesi
// EuroLeague'de maçlar daha az sayılı ve haftada 2-4 gece: rozet ve bonus eşikleri buna göre (scripts/sync.py ile aynı)
const STREAK_N = IS_EL ? 2 : 4, BIG_PTS = IS_EL ? 30 : 40, BLOW_M = IS_EL ? 15 : 20, MARA_N = IS_EL ? 8 : 12;
const EL_NICK = {IST:"Efes",MIL:"Olimpia Milano",BES:"Beşiktaş",RED:"Kızılyıldız",DUB:"Dubai",BAR:"Barcelona",MUN:"Bayern",ULK:"Fenerbahçe",HTA:"Hapoel Tel Aviv",BAS:"Baskonia",ASV:"ASVEL",TEL:"Maccabi",OLY:"Olympiacos",PAN:"Panathinaikos",PRS:"Paris",PAR:"Partizan",MAD:"Real Madrid",PAM:"Valencia",VIR:"Virtus",ZAL:"Žalgiris"};
const QLEN = IS_EL ? 10 : 12, GMIN = 4*QLEN;                  // çeyrek ve maç süresi (dakika): EuroLeague 4×10, NBA 4×12
const FAVN = IS_EL ? "kazanma şansı yüksek olan takım" : "ESPN'in favorisi";   // otomatik tahminin seçtiği taraf
const LGN = IS_EL ? "EuroLeague" : "NBA";                    // ekranda görünen lig adı
const PSRC = IS_EL ? "Puan durumuna göre" : "ESPN";          // kazanma şansının kaynağı
const APPN = IS_EL ? "EuroLeague Tahmin" : "NBA Tahmin";     // paylaşımlarda ve görsellerde uygulama adı
const LGDE = IS_EL ? "EuroLeague'de" : "NBA'de";
// 1.30.1 güvenlik: veri kaynağı adresten (?espn=) değiştirilemez; yalnızca ESPN'in iki sunucusu
const ESPN_BASES = ["https://site.web.api.espn.com/apis/site/v2/sports/basketball/nba", "https://site.api.espn.com/apis/site/v2/sports/basketball/nba"];
// Fark baremleri: MARGINS 3 Kasım 2026'ya kadar, MARGINS2 4 Kasım'dan itibaren.
// RULES2_FROM: yeni kurallar (5 barem, günün oyuncusu +3, yanan banko katlanmaz, yeni soru havuzu)
const MARGINS = ["1-5", "6-10", "11-15", "16+"];
const MARGINS2 = ["1-3", "4-7", "8-12", "13-19", "20+"];
const RULES2_FROM = "20261104";
const PCOL = ["var(--p0)", "var(--p1)", "var(--p2)", "var(--p3)", "var(--p4)", "var(--p5)"];

const S = {
  cfg:null, db:null, auth:null, uid:null,
  players:{}, order:[],
  tab:"tahmin", day:null, today:null,
  days:{},                // gün -> {games, picks:{gid:{uid:pick}}, daily:{uid:doc}, at}
  rosters:{}, sums:{},    // takım kadroları, maç özetleri (ESPN summary)
  pstats:{}, arch:{games:{}, scores:{days:{}, games:{}, totals:{}, weeks:{}}},
  draft:{}, statFor:null, timer:null, seen:new Set(), sub:"maclar", viewFor:null
};
try{ S.seen = new Set(JSON.parse(localStorage.getItem(lsKey("seenReveal"))||"[]")); }catch(e){}
const BETA = {on:false};   // yeni görünüm (kapalı beta), aşağıda "YENİ GÖRÜNÜM" bölümü

/* ====================================================== yardımcılar */
const pad = n => String(n).padStart(2, "0");
const ymd = d => d.getUTCFullYear() + pad(d.getUTCMonth()+1) + pad(d.getUTCDate());
const parseYmd = s => new Date(Date.UTC(+s.slice(0,4), +s.slice(4,6)-1, +s.slice(6,8)));
const shiftDay = (s, n) => { const d = parseYmd(s); d.setUTCDate(d.getUTCDate()+n); return ymd(d); };
// "Bugün" = bu akşamın maçları. Türkiye saatiyle 08.00'e kadar dün gecenin maçları, sonra bu akşamınkiler.
const espnToday = () => new Date(Date.now()-8*36e5).toLocaleDateString("sv-SE",{timeZone:"Europe/Istanbul"}).replaceAll("-","");
const timeTR = d => d.toLocaleTimeString(LOC,{timeZone:TZ,hour:"2-digit",minute:"2-digit"});
const dayNice = (s, o={day:"numeric",month:"long",weekday:"long"}) => parseYmd(s).toLocaleDateString(LOC,{timeZone:"UTC",...o});
// Takım logoları sitenin kendi logos/ klasöründen gelir (ESPN'e bağımlı değil).
// Yerel dosya yüklenemezse ESPN'in adresi denenir, o da olmazsa takım kısaltması gösterilir.
// Her güncellemede bir artır: sitenin en altında ve Kurallar'da görünür, yeni sürüm yüklendi mi diye bakmak için
const VERSION = "1.58.10";
if(window.BUILD && window.BUILD!==VERSION){ try{ const k="mm:"+VERSION; if(!sessionStorage.getItem(k)){ sessionStorage.setItem(k,"1");
  fetch("./", {cache:"reload"}).catch(()=>{}).finally(()=>location.reload()); throw new Error("sürüm uyuşmazlığı, yenileniyor"); } }catch(e){ if(String(e.message).startsWith("sürüm")) throw e; } }
// Sürüm: 1 = 2026-27 sezonu · ikinci sayı = yeni özellik paketi · üçüncü sayı = düzeltme.
// Her yeni paket CHANGELOG'un başına eklenir; oyunculara bir kez "Yenilikler" penceresi olarak gösterilir.
const CHANGELOG = [
  {v:"1.58.0", d:"18 Kasım 2026", items:["Savunmacı seçimi (ayın savunmacısı, DPOY): top çalma, blok ve savunma ribaundu; +/-, dakika ve faul; oyuncunun takımının savunma sırası ve savunma ratingi (100 hücumda yenen sayı). Yeni sıralama: \"Takım savunması\".","Ayın ödülleri: kalan maçlarda kaç zayıf ve kaç güçlü rakip olduğu (savunmacıda rakibin hücumuna göre), \"Aylık ortalama\" ve \"Kalan maçı çok olan\" sıralaması."]},
  {v:"1.57.0", d:"18 Kasım 2026", items:["Haftanın oyuncusu: her oyuncunun altında takımının bu haftaki rakipleri; oynanmış maçlar G/M ile, kalanlar rakibin savunmasına göre renkli (yeşil zayıf savunma, kırmızı güçlü). Bu hafta henüz oynamayan oyuncuda 0 yazıyor.","Seçim listesinde \"Kalan maçı çok olan\" sıralaması ve isimlerin yanında son 5 maçın çizgisi.","Ayın oyuncusu: o ay kaç maç oynayacağı ve kaçının kaldığı.","Maç kartı: \"Dün de oynadı\", \"Deplasman serisinin 3. maçı\", \"2 gün dinlendi\" etiketleri; bu sezon aralarındaki bütün maçların skorları.","Uzun vade kilidine 3 saatten az kaldıysa ve eksik seçimin varsa alttaki şerit sarıya döner."]},
  {v:"1.54.0", d:"15 Kasım 2026", items:["Dokununca açılan yeni yerler: maç önündeki son 5 maç ve aralarındaki maçlar, takım sayfasındaki form çubukları, oyuncu kartındaki son maçlar ve tahmin geçmişindeki maçlar artık o maçın box score ve istatistiklerini açıyor; maç önündeki sakatlar listesinde isme dokununca oyuncu kartı açılıyor.","Bir pencerenin içinden başka bir maça, oyuncuya ya da takıma gidince en üstte \"‹ geri\" düğmesi çıkıyor (ör. \"Doncic kartına dön\", \"Maç önüne dön\")."]},
  {v:"1.53.0", d:"15 Kasım 2026", items:["Takım sayfası › Fikstür: bir maça dokununca oynanmışsa box score ve istatistikleri, oynanmamışsa maç önü penceresi açılıyor. Takım sayfası bir pencerede açıksa en üstte \"takım sayfasına dön\" düğmesi var."]},
  {v:"1.52.0", d:"12 Kasım 2026", items:["Tahminler: gecenin ilk kilidinden sonra en üstte Günün oyuncusu ve Gecenin sorusu kartı. Doğrusu, kaç kişinin neyi seçtiği ve kimin puan aldığı tek bakışta; isimler satıra dokununca açılır. Gece sürerken şu an önde olan skorer görünür. Oyuncu filtresiyle birlikte çalışır.","Duyurular varsayılan olarak 2 gün görünür."]},
  {v:"1.51.0", d:"12 Kasım 2026", items:["Sıralama: sezon tablosunda her oyuncunun yanında son geceye göre sıra değişimi (▲ / ▼). Bir oyuncuya dokununca yeni \"Kafa kafaya\" düğmesi: kaç gece kim önde bitirdi, ayrıştığınız maçlarda kim haklı çıktı, en çok hangi takımların maçlarında ayrıştınız.","Canlı: en üstte \"gece şu an bitse\" kutusu; gecedeki sıran, puanın, lidere farkın ve sezon sırana etkisi.","Bu gece: kilitlenen maçların satırında ligin dağılımı (kaç kişi hangi takımı seçti).","Maç önü penceresi: iki takımın sezon istatistikleri lig sıralarıyla yan yana ve iki takımın son maçlarının formu.","Profil: sezon boyu gece puanı çizgisi ve aynı gecelerin lig ortalaması. En iyi bildiği takımlar için en az 5 maç şartı; yanında en çok yanıldığı takım.","Oyuncu kartı: sezonluk verim (gerçek isabet, etkili isabet, serbest atış oranı).","Duyurular artık süreli (varsayılan 2 gün); süresi dolan duyuru kendiliğinden kalkar."]},
  {v:"1.50.0", d:"12 Kasım 2026", items:["Maç penceresi ve Canlı › Özet: kazanma ihtimali grafiği (ESPN, her oyunda) ve maçı en çok çeviren sayılar, kimin attığı ve ihtimali yüzde kaçtan kaça taşıdığıyla.","İstatistik sekmesi: Dört faktör (etkili isabet, top kaybı oranı, hücum ribaundu oranı, serbest atış oranı), 100 hücumda sayı ve maçın temposu.","Maçın en verimli üç oyuncusu: Game Score ve gerçek isabet (TS) ile. Oyuncuya dokununca kartı açılıyor.","Maç bilgisi: salon, seyirci sayısı ve hakemler."]},
  {v:"1.49.0", d:"12 Kasım 2026", items:["Takım sayfası: Form (son 15 maçın skor farkı) ve Sezon istatistikleri (sayı, isabet, üçlük, ribaund, asist, top çalma, blok, top kaybı…) ligdeki sırasıyla; ilk 8 yeşil, son 8 kırmızı.","Oyuncu kartı: Ayrımlar tablosu (iç saha / deplasman, galibiyet / mağlubiyet, aylara göre) ve en çok / en az sayı attığı rakip.","Maç penceresi ve Canlı › İstatistik: oyuncu tablosu sütuna dokununca sıralanıyor; yeni ORT± sütunu oyuncunun bu maçta sezon ortalamasının ne kadar üstünde ya da altında attığını gösteriyor. Şut haritası oyuncuya göre de süzülebiliyor."]},
  {v:"1.48.3", d:"12 Kasım 2026", items:["Haftalık ilk 3'te sıra artık atlanmıyor: bütün eşitlik bozucular da eşitse iki kişi birinciyse ikisi de +5 alır, sonraki kişi ikinci olur ve +3 alır."]},
  {v:"1.48.2", d:"12 Kasım 2026", quiet:true, items:["Canlı sayfasının deneme modu kaldırıldı. Eski görünümde üstteki Kurallar ve Puanlama simgelerinin yerine \"Yeni görünüme dön\" düğmesi var."]},
  {v:"1.48.1", d:"12 Kasım 2026", quiet:true, items:["Maç penceresinde sekmeler kaydırınca kapatma düğmesinin üstüne binmiyor."]},
  {v:"1.48.0", d:"12 Kasım 2026", items:["Maçlar sayfasında bir maça dokununca açılan pencere de sekmeli: Box score, Özet (oyun akışı ve önemli anlar), Periyotlar (bir ya da birkaç periyot seçip istatistik, oyuncu tablosu ve şut haritası), İstatistik (bütün takım istatistikleri ve maçın şut haritası) ve Tahminler (ligde kim ne dedi ve yorumlar). Biten maçlarda da çalışır."]},
  {v:"1.47.1", d:"12 Kasım 2026", quiet:true, items:["Açılışta tekrar tekrar çıkan pencereler azaltıldı: Yenilikler en fazla günde bir kez ve arada çıkan sürümler tek pencerede; aynı rozet artık tekrar \"Yeni rozet!\" diye çıkmıyor."]},
  {v:"1.47.0", d:"12 Kasım 2026", items:["Canlı maç kartında sekmeler: Özet, Periyotlar, İstatistik, Tahminler.","Periyotlar: birden fazla periyot birlikte seçilebilir (ör. 1. ve 3. çeyrek); skor, akış grafiği, takım istatistikleri, oyuncu tablosu, şut haritası, önemli anlar ve bütün sayılar seçtiğin periyotlara göre hesaplanır.","İstatistik: ESPN takım istatistiklerinin tamamı (hızlı hücum, boyalı alan, top kaybından sayı, önde geçen süre…), bütün oyuncuların tablosu ve maçın şut haritası.","Skor değişince sayı kısa bir an parlıyor. \"Kutu skoru\" artık \"Box score\"."]},
  {v:"1.46.1", d:"12 Kasım 2026", quiet:true, items:["Canlı: süren periyotta \"periyodu aldı\" yerine \"bu periyotta önde\" yazıyor; demo, kutu skoru açıkken kendini yenilemiyor."]},
  {v:"1.46.0", d:"12 Kasım 2026", items:["Canlı sayfası sadeleşti: birden fazla maç varken üstte küçük maç kartları, dokunduğun maç aşağıda tek kart olarak açılır.","Maç kartı sekmeli: Özet, Periyotlar, Lig ve İstatistik. Periyotlar sekmesinde her çeyreği ayrı inceleyebilirsin: çeyrek skoru, akış grafiği, o çeyreğin skorerleri, önemli anları ve bütün sayıları."]},
  {v:"1.45.1", d:"12 Kasım 2026", quiet:true, items:["Canlı sayfasına deneme modu: adrese ?demo=canli eklenince dün geceki maçlar canlıymış gibi baştan oynatılır."]},
  {v:"1.45.0", d:"12 Kasım 2026", items:["Canlı sayfası maçlar başlamadan önce artık bir yayın öncesi ekranı: ilk maça geri sayım, gecenin vitrini (en dengeli maç, sürpriz adayı, en net favori) ve saat saat program. Kilitlenen maçta ligin seçimleri açılır.","Canlı maç kartlarında oyun akışı grafiği (kim, ne zaman, kaç sayı öndeydi), önemli anlar (liderlik değişimleri, seriler, 20-30-40 sayıya ulaşan oyuncular) ve gecenin günün oyuncusu yarışı."]},
  {v:"1.44.0", d:"11 Kasım 2026", items:["Alt menü yenilendi: Bu gece, Canlı, Maçlar, Tahminler, Sıralama ve NBA. Tahminler artık kendi sayfasında.","Yeni Canlı sayfası: süren maçlarda skor, çeyrek ve süre, kazanma ihtimali, seriler, son sayılar, öne çıkan oyuncular, takım istatistikleri ve ligin o maçtaki tahminleri. Üstte gecenin canlı puan tablosu.","Haftalık ilk 3 ödülü artık +5 / +3 / +1."]},
  {v:"1.43.0", d:"11 Kasım 2026", items:["Avatar listesine kupalarıyla Efes formalı Vasilije Mićić eklendi."]},
  {v:"1.42.5", d:"10 Kasım 2026", quiet:true, items:["Okunurluk: küçük yazılar büyütüldü, dokunma alanları genişletildi, tahmin farkı \"+12\" olarak gösteriliyor.","Kutu skorunda oyuncuya dokununca oyuncu kartı açılıyor; berabere gecelerde gece lideri \"2 kişi\" yazıyor; uzun vadede kimse puan almadıysa sıra gösterilmiyor; küçük yazım düzeltmeleri.","Takas makinesi maaşları artık her gün Basketball-Reference sözleşme listesiyle tamamlanıyor: ESPN'de görünmeyen yeni imzalar ve ölü maaş toplama giriyor, takım başına \"gelen / en fazla\" özeti var."]},
  {v:"1.42.4", d:"10 Kasım 2026", quiet:true, items:["Takas makinesinde daha açık uyarılar ve takası paylaşma."]},
  {v:"1.42.3", d:"10 Kasım 2026", quiet:true, items:["Takas makinesi yenilendi: takım sekmeleri, maaş çubuğu, dokun-gönder. Eski ve yeni görünüm arasında geçiş telefonda daha sağlam."]},
  {v:"1.42.2", d:"10 Kasım 2026", quiet:true, items:["Takas makinesi iki taraflı yeni düzende: her tarafa takım seç, oyuncu ekle ya da çıkar."]},
  {v:"1.42.1", d:"10 Kasım 2026", quiet:true, items:["Takas makinesinde yanlış kadro sayısı uyarısı düzeltildi."]},
  {v:"1.42.0", d:"10 Kasım 2026", items:["🔁 Takas makinesi: Daha fazla › Takas. İki ya da üç takım seç, oyunculara dokun; 2026-27 maaş kurallarına göre takasın geçerli olup olmadığını ve takımların maaş durumunu gösterir."]},
  {v:"1.41.2", d:"10 Kasım 2026", quiet:true, items:["Düzeltme: bu sezon hiç oynamamış sakat oyuncularda geçen sezonun dakikaları görünüyordu."]},
  {v:"1.41.1", d:"10 Kasım 2026", quiet:true, items:["İngilizce dil seçeneği kaldırıldı; site yalnızca Türkçe."]},
  {v:"1.41.0", d:"10 Kasım 2026", items:["✨ Site yenilendi: Bu gece, Maçlar, Sıralama ve NBA sekmeleri; ortadaki + ile Gece özeti, Uzun vade, Rozetler, Sohbet, LetterBasket ve Ayarlar.","Tahmin yapmak artık maç maç ilerleyen bir deste: kazanan, fark ve skorer tek ekranda, maç önü bilgileri hemen üstte.","Tahminlerin, puanların ve profilin aynı kaldı. Eski görünüme Daha fazla › Eski görünüm ile dönebilir, Profil › Ayarlar'dan yeniye geri geçebilirsin."]},
  {v:"1.40.9", d:"10 Kasım 2026", quiet:true, items:["Sakat oyuncu listelerinde oyuncunun bu sezon maç başına kaç dakika oynadığı ve son maçındaki dakikası da yazıyor."]},
  {v:"1.40.8", d:"10 Kasım 2026", quiet:true, items:["Yönetici denemesi için hazırlık; oyunculara görünen bir değişiklik yok."]},
  {v:"1.40.7", d:"10 Kasım 2026", quiet:true, items:["Yönetici denemesi için hazırlık; oyunculara görünen bir değişiklik yok."]},
  {v:"1.40.6", d:"10 Kasım 2026", quiet:true, items:["Siteye 20 dakikadan uzun aradan sonra girilince hep ana sayfa açılıyor."]},
  {v:"1.40.5", d:"10 Kasım 2026", quiet:true, items:["Yönetici denemesi için hazırlık; oyunculara görünen bir değişiklik yok."]},
  {v:"1.40.4", d:"10 Kasım 2026", quiet:true, items:["Yeni sürüm çıkınca site kendiliğinden ve daha güvenilir biçimde güncelleniyor."]},
  {v:"1.40.3", d:"10 Kasım 2026", quiet:true, items:["Yönetici denemesi için hazırlık; oyunculara görünen bir değişiklik yok."]},
  {v:"1.40.2", d:"10 Kasım 2026", quiet:true, items:["Yönetici denemesi için hazırlık; oyunculara görünen bir değişiklik yok."]},
  {v:"1.40.1", d:"10 Kasım 2026", quiet:true, items:["Yönetici denemesi için hazırlık; oyunculara görünen bir değişiklik yok."]},
  {v:"1.40.0", d:"10 Kasım 2026", quiet:true, items:["Yönetici denemesi için hazırlık; oyunculara görünen bir değişiklik yok."]},
  {v:"1.39.0", d:"10 Kasım 2026", quiet:true, items:["Yönetici denemesi için hazırlık; oyunculara görünen bir değişiklik yok."]},
  {v:"1.38.1", d:"10 Kasım 2026", quiet:true, items:["Küçük düzeltme (yalnızca yönetici denemesi)."]},
  {v:"1.38.0", d:"10 Kasım 2026", quiet:true, items:["Yönetici denemesi için hazırlık; oyunculara görünen bir değişiklik yok."]},
  {v:"1.37.0", d:"10 Kasım 2026", quiet:true, items:["Yönetici denemesi için hazırlık; oyunculara görünen bir değişiklik yok."]},
  {v:"1.36.0", d:"10 Kasım 2026", quiet:true, items:["Yönetici denemesi için hazırlık; oyunculara görünen bir değişiklik yok."]},
  {v:"1.35.0", d:"10 Kasım 2026", quiet:true, items:["Uzun vade: ligin başlangıcından önceki deneme haftası turu artık \"sıralamaya sayılmaz\" diye açıkça yazıyor."]},
  {v:"1.34.0", d:"10 Kasım 2026", quiet:true, items:["Yönetici denemesi için hazırlık; oyunculara görünen bir değişiklik yok."]},
  {v:"1.33.0", d:"10 Kasım 2026", quiet:true, items:["Yönetici denemesi için hazırlık; oyunculara görünen bir değişiklik yok."]},
  {v:"1.32.4", d:"10 Kasım 2026", quiet:true, items:["Küçük düzeltme (yalnızca yönetici denemesi)."]},
  {v:"1.32.3", d:"10 Kasım 2026", quiet:true, items:["Takım kısaltmaları NBA'in resmî hâliyle yazılıyor (SAS, NOP, GSW, NYK, UTA, WAS). Takvimdeki kilit işaretleri kaldırıldı."]},
  {v:"1.32.2", d:"10 Kasım 2026", quiet:true, items:["Küçük düzeltme (yalnızca yönetici denemesi)."]},
  {v:"1.32.1", d:"10 Kasım 2026", quiet:true, items:["Küçük düzeltme (yalnızca yönetici denemesi)."]},
  {v:"1.32.0", d:"10 Kasım 2026", quiet:true, items:["Yönetici denemesi için hazırlık; oyunculara görünen bir değişiklik yok."]},
  {v:"1.31.1", d:"10 Kasım 2026", quiet:true, items:["Küçük düzeltme (yalnızca yönetici denemesi)."]},
  {v:"1.31.0", d:"10 Kasım 2026", quiet:true, items:["Arka planda hazırlık: yönetici için deneme altyapısı. Oyunculara görünen bir değişiklik yok."]},
  {v:"1.30.8", d:"10 Kasım 2026", items:["Uzun vade oyuncu seçimi: telefonda sayı, ribaund ve asist sütunları artık üst üste binmiyor."]},
  {v:"1.30.7", d:"9 Kasım 2026", items:["Günün tahminleri: birinin adına dokununca isim şeridi artık en başa dönmüyor, seçilen kişi ortaya kayıyor. ‹ › düğmeleriyle ya da listeyi sağa-sola kaydırarak sıradaki oyuncuya geçebilirsin."]},
  {v:"1.30.6", d:"8 Kasım 2026", items:["Telefonda: canlı ve biten maç kartında skor artık \"Ev sahibi / Deplasman\" yazısıyla çakışmıyor; Sıralama sayfası (kürsü, hafta şeridi, puan tablosu) daha küçük ve derli toplu."]},
  {v:"1.30.5", d:"8 Kasım 2026", items:["En skorer düzeltmesinin ikinci adımı: biten maçta ESPN \"bitti\" demeden alınmış veri hiç gösterilmiyor; puan hesaplayan iş de kutu skoru takım skoruyla tutmadan en skoreri kaydetmiyor."]},
  {v:"1.30.4", d:"8 Kasım 2026", items:["Düzeltme: site gece boyunca açık kaldığında biten maçların \"En skorer\" bilgisi maçın ortasındaki sayılarla ya da boş kalıyordu; artık maç bitince yenileniyor Puanlar etkilenmedi."]},
  {v:"1.30.3", d:"8 Kasım 2026", items:["Güvenlik: sohbet ve özel mesajlarda mesaj kimliğine kod gizlenemez; site başka bir sitenin içinde çerçeve olarak açılamaz."]},
  {v:"1.30.2", d:"8 Kasım 2026", items:["Güvenlik: kolay tahmin edilen şifreler sıfırlamada da kabul edilmiyor; davet kodu olmadan açılıp ligde kaydı oluşmayan giriş hesapları 1 saat sonra siliniyor; haftalık yedek artık şifreli."]},
  {v:"1.30.1", d:"8 Kasım 2026", items:["Güvenlik iyileştirmeleri: site yalnızca kendi adreslerinden kod ve veri yükler, tahmin alanları daha sıkı denetlenir, şifre sıfırlama kötüye kullanıma karşı sınırlandı."]},
  {v:"1.30.0", d:"7 Kasım 2026", items:["Anket: \"Lig pazartesi başlasın mı?\" Açılışta bir kez sorulur; oylar anonim, sonuçlar pazar 22:00'ye kadar Bu Gece ekranında görünür."]},
  {v:"1.29.1", d:"7 Kasım 2026", items:["Maç önü karşılaştırma çubukları sadeleşti: her takımın çubuğu ortadan kendi tarafına, ikisi aynı ölçekte; deplasman mavi, ev sahibi kırmızı, iyi olan koyu."]},
  {v:"1.29.0", d:"7 Kasım 2026", items:["Maç önü: iki takım yan yana çubuklarla (sayı, yediği sayı, averaj, son 5 maç, isabet yüzdeleri, ribaund, asist, top çalma, blok, top kaybı) ve ligdeki sıraları.","Maç önü: yorgunluk etiketleri (arka arkaya maç, dinlenme günü, deplasman serisi, yarın da maçı var).","Maç önü: aralarındaki maçlarda henüz karşılaşmadılarsa bu yazıyor; her takımın en skorer 6 oyuncusu tabloyla.","Takım sayfası ve Takımım: bütün sezon fikstürü (oynanan, kalan, skorlar), sıradaki maça kendiliğinden kayar."]},
  {v:"1.28.7", d:"7 Kasım 2026", items:["Maç önü: son 5 maçta rakip ve skor görünüyor; sakat oyuncuların sezon ortalaması (sayı, ribaund, asist) yazıyor."]},
  {v:"1.28.6", d:"7 Kasım 2026", items:["Haftalık puan durumu sezon tablosuyla aynı: Hafta toplamı, Galip, Fark, Maçın skoreri, Günün oyuncusu, Gecenin sorusu ve ödül sütunu.","Haftalık ödül öne çıktı: tablonun üstünde +10 / +7 / +5 şeridi ve kalan süre, ilk 3 madalyayla; sezon tablosunda ve ana tabloda da bu haftanın ödül sırası görünüyor."]},
  {v:"1.28.5", d:"7 Kasım 2026", items:["Tek seferlik rozetler artık Bronz/Gümüş gibi kademe taşımıyor: hepsi \"Özel rozet\" (+3). Kademeler yalnızca seviyeli rozetlerde."]},
  {v:"1.28.3", d:"7 Kasım 2026", items:["Sıralama sayfası sadeleşti: Rekorlar ve Gece gece bölümleri kalktı, sezon grafiği oynatmasız, düz hâliyle duruyor."]},
  {v:"1.28.2", d:"7 Kasım 2026", items:["Puan durumu sütunları: Toplam, Galip, Fark, Maçın skoreri, Günün oyuncusu, Gecenin sorusu, Uzun vade, Bonus ve ödüller. Gece ve hafta birincilik sayıları tablodan çıktı.","Sıralama sayfası sadeleşti: sıralama grafiği, gece takvimi ve eski \"Bu hafta\" kutusu kalktı; sezon yarışı sezon grafiğiyle birleşti (▶ Oynat ile gece gece ilerler)."]},
  {v:"1.28.1", d:"7 Kasım 2026", items:["Puan durumu: her puan kategorisi kendi sütununda (Kazanan, Fark, Skorer, Günün oyuncusu, Gecenin sorusu, Uzun vade, Ödül); sütunların toplamı puana eşit. Telefonda tablo yana kaydırılır, oyuncu adı sabit kalır."]},
  {v:"1.28.0", d:"7 Kasım 2026", items:["Rozetler: seviyeler en fazla 3 (Bronz, Gümüş, Altın), Efsane kaldırıldı. Çeşitlilik artık farklı rozetlerle: 120 ayrı rozet ailesi, toplam 190 rozet.","Yeni: 30 takımın her biri için takım uzmanlığı (takım logolu), 25 yıldız için oyuncu uzmanlığı (oyuncu fotoğraflı), haftalık birincilik / ikincilik / üçüncülük, podyum müdavimi ve her aylık ödül için ayrı rozet."]},
  {v:"1.27.0", d:"7 Kasım 2026", items:["Haftalık ilk 3: her haftanın 1.sine +10, 2.sine +7, 3.süne +5 sezon puanı (9 Kasım haftasından itibaren). Eşitlikte gece birincilikleri, kazanan, fark, en skorer ve en iyi gece bakılır.","Sıralama sekmesinde Sezon / Bu hafta / Geçen hafta geçişli tablo; pazartesi geçen haftanın ilk 3'ü penceresi."]},
  {v:"1.26.1", d:"7 Kasım 2026", items:["Puan tablosu ile \"Puanlar nereden geldi\" tek bir Puan durumu tablosunda birleşti: puanın dağılımı adının altında.","Yeni rozetler: Ev sahibi dostu, Deplasman fatihi, Ezici galibiyet, Çekişmeli maç, 40'lık gece, Skorer üçlemesi, Üçlü kombo, Lig turu, Cesur banko, Ortaklık, Zirvede, Roket, Maraton, Haftanın her günü, Akıl hocası, Kanlı bıçaklı, Kötü gece."]},
  {v:"1.26.0", d:"7 Kasım 2026", items:["🏅 Rozetler yenilendi: tahmin, sürpriz ve şans, seriler, zaferler, devamlılık, sosyal, eğlence.","Kademeler: Bronz +1, Gümüş +2, Altın +4, Platin +7 rozet puanı. Rozet puanı ana puandan ayrı, Sıralama sekmesinde Rozet sıralaması var.","Siteye düzenli girmek, lige arkadaş getirmek ve tek başına doğru bilmek de rozet kazandırıyor."]},
  {v:"1.25.1", d:"7 Kasım 2026", items:["Ana ekrana ekle: iPhone ve Android için adım adım anlatım; Android'de tek dokunuşla yükleme. Profil → Ayarlar'dan da açılır."]},
  {v:"1.25.0", d:"7 Kasım 2026", items:["Davet linki WhatsApp, Instagram ve Telegram'da artık görselli bir kartla görünüyor.","Arada bir \"Ligi büyütelim\" penceresi davet linkini tek dokunuşla paylaşmayı hatırlatır (en fazla 4 kez)."]},
  {v:"1.24.0", d:"7 Kasım 2026", items:["Bu Gece sekmesinin üstünde \"Bu gece eksiklerin\" kutusu: eksik maç, banko, günün oyuncusu ve gecenin sorusu tek dokunuşla tamamlanır.","Bütün maçları doldurup banko ya da günün oyuncusunu unutursan bir pencere hatırlatır ve oradan hemen seçebilirsin.","Lige sonradan katılan, katılmadan önceki gecelerde otomatik tahmin yapmış sayılır."]},
  {v:"1.23.0", d:"7 Kasım 2026", items:["🎯 Nokta atışı: asıl ligden (9 Kasım) itibaren maçın farkını tam bilen +1 ek puan alır, fark puanı +2 olur. NBA Kupası ve playoff'ta bu da katlanır. \"40+\" tam sayılmaz.","Maç kartlarında nokta atışları 🎯 ile işaretlenir; yeni rozet: 5 nokta atışında \"Nokta atışı\". Aylık Fark ustası ödülünde nokta atışı 2 sayılır."]},
  {v:"1.22.0", d:"5 Kasım 2026", items:["Özel mesajlar: sohbet baloncuğunda artık \"Lig sohbeti\" ve \"Özel mesajlar\" sekmeleri var. Ligdeki birine yalnızca ikinizin görebileceği mesaj gönderebilirsin; yönetici dahil kimse okuyamaz.","Bir oyuncunun profilinden \"Mesaj gönder\" ile doğrudan yazabilirsin. İstemediğin birini konuşmanın üstündeki \"Engelle\" ile engelleyebilirsin. Küfür filtresi özel mesajlarda da geçerli."]},
  {v:"1.21.9", d:"5 Kasım 2026", items:["Pencereler artık art arda açılmıyor: bir açılışta en fazla bir bilgilendirme penceresi çıkıyor, sen bir pencere açtıysan (ör. Kurallar) hiç çıkmıyor. Kapatınca arkasından yenisi açılmıyor.","Deneme haftası penceresi en üstteki şeride dokununca her zaman açılıyor."]},
  {v:"1.21.8", d:"5 Kasım 2026", items:["Avatarlara WNBA eklendi: 2026 sezonunun en skorer 15 oyuncusu (A'ja Wilson, Caitlin Clark, Paige Bueckers…)."]},
  {v:"1.21.7", d:"5 Kasım 2026", items:["Gerçek ad: Profil → Ayarlar'dan adını değiştirebilirsin; giriş adın da birlikte değişir, şifren aynı kalır. Kayıtlı oyunculara bir kez soruluyor."]},
  {v:"1.21.6", d:"5 Kasım 2026", items:["Kayıtta ilk adım artık \"Gerçek adın\" diye soruyor; takma ad yerine takım adı kullanılıyor. Adın ilk harfi kendiliğinden büyüyor."]},
  {v:"1.21.5", d:"5 Kasım 2026", items:["Gecenin sorusu cevaplanınca Evet/Hayır düğmeleri gizleniyor, \"Değiştir\" ile yeniden açılıyor.","Görsel düzeltmeler: Günün oyuncusu ve skorer fotoğrafları kaymıyor, alt menüde simgeler ve yazılar aynı hizada.","Bağlantı yavaşken oturumun kendiliğinden kapanması engellendi."]},
  {v:"1.21.4", d:"5 Kasım 2026", items:["Mobil açılış düzeltmesi: hızlandırma için eklenen telefon önbelleği (servis çalışanı) kaldırıldı; eski ve yeni dosyaların karışıp bazı bölümlerin yüklenmemesine yol açıyordu.","Maç ve puan verisi önce sitenin kendi sunucusundan geliyor (telefonda ek bağlantı yok).","Sakatlıklar ve kadrolar artık açılıştan hemen sonra yükleniyor; dokunma sırasında ekranın donabildiği bir durum düzeltildi."]},
  {v:"1.21.3", d:"5 Kasım 2026", items:["Mobilde (özellikle Safari'de) geç ya da boş açılma düzeltmesi: yavaş veya erişilemeyen veri adresi siteyi artık kilitlemiyor, en fazla 3 sn bekleyip sitenin kendi kopyasına geçiyor.","Açılış takılırsa boş ekran yerine \"Tekrar dene\" düğmesi çıkıyor."]},
  {v:"1.21.2", d:"4 Kasım 2026", items:["Davet mesajında bu gecenin ilk kilit saati ve deneme haftası bilgisi yazıyor.","Mail adresi onaylanmamış olanlara daha açık bir hatırlatma: neden gerekli olduğu ve kodun nasıl girileceği."]},
  {v:"1.21.1", d:"4 Kasım 2026", items:["Profil → Ayarlar'ın en altında \"Profilimi sil\": hesabını ve bütün verini kalıcı olarak silebilirsin.","Giriş ekranında \"Giriş yapan\" kartındaki fotoğraf artık yuvarlak, basık görünmüyor."]},
  {v:"1.21.0", d:"4 Kasım 2026", items:["Üst çubukta İstekler düğmesi: sorun, istek, öneri ya da soru yaz; doğrudan lig yöneticisinin mailine gider, yönetici yanıtlayınca cevap senin mailine gelir."]},
  {v:"1.20.0", d:"4 Kasım 2026", items:["Otomatik tahmin (eski adıyla yedek tahmin) kayıt sırasında zorunlu bir seçim oldu; Profil → Ayarlar'ın en üstünde açık/kapalı durumu görünüyor.","Kurallar ve Puanlama rehberi baştan gözden geçirildi: otomatik tahmin, deneme haftası, sohbet, mail ve konferans sıralaması puanları eklendi; playoff'ta neyin katlandığı netleşti."]},
  {v:"1.19.5", d:"4 Kasım 2026", items:["Düzeltme: deneme haftası penceresindeki \"Anladım, oynamaya başla\" düğmesi pencereyi kapatmıyordu.","Bir pencere kapatılamaz durumda kalmasın diye her yeni pencere kilitsiz açılıyor."]},
  {v:"1.19.4", d:"4 Kasım 2026", items:["Kayıtta mail adresi artık atlanamıyor; onay kodu istersen sonra Profil → Ayarlar'dan girilebiliyor. Kod girilene kadar hiçbir mail gönderilmiyor.","Favori takım adımında Takımım sekmesi anlatılıyor.","Oyuncu adlarında son ek düzeltmesi: \"III\" yerine \"Murphy III\", \"Jr.\" yerine \"Jackson Jr.\" yazıyor."]},
  {v:"1.19.3", d:"4 Kasım 2026", items:["Güvenlik sorusu artık \"en sevdiğin\" takım ve oyuncuyu sormuyor: tahmin edilemesin diye seninle alakasız bir gizli takım ve gizli oyuncu seçmen isteniyor."]},
  {v:"1.19.2", d:"4 Kasım 2026", items:["Üstteki puan panosu az oyuncu varken de sıralama listesi olarak görünüyor (iki kişilik VS görünümü kalktı)."]},
  {v:"1.19.1", d:"4 Kasım 2026", items:["Deneme haftası boyunca en üstte sabit, kapatılamayan bir \"DENEME HAFTASI\" şeridi var; asıl lige kaç gün kaldığını yazıyor, dokununca açıklama açılıyor."]},
  {v:"1.19.0", d:"4 Kasım 2026", items:["Deneme haftası: 4–8 Kasım deneme ligi. Puanlar 9 Kasım pazartesi kendiliğinden sıfırlanır, profiller kalır; deneme tablosu Geçmiş ligler'e geçer. Üstte şerit ve ilk girişte açıklama penceresi var, 9 Kasım'da \"Lig başladı\" penceresi çıkar.","Düzeltme: lig sıfırlanınca önceki uzun vade turlarının puanları artık yeni lige taşınmıyor."]},
  {v:"1.18.0", d:"4 Kasım 2026", items:["Sohbette yanıtla: mesajın altındaki Yanıtla ile cevap ver; alıntıya dokununca asıl mesaja gidilir.","@etiketleme: @ yazınca oyuncu listesi açılır. Seni anan ya da sana yanıt veren mesaj vurgulu görünür, baloncukta @ işareti çıkar.","Yazıyor… göstergesi, gönderdikten sonra 2 dakika içinde düzenleme, tıklanabilir bağlantılar.","Yönetici bir mesajı sohbetin üstüne sabitleyebilir.","🔔 düğmesiyle sohbeti sessize al: baloncukta yalnızca seni anan mesajlar sayılır."]},
  {v:"1.17.2", d:"4 Kasım 2026", items:["Sohbette her mesaj grubunun üstünde gönderenin adı ve avatarı görünüyor; kendi mesajlarında \"(sen)\" yazıyor.","Sohbetteki 5 saniyede bir mesaj sınırı kalktı."]},
  {v:"1.17.1", d:"4 Kasım 2026", items:["Sohbette mesaj yokken görünen gereksiz \"Daha eski mesajlar\" düğmesi kalktı; sohbet açılamazsa açık bir uyarı çıkıyor."]},
  {v:"1.17.0", d:"4 Kasım 2026", items:["Lig sohbeti: sağ alttaki baloncuktan herkesin yazdığı ortak sohbete gir. Mesajlar canlı akar, okunmamış mesaj sayısı baloncukta görünür.","Mesajlara emoji tepkisi bırakabilir, kendi mesajını silebilirsin. Mesaj en fazla 500 karakter.","Sert küfür koruması: küfürler, kısaltmaları (amk, aq, oç, sg, mk…) ve harf oyunlarıyla yazılmış hâlleri sohbette ve maç yorumlarında yazılamıyor."]},
  {v:"1.16.1", d:"4 Kasım 2026", items:["Üst çubukta Davet et düğmesi: sana özel davet linkini gösteriyor; tek dokunuşla kopyala, WhatsApp'ta gönder ya da paylaş."]},
  {v:"1.16.0", d:"4 Kasım 2026", items:["Üst çubukta Kurallar'ın yanında ayrı bir Puanlama düğmesi: puan rehberi tek dokunuşla açılıyor.","Gecenin sorusu yenilendi (5 Kasım'dan itibaren): sorudaki sayı gecenin maç sayısına göre seçiliyor, cevap yaklaşık yarı yarıya. \"Ev sahipleri bütün maçlarını kazanır mı?\" gibi neredeyse kesin sorular kalktı."]},
  {v:"1.15.0", d:"4 Kasım 2026", items:["Profil analizi: sayıyla fark tahmininde ±3 tutturma oranı, ortalama şaşma ve farkı az mı çok mu tahmin ettiğin.","Puanların nereden geldi ve sezon özeti: sürpriz ekini, devamlılık bonusunu ve yedek tahmini ayrı gösteriyor.","Tahminler'de gece özeti: Gecenin sürprizi ve onu bilenler.","Alt bilgideki puan özeti güncellendi, puanlama rehberine bağlantı."]},
  {v:"1.14.1", d:"4 Kasım 2026", items:["Puanlama rehberi: bütün puan kuralları örnekleriyle tek yerde (Kurallar'dan da açılır).","Fark kaydırıcısı boşken de diğerleriyle aynı görünüyor."]},
  {v:"1.14.0", d:"4 Kasım 2026", items:["Sürpriz kademesi: ESPN'in şans vermediği takımı bilirsen kazanan puanı +2 (%33 ve altı) ya da +3 (%20 ve altı). Banko 2 kat, kazanan puanı en fazla 4.","Takım düğmelerinde ESPN'in maç önü kazanma şansı ve sürpriz puanı görünüyor."]},
  {v:"1.13.0", d:"3 Kasım 2026", items:["Fark artık kaydırıcıyla sayı olarak seçiliyor; gerçek farka 3 sayı ya da daha yakınsan +1.","Yedek tahmin (isteğe bağlı): unuttuğun gecede ESPN favorileri girer, her 2 doğru kazanan 1 puan.","Devamlılık bonusu: haftada en az 4 gece oynayana +2.","Hiç tahmin yapmamış oyunculara ilk maçta adım adım rehber.","Yönetim paneli: her oyuncunun oynadığı gece sayısı ve son girişi."]},
  {v:"1.12.0", d:"3 Kasım 2026", items:["Daha hızlı açılış: sitenin kendi dosyaları telefondaki kopyadan anında açılıyor, yeni sürüm arka planda iniyor.","Sakatlık listesi, kadrolar ve oyuncu listesi ilk ekran çizildikten sonra yükleniyor.","Fotoğraf sunucusuna ve sitenin koduna önceden bağlanılıyor."]},
  {v:"1.11.3", d:"3 Kasım 2026", items:["Görsel hizalar: kürsüde isimler aynı hizada, takım liderleri kartları eşit boyda, oyuncu arama seçicileri ekrandan taşmıyor, filtre düğmeleri alt satıra geçiyor, puan şeridi telefonda kesilmiyor, puan tablosunda takım adları iki satıra kadar görünüyor."]},
  {v:"1.11.2", d:"3 Kasım 2026", items:["Telefonda dokunuşlar düzeldi: canlı veri gelince ekran parmağının altında değişmiyor, çubuklar yanlışlıkla açılıp kapanmıyor, hızlı dokunuşlar yakınlaştırmaya dönüşmüyor.","İnce şeritte önündeki ve arkandaki rakiple puan farkı."]},
  {v:"1.11.1", d:"3 Kasım 2026", items:["Avatar artık yalnızca basketbolcu fotoğrafı olabiliyor; profilde istediğin oyuncuyu arayıp seçebilirsin.","Diğer sekmelerdeki ince puan şeridi daha anlaşılır: lider, senin sıran ve puanın."]},
  {v:"1.11.0", d:"3 Kasım 2026", items:["Gecenin kazananı gece bitince sahneye çıkıyor, puan tablosunda satırı parlıyor.","Sıralama: Sezon yarışı — gece gece puanlarla çubuk yarışı, Oynat'a bas.","Oyuncu kartı: takım logosu, son 10 maçın sayı grafiği, 10 maçlık günlük, sakatlık notu ve ligde kaç kez skorer seçildiği.","Boş ekranlar çizimli ve yönlendiren hale geldi.","Rozetler: ilerleme çubuğu ve ligde kaç kişide olduğu."]},
  {v:"1.10.3", d:"3 Kasım 2026", items:["Takım sayfasındaki son maç tarihleri sitenin geri kalanı gibi ABD tarihine göre.","Gece kazananı yıldızının rengi her avatarda okunur."]},
  {v:"1.10.2", d:"3 Kasım 2026", items:["İngilizce arayüzde kalan Türkçe metinler çevrildi."]},
  {v:"1.10.1", d:"3 Kasım 2026", items:["Renk düzeltmelerinin herkese yüklenmesi için sürüm yenilendi; sakatlık rozetleri anlamına göre renkli."]},
  {v:"1.10.0", d:"3 Kasım 2026", items:["Mobilde aşağı kaydırınca üst çubuk ve alt menü saklanıyor, yukarı kaydırınca geri geliyor.","Puan tablosu tam haliyle Bu Gece ve Sıralama'da; diğer sekmelerde tek satırlık şerit, dokununca açılıyor.","İngilizce çeviriler ayrı dosyada; Türkçe kullananlar için site daha hafif.","Stil dosyası ve yazı tipleri sadeleşti.","Renk zıtlığı: takım temasının vurgu rengi ve oyuncu renkleri her temada okunur hale getirildi."]},
  {v:"1.9.3", d:"3 Kasım 2026", items:["Mobilde dokunma alanları büyüdü (gün okları, isimler, alt bilgi bağlantıları).","Günün oyuncusu ve gecenin sorusunda seçmeyenler tek satırda.","NBA sekmesinde son açtığın bölüm hatırlanıyor.","Takım logoları daha hafif, sayfa daha hızlı açılıyor."]},
  {v:"1.9.2", d:"3 Kasım 2026", items:["1.9.1'deki açılmama hatası düzeltildi."]},
  {v:"1.9.1", d:"3 Kasım 2026", items:["Seçili düğmelerde okunmayan yazı rengi düzeldi.","NBA → Oyuncu ara: istediğin istatistiğe göre sırala; takım, konferans, çaylak ve bu gece oynayanlar filtreleri.","Sezon ödülleri gerçek adlarıyla; finalistler artık Eastern ve Western Conference Champion.","Uzun vadeden konferans sıralaması kaldırıldı.","Kurallar ve açıklamalar son değişikliklere göre güncellendi."]},
  {v:"1.9.0", d:"3 Kasım 2026", items:["Sakatlıklar artık sitenin her yerinde aynı kaynaktan geliyor; ESPN'in notunda \"oynamayacak\" yazan oyuncu da oynamıyor görünür.","Uzun vadeye NBA şampiyonu (+10) ve finalistler (+5) eklendi.","Üstte küçük arama: kişi, takım ya da oyuncu.","Maç kartında oynamayanların adları ve iki takımın son karşılaşması.","Profilde \"Puanların nereden geldi\" ve \"Sezon özeti\".","NBA → Oyuncular: iki oyuncuyu karşılaştır.","Sıralama: Sezon arşivi.","Takımım: kadroyu istediğin istatistiğe göre sırala."]},
  {v:"1.8.0", d:"3 Kasım 2026", items:["Yeni sekme: Takımım. Favori takımının maçları, takvimi, kadrosu, sakatları, takım liderleri ve ligin o takımdaki tahmin karnesi tek yerde.","Formda olanlar: sayı, ribaund, asist ve verimlilik kategorileri.","Takvim NBA sekmesinden Takımım'a taşındı."]},
  {v:"1.7.0", d:"3 Kasım 2026", items:["Gecenin sorusu artık 21 soruluk havuzdan geliyor; aynı soru 3 hafta boyunca tekrar etmiyor, bazıları zor (ör. biri 45 atar mı?).","Günün oyuncusu +3.","2 kat puanlı maçlarda yanan banko yine -1.","Fark baremleri: 1-3 · 4-7 · 8-12 · 13-19 · 20+.","Eşit puanda sıra: önce gece birinciliği, sonra kazanan puanı.","Ayın tahmincisi ödülü +1.","Hepsi 4 Kasım gecesinden itibaren geçerli; eski geceler değişmedi."]},
  {v:"1.6.1", d:"3 Kasım 2026", items:["NBA sekmesindeki aylık takvimin bozuk görünümü düzeldi."]},
  {v:"1.6.0", d:"3 Kasım 2026", items:["Mail onayı artık zorunlu değil; onaylamadan da oynayabilirsin, ama site ara ara hatırlatır.","Onay ve şifre sıfırlama kodları 3 saat geçerli.","Mailler sadeleşti ve azaldı: günde en fazla bir özet maili gelir (gerekirse bir de acil sakatlık uyarısı)."]},
  {v:"1.5.2", d:"3 Kasım 2026", items:["Puan durumunda takım adları üstte ve büyük, gerçek isimler altta.","Grafiklerde berabere olanların isimleri ve puanları artık üst üste binmiyor."]},
  {v:"1.5.1", d:"3 Kasım 2026", items:["İngilizce arayüz büyük ölçüde tamamlandı: tarihler, kayan şerit, gecenin manşeti, hata mesajları ve açıklamalar da çevriliyor."]},
  {v:"1.5.0", d:"3 Kasım 2026", items:[
    "Tahminler sekmesinin üstünde gecenin özeti: en iyi tahmin, en çok yanılan, en çok seçilen takım ve bankoların durumu.",
    "Çoğunluktan ayrıldığın maçlarda \"Sen tek başına … dedin\" ya da \"Azınlıktasın\" etiketi.",
    "Telefonda maç kutuları alt alta; kazanan taraf üstte geniş.",
    "Maç başlığına dokununca kutu skoru açılıyor; takım kutularında oyuncular aldıkları puana göre sıralı.",
    "Tarih oklarıyla önceki gecelerin tahminleri gezilebiliyor.",
    "Tahmin geçmişi ayrıntılandı: seriler, banko karnesi, en iyi gece, gece gece puan grafiği, takım filtresi, gece gece gruplama ve maç sonuçlarıyla ESPN favorisi."]},
  {v:"1.4.1", d:"3 Kasım 2026", items:[
    "Tahminler sekmesinde her maçın altında farkın kaç sayı ve hangi baremde bittiği ile en skorer büyük yazıyla görünüyor.",
    "Herkesin tahmin geçmişi: Tahminler sekmesinde bir oyuncuya ya da profilde İstatistik'teki düğmeye dokun. Özet ve Bildikleri / Bilemedikleri / Bankolar filtreleri var."]},
  {v:"1.4.0", d:"3 Kasım 2026", items:[
    "İngilizce arayüz: sayfanın altındaki ya da giriş ekranındaki \"English\" ile geçebilirsin (çoğu ekran çevrildi).",
    "Sayfanın altında \"Sorun bildir\": yazdığın mesaj sürüm ve cihaz bilgisiyle yöneticiye iletilir.",
    "Yönetim panelinde oyuncu durumu (kim kaç gündür oynamıyor, mail onayı, takım adı) ve gelen sorun bildirimleri.",
    "Lig sıfırlanırken döneme ad verilebiliyor; arşive puanlar, ödüller ve uzun vade puanları da kaydediliyor.",
    "Lig verileri her hafta otomatik olarak yedekleniyor."]},
  {v:"1.3.0", d:"3 Kasım 2026", items:[
    "Uzun vadeye konferans sıralaması eklendi: Doğu ve Batı'nın ilk 6'sını sırala (tam yer +2, bir sıra şaşma +1). 1 Aralık'ta kilitlenir.",
    "Lig ödülleri: her ay sonunda Ayın tahmincisi (+1), Banko ustası, Sürpriz avcısı, Skorer ustası ve Fark ustası (+2'şer) seçilir; puanlar sıralamaya eklenir.",
    "Ödüller yarışma programı gibi bir tören ekranıyla tek tek açılır; Sıralama sekmesinden tekrar izlenebilir."]},
  {v:"1.2.0", d:"3 Kasım 2026", items:[
    "Profil → İstatistik'te kişisel analiz: en iyi ve en kötü bildiğin takımlar, ev/deplasman isabetin, fark aralıkların, son bankoların.",
    "Oyuncu kartında \"Karşılaştır\": iki oyuncuyu sayı, ribaund, asist, isabet yüzdeleri ve son 5 maçla yan yana gör.",
    "Bu Gece sekmesinde canlı akış: çeyrek sonları, son 2 dakikada yakın maçlar, uzatmalar ve biten maçlar.",
    "NBA sekmesine takvim eklendi: favori takımının maçları, NBA Kupası geceleri ve uzun vade kilit günleri."]},
  {v:"1.1.0", d:"3 Kasım 2026", items:[
    "Kilit açılınca her maçta kimin hangi takımı seçtiği yüzde olarak görünüyor; azınlıkta kalıp bilenler öne çıkıyor.",
    "Profilden bir oyuncuyu rakibin yapabilirsin: sıralamada ve maç kartlarında onunla aranızdaki fark görünür.",
    "Sıralama sekmesine gece gece sıralama grafiği eklendi.",
    "İstatistik sekmesinde ESPN'in favorisiyle kendi tahminlerini karşılaştırabilirsin.",
    "Maç önü ayrıntılarına iki takımın bu sezonki maçları ve sayı ortalamaları eklendi.",
    "Sürüm numaraları artık 1.1.0 biçiminde; her yenilik burada listelenir."]},
  {v:"1.0.0", d:"Ekim–Kasım 2026", items:["Günlük tahminler, uzun vade, NBA Kupası, Tahminler sekmesi ve daha önceki her şey (eski v1–v33 sürümleri)."]},
];
// İstekler: sorun, istek / öneri, soru → reports/{id}; arka plan görevi yöneticinin mailine yollar (yanıt, bildirenin onaylı adresine gider)
const REP_KINDS = [["sorun","🐞 Sorun / hata"],["istek","💡 İstek / öneri"],["soru","❓ Soru"],["diger","💬 Diğer"]];
function openReport(kind){
  S.repKind = kind || S.repKind || "";
  const mailOk = S.contact?.verified && S.contact?.email;
  openSheet(`<h3 id="shTitle">İstekler ve sorunlar</h3><p class="muted">Bir sorun mu var, bir şey mi istiyorsun, aklına bir soru mu takıldı? Yaz, doğrudan lig yöneticisinin mail kutusuna gider. ${mailOk?`Cevap <b>${esc(S.contact.email)}</b> adresine gelebilir.`:`Mail adresini onaylarsan cevap doğrudan mailine gelebilir.`}</p>
    <div class="rep-k">${REP_KINDS.map(([k,l])=>`<button type="button" data-rk="${k}" aria-pressed="${S.repKind===k}">${l}</button>`).join("")}</div>
    <textarea id="repText" class="adm-in" rows="6" maxlength="1000" placeholder="Ör. Uzun vade sekmesinde oyuncu seçince ekran donuyor · Ör. Maç sonu skor kartı sohbete düşsün"></textarea>
    <small class="muted" id="repCnt" style="display:block;text-align:right">0/1000</small>
    <p class="muted" style="font-size:12.5px;margin:4px 0 0">Sürüm, cihaz ve açık sekme bilgisi sorunu bulmak için otomatik eklenir.</p>
    <p class="err" id="repErr"></p><button class="btn-primary" id="repSend" type="button">Gönder</button>`);
  $("#sheet .rep-k").onclick=e=>{ const b=e.target.closest("[data-rk]"); if(!b) return; S.repKind=b.dataset.rk; $$("#sheet [data-rk]").forEach(x=>x.setAttribute("aria-pressed", x===b)); $("#repErr").textContent=""; };
  $("#repText").oninput=()=>{ $("#repCnt").textContent=`${$("#repText").value.length}/1000`; };
  $("#repSend").onclick=async()=>{ const t=$("#repText").value.trim();
    if(!S.repKind) return $("#repErr").textContent="Önce ne tür bir mesaj olduğunu seç.";
    if(t.length<5) return $("#repErr").textContent="Biraz daha ayrıntı yaz.";
    if(chatProblem(t)) return $("#repErr").textContent="Mesajda küfür ya da hakaret var, gönderilmedi.";
    $("#repSend").disabled=true;
    try{ await setDoc(doc(S.db,"reports",randHex(10)), {uid:S.uid, kind:S.repKind, text:t, v:VERSION, tab:S.tab||"", ua:navigator.userAgent.slice(0,180), w:innerWidth, at:serverTimestamp()});
      S.repKind=""; closeSheet(); toast("Teşekkürler, mesajın yöneticiye iletildi."); }
    catch(e){ $("#repErr").textContent="Gönderilemedi, tekrar dene."; $("#repSend").disabled=false; } };
}
function openNews(all=false, since=null){
  if(BETA.on) return betaNews(all, since);
  const nw = since ? CHANGELOG.filter(c=>!c.quiet && verNum(c.v)>verNum(since)) : [];
  const list = all ? CHANGELOG : nw.length ? nw : CHANGELOG.slice(0,1);
  openSheet(`<h3 id="shTitle">Yenilikler</h3>${list.map(c=>`<div class="news"><div class="news-h"><b>Sürüm ${c.v}</b><small>${c.d}</small></div><ul>${c.items.map(x=>`<li>${esc(x)}</li>`).join("")}</ul></div>`).join("")}
    ${all?"":`<button class="linkish" id="newsAll" type="button">Önceki sürümler</button>`}<button class="btn-primary" id="newsOk" type="button" style="margin-top:10px">Tamam</button>`);
  $("#newsOk").onclick=()=>closeSheet(); $("#newsAll")?.addEventListener("click", ()=>openNews(true));
}
function maybeNews(){
  const seen=lsGet("newsSeen");
  if(!seen){ lsSet("newsSeen", VERSION); return; }   // ilk kez gelen için gösterme
  if(seen===VERSION) return;
  if(CHANGELOG[0]?.v===VERSION && CHANGELOG[0].quiet){ lsSet("newsSeen", VERSION); return; }
  if(!CHANGELOG.some(c=>!c.quiet && verNum(c.v)>verNum(seen))){ lsSet("newsSeen", VERSION); return; }   // yeni not yoksa pencere açılmaz
  if(BETA.on && !lsGet("bIntroSeen")){ lsSet("newsSeen", VERSION); return; }   // yeni görünümün tanıtımı açılacak; aynı anda yenilikler penceresi çıkmasın   // sessiz sürüm: pencere açılmaz, Yenilikler listesinde durur
  // 1.47.1: Yenilikler kendiliğinden en fazla 20 saatte bir açılır; arada çıkan bütün sürümler tek pencerede birlikte gösterilir
  if(Date.now() - +(lsGet("newsPopAt")||0) < 20*36e5) return;
  autoPop(5, ()=>lsGet("newsSeen")!==VERSION, ()=>{ lsSet("newsSeen", VERSION); lsSet("newsPopAt", String(Date.now())); openNews(false, seen); });
}
const verNum = v => String(v||"0").split(".").reduce((t,x)=>t*1000+(+x||0),0);
// 1.30.1 güvenlik: kullanıcıdan gelen takım kısaltması / oyuncu numarası adrese girmeden temizlenir
const safeId = v => String(v??"").replace(/[^0-9A-Za-z_-]/g,"");
const LOGO_SMALL = a => IS_EL ? (EL_CREST[a]||"") : `logos/${safeId(a).toLowerCase()}.png`;
const LOGO_FULL  = a => `https://a.espncdn.com/i/teamlogos/nba/500/${safeId(a).toLowerCase()}.png`;
document.addEventListener("error", e => {
  const img = e.target;
  if(!(img instanceof HTMLImageElement)) return;
  if(img.classList.contains("av-img") && !img.classList.contains("logo")){ img.closest(".av")?.classList.remove("has-img"); img.remove(); return; }
  const src = img.getAttribute("src") || "";
  const local = /^logos\/([a-z]+)\.png$/i.exec(src);
  if(local){ img.src = LOGO_FULL(local[1]); return; }
  const espn = /teamlogos\/nba\/500\/([a-z]+)\.png/i.exec(src);
  if(espn){
    const b = document.createElement("span");
    b.className = "logo-fb"; b.textContent = espn[1].toUpperCase();
    b.style.width = (img.width||28)+"px"; b.style.height = (img.height||28)+"px";
    img.replaceWith(b); return;
  }
  // oyuncu fotoğrafı vb. yüklenemezse boş gri kutu kalsın
  img.removeAttribute("src"); img.style.visibility = "hidden";
}, true);
const TA_FIX = {SA:"SAS", NO:"NOP", GS:"GSW", NY:"NYK", UTAH:"UTA", WSH:"WAS"};
const TA = a => TA_FIX[a] || a;   // yalnızca ekranda; veri ve dosya adları ESPN kısaltmasıyla kalır
const escA = a => esc(TA(String(a??"")));
const esc = s => String(s??"").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const bucket = m => m<=5?"1-5":m<=10?"6-10":m<=15?"11-15":"16+";
const bucket2 = m => m<=3?"1-3":m<=7?"4-7":m<=12?"8-12":m<=19?"13-19":"20+";
const isRules2 = g => g.day ? g.day>=RULES2_FROM : g.start>=PERGAME_FROM;
const marginsFor = g => isRules2(g) ? MARGINS2 : MARGINS;
const bucketOf = (g, m) => isRules2(g) ? bucket2(m) : bucket(m);
// tahmindeki barem hangi düzendeyse onunla karşılaştır (yeni kurala geçişte eski seçimler bozulmasın)
const MARGIN_TOL = 3, MARGIN_MAX = IS_EL ? 30 : 40;   // EuroLeague maçları daha az sayılı; kaydırıcı 30+ ile biter
// 1.23.0: asıl ligden (9 Kasım 2026) itibaren farkı tam bilen +1 ek puan alır (fark puanı 2). "40+" tam sayılmaz.
const EXACT_FROM = "20261109";
const marginExact = (label, m, day) => (day||"") >= EXACT_FROM && /^\d+$/.test(String(label)) && +label < MARGIN_MAX && +label === m;
const marginHit = (label, m) => /^\d+$/.test(String(label)) ? (+label>=MARGIN_MAX ? m>=MARGIN_MAX-MARGIN_TOL : Math.abs(+label-m)<=MARGIN_TOL) : MARGINS2.includes(label) ? bucket2(m)===label : bucket(m)===label;
const dpValue = day => day>=RULES2_FROM ? 3 : 2;
// Sürpriz kademesi (4 Kasım 2026'dan itibaren): ESPN'in maç önü şansı %20 ve altı +3, %33 ve altı +2, üstü +1.
// Banko bunu 2 katına çıkarır; kazanan puanı (kupa/playoff katıyla birlikte) en fazla 4 olur. scripts/sync.py ile aynı.
const TIER_FROM = "20261104", WIN_CAP = 4;
function oddsTag(g, abbr){
  const h=homeProb(g); if(h==null || isNaN(h)) return "";
  const hp=Math.round(h*100), p=abbr===g.home.abbr ? hp : 100-hp, t=tierOf(g, abbr);
  return `<span class="odds ${t>1?"t"+t:""}" title="${IS_EL?"Maç önü kazanma şansı (puan durumuna göre)":"ESPN maç önü kazanma şansı"}"><b>%${p}</b>${t>1?`<em>+${t}</em>`:""}</span>`;
}
function homeProb(g){
  if(g.hp!=null) return +g.hp;
  const s=S.sums?.[g.id]?.data; const pr=s?.predictor?.homeTeam?.gameProjection;
  if(pr!=null && pr!=="") return +pr/100;
  const wp=s?.winprobability?.[0]?.homeWinPercentage; return wp!=null ? +wp : null;
}
const gameDayOf = g => g.day || ymd(new Date(new Date(g.start).getTime()-8*36e5));
function tierOf(g, abbr){
  if(gameDayOf(g) < TIER_FROM) return 1;
  const h=homeProb(g); if(h==null || isNaN(h)) return 1;
  const p = abbr===g.home.abbr ? h : 1-h;
  return p<=0.20 ? 3 : p<=0.33 ? 2 : 1;
}
const slug = s => s.toLocaleLowerCase("tr").replace(/[çğıöşü]/g, c => ({ç:"c",ğ:"g",ı:"i",ö:"o",ş:"s",ü:"u"}[c])).replace(/[^a-z0-9]/g, "");
const weekKey = s => { const d = parseYmd(s); const w = (d.getUTCDay()+6)%7; d.setUTCDate(d.getUTCDate()-w); return ymd(d); };
// 4 Kasım 2026 gecesinden itibaren her maçın tahmini kendi maçı başlamadan 10 dk önce kilitlenir (rakiplerin
// seçimi o an açılır). Banko, günün oyuncusu ve gecenin sorusu gecenin ilk maçından 10 dk önce kilitlenir.
// g.lock = bu maçın kilidi, g.nightLock = gecenin kilidi, g.lockBase = Firestore'a yazılan "start" (kural 10 dk düşer).
const LOCK_GAP = 10*6e4, PERGAME_FROM = Date.UTC(2026,10,4,12), GAP_FROM = Date.UTC(2026,10,3,12);
// Yönetici bir maçın kilidini uzatabilir (lockExt/{maçId}.until): o süre dolana kadar maç başlamış olsa da tahmin açık
const started = g => (g.extUntil && Date.now() < g.extUntil) ? false : (g.state !== "pre" || Date.now() >= g.lock.getTime());
// NBA Kupası maçları 4 Kasım gecesinden itibaren 2 kat puan (playoff da 2 kat)
const CUP2X_FROM = "20261104";
const multOf = g => g.seasonType===3 ? 2 : (g.cup && (g.day ? g.day>=CUP2X_FROM : g.start>=PERGAME_FROM)) ? 2 : 1;
const CUP_STAGE = {"Group Play":"Grup maçı","Quarterfinal":"Çeyrek final","Quarterfinals":"Çeyrek final","Semifinal":"Yarı final","Semifinals":"Yarı final","Championship":"Final"};
const cupStageTR = st => CUP_STAGE[st] || (st ? st : "Kupa maçı");
const cupTag = g => g.cup ? `<span class="cup-tag">${ICON.cup}NBA Kupası · ${esc(cupStageTR(g.cupStage))}${multOf(g)===2?" · <b>2× puan</b>":""}</span>` : "";
const lockedMsg = g => g.perGame ? "Bu maçın tahmini kilitlendi (maçtan 10 dk önce)." : "Tahminler kilitlendi.";
// renk katılma sırasına sabit: herkes aynı oyuncuyu aynı renkte görür
const PKEYS = ["p0","p1","p2","p3","p4","p5","p6","p7","p8","p9","p10","p11","p12","p13","p14","p15","p16","p17","p18","p19"];   // 1.32.0: 20 renk
const col = uid => { const c=S.players[uid]?.color; return PKEYS.includes(c) ? `var(--${c})` : PCOL[Math.max(0, (S.colorOrder||S.order).indexOf(uid)) % PCOL.length]; };
// eski kayıtlarda küçük harfle başlayan adlar ekranda büyük harfle görünsün
const pname = uid => { const n=S.players[uid]?.name; return n ? n.charAt(0).toLocaleUpperCase("tr")+n.slice(1) : "?"; };
function toast(msg, ms=2600){ const t=$("#toast"); t.textContent=msg; t.classList.remove("hide"); clearTimeout(t._t); t._t=setTimeout(()=>t.classList.add("hide"), ms); }
// Her istek en fazla ms kadar bekler; takılan bağlantı (ör. mobil operatörde yavaş ya da engelli bir adres) siteyi kilitlemesin
async function getJSON(url, ms=10000){
  const ac = typeof AbortController==="function" ? new AbortController() : null, t = ac ? setTimeout(()=>ac.abort(), ms) : 0;
  try{ const r = await fetch(url, {cache:"no-store", ...(ac?{signal:ac.signal}:{})}); if(!r.ok) throw new Error(r.status); return await r.json(); }
  finally{ clearTimeout(t); }
}
// EuroLeague'in önbelleği (Cloudflare) bazen tarayıcı izni (CORS) başlığı olmayan bir kopyayı saklıyor; o zaman
// adres 10 dakikalık bir ekle değiştirilip yeniden denenir (ek, önbellekte yeni bir kopya açar)
const elFetch = url => getJSON(url).catch(e => /euroleague\.net/.test(url) && e?.name!=="AbortError"
  ? getJSON(url + (url.includes("?")?"&":"?") + "_=" + Math.floor(Date.now()/6e5)) : Promise.reject(e));
const withTimeout = (p, ms) => Promise.race([p, new Promise(r=>setTimeout(()=>r("timeout"), ms))]);
async function espn(path){
  if(IS_EL) return elEspn(path);
  let err;
  for(const b of ESPN_BASES){ try{ return await getJSON(b+path); }catch(e){ err=e; } }
  throw err;
}

// Arayüz simgeleri: hepsi aynı çizgi tarzında (emojiler yalnızca avatar, tepki ve şeritte)
const IC = (d, cls="ic") => `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICON = {
  cup: IC('<path d="M8 21h8M12 17v4M7 4h10v4a5 5 0 0 1-10 0z"/><path d="M17 5h3v2a3 3 0 0 1-3 3M7 5H4v2a3 3 0 0 0 3 3"/>', "ic ic-s"),
  shield: IC('<path d="M12 3l8 3v6c0 4.5-3.4 8.3-8 9-4.6-.7-8-4.5-8-9V6z"/>'),
  bolt: IC('<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>'),
  cards: IC('<rect x="7" y="3" width="13" height="17" rx="2"/><path d="M4 7v12a2 2 0 0 0 2 2h9"/>'),
  list: IC('<path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01"/>'),
  tools: IC('<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4z"/>'),
  link: IC('<path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1"/><path d="M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1"/>'),
  megaphone: IC('<path d="M3 11v2a1 1 0 0 0 1 1h3l6 4V6L7 10H4a1 1 0 0 0-1 1zM17 8a5 5 0 0 1 0 8"/>'),
  mail: IC('<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 7l9 6 9-6"/>'),
  palette: IC('<path d="M12 3a9 9 0 1 0 0 18c1 0 1.5-.8 1.5-1.6 0-.5-.3-.9-.3-1.4 0-.8.6-1.5 1.5-1.5H17a4 4 0 0 0 4-4c0-5-4-9.5-9-9.5z"/><circle cx="7.5" cy="11" r="1"/><circle cx="10" cy="7" r="1"/><circle cx="15" cy="7.5" r="1"/>'),
  star: IC('<path d="M12 3l2.8 5.7 6.2.9-4.5 4.4 1 6.2L12 17.3 6.5 20.2l1-6.2L3 9.6l6.2-.9z"/>'),
  question: IC('<circle cx="12" cy="12" r="9"/><path d="M9.5 9a2.5 2.5 0 1 1 3.5 2.3c-.6.3-1 .9-1 1.6V14M12 17.5h.01"/>'),
  download: IC('<path d="M12 4v11M7 10l5 5 5-5M5 20h14"/>'),
  medal: IC('<circle cx="12" cy="15" r="5"/><path d="M8.5 11L6 3h4l2 5 2-5h4l-2.5 8"/>'),
  home: IC('<path d="M4 11l8-7 8 7v9a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z"/>', "ic ic-s"),
  plane: IC('<path d="M10 14l-6 2 1 2 6-1 3 5h2l-1-6 5-2a1.5 1.5 0 0 0-1-2.8L14 13l-4-8H8l2 7"/>', "ic ic-s"),
  chev: IC('<path d="M9 6l6 6-6 6"/>', "ic ic-s"),
  edit: IC('<path d="M4 20h4L19 9l-4-4L4 16z"/>', "ic ic-s"),
};
/* ====================================================== dil (İngilizce) */
// Site Türkçe yazılır; İngilizce seçilirse ekrandaki metinler bu sözlükle çevrilir (tam eşleşme + kalıplar).
// Sözlükte olmayan metin Türkçe kalır. Yeni metin eklerken buraya da eklemek yeterli.
const LANG = (()=>{ try{ return localStorage.getItem("lang")||"tr"; }catch(e){ return "tr"; } })();
function setLang(l){ try{ localStorage.setItem("lang", l); }catch(e){} location.reload(); }
// İngilizce sözlük i18n/en.json'da; yalnızca İngilizce seçilince yüklenir.
const EN = UI_EN ? await fetch("i18n/en.json?v="+(window.BUILD||"")).then(r=>r.json()).catch(()=>({})) : {};
const EN_RX = [
  [/^Kilide (\d+) sa (\d+) dk kaldı$/, "$1 h $2 min to lock"], [/^Kilide (\d+) dk kaldı$/, "$1 min to lock"],
  [/^Kilide (\d+) gün (\d+) sa$/, "$1 d $2 h to lock"], [/^Kilide (\d+) sa$/, "$1 h to lock"],
  [/^(\d+) maç eksik$/, "$1 games missing"], [/^(\d+) dk sonra$/, "in $1 min"], [/^(\d+) saat sonra$/, "in $1 h"], [/^(\d+) gün sonra$/, "in $1 days"],
  [/^(\d+)\. sırada · (\d+) puan/, "#$1 · $2 pts"], [/^(\d+) puan$/, "$1 pts"], [/^\+(\d+) puan$/, "+$1 pts"], [/^(\d+) maç$/, "$1 games"],
  [/^(.+) gecesi$/, "night of $1"], [/^(\d+) oyuncunun seçimi$/, "picks of $1 players"], [/^(\d+)\/(\d+) tahmin yaptı$/, "$1/$2 picked"],
  [/^Seçimler (.+)'de açılır$/, "Picks open at $1"], [/^Sürüm (.+) · Yenilikler$/, "Version $1 · What's new"], [/^Sürüm (.+)$/, "Version $1"],
  [/^Adım (\d)\/5 · (.+)$/, "Step $1/5"], [/^(\d+) maç bu gece$/, "$1 games tonight"],
];

EN_RX.push(
  [/^(.+) \(ABD\)$/, "$1 (US)"], [/^(.+) önde$/, "$1 leads"], [/^Haftanın lideri (.+)$/, "Week leader $1"], [/^(\d+) gündür yok$/, "away $1 days"],
  [/^mail onaylı$/, "email verified"], [/^mail onaysız$/, "email not verified"], [/^mail yok$/, "no email"], [/^hiç oynamadı$/, "never played"],
  [/^Kilide (\d+) sa (\d+) dk var · (.+)'de, (.+) kilitlenir$/, "$1 h $2 min to lock · locks at $3"], [/^(.+)'de, maçtan 10 dk önce kilitlenir$/, "Locks at $1, 10 min before tip-off"],
  [/^(\d+) maç eksik$/, "$1 games missing"], [/^(\d+)\/(\d+) seçim$/, "$1/$2 picks"], [/^(\d+) biten maç\.?$/, "$1 finished games."], [/^(\d+) biten maç \(bu lig\)\.$/, "$1 finished games (this league)."],
  [/^Rakibin (.+)$/, "Your rival $1"], [/^Sezonda (\d+) puan öndesin · bu hafta (.+)$/, "$1 pts ahead this season · this week $2"], [/^Sezonda (\d+) puan gerisindesin · bu hafta (.+)$/, "$1 pts behind this season · this week $2"],
  [/^(\d+) puan · gece (\d+)\.(.*)$/, "$1 pts · #$2$3 that night"], [/^Kilit: (.+)\. O zamana kadar değiştirebilirsin; seçimler kilitten sonra herkese açılır\.$/, "Lock: $1. You can change until then; picks are revealed after the lock."],
  [/^Sen tek başına (.+) dedin$/, "Only you picked $1"], [/^Azınlıktasın \((.+)\)$/, "You're in the minority ($1)"], [/^(\d+) kez$/, "$1 times"], [/^(\d+)\/(\d+) tuttu$/, "$1/$2 hit"],
  [/^(\d+) oyuncunun seçimi$/, "picks of $1 players"], [/^Bu gece (\d+) maç var\.(.*)$/, "$1 games tonight.$2"], [/^Takım (\d+)-(\d+)$/, "Team $1-$2"], [/^takım (\d+)-(\d+)$/, "team $1-$2"],
  [/^(\d+) maçlık gece; eşik, cevap yarı yarıya olsun diye maç sayısına göre seçildi\.$/, "$1-game night; the number is set by tonight's game count so the answer is roughly 50/50."],
  [/^Biraz yavaş: (\d+) saniye sonra tekrar gönderebilirsin\.$/, "Slow down: you can send again in $1 s."], [/^Mesaj en fazla (\d+) karakter olabilir\.$/, "Messages can be up to $1 characters."],
  [/^(\d+) sayı$/, "$1 pts"], [/^(.+) baremi$/, "$1 range"], [/^Lige getirdiği: (.+)$/, "Brought in: $1"],
);
// tarih ve saatler İngilizce yazılsın






const EN_MON = {Ocak:"January",Şubat:"February",Mart:"March",Nisan:"April",Mayıs:"May",Haziran:"June",Temmuz:"July",Ağustos:"August",Eylül:"September",Ekim:"October",Kasım:"November",Aralık:"December"};
EN_RX.push(
  [/^Tümünü göster \((\d+)\)$/, "Show all ($1)"], [/^· (\d+) puan$/, "· $1 pts"], [/^· (\d+) maç$/, "· $1 games"],
  [/^Son 5 maçtaki (.+?) ortalaması; ▲ sezon ortalamasından ne kadar yüksek olduğu\.(.*)$/, (m,c)=>`Last-5-game average (${EN[c[0].toUpperCase()+c.slice(1)]||c}); ▲ how far above the season average.`],
  [/^(\w+) · çaylak$/, "$1 · rookie"], [/^(.+) maçları \(ABD tarihi; G\/M sonuç\)$/, "$1 games (US date; W/L result)"],
  [/^(Attığı|Yediği) sayı \(ort\.\)(?: · Ligde (\d+)\.)?$/, (m,k,r)=>`${k==="Attığı"?"Points scored":"Points allowed"} (avg.)${r?` · ${r}${["th","st","nd","rd"][(r%100>10&&r%100<14)?0:Math.min(r%10,4)%4]||"th"} in league`:""}`],
  [/^(Doğu|Batı) sırası$/, (m,c)=>`${c==="Doğu"?"East":"West"} seed`],
  [/^Haftanın oyuncusu · (.+)$/, "Player of the week · $1"], [/^Ayın ödülleri · (.+)$/, (m,x)=>"Monthly awards · "+x.split("-").map(v=>EN_MON[v]||v).join("–")],
  [/^(Ocak|Şubat|Mart|Nisan|Mayıs|Haziran|Temmuz|Ağustos|Eylül|Ekim|Kasım|Aralık) (\d{4})$/, (m,a,y)=>EN_MON[a]+" "+y],
  [/^(\d+)-(\d+) \(G-M\)(.*)$/, "$1-$2 (W-L)$3"],
  [/^Seçmeyen: (.+)$/, "No pick: $1"], [/^Ligde (\d+) kişide var$/, "$1 in the league have it"], [/^(.+) gecesi$/, (m,d)=>"Night of "+d], [/^Cevaplamayan: (.+)$/, "No answer: $1"],
);
EN_RX.push(
  [/^🏀 Zirvede (.+) var: (\d+) puan\. (.+) (\d+) puan geride\.$/, "🏀 $1 leads with $2 pts. $3 is $4 behind."],
  [/^🏀 Zirvede ortalık karışık: (.+) ve (.+) (\d+) puanla berabere\.?$/, "🏀 It's tight at the top: $1 and $2 tied on $3 pts."],
  [/^📆 Bu haftanın lideri (.+): (\d+) puan\.$/, "📆 This week's leader $1: $2 pts."],
  [/^🔥 (.+) üst üste (\d+) gecedir kazanıyor\. Durduran çıkacak mı\?$/, "🔥 $1 has won $2 nights in a row. Can anyone stop them?"],
  [/^⏳ Henüz tahmin yapmayanlar: (.+)\.$/, "⏳ No picks yet from: $1."],
  [/^❓ Gecenin sorusu: (.+)$/, (m,q)=>"❓ Question of the night: "+(EN[q]||q)],
  [/^👋 Ligimize hoş geldin, (.+)! Bol puanlı geceler\.$/, "👋 Welcome to the league, $1! Many high-scoring nights."],
  [/^👋 Ligimize hoş geldiniz: (.+) ve (.+)! Bol puanlı geceler\.$/, "👋 Welcome to the league: $1 and $2! Many high-scoring nights."],
  [/^📅 Bu gece (\d+) maç var\. Her maç başlamadan 10 dk önce kilitleniyor; ilk kilit (.+)\.$/, "📅 $1 games tonight. Each locks 10 min before tip-off; first lock $2."],
  [/^📅 Bu gece (\d+) maç var\. Tahminler (.+) itibarıyla kapanıyor\.$/, "📅 $1 games tonight. Picks close at $2."],
  [/^🏁 Bu gecenin (\d+) maçı bitti\. Skorlar sekmesine bir göz at\.$/, "🏁 All $1 games are over tonight. Check the Scores tab."],
  [/^📺 Bu gecenin maçları başladı\. Tahminler kapandı, herkesin seçimi artık görünüyor\.$/, "📺 Tonight's games have started. Picks are closed and everyone's choices are visible."],
  [/^🌙 Dün gece — (.+)$/, "🌙 Last night — $1"], [/^🌙 (.+) gecesi — (.+)$/, "🌙 Night of $1 — $2"],
);
function trText(t){
  const k=t.trim(); if(!k || !/[a-zçğıöşüİ]/i.test(k)) return null;
  if(EN[k]) return t.replace(k, EN[k]);
  for(const [rx,to] of EN_RX) if(rx.test(k)) return t.replace(k, k.replace(rx,to));
  return null;
}
function trNode(root){
  if(LANG!=="en") return;
  const w=document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {acceptNode:n=>n.parentNode && /^(SCRIPT|STYLE|TEXTAREA)$/.test(n.parentNode.nodeName) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT});
  const list=[]; while(w.nextNode()) list.push(w.currentNode);
  for(const n of list){ const v=trText(n.nodeValue); if(v!=null && v!==n.nodeValue) n.nodeValue=v; }
  if(root.querySelectorAll) for(const el of root.querySelectorAll("[placeholder],[title],[aria-label]")) for(const a of ["placeholder","title","aria-label"]){ const v=el.getAttribute(a); const t=v&&trText(v); if(t && t!==v) el.setAttribute(a,t); }
}
if(LANG==="en"){
  document.documentElement.lang="en";
  const mo=new MutationObserver(ms=>{ mo.disconnect(); for(const m of ms){ if(m.type==="characterData"){ const v=trText(m.target.nodeValue); if(v!=null && v!==m.target.nodeValue) m.target.nodeValue=v; } else m.addedNodes.forEach(n=>{ if(n.nodeType===3){ const v=trText(n.nodeValue); if(v!=null) n.nodeValue=v; } else if(n.nodeType===1) trNode(n); }); } start(); });
  const start=()=>mo.observe(document.body,{childList:true,subtree:true,characterData:true});
  trNode(document.body); start();
}

/* ====================================================== tema */
const ICON_MOON='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8z"/></svg>';
const ICON_SUN='<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/></svg>';
const isDark = () => { const t=document.documentElement.dataset.theme; return t ? t==="dark" : matchMedia("(prefers-color-scheme: dark)").matches; };
function paintTheme(){ const b=$("#theme"); b.innerHTML=isDark()?ICON_SUN:ICON_MOON; b.setAttribute("aria-label", isDark()?"Açık moda geç":"Koyu moda geç"); }
$("#theme").onclick = () => { const n=isDark()?"light":"dark"; document.documentElement.dataset.theme=n; try{localStorage.setItem("theme",n);}catch(e){} paintTheme(); if(typeof applyTheme==="function"){ applyTheme(); render(); } };
paintTheme();

/* ====================================================== ESPN verisi */
function parseGames(raw){
  const list = (raw.events||[]).filter(ev => ev.season?.type !== 1).map(ev => {
    const c = ev.competitions[0], st = ev.status||c.status||{}, ty = st.type||{};
    const side = k => {
      const x = c.competitors.find(p => p.homeAway===k) || {};
      return { abbr:x.team?.abbreviation, id:x.team?.id, name:x.team?.shortDisplayName, logo:LOGO_SMALL(x.team?.abbreviation||""),
               score: x.score!=null && x.score!=="" ? +x.score : null, winner:!!x.winner,
               rec:(x.records||[])[0]?.summary||"", ls:(x.linescores||[]).map(l=>l.displayValue ?? l.value) };
    };
    const sr = c.series && ev.season?.type===3 ? (() => {
      const byId = Object.fromEntries(c.competitors.map(p=>[String(p.team?.id), p.team?.abbreviation]));
      const wins = Object.fromEntries((c.series.competitors||[]).map(x=>[byId[String(x.id)]||String(x.id), +x.wins||0]));
      const abbrs = Object.values(byId).sort();
      return { key:`${ev.season?.year||""}${abbrs.join("-")}`, wins, need:Math.floor((+c.series.totalCompetitions||7)/2)+1, done:!!c.series.completed, summary:c.series.summary||"" };
    })() : null;
    const cupNote = (c.notes||[]).map(n=>n.headline||"").find(h=>/NBA Cup/i.test(h)) || "";
    return { id:safeId(ev.id), start:new Date(ev.date), state:ty.state, series:sr, cup:!!cupNote, cupStage:cupNote.replace(/^.*NBA Cup\s*-?\s*/i,""), detail:ty.shortDetail||"", typeName:ty.name||"",
             period:st.period||0, clock:st.displayClock||"", home:side("home"), away:side("away"),
             seasonType:ev.season?.type ?? 2 };
  }).sort((a,b) => a.start-b.start);
  if(list.length){
    const first = Math.min(...list.map(g=>g.start.getTime())), gap = first>=GAP_FROM ? LOCK_GAP : 0, per = first>=PERGAME_FROM;
    list.forEach(g => { g.nightLock = new Date(first-gap); g.lock = per ? new Date(g.start.getTime()-gap) : g.nightLock;
      g.lockBase = per ? g.start : new Date(first); g.nightBase = new Date(first); g.perGame = per; });
    applyExt(list);
  }
  return list;
}
async function loadRoster(team){
  if(S.rosters[team.id]) return S.rosters[team.id];
  const raw = await espn(`/teams/${team.id}/roster`);
  const list = (raw.athletes||[]).map(a => ({
    id:String(a.id), name:a.displayName, pos:a.position?.abbreviation||"", jersey:a.jersey||"",
    img:a.headshot?.href||"", team:team.abbr, teamLogo:team.logo,
    inj:(a.injuries||[])[0]?.status || null
  }));
  S.rosters[team.id] = list;
  return list;
}
function ppg(id){ const p=S.pstats[id]; return p && p.gp ? p.pts/p.gp : null; }
// 1.30.4: maç bitmeden (maç önü ya da canlıyken) alınmış özet, maç bitince yenilenir. Eskiden "bitti" maçların özeti
// hiç yenilenmiyordu; bu yüzden en skorer yarıda kalmış sayılarla (ör. Jokic 10) ya da boş görünüyordu.
const sumDone = d => !!d?.header?.competitions?.[0]?.status?.type?.completed;
async function loadSummary(g, force=false){
  const c = S.sums[g.id];
  const ttl = g.state==="post" ? (sumDone(c?.data) ? Infinity : 20e3) : g.state==="in" ? 25e3 : 10*60e3;
  if(c && !force && Date.now()-c.at < ttl) return c.data;
  const data = await espn(`/summary?event=${g.id}`);
  S.sums[g.id] = {at:Date.now(), data};
  return data;
}
function boxPlayers(sum){
  const out=[];
  for(const team of sum?.boxscore?.players||[]){
    for(const st of team.statistics||[]){
      const keys = st.keys||[];
      for(const a of st.athletes||[]){
        if(a.didNotPlay || !a.stats?.length) continue;
        const r = Object.fromEntries(keys.map((k,i)=>[k,a.stats[i]]));
        out.push({ id:String(a.athlete.id), name:a.athlete.displayName, team:team.team.abbreviation, starter:a.starter,
          pts:+r.points||0, reb:+r.rebounds||0, ast:+r.assists||0, min:r.minutes||"0",
          fg:r["fieldGoalsMade-fieldGoalsAttempted"]||"", tp:r["threePointFieldGoalsMade-threePointFieldGoalsAttempted"]||"",
          ft:r["freeThrowsMade-freeThrowsAttempted"]||"", pm:r.plusMinus||"",
          stl:+r.steals||0, blk:+r.blocks||0, to:+r.turnovers||0, oreb:+r.offensiveRebounds||0, dreb:+r.defensiveRebounds||0, pf:+r.fouls||0 });
      }
    }
  }
  return out;
}
function topsOf(g){
  const a = S.arch.games[g.id];
  if(a?.top?.length) return a.top;
  // 1.30.4: biten maçta yalnızca ESPN'in "bitti" dediği özet kullanılır; yarım veri gösterilmez, gelene kadar boş kalır
  const s = S.sums[g.id]?.data; if(!s || !sumDone(s)) return null;
  const bp = boxPlayers(s); if(!bp.length) return null;
  const m = Math.max(...bp.map(p=>p.pts));
  return bp.filter(p=>p.pts===m).map(p=>({id:p.id,name:p.name,team:p.team,pts:p.pts}));
}

// Kilit açılınca: oyuncuların yüzde kaçı hangi takımı seçti
function pickShare(D, g){
  const ps=S.order.map(u=>D.picks[g.id]?.[u]).filter(Boolean), n=ps.length;
  const a=ps.filter(p=>p.winner===g.away.abbr).length;
  return {n, away:n?Math.round(a/n*100):0, home:n?100-Math.round(a/n*100):0, cnt:{[g.away.abbr]:a, [g.home.abbr]:n-a}};
}
function shareBar(D, g){
  const sh=pickShare(D,g); if(sh.n<2) return "";
  const [ca,ch]=pairCols(g.away.abbr,g.home.abbr);
  return `<div class="share"><div class="share-bar"><i style="width:${sh.away}%;background:${ca}"></i><i style="width:${sh.home}%;background:${ch}"></i></div>
    <div class="share-l"><span>${escA(g.away.abbr)} %${sh.away}</span><small>${sh.n} oyuncunun seçimi</small><span>%${sh.home} ${escA(g.home.abbr)}</span></div></div>`;
}
/* ====================================================== puanlama (scripts/sync.py ile aynı) */
function scorePick(g, pick, conf){
  const mult = multOf(g);
  const r = {w:0,m:0,s:0,pts:0,final:g.state==="post"};
  if(!pick) return r;
  const homeLead = (g.home.score??0) - (g.away.score??0);
  const winner = homeLead>0 ? g.home.abbr : homeLead<0 ? g.away.abbr : null;
  const won = winner && pick.winner===winner;
  r.tier = tierOf(g, pick.winner);
  if(won){ r.w = (conf?2:1)*r.tier; if(marginHit(pick.margin, Math.abs(homeLead))) r.m = marginExact(pick.margin, Math.abs(homeLead), g.day || gameDayOf(g)) ? 2 : 1; }
  else if(conf && winner) r.w = -1;
  const tops = g.state==="post" ? topsOf(g) : liveTops(g);
  if(tops && tops.some(t=>t.id===pick.scorerId)) r.s=1;
  r.pts = Math.min(WIN_CAP, Math.max(r.w,0)*mult) + (r.m+r.s)*mult + Math.min(r.w,0);   // kazanan en fazla 4; yanan banko (-1) katlanmaz
  return r;
}
function liveTops(g){
  const s=S.sums[g.id]?.data; if(!s) return null;
  const bp=boxPlayers(s); if(!bp.length) return null;
  const m=Math.max(...bp.map(p=>p.pts));
  return bp.filter(p=>p.pts===m).map(p=>({id:p.id,name:p.name,pts:p.pts}));
}
// Bir günün puanları, kırılımıyla: w = taraf (banko dahil), m = fark, s = en skorer, dp = günün oyuncusu
function dayPoints(day){
  if(!YE()) return dayPointsHam(day);
  const M=yMemo(); return M[day] ||= dayPointsHam(day);
}
function dayPointsHam(day){
  const arch = S.arch.scores.days?.[day];
  const out = {};
  const D = S.days[day];
  const archParts = uid => {
    const p = {pts:arch[uid].pts+(arch[uid].sr||0)+(arch[uid].bon||0), n:arch[uid].n??1, final:true, src:"arch", w:0, m:0, s:0, dp:arch[uid].dp||0, q:arch[uid].qp||0, sr:arch[uid].sr||0, bon:arch[uid].bon||0, auto:arch[uid].auto||0};
    for(const [gid,row] of YE() ? yGunMac(day) : Object.entries(S.arch.scores.games||{})){
      const g = S.arch.games[gid]; const r = row[uid];
      if(!g || g.day!==day || !r) continue;
      const k = multOf(g);
      p.w += r.w>0 ? Math.min(WIN_CAP, r.w*k) : r.w; p.m += r.m*k; p.s += r.s*k;
    }
    return p;
  };
  for(const uid of S.order){
    if(arch?.[uid] && (!D || D.games.every(g=>g.state==="post") && !D.games.some(g=>!S.arch.games[g.id]))){ out[uid] = archParts(uid); continue; }
    if(!D){ out[uid] = arch?.[uid] ? archParts(uid) : null; continue; }
    const p = {pts:0, n:0, final:D.games.length>0, src:"live", w:0, m:0, s:0, dp:0, q:0, sr:0};
    const daily=D.daily[uid];
    for(const g of D.games){
      if(!started(g)) { p.final=false; continue; }
      if(g.state!=="post" || !topsOf(g)) p.final=false;   // skorer bilgisi gelmeden gece kesinleşmiş sayılmaz
      const pick = D.picks[g.id]?.[uid];
      if(pick) p.n++;
      if(g.state!=="post" && g.state!=="in") continue;
      const r = scorePick(g, pick, daily?.confGame===g.id);
      const k = multOf(g);
      p.w += r.w>0 ? Math.min(WIN_CAP, r.w*k) : r.w; p.m += r.m*k; p.s += r.s*k; p.pts += r.pts;
    }
    const dpr = dayPlayerResult(day, uid);
    if(dpr?.hit){ const v=dpValue(day); p.pts += v; p.dp = v; }
    if(daily?.dayPlayerId) p.n++;
    if(daily?.q){ p.n++; const qr = questionResult(day); if(qr?.final && qr.ans===daily.q){ p.q=1; p.pts+=1; } }
    out[uid] = p;
  }
  return out;
}
function dayPlayerResult(day, uid){
  const D=S.days[day]; if(!D) return null;
  const d=D.daily[uid]; if(!d?.dayPlayerId) return null;
  const allFinal = D.games.length && D.games.every(g=>g.state==="post");
  let best=-1, ids=new Set(), anyData=false;
  for(const g of D.games){
    if(!started(g)) continue;
    const t = g.state==="post" ? topsOf(g) : liveTops(g);
    if(!t) continue; anyData=true;
    for(const x of t){ if(x.pts>best){best=x.pts; ids=new Set([x.id]);} else if(x.pts===best) ids.add(x.id); }
  }
  return { name:d.dayPlayerName, id:d.dayPlayerId, hit: allFinal && ids.has(d.dayPlayerId), leading: anyData && ids.has(d.dayPlayerId), final:allFinal };
}


/* ====================================================== EuroLeague ligi (1.55.0: 1. adım — katılma ve ikinci profil)
   NBA liginden tamamen ayrı bir lig. Bu adımda: başlıktaki EL düğmesi, "katılmak ister misin" sorusu ve
   EuroLeague profili (favori takım, avatar, renk, takım adı). Tahminler ve puan durumu sonraki adımlarda.
   Veri: EuroLeague'in resmî servisleri (api-live.euroleague.net); profil Firestore'da elPlayers/{uid}. */
const EL_OPEN = false;                       // false iken düğmeyi yalnızca yönetici görür (kapalı beta)
const ELAPI = "https://api-live.euroleague.net";
const elSeason = () => { const d=new Date(); return "E"+(d.getMonth()>=7 ? d.getFullYear() : d.getFullYear()-1); };
// kapalı beta: EL_OPEN false iken yalnızca yönetici görür (adres elle yazılsa da açılmaz)
const elVisible = () => !!S.uid && (EL_OPEN || !!S.isAdmin);
S.elMe = null; S.elp = null;
async function elClubs(){ const r=await cached("el_clubs", `${ELAPI}/v2/competitions/E/seasons/${elSeason()}/clubs`, 12*36e5); return (r?.data||r||[]).filter(c=>c && !c.isVirtual); }
async function elRoster(code){ const r=await cached("el_r_"+code, `${ELAPI}/v2/competitions/E/seasons/${elSeason()}/clubs/${code}/people`, 6*36e5);
  const out=(r?.data||r||[]).filter(x=>x.type==="J" && x.active!==false).map(x=>({code:x.person?.code, n:x.person?.name||"", img:x.images?.headshot||"", no:x.dorsal||"", pos:x.positionName||""}));
  for(const x of out) if(x.img) EL_IMGS[elPid(x.code)]=x.img; return out; }
// EuroLeague adları "SOYAD, AD" biçiminde gelir
// "SARIC, DARIO" → "Dario Saric" (Türkçe küçültme "Darıo" yapardı)
const elName = n => { const [s,f]=String(n||"").split(",").map(x=>x.trim()); const cap=x=>x.replace(/İ/g,"i").toLocaleLowerCase("en").replace(/(^|[\s'.-])(\p{L})/gu,(m,a,b)=>a+b.toLocaleUpperCase("en")); return f ? cap(f)+" "+cap(s) : cap(s||""); };
// avatar kaydı: "e:c/<yol>" (media-cdn.cortextech.io) ya da "e:i/<yol>" (media-cdn.incrowdsports.com)
const EL_HOSTS = {c:"https://media-cdn.cortextech.io/", i:"https://media-cdn.incrowdsports.com/"};
const elAvUrl = av => { const m=/^e:([ci])\/(.+)$/.exec(av||""); return m ? EL_HOSTS[m[1]]+m[2] : ""; };
const elAvKey = url => { for(const [k,h] of Object.entries(EL_HOSTS)) if(url.startsWith(h)) return "e:"+k+"/"+url.slice(h.length); return ""; };
const elCol = u => { const c=(u===S.uid?S.elMe:S.elp?.[u])?.color; return PKEYS.includes(c) ? `var(--${c})` : col(u); };
function elAvatar(u, cls=""){ const p=(u===S.uid?S.elMe:S.elp?.[u])||{}, img=elAvUrl(p.av);
  return `<span class="av ${cls} ${img?"has-img":""}" style="--pc:${elCol(u)}">${img?`<span class="av-ini">${esc(initials(pname(u)))}</span><img class="av-img" src="${escA(img)}" alt="" loading="lazy">`:esc(initials(pname(u)))}</span>`; }
async function loadElMe(){ if(!S.uid) return null; try{ const d=await getDoc(doc(S.db,"elPlayers",S.uid)); S.elMe=d.exists()?d.data():null; }catch(e){ S.elMe=null; } return S.elMe; }
async function loadElPlayers(){ try{ const q=await getDocs(collection(S.db,"elPlayers")); S.elp=Object.fromEntries(q.docs.map(d=>[d.id,d.data()])); }catch(e){ S.elp={}; } return S.elp; }


/* ---- EuroLeague uzun vadesi (1.56.0): resmî ödüllerle aynı iki seçim
   Haftanın MVP'si (EuroLeague'in "MVP of the Round"u): o haftada (turda) kazanan takımlardan en yüksek PIR'i alan oyuncu;
     anahtar r_<turun ilk maç günü>_<tur>, kilit turun ilk günü 18.50 (TR), bilene +3. Kutu skorlarından otomatik hesaplanır.
   Ayın MVP'si: EuroLeague'in açıkladığı oyuncu; anahtar m_<yyyymm>, kilit ayın ilk günü 18.50, bilene +5. Sonucu yönetici girer.
   firestore.rules elLtLock ve scripts/sync.py el_lt_scores ile aynı. */
const EL_MVP_PTS = {r:3, m:5};
const elMvpLock = k => Date.UTC(+k.slice(2,6), +k.slice(6,8)-1, k[0]==="r" ? +k.slice(8,10) : 1) + 950*60e3;   // 15.50 UTC
const elMonthKey = (d=new Date()) => `m_${d.getUTCFullYear()}${String(d.getUTCMonth()+1).padStart(2,"0")}`;
const elMvpTitle = k => k[0]==="r" ? `Haftanın MVP'si · ${k.split("_")[2]}. hafta` : `Ayın MVP'si · ${new Date(Date.UTC(+k.slice(2,6), +k.slice(6,8)-1, 15)).toLocaleDateString(LOC,{month:"long", timeZone:"UTC"})}`;
async function elRoundKey(n, skipDone){ const G=await elGames(n).catch(()=>[]); if(!G.length || (skipDone && G.every(g=>g.played))) return null;
  const first=G.map(g=>g.utcDate).sort()[0]; return `r_${first.slice(0,10).replaceAll("-","")}_${n}`; }
async function elMvpKeysLoad(){
  const R=await elRounds().catch(()=>[]), cur=elCurRound(R)||1, keys=[];
  for(const n of [cur-1, cur, cur+1]){ if(n<1) continue; const k=await elRoundKey(n, true); if(k) keys.push(k); }   // biten tur listelenmez
  // sonuçlanmamış turlardan şu an oynanan (kilitli) ve sıradaki açık tur; ayda da süren ay ve sıradaki
  const rk=keys.filter(k=>!(S.arch.scores?.mvp||{})[k]); const open=rk.find(k=>Date.now()<elMvpLock(k)), live=rk.filter(k=>Date.now()>=elMvpLock(k)).pop();
  const now=new Date(), mCur=elMonthKey(now), mNext=elMonthKey(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth()+1, 2)));
  return [live, open, Date.now()<elMvpLock(mCur)?null:mCur, Date.now()<elMvpLock(mCur)?mCur:mNext].filter(Boolean);
}
async function elMvpLoad(){
  const keys=await elMvpKeysLoad(), jobs=[]; S.lt.elKeys=keys;
  for(const k of keys) for(const u of S.order){ if(u!==S.uid && Date.now()<elMvpLock(k)) continue;
    jobs.push(getDoc(doc(S.db,"lt",`${k}_${u}`)).then(x=>{ (S.lt.all[k] ||= {})[u] = x.exists() ? x.data() : null; }).catch(()=>{})); }
  jobs.push(...keys.filter(k=>k[0]==="m").map(k=>getDoc(doc(S.db,"ltResults",k)).then(x=>{ (S.lt.elRes ||= {})[k]=x.exists()?x.data():null; }).catch(()=>{})));
  await Promise.all(jobs); S.lt.loaded=true; if(S.tab==="uzun") betaUzun();
}
// PIR: sezon boyu maç başına; bir turda kazanan takımlardaki en yüksek; bir aydaki ortalama (data/el/games.json)
const elPirV = v => Array.isArray(v) ? v : [v, 0];
function elPirStats(filter){
  const tot={}, gp={};
  for(const g of Object.values(S.arch.games||{})){ if(!g.pir || (filter && !filter(g))) continue;
    for(const [id,v] of Object.entries(g.pir)){ tot[id]=(tot[id]||0)+elPirV(v)[0]; gp[id]=(gp[id]||0)+1; } }
  return {tot, gp};
}
function elRoundBoard(n){ const best={};
  for(const g of Object.values(S.arch.games||{})){ if(g.round!==n || !g.pir) continue;
    for(const [id,v] of Object.entries(g.pir)){ const [x,w]=elPirV(v); if(w && (best[id]==null || x>best[id])) best[id]=x; } }
  return Object.entries(best).sort((a,b)=>b[1]-a[1]);
}
const elPName = id => S.pstats?.[id]?.n || (ALLP?.players||[]).find(x=>x.id===id)?.n || id;
const elPTeam = id => S.pstats?.[id]?.t || (ALLP?.players||[]).find(x=>x.id===id)?.t || "";
async function elMvpSave(k, id){
  if(Date.now()>=elMvpLock(k)) return toast("Bu seçim kilitlendi.");
  const data={uid:S.uid, key:k, picks:{mvp:id}, names:{mvp:elPName(id)}, updatedAt:serverTimestamp()};
  try{ await setDoc(doc(S.db,"lt",`${k}_${S.uid}`), data); (S.lt.all[k] ||= {})[S.uid]=data; toast(`${elMvpTitle(k).split(" · ")[0]}: ${elPName(id)}`); closeSheet(); betaUzun(); }
  catch(e){ toast("Kaydedilemedi."+(String(e?.code||"").includes("permission")?" Kilit geçmiş olabilir.":"")); }
}
// yönetici: ayın MVP'sini EuroLeague açıklayınca girer (paylaşılan ödülde ikinci oyuncu da seçilir; seçili olana dokununca kalkar)
async function elMvpResult(k, id){
  const cur=S.lt.elRes?.[k]?.mvp||[], mvp=cur.includes(id)?cur.filter(x=>x!==id):[...cur, id];
  try{ await setDoc(doc(S.db,"ltResults",k), {mvp, names:Object.fromEntries(mvp.map(x=>[x, elPName(x)])), at:serverTimestamp()});
    (S.lt.elRes ||= {})[k]={mvp}; toast(`${elMvpTitle(k)}: ${mvp.map(elPName).join(", ")||"temizlendi"}`); closeSheet(); betaUzun(); }
  catch(e){ toast("Kaydedilemedi."); }
}
// Oyuncunun bir dönemdeki (hafta = tur ya da ay) maçları: PIR ve galibiyet data/el/games.json'dan, sayı-ribaund-asist maç kayıtlarından
function elPeriodStat(id, filt){
  const lg=Object.fromEntries((S.pstats?.[id]?.lg||[]).map(r=>[String(r[11]), r]));
  let gp=0, pir=0, best=null, w=0, pts=0, reb=0, ast=0, nb=0;
  for(const g of Object.values(S.arch.games||{})){ if(!g.pir || !filt(g)) continue; const v=g.pir[id]; if(v==null) continue;
    const [x,win]=elPirV(v); gp++; pir+=x; if(best==null || x>best) best=x; if(win) w++; const r=lg[String(g.id)]; if(r){ pts+=r[1]; reb+=r[2]; ast+=r[3]; nb++; } }
  return gp ? {gp, pir:pir/gp, best, w, l:gp-w, pts:nb?pts/nb:null, reb:nb?reb/nb:null, ast:nb?ast/nb:null} : null;
}
// son maçından bu yana geçen gün (sakatlık ya da kadro dışı için ipucu); NBA ve EuroLeague'de aynı maç kaydından
function lastGameAgo(id){
  const lg=S.pstats?.[id]?.lg; if(!lg?.length || !S.today) return null;
  const d=String(lg.at(-1)[0]), t=S.today, u=x=>Date.UTC(+x.slice(0,4), +x.slice(4,6)-1, +x.slice(6,8));
  return {day:d, n:Math.max(0, Math.round((u(t)-u(d))/864e5))};
}
const agoTxt = a => !a ? "" : `Son maçı ${a.n===0?"bugün":a.n===1?"dün":a.n+" gün önce"} (${esc(dayNice(a.day,{day:"numeric",month:"short"}))})`;
const nf1 = v => v==null ? "–" : (Math.round(v*10)/10).toFixed(1).replace(".",",");
async function elMvpPick(k, admin){
  const isM=k[0]==="m", n=isM?null:+k.split("_")[2], {tot, gp}=elPirStats(), cur=admin ? (S.lt.elRes?.[k]?.mvp||[]) : [S.lt.all[k]?.[S.uid]?.picks?.mvp];
  const filt = isM ? (g=>String(g.day||"").slice(0,6)===k.slice(2)) : (g=>g.round===n);
  const list=Object.keys(gp).filter(id=>gp[id]>=2).map(id=>({id, v:tot[id]/gp[id], per:elPeriodStat(id, filt)}))
    .sort((a,b)=>(b.per?b.per.pir:-1)-(a.per?a.per.pir:-1) || b.v-a.v);
  const anyPer=list.some(x=>x.per);
  openSheet(`<h3 id="shTitle">${esc(elMvpTitle(k))}</h3><p class="muted" style="margin-top:-4px">${admin?"EuroLeague'in açıkladığı oyuncuyu seç (paylaşılan ödülde ikisini de seç; seçili olana yeniden dokununca kalkar).":isM?`EuroLeague'in bu ayın sonunda açıklayacağı Ayın MVP'sini tahmin et. Bilirsen +${EL_MVP_PTS.m}.`:`Bu haftanın maçlarında kazanan takımlardan en yüksek PIR'i alacak oyuncu (EuroLeague'in resmî Haftanın MVP'si kuralı). Bilirsen +${EL_MVP_PTS.r}.`}
    ${anyPer?`Sıralama ${isM?"bu ayın":"bu haftanın"} PIR ortalamasına göre.`:`${isM?"Bu ay":"Bu hafta"} henüz maç oynanmadı; sıralama sezonun maç başına PIR ortalamasına göre.`}</p>
    <input id="mvQ" class="adm-in" placeholder="Oyuncu ara" style="width:100%;margin:6px 0 10px"><div id="mvL" class="b-gr el-ld"></div>`);
  // haftanın rakipleri (turun maçları)
  const opp={};
  if(!isM){ for(const g of await elGames(n).catch(()=>[])){ const t=new Date(g.utcDate), when=t.toLocaleString(LOC,{timeZone:TZ,weekday:"short",hour:"2-digit",minute:"2-digit"});
    opp[g.local.club.code]={op:g.road.club, home:true, when}; opp[g.road.club.code]={op:g.local.club, home:false, when}; } }
  const teamWL = t => { let w=0,l=0; for(const g of Object.values(S.arch.games||{})){ if(!filt(g) && anyPer) continue; if(g.home?.abbr!==t && g.away?.abbr!==t) continue; if(g.winner===t) w++; else l++; } return w+l?`${w}-${l}`:""; };
  const paint=()=>{ const q=($("#mvQ")?.value||"").toLocaleLowerCase("tr");
    $("#mvL").innerHTML=list.filter(x=>!q||elPName(x.id).toLocaleLowerCase("tr").includes(q)).slice(0,40).map((x,i)=>{ const on=cur.includes(x.id), t=elPTeam(x.id), ps=S.pstats?.[x.id], pr=x.per, o=opp[t], ago=lastGameAgo(x.id), wl=teamWL(t);
      const season = ps?.gp ? `Sezon: ${nf1(x.v)} PIR · ${nf1(ps.pts/ps.gp)} sayı · ${nf1(ps.reb/ps.gp)} rib · ${nf1(ps.ast/ps.gp)} ast · ${ps.gp} maç` : `Sezon: ${nf1(x.v)} PIR`;
      const per = pr ? `${isM?"Bu ay":"Bu hafta"}: ${pr.gp} maç · <span class="el-wl ${pr.w?"ok":"no"}">${pr.w}G-${pr.l}M</span> · ${nf1(pr.pir)} PIR${pr.pts!=null?` · ${nf1(pr.pts)} sayı · ${nf1(pr.reb)} rib · ${nf1(pr.ast)} ast`:""}` : "";
      const vs = o ? `Bu hafta: ${o.home?"vs":"@"} ${esc(elTeamName(o.op))} · ${esc(o.when)}` : "";
      const late = ago && ago.n>=8 ? `<small class="el-ago">${agoTxt(ago)}</small>` : "";
      return `<button type="button" class="b-row el-ldr el-mvc ${on?"on":""}" data-mvp="${escA(x.id)}"><span class="el-ln">${i+1}</span>${FACE(x.id)?`<img class="el-lp" src="${escA(FACE(x.id))}" alt="" loading="lazy">`:`<span class="el-lp"></span>`}
        <span class="el-lt"><b>${esc(elPName(x.id))}${on?" ✓":""}</b><small><img src="${escA(EL_CREST[t]||"")}" alt="" width="14" height="14"> ${esc(EL_NICK[t]||"")}${wl?` · takım ${wl}${anyPer?(isM?" bu ay":" bu hafta"):""}`:""}</small>
          ${per?`<small class="el-ls">${per}</small>`:""}<small class="el-ls">${season}</small>${vs?`<small class="el-ls">${vs}</small>`:""}${late}</span>
        <b class="el-lv">${nf1(pr?pr.pir:x.v)}<small>PIR</small></b></button>`; }).join("") || `<div class="note">Oyuncu bulunamadı.</div>`; };
  allPlayers().catch(()=>{}).finally(paint);
  $("#mvQ").oninput=paint;
  $("#mvL").onclick=e=>{ const b=e.target.closest("[data-mvp]"); if(b) (admin?elMvpResult:elMvpSave)(k, b.dataset.mvp); };
}
function elMvpRender(el){
  if(!S.lt.loaded){ el.innerHTML=`<div class="b-wrap"><div class="b-gr" style="padding:16px"><p class="b-note">Yükleniyor…</p></div></div>`; return; }
  const keys=S.lt.elKeys||[], res=S.arch.scores?.mvp||{}, ltS=S.arch.scores?.lt||{};
  const row=(pid,v,i)=>`<div class="el-mvr" data-ath="${escA(pid)}"><span>${i+1}</span><b>${esc(elPName(pid))}</b><small>${esc(EL_NICK[elPTeam(pid)]||"")}</small><b class="tnum">${v}</b></div>`;
  const card=k=>{ const isM=k[0]==="m", lock=elMvpLock(k), open=Date.now()<lock, mine=S.lt.all[k]?.[S.uid], id=mine?.picks?.mvp;
    const board = isM ? (()=>{ const {tot,gp}=elPirStats(g=>String(g.day||"").slice(0,6)===k.slice(2)); return Object.keys(gp).filter(x=>gp[x]>=2).map(x=>[x,tot[x]/gp[x]]).sort((a,b)=>b[1]-a[1]).slice(0,5).map(([x,v])=>[x,v.toFixed(1).replace(".",",")]); })()
      : elRoundBoard(+k.split("_")[2]).slice(0,5);
    const picks=open?[]:S.order.map(u=>({u, id:S.lt.all[k]?.[u]?.picks?.mvp})).filter(x=>x.id);
    const adminRes = isM && !open && S.isAdmin ? `<button type="button" class="btn" style="margin-top:10px;width:100%" data-mvres="${k}">${S.lt.elRes?.[k]?.mvp?.length?`Sonuç: ${esc(S.lt.elRes[k].mvp.map(elPName).join(", "))} · değiştir`:"Yönetici: EuroLeague açıklayınca sonucu gir"}</button>` : "";
    return `<div class="b-gr el-mv"><div class="el-mvh"><b>${esc(elMvpTitle(k))}</b><small>${open?`Kilit: ${new Date(lock).toLocaleString(LOC,{timeZone:TZ,weekday:"short",day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"})}`:isM?"Kilitlendi · ay sürüyor":"Kilitlendi · hafta sürüyor"}</small></div>
      <div class="el-mvp">${id?`${FACE(id)?`<img class="el-lp" src="${escA(FACE(id))}" alt="">`:""}<span class="el-lt"><b>${esc(mine.names?.mvp||elPName(id))}</b><small>Senin seçimin</small></span>`:`<span class="el-lt"><b>${open?"Henüz seçmedin":"Seçim yapmadın"}</b><small>${isM?`EuroLeague'in açıklayacağı Ayın MVP'si · bilirsen +${EL_MVP_PTS.m}`:`Kazanan takımlardan en yüksek PIR · bilirsen +${EL_MVP_PTS.r}`}</small></span>`}
        ${open?`<button type="button" class="btn" data-mvpick="${k}">${id?"Değiştir":"Seç"}</button>`:""}</div>
      ${board.length?`<div class="el-mvl"><small class="muted">${isM?"Bu ay PIR ortalaması (en az 2 maç)":"Bu hafta şu ana kadar (kazanan takımlarda en yüksek PIR)"}</small>${board.map(([p,v],i)=>row(p,v,i)).join("")}</div>`:""}
      ${picks.length?`<div class="el-mvl"><small class="muted">Ligin seçimleri · ${isM?"bu ayki":"bu haftaki"} durumları</small>${picks.map(x=>{ const pr=elPeriodStat(x.id, isM?(g=>String(g.day||"").slice(0,6)===k.slice(2)):(g=>g.round===+k.split("_")[2]));
        return `<div class="el-mvr el-mvpk">${avatar(x.u,"sm")}<span class="el-lt"><b>${esc(pname(x.u))}</b><small>${esc(S.lt.all[k]?.[x.u]?.names?.mvp||elPName(x.id))}${pr?` · ${pr.gp>1?pr.gp+" maç · ":""}<span class="el-wl ${pr.w?"ok":"no"}">${pr.w}G-${pr.l}M</span>${pr.pts!=null?` · ${nf1(pr.pts)} sayı`:""}`:" · henüz oynamadı"}</small></span><b class="tnum">${pr?(isM?nf1(pr.pir):pr.best):"–"}</b></div>`; }).join("")}</div>`:""}${adminRes}</div>`; };
  const sk=k=>k[0]==="m"?k.slice(2)+"32":k.slice(2,10);
  const past=Object.entries(res).sort((a,b)=>sk(b[0]).localeCompare(sk(a[0])));
  el.innerHTML=`<div class="b-wrap"><div class="b-gr el-mvi"><b>🏆 EuroLeague ödülleri</b><span>EuroLeague'in resmî ödüllerini önceden tahmin et. <b>Haftanın MVP'si</b>: o haftada kazanan takımlardan en yüksek PIR'i (verimlilik puanı) alan oyuncu, bilirsen +${EL_MVP_PTS.r}; sonuç kutu skorlarından otomatik hesaplanır. <b>Ayın MVP'si</b>: EuroLeague'in ay sonunda açıkladığı oyuncu, bilirsen +${EL_MVP_PTS.m}. Seçimler haftanın ya da ayın ilk günü 18.50'de kilitlenir.</span></div>
    ${keys.map(card).join("")}
    ${past.length?`<div class="b-lb"><span>SONUÇLANANLAR</span></div><div class="b-gr">${past.map(([k,r])=>{ const my=ltS[S.uid]?.rounds?.[k];
      return `<div class="el-mvr"><span>${esc(k[0]==="m"?elMvpTitle(k).split(" · ")[1]:k.split("_")[2]+". hafta")}</span><b>${r.mvp.map(x=>r.names?.[x]||elPName(x)).map(esc).join(", ")}</b><small>${r.pir!=null?r.pir+" PIR":"Ayın MVP'si"}</small><b class="tnum">${my==null?"–":my>0?"+"+my:"0"}</b></div>`; }).join("")}</div>`:""}</div>`;
  el.querySelectorAll("[data-mvpick]").forEach(b=>b.onclick=()=>elMvpPick(b.dataset.mvpick));
  el.querySelectorAll("[data-mvres]").forEach(b=>b.onclick=()=>elMvpPick(b.dataset.mvres, true));
}
async function elTeamExtras(code){
  const R=await elRounds().catch(()=>[]), cur=elCurRound(R);
  const r=await cached("el_sched_"+code, `${ELAPI}/v2/competitions/E/seasons/${elSeason()}/games?teamCode=${code}`, 3*36e5).catch(()=>null);
  const G=(r?.data||[]).slice().sort((a,b)=>a.utcDate.localeCompare(b.utcDate));
  const next=G.find(g=>!g.played), last5=G.filter(g=>g.played).slice(-5);
  const side=g=>{ const home=g.local.club.code===code; return {home, me:home?g.local:g.road, op:home?g.road:g.local}; };
  let st=null; for(let n=cur; n>=1 && !st; n--){ const x=await elStandAt(n).catch(()=>null); if(x?.[code]?.gamesPlayed) st=x; }
  const d=st?.[code], pos=d?.position;
  const hp = next ? await elHomeProb(next).catch(()=>null) : null, myP = hp==null ? null : (side(next).home ? hp : 1-hp);
  const fans=Object.entries(S.elp||{}).filter(([,x])=>x.favTeam===code).map(([u])=>u).filter(u=>S.players[u]);
  const nx = next ? (()=>{ const {home,op}=side(next), t=new Date(next.utcDate);
    return `<div class="b-gr el-tnx" ${elEtDay(next.utcDate)===S.today?`data-bdeck="${elGid(next)}"`:`data-og="${elEtDay(next.utcDate)}|${elGid(next)}"`} role="button" tabindex="0">
      <small class="muted">SIRADAKİ MAÇ · ${next.round}. TUR</small>
      <div class="el-tnr"><img src="${escA(elCrest(op.club))}" alt=""><span><b>${home?"vs":"@"} ${esc(elTeamName(op.club))}</b><small>${esc(t.toLocaleString(LOC,{timeZone:TZ,weekday:"long",day:"numeric",month:"long",hour:"2-digit",minute:"2-digit"}))}${next.venue?.name?` · ${esc(next.venue.name)}`:""}</small></span>${myP!=null?`<b class="el-tnp">%${Math.round(myP*100)}</b>`:""}</div></div>`; })() : "";
  const form = last5.length ? `<div class="b-gr el-tfm"><small class="muted">SON ${last5.length} MAÇ</small><div class="el-tfr">${last5.map(g=>{ const {home,me,op}=side(g), w=me.score>op.score;
    return `<span class="${w?"w":"l"}" data-og="${elEtDay(g.utcDate)}|${elGid(g)}" role="button" tabindex="0"><b>${w?"G":"M"}</b><img src="${escA(elCrest(op.club))}" alt=""><small>${home?"":"@"}${me.score}-${op.score}</small></span>`; }).join("")}</div></div>` : "";
  const stand = d ? `<div class="b-gr el-tst"><div><b>${pos}.</b><small>Sıra</small></div><div><b>${d.gamesWon}-${d.gamesLost}</b><small>G-M</small></div><div><b>${d.pointsFavour-d.pointsAgainst>0?"+":""}${d.pointsFavour-d.pointsAgainst}</b><small>Averaj</small></div><div><b>${pos<=6?"Playoff":pos<=10?"Play-in":"Dışarıda"}</b><small>Şu an</small></div></div>` : "";
  const fan = fans.length ? `<div class="b-gr el-tfn"><small class="muted">LİGDE BU TAKIMIN TARAFTARLARI</small><div class="el-tfa">${fans.map(u=>`<button type="button" class="el-tfu" data-bpu="${escA(u)}">${avatar(u,"sm")}<span>${esc(pname(u))}</span></button>`).join("")}</div></div>` : "";
  return nx + stand + form + fan;
}
// ---- EuroLeague modu (1.55.0): EL düğmesi bütün siteyi EuroLeague'e çevirir; NBA'ye geri döner
const EL_TABS=["el-tur","el-fik","el-sira","el-puan","el-lid","el-tak","el-oyu"];
// 1.55.0: EuroLeague ayrı bir mod: aynı uygulama ?lg=el ile EuroLeague verisi ve EuroLeague kayıtlarıyla açılır
function elToggle(force){
  if(IS_EL){ location.href = location.pathname + "#" + (EL_TABS.includes(S.tab)?"bugece":S.tab); return; }
  if(!S.elMe && !force) return openEL();
  location.href = location.pathname + "?lg=el#" + (["bugece","canli","sonuclar","ayrisma","puan","gece"].includes(S.tab)?S.tab:"bugece");
}
function elEnsure(){ if($("#view-el-tur")) return;
  $("#view-bugece").insertAdjacentHTML("afterend", EL_TABS.map(k=>`<section id="view-${k}" data-view class="hide"><div id="${k}" class="b-page"></div></section>`).join("")); }
// Tur listesini veren servis tarayıcıya kapalı; turları bir takımın (favori takım) sezon programından çıkarıyoruz: her turda bir maçı var
async function elRounds(){ const team=S.elMe?.favTeam||"IST";
  const r=await cached("el_sched_"+team, `${ELAPI}/v2/competitions/E/seasons/${elSeason()}/games?teamCode=${team}`, 3*36e5);
  return (r?.data||[]).filter(g=>g.phaseType?.code==="RS" || !g.phaseType).map(g=>({round:typeof g.round==="object"?g.round.round:g.round, utc:g.utcDate, played:!!g.played})).sort((a,b)=>a.round-b.round); }
function elCurRound(R){ const cur=R.find(x=>!x.played); return cur?cur.round:(R[R.length-1]?.round||1); }
async function elGames(n){ const key="el_g_"+n, c=S.nbaC[key]; const live=c?.data?.some?.(g=>elState(g)==="in");
  const r=await cached(key, `${ELAPI}/v2/competitions/E/seasons/${elSeason()}/games?roundNumber=${n}`, live?45e3:10*60e3); return (r?.data||[]).sort((a,b)=>a.utcDate.localeCompare(b.utcDate)); }
// maç durumu: post (bitti), in (oynanıyor: başlama saati geçti, sonuç yok), pre
// Maç sürerken skor ve çeyrekler kutu skorundan (tur servisi geç güncellenebilir)
function elLivePatch(g, bx){
  const tot=(bx.Stats||[]).map(t=>t.totr?.Points), q=bx.ByQuarter||[];
  if(tot.length===2 && tot.every(v=>v!=null)){ g.local.score=tot[0]; g.road.score=tot[1]; }
  [g.local, g.road].forEach((t,i)=>{ const r=q[i]; if(!r) return; t.partials={...(t.partials||{})}; for(let k=1;k<=4;k++) if(r["Quarter"+k]!=null) t.partials["partials"+k]=r["Quarter"+k]; });
  if(bx.Live===false && (tot[0]||0)+(tot[1]||0)>0 && q.length) g._ended=true;
}
async function elLiveDay(G){ await Promise.all(G.filter(g=>elState(g)==="in").map(async g=>{
  const [bx, pl]=await Promise.all([elFetch(`https://live.euroleague.net/api/Boxscore?gamecode=${g.gameCode}&seasoncode=${elSeason()}&_=${Math.floor(Date.now()/15e3)}`).catch(()=>null),
    elPlays(g.gameCode, true).catch(()=>[])]);
  if(bx) elLivePatch(g, bx);
  const last=pl.filter(p=>p.period?.number).at(-1); if(last){ g._per=last.period.number; g._clk=last.clock?.displayValue||""; } })); return G; }
function elState(g){ if(g.played || g._ended) return "post"; const t=Date.parse(g.utcDate); return Date.now()>=t && Date.now()<t+3*36e5 ? "in" : "pre"; }
const elCrest = c => c?.images?.crest || "";
const elTeamName = c => EL_NICK[c?.code] || c?.editorialName || c?.abbreviatedName || c?.name || "";
function elGameRow(g){
  const st=elState(g), d=new Date(g.utcDate), L=g.local, R=g.road, fav=S.elMe?.favTeam;
  const sc=(t,o)=>st==="pre"?"":`<b class="sc tnum ${st==="post" && (t.score??0)<(o.score??0)?"lose":""}">${t.score??""}</b>`;
  const team=(t,o)=>`<span class="t ${t.club?.code===fav?"fav":""}"><img class="b-logo" src="${escA(elCrest(t.club))}" alt="" width="24" height="24" loading="lazy"><b>${esc(elTeamName(t.club))}</b>${sc(t,o)}</span>`;
  const mid = st==="post" ? `<small class="muted">Bitti</small>` : st==="in" ? `<span class="badge-live">Canlı</span>` : `<b class="cond tm">${timeTR(d)}</b>`;
  return `<div class="b-row el-row ${st}"><span class="teams">${team(L,R)}${team(R,L)}</span><span class="mid">${mid}</span></div>`;
}
function elDayGroups(G){ const by={}; for(const g of G){ const k=ymd(new Date(Date.parse(g.utcDate)+3*36e5)); (by[k] ||= []).push(g); }
  return Object.entries(by).map(([k,list])=>`<div class="b-lb"><span>${dayNice(k,{weekday:"long",day:"numeric",month:"long"}).toLocaleUpperCase("tr")}</span><span>${list.length} maç</span></div><div class="b-gr">${list.map(elGameRow).join("")}</div>`).join(""); }
async function elRender(){
  const k=S.tab, el=$("#"+k); if(!el) return; BETA.elTab=k;
  if(!el.innerHTML) el.innerHTML=skeletonCards(2);
  try{
    if(k==="el-tur" || k==="el-fik"){
      const R=await elRounds(), cur=elCurRound(R); if(k==="el-tur") BETA.elRound=null;
      const n=k==="el-tur" ? cur : (BETA.elRound||cur), G=await elGames(n);
      const live=G.filter(g=>elState(g)==="in").length, done=G.filter(g=>g.played).length, next=G.find(g=>elState(g)==="pre");
      const dk=g=>ymd(new Date(Date.parse(g.utcDate)+3*36e5)), d1=G.length?dk(G[0]):"", d2=G.length?dk(G[G.length-1]):"";
      const span = d1 ? (d1===d2 ? dayNice(d1,{day:"numeric",month:"long"}) : `${dayNice(d1,{day:"numeric",month:"long"})} – ${dayNice(d2,{day:"numeric",month:"long"})}`) : "";
      if(k==="el-tur"){ BETA.elSub = `${n}. tur · ${span}`;
        const me=S.elMe, c=(await elClubs().catch(()=>[])).find(x=>x.code===me.favTeam);
        el.innerHTML = `<div class="b-gr el-hero"><div class="el-hr"><small>${live?`<span class="badge-live">Canlı</span> ${live} maç oynanıyor`:next?`Sıradaki maç ${dayNice(ymd(new Date(Date.parse(next.utcDate)+3*36e5)),{weekday:"long"})} ${timeTR(new Date(next.utcDate))}`:"Tur tamamlandı"}</small><b>${n}. Tur</b><span>${span} · ${G.length} maç · ${done} bitti</span></div>
            <button type="button" class="el-me" data-b="elme">${elAvatar(S.uid,"sm")}<span><b style="color:${elCol(S.uid)}">${esc(me.club||pname(S.uid))}</b><small>${c?`<img src="${escA(elCrest(c))}" alt="" width="14" height="14"> ${esc(elTeamName(c))}`:""}</small></span></button></div>
          <div class="el-note">Tur tahminleri bir sonraki adımda burada açılacak: her maç için kazanan, fark ve skorer.</div>${elDayGroups(G)}`;
      } else {
        el.innerHTML = `<div class="el-rnav"><button class="b-ib" type="button" data-elr="${n-1}" ${n<=1?"disabled":""} aria-label="Önceki tur">‹</button><span><b>${n}. Tur</b><small>${span}</small></span><button class="b-ib" type="button" data-elr="${n+1}" ${n>=R.length?"disabled":""} aria-label="Sonraki tur">›</button></div>
          ${n!==cur?`<button type="button" class="linkish el-cur" data-elr="${cur}">Bu tura dön (${cur}. tur)</button>`:""}${elDayGroups(G)}`;
        el.querySelectorAll("[data-elr]").forEach(b=>b.onclick=()=>{ BETA.elRound=+b.dataset.elr; elRender(); scrollTo({top:0}); });
      }
    }
    if(k==="el-puan"){
      const R=await elRounds(), cur=elCurRound(R); let n=cur, data=null;
      for(; n>=1 && !data; n--){ const r=await cached("el_st_"+n, `${ELAPI}/v2/competitions/E/seasons/${elSeason()}/rounds/${n}/standings`, 30*60e3).catch(()=>null); const st=r?.[0]?.standings; if(st?.length && st.some(x=>x.data?.gamesPlayed)) data=st; }
      const fav=S.elMe?.favTeam;
      el.innerHTML = data ? `<div class="st-tbl el-st"><div class="st-h"><span>#</span><span></span><span>Takım</span><span>G-M</span><span>%</span><span>Fark</span></div>
        ${data.map(x=>{ const d=x.data, p=d.position, df=d.pointsFavour-d.pointsAgainst;
          return `<div class="st-r ${p<=6?"po":p<=10?"pi":""} ${x.club.code===fav?"me":""}" data-tp="${escA(x.club.code)}" role="button" tabindex="0"><span class="st-n">${p}</span><img src="${escA(elCrest(x.club))}" alt="" loading="lazy"><span class="st-t">${esc(elTeamName(x.club))}</span><span class="tnum">${d.gamesWon}-${d.gamesLost}</span><span class="tnum">${d.gamesPlayed?Math.round(d.gamesWon/d.gamesPlayed*1000)/10:0}</span><span class="tnum ${df>0?"up":df<0?"dn":""}">${df>0?"+":""}${df}</span></div>`; }).join("")}</div>
        <p class="b-note" style="text-align:left">İlk 6 doğrudan playoff, 7–10 play-in. Senin takımın vurgulu.</p>` : `<div class="note">Puan durumuna şu an ulaşılamıyor.</div>`;
    }
    // EuroLeague sekmesi: liderler, takımlar, oyuncular (data/el/players.json, scripts/sync.py)
    if(k==="el-lid" || k==="el-oyu"){
      await allPlayers().catch(()=>{});
      const P=Object.entries(S.pstats||{}).filter(([,p])=>p.gp), maxGp=Math.max(1,...P.map(([,p])=>p.gp)), need=Math.max(3, Math.ceil(maxGp/2));
      const img=id=>(ALLP?.players||[]).find(x=>x.id===id)?.img||"";
      const av=v=>(v).toFixed(1).replace(".",",");
      if(k==="el-lid"){
        const C=[["pts","Sayı",p=>p.pts/p.gp],["reb","Ribaund",p=>p.reb/p.gp],["ast","Asist",p=>p.ast/p.gp],["stl","Top çalma",p=>(p.stl||0)/p.gp],["blk","Blok",p=>(p.blk||0)/p.gp],
          ["tp","Üçlük",p=>(p.tpm||0)/p.gp],["fg","İsabet %",p=>p.fga>=need*5?p.fgm/p.fga*100:-1]];
        const cat=C.find(c=>c[0]===BETA.elCat)||C[0];
        const rows=P.filter(([,p])=>p.gp>=need).map(([id,p])=>({id,p,v:cat[2](p)})).filter(x=>x.v>=0).sort((a,b)=>b.v-a.v).slice(0,20);
        el.innerHTML = `<div class="b-chips el-cats">${C.map(c=>`<button type="button" class="chip" data-elcat="${c[0]}" aria-pressed="${c===cat}">${c[1]}</button>`).join("")}</div>
          <div class="b-gr el-ld">${rows.map((x,i)=>`<button type="button" class="b-row el-ldr" data-ath="${escA(x.id)}" data-athn="${escA(x.p.n)}" data-atht="${escA(x.p.t)}"><span class="el-ln">${i+1}</span>${img(x.id)?`<img class="el-lp" src="${escA(img(x.id))}" alt="" loading="lazy">`:`<span class="el-lp"></span>`}<span class="el-lt"><b>${esc(x.p.n)}</b><small><img src="${escA(EL_CREST[x.p.t]||"")}" alt="" width="14" height="14"> ${esc(EL_NICK[x.p.t]||x.p.t)} · ${x.p.gp} maç</small></span><b class="el-lv">${av(x.v)}</b></button>`).join("")}</div>
          <p class="b-note" style="text-align:left">Maç başına ortalama. Listeye girmek için en az ${need} maç oynamış olmak gerekir.</p>`;
        el.querySelectorAll("[data-elcat]").forEach(b=>b.onclick=()=>{ BETA.elCat=b.dataset.elcat; elRender(); });
      } else {
        const q=(BETA.elQ||"").toLocaleLowerCase("tr"), tm=BETA.elTm||"";
        const rows=P.filter(([,p])=>(!tm||p.t===tm) && (!q||p.n.toLocaleLowerCase("tr").includes(q))).sort((a,b)=>b[1].pts/b[1].gp-a[1].pts/a[1].gp).slice(0,80);
        if(!el.querySelector("#elQ")) el.innerHTML = `<div class="el-oyf"><input id="elQ" class="adm-in" placeholder="Oyuncu ara" value="${escA(BETA.elQ||"")}"><select id="elTm" class="adm-in"><option value="">Bütün takımlar</option>${Object.keys(EL_NICK).sort((a,b)=>EL_NICK[a].localeCompare(EL_NICK[b],"tr")).map(c=>`<option value="${c}" ${c===tm?"selected":""}>${esc(EL_NICK[c])}</option>`).join("")}</select></div><div class="el-oyl"></div>`;
        el.querySelector(".el-oyl").innerHTML = `<div class="b-gr el-ld"><div class="el-oyh"><span></span><span>Oyuncu</span><span>M</span><span>SAY</span><span>RİB</span><span>AST</span></div>${rows.map(([id,p])=>`<button type="button" class="b-row el-oyr" data-ath="${escA(id)}" data-athn="${escA(p.n)}" data-atht="${escA(p.t)}">${img(id)?`<img class="el-lp" src="${escA(img(id))}" alt="" loading="lazy">`:`<span class="el-lp"></span>`}<span class="el-lt"><b>${esc(p.n)}</b><small>${esc(EL_NICK[p.t]||p.t)}</small></span><span>${p.gp}</span><b>${av(p.pts/p.gp)}</b><span>${av(p.reb/p.gp)}</span><span>${av(p.ast/p.gp)}</span></button>`).join("")||`<div class="note">Oyuncu bulunamadı.</div>`}</div>`;
        const qi=el.querySelector("#elQ"); qi.oninput=()=>{ BETA.elQ=qi.value; elRender(); };
        el.querySelector("#elTm").onchange=e=>{ BETA.elTm=e.target.value; elRender(); };
      }
    }
    if(k==="el-tak"){
      const clubs=(await elClubs().catch(()=>[])).slice().sort((a,b)=>elTeamName(a).localeCompare(elTeamName(b),"tr")), fav=S.elMe?.favTeam;
      el.innerHTML = `<div class="el-tg">${clubs.map(c=>`<button type="button" class="el-tgi ${c.code===fav?"me":""}" data-tp="${escA(c.code)}"><img src="${escA(elCrest(c))}" alt="" loading="lazy"><b>${esc(elTeamName(c))}</b>${c.code===fav?"<small>Takımın</small>":""}</button>`).join("")}</div>`;
    }
    if(k==="el-sira"){
      await loadElPlayers(); const clubs=await elClubs().catch(()=>[]);
      const us=Object.entries(S.elp||{}).sort((a,b)=>(a[1].joined?.seconds||0)-(b[1].joined?.seconds||0));
      el.innerHTML = `<div class="el-note">Puanlar tur tahminleri başlayınca işlemeye başlar. Şimdilik ligin kadrosu:</div>
        <div class="b-gr b-rank">${us.map(([u,p],i)=>{ const c=clubs.find(x=>x.code===p.favTeam);
          return `<div class="b-rk ${u===S.uid?"me":""}"><span class="pl">–</span>${elAvatar(u,"sm")}<span class="nm"><b style="color:${elCol(u)}">${esc(p.club||pname(u))}</b><small>${esc(pname(u))}${c?` · ${esc(elTeamName(c))}`:""}</small></span><span class="pt"><b class="tnum">0</b></span></div>`; }).join("")}</div>
        <p class="b-note">${us.length} kişi bu ligde.</p>`;
    }
  }catch(e){ console.error(e); el.innerHTML=`<div class="note">EuroLeague verisine şu an ulaşılamıyor. Biraz sonra tekrar dene.</div>`; }
  betaHead();
}

/* ---- EuroLeague → ESPN biçimi çevirmeni (1.55.0). Uygulama ESPN'in döndürdüğü yapıyı bekler; EuroLeague modunda espn()
   buraya gelir ve aynı yapıyı EuroLeague verisinden kurar. Böylece tahmin destesi, box score, listeler değişmeden çalışır. */
const elYear = () => +elSeason().slice(1);
const elGid = g => `${elYear()}${String(g.gameCode).padStart(3,"0")}`;            // ör. 2026095 (sezon + maç kodu)
const elCodeOf = id => +String(id).slice(4);
const elPid = v => String(v||"").replace(/\D/g,"").replace(/^0+/,"") || "0";       // "P009754" / "009754" → "9754"
const EL_CREST = {}, EL_NAME = {};
async function elBoot(){ try{ for(const c of await elClubs()){ EL_CREST[c.code]=c.images?.crest||""; EL_NAME[c.code]=elTeamName(c); } }catch(e){} }
const elEtDay = utc => ymd(new Date(Date.parse(utc) - 5*36e5));                    // ESPN'in "gün"ü gibi: ABD doğu saati
function elEvent(g){
  const st=elState(g), L=g.local, R=g.road;
  // periyot: sayı olan son çeyrek (servis başlamamış çeyreklere de 0 yazar; "4. Ç" hatası buradan)
  const per = Math.max(1, ...[1,2,3,4].filter(k=>(L.partials?.["partials"+k]||0)+(R.partials?.["partials"+k]||0)>0));
  const side = (t,o,h) => ({ homeAway:h, winner: st==="post" && (t.score??0)>(o.score??0),
    team:{ abbreviation:t.club.code, id:t.club.code, shortDisplayName:elTeamName(t.club), displayName:t.club.name, logo:t.club.images?.crest||"" },
    score: st==="pre" ? "" : String(t.score??0), records:[{summary:""}],
    linescores: Object.entries(t.partials||{}).filter(([k,v])=>/^partials\d$/.test(k) && v!=null).map(([,v])=>({value:v, displayValue:String(v)})) });
  return { id:elGid(g), date:g.utcDate, season:{type:2, year:elYear()+1}, el:g,
    status:{ period: st==="post"?4:(g._per||per), displayClock:st==="in"?(g._clk||""):"", type:{ state:st, completed:st==="post", name: st==="post"?"STATUS_FINAL":st==="in"?"STATUS_IN_PROGRESS":"STATUS_SCHEDULED",
      shortDetail: st==="post"?"Bitti":st==="in"?(g._per?(g._clk==="00:00"&&g._per<4?(g._per===2?"Devre arası":`${g._per}. Ç sonu`):`${g._per<=4?g._per+". Ç":"UZ"} ${g._clk||""}`.trim()):(L.score||R.score)?"Canlı":"Başlıyor"):timeTR(new Date(g.utcDate)) } },
    competitions:[{ competitors:[side(L,R,"home"), side(R,L,"away")], notes:[], venue:{fullName:g.venue?.name||""}, date:g.utcDate,
      status:{ period: st==="post"?4:per, type:{ state:st, completed:st==="post", shortDetail: st==="post"?"Bitti":"" } } }] };
}
async function elDayGames(day){
  const R = await elRounds(), t = parseYmd(day).getTime();
  const cand = R.filter(r=>Math.abs(Date.parse(r.utc)-t) < 5*864e5).map(r=>r.round);
  const lists = await Promise.all(cand.map(n=>elGames(n).catch(()=>[])));
  const seen=new Set(); return elLiveDay(lists.flat().filter(g=>{ if(seen.has(g.gameCode)) return false; seen.add(g.gameCode); return elEtDay(g.utcDate)===day; }));
}
async function elGameByCode(code){
  for(const n of Object.keys(S.nbaC).filter(k=>k.startsWith("el_g_"))){ const g=S.nbaC[n].data?.find?.(x=>x.gameCode===code); if(g) return g; }
  const R=await elRounds(); for(const r of R){ const g=(await elGames(r.round).catch(()=>[])).find(x=>x.gameCode===code); if(g) return g; }
  return null;
}
const EL_BOX_KEYS=["minutes","points","fieldGoalsMade-fieldGoalsAttempted","threePointFieldGoalsMade-threePointFieldGoalsAttempted","freeThrowsMade-freeThrowsAttempted","offensiveRebounds","defensiveRebounds","rebounds","assists","steals","blocks","turnovers","fouls","plusMinus","valuation"];
const EL_BOX_NAMES=["MIN","PTS","FG","3PT","FT","OREB","DREB","REB","AST","STL","BLK","TO","PF","+/-","PIR"];
function elBoxStats(p){ const fgm=(p.FieldGoalsMade2||0)+(p.FieldGoalsMade3||0), fga=(p.FieldGoalsAttempted2||0)+(p.FieldGoalsAttempted3||0);
  return [String(parseInt(String(p.Minutes||"0").split(":")[0],10)||0), String(p.Points||0), `${fgm}-${fga}`, `${p.FieldGoalsMade3||0}-${p.FieldGoalsAttempted3||0}`, `${p.FreeThrowsMade||0}-${p.FreeThrowsAttempted||0}`,
    String(p.OffensiveRebounds||0), String(p.DefensiveRebounds||0), String(p.TotalRebounds||0), String(p.Assistances||0), String(p.Steals||0), String(p.BlocksFavour||0),
    String(p.Turnovers||0), String(p.FoulsCommited||0), (p.Plusminus>0?"+":"")+String(p.Plusminus??0), String(p.Valuation??0)]; }
// Kendi basit modelimiz (EuroLeague'de ESPN olasılığı yok): maç başına sayı farkı (az maçta sıfıra çekilir) + 3 sayı saha avantajı,
// beklenen fark lojistik eğriyle olasılığa çevrilir. Puan durumu maçın turundan bir önceki turun sonundakidir.
async function elStandAt(n){ if(n<1) return null;
  const r=await cached("el_st_"+n, `${ELAPI}/v2/competitions/E/seasons/${elSeason()}/rounds/${n}/standings`, 30*60e3).catch(()=>null);
  const m={}; for(const x of r?.[0]?.standings||[]){ const d=x.data||{}; m[x.club?.code]=d; } return Object.keys(m).length?m:null; }
async function elHomeMg(g){
  const st=await elStandAt((g.round||1)-1); if(!st) return null;
  const net=c=>{ const d=st[c]; if(!d?.gamesPlayed) return 0; return (d.pointsFavour-d.pointsAgainst)/d.gamesPlayed * d.gamesPlayed/(d.gamesPlayed+4); };
  return net(g.local.club.code)-net(g.road.club.code)+3;   // ev sahibinin beklenen farkı
}
async function elHomeProb(g){ const mg=await elHomeMg(g); return mg==null ? null : 1/(1+Math.exp(-mg/7)); }
// Maç içi kazanma ihtimali (kendi modelimiz): kalan süreye göre beklenen fark = şimdiki fark + maç önü beklentinin kalan kısmı,
// belirsizlik kalan sürenin kareköküyle küçülür (EuroLeague'de bir maçın farkı ortalama ±11 sayı oynar)
const elNormCdf = z => { const t=1/(1+0.2316419*Math.abs(z)), d=0.3989423*Math.exp(-z*z/2), p=d*t*(0.3193815+t*(-0.3565638+t*(1.781478+t*(-1.821256+t*1.330274)))); return z>0?1-p:p; };
function elWinProb(plays, mg){
  return plays.filter(p=>p.period?.number).map(p=>{ const per=p.period.number, [m,sec]=String(p.clock?.displayValue||"0:00").split(":").map(Number);
    const left = per<=4 ? (4-per)*QLEN + (m||0) + (sec||0)/60 : (m||0) + (sec||0)/60, frac=Math.max(0, left/GMIN);
    const d=(p.homeScore||0)-(p.awayScore||0), mu=d+(mg||0)*frac, sd=11*Math.sqrt(frac);
    const hw = sd<0.3 ? (d>0?1:d<0?0:0.5) : elNormCdf(mu/sd);
    return { playId:p.id, homeWinPercentage: Math.min(0.999, Math.max(0.001, hw)) }; });
}
async function elLastFive(code, before){
  const r=await cached("el_sched_"+code, `${ELAPI}/v2/competitions/E/seasons/${elSeason()}/games?teamCode=${code}`, 3*36e5).catch(()=>null);
  const G=(r?.data||[]).filter(x=>x.played && x.utcDate<before).sort((a,b)=>a.utcDate.localeCompare(b.utcDate)).slice(-5);
  return { team:{abbreviation:code}, events:G.map(x=>{ const home=x.local.club.code===code, me=home?x.local:x.road, op=home?x.road:x.local;
    return { gameResult: me.score>op.score?"W":"L", atVs: home?"vs":"@", id:elGid(x), gameDate:x.utcDate, opponent:{abbreviation:op.club.code}, score:`${me.score}-${op.score}`, homeTeamScore:x.local.score, awayTeamScore:x.road.score }; }) };
}
// EuroLeague oyun akışı (live.euroleague.net PlayByPlay) -> ESPN "plays" biçimi. A takımı ev sahibi.
const EL_PT = {"2FGM":[2,1,2],"2FGA":[0,1,2],"3FGM":[3,1,3],"3FGA":[0,1,3],"FTM":[1,1,1],"FTA":[0,1,1]};
const EL_PTXT = {"2FGM":"2 sayılık isabet","2FGA":"2 sayılık kaçan şut","3FGM":"Üçlük isabet","3FGA":"Kaçan üçlük","FTM":"Serbest atış isabet","FTA":"Kaçan serbest atış",
  "D":"Savunma ribaundu","O":"Hücum ribaundu","AS":"Asist","TO":"Top kaybı","ST":"Top çalma","FV":"Blok","CM":"Faul","RV":"Faul aldı","TOUT":"Mola","IN":"Oyuna girdi","OUT":"Oyundan çıktı","BP":"Periyot başladı","EP":"Periyot bitti","EG":"Maç bitti","JB":"Hava atışı"};
async function elPlays(code, live){
  const d=await (live ? elFetch(`https://live.euroleague.net/api/PlayByPlay?gamecode=${code}&seasoncode=${elSeason()}&_=${Math.floor(Date.now()/15e3)}`)
    : cached("el_pbp_"+code, `https://live.euroleague.net/api/PlayByPlay?gamecode=${code}&seasoncode=${elSeason()}`, 6*36e5));
  const all=["FirstQuarter","SecondQuarter","ThirdQuarter","ForthQuarter","ExtraTime"].flatMap((k,qi)=>(d?.[k]||[]).map(p=>({...p, _q:qi})));
  let hs=0, as=0, lastPer=0, clk="";
  return all.map(p=>{ const ty=String(p.PLAYTYPE||"").trim(), tc=String(p.CODETEAM||"").trim(), m=EL_PT[ty];
    const per = p._q<4 ? p._q+1 : 5+Math.max(0, Math.floor(((p.MINUTE||41)-41)/5));
    if(per!==lastPer){ lastPer=per; clk = per<=4 ? `${QLEN}:00` : "05:00"; }
    if(p.MARKERTIME) clk=p.MARKERTIME; else if(ty==="EP"||ty==="EG") clk="00:00";   // saati olmayan satırlar bir öncekinin saatini alır
    if(p.POINTS_A!=null) hs=p.POINTS_A; if(p.POINTS_B!=null) as=p.POINTS_B;
    const pid=String(p.PLAYER_ID||"").trim();
    return { id:String(p.NUMBEROFPLAY), period:{number:per}, clock:{displayValue:clk}, team: tc?{id:tc}:undefined,
      type:{text: ty==="FTM"||ty==="FTA"?"Free Throw":EL_PTXT[ty]||ty}, text: (p.PLAYER?elName(p.PLAYER)+" · ":"")+(EL_PTXT[ty]||p.PLAYINFO||ty),
      scoringPlay: !!(m && m[0]>0), scoreValue: m?m[0]:0, shootingPlay: !!m, pointsAttempted: m?m[2]:0,
      homeScore: hs, awayScore: as, participants: pid?[{athlete:{id:elPid(pid)}}]:[] }; });
}
async function elSummary(id){
  const code=elCodeOf(id), g=await elGameByCode(code); if(!g) throw new Error("EuroLeague maçı bulunamadı");
  const st=elState(g);
  let bx=null; if(st!=="pre") bx=await elFetch(`https://live.euroleague.net/api/Boxscore?gamecode=${code}&seasoncode=${elSeason()}${st==="in"?"&_="+Math.floor(Date.now()/15e3):""}`).catch(()=>null);
  if(bx && st==="in") elLivePatch(g, bx);
  const ev=elEvent(g);
  const plays = st!=="pre" ? await elPlays(code, st==="in").catch(()=>[]) : [];
  const [mg, ...l5] = await Promise.all([elHomeMg(g).catch(()=>null), ...[g.local.club.code, g.road.club.code].map(c=>elLastFive(c, g.utcDate).catch(()=>({team:{abbreviation:c},events:[]})))]);
  const hp = mg==null ? null : 1/(1+Math.exp(-mg/7));
  const roster={};   // kadrolardan fotoğraf
  const teams=[g.local.club, g.road.club];
  await Promise.all(teams.map(async c=>{ try{ for(const r of await elRoster(c.code)) roster[elPid(r.code)]=r; }catch(e){} }));
  const players = bx ? (bx.Stats||[]).map((T,i)=>{ const club=teams[i]||{}; return { team:{abbreviation:club.code, id:club.code, displayName:club.name, logo:club.images?.crest||""},
    statistics:[{ names:EL_BOX_NAMES, keys:EL_BOX_KEYS, labels:EL_BOX_NAMES,
      athletes:(T.PlayersStats||[]).map(p=>{ const pid=elPid(p.Player_ID), r=roster[pid];
        return { athlete:{ id:pid, displayName:elName(p.Player), shortName:elName(p.Player), jersey:p.Dorsal||"", headshot:{href:r?.img||""} },
          starter:!!p.IsStarter, didNotPlay: !p.IsPlaying && !p.Minutes, stats: p.IsPlaying||p.Minutes ? elBoxStats(p) : [] }; }) }] }; }) : [];
  const tstat = (T,club) => { const x=T?.totr||{}, fgm=(x.FieldGoalsMade2||0)+(x.FieldGoalsMade3||0), fga=(x.FieldGoalsAttempted2||0)+(x.FieldGoalsAttempted3||0);
    const S2=(name,label,v)=>({name,label,displayValue:String(v)});
    return { team:{abbreviation:club.code, displayName:club.name}, statistics:[S2("fieldGoalsMade-fieldGoalsAttempted","FG",`${fgm}-${fga}`), S2("fieldGoalPct","FG%",fga?(fgm/fga*100).toFixed(1):"0"),
      S2("threePointFieldGoalsMade-threePointFieldGoalsAttempted","3PT",`${x.FieldGoalsMade3||0}-${x.FieldGoalsAttempted3||0}`), S2("threePointFieldGoalPct","3P%",x.FieldGoalsAttempted3?((x.FieldGoalsMade3||0)/x.FieldGoalsAttempted3*100).toFixed(1):"0"),
      S2("freeThrowsMade-freeThrowsAttempted","FT",`${x.FreeThrowsMade||0}-${x.FreeThrowsAttempted||0}`), S2("freeThrowPct","FT%",x.FreeThrowsAttempted?((x.FreeThrowsMade||0)/x.FreeThrowsAttempted*100).toFixed(1):"0"),
      S2("totalRebounds","REB",x.TotalRebounds||0), S2("offensiveRebounds","OR",x.OffensiveRebounds||0), S2("defensiveRebounds","DR",x.DefensiveRebounds||0), S2("assists","AST",x.Assistances||0),
      S2("steals","STL",x.Steals||0), S2("blocks","BLK",x.BlocksFavour||0), S2("totalTurnovers","TO",x.Turnovers||0), S2("fouls","PF",x.FoulsCommited||0)] }; };
  const done = st==="post" && bx && bx.Live===false;
  return { header:{ id, competitions:[{ ...ev.competitions[0], status:{...ev.status, type:{...ev.status.type, completed:done}}, date:ev.date }] },
    boxscore:{ players, teams: bx ? (bx.Stats||[]).map((T,i)=>tstat(T,teams[i]||{})) : [] },
    gameInfo:{ venue:{fullName:g.venue?.name||"", address:{city:""}}, attendance: bx?.Attendance ? +bx.Attendance : (g.audience||0),
      officials:String(bx?.Referees||"").split(/,\s*/).reduce((a,x,i,arr)=>{ if(i%2===0 && arr[i+1]) a.push({displayName:elName(arr[i]+", "+arr[i+1])}); return a; },[]) },
    predictor: hp!=null ? { homeTeam:{gameProjection:(hp*100).toFixed(1)}, awayTeam:{gameProjection:((1-hp)*100).toFixed(1)} } : undefined,
    plays, winprobability: plays.length>20 ? elWinProb(plays, mg) : [], lastFiveGames:l5, seasonseries:[], injuries:[], leaders:[] };
}
async function elEspn(path){
  let m;
  if((m=/^\/scoreboard\?dates=(\d{8})/.exec(path))) return { events:(await elDayGames(m[1])).map(elEvent) };
  if((m=/^\/summary\?event=(\d+)/.exec(path))) return elSummary(m[1]);
  if((m=/^\/teams\/([A-Z]{3})\/roster/.exec(path))) return { athletes:(await elRoster(m[1])).map(r=>({ id:elPid(r.code), displayName:elName(r.n), position:{abbreviation:r.pos||""}, jersey:r.no, headshot:{href:r.img}, injuries:[] })) };
  if((m=/^\/teams\/([A-Z]{3})\/schedule/.exec(path))){ const r=await cached("el_sched_"+m[1], `${ELAPI}/v2/competitions/E/seasons/${elSeason()}/games?teamCode=${m[1]}`, 3*36e5); return { events:(r?.data||[]).map(elEvent) }; }
  throw new Error("EuroLeague verisinde karşılığı yok: "+path);
}
// ESPN'in "web" uçları (oyuncu kartı, liderler, sakatlar, puan durumu): EuroLeague karşılıkları sonraki aşamalarda; şimdilik boş döner
async function elWeb(url){
  let m;
  if((m=/\/teams\/([A-Z]{3})\/schedule/.exec(url))) return elEspn(`/teams/${m[1]}/schedule`);
  if(/injuries/.test(url)) return { injuries:[] };
  // oyuncu kartı: sezon ortalamaları ve son maçlar data/el/players.json'dan (scripts/sync.py)
  if((m=/athletes\/(\d+)\/overview/.exec(url))){ const p=S.pstats?.[m[1]]; if(!p?.gp) return {};
    const f=v=>((v||0)/p.gp).toFixed(1), pc=(a,b)=>b?(a/b*100).toFixed(1):"0.0";
    return { statistics:{ labels:["GP","MIN","PTS","REB","AST","FG%","3P%","STL","BLK"],
      splits:[{ displayName:"Regular Season", stats:[String(p.gp), p.min!=null?f(p.min):"–", f(p.pts), f(p.reb), f(p.ast), pc(p.fgm,p.fga), pc(p.tpm,p.tpa), f(p.stl), f(p.blk)] }] } }; }
  if((m=/athletes\/(\d+)\/gamelog/.exec(url))){ const lg=(S.pstats?.[m[1]]?.lg||[]).slice().reverse(), events={};
    const names=["minutes","points","totalRebounds","assists","steals","blocks","fieldGoalsMade-fieldGoalsAttempted","threePointFieldGoalsMade-threePointFieldGoalsAttempted","fieldGoalPct"];
    const ev=lg.map((r,i)=>{ const id=r[11]||("x"+i), d=String(r[0]);
      events[id]={ gameDate:`${d.slice(0,4)}-${d.slice(4,6)}-${d.slice(6,8)}T18:00:00Z`, atVs:r[13]||"", opponent:{abbreviation:r[12]||""}, gameResult:r[6]?"W":"L", score:r[14]||"" };
      return { eventId:id, stats:[String(r[15]??"–"), r[1], r[2], r[3], r[4], r[5], `${r[7]}-${r[8]}`, `${r[9]}-${r[10]}`, r[8]?(r[7]/r[8]*100).toFixed(1):"0.0"] }; });
    return { names, events, seasonTypes:[{ categories:[{ events:ev }] }] }; }
  return {};
}
async function openEL(){
  if(!elVisible()) return;
  openSheet(`<h3 id="shTitle">EuroLeague ligi</h3><p class="muted">Yükleniyor…</p>`);
  await loadElMe();
  if(S.elMe) return elHome();
  $("#shBody").innerHTML = `<div class="el-join">
    <div class="el-badge">EL</div>
    <h3 id="shTitle">EuroLeague ligine katılmak ister misin?</h3>
    <p>NBA liginin yanında ayrı bir EuroLeague tahmin ligi. İstersen ikisinde birden oynarsın, istersen sadece birinde.</p>
    <ul class="el-ul"><li>Kendi tahminleri, kendi puan durumu ve ödülleri olur; NBA puanların etkilenmez.</li>
      <li>Bu lig için ayrı bir profil kurarsın: favori takım, avatar, renk ve takım adı.</li>
      <li>Maçlar Türkiye saatiyle çoğunlukla akşam 20:00–22:30 arası.</li></ul>
    <div class="b-two"><button class="btn" type="button" data-elno>Şimdi değil</button><button class="btn primary-ish" type="button" data-eljoin>Katıl ›</button></div>
    ${EL_OPEN?"":`<p class="muted" style="font-size:12px;margin-top:10px">Kapalı beta: bu düğmeyi şimdilik yalnızca sen görüyorsun.</p>`}</div>`;
  $("[data-elno]").onclick=()=>closeSheet();
  $("[data-eljoin]").onclick=()=>elSetup();
}

// kurulum / düzenleme: 1 takım · 2 avatar · 3 renk · 4 takım adı
async function elSetup(start=0){
  const me=S.elMe||{};
  const st = S.elDraft = {step:start, fav:me.favTeam||"", av:me.av||"", color:me.color||"", club:me.club||"", avTeam:me.favTeam||"", edit:!!S.elMe};
  $("#shBody").innerHTML=`<p class="muted">Takımlar yükleniyor…</p>`;
  let clubs=[]; try{ clubs=await elClubs(); }catch(e){}
  if(!clubs.length){ $("#shBody").innerHTML=`<div class="note">EuroLeague verisine şu an ulaşılamıyor. Biraz sonra tekrar dene.</div>`; return; }
  await loadElPlayers();
  const STEPS=["Favori takımın","Avatarın","Rengin","Takımının adı"];
  const crest=c=>c?.images?.crest||"";
  const paint=async()=>{
    const c=clubs.find(x=>x.code===st.fav);
    let body="";
    if(st.step===0) body=`<p class="muted">EuroLeague'de en çok kimi tutuyorsun? Profilinde ve avatarında görünür.</p>
      <div class="el-clubs">${clubs.map(x=>`<button type="button" class="el-club" data-elfav="${escA(x.code)}" aria-pressed="${st.fav===x.code}"><img src="${escA(crest(x))}" alt="" loading="lazy"><small>${esc(x.editorialName||x.abbreviatedName||x.name)}</small></button>`).join("")}</div>`;
    if(st.step===1){
      const team=st.avTeam||st.fav||clubs[0].code; let ros=[]; try{ ros=await elRoster(team); }catch(e){}
      body=`<p class="muted">Avatarın bir EuroLeague oyuncusunun fotoğrafı olur. Takım seçip oyuncuya dokun.</p>
        <div class="chips el-tch">${clubs.map(x=>`<button class="chip" type="button" data-elavt="${escA(x.code)}" aria-pressed="${team===x.code}"><img src="${escA(crest(x))}" alt="" width="16" height="16">${esc(x.editorialName||x.code)}</button>`).join("")}</div>
        <div class="pf-avs el-avs">${ros.length?ros.map(r=>{ const v=elAvKey(r.img); if(!v) return ""; return `<button class="pf-av" type="button" data-elav="${escA(v)}" aria-pressed="${st.av===v}"><img src="${escA(r.img)}" alt="" loading="lazy"><small>${esc(elName(r.n).split(" ").slice(-1)[0])}</small></button>`; }).join(""):`<p class="muted">Bu takımın fotoğrafları şu an gelmedi.</p>`}</div>`; }
    if(st.step===2){ const usedBy=c2=>Object.entries(S.elp||{}).filter(([u,p])=>u!==S.uid && p.color===c2).map(([u])=>pname(u));
      body=`<p class="muted">Bu ligdeki sıralamalarda adın bu renkle görünür.</p><div class="pf-colors">${PKEYS.map(c2=>{ const u=usedBy(c2); return `<button class="pf-col" type="button" data-elcol="${c2}" style="--c:var(--${c2})" aria-pressed="${st.color===c2}" title="${u.length?esc(u.join(", "))+" de kullanıyor":""}">${u.length?"<i></i>":""}</button>`; }).join("")}</div><small class="muted">Noktalı renkleri bu ligde başka oyuncular kullanıyor.</small>`; }
    if(st.step===3) body=`<p class="muted">Bu ligdeki takımının adı. Puan durumunda adının yerine bu görünür.</p>
      <input id="elClub" class="adm-in" maxlength="40" placeholder="Ör. ${esc(c?.editorialName||"Efes")} Sevenler Derneği" value="${escA(st.club)}"><small class="err" id="elClubErr"></small>`;
    const prev = `<div class="el-prev">${elPrevAv(st)}<span><b style="color:${st.color?`var(--${st.color})`:"var(--ink)"}">${esc(st.club||pname(S.uid))}</b><small>${c?`<img src="${escA(crest(c))}" alt="" width="14" height="14"> ${esc(c.editorialName||c.name)}`:"Takım seçilmedi"}</small></span></div>`;
    $("#shBody").innerHTML=`<h3 id="shTitle">${st.edit?"EuroLeague profilin":"EuroLeague profilini kur"}</h3>
      <div class="el-steps">${STEPS.map((t,i)=>`<button type="button" data-elstep="${i}" class="${i===st.step?"on":i<st.step?"done":""}"><i>${i+1}</i><span>${t}</span></button>`).join("")}</div>
      ${prev}<div class="el-body">${body}</div>
      <div class="b-two el-nav">${st.step?`<button class="btn" type="button" data-elback>‹ Geri</button>`:`<button class="btn" type="button" data-elno>Vazgeç</button>`}
        ${st.step<3?`<button class="btn primary-ish" type="button" data-elnext ${st.step===0&&!st.fav?"disabled":""}>İleri ›</button>`:`<button class="btn primary-ish" type="button" data-elsave>${st.edit?"Kaydet":"Kaydet ve katıl"}</button>`}</div>
      <small class="err" id="elErr"></small>`;
  };
  $("#shBody").onclick=async e=>{
    const t=e.target.closest("[data-elfav],[data-elavt],[data-elav],[data-elcol],[data-elstep],[data-elback],[data-elnext],[data-elsave],[data-elno]"); if(!t) return; const d=t.dataset;
    if(d.elfav!==undefined){ st.fav=d.elfav; st.avTeam=d.elfav; return paint(); }
    if(d.elavt!==undefined){ st.avTeam=d.elavt; return paint(); }
    if(d.elav!==undefined){ st.av = st.av===d.elav ? "" : d.elav; return paint(); }
    if(d.elcol!==undefined){ st.color=d.elcol; return paint(); }
    if(d.elstep!==undefined){ if(+d.elstep>0 && !st.fav) return; st.club=$("#elClub")?.value.trim() ?? st.club; st.step=+d.elstep; return paint(); }
    if(d.elback!==undefined){ st.club=$("#elClub")?.value.trim() ?? st.club; st.step--; return paint(); }
    if(d.elnext!==undefined){ st.step++; return paint(); }
    if(d.elno!==undefined) return closeSheet();
    if(d.elsave!==undefined){
      st.club=($("#elClub")?.value||"").trim().replace(/\s+/g," ");
      const pr=clubProblem(st.club); if(pr){ $("#elClubErr").textContent=pr; return; }
      if(!st.fav){ st.step=0; return paint(); }
      const data={favTeam:st.fav, av:st.av, color:st.color, club:st.club};
      t.disabled=true;
      try{
        if(S.elMe) await updateDoc(doc(S.db,"elPlayers",S.uid), data);
        else await setDoc(doc(S.db,"elPlayers",S.uid), {...data, joined:serverTimestamp()});
        await loadElMe(); S.elp=null; toast(st.edit?"EuroLeague profilin kaydedildi.":"EuroLeague ligine katıldın! EuroLeague moduna geçtin.");
        closeSheet(); if(IS_EL){ setTimeout(()=>location.reload(), 600); return; } if(EL_TABS.includes(S.tab)) betaRender(); else elToggle(true);
      }catch(err){ t.disabled=false; $("#elErr").textContent="Kaydedilemedi. "+(String(err?.code||"").includes("permission")?"Sunucu bu ligi henüz kabul etmiyor (kurallar yayınlanmadı).":"Tekrar dene."); }
    }
  };
  paint();
}
function elPrevAv(st){ const img=elAvUrl(st.av); return `<span class="av lg ${img?"has-img":""}" style="--pc:${st.color?`var(--${st.color})`:"var(--line)"}">${img?`<img class="av-img" src="${escA(img)}" alt="">`:esc(initials(pname(S.uid)))}</span>`; }

async function elHome(){
  const me=S.elMe; if(!me) return openEL();
  let clubs=[]; try{ clubs=await elClubs(); }catch(e){}
  const c=clubs.find(x=>x.code===me.favTeam);
  await loadElPlayers(); const n=Object.keys(S.elp||{}).length;
  $("#shBody").innerHTML=`<h3 id="shTitle">EuroLeague ligi</h3>
    <div class="el-card" style="--pc:${elCol(S.uid)}">${elAvatar(S.uid,"lg")}<span><b style="color:${elCol(S.uid)}">${esc(me.club||pname(S.uid))}</b><small>${esc(pname(S.uid))}${c?` · <img src="${escA(c.images?.crest||"")}" alt="" width="14" height="14"> ${esc(c.editorialName||c.name)}`:""}</small></span></div>
    <div class="b-gr el-soon"><b>Ligde ${n} kişi var.</b><span>${IS_EL?"Tahminler Bu gece sayfasında, puan durumu Sıralama sekmesinde.":"EuroLeague moduna geçmek için başlıktaki EL düğmesine dokun."}</span></div>
    <div class="b-two"><button class="btn" type="button" data-eledit>Profili düzenle</button><button class="btn" type="button" data-elleave>Ligden ayrıl</button></div>`;
  $("[data-eledit]").onclick=()=>elSetup(0);
  $("[data-elleave]").onclick=async e=>{ const b=e.currentTarget; if(b.dataset.sure!=="1"){ b.dataset.sure="1"; b.textContent="Emin misin? Tekrar dokun"; return; }
    try{ await deleteDoc(doc(S.db,"elPlayers",S.uid)); S.elMe=null; S.elp=null; toast("EuroLeague liginden ayrıldın."); closeSheet(); if(IS_EL){ location.href=location.pathname+"#bugece"; return; } if(EL_TABS.includes(S.tab)) location.hash="#"+(BETA.nbaTab||"bugece"); else if(BETA.on) betaRender(); }catch(err){ toast("Yapılamadı, tekrar dene."); } };
}
/* ====================================================== Firebase */
async function initFirebase(){
  S.cfg = await getJSON("config.json?t="+Date.now());
  if(IS_EL) S.cfg.seasonStart = EL_START;   // EuroLeague tahmin ligi bu geceden başlar (scripts/sync.py EL_START ile aynı)
  if(S.cfg.firebase.projectId==="BURAYA" && !Q.has("emu")) return false;
  const app = initializeApp(Q.has("emu") ? {apiKey:"demo", projectId:"demo-tahmin", authDomain:"demo"} : S.cfg.firebase);
  S.auth = getAuth(app); S.db = getFirestore(app);
  if(Q.has("emu")){ connectAuthEmulator(S.auth, "http://127.0.0.1:9099", {disableWarnings:true}); connectFirestoreEmulator(S.db, "127.0.0.1", 8085); }
  return true;
}
async function loadPlayers(){
  const snap = await getDocs(collection(S.db, "players"));
  S.players = {};
  // katılma saati henüz sunucudan gelmediyse "en yeni" say (renk sırası kaymasın)
  snap.forEach(d => { const x=d.data({serverTimestamps:"estimate"});
    S.players[d.id] = {name:x.name, joined:x.joined?.toMillis?.()||Date.now(), color:x.color||"", emoji:x.emoji||"", favTeam:x.favTeam||"", theme:x.theme||"default", av:x.av||"", bio:x.bio||"", ref:x.ref||"", club:x.club?x.club[0].toLocaleUpperCase("tr")+x.club.slice(1):"", rival:x.rival||"", ...("autoPick" in x ? {autoPick:!!x.autoPick} : {}), seen:x.seen?.toMillis?.()||0, vd:Array.isArray(x.vd)?x.vd:[]}; });
  // EuroLeague modu: lig kadrosu elPlayers'tan; takım adı, renk, avatar ve favori takım EuroLeague profilinden gelir.
  // Diğer oyuncuların adları yine görünsün diye S.players hepsini tutar, S.order yalnızca EuroLeague ligindekileri.
  let members = Object.keys(S.players);
  if(IS_EL){ const es=await getDocs(collection(S.db,"elPlayers")).catch(()=>null); S.elp={};
    es?.forEach(d=>{ const x=d.data({serverTimestamps:"estimate"}); S.elp[d.id]=x; const p=S.players[d.id]; if(!p) return;
      Object.assign(p, {club:x.club?x.club[0].toLocaleUpperCase("tr")+x.club.slice(1):"", color:x.color||"", av:x.av||"", favTeam:x.favTeam||"", joined:x.joined?.toMillis?.()||p.joined}); });
    members = members.filter(u=>S.elp[u]); if(S.uid) S.elMe = S.elp[S.uid]||null; }
  S.order = members.sort((a,b) => (S.players[a].joined-S.players[b].joined) || pname(a).localeCompare(pname(b),"tr"));
  S.colorOrder = [...S.order];
  // giriş yapan oyuncu her zaman ilk sırada (iki kişide solda)
  if(S.uid && S.order.includes(S.uid)) S.order = [S.uid, ...S.order.filter(u=>u!==S.uid)];
  $("#playerNames").innerHTML = S.order.map(u=>`<option value="${esc(pname(u))}">`).join("");
}
const pickRef = (gid, uid) => doc(S.db, "picks", `${gid}_${uid}`);
const dailyRef = (day, uid) => doc(S.db, "daily", `${day}_${uid}`);
const progressRef = (day, uid) => doc(S.db, "progress", `${day}_${uid}`);
// okunamazsa (bağlantı ya da kota) undefined döner: eldeki değer silinmez, "tahmin yok" gibi görünmez
async function readPick(gid, uid){ try{ const s=await getDoc(pickRef(gid,uid)); return s.exists()?s.data():null; }catch(e){ return undefined; } }
async function readDaily(day, uid){ try{ const s=await getDoc(dailyRef(day,uid)); return s.exists()?s.data():null; }catch(e){ return undefined; } }

S.loadingDay = {};
function loadDay(day, opts={}){
  // aynı gün için süren bir yükleme varsa onu bekle (açılışta iki kez istenmesin)
  if(S.loadingDay[day]) return S.loadingDay[day];
  return S.loadingDay[day] = loadDayNow(day, opts).finally(()=>{ delete S.loadingDay[day]; });
}
async function loadDayNow(day, {force=false}={}){
  const old = S.days[day];
  if(old && !force && Date.now()-old.at < 20e3) return old;
  let raw=null;
  if(S.preSB?.day===day){ raw=await S.preSB.p; S.preSB=null; }   // açılışta önceden istenmiş liste
  const games = parseGames(raw || await espn(`/scoreboard?dates=${day}&limit=50`));
  // Firestore okuma kotası: maç skorları (ESPN) her yenilemede gelir, tahminler en fazla 3 dakikada bir okunur.
  // Kilitlenmiş tahminler değişmediği için bir kez okunduktan sonra yeniden okunmaz.
  const fsFresh = !!old?.fsAt && Date.now()-old.fsAt < 3*60e3;
  const D = { games, picks: old?.picks||{}, daily: old?.daily||{}, progress: old?.progress||{}, at:Date.now(), fsAt: fsFresh ? old.fsAt : Date.now(), dailyLocked: old?.dailyLocked||{}, chk: old?.chk||{} };
  const firstStart = games.length ? Math.min(...games.map(g=>g.start.getTime())) : Infinity;
  const nightLocked = Date.now() >= (games[0]?.nightLock?.getTime() ?? firstStart);
  const jobs=[];
  for(const g of games){
    D.picks[g.id] = D.picks[g.id]||{};
    for(const uid of S.order){
      if(uid!==S.uid && !started(g)) continue;
      const have = D.picks[g.id][uid], ck = g.id+"_"+uid;
      if((have && started(g) && have._locked) || D.chk[ck]===2) continue;   // kilitli: bir kez okunması yeter
      if(fsFresh && (have || D.chk[ck])) continue;                          // 3 dakika dolmadı
      jobs.push(readPick(g.id, uid).then(p => { if(p===undefined) return;
        D.chk[ck] = started(g) ? 2 : 1;
        if(p){ p._locked = started(g); D.picks[g.id][uid]=p; } else delete D.picks[g.id][uid]; }));
    }
  }
  for(const uid of S.order){
    // kimin kaç maçı doldurduğu yalnızca bütün maçlar başlamadan önce anlamlı
    if(!fsFresh && !games.every(started)) jobs.push(getDoc(progressRef(day, uid)).then(s => { D.progress[uid] = new Set(s.exists() ? s.data().gids||[] : []); }).catch(()=>{}));
    if(uid!==S.uid && !nightLocked) continue;
    if(D.dailyLocked[uid] || (fsFresh && (uid in D.daily || uid===S.uid))) continue;
    jobs.push(readDaily(day, uid).then(d => { if(d===undefined) return; if(d) D.daily[uid]=d; else delete D.daily[uid]; if(nightLocked) D.dailyLocked[uid]=1; }));
  }
  // kilitlenmiş maçlara bırakılan emoji ve yorumlar
  D.talk = old?.talk || {};
  if(games.some(started)) jobs.push(getDocs(query(collection(S.db,"talk"), where("day","==",day))).then(snap => {
    D.talk = {}; snap.forEach(x => { const t=x.data(); (D.talk[t.gid] ||= {})[t.uid] = t; });
  }).catch(()=>{}));
  // playoff seri tahminleri
  D.series = old?.series || {};
  for(const g of games.filter(g=>g.series)) for(const uid of S.order){
    if(uid!==S.uid && !started(g)) continue;
    jobs.push(getDoc(doc(S.db,"series",`${g.series.key}_${uid}`)).then(x => { (D.series[g.series.key] ||= {})[uid] = x.exists() ? x.data() : null; }).catch(()=>{}));
  }
  await Promise.all(jobs);
  S.days[day] = D;
  // biten / süren maçların özetleri (en skorer ve canlı takip için). Sayfayı bekletmez:
  // arka planda yüklenir, gelince ekran yeniden çizilir.
  const need = games.filter(g => g.state==="in" || (g.state==="post" && !S.arch.games[g.id]?.top));
  const fresh = need.filter(g => { const c=S.sums[g.id]; return !c || (g.state!=="post" ? Date.now()-c.at>=25e3 : !sumDone(c.data)); });
  if(fresh.length) Promise.all(fresh.map(g => loadSummary(g).catch(()=>null))).then(()=>{ if(S.uid && S.days[day]===D) render(); });
  // biten maç arşivde yoksa (sayfa gece boyunca açık kaldıysa) arşivi arada bir tazele: kesin skorer ve puanlar oradan gelir
  if(games.some(g => g.state==="post" && !S.arch.games[g.id]?.top)) refreshArch().then(ch=>{ if(ch && S.uid && S.days[day]===D) render(); });
  return D;
}

/* ====================================================== kaydetme */
async function savePick(g, {quiet=false}={}){
  const d = S.draft[g.id]; if(!d) return;
  if(!(d.winner && d.margin && d.scorerId)) return;
  if(started(g)){ toast(lockedMsg(g)); return; }
  const D = S.days[S.day];
  const prev = D.picks[g.id]?.[S.uid];
  if(prev && prev.winner===d.winner && prev.margin===d.margin && prev.scorerId===d.scorerId) return;
  d.saving = true; renderGames();
  try{
    // start = kilidin dayanağı (maçın kendi saati; kural 10 dk önce kapatır). Kaydedilmiş tahminde eski değer korunur.
    const data = { uid:S.uid, gameId:g.id, day:S.day, start: prev?.start || Timestamp.fromDate(g.lockBase),
      winner:d.winner, margin:d.margin, scorerId:d.scorerId, scorerName:d.scorerName, updatedAt:serverTimestamp() };
    await setDoc(pickRef(g.id, S.uid), data);
    D.picks[g.id][S.uid] = {...data, updatedAt:Timestamp.now()};
    d.err = null; d.justSaved = Date.now();
    if(!quiet) toast(pick(["Tahmin kaydedildi.","Tamamdır, tahminin kaydedildi.","Kaydedildi. Şimdi maçı bekle.","Tahminin alındı."]));
    setDoc(progressRef(S.day, S.uid), {uid:S.uid, day:S.day, gids:arrayUnion(g.id), updatedAt:serverTimestamp()}, {merge:true})
      .then(()=>{ (D.progress[S.uid] ||= new Set()).add(g.id); renderDayView(); }).catch(()=>{});
  }catch(e){
    d.err = started(g) ? "Kilitlendi, kaydedilemedi." : "Kaydedilemedi, tekrar dene.";
  }
  d.saving = false; renderGames(); renderStatus();
  if(!d.err){ setTimeout(()=>{ S.edit.delete(g.id); if(S.tab==="tahmin" && S.sub==="maclar") renderGames(); }, 1500); S.nudgePending=true; setTimeout(nudgeDaily, 1700); }
}
// Banko seçme penceresi (kaydedilmiş kartlarda ★ düğmesi görünmediği için doğrudan buradan seçilir)
function openBankoPicker(){
  const D=S.days[S.day]; if(!D || Date.now()>=D.games[0].nightLock.getTime()) return toast("Banko gecenin ilk maçından 10 dk önce kilitlendi.");
  const gl=D.games.filter(g=>!started(g));
  openSheet(`<div class="nudge-d"><h3 id="shTitle">★ Günün bankosu</h3><p class="muted">Bankoda kazanan puanın 2 katı; bilemezsen -1. Bir maç seç:</p>
    <div class="nd-g">${gl.map(g=>{ const p=D.picks[g.id]?.[S.uid]; if(YE()) return yBankoB(g,p,D); return `<button class="btn nd-b" data-ndb="${g.id}" type="button"><b>${escA(g.away.abbr)} @ ${escA(g.home.abbr)}</b><small>${p?`seçimin: ${escA(p.winner)}`:"henüz tahmin yok"}</small></button>`; }).join("")}</div></div>`);
  $$("[data-ndb]").forEach(b=>b.onclick=async()=>{ const g=D.games.find(x=>x.id===b.dataset.ndb); if(!g) return; closeSheet(); await saveDaily({confGame:g.id, confStart:g.nightBase}); });
}
// Bütün açık maçlar doldu ama banko ya da günün oyuncusu eksikse bir kez sor (en çok unutulan iki şey)
S.nudged={};
function nudgeDaily(){
  if(BETA.on && BETA.deck){ S.nudgePending=false; return; }   // yeni destede ekstralar son kartta
  const D=S.days[S.day]; if(!S.nudgePending || !D || S.day!==S.today || S.nudged[S.day]) return;
  if(!$("#sheet").classList.contains("hide") || S.chatOpen) return;   // pencere açıksa kapanınca tekrar bakılır
  S.nudgePending=false;
  if(!D.games.length || Date.now()>=D.games[0].nightLock.getTime()) return;
  const open=D.games.filter(g=>!started(g)); if(!open.length || open.some(g=>!D.picks[g.id]?.[S.uid])) return;
  const daily=D.daily[S.uid]||{}, noB=!daily.confGame, noDp=!daily.dayPlayerId;
  if(!noB && !noDp) return;
  S.nudged[S.day]=true;
  const gl=open.filter(g=>D.picks[g.id]?.[S.uid]);
  openSheet(`<div class="nudge-d"><h3 id="shTitle">Neredeyse tamam 👌</h3>
    <p>Bütün maçları doldurdun ama ${noB&&noDp?"<b>banko</b> ve <b>günün oyuncusu</b>":noB?"<b>banko</b>":"<b>günün oyuncusu</b>"} eksik. İkisi de gecenin ilk maçından 10 dakika önce kilitlenir.</p>
    ${noB?`<h4>Banko</h4><p class="muted">Bankoda kazanan puanın 2 katı; bilemezsen -1. Bir maç seç:</p><div class="nd-g">${gl.map(g=>{ const p=D.picks[g.id][S.uid]; return `<button class="btn nd-b" data-ndb="${g.id}" type="button"><b>${escA(g.away.abbr)} @ ${escA(g.home.abbr)}</b><small>seçimin: ${escA(p.winner)}</small></button>`; }).join("")}</div>`:""}
    ${noDp?`<h4>Günün oyuncusu</h4><p class="muted">Gecenin en çok sayı atanını bilirsen +3.</p><button class="btn primary" id="ndDp" type="button">Günün oyuncusunu seç</button>`:""}
    <button class="linkish nd-later" id="ndLater" type="button">Sonra seçerim</button></div>`);
  $$("[data-ndb]").forEach(b=>b.onclick=async()=>{ const g=D.games.find(x=>x.id===b.dataset.ndb); if(!g) return; closeSheet(); await saveDaily({confGame:g.id, confStart:g.nightBase}); if(noDp){ S.nudged[S.day]=false; S.nudgePending=true; setTimeout(nudgeDaily, 600); } });
  if($("#ndDp")) $("#ndDp").onclick=()=>openPlayerPicker({mode:"day"});
  $("#ndLater").onclick=()=>closeSheet();
}
async function saveDaily(patch){
  const D = S.days[S.day];
  const firstStart = Math.min(...D.games.map(g=>g.start.getTime()));
  const cur = D.daily[S.uid] || {};
  const data = { uid:S.uid, day:S.day, firstStart: cur.firstStart || Timestamp.fromMillis(firstStart) };
  for(const k of ["confGame","confStart","confAt","dayPlayerId","dayPlayerName","dayAt","q","qAt"]) if(cur[k]!==undefined) data[k]=cur[k];
  if(patch.confGame){ data.confGame=patch.confGame; data.confStart=Timestamp.fromDate(patch.confStart); data.confAt=serverTimestamp(); }
  if(patch.dayPlayerId){ data.dayPlayerId=patch.dayPlayerId; data.dayPlayerName=patch.dayPlayerName; data.dayAt=serverTimestamp(); }
  if(patch.q){ data.q=patch.q; data.qAt=serverTimestamp(); }
  try{
    await setDoc(dailyRef(S.day, S.uid), data);
    // sunucunun yazdığı saatleri geri oku; sonraki kayıt bunları aynen göndermeli
    D.daily[S.uid] = await readDaily(S.day, S.uid) || D.daily[S.uid];
    toast(patch.confGame ? pick(["Banko seçildi.","Bankon hazır, umarım tutar.","Banko kaydedildi."]) : patch.q ? pick(["Cevabın kaydedildi.","Cevabını aldık.","Kaydedildi, gece bitince belli olur."]) : pick(["Günün oyuncusu seçildi.","Günün oyuncusu kaydedildi.","Seçimin kaydedildi, umarım bu gece şov yapar."]));
  }catch(e){ toast("Kaydedilemedi: süre dolmuş olabilir."); }
  render();
}

/* ====================================================== görsel yardımcılar */
// Takım ana / ikincil renkleri (ESPN). Çok koyu renk koyu temada ikincisiyle değiştirilir.
const TEAM_COL = {ATL:["c8102e","fdb927"],BOS:["008348","ffffff"],BKN:["000000","ffffff"],CHA:["008ca8","1d1060"],CHI:["ce1141","000000"],CLE:["860038","bc945c"],
  DAL:["0064b1","bbc4ca"],DEN:["0e2240","fec524"],DET:["1d428a","c8102e"],GS:["fdb927","1d428a"],HOU:["ce0e2d","000000"],IND:["0c2340","ffd520"],LAC:["12173f","c8102e"],
  LAL:["552583","fdb927"],MEM:["5d76a9","12173f"],MIA:["98002e","000000"],MIL:["00471b","eee1c6"],MIN:["266092","79bc43"],NO:["0a2240","b4975a"],NY:["1d428a","f58426"],
  OKC:["007ac1","ef3b24"],ORL:["0150b5","9ca0a3"],PHI:["1d428a","e01234"],PHX:["29127a","e56020"],POR:["e03a3e","000000"],SAC:["5a2d81","6a7a82"],SA:["000000","c4ced4"],
  TOR:["d91244","000000"],UTAH:["4e008e","79a3dc"],WSH:["e31837","002b5c"]};
// iki renk arasındaki zıtlık (WCAG) ve bir rengi zeminde okunur hale getirme
const hexMix = (a,b,t) => { const A=parseInt(a,16), B=parseInt(b,16); return [16,8,0].map(k=>Math.round(((A>>k)&255)*t+((B>>k)&255)*(1-t)).toString(16).padStart(2,"0")).join(""); };
const contrast = (a,b) => { const x=lum(a), y=lum(b); return (Math.max(x,y)+.05)/(Math.min(x,y)+.05); };
function readableOn(hex, bgs, min=4.5){
  let c=hex.replace("#",""); const darkBg = lum(bgs[0]) < .2;
  for(let i=0;i<20 && bgs.some(b=>contrast(c,b)<min);i++) c=hexMix(c, darkBg?"ffffff":"000000", .88);
  return "#"+c;
}
const lum = h => { const n=parseInt(h,16), c=[n>>16&255,n>>8&255,n&255].map(v=>{v/=255; return v<=.03928?v/12.92:((v+.055)/1.055)**2.4;}); return .2126*c[0]+.7152*c[1]+.0722*c[2]; };
// EuroLeague kulüp renkleri (birincil, ikincil)
const EL_TCOL = {IST:["1B3D8F","D7262D"],MIL:["D0102A","FFFFFF"],BES:["111111","FFFFFF"],RED:["D3202E","FFFFFF"],DUB:["0F1E3C","C8A24A"],BAR:["004D98","A50044"],MUN:["DC052D","0066B2"],ULK:["1C2B57","FFED00"],HTA:["D71920","FFFFFF"],BAS:["9E1B32","1F2A44"],ASV:["00843D","FFFFFF"],TEL:["FFD200","003DA5"],OLY:["D7141A","FFFFFF"],PAN:["007A33","FFFFFF"],PRS:["111111","E40046"],PAR:["111111","FFFFFF"],MAD:["3E2A7E","FEBE10"],PAM:["F47920","111111"],VIR:["111111","FFFFFF"],ZAL:["006A44","FFFFFF"]};
const TCOL = () => IS_EL ? EL_TCOL : TEAM_COL;
function tcol(abbr){
  const c = TCOL()[abbr]; if(!c) return "var(--line)";
  return "#" + (isDark() && lum(c[0]) < .03 ? c[1] : c[0]);
}
// İki takımın rengi birbirine çok yakınsa ev sahibi ikinci rengini kullanır (ör. Lakers–Jazz)
function pairCols(a, h){
  const ca=tcol(a), ch=tcol(h), hx=c=>c.startsWith("#")?[1,3,5].map(i=>parseInt(c.slice(i,i+2),16)):null;
  const A=hx(ca), H=hx(ch);
  if(A && H && Math.hypot(A[0]-H[0],A[1]-H[1],A[2]-H[2]) < 90){ const alt=TCOL()[h]?.[1]; if(alt && lum(alt)>.03 && lum(alt)<.9) return [ca,"#"+alt]; }
  return [ca,ch];
}
const initials = n => String(n||"?").trim().split(/\s+/).slice(0,2).map(w=>w[0]).join("").toLocaleUpperCase("tr");
// Avatar olarak seçilebilen 50 oyuncu (CBS Sports 2026-27 ilk 50 sıralaması) ve 30 takım logosu
const STARS = [["5104157","Victor Wembanyama"],["4278073","Shai Gilgeous-Alexander"],["3112335","Nikola Jokic"],["3945274","Luka Doncic"],["4594268","Anthony Edwards"],["3032977","Giannis Antetokounmpo"],["3934672","Jalen Brunson"],["4432166","Cade Cunningham"],["4065648","Jayson Tatum"],["3975","Stephen Curry"],["6450","Kawhi Leonard"],["4396993","Tyrese Haliburton"],["4431678","Tyrese Maxey"],["3908809","Donovan Mitchell"],["3202","Kevin Durant"],["3136195","Karl-Anthony Towns"],["3917376","Jaylen Brown"],["4433134","Scottie Barnes"],["1966","LeBron James"],["4593803","Jalen Williams"],["3149673","Pascal Siakam"],["4432158","Evan Mobley"],["4066261","Bam Adebayo"],["3934719","OG Anunoby"],["5041939","Cooper Flagg"],["3136193","Devin Booker"],["4683021","Deni Avdija"],["4433255","Chet Holmgren"],["3936299","Jamal Murray"],["4701230","Jalen Johnson"],["4066457","Austin Reaves"],["4684740","Amen Thompson"],["3078576","Derrick White"],["4433621","Jalen Duren"],["4871144","Alperen Sengun"],["4277961","Jaren Jackson Jr."],["3059318","Joel Embiid"],["5037871","Dylan Harper"],["6583","Anthony Davis"],["4845367","Stephon Castle"],["4432816","LaMelo Ball"],["4066336","Lauri Markkanen"],["6442","Kyrie Irving"],["4566434","Franz Wagner"],["4432573","Paolo Banchero"],["3032976","Rudy Gobert"],["3992","James Harden"],["5061575","Kon Knueppel"],["4431671","Jaden McDaniels"],["4397688","Trey Murphy III"]];
const EL_IMGS = {};   // EuroLeague oyuncu fotoğrafları: oyuncu kimliği -> adres (kadrolardan ve allplayers.json'dan)
const FACE = id => IS_EL ? (EL_IMGS[safeId(id)]||"") : `https://a.espncdn.com/combiner/i?img=/i/headshots/nba/players/full/${safeId(id)}.png&w=96&h=70&scale=crop&cquality=70`;
const faceImg = (id, cls="face") => id ? `<img class="${cls}" src="${FACE(id)}" alt="" loading="lazy">` : "";
const HEADSHOT = id => IS_EL ? (EL_IMGS[safeId(id)]||"") : `https://a.espncdn.com/combiner/i?img=/i/headshots/nba/players/full/${safeId(id)}.png&w=160&h=117&scale=crop&cquality=70`;
// Avatar yalnızca basketbolcu olabilir ("p:id"); eski takım logosu ve emoji avatarları gösterilmez, baş harfler görünür
// WNBA: 2026 normal sezonunun en çok sayı ortalaması tutturan 15 oyuncusu (ESPN istatistikleri, ESPN oyuncu numarasıyla)
const WSTARS = [["3149391","A'ja Wilson"],["3142191","Kelsey Mitchell"],["4433403","Caitlin Clark"],["2998938","Kahleah Copper"],["4433730","Paige Bueckers"],
  ["3904576","Marina Mabrey"],["2998928","Breanna Stewart"],["4433791","Olivia Miles"],["3058901","Allisha Gray"],["4065870","Jackie Young"],
  ["4398674","Rhyne Howard"],["2529205","Kayla McBride"],["1068","Nneka Ogwumike"],["5220150","Dominique Malonga"],["4398911","Shakira Austin"]];
const WHEADSHOT = id => `https://a.espncdn.com/combiner/i?img=/i/headshots/wnba/players/full/${id}.png&w=160&h=117&scale=crop&cquality=70`;
// 1.42.6: ESPN dışı özel avatar fotoğrafları (ESPN kimliğiyle eşleşir, kurallar değişmez)
const AV_LOCAL = {"3102532":"icons/players/micic-efes.webp"}, AV_EXTRA = [["3102532","Vasilije Mićić"]];
const avHead = id => AV_LOCAL[id] || HEADSHOT(id);
const avImg = av => { if(/^e:/.test(av||"")){ const u=elAvUrl(av); return u?`<img class="av-img" src="${escA(u)}" alt="" loading="lazy">`:""; } const m=/^([pw]):(\w+)$/.exec(av||""); return m ? `<img class="av-img${AV_LOCAL[m[2]]?" av-loc":""}" src="${m[1]==="w"?WHEADSHOT(m[2]):avHead(m[2])}" alt="" loading="lazy">` : ""; };
const wnbaAvs = (attr, cur) => WSTARS.map(([id,n])=>`<button class="pf-av" ${attr}="w:${id}" aria-pressed="${cur===`w:${id}`}" title="${esc(n)} (WNBA)"><img src="${WHEADSHOT(id)}" alt="" loading="lazy"><small>${esc(surname(n))}</small></button>`).join("");
const avatar = (u, cls="") => { const p=S.players[u]||{}; const h=honors(); const img=avImg(p.av);
  const crown = h.week===u ? `<span class="av-crown" title="Geçen haftanın şampiyonu">👑</span>` : "";
  const star = h.night===u ? `<span class="av-star" title="Son gecenin kazananı">★</span>` : "";
  const badge = p.favTeam ? `<img class="av-team" src="${LOGO_SMALL(p.favTeam)}" alt="">` : "";
  return `<span class="av ${cls} ${img?"has-img":""}" style="--pc:${col(u)}">${img?`<span class="av-ini">${esc(initials(pname(u)))}</span>${img}`:esc(initials(pname(u)))}${badge}${crown}${star}</span>`; };
// Geçen haftanın tek şampiyonu ve son bitmiş gecenin tek kazananı (+ o gecenin puanları)
function honors(){
  const key = S.today + "|" + Object.keys(S.arch.scores.days||{}).length + "|" + S.order.length + "|" + (S.days[S.today]?.at||0) + "|" + (S.days[shiftDay(S.today,-1)]?.at||0);
  if(honors.k===key) return honors.v;
  const v={week:null, night:null, nightDay:null, nightPts:{}};
  const pw = S.arch.scores.weeks?.[shiftDay(weekKey(S.today),-7)];
  if(pw){ const vals=Object.entries(pw).filter(([u])=>S.order.includes(u)); const m=Math.max(...vals.map(x=>x[1])); const w=vals.filter(x=>x[1]===m); if(w.length===1 && m>0) v.week=w[0][0]; }
  for(const d of allDays()){ const w=dayWinner(d); if(!w || w.st==="live") continue; v.nightDay=d; if(w.st==="w") v.night=w.u; const p=dayPoints(d); for(const u of S.order) v.nightPts[u]=p[u]?.pts??null; break; }
  honors.k=key; honors.v=v; return v;
}
const deltaHTML = u => { const h=honors(), p=h.nightPts[u]; if(p==null) return "";
  return `<span class="delta ${p>0?"up":p<0?"down":""}" title="${dayNice(h.nightDay,{day:"numeric",month:"long"})} gecesi">${p>0?"▲":p<0?"▼":"•"} ${p>0?"+":""}${p} <small>son gece</small></span>`; };
// Son 5 bitmiş gece: G (tek başına en çok), B (berabere en çok), M
function formOf(u, n=5){
  const out=[];
  for(const d of allDays()){
    const p=dayPoints(d);
    if(S.order.some(x=>p[x] && !p[x].final) || !p[u]?.n) continue;
    const best=Math.max(...S.order.map(x=>p[x]?.pts??-99)); const w=S.order.filter(x=>(p[x]?.pts??-99)===best);
    out.push(w.includes(u) ? (w.length===1?"W":"T") : "L");
    if(out.length>=n) break;
  }
  return out.reverse();
}
const formHTML = u => { const f=formOf(u); return `<span class="form" title="Son 5 gece">${f.map(r=>`<i class="${r}"></i>`).join("")}${"<i></i>".repeat(5-f.length)}</span>`; };
// Skorbord rakamı: oyuncu renginde ışık, sayılar değişince sayarak gelir
const digitsHTML = (u, v) => `<div class="digits tnum" data-u="${u}" data-v="${v}" style="--pc:${col(u)}"><span>${v}</span></div>`;

/* ====================================================== skorbord */
// Sezon toplamı ve kırılımı: arşivdeki günler + henüz arşive girmemiş günler (canlı)
// Lig ödülleri (sync her ay sonunda hesaplar: data/scores.json -> awards)
// Haftalık ilk 3 ödülü (5 / 3 / 1; 1.44.0 öncesi 10 / 7 / 5): sunucu her biten haftadan sonra yazar
const WEEK_FROM = "20261109", WEEK_PRIZE = {1:5, 2:3, 3:1};
const weekAwardPts = u => Object.values(S.arch.scores.weekAwards||{}).reduce((t,l)=>t+l.filter(x=>x.u===u).reduce((s,x)=>s+x.pts,0),0);
// Haftanın canlı sıralaması: yalnızca gece puanları (devamlılık bonusu, playoff serisi, ödüller ve uzun vade hariç)
// Eşitlikte: haftadaki gece birincilikleri, kazanan, fark, en skorer, haftanın en iyi gecesi; o da eşitse sıra paylaşılır (sıra atlanmaz)
function weekStandings(wk){
  const st={}; for(const u of S.order) st[u]={p:0, nw:0, w:0, m:0, s:0, bn:0, n:0, dp:0, q:0, auto:0};
  const ds=allDays().filter(d=>weekKey(d)===wk);
  for(const d of ds){ const dp=dayPoints(d), nv=u=>dp[u] ? dp[u].pts-(dp[u].bon||0)-(dp[u].sr||0) : null;
    const vals=S.order.map(nv).filter(v=>v!=null), best=vals.length?Math.max(...vals):null, top=S.order.filter(u=>nv(u)===best);
    for(const u of S.order){ const x=dp[u]; if(!x) continue; const v=nv(u); st[u].p+=v; st[u].w+=x.w||0; st[u].m+=x.m||0; st[u].s+=x.s||0; st[u].dp+=x.dp||0; st[u].q+=x.q||0; st[u].auto+=x.auto||0; st[u].bn=Math.max(st[u].bn,v); st[u].n+=x.n?1:0;
      if(top.length===1 && top[0]===u && !S.order.some(o=>dp[o] && !dp[o].final)) st[u].nw++; } }
  const key=u=>[st[u].p, st[u].nw, st[u].w, st[u].m, st[u].s, st[u].bn];
  const cmp=(a,b)=>{ const A=key(a), B=key(b); for(let i=0;i<A.length;i++) if(A[i]!==B[i]) return B[i]-A[i]; return 0; };
  const order=[...S.order].sort((a,b)=>cmp(a,b)||pname(a).localeCompare(pname(b),"tr"));
  // 1.48.3: sıra atlanmaz. İki kişi birinciyse ikisi de 1., sonraki 2. olur (ve 2.lik ödülünü alır)
  let place=0; const rows=order.map((u,i)=>{ if(i===0 || cmp(u,order[i-1])!==0) place++; return {u, place, ...st[u]}; });
  return {rows, days:ds.length};
}
const awardPts = u => Object.values(S.arch.scores.awards||{}).reduce((t,a)=>t+(a.list||[]).filter(x=>x.u?.includes(u)).reduce((s,x)=>s+x.pts,0),0);
function awardsHTML(){
  const A=Object.entries(S.arch.scores.awards||{}).sort((a,b)=>b[0].localeCompare(a[0]));
  if(!A.length){ // henüz açıklanan ay yok: ödülleri ve ne zaman açıklanacağını göster
    const L=[["👑","Ayın tahmincisi","Ayın en çok puan toplayanı",1],["★","Banko ustası","En yüksek banko isabeti (en az 4 banko)",2],["🎯","Sürpriz avcısı","ESPN'in favorisinin karşısına geçip en çok bilen",2],["🔥","Skorer ustası","En skoreri en çok bilen",2],["📏","Fark ustası","Farkı en çok tutturan (nokta atışı 2 sayılır)",2]];
    return `<div class="sec-title"><h2>Lig ödülleri</h2><span class="aside">her ay sonu, puana eklenir</span></div><div class="aw-m"><div class="aw-mh"><b>Ekim-Kasım ödülleri</b><span class="muted">1 Aralık'ta açıklanır</span></div>
      ${L.map(([i,t,d,p])=>`<div class="aw-r"><span class="aw-i">${i}</span><span class="aw-t"><b>${t}</b><small>${d}</small></span><span class="aw-w"><span class="muted">—</span></span><span class="aw-p">+${p}</span></div>`).join("")}</div>`;
  }
  return `<div class="sec-title"><h2>Lig ödülleri</h2><span class="aside">her ay sonu, puana eklenir</span></div>${A.map(([k,a])=>`<div class="aw-m"><div class="aw-mh"><b>${esc(a.title)}</b><button class="linkish" data-awshow="${k}" type="button">Töreni izle</button></div>
    ${(a.list||[]).map(x=>`<div class="aw-r"><span class="aw-i">${x.i||"🏅"}</span><span class="aw-t"><b>${esc(x.t)}</b><small>${esc(x.d||"")}</small></span><span class="aw-w">${(x.u||[]).map(u=>`<b style="color:${col(u)}">${esc(pname(u))}</b>`).join(", ")||'<span class="muted">—</span>'}</span><span class="aw-p">+${x.pts}</span></div>`).join("")}</div>`).join("")}`;
}
// Tören ekranı: ödüller tek tek açılır (yarışma programı gibi)
function openCeremony(k){
  const a=S.arch.scores.awards?.[k]; if(!a?.list?.length) return;
  let i=-1; const ov=document.createElement("div"); ov.className="cer"; document.body.appendChild(ov);
  const next=()=>{ i++; if(i>=a.list.length){ ov.innerHTML=`<div class="cer-in"><div class="cer-k">${esc(a.title)}</div><div class="cer-big">Tebrikler!</div><div class="cer-sum">${S.order.filter(u=>a.list.some(x=>x.u?.includes(u))).map(u=>`<span>${avatar(u,"sm")}<b style="color:${col(u)}">${esc(pname(u))}</b> +${a.list.filter(x=>x.u?.includes(u)).reduce((s,x)=>s+x.pts,0)}</span>`).join("")}</div><button class="btn-primary" id="cerX" type="button">Kapat</button></div>`; $("#cerX").onclick=()=>ov.remove(); return; }
    const x=a.list[i];
    ov.innerHTML=`<div class="cer-in"><div class="cer-k">${esc(a.title)} · ${i+1}/${a.list.length}</div><div class="cer-i">${x.i||"🏅"}</div><div class="cer-t">${esc(x.t)}</div><div class="cer-d">${esc(x.d||"")}</div>
      <div class="cer-env" id="cerEnv"><span>Kazanan…</span></div><button class="btn-primary" id="cerN" type="button" disabled>Sonraki</button></div>`;
    setTimeout(()=>{ const e=$("#cerEnv"); if(!e) return; e.classList.add("open"); e.innerHTML=(x.u||[]).length ? x.u.map(u=>`<span class="cer-w">${avatar(u,"lg")}<b style="color:${col(u)}">${esc(pname(u))}</b></span>`).join("")+`<em>${esc(x.v||"")} · +${x.pts} puan</em>` : `<span class="muted">Bu ay kimse kazanamadı</span>`; $("#cerN").disabled=false; }, 1600);
    $("#cerN").onclick=next; };
  ov.onclick=e=>{ if(e.target===ov) ov.remove(); };
  next();
}
function maybeCeremony(){
  const ks=Object.keys(S.arch.scores.awards||{}).sort(); if(!ks.length) return; const k=ks.at(-1);
  if(lsGet("cerSeen")===k) return;
  autoPop(4, ()=>lsGet("cerSeen")!==k, ()=>{ lsSet("cerSeen",k); openCeremony(k); });
}
function seasonBreakdown(){
  const days = new Set(Object.keys(S.arch.scores.days||{}));
  for(const d of [S.today, shiftDay(S.today,-1)]) if(S.days[d] && inLeague(d)) days.add(d);
  const b = {}; for(const u of S.order){ const lt=S.lt?.loaded ? ltPoints(u) : 0, aw=awardPts(u), wa=weekAwardPts(u); b[u] = {pts:lt+aw+wa, w:0, m:0, s:0, dp:0, q:0, sr:0, bon:0, auto:0, lt, aw, wa}; }
  for(const d of days){
    const dp = dayPoints(d);
    for(const u of S.order){ const p=dp[u]; if(!p) continue; b[u].pts+=p.pts; b[u].w+=p.w; b[u].m+=p.m; b[u].s+=p.s; b[u].dp+=p.dp; b[u].q+=p.q||0; b[u].sr+=p.sr||0; b[u].bon+=p.bon||0; b[u].auto+=p.auto||0; }
  }
  return b;
}
// Eşit puanda sıra: daha çok gece birinciliği, sonra daha çok kazanan puanı, sonra isim
function nightWins(){
  const w={}; S.order.forEach(u=>w[u]=0);
  for(const d of allDays()){ const p=dayPoints(d); const nv=u=>p[u] ? p[u].pts-(p[u].bon||0) : null; const vals=S.order.map(nv).filter(v=>v!=null);
    if(!vals.length || S.order.some(u=>p[u] && !p[u].final)) continue;
    const best=Math.max(...vals), x=S.order.filter(u=>nv(u)===best); if(x.length===1) w[x[0]]++; }
  return w;
}
function rankOrder(tot){
  const b=seasonBreakdown(), nw=nightWins();
  return [...S.order].sort((a,c)=>(tot[c]-tot[a]) || (nw[c]-nw[a]) || ((b[c]?.w||0)-(b[a]?.w||0)) || pname(a).localeCompare(pname(c),"tr"));
}
// Sezon arşivi: yönetim panelinden "Ligi sıfırla / yeni sezon" yapılınca biten lig buraya kalıcı olarak kaydedilir
function openArchive(idx){
  const H=S.league?.history||[];
  if(idx==null || !H[idx]){
    openSheet(`<h3 id="shTitle">Sezon arşivi</h3>${H.length?`<div class="months">${[...H].map((h,i)=>({h,i})).reverse().map(({h,i})=>`<div class="mo done" data-arch2="${i}" role="button" tabindex="0"><span class="mo-n" style="text-transform:none">${h.name?`<b>${esc(h.name)}</b> · `:""}${dayNice(h.start,{day:"numeric",month:"short"})} – ${dayNice(h.end,{day:"numeric",month:"short"})}</span><span class="mo-w">👑 <b>${esc(h.rows?.[0]?.name||"?")}</b><small>${h.rows?.[0]?.pts??0} puan</small></span><span class="mo-s">ayrıntı ›</span></div>`).join("")}</div>`
      : emptyBox("archive", `Yönetim panelinden "Ligi sıfırla / yeni sezon" yapıldığında biten lig puan tablosu, gece birincilikleri, uzun vade puanları ve ödülleriyle burada saklanır.`, "Henüz biten bir lig yok")}`);
    $$("#sheet [data-arch2]").forEach(b=>b.onclick=()=>openArchive(+b.dataset.arch2)); return; }
  const h=H[idx];
  openSheet(`<h3 id="shTitle">${esc(h.name||"Lig")}</h3><p class="muted">${dayNice(h.start,{day:"numeric",month:"long"})} – ${dayNice(h.end,{day:"numeric",month:"long"})}</p>
    <div class="box arch-t"><div class="arch-r arch-h"><span>#</span><span>Oyuncu</span><span>Puan</span><span>Gece</span><span>UV</span></div>${(h.rows||[]).map((r,i)=>`<div class="arch-r"><span>${i===0?"👑":i+1}</span><b>${esc(r.name)}</b><span class="tnum">${r.pts}</span><span class="tnum">${r.nights??"–"}</span><span class="tnum">${h.lt?.[r.uid]??"–"}</span></div>`).join("")}</div>
    ${(h.awards||[]).length?`<div class="sec-title"><h2 style="font-size:18px">Ödüller</h2></div><div class="box" style="font-size:14px;line-height:1.7">${h.awards.map(esc).join("<br>")}</div>`:""}
    <button class="linkish" id="archBack" type="button">‹ Bütün sezonlar</button>`);
  $("#archBack").onclick=()=>openArchive();
}
function seasonTotals(){ const b=seasonBreakdown(); const t={}; for(const u of S.order) t[u]=b[u].pts; return t; }
// Puan tablosu tam hali yalnızca Bu Gece ve Sıralama'da; diğer sekmelerde tek satırlık şerit (dokununca açılır)
const EMPTY_ICO = {
  archive:'<path d="M4 7h16v12H4z"/><path d="M3 4h18v3H3zM10 11h4"/>',
  chart:'<path d="M4 19V5M4 19h16"/><path d="M8 15l3-4 3 2 4-6"/>',
  people:'<circle cx="9" cy="8" r="3"/><path d="M3 19c0-3 3-5 6-5s6 2 6 5"/><path d="M17 11a2.5 2.5 0 1 0 0-5M21 19c0-2-1.5-3.6-3.5-4.3"/>',
  filter:'<path d="M4 5h16l-6 7v6l-4 1v-7z"/>',
  ball:'<circle cx="12" cy="12" r="8"/><path d="M4 12h16M12 4v16M6.3 6.3c3 2.6 3 8.8 0 11.4M17.7 6.3c-3 2.6-3 8.8 0 11.4"/>',
  heal:'<path d="M12 20s-7-4.4-7-10a4 4 0 0 1 7-2.6A4 4 0 0 1 19 10c0 5.6-7 10-7 10z"/><path d="M9.5 11h5M12 8.5v5"/>',
  cards:'<rect x="5" y="4" width="11" height="15" rx="2"/><path d="M19 7v12a2 2 0 0 1-2 2H8"/>',
  shield:'<path d="M12 3l8 3v6c0 4.5-3.4 8-8 9-4.6-1-8-4.5-8-9V6z"/>',
  medal:'<circle cx="12" cy="14" r="5"/><path d="M8.5 3h7l-2 6.5h-3z"/><path d="M12 12v4"/>',
  clock:'<circle cx="12" cy="12" r="8"/><path d="M12 8v4l3 2"/>',
};
function emptyBox(ico, text, title=""){
  return `<div class="empty-box"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${EMPTY_ICO[ico]||EMPTY_ICO.ball}</svg>${title?`<b>${title}</b>`:""}<span>${text}</span></div>`;
}
function renderBoardStrip(){
  const el=$("#boardStrip"); if(!el) return;
  const compact = !["tahmin","puan"].includes(S.tab) && S.order.length>0;
  const open = compact && S.boardOpen===S.tab;
  $("#board").classList.toggle("compact", compact && !open);
  el.classList.toggle("hide", !compact);
  if(!compact) return;
  const tot=seasonTotals(), rk=rankOrder(tot), lead=rk[0], me=rk.indexOf(S.uid);
  el.innerHTML = open ? `<span class="bs-t">Tabloyu küçült</span><span class="bs-c">▴</span>`
    : (()=>{ const mine=tot[S.uid]||0, up=me>0?rk[me-1]:null, dn=me>=0&&me<rk.length-1?rk[me+1]:null;
        const nb = me<0 ? "" : `<span class="bs-nb">${up?`<span>▲ <b style="color:${col(up)}">${esc(pname(up))}</b> ${(tot[up]||0)-mine} puan önde</span>`:""}${dn?`<span>▼ <b style="color:${col(dn)}">${esc(pname(dn))}</b> ${mine-(tot[dn]||0)} puan geride</span>`:""}</span>`;
        const head = me===0 ? `👑 <b>Zirvedesin</b> · ${mine} puan` : `<span>👑 <b style="color:${col(lead)}">${esc(pname(lead))}</b> ${tot[lead]||0}</span>${me>0?`<span>Sen <b>${me+1}.</b> sırada · ${mine} puan</span>`:""}`;
        return `<span class="bs-t"><span class="bs-h">${head}</span>${nb}</span><span class="bs-c">Tablo ▾</span>`; })();
}
function renderBoard(){
  const brk = seasonBreakdown();
  const tot = {}; for(const u of S.order) tot[u]=brk[u].pts;
  const tonight = S.days[S.today] && inLeague(S.today) ? dayPoints(S.today) : {};
  const ranked = rankOrder(tot);
  let html;
  if(false){   // eski iki kişilik "VS" görünümü kullanılmıyor; oyuncu sayısı ne olursa olsun sıralama listesi
    const [a,b] = S.order;
    const cell = u => u ? `<div class="pl" data-pu="${u}">${avatar(u)}<div class="nm" style="color:${col(u)}">${esc(pname(u))}</div>${digitsHTML(u, tot[u])}${deltaHTML(u)}${formHTML(u)}</div>` : `<div class="pl"><span class="av empty">?</span><div class="nm">Rakip bekleniyor</div><div class="digits">–</div></div>`;
    html = `<div class="duel">${cell(a)}<div class="vs">VS</div>${cell(b)}</div>`;
    if(a && b){
      // halat çekme: düğüm farka göre kayar
      const d = tot[a]-tot[b], span = Math.max(12, Math.abs(tot[a])+Math.abs(tot[b]));
      const pos = Math.min(92, Math.max(8, 50 + d/span*50));
      const lbl = d===0 ? "Berabere" : `${esc(pname(d>0?a:b))} +${Math.abs(d)}`;
      html += `<div class="tug" style="--a:${col(a)};--b:${col(b)};--pos:${pos}%"><div class="tug-bar"><i class="ta"></i><i class="tb"></i><span class="knot"></span></div><div class="tug-lbl" style="${d?`color:${col(d>0?a:b)}`:""}">${lbl}</div></div>`;
    }
  } else {
    const top = Math.max(1, ...ranked.map(u=>tot[u]));
    const showAll = S.boardAll || ranked.length<=4;
    const vis = showAll ? ranked : ranked.filter((u,i)=>i<3 || u===S.uid);
    html = `<div class="lb">${vis.map((u)=>{ const i=ranked.indexOf(u); return `<div class="lb-row" data-pu="${u}" style="--pc:${col(u)};--w:${Math.max(0,tot[u])/top*100}%"><span class="rk">${i+1}</span>${avatar(u,"sm")}<span class="nmw"><span class="nm" style="color:${col(u)};display:block">${esc(S.players[u]?.club||pname(u))}</span><small class="nm-real">${S.players[u]?.club?esc(pname(u))+" · ":""}<span class="nm-bp" title="Rozet puanı">🏅 ${badgePtsOf(u)}</span></small>${formHTML(u)}</span>${tonight[u]?.pts ? `<span class="td on">+${tonight[u].pts} bu gece</span>` : `<span class="td"></span>`}<span class="tn tnum">${tot[u]}${deltaHTML(u)}</span></div>`; }).join("")}</div>`
      + (ranked.length<2 ? `<button class="lb-more lb-inv" id="lbInvite" type="button">${ICON.link}Arkadaşlarını davet et, tablo dolsun</button>` : "")
      + (ranked.length>4 ? `<button class="lb-more" id="lbMore" type="button">${S.boardAll?"Daralt":`Tümünü göster (${ranked.length})`}</button>` : "");
  }
  let lead = `<i></i>Henüz puan yok`;
  if(ranked.length>1){
    if(tot[ranked[0]]===tot[ranked[1]]) lead = `<i style="background:var(--amber)"></i>Şu an berabere`;
    else lead = `<i style="background:${col(ranked[0])}"></i>${esc(pname(ranked[0]))} önde`;
  }
  const tn = false ? `Bu gece <b>${S.order.map(u=>tonight[u]?.pts??0).join("–")}</b>` : "";
  const wk = weekKey(S.today), wkPts = {}; for(const u of S.order) wkPts[u]=(S.arch.scores.weeks?.[wk]?.[u]||0);
  for(const day of [S.today, shiftDay(S.today,-1)]){ if(weekKey(day)!==wk || !S.days[day] || !inLeague(day)) continue; const dp=dayPoints(day); for(const u of S.order) if(dp[u]?.src==="live") wkPts[u]+=dp[u].pts-(S.arch.scores.days?.[day]?.[u]?.pts||0); }
  const wkLead = [...S.order].sort((x,y)=>wkPts[y]-wkPts[x]);
  const wkTxt = !S.order.length ? "" : false ? `Bu hafta <b>${S.order.map(u=>wkPts[u]).join("–")}</b>`
    : wkPts[wkLead[0]]>0 ? `Haftanın lideri <b style="color:${col(wkLead[0])}">${esc(pname(wkLead[0]))}</b> · ${wkPts[wkLead[0]]} puan${weekKey(S.today)>=WEEK_FROM?` · <span class="wk-hint">ilk 3'e +5/+3/+1</span>`:""}` : "Yeni hafta başladı";
  html += `<div class="board-foot"><div class="lead">${lead}</div><div class="bf-meta">${[tn,wkTxt].filter(Boolean).join(" · ")}</div></div>`;
  // sıralama değiştiyse satırlar kayarak yer değiştirsin (FLIP), öne geçenin yanında ▲ çıksın
  const before = {}; $$("#board .lb-row[data-pu]").forEach(el=>{ before[el.dataset.pu]=el.getBoundingClientRect().top; });
  const prevRank = S.prevRank || null;
  $("#board").innerHTML = html;
  const nowRank = $$("#board .lb-row[data-pu]").map(el=>el.dataset.pu);
  if(prevRank && nowRank.join()!==prevRank.join()){
    $$("#board .lb-row[data-pu]").forEach((el,i)=>{
      const u=el.dataset.pu, old=prevRank.indexOf(u);
      if(before[u]!=null){ const dy=before[u]-el.getBoundingClientRect().top; if(dy){ el.animate([{transform:`translateY(${dy}px)`},{transform:"none"}],{duration:650,easing:"cubic-bezier(.2,.8,.2,1)"}); } }
      if(old>i) el.insertAdjacentHTML("beforeend", `<span class="rk-up">▲ ${old-i}</span>`);
    });
  }
  if(nowRank.length) S.prevRank = nowRank;
  countUp();
  $("#mini").innerHTML = S.order.length<=2 && S.order.length===2 ? `<span style="color:${col(S.order[0])}">${esc(pname(S.order[0]))}</span><span class="ms tnum">${tot[S.order[0]]}–${tot[S.order[1]]}</span><span style="color:${col(S.order[1])}">${esc(pname(S.order[1]))}</span>` : "";
}

/* ====================================================== TAHMİN sekmesi */
// "3 saat sonra" gibi; 1 saatten az kaldıysa turuncu
function startsIn(g){
  const ms=g.start-Date.now(); if(ms<=0) return "";
  if(!started(g) && Math.abs(g.start-g.lock)<30*6e4) return "";   // gecenin ilk maçı: kilit halkası zaten aynı süreyi gösteriyor
  const m=Math.round(ms/6e4), h=Math.floor(m/60);
  const t = m<60 ? `${m} dk sonra` : h<24 ? `${h} saat sonra` : `${Math.floor(h/24)} gün sonra`;
  return ` <span class="starts ${m<60?"soon":""}">${t}</span>`;
}
function gameStatusTR(g){
  if(g.state==="pre") return timeTR(g.start);
  if(g.state==="post") return g.period>4 ? "Bitti (uzatma)" : "Bitti";
  if(/half/i.test(g.typeName+g.detail)) return "Devre arası";
  if(/end/i.test(g.typeName)) return g.period<=4 ? `${g.period}. çeyrek sonu` : "Uzatma sonu";
  return (g.period<=4 ? `${g.period}. çeyrek` : "Uzatma") + " " + g.clock;
}
function draftFor(g){
  if(!S.draft[g.id]){
    const p = S.days[S.day]?.picks[g.id]?.[S.uid];
    S.draft[g.id] = p ? {winner:p.winner, margin:p.margin, scorerId:p.scorerId, scorerName:p.scorerName} : {};
  }
  return S.draft[g.id];
}
function renderStatus(){
  const D = S.days[S.day]; if(!D){ $("#dayStatus").innerHTML=""; return; }
  const open = D.games.filter(g=>!started(g));
  const mine = D.games.filter(g=>D.picks[g.id]?.[S.uid]).length;
  const daily = D.daily[S.uid]||{};
  const parts = [];
  if(!D.games.length){ $("#dayStatus").innerHTML = pollHTML() + EMPTY_NIGHT; return; }
  const pct = Math.round(mine/D.games.length*100);
  parts.push(`<span><b>${mine}/${D.games.length}</b> maçı tahmin ettin</span><span class="prog"><i style="width:${pct}%"></i></span>`);
  const todo=[];
  if(open.length){
    const missing = open.filter(g=>!D.picks[g.id]?.[S.uid]).length;
    const nightOpen = Date.now() < D.games[0].nightLock.getTime();
    if(missing) todo.push(`<button class="td-i" data-td="game" type="button"><b>${missing} maç</b> tahmin edilmedi</button>`);
    if(!daily.confGame && nightOpen) todo.push(`<button class="td-i" data-td="banko" type="button"><b>Banko</b> seçilmedi</button>`);
    if(!daily.dayPlayerId && nightOpen) todo.push(`<button class="td-i" data-td="dp" type="button"><b>Günün oyuncusu</b> seçilmedi</button>`);
    if(!daily.q && nightOpen) todo.push(`<button class="td-i" data-td="q" type="button"><b>Gecenin sorusu</b> cevaplanmadı</button>`);
    if(todo.length && S.contactLoaded && !S.contact?.verified) todo.push(`<button class="td-i td-mail" data-td="mail" type="button">📧 <b>Mailini onayla</b>, kilitten önce eksiklerin için hatırlatma gelsin</button>`);
    const inj = injuryAlerts(D);
    if(inj.length) parts.push(`<span class="bad">Oynamayacak: ${inj.map(esc).join(", ")}</span>`);
  }
  if(D.games.some(g=>g.seasonType===3)) parts.push(`<span class="playoff">Playoff: bütün puanlar iki katı</span>`);
  const allFinal = D.games.every(g=>g.state==="post");
  const anyPick = D.games.some(g=>Object.keys(D.picks[g.id]||{}).length);
  if(allFinal && anyPick) parts.push(`<button class="btn" id="sumBtn">Gece özeti</button>`);
  if(open.length) parts.push(`<button class="btn quick-btn" id="quickBtn" type="button">${ICON.bolt}Hızlı tahmin</button><button class="btn quick-btn" id="swipeBtn" type="button">${ICON.cards}Tek tek tahmin</button>`);
  $("#dayStatus").innerHTML = pollHTML() + (todo.length ? `<div class="todo"><span class="td-h">Bu gece eksiklerin</span>${todo.join("")}</div>` : "") + `<div class="status">${parts.join("")}</div>`;
  $$("#dayStatus [data-td]").forEach(b=>b.onclick=()=>{
    const k=b.dataset.td, go=el=>{ if(!el) return; el.scrollIntoView({behavior:"smooth",block:"center"}); el.classList.remove("td-flash"); void el.offsetWidth; el.classList.add("td-flash"); };
    if(k==="dp") return openPlayerPicker({mode:"day"});
    if(k==="q") return go($(".qcard"));
    if(k==="game") return go($(".game.missing") || $(".game:not(.picked)"));
    if(k==="banko") return openBankoPicker();
    if(k==="mail") return allPlayers().catch(()=>{}).finally(()=>openOnboard(5));
  });
  renderPickBar(D);
  $("#sumBtn")?.addEventListener("click", nightSummary);
  $("#quickBtn")?.addEventListener("click", openQuick);
  $("#swipeBtn")?.addEventListener("click", openSwipe);
}
function renderDayLabel(){
  const rel = S.day===S.today ? "Bugün" : S.day===shiftDay(S.today,-1) ? "Dün" : S.day===shiftDay(S.today,1) ? "Yarın" : "";
  $("#dayLabel").innerHTML = (rel ? `${rel}<small>${dayNice(S.day)}${IS_EL?"":" (ABD)"}</small>` : `${dayNice(S.day)}<small>${IS_EL?"":"ABD tarihi"}</small>`)
    + (S.day!==S.today ? `<button class="today-chip" id="toToday" type="button">Bugüne dön</button>` : "");
  $("#toToday")?.addEventListener("click", e=>{ e.stopPropagation(); S.day=S.today; showDay?.(); render(); });
}
function renderDayPlayer(){
  const D = S.days[S.day]; if(!D?.games.length){ $("#dayPlayer").innerHTML=""; return; }
  const locked = D.games.some(started);
  const mine = D.daily[S.uid];
  if(!locked){
    $("#dayPlayer").innerHTML = `<button class="dp" id="dpBtn" style="width:100%;cursor:pointer;text-align:left">
      <span class="ico">${mine?.dayPlayerId?faceImg(mine.dayPlayerId,"dp-face"):ICON.star}</span><span class="tx"><b>Günün oyuncusu${mine?.dayPlayerName?": "+esc(mine.dayPlayerName):""}</b>
      <small>${mine?.dayPlayerName?"Değiştirmek için dokun.":`Gecenin en skorerini bilirsen ${dpValue(S.day)} puan.`} Gecenin ilk maçından 10 dk önce kilitlenir.</small></span></button>`;
    $("#dpBtn").onclick = () => openPlayerPicker({mode:"day"});
    $("#dayPlayer").insertAdjacentHTML("beforeend", questionCard());
    return;
  }
  const dpNo = S.order.filter(u=>!dayPlayerResult(S.day, u));
  const rows = S.order.filter(u=>dayPlayerResult(S.day, u)).map(u => {
    const r = dayPlayerResult(S.day, u);
    const st = r.final ? (r.hit?`<span class="ok">+${dpValue(S.day)}</span>`:`<span class="no">0</span>`) : r.leading ? `<span class="now">şu an önde</span>` : `<span class="muted">bekleniyor</span>`;
    return `<span style="color:${col(u)};font-weight:700">${esc(pname(u))}</span>: ${esc(r.name)} ${st}`;
  }).join(" · ") + (dpNo.length ? `<span class="none-line">Seçmeyen: ${dpNo.map(u=>esc(pname(u))).join(", ")}</span>` : "");
  $("#dayPlayer").innerHTML = `<div class="dp"><span class="ico">${ICON.star}</span><span class="tx"><b>Günün oyuncusu</b><small>${rows}</small></span></div>` + questionCard();
}
function pickCell(g, pick, uid, conf){
  const r = scorePick(g, pick, conf);
  const live = g.state==="in", post = g.state==="post";
  const tops = post ? topsOf(g) : liveTops(g);
  const team = pick.winner===g.home.abbr ? g.home : g.away;
  const homeLead=(g.home.score??0)-(g.away.score??0);
  const winNow = homeLead!==0 && (homeLead>0?g.home.abbr:g.away.abbr)===pick.winner;
  // çip durumu: ok / no (bitti), nok / nno (canlı, şu anki duruma göre), boş (henüz yok)
  const st = (got, known=true) => post ? (got?"ok":"no") : live && known ? (got?"nok":"nno") : "";
  const ic = c => c==="ok"||c==="nok" ? "✓" : c==="no" ? "✗" : "";
  const chip = (txt, c, lbl, face="") => `<span class="rc ${c}${face?" has-face":""}" title="${lbl}">${ic(c)?`<i>${ic(c)}</i>`:""}${face}${txt}</span>`;
  const cW = st(winNow, homeLead!==0), cM = st(r.m>0, winNow), cS = st(r.s>0, !!tops);
  const state = live ? (winNow ? "winning" : homeLead!==0 ? "losing" : "") : "";
  const small = post ? "puan" : live ? (state==="winning"?"tutuyor":state==="losing"?"tutmuyor":"şu an") : "";
  return `<div class="prow ${state} ${!S.seen.has(g.id) && uid!==S.uid ? "reveal":""}" style="--pc:${col(uid)}">
    <span class="who">${esc(pname(uid))}${conf?' <span class="star" title="Günün bankosu">★</span>':""}</span>
    <span class="pk">${chip(escA(team.abbr||team.name), cW, "Kazanan")}${chip(pick.margin+(r.m===2?" 🎯":""), cM, r.m===2?"Fark · nokta atışı":"Fark")}${chip(esc(pick.scorerName), cS, "En skorer", faceImg(pick.scorerId,"rc-face"))}</span>
    <span class="pts tnum">${(post||live)?(r.pts>0?"+":"")+r.pts:""}<small>${small}</small></span>
  </div>`;
}
// Çeyrek çeyrek skor tablosu
function lineScore(g){
  const a=g.away.ls||[], h=g.home.ls||[]; const n=Math.max(a.length,h.length);
  if(!n || g.state==="pre") return "";
  const hd=Array.from({length:n},(_,i)=>i<4?i+1:(n>5?"U"+(i-3):"UZ"));
  const cur = g.state==="in" ? n-1 : -1;
  const row=(t,arr)=>`<tr><th><img src="${t.logo||""}" alt="">${escA(t.abbr)}</th>${hd.map((_,i)=>`<td class="${i===cur?"cur":""}">${arr[i]??"–"}</td>`).join("")}<td class="tot">${t.score??""}</td></tr>`;
  return `<table class="ls"><thead><tr><th></th>${hd.map((x,i)=>`<td class="${i===cur?"cur":""}">${x}</td>`).join("")}<td class="tot">T</td></tr></thead><tbody>${row(g.away,a)}${row(g.home,h)}</tbody></table>`;
}
// Biten maç: tek satırlık küçük kart
S.open = new Set();
function compactCard(g){
  const D=S.days[S.day], my=D.picks[g.id]?.[S.uid], conf=D.daily[S.uid]?.confGame===g.id;
  const r = my ? scorePick(g, my, conf) : null;
  const side = k => { const t=g[k], o=k==="home"?g.away:g.home, lose=(t.score??0)<(o.score??0);
    return `<span class="cm-t ${lose?"lose":"win"}" style="--tc:${tcol(t.abbr)}"><img src="${t.logo||""}" alt=""><b>${escA(t.abbr)}</b><span class="sc">${t.score??""}</span></span>`; };
  const dots = r ? `<span class="cm-dots" title="Kazanan · Fark · En skorer"><i class="${r.w>0?"ok":"no"}"></i><i class="${r.m>0?"ok":"no"}"></i><i class="${r.s>0?"ok":"no"}"></i></span>` : `<span class="muted cm-none">tahmin yapmadın</span>`;
  const badge = r ? `<span class="pt-badge ${r.pts>0?"pos":r.pts<0?"neg":"zero"}">${r.pts>0?"+":""}${r.pts}</span>` : "";
  return `<article class="game compact${r && r.pts<=0 ? " miss" : ""}${g.cup?" cup":""}" style="--ca:${pairCols(g.away.abbr,g.home.abbr)[0]};--ch:${pairCols(g.away.abbr,g.home.abbr)[1]}" data-gid="${g.id}">
    <button class="cm" data-act="expand" data-g="${g.id}" aria-expanded="false">${side("away")}<span class="cm-sep">–</span>${side("home")}<span class="cm-r">${g.cup?`<span class="cup-mini" title="NBA Kupası">${ICON.cup}</span>`:""}${conf?'<span class="star">★</span>':""}${dots}${badge}<svg class="chev" viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg></span></button></article>`;
}
// Aşağı kaydırınca üstte kalan ince ilerleme şeridi (yalnızca tahmine açık gece)
function renderPickBar(D){
  const el=$("#pickBar"); if(!el) return;
  const open=D?.games.filter(g=>!started(g))||[];
  if(!open.length || S.tab!=="tahmin" || S.sub!=="maclar"){ el.innerHTML=""; el.classList.remove("show"); return; }
  const mine=D.games.filter(g=>D.picks[g.id]?.[S.uid]).length, dl=D.daily[S.uid]||{};
  const it=(ok,t)=>`<span class="${ok?"ok":"no"}">${ok?"✓":"✗"} ${t}</span>`;
  const ms=D.games[0].lock-Date.now(), h=Math.floor(ms/36e5), m=Math.floor(ms%36e5/6e4);
  el.innerHTML=`<div class="wrap pb-in" title="Dokun: ilk eksik maça git"><b>${mine}/${D.games.length}</b><span class="pb-prog"><i style="width:${Math.round(mine/D.games.length*100)}%"></i></span>${it(dl.confGame,"Banko")}${it(dl.dayPlayerId,"Oyuncu")}${it(dl.q,"Soru")}<span class="pb-t">${ms>0?`${h?h+" sa ":""}${m} dk`:""}</span></div>`;
  el.classList.toggle("show", !!S.pbShow);
  el.onclick = () => { const g=open.find(x=>!D.picks[x.id]?.[S.uid]); const c=g && $(`#games [data-gid="${g.id}"]`);
    if(c){ scrollTo({top: c.getBoundingClientRect().top + scrollY - 110, behavior:"smooth"}); c.classList.add("ping"); setTimeout(()=>c.classList.remove("ping"),1200); } };
}
// Kaydedilmiş, değiştirilmemiş tahmin: tek satır (dokununca düzenlemek için açılır)
S.edit = new Set();
function isDone(g, D){
  if(started(g) || S.edit.has(g.id)) return false;
  const sv=D.picks[g.id]?.[S.uid], d=S.draft[g.id]; if(!sv) return false;
  if(d && (d.saving || (d.justSaved && Date.now()-d.justSaved<1400))) return false;
  return !d || (d.winner===sv.winner && d.margin===sv.margin && d.scorerId===sv.scorerId);
}
function pickedCard(g){
  const D=S.days[S.day], sv=D.picks[g.id][S.uid], conf=D.daily[S.uid]?.confGame===g.id;
  const tm = side => { const t=g[side], on=sv.winner===t.abbr; return `<span class="pc-tm ${on?"on":""}" style="--tc:${tcol(t.abbr)}"><img src="${t.logo||LOGO_SMALL(t.abbr)}" alt=""><b>${escA(t.abbr)}</b></span>`; };
  return `<article class="game picked${g.cup?" cup":""}" style="--ca:${pairCols(g.away.abbr,g.home.abbr)[0]};--ch:${pairCols(g.away.abbr,g.home.abbr)[1]}" data-gid="${g.id}">
    <button class="pk-row" data-act="edit" data-g="${g.id}"><span class="pk-time">${g.cup?`<span class="cup-mini" title="NBA Kupası · 2× puan">${ICON.cup}</span>`:""}${timeTR(g.start)}</span>${tm("away")}<span class="pk-at">@</span>${tm("home")}
      <span class="pk-sel"><span class="rc ok"><i>✓</i>${escA(sv.winner)}</span><span class="rc">${sv.margin}</span><span class="rc has-face">${faceImg(sv.scorerId,"rc-face")}${esc(surname(sv.scorerName))}</span>${conf?'<span class="rc star-chip">★</span>':""}</span>
      <span class="pk-edit">${ICON.edit}</span></button></article>`;
}
// Gece bitince en çok puan getiren tahmin
function bestPickCard(D){
  if(!D.games.length || !D.games.every(g=>g.state==="post")) return "";
  let best=null;
  for(const g of D.games) for(const u of S.order){ const p=D.picks[g.id]?.[u]; if(!p) continue;
    const r=scorePick(g,p,D.daily[u]?.confGame===g.id); if(r.pts>0 && (!best || r.pts>best.r.pts)) best={g,u,p,r}; }
  if(!best) return "";
  const {g,u,p,r}=best, team=p.winner===g.home.abbr?g.home:g.away;
  const ch=(t,ok)=>`<span class="rc ${ok?"ok":"no"}"><i>${ok?"✓":"✗"}</i>${t}</span>`;
  return `<div class="best" style="--pc:${col(u)}"><div class="best-l"><span class="best-k">Gecenin tahmini</span>${avatar(u)}</div>
    <div class="best-m"><b style="color:${col(u)}">${esc(pname(u))}</b><span class="best-g"><img src="${g.away.logo}" alt="">${escA(g.away.abbr)} ${g.away.score}–${g.home.score} ${escA(g.home.abbr)}<img src="${g.home.logo}" alt=""></span>
      <span class="pk">${ch(escA(team.abbr),r.w>0)}${ch(p.margin+(r.m===2?" 🎯":""),r.m>0)}${ch(esc(p.scorerName),r.s>0)}${D.daily[u]?.confGame===g.id?'<span class="rc ok"><i>★</i>banko</span>':""}</span></div>
    <div class="best-p">+${r.pts}<small>puan</small></div></div>`;
}
// Kilide kalan süre halkası (6 saatten itibaren boşalır)
function ringHTML(g){
  const ms = g.lock.getTime() - Date.now();
  const f = Math.max(0, Math.min(1, ms/(6*36e5)));
  const cls = ms < 15*6e4 ? "urgent" : ms < 60*6e4 ? "warn" : "";
  const h=Math.floor(Math.max(0,ms)/36e5), m=Math.floor(Math.max(0,ms)%36e5/6e4);
  const txt = ms<=0 ? "Kilitli" : `${h?h+" sa ":""}${m} dk`;
  return `<span class="ring ${cls}" data-ring="${g.id}" title="Tahminlerin kapanmasına kalan süre"><svg viewBox="0 0 36 36"><circle cx="18" cy="18" r="15" class="rt"/><circle cx="18" cy="18" r="15" class="rf" style="stroke-dashoffset:${(94.25*(1-f)).toFixed(1)}"/></svg><span>${txt}</span></span>`;
}
S.prevSc = {};
function gameCard(g){
  const D = S.days[S.day];
  const lock = started(g);
  const daily = D.daily[S.uid]||{};
  const confHere = daily.confGame===g.id;
  const confLocked = daily.confGame && D.games.find(x=>x.id===daily.confGame && started(x));
  const t = (side) => {
    const s = g[side], other = side==="home"?g.away:g.home;
    const loser = g.state==="post" && (s.score??0)<(other.score??0), winner = g.state==="post" && (s.score??0)>(other.score??0);
    const sel = (lock ? D.picks[g.id]?.[S.uid]?.winner : draftFor(g).winner)===s.abbr;
    const nm = g.state==="pre" ? esc(s.name) : `<span title="${esc(s.name)}">${s.abbr}</span>`;
    const key = g.id+side, prev = S.prevSc[key], flash = g.state==="in" && prev!=null && s.score!=null && s.score!==prev;
    if(s.score!=null) S.prevSc[key] = s.score;
    return `<button class="tbtn ${loser?"loser":""} ${winner?"winner":""} ${g.state!=="pre"?"has-sc":""}" style="--tc:${tcol(s.abbr)}" data-act="win" data-g="${g.id}" data-v="${s.abbr}" aria-pressed="${sel}" ${lock?"disabled":""}>
      <span class="tlogo"><img src="${s.logo||""}" alt=""></span><span class="tt"><b>${nm}</b>${s.rec&&g.state==="pre"?`<small class="rec">${s.rec}</small>`:""}<small class="ha">${side==="home"?ICON.home+'<span class="ha-t">Ev sahibi</span>':ICON.plane+'<span class="ha-t">Deplasman</span>'}</small></span>${g.state==="pre"?oddsTag(g,s.abbr):""}
      ${g.state!=="pre"?`<span class="sc ${flash?"flash":""}">${s.score??""}</span>`:""}</button>`;
  };
  let body = `<div class="teams">${t("away")}<span class="vs-mini">VS</span>${t("home")}</div>`;
  if(!lock){
    body += infoBox(g);
    const d = draftFor(g);
    body += `<div class="row-lbl">Fark</div>${isRules2(g) ? marginCtl(g,d,"g") : `<div class="margins">${marginsFor(g).map(m=>`<button class="mbtn" data-act="mar" data-g="${g.id}" data-v="${m}" aria-pressed="${d.margin===m}">${m}</button>`).join("")}</div>`}
      <div class="row-lbl">Maçın en skoreri</div>
      <button class="scorer-btn${d.scorerId?" has-face":""}" data-act="scorer" data-g="${g.id}">${d.scorerId ? `${faceImg(d.scorerId,"sb-face")}<b>${esc(d.scorerName)}</b><small>${ppg(d.scorerId)!=null?ppg(d.scorerId).toFixed(1)+" sayı ort.":""}</small>` : `<span class="ph">Oyuncu seç</span>`}</button>`;
    const saved = D.picks[g.id]?.[S.uid];
    const same = saved && saved.winner===d.winner && saved.margin===d.margin && saved.scorerId===d.scorerId;
    const missing = [!d.winner&&"kazanan", !d.margin&&"fark", !d.scorerId&&"en skorer"].filter(Boolean);
    const st = d.saving ? `<span class="muted">Kaydediliyor…</span>` : d.err ? `<span class="no">${d.err}</span>`
      : same ? `<span class="saved">✓ Kaydedildi</span>` : missing.length ? `<span class="need">Eksik: ${missing.join(", ")}</span>`
      : saved ? `<span class="need">Değişiklik kaydedilmedi</span>` : `<span class="need">Henüz kaydedilmedi</span>`;
    const canSave = !d.saving && !missing.length && !same;
    body += injuryNote(g) + seriesBox(g) + `<div class="g-foot">${st}</div>
      <button class="save-btn ${same && d.justSaved && Date.now()-d.justSaved<1500 ? "done":""}" data-act="save" data-g="${g.id}" ${canSave?"":"disabled"}>${same?'<span class="tick"><svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg></span>Kaydedildi':saved?"Değişikliği kaydet":"Tahmini kaydet"}</button>
      <div class="lock-note">${lockLeft(g)}</div>`;
  } else {
    const rv=S.players[S.uid]?.rival, ord=[...S.order].sort((a,b)=>(b===S.uid)-(a===S.uid) || (b===rv)-(a===rv));
    const rows = ord.map(u => { const p = D.picks[g.id]?.[u]; return p ? pickCell(g, p, u, D.daily[u]?.confGame===g.id) : `<div class="prow" style="--pc:${col(u)}"><span class="who">${esc(pname(u))}</span><span class="pk muted">Tahmin yapmadı</span><span class="pts">0</span></div>`; }).join("");
    body += lineScore(g) + flowChart(g) + seriesBox(g) + shareBar(D,g) + `<div class="plist">${rows}</div>`;
    const tops = g.state==="post" ? topsOf(g) : liveTops(g);
    body += `<div class="g-foot"><span class="leaders">${tops?`En skorer${tops.length>1?"ler":""}: <b>${tops.map(x=>esc(x.name)).join(" ve ")}</b> ${tops.length>1?`(${tops.length>2?"hepsi":"ikisi de"} ${tops[0].pts} sayı)`:tops[0].pts+" sayı"}`:""}</span><span class="g-links">${g.state==="post"?`<button class="linkish" data-act="collapse" data-g="${g.id}">Küçült</button>`:""}<button class="linkish" data-act="box" data-g="${g.id}">İstatistikler</button></span></div>` + (g.state!=="pre" ? talkHTML(g) : "");
  }
  const conf = !lock ? `<button class="conf-btn" data-act="conf" data-g="${g.id}" aria-pressed="${confHere}" ${confLocked&&!confHere?"disabled":""} title="Günün bankosu: kazananı bilirsen +2, bilemezsen -1">★ ${confHere?"Banko":"Banko yap"}</button>`
    : confHere ? `<span class="conf-btn" aria-pressed="true">★ Banko</span>` : "";
  const dd = S.draft[g.id], sv = D.picks[g.id]?.[S.uid];
  const dirty = !lock && sv && dd && (dd.winner!==sv.winner || dd.margin!==sv.margin || dd.scorerId!==sv.scorerId);
  const missingCls = !lock && (!sv || dirty) ? " missing" : "";
  const myPick = D.picks[g.id]?.[S.uid];
  const myR = g.state==="post" && myPick ? scorePick(g, myPick, confHere) : null;
  const badge = myR ? `<span class="pt-badge ${myR.pts>0?"pos":myR.pts<0?"neg":"zero"}">${myR.pts>0?"+":""}${myR.pts}</span>` : "";
  let stt;
  if(g.state==="in"){
    const per = /half/i.test(g.typeName+g.detail) ? "Devre" : /end/i.test(g.typeName) ? (g.period<=4?`${g.period}. Ç sonu`:"UZ sonu") : g.period<=4 ? `${g.period}. Ç` : "UZ";
    const clk = /half|end/i.test(g.typeName+g.detail) ? "" : g.clock;
    stt = `<span class="badge-live">Canlı</span><span class="live-clock">${per}${clk?` <b>${clk}</b>`:""}</span>`;
  } else if(g.state==="pre") stt = `${gameStatusTR(g)}${startsIn(g)}${!lock ? ringHTML(g) : ' <span class="muted" style="font-weight:600">· Kilitli</span>'}`;
  else stt = gameStatusTR(g);
  const selAbbr = lock ? myPick?.winner : draftFor(g).winner;
  const glow = selAbbr ? `;--sel:${tcol(selAbbr)}` : "";
  return `<article class="game tex ${g.state==="in"?"is-live":""}${missingCls}${selAbbr?" has-sel":""}${g.cup?" cup":""}" style="--ca:${pairCols(g.away.abbr,g.home.abbr)[0]};--ch:${pairCols(g.away.abbr,g.home.abbr)[1]}${glow}" data-gid="${g.id}">
    ${g.cup?`<div class="cup-band">${cupTag(g)}</div>`:""}<div class="g-head"><span class="stt">${stt}</span><span class="g-hr">${badge}${conf}</span></div>${body}</article>`;
}
// Maç önü kutusu: ESPN kazanma olasılığı + son 5 maç + sakat sayısı (özet yüklendiyse)
// bu sezon iki takımın aralarındaki son maç (arşivden)
function lastMeetHTML(g){
  const ms=Object.values(S.arch.games||{}).filter(x=>x.id!==g.id && [x.home?.abbr,x.away?.abbr].includes(g.home.abbr) && [x.home?.abbr,x.away?.abbr].includes(g.away.abbr)).sort((a,b)=>(b.start||"").localeCompare(a.start||""));
  if(!ms.length) return `<small class="ib-meet muted">Bu sezon henüz karşılaşmadılar.</small>`;
  const one = m => `${dayNice(m.day,{day:"numeric",month:"short"})}: <b>${escA(m.away.abbr)} ${m.away.score}–${m.home.score} ${escA(m.home.abbr)}</b>`;
  if(ms.length===1) return `<small class="ib-meet">Son karşılaşma ${one(ms[0])}</small>`;
  const aw=ms.filter(x=>x.winner===g.away.abbr).length, hw=ms.filter(x=>x.winner===g.home.abbr).length;
  return `<small class="ib-meet">Bu sezon ${ms.length} kez karşılaştılar (${escA(g.away.abbr)} ${aw}-${hw} ${escA(g.home.abbr)}): ${ms.slice(0,4).map(one).join(" · ")}</small>`;
}
// 1.57.0: maç kartında yorgunluk: dün de oynadı mı, kaç gün dinlendi, üst üste kaçıncı deplasman/iç saha maçı (arşivden)
function restTags(abbr, g){
  if(IS_EL) return "";
  const today=usDay(g.start), home=g.home.abbr===abbr;
  const past=Object.values(S.arch.games||{}).filter(x=>x.day<today && x.seasonType!==1 && (x.home?.abbr===abbr || x.away?.abbr===abbr)).sort((a,b)=>a.day.localeCompare(b.day));
  const out=[], prev=past[past.length-1];
  if(prev){ const r=dayDiff(prev.day,today); if(r===1) out.push(["b2b","Dün de oynadı"]); else if(r>=3) out.push(["rest",`${r-1} gün dinlendi`]); }
  let k=1; for(let j=past.length-1; j>=0 && (past[j].home.abbr===abbr)===home; j--) k++;
  if(k>=3) out.push([home?"homes":"road", home?`Evinde üst üste ${k}. maç`:`Deplasman serisinin ${k}. maçı`]);
  return out.length ? `<span class="ib-tags">${out.map(([c,t])=>`<em class="ib-tag ${c}">${t}</em>`).join("")}</span>` : "";
}
function infoBox(g){
  if(!S.inj && !loadInj.p && !infoBox.wait){ infoBox.wait=true; later(()=>loadInj().then(()=>render()).catch(()=>{}), Math.max(0, 600-(Date.now()-S.bootAt))); }
  const s = S.sums[g.id]?.data;
  let inner = `<span class="ib-loading">Maç öncesi bilgiler yükleniyor…</span>`;
  if(s){
    const pr = s.predictor;
    const hp0 = homeProb(g); const h = hp0!=null && !isNaN(hp0) ? Math.round(hp0*100) : null, a = h!=null ? 100-h : null;
    const l5 = t => ((s.lastFiveGames||[]).find(x=>x.team?.abbreviation===t.abbr)?.events||[]).map(e=>`<i class="${e.gameResult}">${e.gameResult==="W"?"G":"M"}</i>`).join("");
    const outs = t => injOfTeam(t.abbr).filter(x=>x.o);
    const outTxt = t => { const o=outs(t); return !S.inj ? "" : !o.length ? "Eksik oyuncu yok" : `Oynamıyor: ${o.slice(0,3).map(x=>esc(surname(x.n))).join(", ")}${o.length>3?` +${o.length-3}`:""}`; };
    const side = (t,p,cls) => `<div class="ib-side ${cls}"><b>${esc(t.name)}${p!=null?` %${Math.round(p)}`:""}</b><span class="ib-l5">${l5(t)||""}</span>${restTags(t.abbr,g)}<small>${outTxt(t)}</small></div>`;
    inner = (a!=null ? `<div class="ib-bar"><i style="width:${a}%;background:${pairCols(g.away.abbr,g.home.abbr)[0]}"></i><i style="width:${h}%;background:${pairCols(g.away.abbr,g.home.abbr)[1]}"></i></div>` : "")
      + `<div class="ib-row">${side(g.away,a,"l")}${side(g.home,h,"r")}</div>` + lastMeetHTML(g);
  }
  return `<button class="info-box" data-act="info" data-g="${g.id}"><span class="ib-h"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/></svg>Maç önü bilgileri<span class="ib-more">Ayrıntılar ›</span></span>${inner}</button>`;
}
function prefetchInfo(D){
  const need = D.games.filter(g => !started(g) && !S.sums[g.id]);
  if(!need.length || prefetchInfo.busy) return;
  prefetchInfo.busy = true;
  Promise.allSettled(need.map(g => loadSummary(g))).then(() => {
    prefetchInfo.busy = false;
    // kartları yeniden çiz ama yazılmakta olan seçimi bozma (taslaklar S.draft'ta)
    if(S.tab==="tahmin" && S.sub==="maclar" && S.days[S.day]===D) renderGames();
  });
}
// Hiç tahmin yapmamış oyuncuya ilk maçta adım adım yol gösterir
function firstPickGuide(D){
  if(lsGet("guideDone") || userRecs(S.uid).length || Object.values(S.days).some(x=>Object.values(x.picks||{}).some(p=>p[S.uid]))) return "";
  const g=D.games.find(x=>!started(x)); if(!g) return "";
  const d=draftFor(g), st=[["Kazanan takıma dokun", !!d.winner],["Farkı kaydırarak seç", !!d.margin && !d.autoM],["Maçın en skorerini seç", !!d.scorerId],["\"Tahmini kaydet\"e bas", false]];
  const i=st.findIndex(x=>!x[1]);
  return `<div class="fp-guide"><div class="fp-h"><b>İlk tahminin: ${esc(g.away.name)} @ ${esc(g.home.name)}</b><button class="linkish" id="fpX" type="button">Geç</button></div>
    <ol>${st.map(([t,ok],k)=>`<li class="${ok?"ok":k===i?"now":""}">${ok?"✓":k+1}. ${t}</li>`).join("")}</ol><small class="muted">Her doğru +1: kazanan, fark ve en skorer. Diğer maçları da aynı şekilde doldur.</small></div>`;
}
document.addEventListener("click", e=>{ if(e.target.closest("#fpX")){ lsSet("guideDone","1"); renderGames(); } });
function renderGames(){
  const D = S.days[S.day];
  if(!D){ $("#games").innerHTML = skeletonCards(); return; }
  // Küçük satırlar (tahmini yapılmış ya da bitmiş maçlar) ve büyük kartlar ayrı gruplarda:
  // böylece iki sütunlu ekranda küçük satırların yanında boşluk kalmaz.
  // Kilitten önce tahmini yapılanlar üstte; maçlar başladıktan sonra süren maçlar üstte, bitenler altta.
  const small=[], big=[];
  for(const g of D.games){
    if(g.state==="post" && !S.open.has(g.id)) small.push(compactCard(g));
    else if(isDone(g, D)) small.push(pickedCard(g));
    else big.push(gameCard(g));
  }
  const sm = small.length ? `<div class="g-small">${small.join("")}</div>` : "", bg = big.length ? `<div class="g-big">${big.join("")}</div>` : "";
  const locked = D.games.some(started);
  $("#games").innerHTML = firstPickGuide(D) + bestPickCard(D) + (locked ? bg + sm : sm + bg);
  celebrate(D);
  prefetchInfo(D);
  refreshInjuries(D);
  // açılış animasyonu bir kez oynasın
  let changed=false;
  for(const g of D.games) if(started(g) && !S.seen.has(g.id)){ S.seen.add(g.id); changed=true; }
  if(changed) try{ localStorage.setItem(lsKey("seenReveal"), JSON.stringify([...S.seen].slice(-400))); }catch(e){}
}
$("#games").addEventListener("click", e => {
  const b = e.target.closest("[data-act]"); if(!b || b.disabled) return;
  const D = S.days[S.day]; const g = D.games.find(x=>x.id===b.dataset.g); if(!g) return;
  const d = draftFor(g);
  const act = b.dataset.act;
  if(act==="edit"){ S.edit.add(g.id); return renderGames(); }
  if(act==="expand"){ S.open.add(g.id); if(!S.sums[g.id]) loadSummary(g).then(()=>{ if(S.tab==="tahmin") renderGames(); }).catch(()=>{}); return renderGames(); }
  if(act==="emo"){ const cur=D.talk?.[g.id]?.[S.uid]?.e; return saveTalk(g,{e: cur===b.dataset.v ? "" : b.dataset.v}); }
  if(act==="talk") return openTalk(g);
  if(act==="srw"||act==="srn"){ S.seriesDraft ||= {}; const k=g.series.key; const m=D.series?.[k]?.[S.uid]; const dd=(S.seriesDraft[k] ||= {w:m?.winner, n:m?.games}); if(act==="srw") dd.w=b.dataset.v; else dd.n=+b.dataset.v; return renderGames(); }
  if(act==="srsave") return saveSeries(g);
  if(act==="collapse"){ S.open.delete(g.id); return renderGames(); }
  if(act==="info") return openInfo(g);
  if(act==="box") return openBox(g);
  if(started(g)) return toast(lockedMsg(g));
  if(act==="save"){ lsSet("guideDone","1"); return savePick(g); }
  if(act==="win"){ d.winner=b.dataset.v; if(isRules2(g) && !/^\d+$/.test(d.margin||"")){ d.margin=suggestMargin(g,d.winner); d.autoM=true; } }
  if(act==="mar"){ d.margin=b.dataset.v; }
  if(act==="scorer"){ S.swipeReturn=false; return openPlayerPicker({mode:"game", g}); }
  if(act==="conf"){
    const cur = D.daily[S.uid]?.confGame;
    if(cur===g.id) return toast("Bankoyu başka maça taşıyabilirsin; kaldırılamaz.");
    if(Date.now()>=g.nightLock.getTime()) return toast("Banko gecenin ilk maçından 10 dk önce kilitlendi.");
    return saveDaily({confGame:g.id, confStart:g.nightBase});
  }
  d.err=null; renderGames();
});


/* ====================================================== doğru tahmin anı ve skor akışı */
// Maç gözünün önünde bittiğinde (canlıdan bitti'ye geçiş) tahminin tuttuysa kart parlar, puan yukarı uçar.
S.lastState = {};
function celebrate(D){
  for(const g of D.games){
    const prev = S.lastState[g.id]; S.lastState[g.id] = g.state;
    if(prev!=="in" || g.state!=="post") continue;
    const p = D.picks[g.id]?.[S.uid]; if(!p) continue;
    const r = scorePick(g, p, D.daily[S.uid]?.confGame===g.id);
    const card = $(`#games [data-gid="${g.id}"]`); if(!card) continue;
    if(r.pts>0){
      card.classList.add("win-flash");
      const f=document.createElement("span"); f.className="pts-fly"; f.textContent=`+${r.pts}`; card.append(f);
      setTimeout(()=>{ card.classList.remove("win-flash"); f.remove(); }, 2200);
    } else card.classList.add("lose-fade");
  }
}
// Skor akışı: maç boyunca ev sahibinin farkı (üstte ev sahibi, altta deplasman önde)
const clockSec = c => { const v=String(c?.displayValue??c??""); if(v.includes(":")){ const [m,s]=v.split(":"); return +m*60 + +s; } return +v||0; };
function flowChart(g){
  if(g.state==="pre") return "";
  const plays = S.sums[g.id]?.data?.plays; if(!plays?.length) return "";
  const pts=[[0,0]]; let last=null;
  for(const p of plays){
    const per=p.period?.number||1, len=per<=4?QLEN*60:300, base=per<=4?(per-1)*QLEN*60:GMIN*60+(per-5)*300;
    const t=base + len - clockSec(p.clock), d=(p.homeScore??0)-(p.awayScore??0);
    if(last===null || d!==last){ pts.push([t,d]); last=d; }
  }
  const end = g.state==="post" ? Math.max(GMIN*60, pts.at(-1)[0]) : Math.max(...pts.map(x=>x[0]));
  pts.push([end, pts.at(-1)[1]]);
  const W=320, H=64, max=Math.max(8, ...pts.map(x=>Math.abs(x[1])));
  const X=t=>(t/Math.max(end,1)*W).toFixed(1), Y=d=>(H/2 - d/max*(H/2-3)).toFixed(1);
  let path=`M0 ${H/2}`; for(let i=1;i<pts.length;i++){ path+=` H${X(pts[i][0])} V${Y(pts[i][1])}`; }
  const area=path+` V${H/2} Z`;
  const [ca,ch]=pairCols(g.away.abbr,g.home.abbr);
  const qs=[1,2,3].map(i=>i*QLEN*60).filter(q=>q<end).map(q=>`<line x1="${X(q)}" x2="${X(q)}" y1="2" y2="${H-2}" class="fl-q"/>`).join("");
  const big=pts.reduce((a,b)=>Math.abs(b[1])>Math.abs(a[1])?b:a,[0,0]);
  const bigTxt = big[1] ? `En büyük fark: ${escA(big[1]>0?g.home.abbr:g.away.abbr)} +${Math.abs(big[1])}` : "";
  return `<div class="flow"><div class="fl-h"><span>Skor akışı</span><small>${bigTxt}</small></div>
    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
      <defs><clipPath id="flT${g.id}"><rect x="0" y="0" width="${W}" height="${H/2}"/></clipPath><clipPath id="flB${g.id}"><rect x="0" y="${H/2}" width="${W}" height="${H/2}"/></clipPath></defs>
      ${qs}<line x1="0" x2="${W}" y1="${H/2}" y2="${H/2}" class="fl-0"/>
      <path d="${area}" fill="${ch}" opacity=".35" clip-path="url(#flT${g.id})"/><path d="${area}" fill="${ca}" opacity=".35" clip-path="url(#flB${g.id})"/>
      <path d="${path}" fill="none" stroke="currentColor" stroke-width="1.4" vector-effect="non-scaling-stroke"/></svg>
    <div class="fl-k"><span><i style="background:${ch}"></i>${escA(g.home.abbr)} önde</span><span><i style="background:${ca}"></i>${escA(g.away.abbr)} önde</span></div></div>`;
}

/* ====================================================== tek tek tahmin (kaydırmalı) */
S.swipeIdx = 0;
function openSwipe(){
  const D=S.days[S.day]; const games=D.games.filter(g=>!started(g));
  if(!games.length) return toast("Açık maç kalmadı.");
  const firstMissing = games.findIndex(g=>!D.picks[g.id]?.[S.uid]);
  S.swipeIdx = firstMissing>=0 ? firstMissing : 0;
  openSheet(`<div id="swipe" class="swipe"></div>`); paintSwipe();
  const el=$("#swipe"); let x0=null, y0=null;
  el.addEventListener("touchstart", e=>{ x0=e.touches[0].clientX; y0=e.touches[0].clientY; }, {passive:true});
  el.addEventListener("touchend", e=>{ if(x0==null) return; const dx=e.changedTouches[0].clientX-x0, dy=e.changedTouches[0].clientY-y0; x0=null;
    if(Math.abs(dx)>60 && Math.abs(dx)>Math.abs(dy)*1.5) swipeGo(dx<0?1:-1); }, {passive:true});
}
function swipeGames(){ const D=S.days[S.day]; return D.games.filter(g=>!started(g)); }
function swipeGo(dir){
  const gs=swipeGames(); const n=S.swipeIdx+dir; if(n<0||n>=gs.length){ if(n>=gs.length){ closeSheet(); toast("Bütün maçları gezdin."); } return; }
  const card=$("#swipe .sw-card"); if(card){ card.classList.add(dir>0?"out-l":"out-r"); }
  setTimeout(()=>{ S.swipeIdx=n; paintSwipe(dir); }, 170);
}
function paintSwipe(dir=0){
  const box=$("#swipe"); if(!box) return;
  const D=S.days[S.day], gs=swipeGames(); if(!gs.length){ closeSheet(); return; }
  S.swipeIdx=Math.min(S.swipeIdx, gs.length-1);
  const g=gs[S.swipeIdx], d=draftFor(g), saved=D.picks[g.id]?.[S.uid];
  const same = saved && saved.winner===d.winner && saved.margin===d.margin && saved.scorerId===d.scorerId;
  const ready = d.winner && d.margin && d.scorerId;
  const team = side => { const t=g[side]; return `<button class="sw-team" style="--tc:${tcol(t.abbr)}" data-sw="win" data-v="${t.abbr}" aria-pressed="${d.winner===t.abbr}"><img src="${t.logo||LOGO_SMALL(t.abbr)}" alt=""><b>${esc(t.name)}</b>${t.rec?`<small>${t.rec}</small>`:""}<small class="ha">${side==="home"?ICON.home+"Ev sahibi":ICON.plane+"Deplasman"}</small>${oddsTag(g,t.abbr)}</button>`; };
  const dots = gs.map((x,i)=>`<i class="${i===S.swipeIdx?"on":""} ${D.picks[x.id]?.[S.uid]?"ok":""}"></i>`).join("");
  box.innerHTML = `<div class="sw-top"><b>${S.swipeIdx+1} / ${gs.length}</b><span class="sw-dots">${dots}</span></div>
    <div class="sw-card ${dir>0?"in-r":dir<0?"in-l":""}" style="--ca:${pairCols(g.away.abbr,g.home.abbr)[0]};--ch:${pairCols(g.away.abbr,g.home.abbr)[1]}">
      <div class="sw-time">${timeTR(g.start)} · ${escA(g.away.abbr)} @ ${escA(g.home.abbr)}</div>
      <div class="sw-teams">${team("away")}<span class="sw-vs">VS</span>${team("home")}</div>
      ${BETA.on?betaSwInfo(g):""}<div class="row-lbl">Fark</div>${isRules2(g) ? marginCtl(g,d,"sw") : `<div class="margins">${marginsFor(g).map(m=>`<button class="mbtn" data-sw="mar" data-v="${m}" aria-pressed="${d.margin===m}">${m}</button>`).join("")}</div>`}
      <div class="row-lbl">Maçın en skoreri</div>
      <button class="scorer-btn${d.scorerId?" has-face":""}" data-sw="scorer">${d.scorerId?`${faceImg(d.scorerId,"sb-face")}<b>${esc(d.scorerName)}</b>`:`<span class="ph">Oyuncu seç</span>`}</button>
      <div class="sw-st">${same?'<span class="saved">✓ Kaydedildi</span>':ready?'<span class="need">Kaydetmeye hazır</span>':'<span class="need">Kazanan, fark ve skoreri seç</span>'}</div>
    </div>
    <div class="sw-nav"><button class="btn" data-sw="prev" ${S.swipeIdx?"":"disabled"}>‹ Önceki</button>
      <button class="btn-primary" data-sw="next">${same||!ready ? (S.swipeIdx<gs.length-1?"Sonraki ›":"Bitir") : (S.swipeIdx<gs.length-1?"Kaydet ve geç ›":"Kaydet ve bitir")}</button></div>
    <small class="muted sw-hint">Kartı sağa sola kaydırarak da geçebilirsin.</small>`;
  box.onclick = async e => {
    const b=e.target.closest("[data-sw]"); if(!b || b.disabled) return;
    const a=b.dataset.sw;
    if(started(g)){ toast("Bu maçın tahminleri kilitlendi."); return paintSwipe(); }
    if(a==="win"){ d.winner=b.dataset.v; if(isRules2(g) && !/^\d+$/.test(d.margin||"")){ d.margin=suggestMargin(g,d.winner); d.autoM=true; } return paintSwipe(); }
    if(a==="mar"){ d.margin=b.dataset.v; return paintSwipe(); }
    if(a==="info"){ BETA.swBack=S.swipeIdx; await openInfo(g); const bk=`<button class="btn b-wide" type="button" data-swback>‹ Tahmin kartına dön</button>`; $("#shBody")?.insertAdjacentHTML("afterbegin", bk); $("#shBody")?.insertAdjacentHTML("beforeend", bk); return; }
    if(a==="scorer"){ S.swipeReturn=true; return openPlayerPicker({mode:"game", g}); }
    if(a==="prev") return swipeGo(-1);
    if(a==="next"){ if(ready && !same){ await savePick(g,{quiet:true}); } swipeGo(1); }
  };
}

/* ====================================================== gecenin sorusu */
// scripts/sync.py'deki QUESTIONS ile aynı sırada olmalı (gün numarası % soru sayısı).
const topPts = g => Math.max(0, ...((g.state==="post" ? topsOf(g) : liveTops(g)) || []).map(t=>t.pts));
const gMargin = g => Math.abs((g.home.score??0)-(g.away.score??0));
const QUESTIONS = [
  {t:"Gecenin en skoreri 40 ya da daha fazla sayı atar mı?", f:gs=>Math.max(...gs.map(topPts))>=40, mono:true},
  {t:"Bu gece en az bir maç 20 sayı ya da daha fazla farkla biter mi?", f:gs=>Math.max(...gs.map(gMargin))>=20},
  {t:"Bu gece en az bir maç uzatmaya gider mi?", f:gs=>gs.some(g=>g.period>4), mono:true},
  {t:"Bu gece bir takım 130 ya da daha fazla sayı atar mı?", f:gs=>Math.max(...gs.map(g=>Math.max(g.home.score??0,g.away.score??0)))>=130, mono:true},
  {t:"Deplasman takımları bu gece ev sahiplerinden daha çok maç kazanır mı?", f:gs=>gs.filter(g=>(g.away.score??0)>(g.home.score??0)).length > gs.filter(g=>(g.home.score??0)>(g.away.score??0)).length},
  {t:"Bu gece en az bir maç 3 sayı ya da daha az farkla biter mi?", f:gs=>Math.min(...gs.map(gMargin))<=3},
];
// 4 Kasım 2026'dan itibaren: 21 soruluk havuz, günler sırayla döner; bir haftada (21 günde) aynı soru iki kez gelmez
const QUESTIONS2 = [
  {t:"Bu gece biri 33 ya da daha fazla sayı atar mı?", f:gs=>Math.max(...gs.map(topPts))>=33, mono:true},
  {t:"Bu gece en az bir maç 25 sayı ya da daha fazla farkla biter mi?", f:gs=>Math.max(...gs.map(gMargin))>=25},
  {t:"Bu gece en az bir maç uzatmaya gider mi?", f:gs=>gs.some(g=>g.period>4), mono:true},
  {t:"Bu gece bir takım 95 ya da daha az sayıda kalır mı?", f:gs=>Math.min(...gs.map(g=>Math.min(g.home.score??0,g.away.score??0)))<=95},
  {t:"Bu gece biri 45 ya da daha fazla sayı atar mı?", f:gs=>Math.max(...gs.map(topPts))>=45, mono:true},
  {t:"Bu gece en az bir maç 2 sayı ya da daha az farkla biter mi?", f:gs=>Math.min(...gs.map(gMargin))<=2},
  {t:"Bu gece bir takım 135 ya da daha fazla sayı atar mı?", f:gs=>Math.max(...gs.map(g=>Math.max(g.home.score??0,g.away.score??0)))>=135, mono:true},
  {t:"Deplasman takımları bu gece ev sahiplerinden daha çok maç kazanır mı?", f:gs=>gs.filter(g=>(g.away.score??0)>(g.home.score??0)).length > gs.filter(g=>(g.home.score??0)>(g.away.score??0)).length},
  {t:"Bu gece biri 38 ya da daha fazla sayı atar mı?", f:gs=>Math.max(...gs.map(topPts))>=38, mono:true},
  {t:"Bu gece bir maçta iki takımın toplamı 250 sayıyı geçer mi?", f:gs=>Math.max(...gs.map(g=>(g.home.score??0)+(g.away.score??0)))>=250, mono:true},
  {t:"Bu gece en az iki maç 15 sayı ya da daha fazla farkla biter mi?", f:gs=>gs.filter(g=>gMargin(g)>=15).length>=2},
  {t:"Bu gece en az iki maç uzatmaya gider mi?", f:gs=>gs.filter(g=>g.period>4).length>=2, mono:true},
  {t:"Bu gece biri 50 ya da daha fazla sayı atar mı?", f:gs=>Math.max(...gs.map(topPts))>=50, mono:true},
  {t:"Ev sahipleri bu gece bütün maçlarını kazanır mı?", f:gs=>gs.every(g=>(g.home.score??0)>(g.away.score??0))},
  {t:"Bu gece en az bir maç 30 sayı ya da daha fazla farkla biter mi?", f:gs=>Math.max(...gs.map(gMargin))>=30},
  {t:"Bu gece bir takım 130 ya da daha fazla sayı atar mı?", f:gs=>Math.max(...gs.map(g=>Math.max(g.home.score??0,g.away.score??0)))>=130, mono:true},
  {t:"Bu gece en az bir maç 5 sayı ya da daha az farkla biter mi?", f:gs=>Math.min(...gs.map(gMargin))<=5},
  {t:"Gecenin en skoreri 40 ya da daha fazla sayı atar mı?", f:gs=>Math.max(...gs.map(topPts))>=40, mono:true},
  {t:"Bu gece bir maçta iki takımın toplamı 205 sayının altında kalır mı?", f:gs=>Math.min(...gs.map(g=>(g.home.score??0)+(g.away.score??0)))<205},
  {t:"Ev sahipleri bu gece deplasman takımlarından daha çok maç kazanır mı?", f:gs=>gs.filter(g=>(g.home.score??0)>(g.away.score??0)).length > gs.filter(g=>(g.away.score??0)>(g.home.score??0)).length},
  {t:"Bu gece bir takım 140 ya da daha fazla sayı atar mı?", f:gs=>Math.max(...gs.map(g=>Math.max(g.home.score??0,g.away.score??0)))>=140, mono:true},
];
/* Q3 START */
// 5 Kasım 2026'dan itibaren: eşikler gecenin maç sayısına göre seçilir, cevap yaklaşık yarı yarıya olsun diye.
// Oranlar sezonun ilk maçlarından; scripts/sync.py'deki QUESTIONS3 ile birebir aynı sıra ve aynı hesap.
const Q3_FROM = "20261105";
const qpw = (x,i) => { let r=1; for(let j=0;j<i;j++) r*=x; return r; };
const qAny = (q,n) => 1-qpw(1-q,n);
function qAtLeast(p,n,k){ let s=0; for(let i=k;i<=n;i++){ let c=1; for(let j=0;j<i;j++) c=c*(n-j)/(j+1); s+=c*qpw(p,i)*qpw(1-p,n-i); } return s; }
const qH = g => g.home.score??0, qA = g => g.away.score??0;
const qC = (k,n) => k===n ? (n===1 ? "Bu geceki tek maçta" : "Bu gece bütün maçlarda") : k===1 ? "Bu gece en az bir maçta" : `Bu gece en az ${k} maçta`;
const qE = (k,n) => k===n ? (n===1 ? "in tonight's only game" : "in every game tonight") : k===1 ? "in at least one game tonight" : `in at least ${k} games tonight`;
const QK = (p, ev, tr, en, mono=false) => ({kind:"k", p, ev, tr, en, mono});
const QX = (tab, ev, tr, en, mono=false) => ({kind:"x", tab, ev, tr, en, mono});
const QUESTIONS3 = [
  QX([[30,.505],[32,.421],[34,.355],[36,.252],[38,.196],[40,.14],[42,.103],[44,.056],[46,.03],[50,.012]], (g,x)=>topPts(g)>=x, x=>`Bu gece biri ${x} ya da daha fazla sayı atar mı?`, x=>`Will anyone score ${x}+ tonight?`, true),
  QK(.514, g=>qH(g)>qA(g), c=>`${c} ev sahibi kazanır mı?`, e=>`Will the home team win ${e}?`),
  QX([[10,.542],[15,.355],[20,.252],[25,.131],[30,.075],[35,.04],[40,.025]], (g,x)=>gMargin(g)>=x, x=>`Bu gece en az bir maç ${x} sayı ya da daha fazla farkla biter mi?`, x=>`Will a game end with a ${x}+ point margin tonight?`),
  QK(.449, g=>qH(g)+qA(g)>=230, c=>`${c} iki takımın toplamı 230 sayı ya da daha fazla olur mu?`, e=>`Will the combined score reach 230+ ${e}?`, true),
  QX([[10,.495],[8,.421],[7,.346],[6,.252],[5,.206],[4,.131],[3,.075],[2,.04],[1,.028]], (g,x)=>gMargin(g)<=x, x=>`Bu gece en az bir maç ${x} sayı ya da daha az farkla biter mi?`, x=>`Will a game be decided by ${x} points or fewer tonight?`),
  QK(.505, g=>topPts(g)>=30, c=>`${c} 30 ya da daha fazla sayı atan bir oyuncu çıkar mı?`, e=>`Will someone score 30+ ${e}?`, true),
  QX([[115,.682],[120,.561],[125,.374],[130,.196],[135,.084],[140,.025],[145,.01]], (g,x)=>Math.max(qH(g),qA(g))>=x, x=>`Bu gece bir takım ${x} ya da daha fazla sayı atar mı?`, x=>`Will a team score ${x}+ tonight?`, true),
  QK(.542, g=>gMargin(g)>=10, c=>`${c} fark 10 sayı ya da daha fazla olur mu?`, e=>`Will the margin be 10+ points ${e}?`),
  QX([[110,.598],[105,.477],[100,.308],[95,.187],[90,.084],[85,.04]], (g,x)=>Math.min(qH(g),qA(g))<=x, x=>`Bu gece bir takım ${x} ya da daha az sayıda kalır mı?`, x=>`Will a team score ${x} or fewer tonight?`),
  QK(.561, g=>Math.max(qH(g),qA(g))>=120, c=>`${c} bir takım 120 sayıya ulaşır mı?`, e=>`Will a team reach 120 points ${e}?`, true),
  QX([[220,.636],[230,.449],[240,.262],[250,.121],[260,.05],[270,.02]], (g,x)=>qH(g)+qA(g)>=x, x=>`Bu gece bir maçta iki takımın toplamı ${x} sayı ya da daha fazla olur mu?`, x=>`Will a game total ${x}+ points tonight?`, true),
  QK(.346, g=>gMargin(g)<=7, c=>`${c} fark 7 sayı ya da daha az olur mu?`, e=>`Will the margin be 7 points or fewer ${e}?`),
  QK(.486, g=>qA(g)>qH(g), c=>`${c} deplasman takımı kazanır mı?`, e=>`Will the road team win ${e}?`),
  QX([[230,.55],[225,.439],[220,.393],[215,.318],[210,.206],[205,.131],[200,.093],[195,.075]], (g,x)=>qH(g)+qA(g)<=x, x=>`Bu gece bir maçta iki takımın toplamı ${x} sayı ya da daha az olur mu?`, x=>`Will a game total ${x} points or fewer tonight?`),
  QK(.308, g=>Math.min(qH(g),qA(g))<=100, c=>`${c} kaybeden takım 100 ya da daha az sayıda kalır mı?`, e=>`Will the losing team score 100 or fewer ${e}?`),
  QK(.28, g=>topPts(g)>=35, c=>`${c} 35 ya da daha fazla sayı atan bir oyuncu çıkar mı?`, e=>`Will someone score 35+ ${e}?`, true),
  QK(.355, g=>gMargin(g)>=15, c=>`${c} fark 15 sayı ya da daha fazla olur mu?`, e=>`Will the margin be 15+ points ${e}?`),
  QK(.374, g=>Math.max(qH(g),qA(g))>=125, c=>`${c} bir takım 125 sayıya ulaşır mı?`, e=>`Will a team reach 125 points ${e}?`, true),
  QK(.43, g=>Math.min(qH(g),qA(g))>=110, c=>`${c} iki takım da 110 sayıya ulaşır mı?`, e=>`Will both teams reach 110 points ${e}?`, true),
  QK(.262, g=>qH(g)+qA(g)>=240, c=>`${c} iki takımın toplamı 240 sayı ya da daha fazla olur mu?`, e=>`Will the combined score reach 240+ ${e}?`, true),
  QK(.318, g=>qH(g)+qA(g)<=215, c=>`${c} iki takımın toplamı 215 sayı ya da daha az olur mu?`, e=>`Will the combined score be 215 or fewer ${e}?`),
];
// EuroLeague (1.55.0): aynı 21 soru; eşikler ve oranlar EuroLeague 2026-27'nin ilk 110 maçından (scripts/sync.py QUESTIONS3_EL)
const QUESTIONS3_EL = [
  QX([[20,.636],[22,.427],[24,.30],[26,.182],[28,.082],[30,.064],[32,.036],[35,.009]], (g,x)=>topPts(g)>=x, x=>`Bu gece biri ${x} ya da daha fazla sayı atar mı?`, x=>"", true),
  QK(.536, g=>qH(g)>qA(g), c=>`${c} ev sahibi kazanır mı?`, e=>""),
  QX([[10,.473],[15,.309],[20,.109],[25,.027],[30,.018]], (g,x)=>gMargin(g)>=x, x=>`Bu gece en az bir maç ${x} sayı ya da daha fazla farkla biter mi?`, x=>""),
  QK(.473, g=>qH(g)+qA(g)>=175, c=>`${c} iki takımın toplamı 175 sayı ya da daha fazla olur mu?`, e=>"", true),
  QX([[10,.591],[8,.482],[7,.418],[6,.355],[5,.318],[4,.255],[3,.191],[2,.127],[1,.018]], (g,x)=>gMargin(g)<=x, x=>`Bu gece en az bir maç ${x} sayı ya da daha az farkla biter mi?`, x=>""),
  QK(.427, g=>topPts(g)>=22, c=>`${c} 22 ya da daha fazla sayı atan bir oyuncu çıkar mı?`, e=>"", true),
  QX([[90,.6],[95,.409],[100,.255],[105,.118],[110,.055],[115,.018]], (g,x)=>Math.max(qH(g),qA(g))>=x, x=>`Bu gece bir takım ${x} ya da daha fazla sayı atar mı?`, x=>"", true),
  QK(.473, g=>gMargin(g)>=10, c=>`${c} fark 10 sayı ya da daha fazla olur mu?`, e=>""),
  QX([[85,.655],[80,.464],[75,.264],[70,.136],[65,.055]], (g,x)=>Math.min(qH(g),qA(g))<=x, x=>`Bu gece bir takım ${x} ya da daha az sayıda kalır mı?`, x=>""),
  QK(.409, g=>Math.max(qH(g),qA(g))>=95, c=>`${c} bir takım 95 sayıya ulaşır mı?`, e=>"", true),
  QX([[165,.691],[170,.6],[175,.473],[180,.373],[185,.30],[190,.255],[200,.082]], (g,x)=>qH(g)+qA(g)>=x, x=>`Bu gece bir maçta iki takımın toplamı ${x} sayı ya da daha fazla olur mu?`, x=>"", true),
  QK(.418, g=>gMargin(g)<=7, c=>`${c} fark 7 sayı ya da daha az olur mu?`, e=>""),
  QK(.464, g=>qA(g)>qH(g), c=>`${c} deplasman takımı kazanır mı?`, e=>""),
  QX([[180,.636],[175,.536],[170,.427],[165,.318],[160,.236],[155,.182],[150,.109],[145,.055]], (g,x)=>qH(g)+qA(g)<=x, x=>`Bu gece bir maçta iki takımın toplamı ${x} sayı ya da daha az olur mu?`, x=>""),
  QK(.264, g=>Math.min(qH(g),qA(g))<=75, c=>`${c} kaybeden takım 75 ya da daha az sayıda kalır mı?`, e=>""),
  QK(.30, g=>topPts(g)>=24, c=>`${c} 24 ya da daha fazla sayı atan bir oyuncu çıkar mı?`, e=>"", true),
  QK(.309, g=>gMargin(g)>=15, c=>`${c} fark 15 sayı ya da daha fazla olur mu?`, e=>""),
  QK(.255, g=>Math.max(qH(g),qA(g))>=100, c=>`${c} bir takım 100 sayıya ulaşır mı?`, e=>"", true),
  QK(.364, g=>Math.min(qH(g),qA(g))>=85, c=>`${c} iki takım da 85 sayıya ulaşır mı?`, e=>"", true),
  QK(.30, g=>qH(g)+qA(g)>=185, c=>`${c} iki takımın toplamı 185 sayı ya da daha fazla olur mu?`, e=>"", true),
  QK(.236, g=>qH(g)+qA(g)<=160, c=>`${c} iki takımın toplamı 160 sayı ya da daha az olur mu?`, e=>""),
];
// Eşik (x) ya da maç sayısı (k): "evet" ihtimali %50'ye en yakın olan; eşitlikte listedeki ilki
function q3Param(def, n){
  let best=null, bd=9;
  if(def.kind==="x"){ for(const [v,q] of def.tab){ const d=Math.abs(qAny(q,n)-0.5); if(d<bd-1e-9){ bd=d; best=v; } } }
  else for(let k=1;k<=n;k++){ const d=Math.abs(qAtLeast(def.p,n,k)-0.5); if(d<bd-1e-9){ bd=d; best=k; } }
  return best;
}
function q3Build(def, n){
  n=Math.max(1,n||0); const v=q3Param(def,n);
  if(def.kind==="x") return {t:UI_EN?def.en(v):def.tr(v), f:gs=>gs.some(g=>def.ev(g,v)), mono:def.mono, n};
  return {t:UI_EN?def.en(qE(v,n)):def.tr(qC(v,n)), f:gs=>gs.filter(def.ev).length>=v, mono:def.mono, n};
}
/* Q3 END */
const dayNum = d => Math.round(Date.UTC(+d.slice(0,4), +d.slice(4,6)-1, +d.slice(6,8))/864e5);
const questionOf = day => { day=String(day);
  if(day>=Q3_FROM){ const QS = IS_EL ? QUESTIONS3_EL : QUESTIONS3; return q3Build(QS[dayNum(day) % QS.length], S.days[day]?.games?.length); }
  return day>=RULES2_FROM ? QUESTIONS2[dayNum(day) % QUESTIONS2.length] : QUESTIONS[Number(day) % QUESTIONS.length]; };
// {final, ans:'y'|'n', early:true (gece bitmeden kesinleşti)}
function questionResult(day){
  const D=S.days[day]; if(!D?.games.length) return null;
  const q=questionOf(day), done=D.games.every(g=>g.state==="post");
  const going=D.games.filter(g=>g.state!=="pre");
  if(done) return {final:true, ans:q.f(D.games)?"y":"n"};
  if(q.mono && going.length && q.f(going)) return {final:true, ans:"y", early:true};
  return {final:false};
}
function questionCard(){
  const D=S.days[S.day]; if(!D?.games.length) return "";
  const q=questionOf(S.day), locked=D.games.some(started), mine=D.daily[S.uid]?.q;
  const lbl = v => v==="y" ? "Evet" : "Hayır";
  // cevap verildiyse düğmeler gizlenir; "Değiştir" ile yeniden açılır
  if(!locked && mine && !S.qEdit) return `<div class="qcard q-done"><span class="ico">${ICON.question}</span><span class="tx"><b>Gecenin sorusu</b><span class="qt">${q.t}</span>
    <span class="q-ans"><span>Cevabın: <b>${lbl(mine)}</b></span><button class="linkish" data-qedit type="button">Değiştir</button></span>
    <small>Gecenin ilk maçından 10 dk önceye kadar değiştirebilirsin.</small></span></div>`;
  if(!locked) return `<div class="qcard"><span class="ico">${ICON.question}</span><span class="tx"><b>Gecenin sorusu</b><span class="qt">${q.t}</span>
    <span class="qbtns"><button data-q="y" aria-pressed="${mine==="y"}">Evet</button><button data-q="n" aria-pressed="${mine==="n"}">Hayır</button></span>
    <small>Doğru cevap +1. Gecenin ilk maçından 10 dk önce kilitlenir.</small>${q.n?`<small>${q.n} maçlık gece; eşik, cevap yarı yarıya olsun diye maç sayısına göre seçildi.</small>`:""}</span></div>`;
  const r=questionResult(S.day);
  const qNo=S.order.filter(u=>!D.daily[u]?.q);
  const rows=S.order.filter(u=>D.daily[u]?.q).map(u=>{ const a=D.daily[u].q; const st=r?.final?(a===r.ans?'<span class="ok">+1</span>':'<span class="no">0</span>'):"";
    return `<span><b style="color:${col(u)}">${esc(pname(u))}</b> ${lbl(a)} ${st}</span>`; }).join("") + (qNo.length ? `<span class="none-line">Cevaplamayan: ${qNo.map(u=>esc(pname(u))).join(", ")}</span>` : "");
  return `<div class="qcard"><span class="ico">${ICON.question}</span><span class="tx"><b>Gecenin sorusu</b><span class="qt">${q.t}</span>
    ${r?.final?`<span class="qres">Cevap: <b>${lbl(r.ans)}</b></span>`:""}<span class="qrows">${rows}</span></span></div>`;
}
$("#dayPlayer").addEventListener("click", e => {
  if(e.target.closest("[data-qedit]")){ S.qEdit=true; return render(); }
  const b=e.target.closest("[data-q]"); if(!b) return;
  const D=S.days[S.day]; if(D.games.some(started)) return toast("Soru kilitlendi (gecenin ilk maçından 10 dk önce).");
  S.qEdit=false; saveDaily({q:b.dataset.q});
});

/* ====================================================== küfür koruması (sohbet, maç yorumları) */
// Harf oyunları (0→o, 1→i, 4→a, $→s…), tekrarlanan harfler (amkkk), aralara konan nokta/boşluk (a.m.k, a m k),
// s yerine z/x (zikeyim), "s2m" türü yazımlar ve kısaltmalar (amk, aq, oç, sg, mk, sktr…) yakalanır.
// Firebase kuralları da en bariz olanları ayrıca engeller, yani site atlatılarak da yazılamaz.
const CH_F = s => s.toLocaleLowerCase("tr").replace(/\S+/g, w => /[a-zçğışöüâîû]/.test(w) ? w.replace(/[0-9@$!|€]/g, c=>LEET[c]) : " ").normalize("NFD").replace(/[\u0300-\u036f]/g,"");   // ı korunur
const CH_SQ = s => s.replace(/(.)\1+/g, "$1");
// kelime bu köklerle BAŞLIYORSA yasak (tekrarlı harfler sadeleştirilmiş hâliyle)
const CH_ROOT = ["amcik","amck","amcuk","amina","amini","aminda","amindan","aminoglu","amk","amq","aq","awk","orospu","orosbu","oruspu","orspu","orsp","orosp","orostop",
  "yarak","yarag","yrak","yarram","yaramin","dalyarak","daltasak","tasak","tasag","dasak","dasag","pezeven","pezevek","pzvnk","pzv","kahpe","kaltak","kevase","fahise",
  "gavat","gavad","yavsak","yavsag","yavusak","serefsiz","srfsz","surtuk","ibne","ipne","ibine","ibina","pust","godos","gotveren","gotelek","gotlek","gotlalesi","gotos","gotun","gotune",
  "siktir","sikti","siker","sikey","sikim","sikik","sikis","sikiy","sikin","sikip","sikme","sikmi","sikse","siksin","sikec","sikic","sikiir","sikiim","sikko","siko","sike",
  "sktr","sktir","skerim","skeyim","skiyim","skrm","skim","skem","skcem","skecem","sksin","sksn","skyim","skym","hsktr","hasiktir","zikey","zikim","zikik","zikiim","ziker","xik",
  "ananisik","ananizi","anasini","anasinin","avradin","bacini","bacina","sulalen","ecdadini","veledizina","weledizina","itoglu",
  "fuck","fuk","motherf","madafak","bitch","biatch","cunt","whore","slut","nigg","fagg","asshole","pussy","dick","porn","bok"];
// yalnızca TEK BAŞINA kelime olarak yasak olanlar (başka kelimelerin içinde de geçtikleri için)
const CH_WORD = new Set(["am","amn","amm","amna","mk","mq","oc","ocuu","pic","pici","picin","picler","sg","sie","sik","skm","sker","yrk","yrrk","anan","anani","ananin","anana","ananiz","ebeni","ebenin","got","gt","gtn","gtne","pic","sex","seks","boka","boku","bokum","boktan","fck","wtf"]);
// zararsız olup köklerle başlayan kelimeler
const CH_OK = /^(fukara|sikke|sikkel|sikil|sikint|sikisik|sikistir|sikca|amk?ca|aqua|bokser|boks|dicke?ns|picnic|pick|pust?ula|siko?loj|godoss?$)/;
// birleşik (boşluksuz) metinde aranacak, kelime aralarına bölünse de yakalanacak uzun kökler
const CH_JOIN = ["orospu","siktir","amcik","aminakoy","aminako","pezevenk","serefsiz","ananisik","anasinisik","gotveren","dalyarak","motherfuck","fuck"];
function chatProblem(t){
  if(!t) return false;
  const low=t.toLocaleLowerCase("tr");
  if(/(^|[^a-z0-9])s+2+[a-zçğışöü]/.test(low) || /🖕/u.test(t)) return true;          // s2m, s2k, orta parmak
  const f1=CH_F(t), f2=f1.replace(/ı/g,"i");
  const words = f2.split(/[^a-z]+/).filter(Boolean);
  // a.m.k / a m k gibi tek harflere bölünmüş yazım: art arda gelen tek harfleri birleştir
  const runs=[]; let cur="";
  for(const w of f2.split(/[^a-z]+/)){ if(w.length===1) cur+=w; else { if(cur.length>1) runs.push(cur); cur=""; } }
  if(cur.length>1) runs.push(cur);
  // "sık-" ile başlayan zararsız kelimeler (sıkıldım, sıkıcı) Türkçe harfle yazılınca engellenmesin
  const sikOk = new Set(f1.split(/[^a-zı]+/).filter(w=>/^s[ıi]*k/.test(w) && w.includes("ı")).map(w=>w.replace(/ı/g,"i")));
  const all=[...words, ...runs];
  for(let i=0;i<all.length;i++){
    const w=all[i], q=CH_SQ(w);
    if(CH_OK.test(w) || sikOk.has(w)) continue;
    if(q==="am" && i>0 && all[i-1]==="i") continue;                      // İngilizce "I am"
    if(CH_WORD.has(w) || CH_WORD.has(q)) return true;
    if(CH_ROOT.some(r=>q.startsWith(CH_SQ(r)) || w.startsWith(r))) return true;
  }
  const joined=CH_SQ(f2.replace(/[^a-z]/g,""));
  return CH_JOIN.some(x=>joined.includes(CH_SQ(x)));
}

/* ====================================================== laf atma */
const TALK_EMOJI = ["😂","🔥","🤡","😱","👏","💀","🎯","🙏"];
const textProblem = t => chatProblem(t);
// Hakkında satırı için ek kontrol: argo / hakaret kökleri (harf oyunlarına karşı sadeleştirilmiş metinde aranır)
const BIO_BAD = ["salak","aptal","gerizekal","mal ","dangalak","pic","pust","kodum","gavat","yavsak","serefsiz","orospu","sik","amk","aq ","oc ","got","yarak","yarrak","ibne","kahpe","pezevenk","fuck","shit","bitch","dick","pussy","bastard"];
function bioProblem(t){
  const f=" "+foldName(t).replace(/[^a-z]+/g," ")+" ", joined=squeeze(foldName(t).replace(/[^a-z]/g,""));
  return BIO_BAD.some(w=> w.endsWith(" ") ? f.includes(" "+w) : (w.length>=4 ? joined.includes(w) : f.includes(" "+w+" ")));
}
function talkHTML(g){
  const D=S.days[S.day], T=D.talk?.[g.id]||{};
  const list=S.order.filter(u=>T[u] && (T[u].e||T[u].t)).map(u=>`<div class="tk">${avatar(u,"sm")}<span><b style="color:${col(u)}">${esc(pname(u))}</b>${T[u].e?` <span class="tk-e">${T[u].e}</span>`:""}${T[u].t?` ${esc(T[u].t)}`:""}</span></div>`).join("");
  const me=T[S.uid]||{};
  return `<div class="talk">${list}<div class="tk-bar">${TALK_EMOJI.map(e=>`<button data-act="emo" data-g="${g.id}" data-v="${e}" aria-pressed="${me.e===e}">${e}</button>`).join("")}
    <button class="tk-write" data-act="talk" data-g="${g.id}">${me.t?"Yorumunu değiştir":"Yorum yaz"}</button></div></div>`;
}
async function saveTalk(g, patch){
  const D=S.days[S.day], cur=D.talk?.[g.id]?.[S.uid]||{e:"",t:""};
  const data={uid:S.uid, gid:g.id, day:S.day, e:cur.e||"", t:cur.t||"", ...patch, at:serverTimestamp()};
  (D.talk[g.id] ||= {})[S.uid] = data; renderGames();
  try{ await setDoc(doc(S.db,"talk",`${g.id}_${S.uid}`), data); }catch(e){ toast("Gönderilemedi, tekrar dene."); }
}
function openTalk(g){
  const cur=S.days[S.day].talk?.[g.id]?.[S.uid]?.t||"";
  openSheet(`<h3 id="shTitle">${esc(g.away.name)} – ${esc(g.home.name)}</h3><p class="muted">En fazla 80 karakter. Herkes görür.</p>
    <textarea id="tkIn" maxlength="80" rows="2" class="tk-in" placeholder="Bir şey yaz…">${esc(cur)}</textarea><p class="err" id="tkErr"></p>
    <div style="display:flex;gap:8px"><button class="btn-primary" id="tkSend" type="button">Gönder</button>${cur?'<button class="btn" id="tkDel" type="button">Sil</button>':""}</div>`);
  $("#tkIn").focus();
  $("#tkSend").onclick=()=>{ const t=$("#tkIn").value.trim(); if(textProblem(t)){ $("#tkErr").textContent="Küfür ve hakaret yazılamaz."; return; } closeSheet(); saveTalk(g,{t}); };
  $("#tkDel")?.addEventListener("click",()=>{ closeSheet(); saveTalk(g,{t:""}); });
}

/* ====================================================== sakatlık uyarısı */
// Seçtiğin skorer ya da günün oyuncusu ESPN'e göre oynamıyorsa / belirsizse uyar
S.rosterAt = {};
// Açılışta acil olmayan işler: ilk ekran çizildikten sonra, tarayıcı boşalınca
S.bootAt = Date.now();
const later = (fn, ms=600) => setTimeout(()=>{ if("requestIdleCallback" in window) requestIdleCallback(()=>fn(), {timeout:800}); else fn(); }, ms);
async function refreshInjuries(D){
  if(refreshInjuries.busy) return;
  if(Date.now()-S.bootAt < 800){ if(!refreshInjuries.wait){ refreshInjuries.wait=true; later(()=>{ refreshInjuries.wait=false; refreshInjuries(D); }, 800); } return; }
  const open=D.games.filter(g=>!started(g)); if(!open.length) return;
  const teams=open.flatMap(g=>[g.away,g.home]).filter(t=>!S.rosterAt[t.id] || Date.now()-S.rosterAt[t.id]>20*60e3);
  if(!teams.length) return;
  refreshInjuries.busy=true;
  await loadInj(true).catch(()=>{});
  await Promise.allSettled(teams.map(t=>{ delete S.rosters[t.id]; return loadRoster(t).then(()=>{ S.rosterAt[t.id]=Date.now(); }); }));
  refreshInjuries.busy=false;
  if(S.days[S.day]===D) render();
}
function injuryOf(pid, teams){
  if(!pid || !S.inj) return null;
  const i=S.inj[pid]; return i ? (i.o ? "out" : "doubt") : "ok";
}
function injuryNote(g){
  const d=draftFor(g); if(!d.scorerId || started(g)) return "";
  const st=injuryOf(d.scorerId,[g.away,g.home]);
  if(st==="out") return `<div class="inj-warn"><b>${esc(d.scorerName)} bu maçta oynamıyor.</b> Skorer seçimini değiştirmen iyi olur.</div>`;
  if(st==="doubt") return `<div class="inj-warn soft"><b>${esc(d.scorerName)}</b> için oynayıp oynamayacağı belirsiz.</div>`;
  return "";
}
function injuryAlerts(D){
  const out=[];
  for(const g of D.games){ if(started(g)) continue; const p=D.picks[g.id]?.[S.uid]; if(p && injuryOf(p.scorerId,[g.away,g.home])==="out") out.push(p.scorerName); }
  const dp=D.daily[S.uid]; if(dp?.dayPlayerId && !D.games.some(started) && injuryOf(dp.dayPlayerId, D.games.flatMap(g=>[g.away,g.home]))==="out") out.push(dp.dayPlayerName+" (günün oyuncusu)");
  return out;
}

/* ====================================================== playoff seri tahmini */
function seriesBox(g){
  const sr=g.series; if(!sr) return "";
  const D=S.days[S.day], picks=D.series?.[sr.key]||{}, mine=picks[S.uid];
  const [a,b]=[g.away,g.home];
  const score=`${escA(a.abbr)} ${sr.wins[a.abbr]??0}–${sr.wins[b.abbr]??0} ${escA(b.abbr)}`;
  const openPick = !started(g) && (sr.wins[a.abbr]??0)+(sr.wins[b.abbr]??0)===0;
  const res = S.arch.scores.series?.[sr.key];
  let body;
  if(openPick){
    const d = S.seriesDraft?.[sr.key] || {w:mine?.winner, n:mine?.games};
    body = `<div class="sr-pick"><span class="sr-q">Seriyi kim, kaç maçta alır? Kazananı bilirsen +3, maç sayısını da bilirsen +2 daha.</span>
      <div class="sr-row">${[a,b].map(t=>`<button data-act="srw" data-g="${g.id}" data-v="${t.abbr}" aria-pressed="${d.w===t.abbr}"><img src="${t.logo}" alt="">${escA(t.abbr)}</button>`).join("")}</div>
      <div class="sr-row">${[4,5,6,7].map(n=>`<button data-act="srn" data-g="${g.id}" data-v="${n}" aria-pressed="${+d.n===n}">${n} maç</button>`).join("")}</div>
      <button class="btn" data-act="srsave" data-g="${g.id}" ${d.w&&d.n&&!(mine&&mine.winner===d.w&&mine.games===+d.n)?"":"disabled"}>${mine&&mine.winner===d.w&&mine.games===+d.n?"✓ Kaydedildi":"Seri tahminini kaydet"}</button></div>`;
  } else {
    body = `<div class="sr-list">${S.order.map(u=>{ const p=picks[u]; const r=res?.row?.[u];
      return `<span><b style="color:${col(u)}">${esc(pname(u))}</b> ${p?`${escA(p.winner)}, ${p.games} maçta`:'<span class="muted">tahmin yapmadı</span>'}${r?` <span class="${r.pts>0?"ok":"no"}">${r.pts>0?"+"+r.pts:"0"}</span>`:""}</span>`; }).join("")}</div>`;
  }
  return `<div class="series"><div class="sr-h"><span>Playoff serisi</span><b>${score}</b>${res?`<small>${escA(res.winner)} ${res.games} maçta kazandı</small>`:""}</div>${body}</div>`;
}
async function saveSeries(g){
  const sr=g.series, d=S.seriesDraft?.[sr.key]; if(!d?.w || !d?.n) return;
  const D=S.days[S.day], prev=D.series?.[sr.key]?.[S.uid];
  const data={uid:S.uid, key:sr.key, winner:d.w, games:+d.n, start: prev?.start || Timestamp.fromDate(g.lock), updatedAt:serverTimestamp()};
  try{ await setDoc(doc(S.db,"series",`${sr.key}_${S.uid}`), data); (D.series[sr.key] ||= {})[S.uid]=data; toast(pick(["Seri tahminin kaydedildi.","Seri tahminin alındı.","Kaydedildi, seri başlasın."])); }
  catch(e){ toast("Kaydedilemedi, seri başlamış olabilir."); }
  renderGames();
}

/* ====================================================== hızlı tahmin */
// Bütün açık maçlar tek ekranda. Takım seçince fark (ESPN olasılığına göre) ve skorer (takımın sayı lideri) önerisi dolar.
// Fark kaydırıcısı: 1-40 (40 = 40 ve üstü)
function marginCtl(g, d, ctx){
  const v = /^\d+$/.test(d.margin||"") ? +d.margin : null;
  return `<div class="mslide ${v==null?"ms-none":""}"><input type="range" min="1" max="${MARGIN_MAX}" step="1" value="${v??8}" data-ms="${g.id}" data-ctx="${ctx}" aria-label="Fark">
    <output>${v==null?"Kaydır":v>=MARGIN_MAX?`${MARGIN_MAX}+ sayı`:`${v} sayı`}</output></div><small class="ms-hint">Gerçek farka ${MARGIN_TOL} sayı ya da daha yakınsan +1</small>`;
}
document.addEventListener("input", e=>{ const r=e.target.closest?.("[data-ms]"); if(!r) return; const v=+r.value; const o=r.parentElement.querySelector("output"); if(o) o.textContent = v>=MARGIN_MAX?`${MARGIN_MAX}+ sayı`:`${v} sayı`; r.parentElement.classList.remove("ms-none"); });
document.addEventListener("change", e=>{ const r=e.target.closest?.("[data-ms]"); if(!r) return; const D=S.days[S.day]; const g=D?.games.find(x=>x.id===r.dataset.ms); if(!g) return;
  if(started(g)){ toast(lockedMsg(g)); return; } const d=draftFor(g); d.margin=String(r.value); d.autoM=false;
  if(r.dataset.ctx==="sw") paintSwipe(); else if(r.dataset.ctx==="qk") paintQuick(); else renderGames(); });
function suggestMargin(g, abbr){
  const pr=S.sums[g.id]?.data?.predictor; const side = abbr===g.home.abbr ? pr?.homeTeam : pr?.awayTeam;
  const p = side?.gameProjection!=null ? +side.gameProjection : null;
  if(isRules2(g)) return String(p==null||p<55 ? 5 : p<62 ? 7 : p<70 ? 10 : p<80 ? 14 : 19);
  if(p==null || p<55) return "1-5";
  return p<68 ? "6-10" : p<80 ? "11-15" : "16+";
}
function teamTop(g, abbr){
  const t = abbr===g.home.abbr ? g.home : g.away;
  return (S.rosters[t.id]||[]).filter(p=>!S.inj?.[p.id]?.o).map(p=>({...p, ppg:ppg(p.id)})).sort((a,b)=>(b.ppg??-1)-(a.ppg??-1)).slice(0,8);
}
async function openQuick(){
  const D=S.days[S.day], games=D.games.filter(g=>!started(g));
  if(!games.length) return toast("Açık maç kalmadı.");
  openSheet(`<h3 id="shTitle">Hızlı tahmin</h3><p class="muted">Kadrolar yükleniyor…</p>`);
  await Promise.allSettled([...games.flatMap(g=>[g.away,g.home]).map(t=>loadRoster(t)), ...games.filter(g=>!S.sums[g.id]).map(g=>loadSummary(g))]);
  paintQuick();
}
function paintQuick(){
  const D=S.days[S.day], games=D.games.filter(g=>!started(g)); const box=$("#shBody"); if(!box) return;
  const rows=games.map(g=>{
    const d=draftFor(g), sv=D.picks[g.id]?.[S.uid];
    const same = sv && sv.winner===d.winner && sv.margin===d.margin && sv.scorerId===d.scorerId;
    const team = t => `<button class="qk-t ${d.winner===t.abbr?"on":""}" style="--tc:${tcol(t.abbr)}" data-qw="${t.abbr}" data-g="${g.id}"><img src="${t.logo}" alt="">${escA(t.abbr)}${oddsTag(g,t.abbr)}</button>`;
    const opts = d.winner ? teamTop(g,d.winner) : [];
    const sel = d.winner ? `<select class="qk-s" data-qs="${g.id}">${d.scorerId && !opts.some(o=>o.id===d.scorerId) ? `<option value="${d.scorerId}" selected>${esc(d.scorerName)}</option>` : ""}${opts.map(o=>`<option value="${o.id}" ${o.id===d.scorerId?"selected":""}>${esc(o.name)}${o.ppg!=null?` · ${o.ppg.toFixed(1)}`:""}</option>`).join("")}</select>` : `<span class="muted qk-hint">Önce kazananı seç</span>`;
    return `<div class="qk ${same?"saved":d.winner?"dirty":""}"><div class="qk-h"><span>${timeTR(g.start)}</span><span>${same?'<span class="ok">✓ Kaydedildi</span>':d.winner&&d.margin&&d.scorerId?'<span class="need">Kaydedilmedi</span>':""}</span></div>
      <div class="qk-teams">${team(g.away)}<span class="qk-at">@</span>${team(g.home)}</div>
      ${d.winner?(isRules2(g) ? marginCtl(g,d,"qk") : `<div class="qk-m">${marginsFor(g).map(m=>`<button data-qm="${m}" data-g="${g.id}" aria-pressed="${d.margin===m}">${m}</button>`).join("")}</div>`):""}${sel}</div>`;
  }).join("");
  const ready=games.filter(g=>{ const d=draftFor(g), sv=D.picks[g.id]?.[S.uid]; return d.winner&&d.margin&&d.scorerId && !(sv && sv.winner===d.winner && sv.margin===d.margin && sv.scorerId===d.scorerId); }).length;
  box.innerHTML=`<h3 id="shTitle">Hızlı tahmin</h3><p class="muted">Kazananı seç; fark ${IS_EL?"kazanma şansına":"ESPN olasılığına"} göre, skorer takımın sayı liderine göre önerilir. İstersen değiştir, sonra hepsini birden kaydet.</p>
    <div class="qk-list">${rows}</div>
    <div class="qk-bar"><button class="btn-primary" id="qkSave" ${ready?"":"disabled"}>${ready?`${ready} tahmini kaydet`:"Kaydedilecek değişiklik yok"}</button></div>`;
  box.onclick=e=>{
    const w=e.target.closest("[data-qw]"), m=e.target.closest("[data-qm]");
    if(w){ const g=D.games.find(x=>x.id===w.dataset.g), d=draftFor(g); if(started(g)) return;
      const changed=d.winner!==w.dataset.qw; d.winner=w.dataset.qw;
      if(!d.margin || d.autoM){ d.margin=suggestMargin(g,d.winner); d.autoM=true; }
      if(!d.scorerId || (d.autoS && changed)){ const top=teamTop(g,d.winner)[0]; if(top){ d.scorerId=top.id; d.scorerName=top.name; d.autoS=true; } }
      return paintQuick(); }
    if(m){ const g=D.games.find(x=>x.id===m.dataset.g), d=draftFor(g); d.margin=m.dataset.qm; d.autoM=false; return paintQuick(); }
  };
  box.onchange=e=>{ const s=e.target.closest("[data-qs]"); if(!s) return; const g=D.games.find(x=>x.id===s.dataset.qs), d=draftFor(g);
    d.scorerId=s.value; d.scorerName=s.options[s.selectedIndex].text.split(" · ")[0]; d.autoS=false; paintQuick(); };
  $("#qkSave").onclick=async()=>{
    $("#qkSave").disabled=true; $("#qkSave").textContent="Kaydediliyor…";
    let n=0;
    for(const g of games){ const d=draftFor(g), sv=D.picks[g.id]?.[S.uid];
      if(!(d.winner&&d.margin&&d.scorerId) || (sv && sv.winner===d.winner && sv.margin===d.margin && sv.scorerId===d.scorerId)) continue;
      await savePick(g, {quiet:true}); if(!d.err) n++; }
    toast(n ? pick([`${n} tahmin kaydedildi.`,`Tamamdır, ${n} tahmin kaydedildi.`,`${n} maçın tahmini hazır.`]) : "Kaydedilemedi, tekrar dene."); paintQuick(); renderStatus();
  };
}

/* ====================================================== Günün tahminleri */
function lockLeft(g){
  const ms = g.lock.getTime() - Date.now();
  if(ms<=0) return "Kilitlendi";
  const h=Math.floor(ms/36e5), m=Math.floor(ms%36e5/6e4);
  const why = g.perGame ? "maçtan 10 dk önce" : "gecenin ilk maçıyla";
  if(h>=12) return `${timeTR(g.lock)}'de, ${why} kilitlenir`;
  return `Kilide ${h?h+" sa ":""}${m} dk var · ${timeTR(g.lock)}'de, ${why} kilitlenir`;
}
function renderDayView(){
  const D = S.days[S.day]; const box=$("#dayView"); if(!box) return;
  if(!D){ box.innerHTML=`<div class="note">Yükleniyor.</div>`; return; }
  if(!D.games.length){ box.innerHTML=""; return; }
  const u = S.order.includes(S.viewFor) ? S.viewFor : S.uid;
  const prog = D.progress[u] || new Set();
  const count = D.games.filter(g => D.picks[g.id]?.[u] || prog.has(g.id)).length;
  const daily = D.daily[u];
  const firstLocked = D.games.some(started);
  let dp;
  if(u===S.uid || firstLocked) dp = daily?.dayPlayerName ? `Günün oyuncusu: <b>${esc(daily.dayPlayerName)}</b>` : "Günün oyuncusu seçilmedi";
  else dp = "Günün oyuncusu ilk maçla birlikte görünecek";
  let html = `<div class="chips" id="dvSel">${S.order.map(x=>`<button class="chip" data-v="${x}" aria-pressed="${x===u}">${esc(pname(x))}</button>`).join("")}</div>
    <div class="dv-top"><div class="dv-head"><span><b style="color:${col(u)}">${esc(pname(u))}</b> · ${count}/${D.games.length} maç girildi</span><span class="muted">${dp}</span></div>
    <div class="dv-nav"><button type="button" data-dvn="-1" aria-label="Önceki oyuncu">‹</button><small>${S.order.indexOf(u)+1}/${S.order.length}</small><button type="button" data-dvn="1" aria-label="Sonraki oyuncu">›</button></div></div><div class="dv-list">`;
  for(const g of D.games){
    const p = D.picks[g.id]?.[u];
    const conf = daily?.confGame===g.id;
    const st = g.state==="in" ? `<span class="badge-live">Canlı</span> ${g.away.score??0}–${g.home.score??0}` : g.state==="post" ? `Bitti ${g.away.score}–${g.home.score}` : timeTR(g.start);
    let body;
    if(p && (u===S.uid || started(g))){
      const t = p.winner===g.home.abbr ? g.home : g.away;
      const r = scorePick(g, p, conf);
      const pts = (g.state==="post"||g.state==="in") ? `<span class="p" style="color:${r.pts>0?"var(--win)":r.pts<0?"var(--lose)":"var(--muted)"}">${r.pts>0?"+":""}${r.pts}</span>` : "";
      body = `<div class="dv-pick"><img src="${t.logo||""}" alt=""><div><div class="w">${esc(t.name)} ${conf?'<span class="star">★</span>':""}</div><div class="m">${p.margin} fark · ${esc(p.scorerName)}</div></div>${pts}</div>`;
    } else if(u!==S.uid && !started(g)){
      body = `<div class="dv-hidden">${prog.has(g.id)?"<b>✓ Tahmin yaptı</b> · ":"Henüz tahmin yapmadı · "}seçimler ${timeTR(g.lock)}'de açılacak</div>`;
    } else {
      body = `<div class="dv-hidden">${started(g)?"Tahmin girilmedi":"Henüz kaydedilmedi"}</div>`;
    }
    html += `<div class="dv" style="--pc:${col(u)}"><div class="dv-top"><img src="${g.away.logo||""}" alt="">${esc(g.away.name)} @ <img src="${g.home.logo||""}" alt="">${esc(g.home.name)}<span class="t">${st}</span></div>${body}</div>`;
  }
  // 1.30.7: isim şeridi yeniden çizilince en başa dönmesin; seçilen kişi görünür alana (ortaya) kaysın
  const prevSL = $("#dvSel")?.scrollLeft || 0;
  box.innerHTML = html + `</div>`;
  const sel = $("#dvSel"); sel.scrollLeft = prevSL;
  const on = sel.querySelector('[aria-pressed="true"]');
  if(on && S.dvJump){ S.dvJump=false;
    const l = on.getBoundingClientRect().left - sel.getBoundingClientRect().left + sel.scrollLeft, w = on.offsetWidth;
    if(l < sel.scrollLeft+8 || l+w > sel.scrollLeft+sel.clientWidth-8) sel.scrollTo({left: Math.max(0, l-(sel.clientWidth-w)/2), behavior:"smooth"}); }
  const go = v => { S.viewFor=v; S.dvJump=true; renderDayView(); };
  sel.onclick = e => { const c=e.target.closest(".chip"); if(!c) return; go(c.dataset.v); };
  box.querySelectorAll("[data-dvn]").forEach(b => b.onclick = () => { const i=S.order.indexOf(u), n=S.order.length; go(S.order[(i + +b.dataset.dvn + n) % n]); });
  // listede sağa/sola kaydırınca önceki/sonraki oyuncu
  const lst = box.querySelector(".dv-list");
  if(lst){ let x0=null, y0=0;
    lst.addEventListener("touchstart", e => { x0=e.touches[0].clientX; y0=e.touches[0].clientY; }, {passive:true});
    lst.addEventListener("touchend", e => { if(x0==null) return; const dx=e.changedTouches[0].clientX-x0, dy=e.changedTouches[0].clientY-y0; x0=null;
      if(Math.abs(dx)>70 && Math.abs(dy)<40){ const i=S.order.indexOf(u), n=S.order.length; go(S.order[(i + (dx<0?1:-1) + n) % n]); } }, {passive:true}); }
}
$("#subSel").addEventListener("click", e => {
  const b=e.target.closest("button"); if(!b) return; S.sub=b.dataset.v;
  $$("#subSel button").forEach(x=>x.setAttribute("aria-pressed", x===b));
  $("#subMaclar").classList.toggle("hide", S.sub!=="maclar");
  $("#subTahminler").classList.toggle("hide", S.sub!=="tahminler"); renderAlert();
  render();
});

/* ====================================================== oyuncu seçici */
async function openPlayerPicker({mode, g}){
  const D = S.days[S.day];
  const games = mode==="game" ? [g] : D.games.filter(x=>!started(x));
  openSheet(`<h3 id="shTitle">${mode==="game"?"Maçın en skoreri":"Günün oyuncusu"}</h3><p class="muted">Yükleniyor…</p>`);
  let list = [];
  try{
    const teams = games.flatMap(x=>[x.away, x.home]);
    const rs = await Promise.all(teams.map(t=>loadRoster(t).catch(()=>[])));
    list = rs.flat();
  }catch(e){}
  list.forEach(p => p.ppg = ppg(p.id));
  list.sort((a,b)=>(b.ppg??-1)-(a.ppg??-1) || a.name.localeCompare(b.name));
  const cur = mode==="game" ? draftFor(g).scorerId : D.daily[S.uid]?.dayPlayerId;
  const teamsChips = mode==="game" ? `<div class="chips" id="tmF"><button class="chip" data-v="" aria-pressed="true">Hepsi</button><button class="chip" data-v="${g.away.abbr}" aria-pressed="false">${esc(g.away.name)}</button><button class="chip" data-v="${g.home.abbr}" aria-pressed="false">${esc(g.home.name)}</button></div>` : "";
  const injTxt = id => injBadge(id);
  const row = p => `<button class="plr" data-id="${p.id}" data-name="${esc(p.name)}" data-team="${p.team}" aria-pressed="${p.id===cur}">
    <img src="${p.img}" alt="" loading="lazy"><span class="pi"><b>${esc(p.name)}${injTxt(p.id)}</b><small>${p.team} · ${p.pos}${p.jersey?" · #"+p.jersey:""}</small></span>
    <span class="ppg">${p.ppg!=null?p.ppg.toFixed(1):"–"}<small>sayı ort.</small></span></button>`;
  if(BETA.on) await new Promise(r=>{ betaPickerUI(list, mode, g, cur, r); });
  else {
  $("#shBody").innerHTML = `<h3 id="shTitle">${mode==="game"?"Maçın en skoreri":"Günün oyuncusu"}</h3>${teamsChips}
    <input class="search" id="plSearch" placeholder="Oyuncu ara" autocomplete="off"><div id="plList">${list.length?list.map(row).join(""):'<p class="muted">Kadro alınamadı.</p>'}</div>`;
  let tf="";
  const filter = () => { const q=slug($("#plSearch").value); $$("#plList .plr").forEach(el=>{ el.classList.toggle("hide", (tf && el.dataset.team!==tf) || (q && !slug(el.dataset.name).includes(q))); }); };
  $("#plSearch").oninput = filter;
  $("#tmF")?.addEventListener("click", e=>{ const c=e.target.closest(".chip"); if(!c) return; tf=c.dataset.v; $$("#tmF .chip").forEach(x=>x.setAttribute("aria-pressed", x===c)); filter(); });
  }
  $("#plList").onclick = e => {
    const b = e.target.closest(".plr"); if(!b) return;
    closeSheet();
    if(mode!=="game") S.swipeReturn=false;
    if(mode==="game"){
      if(started(g)) return toast(lockedMsg(g));
      const d=draftFor(g); d.scorerId=b.dataset.id; d.scorerName=b.dataset.name; d.err=null; renderGames(); if(YE() && BETA.on && !BETA.deck){ if(d.winner&&d.margin) ySave(g); else betaTonight(); }
      if(S.swipeReturn){ S.swipeReturn=false; openSheet(`<div id="swipe" class="swipe"></div>`); paintSwipe(); }
    } else {
      if(D.games.some(started)) return toast("Günün oyuncusu kilitlendi (gecenin ilk maçından 10 dk önce).");
      saveDaily({dayPlayerId:b.dataset.id, dayPlayerName:b.dataset.name});
    }
  };
}

/* ====================================================== maç önü ve kutu skoru */
// 1.29.0: takım fikstürü (ESPN takvimi, 10 dk önbellek) ve yorgunluk durumu
async function teamSched(abbr, id){
  id = id || ALLP?.teams.find(x=>x.a===abbr)?.id; if(!id) return [];
  const c=S.sched[id]; if(c && Date.now()-c.at<10*60e3) return c.evs;
  const sch=await espn(`/teams/${id}/schedule`);
  const evs=(sch?.events||[]).filter(e=>e.seasonType?.type!==1 && e.season?.type!==1);
  S.sched[id]={at:Date.now(), data:sch, evs}; return evs;
}
const usDay = d => ymd(new Date(new Date(d).getTime()-8*36e5));
const dayDiff = (a,b) => Math.round((Date.UTC(+b.slice(0,4),+b.slice(4,6)-1,+b.slice(6))-Date.UTC(+a.slice(0,4),+a.slice(4,6)-1,+a.slice(6)))/864e5);
function fatigueOf(evs, abbr, g){
  const today=usDay(g.start), list=evs.map(e=>{ const c=e.competitions[0]; const me=c.competitors.find(x=>x.team?.abbreviation===abbr); return {d:usDay(e.date), home:me?.homeAway==="home", id:String(e.id)}; }).sort((a,b)=>a.d.localeCompare(b.d));
  const i=list.findIndex(x=>x.id===String(g.id) || x.d===today); if(i<0) return [];
  const out=[], prev=list[i-1], next=list[i+1];
  if(prev){ const r=dayDiff(prev.d,today); out.push(r===1?{t:"Dün gece de oynadı (arka arkaya maç)",bad:1}:{t:`${r-1} gün dinlendi`,good:r>=3}); }
  else out.push({t:"Sezonun ilk maçı"});
  const n4=list.filter(x=>x.d<=today && dayDiff(x.d,today)<=3).length; if(n4>=3) out.push({t:`Son 4 gecede ${n4}. maçı`,bad:1});
  let k=0; for(let j=i;j>=0 && list[j].home===list[i].home;j--) k++;
  if(k>=3) out.push({t:list[i].home?`Üst üste ${k}. iç saha maçı`:`Deplasman serisinin ${k}. maçı`,bad:!list[i].home && k>=4, good:list[i].home});
  if(next && dayDiff(today,next.d)===1) out.push({t:"Yarın gece de maçı var"});
  return out;
}
function fixtureHTML(evs, abbr){
  if(!evs.length) return emptyBox("ball","Takvime şu an ulaşılamıyor.");
  const rows=evs.map(e=>{ const c=e.competitions[0], me=c.competitors.find(x=>x.team?.abbreviation===abbr), op=c.competitors.find(x=>x!==me), done=c.status?.type?.completed;
    const sv=v=>v?.displayValue ?? v ?? ""; const d=new Date(e.date), oa=op?.team?.abbreviation||"";
    return {done, k:usDay(e.date), m:ymd(new Date(d.getTime()+3*36e5)).slice(0,6), html:`<div class="fx-r ${done?(me?.winner?"W":"L"):"up"}" data-k="${usDay(e.date)}" data-fxg="${escA(e.id)}" role="button" tabindex="0" title="${done?"Maçın istatistikleri":"Maç önü"}"><span class="fx-d">${d.toLocaleDateString(LOC,{day:"numeric",month:"short",timeZone:TZ})}<small>${d.toLocaleDateString(LOC,{weekday:"short",timeZone:TZ})}</small></span><span class="fx-o"><em>${me?.homeAway==="home"?"vs":"@"}</em><img src="${LOGO_SMALL(oa)}" alt="" loading="lazy"><b>${esc(op?.team?.shortDisplayName||oa)}</b></span>${done?`<span class="fx-s"><i>${me?.winner?"G":"M"}</i>${sv(me?.score)}–${sv(op?.score)}</span>`:`<span class="fx-s up">${d.toLocaleTimeString(LOC,{hour:"2-digit",minute:"2-digit",timeZone:TZ})}</span>`}</div>`}; });
  const nd=rows.filter(r=>r.done), w=nd.filter(r=>/fx-r W/.test(r.html)).length;
  let h="", lastM=""; for(const r of rows){ if(r.m!==lastM){ lastM=r.m; h+=`<div class="fx-m">${MONTHS_TR[+r.m.slice(4)-1]} ${r.m.slice(0,4)}</div>`; } h+=r.html; }
  return `<div class="fx-head"><div class="seg2 fx-f"><button data-fx="all" aria-pressed="true">Tümü (${rows.length})</button><button data-fx="done" aria-pressed="false">Oynanan (${nd.length})</button><button data-fx="up" aria-pressed="false">Kalan (${rows.length-nd.length})</button></div><small class="muted">${w}-${nd.length-w} · saatler TR</small></div><div class="fx-list">${h}</div>`;
}
function bindFixture(root, abbr){
  const list=root.querySelector(".fx-list"); if(!list) return;
  // 1.53.0: fikstürde bir maça dokununca: oynanmışsa box score ve istatistikler, oynanmamışsa maç önü. Sayfa bir pencerenin içindeyse geri dönüş düğmesi eklenir.
  const go=async r=>{ const k=r.dataset.k, id=r.dataset.fxg; if(!k||!id) return; r.classList.add("busy");
    try{ await openGameRef(k, id, backFrom(root)); } finally { r.classList.remove("busy"); } };
  list.addEventListener("click", e=>{ const r=e.target.closest(".fx-r[data-fxg]"); if(r){ e.stopPropagation(); go(r); } });
  list.addEventListener("keydown", e=>{ if(e.key!=="Enter") return; const r=e.target.closest(".fx-r[data-fxg]"); if(r) go(r); });
  const first=list.querySelector(".fx-r.up"); if(first){ first.classList.add("next"); setTimeout(()=>{ list.scrollTop=Math.max(0, first.offsetTop-list.offsetTop-90); }, 30); }
  root.querySelectorAll("[data-fx]").forEach(b=>b.onclick=e=>{ e.stopPropagation(); const v=b.dataset.fx; root.querySelectorAll("[data-fx]").forEach(x=>x.setAttribute("aria-pressed", x===b));
    list.querySelectorAll(".fx-r").forEach(r=>r.classList.toggle("hide", v==="done"?r.classList.contains("up"):v==="up"?!r.classList.contains("up"):false));
    list.querySelectorAll(".fx-m").forEach(m=>{ let n=m.nextElementSibling, any=false; while(n && !n.classList.contains("fx-m")){ if(!n.classList.contains("hide")) any=true; n=n.nextElementSibling; } m.classList.toggle("hide", !any); });
    if(v==="up") list.scrollTop=0; else if(v==="done") list.scrollTop=list.scrollHeight; });
}
async function openInfo(g){
  openSheet(`<h3 id="shTitle">${esc(g.away.name)} @ ${esc(g.home.name)}</h3><p class="muted">Yükleniyor…</p>`); setCtx("Maç önüne dön", ()=>openInfo(g));
  await loadInj().catch(()=>{});
  let s; try{ s = await loadSummary(g); }catch(e){ $("#shBody").innerHTML += `<div class="note">Maç öncesi bilgilere şu an ulaşılamıyor.</div>`; return; }
  const teamSec = side => {
    const t=g[side];
    const l5 = (s.lastFiveGames||[]).find(x=>x.team?.abbreviation===t.abbr)?.events||[];
    const inj = injOfTeam(t.abbr);
    const ld = (s.leaders||[]).find(x=>x.team?.abbreviation===t.abbr)?.leaders||[];
    const fat = FAT[side]||[];
    const top = Object.entries(S.pstats||{}).filter(([,p])=>p.t===t.abbr && p.gp).map(([id,p])=>({id,p,v:p.pts/p.gp})).sort((a,b)=>b.v-a.v).slice(0,6);
    const pg=(p,k)=>((p[k]||0)/p.gp).toFixed(1).replace(".",","), pc=(m,a)=>a?Math.round(m/a*100)+"%":"–";
    return `<div class="box"><h4 style="margin:0 0 8px;display:flex;gap:8px;align-items:center"><img src="${t.logo}" alt="" width="26" height="26">${esc(t.name)} <small class="muted">${t.rec}</small><button class="linkish" data-tp="${t.abbr}" style="margin-left:auto;font-size:13px">Takım sayfası ›</button></h4>
      ${fat.length?`<div class="fat">${fat.map(f=>`<span class="${f.bad?"bad":f.good?"good":""}">${esc(f.t)}</span>`).join("")}</div>`:""}
      <div class="row-lbl">Son 5 maç</div>${l5.length?`<div class="l5x">${l5.map(e=>{ const op=e.opponent?.abbreviation||""; const sc=String(e.score||"").replace(/\s/g,""); const w=e.gameResult==="W";
        return `<div class="l5r ${w?"W":"L"}" ${e.id&&e.gameDate?`data-og="${usDay(e.gameDate)}|${escA(e.id)}" role="button" tabindex="0" title="Maçın istatistikleri"`:""}><span class="l5b">${w?"G":"M"}</span><span class="l5o">${e.atVs==="@"?"@":"vs"} ${op?`<img src="${LOGO_SMALL(op)}" alt="" width="16" height="16">`:""}${escA(op)}</span><b class="l5s">${esc(sc)}</b>${e.gameDate?`<small>${new Date(e.gameDate).toLocaleDateString(LOC,{day:"numeric",month:"short",timeZone:TZ})}</small>`:""}</div>`; }).join("")}</div>`:'<div class="muted">–</div>'}
      <div class="row-lbl">Öne çıkan oyuncular (bu sezon, maç başına)</div>${top.length?`<div style="overflow-x:auto"><table class="bx tp-t"><thead><tr><th>Oyuncu</th><th>M</th><th>SAY</th><th>RİB</th><th>AST</th><th>SA%</th><th>3S%</th></tr></thead><tbody>${top.map(({id,p})=>`<tr data-ath="${id}"><td>${esc(surname(p.n))}${S.inj?.[id]?` ${injBadge(id)}`:""}</td><td>${p.gp}</td><td><b>${pg(p,"pts")}</b></td><td>${pg(p,"reb")}</td><td>${pg(p,"ast")}</td><td>${pc(p.fgm,p.fga)}</td><td>${pc(p.tpm,p.tpa)}</td></tr>`).join("")}</tbody></table></div>`:'<div class="muted">–</div>'}
      ${IS_EL?"":`<div class="row-lbl">Sakatlar</div>`}<div style="font-size:14px${IS_EL?";display:none":""}">${inj.length?inj.map(i=>{ const st=S.pstats?.[i.id]; const f=v=>(v/st.gp).toFixed(1);
        return `<div class="injr" data-ath="${escA(i.id)}" role="button" tabindex="0"><div>${esc(i.n)} <span class="inj ${i.o?"":"q"}">${i.s}</span></div><div class="inj-st">${st?.gp?`<b>${f(st.pts)}</b> sayı · <b>${f(st.reb)}</b> rib. · <b>${f(st.ast)}</b> ast.<span class="inj-mn" data-injmn="${i.id}"></span> <span class="muted">(${st.gp} maç)</span>`:`<span class="muted">Bu sezon henüz oynamadı</span>`}</div>${i.c?`<small class="inj-c">${esc(i.c)}</small>`:""}</div>`; }).join(""):'<span class="muted">Sakat oyuncu yok</span>'}</div></div>`;
  };
  const FAT={}; await Promise.all(["away","home"].map(async sd=>{ try{ await allPlayers().catch(()=>{}); FAT[sd]=fatigueOf(await teamSched(g[sd].abbr, g[sd].id), g[sd].abbr, g); }catch(e){} }));
  const pr = s.predictor; let pred="";
  if(pr?.homeTeam?.gameProjection){
    const h=+pr.homeTeam.gameProjection, a=+pr.awayTeam.gameProjection;
    pred = `<div class="box"><div class="row-lbl" style="margin-top:0">${PSRC} kazanma olasılığı</div><div class="pred"><i style="width:${a}%;background:var(--p0)"></i><i style="width:${h}%;background:var(--p1)"></i></div>
      <div style="display:flex;justify-content:space-between;font-weight:700;font-size:14px"><span>${esc(g.away.name)} %${a.toFixed(0)}</span><span>${esc(g.home.name)} %${h.toFixed(0)}</span></div></div>`;
  }
  const ss=(s.seasonseries||[])[0], ssDone=(ss?.events||[]).filter(e=>e.statusType?.completed || e.status==="post");
  const series = ss ? `<div class="box"><div class="row-lbl" style="margin-top:0">Bu sezon aralarındaki maçlar <span class="muted">· sezonda ${ss.totalCompetitions||"?"} kez karşılaşıyorlar</span></div>${ssDone.length?"":`<div class="muted" style="font-size:14px">Bu sezon henüz karşılaşmadılar; bu ilk maçları.</div>`}${ssDone.map(e=>{ const c=e.competitors||[]; const h=c.find(x=>x.homeAway==="home"), a=c.find(x=>x.homeAway==="away");
      return `<div class="ss-row" ${e.id&&e.date?`data-og="${usDay(e.date)}|${escA(e.id)}" role="button" tabindex="0" title="Maçın istatistikleri"`:""}><small>${e.date?dayNice(ymd(new Date(new Date(e.date).getTime()-8*36e5)),{day:"numeric",month:"short"}):""}</small><span>${escA(a?.team?.abbreviation||"")} <b>${a?.score??""}</b> – <b>${h?.score??""}</b> ${escA(h?.team?.abbreviation||"")}</span></div>`; }).join("")}${ssDone.length&&ss.summary?`<div class="muted" style="font-size:13px;margin-top:4px">${esc(ss.summary.replace(/leads series/i,"seride önde").replace(/series tied/i,"seri berabere"))}</div>`:""}</div>` : "";
  await nbaStandings().catch(()=>null);
  const stE=a=>(S.standings||[]).flatMap(c=>c.entries).find(e=>e.team.abbreviation===a);
  const avg=(a,k)=>{ const e=stE(a); const v=e&&+stOf(e,k); return v?v.toFixed(1):"–"; };
  const BS=Object.fromEntries((s.boxscore?.teams||[]).map(t=>[t.team?.abbreviation, Object.fromEntries((t.statistics||[]).map(x=>[x.name, x.displayValue]))]));
  const allE=(S.standings||[]).flatMap(c=>c.entries);
  const rankOf=(a,k,desc=true)=>{ const e=stE(a); if(!e) return ""; const m=+stOf(e,k); return 1+allE.filter(x=> desc ? +stOf(x,k)>m : +stOf(x,k)<m).length; };
  const l5avg=a=>{ const ev=(s.lastFiveGames||[]).find(x=>x.team?.abbreviation===a)?.events||[]; if(!ev.length) return null; let f=0,ag=0;
    for(const e of ev){ const [x,y]=String(e.score||"").split("-").map(Number); const hi=Math.max(x,y), lo=Math.min(x,y); if(e.gameResult==="W"){ f+=hi; ag+=lo; } else { f+=lo; ag+=hi; } } return {f:f/ev.length, a:ag/ev.length}; };
  const L5={a:l5avg(g.away.abbr), h:l5avg(g.home.abbr)};
  const num=(a,k)=>{ const v=BS[a]?.[k] ?? (stE(a)?stOf(stE(a),k):""); return v===""||v==null?null:+v; };
  const net=a=>{ const f=num(a,"avgPoints")??num(a,"avgPointsFor"), ag=num(a,"avgPointsAgainst"); return f!=null&&ag!=null?f-ag:null; };
  const ROWS=[["Attığı sayı",a=>num(a,"avgPoints")??num(a,"avgPointsFor"),1,1,a=>rankOf(a,"avgPointsFor")],["Yediği sayı",a=>num(a,"avgPointsAgainst"),0,1,a=>rankOf(a,"avgPointsAgainst",false)],
    ["Sayı averajı",net,1,1],["Son 5 maçta attığı",a=>L5[a===g.away.abbr?"a":"h"]?.f??null,1,1],["Son 5 maçta yediği",a=>L5[a===g.away.abbr?"a":"h"]?.a??null,0,1],
    ["Saha içi %",a=>num(a,"fieldGoalPct"),1,0],["Üçlük %",a=>num(a,"threePointFieldGoalPct"),1,0],["Ribaund",a=>num(a,"avgRebounds"),1,1],["Asist",a=>num(a,"avgAssists"),1,1],
    ["Top çalma",a=>num(a,"avgSteals"),1,1],["Blok",a=>num(a,"avgBlocks"),1,1],["Top kaybı",a=>num(a,"avgTotalTurnovers"),0,1]];
  const A=g.away.abbr, H=g.home.abbr;
  const bar=([l,f,hi,dec,rk])=>{ const x=f(A), y=f(H); if(x==null&&y==null) return "";
    const fm=v=>v==null?"–":(l==="Sayı averajı"&&v>0?"+":"")+(dec?v.toFixed(1):Math.round(v)+"%");
    const bx=x==null||y==null||x===y?0:((hi?x>y:x<y)?1:-1);
    const mx=Math.max(Math.abs(x??0),Math.abs(y??0))||1, wa=x==null?0:Math.abs(x)/mx*100, wh=y==null?0:Math.abs(y)/mx*100;
    const r1=rk?.(A), r2=rk?.(H);
    return `<div class="cb-r"><span class="cb-v ${bx>0?"win":""}">${fm(x)}${r1?`<small>${r1}.</small>`:""}</span><div class="cb-m"><small>${l}</small><div class="cb-b"><span class="l"><i class="${bx<0?"lo":""}" style="width:${wa}%"></i></span><span class="r"><i class="${bx>0?"lo":""}" style="width:${wh}%"></i></span></div></div><span class="cb-v r ${bx<0?"win":""}">${r2?`<small>${r2}.</small>`:""}${fm(y)}</span></div>`; };
  const txt=(l,x,y)=>`<div class="cb-r t"><span class="cb-v">${esc(x||"–")}</span><div class="cb-m"><small>${l}</small></div><span class="cb-v r">${esc(y||"–")}</span></div>`;
  const eA=stE(A), eH=stE(H);
  const comp = (eA||BS[A]) ? `<div class="box"><div class="row-lbl" style="margin-top:0">Takımlar yan yana <span class="muted">· bu sezon, maç başına · kalın yazan o istatistikte daha iyi olan · küçük sayı: ligdeki sırası</span></div>
    <div class="cb-h"><span><img src="${LOGO_SMALL(A)}" alt="">${escA(A)}<i class="cb-dot" style="background:var(--p0)"></i></span><span><i class="cb-dot" style="background:var(--p1)"></i>${escA(H)}<img src="${LOGO_SMALL(H)}" alt=""></span></div>
    ${txt("Galibiyet-mağlubiyet", eA&&wlOf(eA), eH&&wlOf(eH))}${txt("Bu maçtaki sahada", eA&&("Deplasmanda "+(stOf(eA,"Road")||"–")), eH&&("Evinde "+(stOf(eH,"Home")||"–")))}
    ${txt("Son 10 maç", BS[A]?.["Last Ten Games"]||(eA&&stOf(eA,"Last Ten Games")), BS[H]?.["Last Ten Games"]||(eH&&stOf(eH,"Last Ten Games")))}${txt("Seri", streakTR(BS[A]?.streak||(eA&&stOf(eA,"streak"))), streakTR(BS[H]?.streak||(eH&&stOf(eH,"streak"))))}
    ${ROWS.map(bar).join("")}</div>` : "";
  if(BETA.on){
    // 1.40.1 beta: üstte ESPN şansı ve üç özet kutusu, altında takımlar yan yana ve iki takımın ayrıntısı
    const ph=pr?.homeTeam?.gameProjection!=null ? +pr.homeTeam.gameProjection : null, pa=ph!=null ? +pr.awayTeam.gameProjection : null;
    const hero=YE()?yPreHead(g,ph,PSRC):`<div class="bi-hero" style="--ca:${tcol(A)};--ch:${tcol(H)}"><div class="bi-ts">${bLogo(g.away,52)}<span class="bi-mid">${ph!=null?`<b class="tnum">%${pa.toFixed(0)} · %${ph.toFixed(0)}</b><small>${PSRC} kazanma şansı</small>`:`<b class="tnum">${timeTR(g.start)}</b><small>Maç saati</small>`}</span>${bLogo(g.home,52)}</div>
      <div class="bi-names"><b>${esc(g.away.name)}</b><small>${esc(g.away.rec||"")}</small><span></span><small>${esc(g.home.rec||"")}</small><b>${esc(g.home.name)}</b></div>
      ${ph!=null?`<div class="bi-bar"><i style="width:${pa}%"></i><i style="width:${ph}%"></i></div>`:""}</div>`;
    const lastG=ssDone[ssDone.length-1], lc=lastG?.competitors||[], lh=lc.find(x=>x.homeAway==="home"), la=lc.find(x=>x.homeAway==="away");
    const dog = ph==null ? null : (ph<pa ? g.home : g.away), dogP = dog ? Math.min(ph,pa) : 0, tr = dog ? tierOf(g, dog.abbr) : 1;
    const sumTR = ss?.summary ? ss.summary.replace(/leads series/i,"seride önde").replace(/series tied/i,"seri berabere") : "";
    const bx=`<div class="b-bx">
      <div><small>Son karşılaşma</small><b>${lastG?`${escA(la?.team?.abbreviation||"")} ${la?.score??""}–${lh?.score??""} ${escA(lh?.team?.abbreviation||"")}`:"İlk maçları"}</b><i>${lastG?.date?dayNice(ymd(new Date(new Date(lastG.date).getTime()-8*36e5)),{day:"numeric",month:"long"}):"bu sezon"}</i></div>
      <div><small>Bu sezon</small><b>${ssDone.length?esc(sumTR||`${ssDone.length} maç`):"0 maç"}</b><i>${ss?`${ss.totalCompetitions||"?"} maçın ${ssDone.length}'i oynandı`:"–"}</i></div>
      <div class="${tr>1?"warn":""}"><small>Sürpriz</small><b>${dog?`${escA(dog.abbr)} +${tr}`:"–"}</b><i>${dog?`kazanırsa · %${YE()?(ph<pa?Math.round(ph):100-Math.round(ph)):dogP.toFixed(0)}`:"şans yok"}</i></div></div>`;
    const pc = await preCmpHTML(g).catch(()=>"");
    $("#shBody").innerHTML = `<h3 id="shTitle">${esc(g.away.name)} @ ${esc(g.home.name)}</h3><p class="muted" style="margin-top:-6px">Maç önü · ${dayNice(usDay(g.start),{day:"numeric",month:"long"})} · ${timeTR(g.start)}${g.cup?" · NBA Kupası (2× puan)":""}</p>
      <div class="bi" ${YE()?yPairSt(g):""}>${hero}${bx}${series?`<div class="b-lb"><span>ARALARINDAKİ MAÇLAR</span><span></span></div>${series}`:""}${pc}${comp?`<div class="b-lb"><span>TAKIMLAR YAN YANA</span><span>maç başına · küçük sayı lig sırası</span></div>${comp}`:""}
      <div class="b-lb"><span>TAKIMLAR</span><span>form, oyuncular, sakatlar</span></div>${teamSec("away")}${teamSec("home")}</div>`;
    navBackBtn("g:"+g.id);
    return;
  }
  $("#shBody").innerHTML = `<h3 id="shTitle">${esc(g.away.name)} @ ${esc(g.home.name)}</h3><p class="muted" style="margin-top:-6px">${dayNice(usDay(g.start),{day:"numeric",month:"long"})} · ${timeTR(g.start)}${g.cup?" · NBA Kupası (2× puan)":""}</p>${pred}${series}${comp}${teamSec("away")}${teamSec("home")}`;
}
// 1.51.0: maç önü › iki takımın sezon istatistikleri lig sıralarıyla yan yana + iki takımın formu
async function preCmpHTML(g){
  const T=(await teamStatsAll()).t||{}, A=g.away.abbr, H=g.home.abbr, a=T[A], h=T[H];
  const all=Object.values(T), n=all.length;
  let rows="";
  if(a && h){
    const rk=(k,v,hi)=>1+all.filter(x=>x[k]!=null && (hi?x[k]>v:x[k]<v)).length;
    rows=TS_ROWS.filter(([k])=>a[k]!=null && h[k]!=null).map(([k,l,hi,dp,pc])=>{ const ra=rk(k,a[k],hi), rh=rk(k,h[k],hi), f=v=>(pc?"%":"")+v.toFixed(dp).replace(".",",");
      const cls=r=>r<=8?"good":r>n-8?"bad":"";
      return `<div class="pc-r"><span class="${ra<rh?"win":""}"><b class="tnum">${f(a[k])}</b><i class="${cls(ra)}">${ra}.</i></span><small>${l}</small><span class="r ${rh<ra?"win":""}"><i class="${cls(rh)}">${rh}.</i><b class="tnum">${f(h[k])}</b></span></div>`; }).join("");
  }
  const form=async t=>{ try{ return teamFormHTML(await teamSched(t.abbr, t.id), t.abbr); }catch(e){ return ""; } };
  const [fa, fh]=await Promise.all([form(g.away), form(g.home)]);
  if(!rows && !fa && !fh) return "";
  return `${rows?`<div class="b-lb"><span>SEZON KARŞILAŞTIRMASI</span><span>maç başına · lig sırası</span></div>
    <div class="b-gr pcmp"><div class="pc-h"><span>${bLogo(g.away,20)} ${escA(A)}</span><span>${escA(H)} ${bLogo(g.home,20)}</span></div>${rows}
    <p class="cl-hint">Kalın: o istatistikte daha iyi olan. Küçük sayı ligdeki sırası; yeşil ilk 8, kırmızı son 8. Her gün güncellenir.</p></div>`:""}
    ${fa||fh?`<div class="b-lb"><span>FORM</span><span>son maçların farkı</span></div><div class="b-gr pcmp">${fa?`<div class="pc-fh">${bLogo(g.away,18)} <b>${esc(g.away.name)}</b></div>${fa}`:""}${fh?`<div class="pc-fh">${bLogo(g.home,18)} <b>${esc(g.home.name)}</b></div>${fh}`:""}</div>`:""}`;
}
async function openBox(g){
  setCtx(`${g.away.abbr}–${g.home.abbr} maçına dön`, ()=>openBox(g));
  if(BETA.on) return betaBox(g).then(()=>setCtx(`${g.away.abbr}–${g.home.abbr} maçına dön`, ()=>openBox(g)));
  openSheet(`<h3 id="shTitle">${esc(g.away.name)} ${g.away.score??""} – ${g.home.score??""} ${esc(g.home.name)}</h3><p class="muted">Yükleniyor…</p>`);
  let s; try{ s = await loadSummary(g, g.state==="in"); }catch(e){ $("#shBody").innerHTML += `<div class="note">İstatistiklere şu an ulaşılamıyor.</div>`; return; }
  const bp = boxPlayers(s);
  const top = Math.max(0,...bp.map(p=>p.pts));
  const table = side => {
    const t=g[side], rows=bp.filter(p=>p.team===t.abbr).sort((a,b)=>b.pts-a.pts);
    return `<div class="box"><h4 style="margin:0 0 6px;display:flex;gap:8px;align-items:center"><img src="${t.logo}" alt="" width="24" height="24">${esc(t.name)} <span class="big" style="margin-left:auto">${t.score??""}</span></h4>
      <div style="overflow-x:auto"><table class="bx"><thead><tr><th>Oyuncu</th><th>DK</th><th>SAY</th><th>RİB</th><th>AST</th><th>SA</th><th>3S</th><th>SB</th><th>+/-</th></tr></thead><tbody>
      ${rows.map(p=>`<tr class="${p.pts===top?"top":""}" data-ath="${p.id}" data-athn="${esc(p.name)}"><td>${esc(p.name)}${p.starter?"":' <span class="muted">·</span>'}</td><td>${p.min}</td><td><b>${p.pts}</b></td><td>${p.reb}</td><td>${p.ast}</td><td>${p.fg}</td><td>${p.tp}</td><td>${p.ft}</td><td>${p.pm}</td></tr>`).join("")||'<tr><td colspan="9" class="muted">Maç başlayınca istatistikler burada görünecek</td></tr>'}
      </tbody></table></div></div>`;
  };
  $("#shBody").innerHTML = `<h3 id="shTitle">${esc(g.away.name)} ${g.away.score??""} – ${g.home.score??""} ${esc(g.home.name)}</h3><p class="muted" style="margin-top:-6px">${gameStatusTR(g)} · SA: isabet-deneme, 3S: üçlük, SB: serbest atış</p>${table("away")}${table("home")}`;
}
function openSheet(html){ S.sheetCount=(S.sheetCount||0)+1; if($("#sheet").classList.contains("hide")){ try{ history.pushState({sheet:1}, ""); }catch(e){} }
  S.sheetLocked=false; $("#shClose").classList.remove("hide");
  $("#shBody").innerHTML=html; $("#sheet").classList.remove("hide"); $$("#sheet, #sheet *").forEach(el=>{ if(el.scrollTop) el.scrollTop=0; }); document.body.style.overflow="hidden"; $("#shClose").focus(); }
// 1.54.0: pencereler arası gezinme. Her pencere açılınca "nasıl yeniden açılır" bilgisini bırakır (S.sheetCtx);
// pencere içindeki bir maça / oyuncuya / takıma gidilince yeni pencerenin başına "‹ geri" düğmesi konur (S.navBack).
function setCtx(label, fn){ S.sheetCtx={label, fn}; }
function backFrom(el){ return el?.closest?.("#sheet") && !$("#sheet").classList.contains("hide") && S.sheetCtx ? {label:S.sheetCtx.label, fn:S.sheetCtx.fn} : null; }
function navBackBtn(key){ const b=S.navBack; if(!b || b.key!==key || $("#navBack")) return;
  $("#shBody")?.insertAdjacentHTML("afterbegin", `<button type="button" id="navBack" class="linkish fx-back">‹ ${esc(b.label)}</button>`);
  $("#navBack").onclick=e=>{ e.stopPropagation(); S.navBack=null; b.fn(); }; }
// gün + ESPN maç kimliğiyle maçı aç: oynanmış/canlıysa box score, oynanmamışsa maç önü
async function openGameRef(day, id, back){
  try{ await loadDay(day); }catch(e){}
  const g=S.days[day]?.games.find(x=>String(x.id)===String(id)); if(!g) return toast("Bu maça şu an ulaşılamıyor.");
  S.navBack = back ? {...back, key:"g:"+g.id} : null;
  return g.state==="pre" ? openInfo(g) : openBox(g);
}
document.addEventListener("click", e=>{ const t=e.target.closest("[data-og]"); if(!t) return; e.stopPropagation();
  const [d,id]=t.dataset.og.split("|"); if(d && id) openGameRef(d, id, backFrom(t)); });
function closeSheet(fromPop){ S.navBack=null; if(S.sheetLocked){ if(fromPop) try{ history.pushState({sheet:1}, ""); }catch(e){} return; }
  if($("#sheet").classList.contains("hide")) return;
  $("#sheet").classList.add("hide"); document.body.style.overflow="";
  if(!fromPop && history.state?.sheet){ S.popSkip=true; history.back(); }
  if(S.nudgePending) setTimeout(nudgeDaily, 500);
  if(BETA.on) setTimeout(()=>{ if(S.tab==="takas" && BETA.tr?.slots) betaTrade(); if(S.tab==="bugece") betaTonight(); betaHead(); betaStrip(); betaLtStrip(); if(BETA.deck) betaDeckPaint(); }, 0); }
addEventListener("popstate", ()=>{ if(S.popSkip){ S.popSkip=false; return; } if(history.state?.sheet || history.state?.chat) return; if(!$("#sheet").classList.contains("hide")) closeSheet(true); });
$("#shClose").onclick = ()=>closeSheet();
$("#sheet").addEventListener("click", e => { if(e.target.id==="sheet") closeSheet(); });
document.addEventListener("keydown", e => { if(e.key==="Escape") closeSheet(); });


/* ====================================================== Kurallar */
// Puanlama rehberi: 1.14.0'da herkese bir kez açılır; Kurallar'dan da açılır
function openScoringGuide(){
  openSheet(`<div class="rules pg">${UI_EN ? `
<h3 id="shTitle">Scoring guide</h3>
<p class="pg-lead">Points come from three places: <b>each game's pick</b>, <b>nightly extras</b> and <b>long-term picks</b>. Everything is explained below with examples.</p>
<h4>1. Every game: winner, margin, top scorer</h4>
<div class="pg-t"><span>Correct winner</span><b>+1</b><span>Correct margin (with the winner)</span><b>+1</b><span>Correct top scorer</span><b>+1</b></div>
<p><b>Margin:</b> pick the point difference with the slider. Within <b>3 points</b> of the real margin counts. Example: you pick 9, the game ends by 6 to 12 → +1. "40+" covers 37 and above.</p>
<p><b>Top scorer:</b> the game's leading scorer; on a tie, anyone who picked one of them gets it.</p>
<h4>2. Upset tier</h4>
<p>Each team button shows ESPN's pregame win chance. Correctly picking an unlikely winner pays more:</p>
<div class="pg-t"><span>Your team's chance 34% or more</span><b>+1</b><span>21% – 33%</span><b>+2</b><span>20% or less</span><b>+3</b></div>
<p>The expected value of picking the underdog never beats picking the favorite, so nobody gains by picking upsets at random — only by being right.</p>
<h4>3. Lock pick</h4>
<p>One game per night: the winner points are <b>doubled</b> (+2 normally, +4 for a 33% upset). A miss costs <b>-1</b>. Margin and scorer are unaffected.</p>
<h4>4. NBA Cup and playoffs</h4>
<p>Cup games (gold band) and playoff games give <b>double points</b>. A missed lock is still -1. <b>Cap:</b> winner points from one game are at most <b>4</b> (upset, lock and cup combined).</p>
<h4>5. Nightly extras</h4>
<div class="pg-t"><span>Player of the night: the night's top scorer</span><b>+3</b><span>Question of the night</span><b>+1</b></div>
<p>Lock, player of the night and question lock 10 minutes before the first game; each game's pick locks 10 minutes before that game.</p>
<h4>6. Consistency bonus and auto picks</h4>
<p><b>Consistency:</b> pick on at least <b>4 nights</b> in a week (Mon–Sun) → <b>+2</b>. It doesn't decide the night's winner.</p>
<p><b>Auto picks:</b> you choose on/off when you join and can change it in Profile → Settings. On a night you make no picks at all, ESPN favorites are entered for you; <b>every 2 correct winners = 1 point</b>. Margin, scorer and banko are not included.</p>
<h4>7. Monthly league awards</h4>
<div class="pg-t"><span>Predictor of the month</span><b>+1</b><span>Lock master, Upset hunter, Scorer master, Margin master</span><b>+2 each</b></div>
<h4>8. Long-term</h4>
<div class="pg-t"><span>Player of the week (East and West)</span><b>+2</b><span>Player / rookie / defender of the month</span><b>+4 / +3 / +3</b><span>Conference standings (top 6 East and West, per team)</span><b>exact +2 / one off +1</b><span>NBA Cup champion / finalists / Cup MVP</span><b>+8 / +3 / +6</b><span>Most Valuable Player</span><b>+12</b><span>Other season awards</span><b>+8 each</b><span>NBA Champion / Conference Champions</span><b>+10 / +5</b></div>
<h4>9. Playoff series</h4>
<p>Series winner <b>+3</b>, plus <b>+2</b> for the right number of games.</p>
<h4>10. Standings and ties</h4>
<p>Season points add up nights, bonuses, monthly awards and long-term picks. Ties: more night wins first, then more winner points.</p>
<button class="btn-primary" id="pgOk" type="button">Got it</button>` : `
<h3 id="shTitle">Puanlama rehberi</h3>
<p class="pg-lead">NBA Tahmin'de puanlar üç yerden gelir: <b>her maçın tahmini</b>, <b>her gecenin ekstraları</b> ve <b>uzun vadeli tahminler</b>. Aşağıda hepsini örnekleriyle anlattık.</p>

<h4>1. Her maç: kazanan, fark, en skorer</h4>
<p>Her maç için üç şey seçersin. Her biri ayrı puan getirir.</p>
<div class="pg-t"><span>Kazananı bilirsen</span><b>+1</b><span>Farkı bilirsen (kazananı da bildiysen)</span><b>+1</b><span>Maçın en skorerini bilirsen</span><b>+1</b></div>
<p><b>Fark:</b> Kaydırıcıyla iki takım arasındaki sayı farkını seçersin. Gerçek farka <b>3 sayı ya da daha yakınsan</b> tuttu sayılır. Örnek: 9 dedin, maç 6 ile 12 arasında bir farkla bittiyse +1. "40+" seçersen 37 ve üstü farklar tutar.</p>
<p><b>🎯 Nokta atışı:</b> Farkı <b>tam</b> bilirsen (9 dedin, maç tam 9 farkla bitti) +1 ek puan alırsın; fark puanın +2 olur. NBA Kupası ve playoff maçlarında bu da katlanır (+4). "40+" seçimi tam sayılmaz. Asıl ligle (9 Kasım) başlar.</p>
<p><b>En skorer:</b> Maçta en çok sayı atan oyuncu. Eşitlik olursa eşit atanlardan birini seçen herkes bilmiş sayılır. Sakat ya da oynamayacak oyuncular listede işaretlidir.</p>

<h4>2. Sürpriz kademesi</h4>
<p>Her takım düğmesinde ESPN'in maç önü kazanma şansı yazar (örneğin %28). Şansı az olan takımı doğru bilirsen kazanan puanı artar:</p>
<div class="pg-t"><span>Seçtiğin takımın şansı %34 ve üstü</span><b>+1</b><span>%21 – %33 arası</span><b>+2</b><span>%20 ve altı</span><b>+3</b></div>
<p>Bu oranlar rastgele seçilmedi: sürpriz takımı seçmenin ortalama getirisi favoriyi seçmenin getirisini hiç geçmez. Yani kimse sırf kat için sürpriz seçerek öne geçemez; ama sürprize gerçekten inanıp haklı çıkan ödüllendirilir. Şans maç önü tahminidir, maç başlayınca değişmez.</p>

<h4>3. Banko</h4>
<p>Her gece bir maçı banko seçersin. Bankoda kazanan puanın <b>2 katına</b> çıkar: normal maçta +2, %33'lük sürprizde +4. Bilemezsen <b>-1</b> puan kaybedersin. Fark ve skorer puanları bankodan etkilenmez. Bankoyu başka maça taşıyabilirsin ama kaldıramazsın.</p>

<h4>4. NBA Kupası ve playoff</h4>
<p>NBA Kupası maçları (altın şeritli kartlar) ve playoff maçları <b>2 kat puan</b> getirir; kazanan, fark ve skorer puanlarının hepsi katlanır. Yanan banko yine -1'dir.</p>
<p><b>Üst sınır:</b> Bir maçtan alınan <b>kazanan puanı en fazla 4</b>'tür (sürpriz, banko ve kupa katı birlikte). Örnek: kupa maçında %25'lik sürprize banko yaptın ve tuttu → kazanan puanı 2×2×2=8 değil <b>4</b>; fark ve skorer de tutarsa onlar 2'şer gelir, toplam 8.</p>

<h4>5. Her gece: günün oyuncusu ve gecenin sorusu</h4>
<div class="pg-t"><span>Günün oyuncusu: gecenin bütün maçlarındaki en skoreri bilirsen</span><b>+3</b><span>Gecenin sorusu: evet/hayır sorusunu bilirsen</span><b>+1</b></div>
<p>Banko, günün oyuncusu ve gecenin sorusu gecenin ilk maçından 10 dakika önce kilitlenir. Maç tahminleri ise her maçın kendi başlama saatinden 10 dakika önce kilitlenir.</p>

<h4>6. Devamlılık bonusu ve otomatik tahmin</h4>
<p><b>Devamlılık:</b> Bir haftada (pazartesi–pazar) en az <b>${STREAK_N} gece</b> kendin tahmin yaparsan <b>+2</b>. Bu bonus haftanın toplamına girer, gecenin kazananını belirlemez.</p>
<p><b>Otomatik tahmin:</b> Kayıt olurken açık ya da kapalı seçersin, sonra Profil → Ayarlar'dan değiştirebilirsin. Açıksa ve bir gece hiçbir tahmin yapmazsan her maçta ${FAVN} senin yerine seçilir; doğru çıkan <b>her 2 kazanan 1 puan</b> eder. Fark, skorer, banko, günün oyuncusu ve gecenin sorusu otomatik tahminde yoktur; o gece devamlılık bonusuna da sayılmaz.</p>

<h4>Haftalık ilk 3</h4>
<div class="pg-t"><span>Haftanın 1.si</span><b>+5</b><span>Haftanın 2.si</span><b>+3</b><span>Haftanın 3.sü</span><b>+1</b></div>
<p>Hafta pazartesi başlar, pazar gecesinin son maçıyla biter; puan pazartesi sabahı sezon puanına eklenir. Yalnızca o haftanın gece puanları sayılır (devamlılık bonusu, playoff serileri, aylık ödüller ve uzun vade hariç). Eşitlikte sırayla: haftadaki gece birincilikleri, kazanan puanı, fark, en skorer ve haftanın en iyi gecesi bakılır; o da eşitse sıra paylaşılır ve ikisi de o sıranın puanını alır; sıra atlanmaz, sonraki kişi bir sonraki sıranın puanını alır (ör. iki kişi birinciyse ikisi +5, sonraki ikinci olur ve +3 alır). 9 Kasım haftasından itibaren.</p>

<h4>7. Aylık lig ödülleri</h4>
<div class="pg-t"><span>Ayın tahmincisi (ayın en çok puanı)</span><b>+1</b><span>Banko ustası, Sürpriz avcısı, Skorer ustası, Fark ustası</span><b>+2'şer</b></div>
<p>Ay bitince hesaplanır, eşitlikte ödülü paylaşan herkes puanı alır. Fark ustasında nokta atışı (tam fark) 2 sayılır.</p>

<h4>8. Uzun vade</h4>
<div class="pg-t"><span>Haftanın oyuncusu (Doğu ve Batı ayrı)</span><b>+2</b><span>Ayın oyuncusu / ayın çaylağı / ayın savunmacısı</span><b>+4 / +3 / +3</b><span>Konferans sıralaması (Doğu ve Batı'nın ilk 6'sı, her takım için)</span><b>tam yer +2 / bir sıra şaşma +1</b><span>NBA Kupası şampiyonu / finalistler / kupa MVP'si</span><b>+8 / +3 / +6</b><span>Most Valuable Player</span><b>+12</b><span>Diğer sezon ödülleri (ROY, DPOY, MIP, 6MOY, COY)</span><b>+8'er</b><span>NBA Champion / Eastern ve Western Conference Champion</span><b>+10 / +5</b></div>
<p>Kilit tarihleri Uzun Vade sekmesinde yazar. Seçimler kilitten sonra herkese açılır.</p>

<h4>9. Playoff serileri</h4>
<p>Her seri başlamadan kazananı ve kaç maçta biteceğini tahmin edersin: kazanan <b>+3</b>, maç sayısı da doğruysa <b>+2</b> daha.</p>

<h4>10. Sıralama ve eşitlik</h4>
<p>Sezon puanı bütün gecelerin, bonusların, haftalık ilk 3 ödüllerinin, aylık ödüllerin ve uzun vade tahminlerinin toplamıdır. Toplam eşitse önce daha çok gece birinciliği, o da eşitse daha çok kazanan puanı olan öne geçer. Gecenin en çok puanını tek başına alan o geceyi kazanır.</p>
<button class="btn-primary" id="pgOk" type="button">Anladım</button>`}</div>`);
  $("#pgOk").onclick=()=>closeSheet();
}
/* Kendiliğinden açılan pencereler: art arda açılıp "pencere kapanmıyor" hissi vermesinler diye
   bir açılışta EN FAZLA BİRİ gösterilir, o da yalnızca o ana kadar hiç pencere açılmadıysa (kullanıcı Kurallar'ı açtıysa hiçbiri).
   Gösterilmeyenler sonraki açılışta sırası gelince çıkar. Öncelik küçük olan önce. */
S.autoPopQ=[];
function autoPop(prio, check, open){
  S.autoPopQ.push({prio, check, open});
  clearTimeout(S.autoPopT); S.autoPopT=setTimeout(runAutoPop, 2500);
}
function runAutoPop(){
  if(S.autoPopDone || S.onboard || S.obStep || S.chatOpen || (S.sheetCount||0)>0 || !$("#sheet").classList.contains("hide")) return;
  const q=S.autoPopQ.sort((a,b)=>a.prio-b.prio).find(x=>{ try{ return x.check(); }catch(e){ return false; } });
  if(!q) return; S.autoPopDone=true; q.open();
}
// Deneme haftasında ilk girişte bir kez; deneme bitince ilk girişte bir kez "Lig başladı"
function leaguePopDue(){ const t=S.league?.trial; if(!S.uid || !t?.end) return false; const go=shiftDay(t.end,1);
  return (trialActive() && !lsGet("trialPop_"+t.end)) || ((t.done || espnToday()>t.end) && !lsGet("leagueGo_"+go) && espnToday()<=shiftDay(go,13)); }
function maybeLeaguePop(){ autoPop(2, leaguePopDue, showLeaguePop); }
// Şimdiye kadar hiç kendisi tahmin yapmamış (hep otomatik tahminle geçmiş) oyuncuya bir kerelik davet
function selfPlayDue(){
  if(!S.uid || lsGet("selfPlayPop1")) return false;
  const rows=Object.values(S.arch.scores?.days||{}).map(r=>r[S.uid]).filter(Boolean);
  return rows.length>=1 && rows.every(r=>!r.n) && !Object.values(S.days).some(D=>D.games.some(g=>D.picks[g.id]?.[S.uid]));
}
// Siteye giriş günü (rozetler: Sadık ziyaretçi, Müdavim): günde bir kez players.vd listesine TR tarihi eklenir
function markVisit(){
  const me=S.players[S.uid]; if(!me) return;
  const d=new Date().toLocaleDateString("en-CA",{timeZone:"Europe/Istanbul"}).replace(/-/g,"");
  if((me.vd||[]).includes(d)) return;
  updateDoc(doc(S.db,"players",S.uid), {vd: arrayUnion(d)}).then(()=>{ me.vd=[...(me.vd||[]), d]; }).catch(()=>{});
}
// Arkadaş davet etme hatırlatması: 2 günde bir, sabah sonuçlara bakılan saatlerde (TR 07–13), ligde en az 1 gündür olana
function invitePopDue(){
  if(!S.uid) return false;
  const last=+lsGet("invPopAt")||0, joined=S.players[S.uid]?.joined||0;
  const h=+new Date().toLocaleString("en-GB",{timeZone:"Europe/Istanbul",hour:"2-digit",hour12:false});
  return h>=7 && h<13 && Date.now()-last > 46*36e5 && joined && Date.now()-joined > 864e5;
}
/* 1.30.0: anket — lig pazartesi başlasın mı? Oylar anonim: herkes yalnızca kendi oyunu okuyabilir, ekranda sadece toplamlar görünür.
   polls/{id} = {yes, no} sayaç · polls/{id}/votes/{uid} = {v, at} (tek oy, değiştirilemez). Pazar 22:00'de (TR) kapanır ve tamamen kalkar. */
const POLL = {id:"ligbasla1", end:Date.UTC(2026,10,8,19,0), q:"Lig pazartesi başlasın mı?", o:{yes:"Evet, başlayalım", no:"Hayır, biraz daha kalabalıklaşsın"}};
const pollOn = () => Date.now() < POLL.end && !!S.uid && !!S.players[S.uid];
function watchPoll(){
  if(!pollOn() || S.pollUn) return;
  S.pollUn = onSnapshot(doc(S.db,"polls",POLL.id), d=>{ S.poll = d.exists() ? d.data() : null; S.pollLoaded=true; paintPoll(); }, ()=>{});
  getDoc(doc(S.db,"polls",POLL.id,"votes",S.uid)).then(d=>{ if(d.exists()){ S.myVote=d.data().v; lsSet("poll_"+POLL.id, S.myVote); } paintPoll(); }).catch(()=>{});
  setTimeout(()=>{ try{ S.pollUn?.(); }catch(e){} S.pollUn=null; paintPoll(); }, Math.max(0, POLL.end-Date.now())+1000);
}
function pollBody(){
  const mine = S.myVote || lsGet("poll_"+POLL.id), y=S.poll?.yes||0, n=S.poll?.no||0, t=y+n;
  const row=(k,c)=>{ const pc=t?Math.round(c/t*100):0; return `<div class="pl-r ${mine===k?"me":""}"><div class="pl-l"><b>${esc(POLL.o[k])}</b><span>${c} oy · %${pc}</span></div><div class="pl-b"><i style="width:${pc}%"></i></div></div>`; };
  return mine ? `${row("yes",y)}${row("no",n)}<small class="muted">Oyun: ${esc(POLL.o[mine])} · Toplam ${t} oy · Kimin ne oyladığı görünmez · Pazar 22:00'de kapanır</small>`
    : `<div class="pl-btns"><button class="btn-primary" data-poll="yes" type="button">${esc(POLL.o.yes)}</button><button class="btn" data-poll="no" type="button">${esc(POLL.o.no)}</button></div><small class="muted">Anonim: kimin ne oyladığı görünmez, sadece toplamlar. Oy verince sonuçları görürsün. Pazar 22:00'de kapanır.</small>`;
}
function pollHTML(){ if(!pollOn()) return ""; watchPoll(); return `<div class="poll" id="pollBox"><div class="pl-h">📊 Anket · ${esc(POLL.q)}</div>${pollBody()}</div>`; }
function paintPoll(){
  const b=$("#pollBox"); if(b){ if(!pollOn()) b.remove(); else b.outerHTML=pollHTML(); }
  const sh=$("#pollSheet"); if(sh) sh.innerHTML=pollBody();
}
async function votePoll(v){
  if(!pollOn() || S.myVote || S.pollBusy) return; S.pollBusy=true;
  const pr=doc(S.db,"polls",POLL.id);
  try{
    if(!(await getDoc(pr)).exists()) await setDoc(pr,{yes:0,no:0}).catch(()=>{});
    const b=writeBatch(S.db); b.set(doc(S.db,"polls",POLL.id,"votes",S.uid),{v, at:serverTimestamp()}); b.update(pr,{[v]:increment(1)}); await b.commit();
    S.myVote=v; lsSet("poll_"+POLL.id, v); toast("Oyun kaydedildi, teşekkürler");
  }catch(e){
    const d=await getDoc(doc(S.db,"polls",POLL.id,"votes",S.uid)).catch(()=>null);
    if(d?.exists()){ S.myVote=d.data().v; lsSet("poll_"+POLL.id, S.myVote); toast("Bu ankette zaten oy vermişsin"); } else toast("Oy kaydedilemedi, biraz sonra tekrar dene");
  }
  S.pollBusy=false; paintPoll();
}
// 1.30.1: satır içi onclick yerine (tarayıcı koruması satır içi kodu engeller)
document.addEventListener("click", e=>{ if(e.target.closest("[data-shclose]")) $("#shClose")?.click(); else if(e.target.closest("[data-reload]")) location.reload(); });
document.addEventListener("click", e=>{ const b=e.target.closest("[data-poll]"); if(b){ e.stopPropagation(); votePoll(b.dataset.poll); } });
function maybePoll(){ autoPop(0.5, ()=>pollOn() && !S.myVote && !lsGet("poll_"+POLL.id), ()=>{ watchPoll();
  openSheet(`<h3 id="shTitle">📊 ${esc(POLL.q)}</h3><p class="muted" style="margin-top:-4px">Ligin puanlı olarak pazartesi mi başlamasını istersin, yoksa biraz daha kişi katılsın mı bekleyelim? Oylar anonim, kimin ne seçtiği görünmez. Sonuçlar Bu Gece ekranında pazar akşamına kadar görünür.</p><div class="poll" id="pollSheet">${pollBody()}</div>`); }); }
function maybeInvitePop(){ autoPop(8, invitePopDue, showInvitePop); }
function showInvitePop(){
  lsSet("invPopAt", String(Date.now()));
  const n=S.order.length, mine=invitedBy(S.uid).length;
  openSheet(`<div class="nudge-d"><div class="lp-ico">🤝</div><h3 id="shTitle">Ligi büyütelim</h3>
    <p>Ligde şu an <b>${n} kişi</b> var. Ne kadar kalabalık olursa geceler o kadar çekişmeli geçer; sohbet de şenlenir.</p>
    <p>${LGN} izleyen bir arkadaşın varsa davet linkini gönder. Linkle gelen kodu yazmadan katılır${mine?`; şimdiye kadar <b>${mine} kişi</b> getirdin, profilinde görünüyor`:""}.</p>
    <button class="btn primary" id="ipShare" type="button" style="width:100%">Davet linkimi paylaş</button>
    <button class="linkish nd-later" id="ipLater" type="button">Şimdi değil</button><p class="msg" id="ipMsg"></p></div>`);
  $("#ipShare").onclick=()=>shareInvite($("#ipMsg"));
  $("#ipLater").onclick=()=>closeSheet();
}
// Pazartesi: geçen haftanın ilk 3'ü (bir kez)
function weekPopDue(){ const lw=weekKey(shiftDay(weekKey(S.today),-1)); return !!S.uid && !!S.arch.scores.weekAwards?.[lw] && !lsGet("wkPop:"+lw); }
function maybeWeekPop(){ autoPop(2.6, weekPopDue, showWeekPop); }
function showWeekPop(){
  const lw=weekKey(shiftDay(weekKey(S.today),-1)), L=S.arch.scores.weekAwards[lw]; lsSet("wkPop:"+lw,"1");
  const me=L.find(x=>x.u===S.uid), W=weekStandings(lw), myRow=W.rows.find(r=>r.u===S.uid);
  const medal={1:"🥇",2:"🥈",3:"🥉"};
  openSheet(`<div class="nudge-d"><div class="lp-ico">🏁</div><h3 id="shTitle">Geçen haftanın ilk 3'ü</h3><p class="muted">${dayNice(lw,{day:"numeric",month:"long"})} – ${dayNice(shiftDay(lw,6),{day:"numeric",month:"long"})}</p>
    <div class="wk-pod">${L.map(x=>`<div class="wkp wk-p${x.place}" data-pu="${x.u}">${avatar(x.u)}<b style="color:${col(x.u)}">${medal[x.place]} ${esc(S.players[x.u]?.club||pname(x.u))}</b><small>${x.wp} puan · <b class="wk-prize">+${x.pts}</b> sezon puanı</small></div>`).join("")}</div>
    <p>${me ? `Tebrikler! Haftayı <b>${me.place}.</b> bitirdin, sezon puanına <b>+${me.pts}</b> eklendi.` : myRow ? `Haftayı <b>${myRow.place}.</b> bitirdin (${myRow.p} puan). Yeni hafta başladı, ilk 3'e +10 / +7 / +5 var.` : "Yeni hafta başladı, ilk 3'e +10 / +7 / +5 var."}</p>
    <button class="btn primary" id="wkGo" type="button" style="width:100%">Bu haftanın sıralaması</button></div>`);
  $("#wkGo").onclick=()=>{ closeSheet(); S.pv="hafta"; if(location.hash!=="#puan") location.hash="#puan"; else renderPuan(); };
}
function maybeSelfPlay(){ autoPop(2.5, selfPlayDue, showSelfPlay); }
function showSelfPlay(){
  lsSet("selfPlayPop1","1");
  const tr=trialOf(), start=tr ? shiftDay(tr.end,1) : null;
  openSheet(`<div class="nudge-d"><div class="lp-ico">🏀</div><h3 id="shTitle">Kendi tahminini yap</h3>
    <p>Şimdiye kadar gecelerin <b>otomatik tahminle</b> geçti: ${FAVN} senin yerine seçildi ve doğru çıkan her 2 kazanan için yalnızca 1 puan aldın.</p>
    <p>Kendin tahmin edersen bir maçtan <b>4 puana kadar</b> alabilirsin (kazanan, fark, en skorer), üstüne banko, günün oyuncusu ve gecenin sorusu var. Haftada ${STREAK_N} gece kendin oynarsan +2 bonus.</p>
    ${start && start>espnToday() ? `<p>Asıl lig <b>${dayNice(start,{day:"numeric",month:"long"})}</b>'da başlıyor; o geceden itibaren her puan sayılır.</p>` : ""}
    <button class="btn primary" id="spGo" type="button" style="width:100%">Bu gecenin maçlarına git</button></div>`);
  $("#spGo").onclick=()=>{ closeSheet(); S.day=S.today; S.sub="maclar"; $$("#subSel button").forEach(x=>x.setAttribute("aria-pressed", x.dataset.v==="maclar")); $("#subMaclar")?.classList.remove("hide"); $("#subTahminler")?.classList.add("hide"); if(location.hash!=="#tahmin") location.hash="#tahmin"; else showDay(); };
}
function showLeaguePop(){
  if(!S.uid) return;
  const t=S.league?.trial; if(!t?.end) return;
  const nice=(d,o={day:"numeric",month:"long"})=>dayNice(d,o), go=shiftDay(t.end,1);
  if(trialActive() && !lsGet("trialPop_"+t.end)){
    lsSet("trialPop_"+t.end,"1");
    openSheet(`<div class="rules lg-pop"><div class="lg-ico">🧪</div><h3 id="shTitle">Bu hafta deneme haftası</h3>
      <p><b>${nice(baseStart())} – ${nice(t.end)}</b> arası deneme ligi. Tahmin yap, puan topla, siteyi tanı: her şey gerçeği gibi sayılıyor.</p>
      <p><b>${nice(go,{day:"numeric",month:"long",weekday:"long"})}</b> puanlar, rozetler ve istatistikler sıfırlanacak, asıl lig o gün başlayacak. Hesabın, profilin, avatarın ve ayarların olduğu gibi kalır. Deneme haftasının tablosu "Geçmiş ligler"de saklanır.</p>
      <button class="btn-primary" type="button" id="lgPopOk">Anladım, oynamaya başla</button></div>`);
    $("#lgPopOk").onclick=()=>closeSheet(); return;
  }
  const done = t.done || espnToday()>t.end;
  if(done && !lsGet("leagueGo_"+go) && espnToday()<=shiftDay(go,13)){
    lsSet("leagueGo_"+go,"1"); lsSet("trialPop_"+t.end,"1");
    const h=(S.league?.history||[]).filter(x=>x.end===t.end).pop(), top=h?.rows?.[0];
    openSheet(`<div class="rules lg-pop"><div class="lg-ico">🏁</div><h3 id="shTitle">Lig başladı!</h3>
      <p>Deneme haftası bitti. Puanlar, rozetler ve istatistikler sıfırlandı; <b>${nice(go)} gecesinden itibaren her puan gerçek</b>.</p>
      ${top?.pts?`<p>Deneme haftasının birincisi <b>${esc(top.name)}</b> (${top.pts} puan). Bütün tablo "Geçmiş ligler"de.</p>`:""}
      <p>Bu hafta sohbette ve tahminlerde bol şans!</p>
      <button class="btn-primary" type="button" id="lgPopOk">Hadi başlayalım</button></div>`); $("#lgPopOk").onclick=()=>closeSheet();
    if(typeof confetti==="function") try{ confetti(); }catch(e){}
  }
}
// Deneme bittiyse yönetici açtığında deneme tablosunu arşive yaz ve lig başlangıcını kalıcı yap
async function maybeArchiveTrial(){
  const t=trialOf(); if(!S.isAdmin || !t || espnToday()<=t.end || S.trialArchiving) return;
  S.trialArchiving=true;
  try{
    S.lsRange=[baseStart(), t.end]; applyLeague();
    const tt=seasonTotals(), nights={}; for(const n of nightsOf()) if(n.w.st==="w") nights[n.w.u]=(nights[n.w.u]||0)+1;
    const rows=[...S.order].sort((a,b)=>(tt[b]||0)-(tt[a]||0)).map(u=>({uid:u, name:pname(u), pts:tt[u]||0, nights:nights[u]||0}));
    const lt=Object.fromEntries(S.order.map(u=>[u, S.lt?.loaded?ltPoints(u):0]));
    S.lsRange=null;
    const entry={start:baseStart(), end:t.end, rows, at:new Date().toISOString(), name:t.name||"Deneme haftası", awards:[], lt};
    const history=[...(S.league?.history||[]), ...(rows.some(r=>r.pts) ? [entry] : [])];
    const next={...S.league, start:shiftDay(t.end,1), history, trial:{...t, done:true}};
    await setDoc(doc(S.db,"league","settings"), next); S.league=next;
  }catch(e){ S.lsRange=null; }
  S.trialArchiving=false; applyLeague(); render();
}
function maybeScoringGuide(){ autoPop(6, ()=>!lsGet("pg1141"), ()=>{ lsSet("pg1141","1"); openScoringGuide(); }); }
function openRules(){
  openSheet(`<div class="rules"><h3 id="shTitle">Kurallar</h3><button class="btn pg-open" id="pgOpen" type="button">📖 Puanlama rehberi: bütün puanlar örnekleriyle</button>
    <p>Her gece o gecenin bütün ${LGN} maçları için üç tahmin yaparsın: <b>kazanan takım</b>, <b>fark</b> (iki takım arasındaki sayı farkı) ve <b>maçın en skoreri</b>. Bir maçın tahmini, üçü de seçilip kaydedilince geçerli olur.</p>
    <h4>Puanlar</h4>
    <div class="pt"><span>Kazananı bilirsen</span><b>+1</b><span>Sürpriz kazananı bilirsen (ESPN şansı %33 ve altı / %20 ve altı)</span><b>+2 / +3</b><span>Kazananla birlikte farkı da bilirsen (±3 sayı)</span><b>+1</b><span>Farkı tam bilirsen (🎯 nokta atışı)</span><b>+2</b><span>Maçın en skorerini bilirsen</span><b>+1</b><span>Günün oyuncusunu bilirsen</span><b>+3</b><span>Gecenin sorusunu bilirsen</span><b>+1</b></div>
    <h4>Fark</h4>
    <p>Farkı kaydırıcıyla sayı olarak seçersin (1–40+). Gerçek farka <b>3 sayı ya da daha yakın</b> tahmin tutmuş sayılır: 9 dedin, maç 6 ile 12 arası bir farkla bittiyse +1. "40+" 37 ve üstü farkları kapsar. Uzatmaya giden maçlarda son skordaki fark geçerlidir. Fark puanını almak için kazananı da bilmen gerekir.</p>
    <p><b>🎯 Nokta atışı:</b> Farkı tam bilirsen (9 dedin, maç tam 9 farkla bitti) <b>+1 ek puan</b>, yani fark puanın +2 olur. NBA Kupası ve playoff'ta bu da katlanır (+4). "40+" tam sayılmaz. Asıl ligle (9 Kasım) başlar.</p>
    <h4>Sürpriz kademesi</h4>
    <p>Her takım düğmesinde ESPN'in maç önü kazanma şansı yazar. Seçtiğin takımın şansı <b>%33 ve altındaysa kazanan puanı +2</b>, <b>%20 ve altındaysa +3</b>, üstündeyse +1 olur. Şans maç önündeki ESPN tahminidir, maç başladıktan sonra değişmez. Fark ve skorer puanları sürprizden etkilenmez.</p>
    <h4>Günün bankosu</h4>
    <p>Her gece bir maçı banko seçersin. Bankoda <b>kazanan puanın 2 katına çıkar</b> (normal maçta +2, %33'lük sürprizde +4, %20'lik sürprizde +6), bilemezsen <b>-1</b> puan kaybedersin. Fark ve skorer puanları bankodan etkilenmez. Bankoyu başka maça taşıyabilirsin ama tamamen kaldıramazsın.</p>
    <h4>NBA Kupası ve playoff</h4>
    <p>NBA Kupası maçları (altın şeritli kartlar) ve playoff maçları <b>2 kat puan</b> getirir: kazanan, fark ve skorer puanlarının hepsi katlanır. Günün oyuncusu ve gecenin sorusu katlanmaz, yanan banko yine -1'dir.</p>
    <p><b>Üst sınır:</b> Bir maçtan alınan kazanan puanı sürpriz, banko ve kupa ya da playoff katı birlikte <b>en fazla 4</b> olur.</p>
    <h4>Günün oyuncusu</h4>
    <p>O gecenin bütün maçları arasından bir oyuncu seçersin. Gecenin en çok sayı atan oyuncusu o olursa <b>+3</b>.</p>
    <h4>Gecenin sorusu</h4>
    <p>Her gece evet ya da hayır diye cevaplanan bir soru gelir (ör. "Bu gece biri 40 ya da daha fazla sayı atar mı?"). Doğru cevap <b>+1</b>. Sorular 21 soruluk bir havuzdan sırayla gelir, aynı soru 21 gün içinde tekrar etmez. Sorudaki sayı (eşik ya da maç sayısı) gecenin maç sayısına göre seçilir; böylece cevap ne neredeyse kesin evet ne de neredeyse kesin hayır olur. Sonuç gecenin maçları bitince, bazı sorularda koşul gerçekleştiği anda belli olur.</p>
    <h4>Kilit ve gizlilik</h4>
    <p>Her maçın tahmini, o maç başlamadan <b>10 dakika önce</b> kilitlenir. Banko, günün oyuncusu ve gecenin sorusu gecenin ilk maçından 10 dakika önce kilitlenir. Kilitlenene kadar istediğin kadar değiştirebilirsin ve kimse senin seçimini göremez; kimin kaç maçı doldurduğu "Günün tahminleri"nde görünür. Kilitten sonra bütün seçimler herkese açılır.</p>
    <h4>Eşitlikler</h4>
    <p>Bir maçta ya da gecede birden fazla oyuncu aynı en yüksek sayıyı atarsa bunlardan birini seçen herkes bilmiş sayılır.</p>
    <h4>Gece, hafta, sezon</h4>
    <p>Gecenin en çok puanını tek başına alan o geceyi kazanır. Haftalar pazartesi başlar, pazar biter. Sezon puanı bütün gecelerin, bonusların, haftalık ilk 3 ödüllerinin, aylık lig ödüllerinin, playoff serilerinin ve uzun vade tahminlerinin toplamıdır. Toplam eşitse önce daha çok gece kazanan, o da eşitse daha çok kazanan puanı olan öne geçer.</p>
    <h4>Devamlılık bonusu</h4>
    <p>Bir haftada (pazartesi–pazar) en az <b>${STREAK_N} gece</b> kendin tahmin yaparsan o hafta <b>+2</b> puan alırsın. Puan, ${STREAK_N}. gecenin sonunda eklenir. Otomatik tahminle geçen geceler sayılmaz. Bonus gecenin kazananını belirlemez.</p>
    <h4>Otomatik tahmin</h4>
    <p>Kayıt olurken açık mı kapalı mı olacağını seçersin, sonra Profil → Ayarlar'dan değiştirebilirsin. Açıksa, hiç tahmin yapmadığın bir gecede her maçta ${FAVN} senin yerine seçilir; doğru çıkan <b>her 2 kazanan 1 puan</b> getirir. Fark, skorer, banko, günün oyuncusu ve gecenin sorusu otomatik tahminde yoktur. O gece herhangi bir tahmin yaptıysan (bir maç, banko, günün oyuncusu ya da gecenin sorusu) otomatik tahmin devreye girmez. Lige sonradan katılan, katılmadan önceki gecelerde otomatik tahmin yapmış sayılır; böylece aradaki farkı biraz kapatabilir.</p>
    <h4>Playoff serileri</h4>
    <p>Playoff'ta her seri başlamadan önce seriyi kimin kaç maçta kazanacağını tahmin edersin. Kazananı bilirsen <b>+3</b>, maç sayısını da bilirsen <b>+2</b> daha. Tahminler serinin ilk maçı başlayınca kilitlenir.</p>
    <h4>Uzun vade</h4>
    <p>Haftanın oyuncusu, ayın ödülleri, konferans sıralaması, NBA Kupası ve sezon ödülleri için önceden tahmin yaparsın. Puanlar ve kilit tarihleri Uzun Vade sekmesinde ve Puanlama rehberinde yazar. Doğru tahminler ana sıralamaya eklenir.</p>
    <h4>Haftalık ilk 3</h4>
    <p>Her haftanın (pazartesi–pazar) ilk 3'üne sezon puanına <b>+5 / +3 / +1</b> eklenir. Yalnızca o haftanın gece puanları sayılır. Eşitlikte sırayla haftadaki gece birincilikleri, kazanan puanı, fark, en skorer ve haftanın en iyi gecesine bakılır; o da eşitse sıra paylaşılır ve ikisi de o sıranın puanını alır; sıra atlanmaz, sonraki kişi bir sonraki sıranın puanını alır (ör. iki kişi birinciyse ikisi +5, sonraki ikinci olur ve +3 alır). Sıralama sekmesinde "Bu hafta" ve "Geçen hafta" tabloları var. 9 Kasım haftasından itibaren geçerli.</p>
    <h4>Aylık lig ödülleri</h4>
    <p>Her ay sonunda <b>Ayın tahmincisi +1</b>; <b>Banko ustası, Sürpriz avcısı, Skorer ustası ve Fark ustası +2</b>'şer puan alır. Fark ustasında tam bilinen fark (nokta atışı) 2 sayılır. Eşitlikte ödülü paylaşanların hepsi puanı alır.</p>
    <h4>Deneme haftası</h4>
    <p>Lig deneme haftasıyla başlarsa o hafta her şey gerçeği gibi sayılır, ama haftanın sonunda puanlar, rozetler ve istatistikler sıfırlanır; hesabın, profilin ve ayarların kalır. Deneme haftasının tablosu "Geçmiş ligler"de saklanır. Deneme süresince sayfanın en üstünde çizgili bir "Deneme haftası" şeridi görünür.</p>
    <h4>Yeni oyuncu</h4>
    <p>Davet linkiyle siteye girip "Yeni oyuncu" adımlarını izlersin: gerçek adın, 6 haneli şifren, güvenlik sorusu (gizli takım ve gizli oyuncu), takım adın, favori takımın, avatarın, otomatik tahmin tercihin ve mail adresin. Linkle gelmediysen davet kodu da sorulur. Mail adresi zorunludur; onay kodunu hemen ya da sonra Profil → Ayarlar'dan girebilirsin. Kod girilene kadar sana hiçbir mail (hatırlatma, haftalık özet, şifre sıfırlama kodu) gelmez.</p>
    <h4>Rozetler</h4>
    <p>Oynadıkça <b>${BLIST.length} rozet</b> kazanabilirsin: tahmin ustalığı, sürpriz ve şans, seriler, zaferler, haftalık ve aylık ödüller, 30 takımın her biri için takım uzmanlığı, yıldız oyuncular için oyuncu uzmanlığı, devamlılık (düzenli girmek ve oynamak), sosyal (lige arkadaş getirmek) ve eğlence. Seviyeli rozetlerin kademesi var: Bronz +1, Gümüş +2, Altın +4, Platin +7 rozet puanı. Tek seferlik rozetler (takım ve oyuncu uzmanlıkları, ödüller, özel anlar) <b>Özel</b> rozettir: +3. Rozet puanı ana puana eklenmez; Sıralama sekmesindeki ayrı <b>Rozet sıralaması</b>nda yarışır. Bütün rozetler ve ilerlemen Profil → Rozetler'de.</p>
    <h4>Sohbet ve yorumlar</h4>
    <p>Sağ alttaki baloncuktan lig sohbetine girersin: mesajlara yanıt verebilir, @ ile birini etiketleyebilir, emoji tepkisi bırakabilir, kendi mesajını gönderdikten sonraki 2 dakika içinde düzenleyebilir, istediğin zaman silebilirsin. Maçlar kilitlendikten sonra maç kartlarına da emoji ve kısa yorum bırakılabilir. Sohbette ve yorumlarda küfür, kısaltmaları (amk, aq, oç…) ve hakaret yazılamaz.</p>
    <p class="muted" style="margin-top:18px;font-size:12px;text-align:center">Sürüm ${VERSION}</p></div>`);
}
$("#rulesBtn").onclick = openRules;
$("#scoreBtn").onclick = openScoringGuide;
// 1.48.2: eski görünümde üstte "Yeni görünüme dön" (yeni görünümde üst çubuk zaten gizli)
$("#newUiBtn")?.addEventListener("click", ()=>switchUI(true));
$("#reqBtn").onclick = ()=>openReport();
document.addEventListener("click", e=>{ if(e.target.closest("#pgOpen, #pgFoot")) openScoringGuide(); });

/* ====================================================== SONUÇLAR */
// Sonuçlar sekmesi açılınca: bu gecenin maçları başladıysa bugün, başlamadıysa oynanmış son gece (dün)
function resDay(){
  if(S.rday) return S.rday;
  if(S.day!==S.today) return S.day;
  const D=S.days[S.today];
  return D?.games.some(g=>g.state!=="pre") ? S.today : shiftDay(S.today,-1);
}
async function renderResults(){
  const day = resDay();
  const rel = day===S.today ? "Bugün" : day===shiftDay(S.today,-1) ? "Dün" : day===shiftDay(S.today,1) ? "Yarın" : "";
  $("#rdLabel").innerHTML = rel ? `${rel}<small>${dayNice(day)}${IS_EL?"":" (ABD)"}</small>` : `${dayNice(day)}<small>${IS_EL?"":"ABD tarihi"}</small>`;
  const D = S.days[day];
  if(!D){ $("#results").innerHTML=skeletonCards(2); loadDay(day).then(()=>{ if(yTab("sonuclar")) renderResults(); }).catch(()=>{ $("#results").innerHTML=`<div class="note">Maçlara şu an ulaşılamıyor.</div>`; }); return; }
  if(!D.games.length){ $("#results").innerHTML=`<div class="note">Bu gece ${LGDE} maç yok. Oklarla diğer günlere bakabilirsin.</div>`; return; }
  const order={in:0,post:1,pre:2};
  const games=[...D.games].sort((a,b)=>(order[a.state]-order[b.state])||(a.start-b.start));
  const hl = inLeague(day) ? headlineOf(day) : "", hw = dayWinner(day);
  $("#results").innerHTML = (hl?`<div class="headline" style="--hc:${hw?.st==="w"?col(hw.u):"var(--amber)"}"><span>🌙</span><span><b>Gecenin manşeti</b>${esc(hl)}</span></div>`:"") + `<div class="res">${games.map(g=>{
    const tm = side => { const t=g[side], o=side==="home"?g.away:g.home; const lose=g.state==="post" && (t.score??0)<(o.score??0);
      return `<div class="rg-t ${lose?"lose":""}"><img src="${t.logo||""}" alt=""><span class="n">${esc(t.name)}<small>${t.rec}</small></span><span class="sc">${g.state==="pre"?"":t.score??""}</span></div>`; };
    const tops = g.state==="post" ? topsOf(g) : g.state==="in" ? liveTops(g) : null;
    const s0 = S.sums[g.id]?.data, s = g.state==="post" && !sumDone(s0) ? null : s0;
    let lead = "";
    if(s && g.state!=="pre"){
      const bp = boxPlayers(s);
      const best = side => { const arr=bp.filter(p=>p.team===g[side].abbr).sort((a,b)=>b.pts-a.pts)[0]; return arr?`${esc(g[side].name)}: <b>${esc(arr.name)}</b> ${arr.pts} sayı, ${arr.reb} rib, ${arr.ast} ast`:""; };
      lead = [best("away"),best("home")].filter(Boolean).join("<br>");
    } else if(tops){ lead = `En skorer: <b>${tops.map(t=>esc(t.name)).join(", ")}</b> ${tops[0].pts} sayı`; }
    return `<button class="rg ${g.state==="in"?"is-live":""}" data-g="${g.id}"><div class="rg-h"><span class="s">${g.state==="in"?'<span class="badge-live">Canlı</span> ':""}${gameStatusTR(g)}</span><span>${g.state==="pre"?"Türkiye saati":"İstatistikler ›"}</span></div>
      ${tm("away")}${tm("home")}${lineScore(g)}${lead?`<div class="rg-l">${lead}</div>`:""}</button>`;
  }).join("")}</div>`;
  // biten maçların oyuncu istatistiklerini arka planda getir
  const need = games.filter(g=>g.state==="post" && !sumDone(S.sums[g.id]?.data));
  const eski=need.map(g=>S.sums[g.id]), ciz=()=>{ if(yTab("sonuclar") && resDay()===day) renderResults(); };
  // kesinleşmemiş özet önbellekten hemen döner: o yüzden yalnız yeni özet geldiyse hemen çiz, yoksa 21 sn sonra dene (yoksa sayfa donar)
  clearTimeout(S.resT);
  if(need.length) Promise.all(need.slice(0,15).map(g=>loadSummary(g).catch(()=>null))).then(()=>{ if(need.some((g,i)=>S.sums[g.id]!==eski[i])) ciz(); else { clearTimeout(S.resT); S.resT=setTimeout(ciz, 21e3); } });
  if(BETA.on) betaResTop();
}
$("#results").addEventListener("click", window.__rg = e => {
  const b=e.target.closest(".rg"); if(!b) return;
  const D=S.days[resDay()]; const g=D?.games.find(x=>x.id===b.dataset.g); if(!g) return;
  if(g.state==="pre") return openInfo(g);
  openBox(g);
});
$("#rdPrev").onclick=()=>{ S.rday=shiftDay(resDay(),-1); renderResults(); };
$("#rdNext").onclick=()=>{ S.rday=shiftDay(resDay(),1); renderResults(); };

/* ====================================================== AYRIŞMA */
// Tahminler sekmesi: gecenin bütün maçlarında herkesin seçimi. Bir gecenin tahminleri, sonraki gecenin
// ilk maçı kilitlenene kadar burada kalır.
function tahDefault(){ const T=S.days[S.today]; return T && T.games.length && T.games.some(started) ? S.today : shiftDay(S.today,-1); }
function tahDay(){ const d=tahDefault(); return S.thDay && S.thDay<d ? S.thDay : d; }
// 1.52.1: Tahminler › günün oyuncusu ve gecenin sorusu (tek kompakt kart; ilk kilitten sonra)
// Her seçim tek satır: üst üste binen avatarlar + kişi sayısı + puan. İsimler satıra dokununca açılır.
function nightExtrasHTML(day, D, fu){
  if(!D?.games.some(started)) return "";
  const us=S.order.filter(u=>!fu || u===fu);
  const stack=list=>`<span class="nx-stk">${list.slice(0,6).map(u=>avatar(u,"sm")).join("")}${list.length>6?`<i>+${list.length-6}</i>`:""}</span>`;
  const names=list=>`<div class="nx-nm">${list.map(u=>`<button type="button" class="linkish" data-hsu="${u}" style="color:${col(u)}">${esc(pname(u))}</button>`).join("")}</div>`;
  const row=(cls, lead, list, right)=>`<details class="nx-g ${cls} ${list.includes(S.uid)?"me":""}"><summary>${lead}${stack(list)}<small class="nx-n">${list.length}</small>${right}</summary>${names(list)}</details>`;
  // günün oyuncusu
  const allFinal=D.games.every(g=>g.state==="post"); let best=-1, tops=[];
  for(const g of D.games){ if(!started(g)) continue; const t=g.state==="post"?topsOf(g):liveTops(g); if(!t) continue;
    for(const x of t){ if(x.pts>best){ best=x.pts; tops=[x]; } else if(x.pts===best && !tops.some(y=>y.id===x.id)) tops.push(x); } }
  const topIds=new Set(tops.map(x=>String(x.id))), v=dpValue(day);
  const groups={}; for(const u of us){ const d=D.daily[u]; if(!d?.dayPlayerId) continue; (groups[d.dayPlayerId] ||= {id:d.dayPlayerId, name:d.dayPlayerName, us:[]}).us.push(u); }
  const gl=Object.values(groups).sort((a,b)=>topIds.has(String(b.id))-topIds.has(String(a.id)) || b.us.length-a.us.length);
  const hits=gl.filter(x=>topIds.has(String(x.id))).reduce((t,x)=>t+x.us.length,0);
  const dpHead = tops.length ? `${tops.map(x=>`${faceImg(x.id,"nx-f")}<b>${esc(surname(x.name))}</b>`).join(" ")}<small>${best} sayı</small>` : `<small>maçlar başlayınca</small>`;
  const dpSt = !tops.length ? "" : allFinal ? (hits?`<span class="nx-pill ok">${hits} kişi bildi</span>`:`<span class="nx-pill">kimse bilemedi</span>`) : `<span class="nx-pill now">şu an önde</span>`;
  const dpRows = gl.map(x=>{ const hit=topIds.has(String(x.id));
    const st = hit ? (allFinal?`<b class="nx-st ok">+${v}</b>`:`<b class="nx-st now">önde</b>`) : (allFinal?`<b class="nx-st no">0</b>`:`<b class="nx-st"></b>`);
    return row(hit?"hit":"", `${faceImg(x.id,"nx-f")}<span class="nx-l">${esc(surname(x.name))}</span>`, x.us, st); }).join("");
  // gecenin sorusu
  const q=questionOf(day), r=questionResult(day), lbl=a=>a==="y"?"Evet":"Hayır";
  const qRows=["y","n"].map(a=>{ const l=us.filter(u=>D.daily[u]?.q===a), ok=r?.final ? a===r.ans : null;
    return row(ok===true?"hit":ok===false?"miss":"", `<span class="nx-l">${lbl(a)}${ok===true?" ✓":""}</span>`, l, ok===true?`<b class="nx-st ok">+1</b>`:ok===false?`<b class="nx-st no">0</b>`:`<b class="nx-st"></b>`); }).join("");
  const dpNo=us.filter(u=>!D.daily[u]?.dayPlayerId).length, qNo=us.filter(u=>!D.daily[u]?.q).length;
  return `<div class="b-gr nx">
    <div class="nx-h"><span class="nx-t">⭐ Günün oyuncusu <small>+${v}</small></span><span class="nx-r">${dpHead}${dpSt}</span></div>${dpRows}
    <div class="nx-h nx-h2"><span class="nx-t">❓ Gecenin sorusu <small>+1</small></span><span class="nx-r">${r?.final?`<span class="nx-pill ok">Cevap: ${lbl(r.ans)}</span>`:`<span class="nx-pill">gece sürüyor</span>`}</span></div>
    <p class="nx-q">${q.t}</p>${qRows}
    ${dpNo||qNo?`<small class="nx-none">${[dpNo?`${dpNo} kişi oyuncu seçmedi`:"", qNo?`${qNo} kişi soruyu cevaplamadı`:""].filter(Boolean).join(" · ")}</small>`:""}</div>`;
}
function renderAyrisma(){
  const day=tahDay(), D=S.days[day];
  const isDef = day===tahDefault();
  $("#ayrDay").innerHTML = `<span class="th-nav"><button class="btn sm" data-thd="-1" type="button" aria-label="Önceki gece">‹</button><span>${dayNice(day,{day:"numeric",month:"long"})} gecesi</span><button class="btn sm" data-thd="1" type="button" aria-label="Sonraki gece" ${isDef?"disabled":""}>›</button>${isDef?"":`<button class="linkish" data-thd="0" type="button">Son gece</button>`}</span>`;
  $("#ayrDay").onclick = e => { const b=e.target.closest("[data-thd]"); if(!b || b.disabled) return; const v=+b.dataset.thd; S.thDay = v===0 ? null : shiftDay(day, v); if(S.thDay && S.thDay>=tahDefault()) S.thDay=null; renderAyrisma(); };
  if(!D){ $("#ayrisma").innerHTML=`<div class="note">Yükleniyor…</div>`; loadDay(day).then(()=>{ if(yTab("ayrisma")) renderAyrisma(); }).catch(()=>{ $("#ayrisma").innerHTML=`<div class="note">Maçlara şu an ulaşılamıyor.</div>`; }); return; }
  if(!D.games.length){ $("#ayrisma").innerHTML=`<div class="note">Bu gece maç yok.</div>`; return; }
  const pts=dayPoints(day);
  const sideBox = (g, side, picks) => {
    const t=g[side], o=side==="home"?g.away:g.home;
    const ps=picks.filter(x=>x[1].winner===t.abbr).map(x=>[...x, g.state!=="pre"?scorePick(g,x[1],D.daily[x[0]]?.confGame===g.id).pts:0]).sort((a,b)=>b[2]-a[2]);
    const diff=(t.score??0)-(o.score??0);
    const cls = g.state==="post" ? (diff>0?"won":"lost") : g.state==="in" && diff>0 ? "leading" : "";
    const who = ps.map(([u,p])=>{
      const cf=D.daily[u]?.confGame===g.id, r = g.state!=="pre" ? scorePick(g,p,cf) : null;
      return `<div class="fo-p" data-hsu="${u}" title="${esc(pname(u))} · tahmin geçmişi">${avatar(u,"sm")}<span class="fo-pi"><b style="color:${col(u)}">${esc(pname(u))}${cf?' <span class="star">★</span>':""}</b><small>+${p.margin} fark${r?.m===2?' <span title="Nokta atışı: fark tam bilindi">🎯</span>':""} · ${faceImg(p.scorerId,"fo-face")}${esc(p.scorerName)}</small></span>${r&&(g.state==="post"||g.state==="in")?`<span class="pt-badge ${r.pts>0?"pos":r.pts<0?"neg":"zero"}">${r.pts>0?"+":""}${r.pts}</span>`:""}</div>`;
    }).join("") || `<small class="muted fo-none">kimse seçmedi</small>`;
    return `<div class="fo-side ${cls}" style="--tc:${tcol(t.abbr)}"><div class="fo-tm"><img src="${t.logo||LOGO_SMALL(t.abbr)}" alt=""><span><b>${escA(t.abbr)}</b><small>${esc(t.name)}</small></span>${g.state!=="pre"?`<span class="fo-sc">${t.score??""}</span>`:""}</div>${who}
      ${cls==="won"?(ps.length && ps.length*2<picks.length?'<span class="fo-flag minor">Azınlıkta kaldı, haklı çıktı</span>':'<span class="fo-flag">Haklı çıktı</span>'):cls==="leading"?'<span class="fo-flag lead">Şu an önde</span>':""}</div>`;
  };
  const order = g => g.state==="in" ? 0 : g.state==="post" ? 1 : 2;
  const games=[...D.games].sort((a,b)=>order(a)-order(b) || a.start-b.start);
  const fu = S.thFilter && S.order.includes(S.thFilter) ? S.thFilter : null;
  const chips = `<div class="chips th-f"><button class="chip" data-thf="" aria-pressed="${!fu}">Herkes</button>${S.order.map(u=>`<button class="chip" data-thf="${u}" aria-pressed="${fu===u}" style="--pc:${col(u)}">${esc(pname(u))}</button>`).join("")}</div>`;
  const fin=D.games.filter(g=>g.state==="post");
  let summary="";
  if(fin.length){
    let best=null; const wrong={}, teamCnt={}; let bn=0, bok=0;
    for(const g of D.games.filter(started)) for(const u of S.order){ const p=D.picks[g.id]?.[u]; if(!p) continue; teamCnt[p.winner]=(teamCnt[p.winner]||0)+1;
      if(g.state!=="post") continue; const cf=D.daily[u]?.confGame===g.id, r=scorePick(g,p,cf);
      if(!best || r.pts>best.r.pts) best={u,g,r,p}; if(!(r.w>0)) wrong[u]=(wrong[u]||0)+1; if(cf){ bn++; bok+=r.w>0; } }
    const wm=Math.max(0,...Object.values(wrong)), wu=Object.keys(wrong).filter(u=>wrong[u]===wm);
    const tt=Object.entries(teamCnt).sort((a,b)=>b[1]-a[1])[0];
    const it=(ico,l,v)=>`<div class="ns-i"><span class="ns-ic">${ico}</span><span><small>${l}</small><b>${v}</b></span></div>`;
    summary=`<div class="ns">${[
      best&&best.r.pts>0 ? it("🏆","En iyi tahmin",`<span style="color:${col(best.u)}">${esc(pname(best.u))}</span> +${best.r.pts} · ${escA(best.g.away.abbr)}-${escA(best.g.home.abbr)}`) : "",
      wm ? it("😬","En çok yanılan",`${wu.map(u=>`<span style="color:${col(u)}">${esc(pname(u))}</span>`).join(", ")} · ${wm} maç`) : "",
      tt ? it(`<img src="${LOGO_SMALL(tt[0])}" alt="">`,"En çok seçilen",`${esc(tt[0])} · ${tt[1]} kez`) : "",
      bn ? it("★","Bankolar",`${bok}/${bn} tuttu`) : "",
      (()=>{ const up=fin.map(g=>{ const w=(g.home.score??0)>(g.away.score??0)?g.home:g.away, h=homeProb(g); if(h==null) return null; const pr=w.abbr===g.home.abbr?h:1-h; return pr<=0.33 ? {g,w,pr} : null; }).filter(Boolean).sort((a,b)=>a.pr-b.pr)[0];
        if(!up) return ""; const who=S.order.filter(u=>D.picks[up.g.id]?.[u]?.winner===up.w.abbr);
        return it(`<img src="${LOGO_SMALL(up.w.abbr)}" alt="">`,"Gecenin sürprizi",`${escA(up.w.abbr)} kazandı (ESPN %${Math.round(up.pr*100)}) · ${who.length?`bilen: ${who.map(u=>`<span style="color:${col(u)}">${esc(pname(u))}</span>`).join(", ")}`:"kimse bilemedi"}`); })()].join("")}</div>`;
  }
  const board = summary + `<div class="th-board">${[...S.order].sort((a,b)=>(pts[b]?.pts??0)-(pts[a]?.pts??0)).map(u=>`<div class="th-u" style="--pc:${col(u)}">${avatar(u,"sm")}<b>${esc(pname(u))}</b><span class="tnum">${pts[u]?.pts??0}</span></div>`).join("")}</div>`;
  const card = g=>{
    if(!started(g)){
      const done=S.order.filter(u=>D.progress?.[u]?.has(g.id));
      return `<div class="faceoff wait${g.cup?" cup":""}">${g.cup?`<div class="cup-band">${cupTag(g)}</div>`:""}<div class="fo-h"><span>${esc(g.away.name)} @ ${esc(g.home.name)}</span><small>${timeTR(g.start)}</small></div>
        <div class="fo-wait"><span>Seçimler <b>${timeTR(g.lock)}</b>'de açılır</span><span class="fo-done">${done.map(u=>avatar(u,"sm")).join("")}<small>${done.length}/${S.order.length} tahmin yaptı</small></span></div></div>`;
    }
    const picks = S.order.filter(u=>!fu || u===fu).map(u=>[u, D.picks[g.id]?.[u]]).filter(x=>x[1]);
    const none = S.order.filter(u=>(!fu || u===fu) && !D.picks[g.id]?.[u]);
    const same = picks.length>1 && new Set(picks.map(x=>x[1].winner)).size===1;
    const st = g.state==="in"?`<span class="badge-live">Canlı</span> ${gameStatusTR(g)}`:gameStatusTR(g);
    const tops = g.state==="post" ? topsOf(g) : g.state==="in" ? liveTops(g) : null;
    const allPicks = S.order.map(u=>[u, D.picks[g.id]?.[u]]).filter(x=>x[1]);
    const myP=D.picks[g.id]?.[S.uid]; let vs="";
    if(myP && allPicks.length>2){ const same=allPicks.filter(x=>x[1].winner===myP.winner).length-1, others=allPicks.length-1;
      vs = same===0 ? `<span class="th-me alone">Sen tek başına ${escA(myP.winner)} dedin</span>` : same*2<others ? `<span class="th-me minor">Azınlıktasın (${same+1}/${allPicks.length})</span>` : ""; }
    return `<div class="faceoff ${g.state==="in"?"is-live":""}${g.cup?" cup":""}">${g.cup?`<div class="cup-band">${cupTag(g)}</div>`:""}<button class="fo-h fo-hb" data-box="${g.id}" type="button" title="Kutu skoru"><span>${esc(g.away.name)} @ ${esc(g.home.name)}${same?' <small class="fo-same">herkes aynı tarafta</small>':""}${vs}</span><small>${st} ›</small></button>
      ${shareBar(D,g)}<div class="fo-body">${sideBox(g,"away",picks)}<div class="fo-vs"><span>VS</span></div>${sideBox(g,"home",picks)}</div>
      ${g.state!=="pre"?(()=>{ const df=Math.abs((g.home.score??0)-(g.away.score??0)), b=bucketOf(g,df), lead=(g.home.score??0)>(g.away.score??0)?g.home.abbr:g.away.abbr;
        return `<div class="fo-res"><div class="fo-ri"><small>${g.state==="post"?"Fark":"Şu anki fark"}</small><b>${df ? `${esc(lead)} +${df}` : "Eşit"}</b><span class="fo-bar">${df && !isRules2(g)?`${b} baremi`:""}</span></div>
          <div class="fo-ri"><small>${g.state==="post"?"En skorer":"Şu an en skorer"}</small><b class="fo-tops">${tops?tops.map(x=>`<span>${esc(x.name)}</span>`).join(""):"—"}</b><span class="fo-bar">${tops&&tops.length>1?"eşit · ":""}${tops?`${tops[0].pts} sayı`:""}</span></div></div>`; })():""}
      ${none.length?`<div class="fo-foot"><span class="muted">Tahmin yapmayan: ${none.map(u=>`<button class="linkish fo-hs" data-hsu="${u}" type="button">${esc(pname(u))}</button>`).join(", ")}</span></div>`:""}</div>`;
  };
  const grp = (t, list, open=true) => list.length ? `<details class="th-grp" ${open?"open":""}><summary><b>${t}</b><span>${list.length} maç</span></summary><div class="split">${list.map(card).join("")}</div></details>` : "";
  const html = grp("Canlı", games.filter(g=>g.state==="in")) + grp("Biten", games.filter(g=>g.state==="post"))
    + grp("Kilitte / başlamadı", games.filter(g=>g.state==="pre"), !games.some(g=>g.state!=="pre"));
  const next = day!==S.today && S.days[S.today]?.games.length ? `<div class="note" style="margin-top:12px">Bu gecenin seçimleri ilk maçın kilidiyle (${timeTR(S.days[S.today].games[0].lock)}) burada görünmeye başlar.</div>` : "";
  $("#ayrisma").innerHTML = board + (BETA.on ? nightExtrasHTML(day, D, fu) : "") + chips + html + next;
  $("#ayrisma").onclick = e => { const bx=e.target.closest("[data-box]"); if(bx){ const g=D.games.find(x=>x.id===bx.dataset.box); if(g) openBox(g); return; }
    const h=e.target.closest("[data-hsu]"); if(h) openHistory(h.dataset.hsu); };
  $("#ayrisma .th-f").onclick = e => { const b=e.target.closest("[data-thf]"); if(!b) return; S.thFilter=b.dataset.thf||null; renderAyrisma(); };
}

/* ====================================================== sezon grafiği ve gece takvimi */
function dayWinner(d){
  const p=dayPoints(d);
  if(!S.order.some(u=>p[u]?.n)) return null;
  if(S.order.some(u=>p[u] && !p[u].final)) return {st:"live"};
  const nv=u=>p[u] ? p[u].pts-(p[u].bon||0) : -99;   // devamlılık bonusu gece birinciliğine sayılmaz
  const best=Math.max(...S.order.map(nv)); const w=S.order.filter(u=>nv(u)===best);
  return w.length===1 ? {st:"w", u:w[0], pts:best} : {st:"t", pts:best};
}
function spreadLabels(items, gap, top, bottom){
  const a=[...items].sort((p,q)=>p.y-q.y);
  for(let i=0;i<a.length;i++) a[i].ly=Math.max(a[i].y, i?a[i-1].ly+gap:top);
  for(let i=a.length-1;i>=0;i--) a[i].ly=Math.min(a[i].ly, i<a.length-1?a[i+1].ly-gap:bottom);
  return a;
}
function rankChart(){
  const days=[...allDays()].reverse(); if(days.length<2 || S.order.length<2) return "";
  const cum={}, rk={}; S.order.forEach(u=>{cum[u]=0; rk[u]=[];});
  for(const d of days){ const p=dayPoints(d); S.order.forEach(u=>cum[u]+=p[u]?.pts||0);
    const r=[...S.order].sort((a,b)=>cum[b]-cum[a]); r.forEach((u,i)=>{ const same=r.findIndex(x=>cum[x]===cum[u]); rk[u].push(same+1); }); }
  const N=S.order.length, W=600, H=Math.max(150, 26*N+30), L=26, R=90, T=14, B=24, n=days.length;
  const x=i=>L+(W-L-R)*(n===1?0:i/(n-1)), y=r=>T+(H-T-B)*(r-1)/Math.max(1,N-1);
  let g=""; for(let r=1;r<=N;r++) g+=`<line x1="${L}" x2="${W-R}" y1="${y(r)}" y2="${y(r)}" class="gl"/><text x="2" y="${y(r)+4}" class="gt">${r}.</text>`;
  const me=S.uid, rv=S.players[S.uid]?.rival;
  const lines=S.order.map(u=>{ const hi=u===me||u===rv; return `<polyline points="${rk[u].map((r,i)=>`${x(i).toFixed(1)},${y(r).toFixed(1)}`).join(" ")}" fill="none" stroke="${col(u)}" stroke-width="${hi?4:2.5}" opacity="${hi||!rv?1:.55}" stroke-linejoin="round" stroke-linecap="round"/>
    <circle cx="${x(n-1)}" cy="${y(rk[u][n-1])}" r="5" fill="${col(u)}" stroke="var(--panel)" stroke-width="2"/>`; }).join("")
    + spreadLabels(S.order.map(u=>({u, y:y(rk[u][n-1])+4})), 17, T+4, H-B+2).map(o=>`${Math.abs(o.ly-o.y)>3?`<line x1="${x(n-1)+6}" y1="${o.y-4}" x2="${x(n-1)+9}" y2="${o.ly-4}" stroke="${col(o.u)}" stroke-width="1" opacity=".6"/>`:""}<text x="${x(n-1)+10}" y="${o.ly}" class="el el-s" fill="${col(o.u)}">${esc(pname(o.u))}</text>`).join("");
  const dl=d=>dayNice(d,{day:"numeric",month:"short"});
  return `<div class="sec-title"><h2>Sıralama grafiği</h2><span class="aside">her gecenin sonunda kaçıncıydın</span></div>
    <div class="box chart"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Gece gece sıralama">${g}${lines}
    <text x="${L}" y="${H-6}" class="gt">${dl(days[0])}</text><text x="${W-R}" y="${H-6}" class="gt" text-anchor="end">${dl(days[n-1])}</text></svg></div>`;
}
// Sezon yarışı: gece gece toplam puanla çubuklar yarışır
function raceData(){
  const days=[...allDays()].reverse(); const cum={}; S.order.forEach(u=>cum[u]=0);
  return days.map(d=>{ const p=dayPoints(d); S.order.forEach(u=>cum[u]+=p[u]?.pts||0); return {d, v:{...cum}}; });
}
function raceHTML(){
  if(S.order.length<2 || allDays().length<2) return "";
  return `<div class="sec-title"><h2>Sezon yarışı</h2><button class="btn sm" id="raceBtn" type="button">▶ Oynat</button></div><div class="box race" id="race">${raceFrame(raceData().at(-1))}</div>`;
}
function raceFrame(f){
  const rk=[...S.order].sort((a,b)=>f.v[b]-f.v[a]), max=Math.max(1,...Object.values(f.v));
  return `<div class="rc-day">${dayNice(f.d,{day:"numeric",month:"long"})}</div><div class="rc-rows" style="height:${S.order.length*30}px">${S.order.map(u=>{ const i=rk.indexOf(u);
    return `<div class="rc-r" data-rcu="${u}" style="transform:translateY(${i*30}px)"><span class="rc-n">${esc(pname(u))}</span><span class="rc-b"><i style="width:${Math.max(2,f.v[u]/max*100)}%;background:${col(u)}"></i></span><b class="tnum">${f.v[u]}</b></div>`; }).join("")}</div>`;
}
function playChart(){
  const box=$("#chartSvg"), btn=$("#chartPlay"); if(!box) return;
  if(playChart.t){ clearInterval(playChart.t); playChart.t=null; box.innerHTML=seasonChart(0,true); btn.textContent="▶ Oynat"; return; }
  const N=allDays().length; let i=1; btn.textContent="■ Durdur"; box.innerHTML=seasonChart(i,true);
  playChart.t=setInterval(()=>{ i++; if(i>N || !$("#chartSvg")){ clearInterval(playChart.t); playChart.t=null; if($("#chartPlay")) $("#chartPlay").textContent="▶ Tekrar"; return; } $("#chartSvg").innerHTML=seasonChart(i,true); }, 700);
}
function playRace(){
  const box=$("#race"); if(!box || playRace.t) return; const F=raceData(); let i=0;
  box.innerHTML=raceFrame(F[0]); $("#raceBtn").textContent="■ Durdur";
  const step=()=>{ i++; if(i>=F.length || !$("#race")){ clearInterval(playRace.t); playRace.t=null; if($("#raceBtn")) $("#raceBtn").textContent="▶ Tekrar"; return; }
    const f=F[i], rk=[...S.order].sort((a,b)=>f.v[b]-f.v[a]), max=Math.max(1,...Object.values(f.v));
    box.querySelector(".rc-day").textContent=dayNice(f.d,{day:"numeric",month:"long"});
    for(const u of S.order){ const r=box.querySelector(`[data-rcu="${u}"]`); if(!r) continue; r.style.transform=`translateY(${rk.indexOf(u)*30}px)`; r.querySelector("i").style.width=Math.max(2,f.v[u]/max*100)+"%"; r.querySelector("b").textContent=f.v[u]; } };
  playRace.t=setInterval(step, 900);
}
function seasonChart(upto, bare){
  const daysAll=[...allDays()].reverse();
  if(daysAll.length<2) return "";
  const days = upto ? daysAll.slice(0, upto) : daysAll;
  const cum={}, series={}; S.order.forEach(u=>{cum[u]=0; series[u]=[0];});
  for(const d of days){ const p=dayPoints(d); for(const u of S.order){ cum[u]+=p[u]?.pts||0; series[u].push(cum[u]); } }
  const W=600, H=210, L=8, R=64, T=12, B=26, n=days.length;
  // ölçek her zaman bütün sezona göre (oynatırken eksenler zıplamasın)
  const fc={}, fs=[]; S.order.forEach(u=>fc[u]=0); for(const d of daysAll){ const p=dayPoints(d); for(const u of S.order){ fc[u]+=p[u]?.pts||0; fs.push(fc[u]); } }
  const N=daysAll.length, max=Math.max(4,...fs), min=Math.min(0,...fs);
  const x=i=>L+(W-L-R)*i/N, y=v=>T+(H-T-B)*(1-(v-min)/(max-min||1));
  const step=Math.max(1,Math.ceil(max/4/5)*5);
  let g=""; for(let v=0; v<=max; v+=step) g+=`<line x1="${L}" x2="${W-R}" y1="${y(v)}" y2="${y(v)}" class="gl"/>${v?`<text x="${L}" y="${y(v)-4}" class="gt">${v}</text>`:""}`;
  const ranked=[...S.order].sort((a,b)=>cum[b]-cum[a]);
  const lines=ranked.slice().reverse().map(u=>{
    const pts=series[u].map((v,i)=>`${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(" ");
    const lx=x(n), ly=y(cum[u]);
    return `<polyline points="${pts}" fill="none" stroke="${col(u)}" stroke-width="3" stroke-linejoin="round" stroke-linecap="round" class="ln"/>
      <circle cx="${lx}" cy="${ly}" r="5" fill="${col(u)}" stroke="var(--panel)" stroke-width="2"/>`;
  }).join("");
  // uç etiketleri üst üste binmesin
  const vals=[...new Set(ranked.map(u=>cum[u]))];
  const labels=spreadLabels(vals.map(v=>({v, us:ranked.filter(u=>cum[u]===v), y:y(v)+4})), 17, T+6, H-B+4).map(o=>o.us.length===1
    ? `<text x="${W-R+8}" y="${o.ly}" class="el" fill="${col(o.us[0])}">${o.v}</text>`
    : `<text x="${W-R+8}" y="${o.ly}" class="el" fill="var(--muted)">${o.v}<tspan class="el-n" dx="3">×${o.us.length}</tspan></text>`).join("");
  const dl=d=>dayNice(d,{day:"numeric",month:"short"});
  const svg = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Sezon boyunca toplam puan">${g}${lines}${labels}
    <text x="${L}" y="${H-6}" class="gt">${dl(days[0])}</text><text x="${W-R}" y="${H-6}" class="gt" text-anchor="end">${dl(days[n-1])}</text></svg>`;
  if(bare) return svg;
  return `<div class="sec-title"><h2>Sezon grafiği</h2><span class="aside">gece gece toplam puan</span></div>
    <div class="box chart"><div id="chartSvg">${svg}</div>
    <div class="chart-leg">${ranked.map(u=>`<span class="pn"><i style="background:${col(u)}"></i>${esc(pname(u))}</span>`).join("")}</div></div>`;
}
function nightCalendar(){
  const start=leagueStart()||"20261020";
  if(S.today<start) return "";
  const first=weekKey(start);
  const weeks=[]; for(let wk=first; wk<=S.today; wk=shiftDay(wk,7)) weeks.push(wk);
  const cell=d=>{
    if(d<start || d>S.today) return `<span class="cc out"></span>`;
    const w=dayWinner(d), tip=dayNice(d,{day:"numeric",month:"short",weekday:"short"});
    if(!w) return `<span class="cc none" title="${tip}: oynanmadı"></span>`;
    if(w.st==="live") return `<button class="cc live" data-day="${d}" title="${tip}: sürüyor"></button>`;
    if(w.st==="t") return `<button class="cc tie" data-day="${d}" title="${tip}: berabere"></button>`;
    return `<button class="cc" data-day="${d}" style="background:${col(w.u)}" title="${tip}: ${esc(pname(w.u))} kazandı"></button>`;
  };
  const rows=["Pzt","","Çar","","Cum","","Paz"].map((lb,r)=>`<span class="cl">${lb}</span>${weeks.map(wk=>cell(shiftDay(wk,r))).join("")}`).join("");
  const months=weeks.map((wk,i)=>{ const m=dayNice(wk,{month:"short"}); return i===0||m!==dayNice(weeks[i-1],{month:"short"})?`<span>${m}</span>`:"<span></span>"; }).join("");
  const counts={}; S.order.forEach(u=>counts[u]=0); let ties=0;
  for(const d of allDays()){ const w=dayWinner(d); if(w?.st==="w") counts[w.u]++; else if(w?.st==="t") ties++; }
  return `<div class="sec-title"><h2>Gece takvimi</h2><span class="aside">her kare bir gece</span></div>
    <div class="box"><div class="cal-wrap"><div class="cal" style="--wk:${weeks.length}"><span></span>${months}${rows}</div></div>
    <div class="chart-leg">${S.order.map(u=>`<span class="pn"><i style="background:${col(u)}"></i>${esc(pname(u))} ${counts[u]}</span>`).join("")}<span class="pn"><i style="background:var(--amber)"></i>Berabere ${ties}</span><span class="pn"><i class="none"></i>Oynanmadı</span></div></div>`;
}

/* ====================================================== sezon verisi: kayıtlar, rozetler, ödüller */
// Bir oyuncunun biten maçlardaki bütün tahmin kayıtları (arşiv + henüz arşive girmemiş canlı günler)
function userRecs(u){
  const recs=[];
  for(const [gid,row] of Object.entries(S.arch.scores.games||{})){ const r=row[u], g=S.arch.games[gid]; if(r?.pick && g) recs.push({gid, day:g.day, start:g.start, home:g.home, away:g.away, winner:g.winner, r}); }
  for(const day of [S.today, shiftDay(S.today,-1)]){
    const D=S.days[day]; if(!D || !inLeague(day)) continue;
    for(const g of D.games){ if(g.state!=="post" || S.arch.scores.games?.[g.id]?.[u]) continue; const p=D.picks[g.id]?.[u]; if(!p) continue;
      const c=D.daily[u]?.confGame===g.id, r=scorePick(g,p,c);
      recs.push({gid:g.id, day, start:g.start.toISOString(), home:g.home, away:g.away, winner:(g.home.score>g.away.score?g.home.abbr:g.away.abbr), r:{...r,c,pick:{w:p.winner,m:p.margin,s:p.scorerName}}}); }
  }
  return recs.sort((a,b)=>String(a.start).localeCompare(String(b.start)));
}
const pickW = (u, gid) => S.arch.scores.games?.[gid]?.[u]?.pick?.w ?? Object.values(S.days).find(D=>D.picks?.[gid])?.picks[gid]?.[u]?.winner ?? null;
function nightsOf(){ return [...allDays()].reverse().map(d=>({d, w:dayWinner(d), p:dayPoints(d)})).filter(x=>x.w && x.w.st!=="live"); }
const monthKey = d => d.slice(0,6);
const monthName = k => parseYmd(k+"01").toLocaleDateString(LOC,{timeZone:"UTC",month:"long",year:"numeric"});
function monthTable(){
  const m={};
  for(const d of allDays()){ const p=dayPoints(d), k=monthKey(d); m[k] ||= {pts:{}, live:false}; for(const u of S.order) m[k].pts[u]=(m[k].pts[u]||0)+(p[u]?.pts||0); if(S.order.some(u=>p[u] && !p[u].final)) m[k].live=true; }
  return m;
}
/* ====================================================== rozetler (1.26.0)
   Her rozet ailesinin seviyeleri var (ör. Kazanan avcısı 1–8). Her seviye ayrı bir rozettir ve bir kademe taşır:
   bronz 1, gümüş 2, altın 4, platin 7, efsane 12 rozet puanı. Rozet puanı ana sıralamadan ayrı tutulur.
   Hepsi eldeki verilerden hesaplanır (Firestore'dan ek okuma yok); giriş günleri players.vd listesinden gelir. */
// Seviyeli rozetler Bronz → Gümüş → Altın (→ Platin); tek seferlik rozetler ayrı: "Özel" (+3)
const BTIER = {b:{n:"Bronz",p:1}, g:{n:"Gümüş",p:2}, a:{n:"Altın",p:4}, p:{n:"Platin",p:7}, o:{n:"Özel",p:3}};
const BCATS = [["tahmin","🎯","Tahmin ustalığı"],["surpriz","🍀","Sürpriz ve şans"],["seri","🔥","Seriler"],["zafer","🏆","Zaferler"],["odul","🎖️","Ödüller"],["takim","🏟️","Takım uzmanlıkları"],["oyuncu","⛹️","Oyuncu uzmanlıkları"],["devam","📆","Devamlılık"],["sosyal","🤝","Sosyal"],["eglence","😅","Eğlence (şanssızlık ve şaka rozetleri)"]];
// [id, kategori, ikon, ad, eşikler, açıklama(t), ölçüt, kademeler (isteğe bağlı)]
// En fazla 3 seviye (Bronz → Gümüş → Altın); tek seviyeli olanların kademesi elle verilir. Çeşitlilik seviyeyle değil farklı rozetlerle.
const BFAM = [
  ["kazanan","tahmin","✅","Kazanan avcısı",[25,100,500],t=>`${t} maçın kazananını bil`, s=>s.w],
  ["fark","tahmin","📏","Fark bilgini",[10,50,150],t=>`${t} maçın farkını (±3) bil`, s=>s.m],
  ["nokta","tahmin","🎯","Nokta atışı",[1,5,20],t=>`${t} maçın farkını tam bil`, s=>s.mx],
  ["skorer","tahmin","🏀","Skorer avcısı",[10,50,150],t=>`${t} maçın en skorerini bil`, s=>s.s],
  ["kusursuz","tahmin","💯","Kusursuz maç",[1,5,20],t=>`${t} maçta kazanan, fark ve en skoreri birlikte bil`, s=>s.full],
  ["kahin","tahmin","🔮","Kâhin",[1,5],t=>`${t} gece bütün maçların kazananını bil (en az 3 maç)`, s=>s.kahin, "ap"],
  ["farkgece","tahmin","📐","Fark ustası",[1,5],t=>`${t} gece en az 3 maçın farkını bil`, s=>s.farkGece],
  ["dp","tahmin","🌟","Keskin göz",[1,5,15],t=>`Günün oyuncusunu ${t} kez bil`, s=>s.dp],
  ["soru","tahmin","🦉","Bilge",[5,25,75],t=>`Gecenin sorusunu ${t} kez bil`, s=>s.q],
  ["banko","tahmin","⭐","Banko ustası",[5,25,75],t=>`${t} bankoyu tuttur`, s=>s.bOk],
  ["evsahibi","tahmin","🏠","Ev sahibi dostu",[25,100],t=>`Ev sahibinin kazandığı ${t} maçı bil`, s=>s.home],
  ["deplasman","tahmin","✈️","Deplasman fatihi",[25,100],t=>`Deplasman takımının kazandığı ${t} maçı bil`, s=>s.away],
  ["ezici","tahmin","🔨","Ezici galibiyet",[1,5],t=>`${BLOW_M} ve üstü farkla biten ${t} maçın farkını bil`, s=>s.blowM],
  ["cekismeli","tahmin","⚔️","Çekişmeli maç",[5,25],t=>`5 ve altı farkla biten ${t} maçın farkını bil`, s=>s.tightM],
  ["kirk","tahmin","💥",IS_EL?"30'luk gece":"40'lık gece",[1,3],t=>`En skoreri ${BIG_PTS}+ sayı atan ${t} maçta en skoreri bil`, s=>s.s40],
  ["ucleme","tahmin","🎩","Skorer üçlemesi",[1,5],t=>`${t} gece en az 3 maçın en skorerini bil`, s=>s.s3night],
  ["kombo","tahmin","🎰","Üçlü kombo",[1],t=>`Aynı gece banko, günün oyuncusu ve gecenin sorusunu birlikte bil`, s=>s.combo, "p"],
  ["ligturu","tahmin","🗺️","Lig turu",[IS_EL?20:30],t=>`${IS_EL?20:30} takımın hepsini en az bir kez doğru kazanan seç`, s=>s.teams, "a"],
  ...(IS_EL?[]:[["kupa","tahmin","🏅","Büyük sahne",[1,10],t=>`NBA Kupası ya da playoff'ta ${t} maçın kazananını bil`, s=>s.cup]]),
  ["surpriz","surpriz","🎲","Sürpriz avcısı",[5,25,75],t=>`${IS_EL?"Kazanma":"ESPN"} şansı %33 ve altı ${t} kazananı bil`, s=>s.sur],
  ["deprem","surpriz","🌋","Deprem",[1,5,15],t=>`${IS_EL?"Kazanma":"ESPN"} şansı %20 ve altı ${t} kazananı bil`, s=>s.sur3],
  ["tek","surpriz","🦄","Tek doğru",[1,5,15],t=>`Ligde yalnızca senin bildiğin ${t} maç kazananı`, s=>s.onlyW],
  ["tekskorer","surpriz","🔭","Tek görüş",[1,5],t=>`En skoreri ligde yalnızca sen bil, ${t} kez`, s=>s.onlyS],
  ["yazitura","surpriz","🪙","Yazı tura",[5,20],t=>`2 sayı ya da daha az farkla biten ${t} maçın kazananını bil`, s=>s.close],
  ["uzatma","surpriz","⏱️","Uzatma ustası",[1,5],t=>`Uzatmaya giden ${t} maçın kazananını bil`, s=>s.ot],
  ["cesur","surpriz","🦁","Cesur banko",[1,5],t=>`${IS_EL?"Kazanma":"ESPN"} şansı %33 ve altı bir takımı bankoya koyup ${t} kez tuttur`, s=>s.braveB],
  ["ortak","surpriz","🤝","Ortaklık",[1],t=>`Gece birinciliğini paylaş`, s=>s.tieWin, "b"],
  ["kilpayi","surpriz","🤏","Kıl payı",[1,3],t=>`${t} geceyi tek puan farkla kazan`, s=>s.nightBy1],
  ["seriw","seri","🔥","Alev aldı",[5,10,20],t=>`Üst üste ${t} maçın kazananını bil`, s=>s.wRun],
  ["serib","seri","💫","Banko serisi",[3,6,10],t=>`Üst üste ${t} bankoyu tuttur`, s=>s.bRun],
  ["serig","seri","🌙","Gece kralı",[2,3,5],t=>`Üst üste ${t} gece kazan`, s=>s.nRun, "gap"],
  ["serio","seri","🗓️","Durmak yok",[7,30],t=>`Üst üste ${t} gece kendin tahmin yap`, s=>s.playRun],
  ["gece","zafer","🏆","Gecenin kazananı",[1,10,25],t=>`${t} gece tek başına birinci ol`, s=>s.nWins],
  ["zirve","zafer","⛰️","Zirvede",[1,7,30],t=>`${t} gece sonunda genel sıralamada tek başına lider ol`, s=>s.leadN],
  ["roket","zafer","🛫","Roket",[1,3],t=>`Bir gecede genel sıralamada en az 3 basamak yüksel (${t} kez)`, s=>s.climb],
  ["rekor","zafer","🚀","Büyük gece",[20,30,40],t=>`Bir gecede ${t} puan topla`, s=>s.bestNight],
  ["toplam","zafer","💰","Puan kasası",[100,500,1000],t=>`Sezonda ${t} puana ulaş`, s=>s.total],
  ["w1","odul","🥇","Haftanın birincisi",[1,5],t=>`Haftayı ${t} kez birinci bitir`, s=>s.wk1, "ap"],
  ["w2","odul","🥈","Haftanın ikincisi",[1],t=>`Haftayı ikinci bitir`, s=>s.wk2, "g"],
  ["w3","odul","🥉","Haftanın üçüncüsü",[1],t=>`Haftayı üçüncü bitir`, s=>s.wk3, "b"],
  ["podyum","odul","🏁","Podyum müdavimi",[5],t=>`5 hafta ilk 3'te bitir`, s=>s.wkTop3, "p"],
  ["ay","odul","📅","Ayın şampiyonu",[1,3],t=>`${t} ayı birinci bitir`, s=>s.moWins, "ap"],
  ["a_top","odul","👑","Ayın tahmincisi",[1],t=>`Aylık ödüllerde "Ayın tahmincisi" ol`, s=>s.aw.top, "a"],
  ["a_banko","odul","★","Ayın banko ustası",[1],t=>`Aylık ödüllerde "Banko ustası" ol`, s=>s.aw.banko, "a"],
  ["a_surpriz","odul","🎯","Ayın sürpriz avcısı",[1],t=>`Aylık ödüllerde "Sürpriz avcısı" ol`, s=>s.aw.surpriz, "a"],
  ["a_skorer","odul","🔥","Ayın skorer ustası",[1],t=>`Aylık ödüllerde "Skorer ustası" ol`, s=>s.aw.skorer, "a"],
  ["a_fark","odul","📏","Ayın fark ustası",[1],t=>`Aylık ödüllerde "Fark ustası" ol`, s=>s.aw.fark, "a"],
  ["oynadi","devam","🎮","Sahada",[10,50,100],t=>`${t} gece kendin tahmin yap`, s=>s.played],
  ["tamgece","devam","🧩","Eksiksiz",[5,25,75],t=>`${t} gece bütün maçları, bankoyu, günün oyuncusunu ve soruyu doldur`, s=>s.fullNight],
  ["maraton","devam","🏃","Maraton",[1,5],t=>`En az ${MARA_N} maçlı ${t} gecede bütün maçları kendin tahmin et`, s=>s.marathon],
  ["hergun","devam","🌈","Haftanın her günü",[IS_EL?4:7],t=>`Haftanın ${IS_EL?4:7} farklı gününde kendin tahmin yap`, s=>s.weekdays, "g"],
  ["devamlilik","devam","📈","Devamlılık",[1,8],t=>`${t} hafta en az ${STREAK_N} gece kendin oyna`, s=>s.weeks4],
  ["girisseri","devam","🔁","Sadık ziyaretçi",[7,30,100],t=>`Üst üste ${t} gün siteye gir`, s=>s.visitRun],
  ["giris","devam","🚪","Müdavim",[30,100],t=>`${t} farklı gün siteye gir`, s=>s.visits],
  ["kidem","devam","🎖️","Kıdemli",[30,180],t=>`${t} gündür ligde ol`, s=>s.age],
  ["uzunvade","devam","🔭","Uzak görüş",[1,10],t=>`${t} uzun vade turunda tahmin yap`, s=>s.lt],
  ["davet","sosyal","🤝","Elçi",[1,5,15],t=>`Lige ${t} kişi getir`, s=>s.inv],
  ["akilhocasi","sosyal","🧑‍🏫","Akıl hocası",[1,3],t=>`Getirdiğin ${t} kişi en az 5 gece kendisi oynasın`, s=>s.mentor],
  ["rakip","sosyal","🥊","Kanlı bıçaklı",[1],t=>`Profilinden bir rakip seç`, s=>s.rival, "b"],
  ["profil","sosyal","🪪","Kimlik kartı",[1],t=>`Profilini tamamla: avatar, takım adı, favori takım ve hakkında yazısı`, s=>s.profile, "b"],
  ["sadik","eglence","💛","Sadık taraftar",[10,50],t=>`Favori takımını ${t} kez kazanan seç`, s=>s.loyal, "bg"],
  ["ihanet","eglence","🐍","İhanet",[1],t=>`Favori takımının maçında rakibini seç`, s=>s.betray, "b"],
  ["yanik","eglence","🔥","Banko kurbanı",[1,10],t=>`${t} bankonun yanması`, s=>s.bLost, "bg"],
  ["dip","eglence","🕳️","Kötü gece",[1],t=>`Bir gece ligin sonuncusu ol`, s=>s.lastN, "b"],
  ["kortalih","eglence","🙈","Kör talih",[1],t=>`Bir gecede bütün kazananları kaçır (en az 3 maç)`, s=>s.allWrong, "b"],
];
// Takım uzmanlıkları: her takım için ayrı rozet (o takımın maçlarında 10 kez doğru kazanan)
const TEAM_NICK = {ATL:"Hawks",BOS:"Celtics",BKN:"Nets",CHA:"Hornets",CHI:"Bulls",CLE:"Cavaliers",DAL:"Mavericks",DEN:"Nuggets",DET:"Pistons",GS:"Warriors",HOU:"Rockets",IND:"Pacers",LAC:"Clippers",LAL:"Lakers",MEM:"Grizzlies",MIA:"Heat",MIL:"Bucks",MIN:"Timberwolves",NO:"Pelicans",NY:"Knicks",OKC:"Thunder",ORL:"Magic",PHI:"76ers",PHX:"Suns",POR:"Trail Blazers",SA:"Spurs",SAC:"Kings",TOR:"Raptors",UTAH:"Jazz",WSH:"Wizards"};
for(const [a,n] of Object.entries(IS_EL ? EL_NICK : TEAM_NICK)) BFAM.push([`tm_${a}`,"takim",`<img class="bimg" src="${LOGO_SMALL(a)}" alt="">`,`${n} uzmanı`,[10],()=>`${n} maçlarında 10 kez kazananı doğru bil`, s=>s.teamW[a]||0, "g"]);
// Oyuncu uzmanlıkları: yıldızlar için ayrı rozet (maçın en skorerini o oyuncu olarak 3 kez doğru bil)
const BSTARS = [...STARS.slice(0,24), ...STARS.filter(x=>/Sengun/.test(x[1]))];
if(!IS_EL) for(const [id,n] of BSTARS) BFAM.push([`pl_${id}`,"oyuncu",`<img class="bimg pl" src="${HEADSHOT(id)}" alt="" loading="lazy">`,`${n} uzmanı`,[3],()=>`3 maçta en skoreri ${n} olarak doğru bil`, s=>s.plS[n.toLowerCase()]||0, "a"]);
const BTIERMAP = {1:"g",2:"ba",3:"bga"};
const bTierOf = (i,n,cat,ov) => n===1 ? "o" : ov ? ov[i] : BTIERMAP[n][i];
const BLIST = BFAM.flatMap(([id,cat,ico,name,th,desc,m,ov]) => th.map((t,i)=>({id:`${id}${i+1}`, fam:id, cat, ico, lvl:i+1, of:th.length, t, name:th.length>1?`${name} ${["I","II","III"][i]}`:name, base:name, desc:desc(t), tier:bTierOf(i,th.length,cat,ov)})));
const BADGES = BLIST;   // eski adla da kullanılıyor

// Lig genelinde bir kere hesaplanan bağlam (geceler, maç başına kim bildi)
function bctx(){
  const key=Object.keys(S.arch.scores.games||{}).length+"|"+allDays().length+"|"+S.order.length+"|"+S.today;
  if(S._bctx?.key===key) return S._bctx;
  const nights=nightsOf().slice().reverse();   // eskiden yeniye
  const gpd={}; for(const g of Object.values(S.arch.games||{})) if(inLeague(g.day)) gpd[g.day]=(gpd[g.day]||0)+1;
  const onlyW={}, onlyS={};
  for(const row of Object.values(S.arch.scores.games||{})){
    const okW=Object.entries(row).filter(([u,r])=>r?.pick && r.w>0).map(([u])=>u);
    const okS=Object.entries(row).filter(([u,r])=>r?.pick && r.s>0).map(([u])=>u);
    const nP=Object.values(row).filter(r=>r?.pick).length;
    if(nP>=3 && okW.length===1) onlyW[okW[0]]=(onlyW[okW[0]]||0)+1;
    if(nP>=3 && okS.length===1) onlyS[okS[0]]=(onlyS[okS[0]]||0)+1;
  }
  const wk={}; const curWk=weekKey(S.today);
  for(const [k,row] of Object.entries(S.arch.scores.weeks||{})){ if(k===curWk) continue; const v=Object.entries(row).filter(([x])=>S.order.includes(x)); if(!v.length) continue; const m=Math.max(...v.map(x=>x[1])); const w=v.filter(x=>x[1]===m); if(w.length===1 && m>0) wk[w[0][0]]=(wk[w[0][0]]||0)+1; }
  const mo={}; const mt=monthTable(), curM=monthKey(S.today);
  for(const [k,v] of Object.entries(mt)){ if(k===curM || v.live) continue; const m=Math.max(...S.order.map(x=>v.pts[x]||0)); const w=S.order.filter(x=>(v.pts[x]||0)===m); if(w.length===1 && m>0) mo[w[0]]=(mo[w[0]]||0)+1; }
  // gece gece genel sıralama: liderlik, yükselme, gecenin sonuncusu, paylaşılan birincilik
  const leadN={}, climb={}, lastN={}, tieWin={}, cum={}; let prevRank=null;
  for(const n of nights){
    for(const u of S.order) cum[u]=(cum[u]||0)+(n.p[u]?.pts||0);
    const r=[...S.order].sort((a,b)=>cum[b]-cum[a]), rank=Object.fromEntries(r.map((u,i)=>[u,1+r.filter(x=>cum[x]>cum[u]).length]));
    if(r.length>1 && cum[r[0]]>cum[r[1]]) leadN[r[0]]=(leadN[r[0]]||0)+1;
    if(prevRank) for(const u of S.order) if(prevRank[u]-rank[u]>=3) climb[u]=(climb[u]||0)+1;
    prevRank=rank;
    const pl=S.order.filter(u=>n.p[u]?.n>0); if(pl.length>=4){ const mn=Math.min(...pl.map(u=>n.p[u].pts)), lw=pl.filter(u=>n.p[u].pts===mn); if(lw.length===1) lastN[lw[0]]=(lastN[lw[0]]||0)+1; }
    if(n.w?.st==="t") for(const u of S.order) if(n.p[u] && n.p[u].pts-(n.p[u].bon||0)===n.w.pts) tieWin[u]=(tieWin[u]||0)+1;
  }
  const played={}; for(const [d,row] of Object.entries(S.arch.scores.days||{})) if(inLeague(d)) for(const [u,x] of Object.entries(row)) if(x?.n>0) played[u]=(played[u]||0)+1;
  S._bctx={key, nights, gpd, onlyW, onlyS, wk, mo, leadN, climb, lastN, tieWin, played, cache:{}};
  return S._bctx;
}
function bstats(u){
  const C=bctx(); if(C.cache[u]) return C.cache[u];
  const recs=userRecs(u), s={w:0,m:0,mx:0,s:0,full:0,cup:0,sur:0,sur3:0,close:0,ot:0,bOk:0,bLost:0,loyal:0,betray:0,home:0,away:0,blowM:0,tightM:0,s40:0,braveB:0};
  const teams=new Set(); s.teamW={}; s.plS={};
  const fav=(S.players[u]?.favTeam||"").toUpperCase();
  let wRun=0, bRun=0; s.wRun=0; s.bRun=0;
  const byDay={};
  for(const x of recs){ const r=x.r, g=S.arch.games[x.gid]||{}; (byDay[x.day] ||= []).push(x);
    if(r.w>0){ s.w++; wRun++; s.wRun=Math.max(s.wRun,wRun); } else wRun=0;
    if(r.m>0) s.m++; if(r.m===2) s.mx++; if(r.s>0) s.s++; if(r.w>0 && r.m>0 && r.s>0) s.full++;
    if(r.w>0 && (g.cup || g.seasonType===3)) s.cup++;
    if(r.w>0 && (r.tier||1)>=2) s.sur++; if(r.w>0 && (r.tier||1)>=3) s.sur3++;
    if(r.w>0 && g.margin!=null && g.margin<=2) s.close++;
    if(r.w>0 && g.ot) s.ot++;
    if(r.w>0) for(const t of [x.home?.abbr, x.away?.abbr]) if(t) s.teamW[t]=(s.teamW[t]||0)+1;
    if(r.s>0 && r.pick?.s){ const k=String(r.pick.s).toLowerCase(); s.plS[k]=(s.plS[k]||0)+1; }
    if(r.w>0){ teams.add(r.pick?.w); if(x.winner===x.home?.abbr) s.home++; else s.away++; }
    if(r.m>0 && g.margin>=BLOW_M) s.blowM++; if(r.m>0 && g.margin!=null && g.margin<=5) s.tightM++;
    if(r.s>0 && (g.top?.[0]?.pts||0)>=BIG_PTS) s.s40++;
    if(r.c && r.w>0 && (r.tier||1)>=2) s.braveB++;
    if(r.c){ if(r.w>0){ s.bOk++; bRun++; s.bRun=Math.max(s.bRun,bRun); } else { s.bLost++; bRun=0; } }
    if(fav && (x.home?.abbr===fav || x.away?.abbr===fav)){ if(r.pick?.w===fav) s.loyal++; else s.betray++; }
  }
  s.teams=teams.size;
  s.kahin=0; s.farkGece=0; s.allWrong=0; s.s3night=0;
  for(const a of Object.values(byDay)){ if(a.filter(x=>x.r.s>0).length>=3) s.s3night++; if(a.length>=3 && a.every(x=>x.r.w>0)) s.kahin++; if(a.filter(x=>x.r.m>0).length>=3) s.farkGece++; if(a.length>=3 && a.every(x=>!(x.r.w>0))) s.allWrong++; }
  s.onlyW=C.onlyW[u]||0; s.onlyS=C.onlyS[u]||0;
  // geceler
  s.nWins=0; s.nRun=0; s.nightBy1=0; s.bestNight=0; let nr=0;
  for(const n of C.nights){ const p=n.p[u]; if(p?.pts>s.bestNight) s.bestNight=p.pts;
    if(n.w?.st==="w" && n.w.u===u){ s.nWins++; nr++; s.nRun=Math.max(s.nRun,nr);
      const others=S.order.filter(x=>x!==u && n.p[x]).map(x=>n.p[x].pts-(n.p[x].bon||0)); if(others.length && n.w.pts-Math.max(...others)===1) s.nightBy1++; }
    else nr=0; }
  s.moWins=C.mo[u]||0;
  s.wk1=0; s.wk2=0; s.wk3=0; s.wkTop3=0;
  for(const l of Object.values(S.arch.scores.weekAwards||{})) for(const x of l) if(x.u===u){ s["wk"+x.place]++; s.wkTop3++; }
  s.aw={top:0,banko:0,surpriz:0,skorer:0,fark:0};
  for(const a of Object.values(S.arch.scores.awards||{})) for(const x of a.list||[]) if(x.u?.includes(u) && x.k in s.aw) s.aw[x.k]++;
  s.leadN=C.leadN[u]||0; s.climb=C.climb[u]||0; s.lastN=C.lastN[u]||0; s.tieWin=C.tieWin[u]||0;
  s.total=S.arch.scores.totals?.[u]?.pts||0;
  // kendi oynadığı geceler
  const rows=Object.entries(S.arch.scores.days||{}).filter(([d])=>inLeague(d)).sort().map(([d,r])=>[d,r[u]]);
  s.played=0; s.playRun=0; s.fullNight=0; s.dp=0; s.q=0; s.combo=0; s.marathon=0; let pr=0; const wk4={}, wds=new Set();
  const confOk=d=>{ const gid=S.arch.scores.days?.[d]?.[u]?.conf; return gid && S.arch.scores.games?.[gid]?.[u]?.w>0; };
  for(const [d,x] of rows){ if(!x) { pr=0; continue; }
    if(x.dp>0) s.dp++; if(x.qp>0) s.q++;
    if(x.dp>0 && x.qp>0 && confOk(d)) s.combo++;
    if(x.n>0){ wds.add(parseYmd(d).getUTCDay()); if((C.gpd[d]||0)>=MARA_N && x.n>=C.gpd[d]) s.marathon++; s.played++; pr++; s.playRun=Math.max(s.playRun,pr); const k=weekKey(d); wk4[k]=(wk4[k]||0)+1; if(x.n>=(C.gpd[d]||99) && x.conf && x.dpName && x.q) s.fullNight++; }
    else pr=0; }
  s.weeks4=Object.values(wk4).filter(v=>v>=STREAK_N).length; s.weekdays=wds.size;
  // siteye giriş günleri
  const vd=[...new Set(S.players[u]?.vd||[])].sort(); s.visits=vd.length; s.visitRun=0; let vr=0, prev=null;
  for(const d of vd){ vr = prev && shiftDay(prev,1)===d ? vr+1 : 1; s.visitRun=Math.max(s.visitRun,vr); prev=d; }
  s.age=Math.floor((Date.now()-(S.players[u]?.joined||Date.now()))/864e5);
  s.lt=Object.keys(S.arch.scores.lt?.[u]?.rounds||S.arch.scores.lt?.[u]||{}).length;
  s.inv=invitedBy(u).length; s.mentor=invitedBy(u).filter(x=>(C.played[x]||0)>=5).length; s.rival=S.players[u]?.rival ? 1 : 0;
  const p=S.players[u]||{}; s.profile = p.av && p.club && p.favTeam && p.bio ? 1 : 0;
  // ilerleme gösterimi için ham değerler
  C.cache[u]=s; return s;
}
function badgesOf(u){
  // 1.40.7: oyuncunun rozet listesi, lig verisi değişene kadar bir kere hesaplanır (Rozetler ve Sıralama her çizimde herkesinkini baştan kuruyordu)
  const C=bctx(); C.bo ||= {}; if(C.bo[u]) return C.bo[u];
  const s=bstats(u);
  return C.bo[u] = BFAM.flatMap(([id,cat,ico,name,th,desc,m])=>{ const v=m(s)||0;
    return BLIST.filter(b=>b.fam===id).map(b=>({...b, n: v>=b.t ? 1 : 0, val:v, prog: v>=b.t ? "" : `${v}/${b.t}`, first:null})); });
}
const badgePts = list => list.reduce((t,b)=>t+(b.n?BTIER[b.tier].p:0),0);
function badgePtsOf(u){ const C=bctx(); C.pts ||= {}; if(C.pts[u]==null) C.pts[u]=badgePts(badgesOf(u)); return C.pts[u]; }
function badgeBoard(){
  return S.order.map(u=>{ const l=badgesOf(u), got=l.filter(b=>b.n); const top=[...got].filter(b=>b.cat!=="eglence").sort((a,b)=>BTIER[b.tier].p-BTIER[a.tier].p||b.lvl-a.lvl).filter((b,i,a)=>a.findIndex(x=>x.fam===b.fam)===i).slice(0,4);
    return {u, pts:badgePts(l), n:got.length, top}; }).sort((a,b)=>b.pts-a.pts||b.n-a.n);
}
const badgeHTML = (list, compact=false) => `<div class="badges ${compact?"compact":""}">${list.filter(b=>b.n).map(b=>`<div class="bdg on t-${b.tier}" title="${esc(b.name+": "+b.desc)}"><span class="bi">${b.ico}</span><span class="bn">${esc(b.name)}</span></div>`).join("")}</div>`;

// Kafa kafaya: ayrışılan biten maçlarda kim haklı çıktı
function rivalry(u, v){
  const recs=userRecs(u); let n=0, me=0, them=0; const teams={};
  for(const x of recs){ const w2=pickW(v, x.gid); if(!w2 || w2===x.r.pick.w) continue; n++; if(x.r.pick.w===x.winner) me++; else if(w2===x.winner) them++;
    for(const t of [x.home.abbr, x.away.abbr]) teams[t]=(teams[t]||0)+1; }
  const top=Object.entries(teams).sort((a,b)=>b[1]-a[1])[0];
  return {n, me, them, team: top?.[0], tn: top?.[1]||0};
}
// Sezon ödülleri
function seasonAwards(){
  const P=S.order, recs=Object.fromEntries(P.map(u=>[u,userRecs(u)])), tot=seasonTotals();
  const nights=nightsOf(), days=S.arch.scores.days||{};
  const by = (f, minNeed=0) => { const v=P.map(u=>[u,f(u)]).filter(x=>x[1]!=null); if(!v.length) return null; const m=Math.max(...v.map(x=>x[1])); if(m<=minNeed) return null; return {us:v.filter(x=>x[1]===m).map(x=>x[0]), v:m}; };
  const pct = u => recs[u].length>=20 ? Math.round(recs[u].filter(x=>x.r.w>0).length/recs[u].length*100) : null;
  const streak = u => { let b=0,c=0; for(const n of nights){ if(n.w.st==="w"&&n.w.u===u){c++;b=Math.max(b,c);} else c=0; } return b; };
  return [
    {ico:"🏀", t:"Sezonun MVP'si", d:"En çok puan", r:by(u=>tot[u]), f:v=>`${v} puan`},
    {ico:"🔮", t:"Kâhin", d:"Kazanan isabeti en yüksek (en az 20 maç)", r:by(pct), f:v=>`%${v}`},
    {ico:"🌙", t:"Gecelerin hâkimi", d:"En çok gece kazanan", r:by(u=>nights.filter(n=>n.w.st==="w"&&n.w.u===u).length), f:v=>`${v} gece`},
    {ico:"🔥", t:"En uzun seri", d:"Üst üste kazanılan gece", r:by(streak), f:v=>`${v} gece`},
    {ico:"🎯", t:"Skorer avcısı", d:"En çok en skorer bilen", r:by(u=>recs[u].filter(x=>x.r.s>0).length), f:v=>`${v} kez`},
    {ico:"📏", t:"Fark ustası", d:"En çok fark bilen (nokta atışı 2 sayılır)", r:by(u=>recs[u].reduce((t,x)=>t+(x.r.m||0),0)), f:v=>`${v} puan`},
    {ico:"⭐", t:"Banko kralı", d:"Bankodan en çok net puan", r:by(u=>recs[u].filter(x=>x.r.c).reduce((s,x)=>s+(x.r.w>0?2:-1),0)), f:v=>`${v>0?"+":""}${v} puan`},
    {ico:"🌟", t:"Keskin göz", d:"Günün oyuncusunu en çok bilen", r:by(u=>Object.values(days).filter(r=>r[u]?.dp>0).length), f:v=>`${v} kez`},
    {ico:"🦉", t:"Bilge", d:"Gecenin sorusunu en çok bilen", r:by(u=>Object.values(days).filter(r=>r[u]?.qp>0).length), f:v=>`${v} kez`},
  ];
}
function openAwards(){
  const list=seasonAwards();
  openSheet(`<h3 id="shTitle">Sezon ödülleri</h3><p class="muted">Sezon sürüyor; ödüller şu ana kadarki sonuçlara göre. Sezon bitince kesinleşir.</p>
    <div class="awards">${list.map(a=>`<div class="aw"><span class="aw-i">${a.ico}</span><span class="aw-t"><b>${a.t}</b><small>${a.d}</small></span>
      <span class="aw-w">${a.r?a.r.us.map(u=>`${avatar(u,"sm")}<b style="color:${col(u)}">${esc(pname(u))}</b>`).join(" ")+`<small>${a.f(a.r.v)}</small>`:'<small class="muted">henüz sahibi yok</small>'}</span></div>`).join("")}</div>`);
}

/* ====================================================== PUAN */
// Yalnızca en az bir oyuncunun tahmin girdiği geceler
function allDays(){
  const days = new Set(Object.keys(S.arch.scores.days||{}));
  for(const d of [S.today, shiftDay(S.today,-1)]) if(S.days[d]?.games.some(started)) days.add(d);
  return [...days].filter(d => inLeague(d) && (() => { const p=dayPoints(d); return S.order.some(u=>p[u]?.n); })()).sort().reverse();
}
function renderPuan(){
  const tot = seasonTotals();
  const days = allDays();
  const dayRows = days.map(d => ({d, pts: dayPoints(d)}));
  const wins = {}, wks = {}; S.order.forEach(u=>{wins[u]=0; wks[u]=0;});
  for(const {pts} of dayRows){
    const nvv=u=>pts[u] ? pts[u].pts-(pts[u].bon||0) : null; const vals = S.order.map(nvv).filter(v=>v!=null);
    if(!vals.length || S.order.some(u=>pts[u] && !pts[u].final)) continue;
    const best = Math.max(...vals); const w = S.order.filter(u=>nvv(u)===best);
    if(w.length===1) wins[w[0]]++;
  }
  for(const l of Object.values(S.arch.scores.weekAwards||{})) for(const x of l) if(x.place===1 && wks[x.u]!==undefined) wks[x.u]++;
  const ranked=rankOrder(tot);
  // podyum: ilk üç (puan varsa)
  const rk=ranked;
  const pod = rk.length>=2 && tot[rk[0]]>0 ? `<div class="podium">${[1,0,2].filter(i=>rk[i]).map(i=>{ const u=rk[i];
    return `<div class="pd pd${i+1}" data-pu="${u}" style="--pc:${col(u)}">${avatar(u, i===0?"lg":"")}<span class="pd-nm">${S.players[u]?.club?`<b class="pd-club" style="color:${col(u)}">${esc(S.players[u].club)}</b><small class="pd-name">${esc(pname(u))}</small>`:`<b class="pd-club" style="color:${col(u)}">${esc(pname(u))}</b>`}</span><span class="pd-pts tnum">${tot[u]}</span><div class="pd-step"><span>${i+1}</span></div></div>`; }).join("")}</div>` : "";
  const rv=S.players[S.uid]?.rival; let rivalBox="";
  if(rv && S.players[rv] && tot[rv]!=null){ const d=tot[S.uid]-tot[rv], wk=weekKey(S.today), wkP=u=>dayRows.filter(x=>weekKey(x.d)===wk).reduce((s,x)=>s+(x.pts[u]?.pts||0),0), wd=wkP(S.uid)-wkP(rv);
    rivalBox=`<div class="rival-card" style="--pc:${col(rv)}">${avatar(S.uid,"sm")}<span class="rv-vs">VS</span>${avatar(rv,"sm")}<span class="rv-t"><b>Rakibin ${esc(pname(rv))}</b><small>${d>0?`Sezonda ${d} puan öndesin`:d<0?`Sezonda ${-d} puan gerisindesin`:"Sezonda puanlar eşit"} · bu hafta ${wd>0?`+${wd}`:wd}</small></span><button class="linkish" data-pu="${rv}" type="button">Profil</button></div>`; }
  const brk = seasonBreakdown();
  const anySr = S.order.some(u=>brk[u]?.sr);
  // Sezon tablosu: her puan kategorisi kendi sütununda; sütunların toplamı Puan'a eşit
  const cols = [["Galip",u=>brk[u].w+brk[u].auto,"Maçın kazananını bilmek: sürpriz, banko ve otomatik tahmin dahil"],["Fark",u=>brk[u].m,"Sayı farkını ±3 ya da tam bilmek"],["Maçın<br>skoreri",u=>brk[u].s,"Maçın en çok sayı atanını bilmek"],["Günün<br>oyuncusu",u=>brk[u].dp,"Gecenin en skorerini bilmek"],["Gecenin<br>sorusu",u=>brk[u].q,"Evet/hayır sorusunu bilmek"],
    ...(anySr?[["Playoff<br>serileri",u=>brk[u].sr,"Playoff serileri"]]:[]),["Uzun<br>vade",u=>brk[u].lt,"Uzun vade tahminleri"],["Bonus ve<br>ödüller",u=>brk[u].bon+brk[u].aw+brk[u].wa,"Haftada "+STREAK_N+" gece oynama bonusu, haftalık ilk 3 ve aylık ödüller"]];
  const seasonTbl = `<div class="sec-title"><h2>Puan durumu</h2><span class="aside">${trialActive() ? `<span class="trial-tag">Deneme haftası</span> ${dayNice(shiftDay(trialOf().end,1),{day:"numeric",month:"long"})}'da sıfırlanır` : S.league?.start ? dayNice(leagueStart(),{day:"numeric",month:"long"})+" gecesinden beri" : "sezon"}</span></div>
    <div class="st-wrap"><table class="st">
      <thead><tr><th class="st-rk">#</th><th class="st-pl">Oyuncu</th><th class="st-tot">Toplam</th>${cols.map(([l,,t])=>`<th title="${t}">${l}</th>`).join("")}</tr></thead>
      <tbody>${ranked.map((u,i)=>`<tr class="${u===rv?"rival ":""}${u===S.uid?"me":""}" data-pu="${u}"><td class="st-rk">${i+1}</td><td class="st-pl"><span class="pn"><i style="background:${col(u)}"></i><span>${S.players[u]?.club?`<b class="pn-club">${esc(S.players[u].club)}</b><small class="pn-name">${esc(pname(u))}</small>`:`<b class="pn-solo">${esc(pname(u))}</b>`}</span></span></td><td class="st-tot tnum">${tot[u]}</td>${cols.map(([,f])=>{ const v=f(u)||0; return `<td class="tnum${v?"":" z"}">${v}</td>`; }).join("")}</tr>`).join("")}</tbody>
    </table></div>
    <p class="muted" style="font-size:13px;margin:6px 2px">Toplam, sütunların toplamıdır. Galip: sürpriz, banko ve otomatik tahmin dahil. Bonus ve ödüller: haftada ${STREAK_N} gece oynama bonusu, haftalık ilk 3 ve aylık ödüller. Telefonda tablo yana kaydırılır.</p>`;
  S.pv ||= "sezon";
  const curWk=weekKey(S.today), lastWk=weekKey(shiftDay(curWk,-1)), wkSel = S.pv==="gecen" ? lastWk : curWk;
  const pvBar=`<div class="pv-seg" role="tablist">${[["sezon","Sezon"],["hafta","Bu hafta"],["gecen","Geçen hafta"]].map(([k,l])=>`<button type="button" data-pv="${k}" aria-pressed="${S.pv===k}">${l}</button>`).join("")}</div>`;
  let weekTbl="";
  if(S.pv!=="sezon"){
    const W=weekStandings(wkSel), awarded=S.arch.scores.weekAwards?.[wkSel], live=wkSel===curWk, on=wkSel>=WEEK_FROM;
    const prize=r=> awarded ? (awarded.find(x=>x.u===r.u)?.pts||0) : (on && r.p>0 && r.place<=3 ? WEEK_PRIZE[r.place] : 0);
    const range=`${dayNice(wkSel,{day:"numeric",month:"short"})} – ${dayNice(shiftDay(wkSel,6),{day:"numeric",month:"short"})}`;
    const medal={1:"🥇",2:"🥈",3:"🥉"};
    // ödül şeridi: neden önemli olduğu ve kalan süre
    const endMs = parseYmd(shiftDay(wkSel,7)).getTime() + 5*36e5;   // pazartesi ~08:00 TR (pazar gecesinin son maçı biter)
    const left = endMs-Date.now(), dl=Math.floor(left/864e5), hl=Math.floor(left%864e5/36e5);
    const leaders=W.rows.filter(r=>r.p>0 && r.place<=3);
    const banner = `<div class="wk-ban${on?"":" off"}"><div class="wk-ban-h">🏆 Haftanın ilk 3'ü sezon puanı kazanır</div>
      <div class="wk-ban-p"><span><b>🥇 +5</b><small>1.</small></span><span><b>🥈 +3</b><small>2.</small></span><span><b>🥉 +1</b><small>3.</small></span></div>
      <div class="wk-ban-s">${!on ? "Asıl ligle, 9 Kasım haftasından itibaren verilir." : live ? (left>0 ? `Hafta pazar gecesinin son maçıyla kapanıyor · <b>${dl?dl+" gün ":""}${hl} saat</b> kaldı${leaders.length?` · şu an ödül sırasında: ${leaders.map(r=>`${medal[r.place]} ${esc(S.players[r.u]?.club||pname(r.u))}`).join(", ")}`:""}` : "Hafta kapandı, ödüller pazartesi sabahı ekleniyor.") : awarded ? `Bu haftanın ödülleri sezon puanına eklendi.` : "Ödüller hafta kapanınca eklenir."}</div></div>`;
    const wc=[["Galip",r=>r.w+r.auto],["Fark",r=>r.m],["Maçın<br>skoreri",r=>r.s],["Günün<br>oyuncusu",r=>r.dp],["Gecenin<br>sorusu",r=>r.q]];
    weekTbl=`<div class="sec-title"><h2>${live?"Bu haftanın":"Geçen haftanın"} puan durumu</h2><span class="aside">${range}${live?" · canlı":""}</span></div>${banner}
    ${W.days?`<div class="st-wrap"><table class="st">
      <thead><tr><th class="st-rk">#</th><th class="st-pl">Oyuncu</th><th class="st-tot">Hafta<br>toplamı</th>${wc.map(([l])=>`<th>${l}</th>`).join("")}<th class="st-pz">${awarded||!live?"Kazandığı<br>ödül":"Ödül<br>(şu an)"}</th></tr></thead>
      <tbody>${W.rows.map(r=>{ const pz=prize(r); return `<tr class="${r.u===S.uid?"me ":""}${pz?"wk-p"+r.place:""}" data-pu="${r.u}"><td class="st-rk">${pz?medal[r.place]:r.place}</td><td class="st-pl"><span class="pn"><i style="background:${col(r.u)}"></i><span>${S.players[r.u]?.club?`<b class="pn-club">${esc(S.players[r.u].club)}</b><small class="pn-name">${esc(pname(r.u))}</small>`:`<b class="pn-solo">${esc(pname(r.u))}</b>`}</span></span></td><td class="st-tot tnum">${r.p}</td>${wc.map(([,f])=>{ const v=f(r)||0; return `<td class="tnum${v?"":" z"}">${v}</td>`; }).join("")}<td class="st-pz">${pz?`<b class="wk-prize">+${pz}</b>`:`<span class="z">–</span>`}</td></tr>`; }).join("")}</tbody>
    </table></div>`
      : emptyBox("chart", live ? "Bu haftanın ilk gecesi bitince sıralama burada başlar." : "Bu hafta oynanmış gece yok.")}
    <p class="muted" style="font-size:13px;margin:6px 2px">Hafta toplamı yalnızca gece puanlarıdır (devamlılık bonusu, playoff serileri, aylık ödüller ve uzun vade hariç). Eşitlikte sırayla: haftadaki gece birincilikleri, galip, fark, maçın skoreri ve haftanın en iyi gecesi; o da eşitse sıra paylaşılır ve ikisi de o sıranın puanını alır; sıra atlanmaz, sonraki kişi bir sonraki sıranın puanını alır (ör. iki kişi birinciyse ikisi +5, sonraki ikinci olur ve +3 alır).</p>`;
  }
  let wkStrip="";
  if(S.pv==="sezon"){ const W=weekStandings(curWk), top=W.rows.filter(r=>r.p>0 && r.place<=3), on=curWk>=WEEK_FROM, medal={1:"🥇",2:"🥈",3:"🥉"};
    wkStrip=`<button class="wk-strip" type="button" data-pv="hafta"><span class="wk-s-h">🏆 Bu haftanın ilk 3'ü sezon puanı kazanır <b>+5 / +3 / +1</b></span><span class="wk-s-l">${!on?"9 Kasım haftasından itibaren":top.length?top.map(r=>`${medal[r.place]} ${esc(S.players[r.u]?.club||pname(r.u))} <small>${r.p}</small>`).join(" · "):"Henüz puan yok"}</span><span class="wk-s-go">Haftalık tablo ›</span></button>`;
    // 1.40.4 (beta): sezon görünümünde de Bu hafta'daki ödül kartı, şu anki ilk üçle
    if(BETA.on) wkStrip=`<button type="button" class="wk-ban wk-ban-btn${on?"":" off"}" data-pv="hafta"><div class="wk-ban-h">🏆 Haftanın ilk 3'ü sezon puanı kazanır<span class="wk-s-go">Haftalık tablo ›</span></div>
      <div class="wk-ban-p"><span><b>🥇 +5</b><small>1.</small></span><span><b>🥈 +3</b><small>2.</small></span><span><b>🥉 +1</b><small>3.</small></span></div>
      <div class="wk-ban-s">${!on?"Asıl ligle, 9 Kasım haftasından itibaren verilir.":top.length?`Şu an ödül sırasında: ${top.map(r=>`${medal[r.place]} ${esc(S.players[r.u]?.club||pname(r.u))} <b>${r.p}</b>`).join(" · ")}`:"Bu hafta henüz puan yok."}</div></button>`; }
  let html = pod + rivalBox + pvBar + wkStrip + (S.pv==="sezon" ? seasonTbl : weekTbl);
  // rozet sıralaması (ana puandan ayrı)
  const bb=badgeBoard();
  html += `<div class="sec-title"><h2>🏅 Rozet sıralaması</h2><span class="aside">ana puandan ayrı · ${BLIST.length} rozet</span></div>
    <div class="bb">${((bpl)=>bb.map((x,i)=>`<div class="bb-row${x.u===S.uid?" me":""}" data-pb="${x.u}" role="button" tabindex="0" style="--pc:${col(x.u)}"><span class="rk">${bpl[i]}</span>${avatar(x.u,"sm")}
      <span class="bb-nm"><b style="color:${col(x.u)}">${esc(S.players[x.u]?.club||pname(x.u))}</b><small>${x.n} rozet${x.top.length?" · "+x.top.map(b=>`<i class="bt t-${b.tier}" title="${esc(b.name)}">${b.ico}</i>`).join(""):""}</small></span>
      <span class="bb-p">${x.pts}<small>puan</small></span></div>`).join(""))(sharedPlaces(bb,x=>x.pts+"/"+x.n))}</div>
    <p class="muted" style="font-size:13px;margin:6px 2px">Rozet puanı: Bronz 1 · Gümüş 2 · Altın 4 · Platin 7 · Özel (tek seferlik) 3. Satıra dokunarak rozetleri gör.</p>`;
  // aylık şampiyonlar duvarı
  const mt=monthTable(), curM=monthKey(S.today), mks=Object.keys(mt).sort().reverse();
  if(mks.length){
    html += `<div class="sec-title"><h2>Ayın şampiyonları</h2></div><div class="months">${mks.map(k=>{
      const v=mt[k], m=Math.max(...S.order.map(u=>v.pts[u]||0)), w=S.order.filter(u=>(v.pts[u]||0)===m), on=k===curM||v.live;
      const who = m<=0 ? '<small class="muted">henüz puan yok</small>' : w.length===1 ? `${avatar(w[0],"sm")}<b style="color:${col(w[0])}">${esc(pname(w[0]))}</b><small>${m} puan</small>` : `<b>Berabere</b><small>${m} puan</small>`;
      return `<div class="mo ${on?"live":"done"}"><span class="mo-n">${monthName(k)}</span><span class="mo-w">${on?"":"👑 "}${who}</span><span class="mo-s">${on?"sürüyor":"şampiyon"}</span></div>`; }).join("")}</div>`;
  }
  html += awardsHTML() + `<button class="btn awards-btn" id="awardsBtn" type="button">${ICON.medal}Sezon ödüllerine bak</button>`;
  const hist=[...(S.league?.history||[])].reverse();
  html += `<button class="btn awards-btn" id="archBtn" type="button">📚 Sezon arşivi</button>`;
  if(hist.length && !BETA.on) html += `<div class="sec-title"><h2>Geçmiş ligler</h2></div><div class="months">${hist.map((h,hi)=>{ const w=h.rows?.[0];
    return `<div class="mo done" data-arch="${hist.length-1-hi}" role="button" tabindex="0"><span class="mo-n" style="text-transform:none">${h.name?`<b>${esc(h.name)}</b> · `:""}${dayNice(h.start,{day:"numeric",month:"short"})} – ${dayNice(h.end,{day:"numeric",month:"short"})}</span>
      <span class="mo-w">👑 <b>${esc(w?.name||"?")}</b><small>${w?.pts??0} puan</small></span><span class="mo-s">${(h.rows||[]).slice(1).map(r=>`${esc(r.name)} ${r.pts}`).join(" · ")}</span></div>`; }).join("")}</div>`;
  html += seasonChart();

  $("#puan").innerHTML = html;
  if(BETA.on) betaRank();
}
$("#puan").addEventListener("click", e => { const pv=e.target.closest("[data-pv]"); if(pv){ S.pv=pv.dataset.pv; return renderPuan(); } if(e.target.closest("#chartPlay")) return playChart(); if(e.target.closest("#raceBtn")){ if(playRace.t){ clearInterval(playRace.t); playRace.t=null; e.target.textContent="▶ Oynat"; } else playRace(); return; } if(e.target.closest("#awardsBtn")) return openAwards(); if(e.target.closest("#archBtn")) return openArchive(); const ar=e.target.closest("[data-arch]"); if(ar) return openArchive(+ar.dataset.arch); const aw=e.target.closest("[data-awshow]"); if(aw) return openCeremony(aw.dataset.awshow); const b=e.target.closest("[data-day]"); if(!b) return; S.day=b.dataset.day; location.hash="#tahmin"; showDay(); });

/* ====================================================== İSTATİSTİK */
function renderStats(){
  const u = S.statFor && S.order.includes(S.statFor) ? S.statFor : S.uid || S.order[0];
  const chips = `<div class="chips" id="statSel" style="margin-top:4px">${S.order.map(x=>`<button class="chip" data-v="${x}" aria-pressed="${x===u}">${esc(pname(x))}</button>`).join("")}</div>`;
  $("#istatistik").innerHTML = (u?chips:"") + statsBody(u, {badges:true}); bindStatSel();
}
// Kişisel analiz: hangi takımları iyi biliyorsun, ev/deplasman, fark aralıkları, banko gidişatı
// Puanların nereden geldi: favori mi, sürpriz mi; hangi kategoriden
// Sürpriz kademesinden gelen ek puan (aynı maç favorinin kazanması halinde alınacak puana göre fark)
function upsetExtra(recs){
  let x=0; for(const r0 of recs){ const r=r0.r; if(!(r.w>0) || !(r.tier>1)) continue; const g=S.arch.games?.[r0.gid]||{seasonType:2}; const k=multOf(g);
    x += Math.min(WIN_CAP, r.w*k) - Math.min(WIN_CAP, (r.w/r.tier)*k); }
  return x;
}
function luckHTML(u){
  const recs=userRecs(u).filter(x=>x.r.w>0); if(recs.length<5) return "";
  let fav=0, und=0, unk=0;
  for(const x of recs){ const f=S.arch.games?.[x.gid]?.fav; if(!f) unk++; else if(f===x.r.pick?.w) fav++; else und++; }
  const b=seasonBreakdown()[u]||{}; const ux=upsetExtra(userRecs(u));
  const tot=Math.max(1,(b.w||0)+(b.m||0)+(b.s||0)+(b.dp||0)+(b.q||0)+(b.sr||0)+(b.bon||0)+(b.auto||0)+(b.lt||0)+(b.aw||0));
  const parts=[["Kazanan",(b.w||0)-ux],["Sürpriz eki",ux],["Fark",b.m],["Skorer",b.s],["Günün oyuncusu",b.dp],["Gecenin sorusu",b.q],["Playoff serisi",b.sr],["Devamlılık",b.bon],["Otomatik tahmin",b.auto],["Uzun vade",b.lt],["Lig ödülleri",b.aw]].filter(x=>x[1]);
  const known=fav+und;
  return `<div class="sec-title"><h2 style="font-size:20px">Puanların nereden geldi</h2></div><div class="box luck">
    ${known?`<div class="lk-bar"><i style="width:${fav/known*100}%"></i></div><div class="lk-l"><span><b>%${Math.round(fav/known*100)}</b> favoriyi bilerek</span><span><b>%${Math.round(und/known*100)}</b> sürprizi bilerek</span></div>
    <small class="muted">${known} doğru kazanan tahmini, ESPN'in maç önü favorisine göre${unk?` (${unk} maçta favori bilgisi yok)`:""}.</small>`:""}
    <div class="lk-parts">${parts.map(([l,v])=>`<span><b class="tnum">${v}</b><small>${l} · %${Math.round(v/tot*100)}</small></span>`).join("")}</div></div>`;
}
// Sezon özeti ("Wrapped")
function openWrapped(u=S.uid){
  const recs=userRecs(u), me=u===S.uid, tot=seasonTotals(), rk=rankOrder(tot), nw=nightWins();
  if(recs.length<3){ openSheet(`<h3 id="shTitle">Sezon özeti</h3>${emptyBox("chart", "Özet için biraz daha maç tahmin etmek gerekiyor.")}`); return; }
  const byT={}; for(const x of recs){ for(const t of [x.home.abbr,x.away.abbr]){ const o=byT[t] ||= {n:0,ok:0}; o.n++; o.ok+=x.r.w>0; } }
  const bestT=Object.entries(byT).filter(([,o])=>o.n>=3).sort((a,b)=>b[1].ok/b[1].n-a[1].ok/a[1].n || b[1].n-a[1].n)[0];
  const picked={}; recs.forEach(x=>{ const w=x.r.pick?.w; if(w) picked[w]=(picked[w]||0)+1; }); const fav=Object.entries(picked).sort((a,b)=>b[1]-a[1])[0];
  const sc={}; recs.forEach(x=>{ const n=x.r.pick?.s; if(n){ const o=sc[n] ||= {n:0,ok:0}; o.n++; o.ok+=x.r.s>0; } }); const fsc=Object.entries(sc).sort((a,b)=>b[1].n-a[1].n)[0];
  const nights=allDays().map(d=>({d,p:dayPoints(d)[u]})).filter(x=>x.p?.n); const best=nights.sort((a,b)=>b.p.pts-a.p.pts)[0];
  let run=0, mx=0; [...recs].sort((a,b)=>(a.start||"").localeCompare(b.start||"")).forEach(x=>{ run = x.r.w>0 ? run+1 : 0; mx=Math.max(mx,run); });
  const bank=recs.filter(x=>x.r.c), bankOk=bank.filter(x=>x.r.w>0).length;
  const ups=recs.filter(x=>{ const f=S.arch.games?.[x.gid]?.fav; return f && x.r.w>0 && f!==x.r.pick?.w; }).length;
  const card=(i,big,l,sub="")=>`<div class="wr-c"><span class="wr-i">${i}</span><b>${big}</b><span>${l}</span>${sub?`<small>${sub}</small>`:""}</div>`;
  const tn=a=>ALLP?.teams.find(t=>t.a===a)?.n||a;
  openSheet(`<div class="wr-head" style="--pc:${col(u)}">${avatar(u,"lg")}<div><small>Sezon özeti</small><h3 id="shTitle">${esc(pname(u))}</h3></div></div>
    <div class="wr-grid">
    ${card("🏆", `${rk.indexOf(u)+1}.`, `sırada, ${tot[u]||0} puan`)}
    ${card("🌙", nights.length, "gece oynadı", `${nw[u]||0} geceyi kazandı`)}
    ${card("✅", `%${Math.round(recs.filter(x=>x.r.w>0).length/recs.length*100)}`, "kazananı bilme", `${recs.length} maç`)}
    ${best?card("🔥", `${best.p.pts} puan`, "en iyi gece", dayNice(best.d,{day:"numeric",month:"long"})):""}
    ${card("📈", mx, "üst üste doğru kazanan")}
    ${bank.length?card("★", `${bankOk}/${bank.length}`, "tutan banko"):""}
    ${card("🎯", ups, "favorinin tersine bildi", (()=>{ const x=upsetExtra(recs); return x?`sürprizden +${x} puan`:""; })())}
    ${bestT?card(`<img src="${LOGO_SMALL(bestT[0])}" alt="">`, `%${Math.round(bestT[1].ok/bestT[1].n*100)}`, `en iyi okuduğu takım: ${esc(tn(bestT[0]))}`, `${bestT[1].n} maç`):""}
    ${fav?card(`<img src="${LOGO_SMALL(fav[0])}" alt="">`, fav[1], `kez ${esc(tn(fav[0]))} dedi`):""}
    ${fsc?card("🏀", `${fsc[1].ok}/${fsc[1].n}`, `en çok seçtiği skorer: ${esc(fsc[0])}`):""}
    </div>${me?`<button class="btn" id="wrShare" type="button" style="width:100%;margin-top:12px">${ICON.share||""}Paylaş</button>`:""}`);
  $("#wrShare")?.addEventListener("click", async()=>{ const t=`${APPN} sezon özetim: ${rk.indexOf(u)+1}. sıradayım, ${tot[u]||0} puan, kazananı %${Math.round(recs.filter(x=>x.r.w>0).length/recs.length*100)} bildim. ${location.origin}${location.pathname}`;
    try{ if(navigator.share) return await navigator.share({text:t}); await navigator.clipboard.writeText(t); toast("Kopyalandı."); }catch(e){} });
}
function analysisHTML(u){
  const recs=userRecs(u); if(recs.length<5) return "";
  const pc=(a,b)=>b?Math.round(a/b*100):0, nm=a=>ALLP?.teams.find(t=>t.a===a)?.n?.split(" ").slice(-1)[0]||a;
  const byT={}; for(const x of recs){ const t=x.r.pick?.w; if(!t) continue; const o=byT[t] ||= {n:0,ok:0}; o.n++; o.ok+=x.r.w>0; }
  const tl=Object.entries(byT).filter(([,o])=>o.n>=2).map(([t,o])=>({t,...o,p:pc(o.ok,o.n)}));
  const best=[...tl].sort((a,b)=>b.p-a.p||b.n-a.n).slice(0,3), worst=[...tl].sort((a,b)=>a.p-b.p||b.n-a.n).slice(0,3);
  const tRow=x=>`<div class="an-t"><img src="${LOGO_SMALL(x.t)}" alt=""><span>${esc(nm(x.t))}</span><small>${x.ok}/${x.n}</small><b>%${x.p}</b></div>`;
  const home=recs.filter(x=>x.r.pick?.w===x.home?.abbr), away=recs.filter(x=>x.r.pick?.w===x.away?.abbr);
  const ok=a=>a.filter(x=>x.r.w>0).length;
  const mb={}; for(const x of recs){ if(!(x.r.w>0) || !x.r.pick?.m) continue; const o=mb[x.r.pick.m] ||= {n:0,ok:0}; o.n++; o.ok+=x.r.m>0; }
  const bank=recs.filter(x=>x.r.c).slice(-12);
  const bar=(l,a,b)=>`<div class="ev-row"><span>${l}</span><div class="ev-bar"><i style="width:${pc(a,b)}%;background:${col(u)}"></i></div><b>%${pc(a,b)}</b></div>`;
  return `<div class="box an"><div class="row-lbl" style="margin-top:0">Analiz</div>
    ${tl.length?`<div class="an-cols"><div><small class="muted">En iyi bildiğin takımlar</small>${best.map(tRow).join("")}</div><div><small class="muted">En çok yanıldığın</small>${worst.map(tRow).join("")}</div></div>`:""}
    <div class="row-lbl">Ev sahibi mi, deplasman mı?</div>${bar(`Ev sahibini seçince (${home.length})`,ok(home),home.length)}${bar(`Deplasmanı seçince (${away.length})`,ok(away),away.length)}
    ${(()=>{ const num=recs.filter(x=>x.r.w>0 && /^\d+$/.test(String(x.r.pick?.m||"")) && x.home?.score!=null);
      if(!num.length) return "";
      const errs=num.map(x=>Math.abs(+x.r.pick.m-Math.abs((x.home.score||0)-(x.away.score||0)))), hit=num.filter(x=>x.r.m>0).length;
      const under=num.filter(x=>+x.r.pick.m < Math.abs((x.home.score||0)-(x.away.score||0))).length;
      return `<div class="row-lbl">Fark tahminin (kazananı bildiğin ${num.length} maç)</div>${bar(`±3 içinde tutturma`,hit,num.length)}
        <div class="an-mg"><span><b class="tnum">${(errs.reduce((a,b)=>a+b,0)/errs.length).toFixed(1)}</b><small>ortalama şaşma (sayı)</small></span><span><b class="tnum">%${pc(under,num.length)}</b><small>farkı az tahmin ettiğin maçlar</small></span></div>`; })()}
    ${(()=>{ const old=[...MARGINS,...MARGINS2].filter(m=>mb[m]); return old.length?`<div class="row-lbl">Eski baremlerle (3 Kasım'a kadar)</div>${old.map(m=>bar(`${m} sayı (${mb[m].n})`,mb[m].ok,mb[m].n)).join("")}`:""; })()}
    ${bank.length?`<div class="row-lbl">Son bankoların</div><div class="an-bank">${bank.map(x=>`<i class="${x.r.w>0?"ok":"no"}" title="${escA(x.away?.abbr||"")} @ ${escA(x.home?.abbr||"")}">${x.r.w>0?"✓":"✗"}</i>`).join("")}<small>${ok(bank)}/${bank.length} tuttu</small></div>`:""}
  </div>`;
}
// ESPN'in maç önü favorisiyle karşılaştırma (sync her biten maça "fav" yazar)
function espnVsHTML(u){
  let n=0, me=0, es=0, against=0, againstOk=0;
  for(const [gid,row] of Object.entries(S.arch.scores.games||{})){ const g=S.arch.games[gid], r=row[u]; if(!g?.fav || !r?.pick?.w) continue;
    n++; const ok=r.pick.w===g.winner; me+=ok; es+=g.fav===g.winner; if(r.pick.w!==g.fav){ against++; againstOk+=ok; } }
  if(n<3) return "";
  const pc=x=>Math.round(x/n*100);
  return `<div class="box espn-vs"><div class="row-lbl" style="margin-top:0">ESPN'e karşı</div>
    <div class="ev-row"><span>${u===S.uid?"Sen":esc(pname(u))}</span><div class="ev-bar"><i style="width:${pc(me)}%;background:${col(u)}"></i></div><b>%${pc(me)}</b></div>
    <div class="ev-row"><span>ESPN favorisi</span><div class="ev-bar"><i style="width:${pc(es)}%;background:var(--muted)"></i></div><b>%${pc(es)}</b></div>
    <small class="muted">${n} maçta kazananı bilme oranı. ${against?`ESPN'in favorisinin karşısına ${against} kez geçtin, ${againstOk} tanesinde haklı çıktın.`:"Hep ESPN'in favorisini seçtin."} ${me>es?"ESPN'den iyi tahmin ediyorsun.":me<es?"Şimdilik ESPN önde.":"ESPN'le başa baş."}</small></div>`;
}
function statsBody(u, {badges=false}={}){
  if(!u) return `${emptyBox("people", "Henüz kimse katılmadı. Davet linkini paylaş, rakiplerin gelsin.")}`;
  const recs=userRecs(u), n=recs.length;
  const wOk=recs.filter(x=>x.r.w>0).length, mOk=recs.filter(x=>x.r.m>0).length, sOk=recs.filter(x=>x.r.s>0).length;
  const conf=recs.filter(x=>x.r.c), cOk=conf.filter(x=>x.r.w>0).length;
  const days=Object.values(S.arch.scores.days||{}).map(d=>d[u]).filter(Boolean);
  const dps=days.filter(x=>x.dpName), dpHit=dps.filter(x=>x.dp>0).length;
  const qs=days.filter(x=>x.q), qHit=qs.filter(x=>x.qp>0).length;
  const srPts=days.reduce((s,x)=>s+(x.sr||0),0);
  const pct=(a,b)=>b?Math.round(a/b*100):0;
  const kpi=(v,l,c)=>`<div class="kpi"><b>${v}</b><small>${l}</small>${c!=null?`<div class="bar2"><i style="width:${c}%;background:${col(u)}"></i></div>`:""}</div>`;
  let html = "";
  if(!n) return `<div class="note">${u===S.uid?"Tahmin yaptığın ilk maçlar bitince istatistiklerin burada birikmeye başlayacak.":"Bu oyuncunun biten bir tahmini henüz yok."}</div>`;
  const net=cOk*2-(conf.length-cOk);
  html += `<div class="sec-title"><h2>İsabet</h2><span class="aside">${n} maç</span></div><div class="cards2">
    ${kpi("%"+pct(wOk,n),`Kazananı bildin (${wOk}/${n})`,pct(wOk,n))}
    ${kpi("%"+pct(mOk,wOk),`Kazananı bildiğin maçlarda farkı da bildin (${mOk}/${wOk})`,pct(mOk,wOk))}
    ${kpi("%"+pct(sOk,n),`En skoreri bildin (${sOk}/${n})`,pct(sOk,n))}
    ${kpi(`${cOk}/${conf.length}`,`Tutan banko (net ${net>0?"+":""}${net} puan)`,null)}
    ${kpi(`${dpHit}/${dps.length}`,"Günün oyuncusu",null)}
    ${kpi(`${qHit}/${qs.length}`,"Gecenin sorusu",null)}
    ${(()=>{ const ds=allDays().filter(d=>dayPoints(d)[u]?.n); const t=ds.reduce((s,d)=>s+(dayPoints(d)[u]?.pts||0),0); return kpi(ds.length?(t/ds.length).toFixed(1):"–",`Gece başına ortalama puan (${ds.length} gece)`,null); })()}</div>`;
  const totals=[["Kazanan (banko dahil)",recs.reduce((s,x)=>s+x.r.w,0)],["Fark",mOk],["En skorer",sOk],["Günün oyuncusu",dpHit*3],["Gecenin sorusu",qHit],["Playoff serileri",srPts]].filter(([l,v])=>v || !/Playoff/.test(l));
  const tmax=Math.max(1,...totals.map(x=>x[1]));
  html += `<div class="sec-title"><h2>Puanların nereden geliyor</h2></div><div class="box">${totals.map(([l,v])=>`<div style="margin:6px 0"><div style="display:flex;justify-content:space-between;font-size:14px"><span>${l}</span><b>${v}</b></div><div class="bar2"><i style="width:${Math.max(0,v)/tmax*100}%;background:${col(u)}"></i></div></div>`).join("")}</div>`;
  if(badges) html += `<div class="sec-title"><h2>Rozetler</h2><span class="aside">${badgesOf(u).filter(b=>b.n).length}/${BADGES.length}</span></div>${badgeHTML(badgesOf(u))}`;
  // takım karnesi: hangi takımın maçlarında ne kadar bildin oranı
  const tm={};
  for(const x of recs) for(const t of [x.home.abbr,x.away.abbr]){ tm[t] ||= {n:0,ok:0}; tm[t].n++; if(x.r.w>0) tm[t].ok++; }
  const tl=Object.entries(tm).map(([k,v])=>({k,...v,p:v.ok/v.n})).sort((a,b)=>b.p-a.p||b.n-a.n);
  if(tl.length){
    const heat=p=>`color-mix(in srgb, ${p>=.5?"var(--win)":"var(--lose)"} ${Math.round(Math.abs(p-.5)*2*(BETA.on?26:60)+(BETA.on?8:12))}%, var(--panel))`;
    html += `<div class="sec-title"><h2>Takım karnesi</h2><span class="aside">hangi takımın maçlarında ne kadar bildin</span></div>
      <div class="tgrid">${tl.map(x=>`<div class="tcell" data-tp="${x.k}" style="background:${heat(x.p)}" title="${x.ok}/${x.n} maç"><img src="${LOGO_SMALL(x.k)}" alt=""><b>%${Math.round(x.p*100)}</b><small>${x.ok}/${x.n}</small></div>`).join("")}</div>`;
  }
  // rakip analizi
  const others=S.order.filter(v=>v!==u);
  if(others.length){
    html += `<div class="sec-title"><h2>Rakip analizi</h2><span class="aside">farklı tahmin ettiğiniz maçlar</span></div><div class="rivals">${others.map(v=>{
      const r=rivalry(u,v); if(!r.n) return `<div class="box rv"><b style="color:${col(v)}">${esc(pname(v))}</b><small class="muted">Henüz farklı taraf tuttuğunuz, biten bir maç yok.</small></div>`;
      const pu=Math.round(r.me/r.n*100);
      return `<div class="box rv"><div class="rv-h">${avatar(v,"sm")}<b style="color:${col(v)}">${esc(pname(v))}</b><span class="muted">${r.n} maçta farklı tahmin ettiniz</span></div>
        <div class="rv-bar"><i style="width:${pu}%;background:${col(u)}"></i><i style="width:${Math.round(r.them/r.n*100)}%;background:${col(v)}"></i></div>
        <div class="rv-t"><span><b>${r.me}</b> maçta ${esc(pname(u))} haklı çıktı</span><span><b>${r.them}</b> maçta ${esc(pname(v))}</span></div>
        ${r.team?`<small class="muted">En çok ${esc(ALLP?.teams.find(t=>t.a===r.team)?.n || r.team)} maçlarında ayrı düştünüz (${r.tn} maç).</small>`:""}</div>`; }).join("")}</div>`;
  }
  if(!ALLP) allPlayers().then(()=>{ if(S.prof?.tab==="ist") paintProf(); }).catch(()=>{});
  return html;
}
function bindStatSel(){ $("#statSel")?.addEventListener("click", e=>{ const c=e.target.closest(".chip"); if(!c) return; S.statFor=c.dataset.v; renderStats(); }); }

/* ====================================================== gece özeti (paylaşılabilir görsel) */
async function nightSummary(){
  const D=S.days[S.day]; const pts=dayPoints(S.day);
  const W=1080, H=1350, c=document.createElement("canvas"); c.width=W; c.height=H; const x=c.getContext("2d");
  await document.fonts.ready;
  x.fillStyle="#121a24"; x.fillRect(0,0,W,H);
  x.fillStyle="#e09410"; x.fillRect(0,0,W,14);
  x.fillStyle="#8b98a8"; x.font="600 38px Barlow"; x.fillText(APPN+" · Gece özeti", 70, 110);
  x.fillStyle="#f4f6f8"; x.font="800 72px 'Barlow Condensed'"; x.fillText(dayNice(S.day), 70, 190);
  const cols=["#7ea2f6","#f2737f","#4fd0aa","#b38cf5","#f0a35c","#5cc6ec"];
  const ranked=[...S.order].sort((a,b)=>(pts[b]?.pts||0)-(pts[a]?.pts||0));
  let y=300;
  ranked.slice(0,4).forEach((u,i)=>{
    x.fillStyle="#1b2633"; x.beginPath(); x.roundRect(70,y,W-140,150,26); x.fill();
    x.fillStyle=(()=>{ const c=col(u); return c.startsWith("var(") ? getComputedStyle(document.documentElement).getPropertyValue(c.slice(4,-1)).trim()||cols[0] : c; })(); x.font="700 56px 'Barlow Condensed'"; x.fillText(pname(u), 110, y+92);
    x.fillStyle="#f4f6f8"; x.font="800 110px 'Barlow Condensed'"; x.textAlign="right"; x.fillText(String(pts[u]?.pts??0), W-110, y+112); x.textAlign="left";
    if(i===0 && (pts[ranked[1]]?.pts??-1)<(pts[u]?.pts??0)){ x.fillStyle="#e09410"; x.font="700 30px Barlow"; x.fillText("GECENİN KAZANANI", 110, y+132); }
    y+=172;
  });
  // en iyi tahmin: en çok puan getiren tek maç
  let best=null;
  for(const g of D.games) for(const u of S.order){ const p=D.picks[g.id]?.[u]; if(!p) continue; const r=scorePick(g,p,D.daily[u]?.confGame===g.id); if(!best||r.pts>best.r.pts) best={g,u,p,r}; }
  y+=20; x.fillStyle="#8b98a8"; x.font="600 34px Barlow";
  if(best){ x.fillText("Gecenin tahmini", 70, y); x.fillStyle="#f4f6f8"; x.font="700 44px Barlow";
    const t=best.p.winner===best.g.home.abbr?best.g.home.name:best.g.away.name;
    x.fillText(`${pname(best.u)}: ${t} ${best.p.margin}, ${best.p.scorerName}`.slice(0,46), 70, y+58);
    x.fillStyle="#4fd093"; x.fillText(`+${best.r.pts} puan`, 70, y+116); y+=170; }
  const tops=D.games.map(g=>topsOf(g)?.[0]).filter(Boolean).sort((a,b)=>b.pts-a.pts)[0];
  if(tops){ x.fillStyle="#8b98a8"; x.font="600 34px Barlow"; x.fillText("Gecenin en skoreri", 70, y); x.fillStyle="#f4f6f8"; x.font="700 44px Barlow"; x.fillText(`${tops.name} · ${tops.pts} sayı`, 70, y+58); }
  x.fillStyle="#8b98a8"; x.font="500 28px Barlow"; x.fillText((location.host+location.pathname).replace(/index\.html$/,""), 70, H-60);
  const blob=await new Promise(r=>c.toBlob(r,"image/png"));
  const file=new File([blob],`gece-ozeti-${S.day}.png`,{type:"image/png"});
  if(navigator.canShare?.({files:[file]})){ try{ await navigator.share({files:[file], title:"Gece özeti"}); return; }catch(e){ if(e.name==="AbortError") return; } }
  const a=document.createElement("a"); a.href=URL.createObjectURL(blob); a.download=file.name; a.click(); setTimeout(()=>URL.revokeObjectURL(a.href),4000);
}


/* ====================================================== küçük animasyonlar */
const RM = matchMedia("(prefers-reduced-motion: reduce)");
S.shown = {};
function countUp(){
  for(const el of $$("#board .digits[data-u]")){
    const u=el.dataset.u, to=+el.dataset.v, from=S.shown[u];
    S.shown[u]=to;
    if(from==null || from===to || RM.matches) continue;
    const sp=el.querySelector("span"), t0=performance.now(), dur=Math.min(1200, 250+Math.abs(to-from)*120);
    el.classList.remove("bump"); void el.offsetWidth; el.classList.add("bump");
    const tick=now=>{ const k=Math.min(1,(now-t0)/dur), e=1-(1-k)**3; sp.textContent=Math.round(from+(to-from)*e); if(k<1) requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  }
}
// Geceyi tek başına kazanınca bir kez konfeti
// Gece bitince kazanan bir kez sahneye çıkar (kendin kazandıysan konfeti zaten çıkıyor)
// Yedek tahmin: bir gece hiç tahmin yapmazsan ESPN favorileri senin yerine girer; doğru bildiği her 2 kazanan 1 puan
function maybeAskAuto(){ autoPop(7, ()=>{ const me=S.players[S.uid]; return me && !("autoPick" in me) && !lsGet("autoAsk"); }, showAskAuto); }
function showAskAuto(){
  lsSet("autoAsk","1");
  openSheet(`<h3 id="shTitle">Otomatik tahmin açılsın mı?</h3><p>Bir gece hiç tahmin yapmayı unutursan senin yerine her maçta ${FAVN} seçilir. Doğru çıkan her <b>2 kazanan için 1 puan</b> alırsın; fark, skorer ve banko yedekte yoktur. Böylece unuttuğun gece tablodan kopmazsın, ama tahmin yapan her zaman daha çok kazanır.</p>
    <p class="muted">İstediğin zaman profilinden değiştirebilirsin.</p><div class="pf-btns"><button class="btn" id="apNo" type="button">Hayır</button><button class="btn-primary" id="apYes" type="button">Evet, açılsın</button></div>`);
  const set=async v=>{ try{ await updateDoc(doc(S.db,"players",S.uid), {autoPick:v}); S.players[S.uid].autoPick=v; toast(v?"Otomatik tahmin açıldı.":"Otomatik tahmin kapalı."); }catch(e){ toast("Kaydedilemedi."); } closeSheet(); };
  $("#apYes").onclick=()=>set(true); $("#apNo").onclick=()=>set(false);
}
function markSeen(){ if(!S.uid || Date.now()-+(lsGet("seenAt")||0) < 36e5) return; lsSet("seenAt", String(Date.now()));
  updateDoc(doc(S.db,"players",S.uid), {seen:serverTimestamp()}).catch(()=>{}); }
function maybeNightWinner(){
  if(!S.uid || document.querySelector(".badge-pop, .nw-pop")) return;
  for(const d of [S.today, shiftDay(S.today,-1)]){
    if(!S.days[d] || !inLeague(d)) continue;
    const w=dayWinner(d); if(w?.st!=="w") continue;
    const key="nw_"+d; if(lsGet(key)) continue; lsSet(key,"1");
    const row=$(`#board [data-pu="${w.u}"]`); row?.classList.add("glow"); setTimeout(()=>row?.classList.remove("glow"), 7000);
    if(w.u===S.uid) return;   // kendi zaferinde konfeti ve mesaj maybeConfetti'den
    const el=document.createElement("div"); el.className="nw-pop"; el.setAttribute("role","status"); el.style.setProperty("--pc", col(w.u));
    el.innerHTML=`<div class="nw-card"><small>${dayNice(d,{day:"numeric",month:"long"})} gecesi</small><div class="nw-av">${avatar(w.u,"lg")}</div><b>Gecenin kazananı</b><span>${esc(pname(w.u))}</span><em>${w.pts} puan</em></div>`;
    document.body.append(el);
    const close=()=>{ el.classList.add("out"); setTimeout(()=>el.remove(),400); }; el.onclick=close; setTimeout(close, 4500);
    return;
  }
}
function maybeConfetti(){
  if(!S.uid || RM.matches) return;
  for(const d of [S.today, shiftDay(S.today,-1)]){
    if(!S.days[d]) continue;
    const w=dayWinner(d); if(w?.st!=="w" || w.u!==S.uid) continue;
    const key=lsKey("confetti_"+d); try{ if(localStorage.getItem(key)) continue; localStorage.setItem(key,"1"); }catch(e){ continue; }
    confetti(); toast(pick([`🏆 ${dayNice(d,{day:"numeric",month:"long"})} gecesini kazandın!`,`🏆 Gece senin! ${dayNice(d,{day:"numeric",month:"long"})} gecesinin kazananı sensin.`,`🏆 Tebrikler, ${dayNice(d,{day:"numeric",month:"long"})} gecesini aldın!`]), 4000);
    return;
  }
}
function confetti(){
  const c=document.createElement("canvas"); c.className="confetti"; document.body.appendChild(c);
  const x=c.getContext("2d"), dpr=devicePixelRatio||1; c.width=innerWidth*dpr; c.height=innerHeight*dpr; x.scale(dpr,dpr);
  const cols=[col(S.uid),"#f2a83a","#4fd093","#ffffff","#7ea2f6","#f2737f"].map(v=>v.startsWith("var")?getComputedStyle(document.documentElement).getPropertyValue(v.slice(4,-1)).trim():v);
  const P=Array.from({length:140},()=>({x:innerWidth/2+(Math.random()-.5)*80,y:innerHeight*.35,vx:(Math.random()-.5)*14,vy:-Math.random()*13-4,
    w:6+Math.random()*6,h:8+Math.random()*8,r:Math.random()*6,vr:(Math.random()-.5)*.4,c:cols[Math.floor(Math.random()*cols.length)]}));
  const t0=performance.now();
  const step=now=>{
    const t=now-t0; x.clearRect(0,0,innerWidth,innerHeight);
    for(const p of P){ p.vy+=.35; p.vx*=.99; p.x+=p.vx; p.y+=p.vy; p.r+=p.vr;
      x.save(); x.translate(p.x,p.y); x.rotate(p.r); x.globalAlpha=Math.max(0,1-t/2600); x.fillStyle=p.c; x.fillRect(-p.w/2,-p.h/2,p.w,p.h*Math.abs(Math.cos(p.r))); x.restore(); }
    if(t<2600) requestAnimationFrame(step); else c.remove();
  };
  requestAnimationFrame(step);
}
// Yükleme iskeleti ve maçsız gün
const skeletonCards = (n=3) => Array.from({length:n},()=>`<div class="game skel" aria-hidden="true"><div class="sk sk-h"></div><div class="sk-teams"><div class="sk sk-t"></div><div class="sk sk-t"></div></div><div class="sk sk-l"></div><div class="sk sk-m"></div></div>`).join("") + `<span class="sr">Maçlar yükleniyor</span>`;
const EMPTY_NIGHT = `<div class="empty"><svg viewBox="0 0 160 120" aria-hidden="true">
  <rect x="38" y="8" width="84" height="54" rx="4" class="e-board"/><rect x="64" y="30" width="32" height="22" class="e-sq"/>
  <path d="M58 62h44l-6 34H64z" class="e-net"/><path d="M62 72h36M64 82h32M66 92h28M70 62l4 34M80 62v34M90 62l-4 34" class="e-net"/>
  <rect x="54" y="60" width="52" height="5" rx="2.5" class="e-rim"/>
  <circle cx="128" cy="100" r="14" class="e-ball"/><path d="M114 100h28M128 86v28M118 90c6 6 6 14 0 20M138 90c-6 6-6 14 0 20" class="e-ln"/></svg>
  <b>Bu gece maç yok</b><span>Oklarla diğer günlere bakabilirsin.</span></div>`;

/* ====================================================== Türkçe ekler, gecenin manşeti, kayan şerit */
const VOW="aeıioöuü";
const lastV = s => [...String(s).toLocaleLowerCase("tr")].reverse().find(c=>VOW.includes(c)) || "e";
const endsV = s => VOW.includes(String(s).slice(-1).toLocaleLowerCase("tr"));
// İlgi eki: Kemal'in, Mustafa'nın, Andaç'ın, Selin'in
const FRONT_NAMES = new Set(["kemal","celal","cemal","bilal","hilal","nihal","hayal","iclal","meral"]); // ince l: Kemal'in
// Oyuncu soyadı: "Trey Murphy III" → "Murphy III", "Jaren Jackson Jr." → "Jackson Jr." (yalnızca son ek gösterilmesin)
const NAME_SFX = /^(jr\.?|sr\.?|ii|iii|iv|v)$/i;
const surname = n => { const w=String(n||"").trim().split(/\s+/); if(w.length<2) return w[0]||""; const last=w[w.length-1]; return NAME_SFX.test(last) ? w[w.length-2]+" "+last : last; };
const gen = n => n+"'"+(endsV(n)?"n":"")+({a:"ın",ı:"ın",e:"in",i:"in",o:"un",u:"un",ö:"ün",ü:"ün"}[FRONT_NAMES.has(String(n).toLocaleLowerCase("tr").split(/\s+/).pop()) ? "e" : lastV(n)]);
const pick = a => a[Math.floor(Math.random()*a.length)];
// Gecenin manşeti: bitmiş bir gece için tek cümle
function headlineOf(d){
  const w=dayWinner(d); if(!w || w.st==="live") return "";
  const p=dayPoints(d), played=S.order.filter(u=>p[u]?.n);
  if(UI_EN){
    if(w.st==="t"){ const ws=played.filter(u=>p[u].pts===w.pts).map(pname); return ws.length===played.length ? `The night ended level: everyone on ${w.pts} pts.` : `${ws.join(" and ")} shared the night with ${w.pts} pts.`; }
    const n=pname(w.u), recs=userRecs(w.u).filter(x=>x.day===d), ok=recs.filter(x=>x.r.w>0).length;
    const second=Math.max(...played.filter(u=>u!==w.u).map(u=>p[u].pts), -99), diff=second>-99 ? w.pts-second : 0;
    const full=recs.filter(x=>x.r.w>0&&x.r.m>0&&x.r.s>0).length;
    const extra = p[w.u].dp>0 ? " Also called the player of the night." : full ? ` Got winner, margin and scorer all right in ${full} game${full>1?"s":""}.` : "";
    if(recs.length && ok===recs.length && recs.length>=3) return `${n}'s night: called all ${recs.length} winners, ${w.pts} pts.${extra}`;
    if(diff>=5) return `${n} owned the night: ${w.pts} pts, ${diff} ahead of the next.${extra}`;
    if(diff===1) return `${n} edged the night: ${w.pts} pts, by just 1.${extra}`;
    return `${n}'s night: ${recs.length?`${ok} of ${recs.length} winners right, `:""}${w.pts} pts.${extra}`;
  }
  if(w.st==="t"){ const ws=played.filter(u=>p[u].pts===w.pts).map(pname);
    return ws.length===played.length ? `Gece berabere bitti: herkes ${w.pts} puanda kaldı.` : `${ws.slice(0,-1).join(", ")} ve ${ws.at(-1)} geceyi ${w.pts} puanla paylaştı.`; }
  const n=pname(w.u), recs=userRecs(w.u).filter(x=>x.day===d), ok=recs.filter(x=>x.r.w>0).length;
  const second=Math.max(...played.filter(u=>u!==w.u).map(u=>p[u].pts), -99), diff=second>-99 ? w.pts-second : 0;
  const extra = p[w.u].dp>0 ? " Günün oyuncusunu da bildi." : recs.filter(x=>x.r.w>0&&x.r.m>0&&x.r.s>0).length ? ` ${recs.filter(x=>x.r.w>0&&x.r.m>0&&x.r.s>0).length} maçta kazanan, fark ve en skorerin üçünü birden bildi.` : "";
  if(recs.length && ok===recs.length && recs.length>=3) return `${gen(n)} gecesi: ${recs.length} maçın hepsinde kazananı bildi, ${w.pts} puan topladı.${extra}`;
  if(diff>=5) return `${n} geceye damgasını vurdu: ${w.pts} puan, en yakın rakibinden ${diff} puan fazla.${extra}`;
  if(diff===1) return `${n} geceyi kıl payı aldı: ${w.pts} puan, sadece 1 puan farkla.${extra}`;
  return `${gen(n)} gecesi: ${recs.length?`${recs.length} maçın ${ok} tanesinde kazananı bildi, `:""}${w.pts} puan topladı.${extra}`;
}
// Kayan şerit: son 24 saatte katılanlara hoş geldin + ligden haberler
function tickerItems(){
  const out=[], now=Date.now();
  // son 24 saatte katılanlar tek satırda; giriş yapan kişi kendine "hoş geldin" görmez
  const fresh=S.order.filter(u=>{ const j=S.players[u]?.joined||0; return now-j<864e5 && now-j>=0; });
  const others=fresh.filter(u=>u!==S.uid).map(pname);
  if(others.length===1) out.push({cls:"hi", t:`👋 Ligimize hoş geldin, ${others[0]}! Bol puanlı geceler.`});
  else if(others.length>1) out.push({cls:"hi", t:`👋 Ligimize hoş geldiniz: ${others.slice(0,-1).join(", ")} ve ${others.at(-1)}! Bol puanlı geceler.`});
  if(fresh.includes(S.uid)) out.push({cls:"hi", t:`👋 Hoş geldin, ${pname(S.uid)}! Her akşam maçlara tahmin yap, puanları topla.`});
  const tot=seasonTotals(), ranked=rankOrder(tot);
  const nights=allDays().filter(d=>{ const w=dayWinner(d); return w && w.st!=="live"; });
  if(nights[0]){ const h=headlineOf(nights[0]); if(h) out.push({t:`🌙 ${nights[0]===shiftDay(S.today,-1)?"Dün gece":dayNice(nights[0],{day:"numeric",month:"long"})+" gecesi"} — ${h}`}); }
  if(ranked.length>1 && tot[ranked[0]]>0){ const d=tot[ranked[0]]-tot[ranked[1]];
    out.push({t: d ? `🏀 Zirvede ${pname(ranked[0])} var: ${tot[ranked[0]]} puan. ${pname(ranked[1])} ${d} puan geride.` : `🏀 Zirvede ortalık karışık: ${pname(ranked[0])} ve ${pname(ranked[1])} ${tot[ranked[0]]} puanla eşit.`}); }
  let run=0, ru=null; for(const d of nights){ const w=dayWinner(d); if(w.st!=="w") break; if(ru===null) ru=w.u; if(w.u!==ru) break; run++; }
  if(run>=2) out.push({t:`🔥 ${pname(ru)} üst üste ${run} gecedir kazanıyor. Durduran çıkacak mı?`});
  const wk=weekKey(S.today), wp={}; for(const d of allDays()) if(weekKey(d)===wk){ const p=dayPoints(d); for(const u of S.order) wp[u]=(wp[u]||0)+(p[u]?.pts||0); }
  const wr=[...S.order].sort((a,b)=>(wp[b]||0)-(wp[a]||0)); if(wr.length>1 && (wp[wr[0]]||0)>(wp[wr[1]]||0)) out.push({t:`📆 Bu haftanın lideri ${pname(wr[0])}: ${wp[wr[0]]} puan.`});
  const D=S.days[S.today];
  if(D?.games.length){ const open=!D.games.some(started);
    out.push({t: open ? `📅 Bu gece ${D.games.length} maç var. ${D.games[0].perGame?`Her maç başlamadan 10 dk önce kilitleniyor; ilk kilit ${timeTR(D.games[0].lock)}.`:`Tahminler ${timeTR(D.games[0].lock)} itibarıyla kapanıyor.`}` : (D.games.every(g=>g.state==="post") ? `🏁 Bu gecenin ${D.games.length} maçı bitti. Skorlar sekmesine bir göz at.` : `📺 Bu gecenin maçları başladı. Tahminler kapandı, herkesin seçimi artık görünüyor.`)});
    if(open){ const q=questionOf(S.today); out.push({t:`❓ Gecenin sorusu: ${q.t}`});
      const miss=S.order.filter(u=>!(D.progress?.[u]?.size)); if(miss.length && miss.length<S.order.length) out.push({t:`⏳ Henüz tahmin yapmayanlar: ${miss.map(pname).join(", ")}.`}); }
  }
  if(!out.length) out.push({t:`🏀 ${APPN}'e hoş geldin! Her gece maçlara tahmin yap, puanları topla.`});
  return out;
}
function renderTicker(){
  const el=$("#ticker"); if(!el) return;
  const items=tickerItems(), key=items.map(x=>x.t).join("|");
  if(el.dataset.k===key) return; el.dataset.k=key;
  const row=items.map(x=>`<span class="tk-i ${x.cls||""}">${esc(x.t)}</span>`).join('<span class="tk-sep">•</span>');
  const len=items.reduce((s,x)=>s+x.t.length,0);
  el.innerHTML=`<div class="tk-track" style="--dur:${Math.max(25, Math.round(len/6))}s"><div class="tk-row">${row}<span class="tk-sep">•</span></div><div class="tk-row" aria-hidden="true">${row}<span class="tk-sep">•</span></div></div>`;
  el.classList.toggle("has-hi", items.some(x=>x.cls==="hi"));
}

/* ====================================================== duyuru ve mail uyarısı */
const lsGet = k => { try{ return localStorage.getItem(lsKey(k)); }catch(e){ return null; } };
const lsSet = (k,v) => { try{ localStorage.setItem(lsKey(k),v); }catch(e){} };
function renderBanners(){
  const box=$("#banners"); if(!box) return;
  let html="";
  const tr=trialActive() ? trialOf() : null;
  const strip=$("#trialStrip");
  if(strip){ strip.classList.toggle("hide", !tr); document.body.classList.toggle("trial-on", !!tr);
    if(tr){ const left=Math.max(0, Math.round((parseYmd(shiftDay(tr.end,1))-parseYmd(espnToday()))/864e5));
      strip.innerHTML=`<span class="ts-tag">🧪 DENEME HAFTASI</span><span class="ts-t">${dayNice(baseStart(),{day:"numeric",month:"long"})}–${dayNice(tr.end,{day:"numeric",month:"long"})} · puanlar ${dayNice(shiftDay(tr.end,1),{day:"numeric",month:"long"})} pazartesi sıfırlanacak${left?` · asıl lige ${left} gün`:""}</span><span class="ts-s">Puanlar ${dayNice(shiftDay(tr.end,1),{day:"numeric",month:"long"})} pazartesi sıfırlanır</span>`; } }
  const n=S.notice;
  // 1.51.0: duyurular süreli. Süresi yazılmamış eski duyurular 2 gün sonra kendiliğinden kalkar.
  if(n?.text && lsGet("noticeSeen")!==String(n.at) && Date.now()<(n.until || (n.at||0)+2*864e5)) html += `<div class="banner notice"><span class="bn-i">${ICON.megaphone}</span><span class="bn-t">${esc(n.text)}</span><button class="bn-x" data-bn="notice" aria-label="Kapat">✕</button></div>`;
  const later=+(lsGet("mailNudge")||0);
  if(!IS_EL && S.contactLoaded && !S.contact?.verified && Date.now()>later) html += `<div class="banner nudge"><span class="bn-i">${ICON.mail}</span><span class="bn-t"><b>${S.contact?.email?"Mail onay kodunu gir":"Mail adresini ekle"}</b> ${S.contact?.email?"Adresin kayıtlı ama onaylanmadı. Kodu girmezsen hiçbir mail gelmez; şifreni unutursan mail ile sıfırlayamazsın.":"Onaylı adres olmadan hatırlatma maili gelmez ve şifreni unutursan kodla sıfırlayamazsın."}</span>
    <span class="bn-acts"><button class="btn sm" data-bn="mail">${S.contact?.email?"Onayla":"Ekle"}</button><button class="linkish" data-bn="later">Sonra</button></span></div>`;
  // Profilini özelleştirmemiş olana (favori takım ya da avatar seçmemiş) hatırlatma
  const me=S.players[S.uid];
  const missP = me && !IS_EL ? [!me.favTeam && "favori takımını", !avImg(me.av) && "avatarını"].filter(Boolean) : [];
  if(missP.length && Date.now()>+(lsGet("profileNudge")||0)) html += `<div class="banner nudge"><span class="bn-i">${ICON.palette}</span><span class="bn-t"><b>Profilini özelleştir</b> ${missP.length===2?"Favori takımını, avatarını ve rengini seç":missP[0][0].toLocaleUpperCase("tr")+missP[0].slice(1)+" da seç"}, puan tablosunda öyle görün.</span>
    <span class="bn-acts"><button class="btn sm" data-bn="profile">Seç</button><button class="linkish" data-bn="plater">Sonra</button></span></div>`;
  box.innerHTML=html;
}
$("#trialStrip").onclick=()=>{ try{ localStorage.removeItem("trialPop_"+(S.league?.trial?.end||"")); }catch(e){} showLeaguePop(); };
$("#banners").addEventListener("click", e=>{
  const b=e.target.closest("[data-bn]"); if(!b) return;
  if(b.dataset.bn==="notice"){ lsSet("noticeSeen", String(S.notice?.at)); }
  if(b.dataset.bn==="later"){ lsSet("mailNudge", String(Date.now()+6*36e5)); }
  if(b.dataset.bn==="plater"){ lsSet("profileNudge", String(Date.now()+2*864e5)); }
  if(b.dataset.bn==="profile"){ openProfile("ayar"); setTimeout(()=>{ $(".pf-avtab")?.closest(".pf-sec")?.scrollIntoView({block:"start"}); }, 300); }
  if(b.dataset.bn==="mail"){ allPlayers().catch(()=>{}).finally(()=>openOnboard(5)); }
  renderBanners();
});

/* ====================================================== oyuncu kartı, tahmin geçmişi, takım sayfası */
document.addEventListener("click", e=>{ const p=e.target.closest(".podium [data-pu], .t-lb[data-pu], .st tr[data-pu], .t-wk[data-pu], .wkp[data-pu]"); if(p) openPlayer(p.dataset.pu); });
document.addEventListener("click", e=>{ const b=e.target.closest("[data-pb]"); if(b) openProf(b.dataset.pb, "roz"); });
$("#board").addEventListener("click", e=>{ if(e.target.closest("#lbInvite")) return openInvite(); if(e.target.closest("#lbMore")){ S.boardAll=!S.boardAll; return renderBoard(); } const p=e.target.closest("[data-pu]"); if(p) openPlayer(p.dataset.pu); });
document.addEventListener("click", e=>{ const t=e.target.closest("[data-tp]"); if(t) { e.stopPropagation(); const bk=backFrom(t); S.navBack = bk ? {...bk, key:"t:"+t.dataset.tp} : null; openTeam(t.dataset.tp); } });
// ====== Profil: herkesin kendi sayfası (Özet · İstatistik · Rozetler · kendi profilinde Ayarlar)
S.prof = {u:null, tab:"ozet"};
function openProf(u, tab="ozet"){
  if(!S.players[u]) return;
  if(BETA.on) return betaOpenProf(u, tab);
  if(u!==S.uid && tab==="ayar") tab="ozet";
  S.prof = {u, tab};
  openSheet(`<div id="profx"></div>`); paintProf();
}
function openPlayer(u){ openProf(u, "ozet"); }
function profCover(u){
  const p=S.players[u]||{}, m=/^(t|p):(\w+)$/.exec(p.av||"");
  return m?.[1]==="p" ? `<div class="pc-cover photo" style="--pc:${col(u)};--cv:url('https://a.espncdn.com/combiner/i?img=/i/headshots/nba/players/full/${m[2]}.png&w=600&h=438&scale=crop&cquality=75')"></div>`
    : m?.[1]==="t" ? `<div class="pc-cover team" style="--tc:${tcol(m[2])}"><img src="${LOGO_SMALL(m[2])}" alt=""></div>`
    : p.favTeam ? `<div class="pc-cover team soft" style="--tc:${tcol(p.favTeam)}"><img src="${LOGO_SMALL(p.favTeam)}" alt=""></div>`
    : `<div class="pc-cover plain" style="--pc:${col(u)}"><span>${esc(initials(pname(u)))}</span></div>`;
}
function profStats(u){
  const recs=userRecs(u), n=recs.length, tot=seasonTotals();
  const nights=nightsOf();   // eskiden yeniye
  const won=nights.filter(x=>x.w.st==="w"&&x.w.u===u).length;
  let best=0, cur=0; for(const x of nights){ if(x.w.st==="w"&&x.w.u===u){ cur++; best=Math.max(best,cur); } else cur=0; }
  let top=null; for(const x of nights){ const v=x.p[u]?.pts; if(v!=null && (!top || v>top.v)) top={v, d:x.d}; }
  const conf=recs.filter(x=>x.r.c);
  return {recs, n, tot:tot[u]||0, rank:[...S.order].sort((a,b)=>(tot[b]||0)-(tot[a]||0)).indexOf(u)+1, won, streak:best, curStreak:cur, top,
    w:recs.filter(x=>x.r.w>0).length, m:recs.filter(x=>x.r.m>0).length, s:recs.filter(x=>x.r.s>0).length, c:conf.length, cOk:conf.filter(x=>x.r.w>0).length,
    badges:badgesOf(u).filter(b=>b.n).length, nights};
}
const pctTxt=(a,b)=>b?"%"+Math.round(a/b*100):"–";
function paintProf(){
  const box=$("#profx"); if(!box) return;
  const {u, tab}=S.prof, me=u===S.uid, p=S.players[u]||{}, st=profStats(u);
  const fav=p.favTeam && ALLP?.teams.find(t=>t.a===p.favTeam);
  const daysIn=Math.max(1, Math.floor((Date.now()-(p.joined||Date.now()))/864e5)+1);
  const tabs=[["ozet","Özet"],["ist","İstatistik"],["roz","Rozetler"], ...(me?[["ayar","Ayarlar"]]:[])];
  let body="";
  if(tab==="ozet") body=profOzet(u, st);
  else if(tab==="ist") body=`<div class="pf-btns"><button class="btn" data-hsu="${u}" type="button">${ICON.cards}${me?"Tahmin geçmişin":"Tahmin geçmişi"}</button><button class="btn" data-wr="${u}" type="button">✨ Sezon özeti</button></div>` + (me?"":compareHTML(S.uid,u)) + espnVsHTML(u) + luckHTML(u) + analysisHTML(u) + recordsHTML(u, st) + statsBody(u);
  else if(tab==="roz") body=badgesFull(u);
  else body=`<div id="prof"></div>`;
  box.innerHTML = profCover(u) + `<div class="pc-head on-cover">${avatar(u,"lg")}<div style="min-width:0"><h3 id="shTitle" style="margin:0;color:${col(u)}">${esc(pname(u))}</h3>
      ${p.club?`<div class="pf-club">${ICON.shield}${esc(p.club)}</div>`:""}
      ${p.bio?`<div class="pf-bio">“${esc(p.bio)}”</div>`:""}
      ${(inv=>inv.length?`<div class="pf-inv">${ICON.link}Lige getirdiği: ${inv.map(x=>`<b style="color:${col(x)}">${esc(pname(x))}</b>`).join(", ")}</div>`:"")(invitedBy(u))}
      ${!me && S.uid ? `<button class="btn sm dm-btn" data-dmto="${u}" type="button">✉️ Mesaj gönder</button>` : ""}
      ${!me && S.uid ? `<button class="btn sm rival-btn ${S.players[S.uid]?.rival===u?"on":""}" id="rivalBtn" type="button">${S.players[S.uid]?.rival===u?"✓ Rakibim":"Rakibim yap"}</button>` : ""}
      <small class="muted">${st.rank}. sırada · ${st.tot} puan${p.favTeam?` · <span data-tp="${safeId(p.favTeam)}" class="linkish" style="font-size:13px">${esc(fav?.n||p.favTeam)}</span> taraftarı`:""} · Ligde ${daysIn}. günü</small></div></div>
    <div class="seg2 prof-tabs" style="grid-template-columns:repeat(${tabs.length},1fr)">${tabs.map(([k,l])=>`<button data-ptab="${k}" aria-pressed="${tab===k}">${l}</button>`).join("")}</div>
    <div class="prof-body">${body}</div>`;
  box.querySelector("[data-hsu]")?.addEventListener("click", ()=>openHistory(u));
  box.querySelector("[data-wr]")?.addEventListener("click", ()=>openWrapped(u));
  box.querySelector("#rivalBtn")?.addEventListener("click", async()=>{ const cur=S.players[S.uid]?.rival; const v=cur===u?"":u;
    try{ await updateDoc(doc(S.db,"players",S.uid),{rival:v}); S.players[S.uid].rival=v; toast(v?`${pname(u)} artık rakibin.`:"Rakip kaldırıldı."); paintProf(); render(); }catch(e){ toast("Kaydedilemedi."); } });
  box.querySelector(".prof-tabs").onclick = e => { const b=e.target.closest("[data-ptab]"); if(!b) return; S.prof.tab=b.dataset.ptab; paintProf(); };
  if(tab==="ayar") paintProfile();
  if(!ALLP && p.favTeam) allPlayers().then(()=>{ if(S.prof.u===u && $("#profx")) paintProf(); }).catch(()=>{});
}
function profOzet(u, st){
  const kpi=(v,l)=>`<div class="kpi"><b>${v}</b><small>${l}</small></div>`;
  let h = `<div class="cards2 pf-kpis">${kpi(st.tot,"Toplam puan")}${kpi(st.won,"Kazandığı gece")}${kpi(pctTxt(st.w,st.n),`Kazananı bilme (${st.n} maç)`)}${kpi(st.streak,"En uzun gece serisi")}${kpi(st.top?st.top.v:"–", st.top?`En iyi gece (${dayNice(st.top.d,{day:"numeric",month:"short"})})`:"En iyi gece")}${kpi(`${st.cOk}/${st.c}`,"Tutan banko")}</div>`;
  // form grafiği: son 10 gece
  const last=st.nights.slice(-10);
  if(last.length){
    const mx=Math.max(3,...last.map(x=>x.p[u]?.pts??0));
    h += `<div class="sec-title"><h2 style="font-size:20px">Son ${last.length} gece</h2></div><div class="formchart">${last.map(x=>{ const v=x.p[u]?.pts??0, w=x.w.st==="w"&&x.w.u===u;
      return `<div class="fc-c" title="${dayNice(x.d,{day:"numeric",month:"short"})}: ${v} puan"><span class="fc-v">${v}</span><i class="${w?"win":""}" style="height:${Math.max(4,Math.max(0,v)/mx*70)}px;--pc:${col(u)}"></i><small>${dayNice(x.d,{day:"numeric"})}</small></div>`; }).join("")}</div>
      <small class="muted">Renkli çubuklar geceyi kazandığı geceler.</small>`;
  }
  // bu gecenin tahminleri
  const D=S.days[S.today];
  if(D?.games.length){
    const locked=D.games.some(started), canSee = locked || u===S.uid;
    h += `<div class="sec-title"><h2 style="font-size:20px">Bu gecenin tahminleri</h2></div>`;
    if(!canSee){ const k=D.progress?.[u]?.size||0; h += `<div class="note">Seçimler kilit açılınca (${timeTR(D.games[0].lock)}) görünür. Şu an ${k}/${D.games.length} maça tahmin yaptı.</div>`; }
    else {
      const rows=D.games.map(g=>{ const pk=D.picks[g.id]?.[u];
        if(u!==S.uid && !started(g)) return `<div class="pt-row"><span class="pt-g">${escA(g.away.abbr)} @ ${escA(g.home.abbr)}</span><span class="muted">${timeTR(g.lock)}'de açılır</span></div>`;
        if(!pk) return `<div class="pt-row"><span class="pt-g">${escA(g.away.abbr)} @ ${escA(g.home.abbr)}</span><span class="muted">tahmin yok</span></div>`;
        const r=started(g)?scorePick(g,pk,D.daily[u]?.confGame===g.id):null;
        return `<div class="pt-row"><span class="pt-g"><img src="${LOGO_SMALL(pk.winner)}" alt="">${escA(g.away.abbr)} @ ${escA(g.home.abbr)}</span><span class="pk"><span class="rc">${escA(pk.winner)}</span><span class="rc">${pk.margin}</span><span class="rc has-face">${faceImg(pk.scorerId,"rc-face")}${esc(surname(pk.scorerName))}</span>${D.daily[u]?.confGame===g.id?'<span class="rc star-chip">★</span>':""}</span>${r&&(g.state!=="pre")?`<b class="pt-p ${r.pts>0?"pos":r.pts<0?"neg":""}">${r.pts>0?"+":""}${r.pts}</b>`:""}</div>`; }).join("");
      h += `<div class="box pt-list">${rows}</div>`;
    }
  }
  // son geceler ve en iyi bildiği takımlar
  const tm={}; for(const x of st.recs) for(const t of [x.home.abbr,x.away.abbr]){ tm[t] ||= {n:0,ok:0}; tm[t].n++; if(x.r.w>0) tm[t].ok++; }
  const bestT=Object.entries(tm).filter(([,v])=>v.n>=2).sort((a,b)=>b[1].ok/b[1].n-a[1].ok/a[1].n||b[1].n-a[1].n).slice(0,3);
  if(bestT.length) h += `<div class="sec-title"><h2 style="font-size:20px">En iyi bildiği takımlar</h2></div><div class="pc-teams">${bestT.map(([k,v])=>`<button class="pc-t" data-tp="${k}"><img src="${LOGO_SMALL(k)}" alt=""><b>%${Math.round(v.ok/v.n*100)}</b><small>${v.ok}/${v.n}</small></button>`).join("")}</div>`;
  return h;
}
// Sen ve o: iki oyuncunun sayıları yan yana
function compareHTML(a, b){
  const A=profStats(a), B=profStats(b);
  const row=(l,va,vb,na,nb)=>{ const x=na??parseFloat(String(va).replace("%","")), y=nb??parseFloat(String(vb).replace("%",""));
    const wa=isFinite(x)&&isFinite(y)&&x>y, wb=isFinite(x)&&isFinite(y)&&y>x;
    return `<div class="cmp-r"><b class="${wa?"win":""}" style="${wa?`color:${col(a)}`:""}">${va}</b><span>${l}</span><b class="${wb?"win":""}" style="${wb?`color:${col(b)}`:""}">${vb}</b></div>`; };
  const r=rivalry(a,b);
  return `<div class="sec-title"><h2 style="font-size:20px">Sen ve ${esc(pname(b))}</h2></div><div class="box cmp">
    <div class="cmp-h"><span>${avatar(a,"sm")}<b style="color:${col(a)}">${esc(pname(a))}</b></span><span>${avatar(b,"sm")}<b style="color:${col(b)}">${esc(pname(b))}</b></span></div>
    ${row("Toplam puan",A.tot,B.tot)}${row("Kazanılan gece",A.won,B.won)}${row("Kazananı bilme",pctTxt(A.w,A.n),pctTxt(B.w,B.n))}${row("Farkı bilme",pctTxt(A.m,A.w),pctTxt(B.m,B.w))}${row("En skoreri bilme",pctTxt(A.s,A.n),pctTxt(B.s,B.n))}${row("Tutan banko",`${A.cOk}/${A.c}`,`${B.cOk}/${B.c}`,A.cOk,B.cOk)}${row("Rozet",A.badges,B.badges)}
    ${r.n?`<div class="cmp-f">${r.n} maçta farklı taraf tuttunuz: <b style="color:${col(a)}">${r.me}</b> kez sen, <b style="color:${col(b)}">${r.them}</b> kez ${esc(pname(b))} haklı çıktı.</div>`:`<div class="cmp-f muted">Henüz farklı taraf tuttuğunuz, biten bir maç yok.</div>`}</div>`;
}
// Kişisel rekorlar
function recordsHTML(u, st){
  const recs=st.recs; if(!recs.length) return "";
  let br=0, cr=0; for(const x of recs.filter(x=>x.r.c)){ if(x.r.w>0){ cr++; br=Math.max(br,cr); } else cr=0; }
  const cnt=(arr)=>{ const m={}; for(const k of arr) m[k]=(m[k]||0)+1; return Object.entries(m).sort((a,b)=>b[1]-a[1])[0]; };
  const sc=cnt(recs.filter(x=>x.r.s>0).map(x=>x.r.pick.s)), tmw=cnt(recs.map(x=>x.r.pick.w));
  const it=(ico,l,v)=>`<div class="rec-i"><span class="rec-ico">${ico}</span><span><small>${l}</small><b>${v}</b></span></div>`;
  return `<div class="sec-title"><h2 style="font-size:20px">Rekorlar</h2></div><div class="recs">
    ${it("🔥","En çok puanlı gece", st.top?`${st.top.v} puan · ${dayNice(st.top.d,{day:"numeric",month:"short"})}`:"–")}
    ${it("🌙","En uzun gece serisi", `${st.streak} gece`)}
    ${it("⭐","En uzun banko serisi", `${br} banko`)}
    ${it("🎯","En çok bildiği skorer", sc?`${esc(sc[0])} (${sc[1]} kez)`:"–")}
    ${it("🏀","En çok seçtiği takım", tmw?`${esc(tmw[0])} (${tmw[1]} maç)`:"–")}</div>`;
}
// Rozetler: kazanılanlar büyük ve renkli, kalanlar ilerlemeyle
function badgesFull(u){
  const all=badgesOf(u), got=all.filter(b=>b.n), pts=badgePts(all), bb=badgeBoard(), rank=bb.findIndex(x=>x.u===u)+1;
  const own={}; for(const x of S.order) for(const b of badgesOf(x)) if(b.n) own[b.id]=(own[b.id]||0)+1;
  const tc={}; for(const b of got) tc[b.tier]=(tc[b.tier]||0)+1;
  let html=`<div class="bsum"><div class="bsum-p"><b>${pts}</b><small>rozet puanı</small></div><div class="bsum-r"><b>${got.length}<small>/${all.length}</small></b><small>rozet</small></div><div class="bsum-r"><b>${rank||"–"}.</b><small>rozet sırası</small></div></div>
    <div class="btiers">${Object.entries(BTIER).map(([k,v])=>`<span class="bt-chip t-${k}">${v.n} <b>${tc[k]||0}</b><small>+${v.p}</small></span>`).join("")}</div>`;
  // 1.40.4 (beta): kazanılan ya da ilerlenen rozetler kendi kategorisinden çıkar, en üstte tek listede durur (tekrar etmez)
  const lvOf=id=>all.filter(b=>b.fam===id);
  const score=f=>{ const lv=lvOf(f[0]), have=lv.filter(b=>b.n).length, nx=lv.find(b=>!b.n), v=lv[0]?.val||0, prev=have?lv[have-1].t:0;
    return have*1000 + (nx ? Math.max(0,Math.min(999,(v-prev)/((nx.t-prev)||1)*999)) : 999); };
  const started=f=>{ const lv=lvOf(f[0]); return lv.some(b=>b.n) || (lv[0]?.val||0)>0; };
  const card=([id,cat,fico,name,th])=>{
    const lv=lvOf(id), have=lv.filter(b=>b.n), top=have[have.length-1], next=lv.find(b=>!b.n), v=lv[0].val;
    const prev = top ? top.t : 0, pct = next ? Math.min(100, Math.max(0,(v-prev)/(next.t-prev)*100)) : 100;
    if(cat==="takim" || cat==="oyuncu") return `<div data-bfam="${id}" data-cat="${cat}" class="bfam mini ${top?"on t-"+top.tier:"locked"}" title="${esc(lv[0].desc)}"><span class="bf-ico">${fico}</span><span class="bf-b"><b>${esc(name.replace(/ uzmanı$/,""))}</b><span class="bd-bar"><i style="width:${Math.min(100,v/lv[0].t*100)}%"></i></span><span class="bf-pr">${top?"✓ kazanıldı":`${v}/${lv[0].t}`}</span></span></div>`;
    return `<div data-bfam="${id}" data-cat="${cat}" class="bfam ${top?"on t-"+top.tier:"locked"}"><span class="bf-ico">${fico}</span>
      <span class="bf-b"><b>${esc(name)}</b>${top?`<em class="bf-lv t-${top.tier}">${th.length>1?`Seviye ${top.lvl}/${th.length} · `:""}${top.tier==="o"?"Özel rozet":BTIER[top.tier].n} · +${BTIER[top.tier].p}</em>`:`<em class="bf-lv">Kilitli · ${lv[0].tier==="o"?"Özel rozet":BTIER[lv[0].tier].n} +${BTIER[lv[0].tier].p}</em>`}
      <small>${next?esc(next.desc):esc(lv[lv.length-1].desc)}</small>${!next?`<span class="bf-pr">✓ ${th.length>1?"Bütün seviyeler tamam":"Kazanıldı"}</span>`:""}
      ${next?`<span class="bd-bar"><i style="width:${pct}%"></i></span><span class="bf-pr">${v}/${next.t}${own[next.id]?` · ligde ${own[next.id]} kişide var`:""}</span>`:""}
      <span class="bf-dots">${lv.map(b=>`<i class="${b.n?"on t-"+b.tier:""}" title="${esc(b.name+" · "+BTIER[b.tier].n+" (+"+BTIER[b.tier].p+")")}"></i>`).join("")}</span></span></div>`; };
  const moved = BETA.on ? new Set(BFAM.filter(started).map(f=>f[0])) : new Set();
  if(BETA.on){ const top=BFAM.filter(f=>moved.has(f[0])).sort((x,y)=>score(y)-score(x));
    html+=`<div class="sec-title" data-btop="1"><h2 style="font-size:19px">⭐ ${u===S.uid?"Kazandıkların ve ilerlediklerin":"Kazandıkları ve ilerledikleri"}</h2><span class="aside">${got.length} kazanıldı · ${top.length} rozette ilerleme</span></div>`
      + (top.length ? `<div class="bfams" data-btop="1">${top.filter(f=>f[1]!=="takim"&&f[1]!=="oyuncu").map(card).join("")}</div>${top.some(f=>f[1]==="takim"||f[1]==="oyuncu")?`<div class="bfams mini" data-btop="1">${top.filter(f=>f[1]==="takim"||f[1]==="oyuncu").map(card).join("")}</div>`:""}`
        : `<p class="muted bf-sub" data-btop="1">${u===S.uid?"Henüz hiçbir rozette ilerlemen yok. İlk rozetler birkaç gece içinde gelir.":"Henüz hiçbir rozette ilerlemesi yok."}</p>`); }
  for(const [cat,ico,cname] of BCATS){
    const fams=BFAM.filter(f=>f[1]===cat && !moved.has(f[0])); if(!BFAM.some(f=>f[1]===cat)) continue;
    const cGot=all.filter(b=>b.cat===cat && b.n).length, cAll=all.filter(b=>b.cat===cat).length;
    const sub = cat==="takim" ? `<p class="muted bf-sub">Bir takımın maçlarında 10 kez kazananı doğru bil · Özel rozet +3</p>` : cat==="oyuncu" ? `<p class="muted bf-sub">Maçın en skorerini bu oyuncu olarak 3 kez doğru bil · Özel rozet +3</p>` : "";
    html+=`<div class="sec-title"><h2 style="font-size:19px">${ico} ${cname}</h2><span class="aside">${BETA.on?`${fams.length} rozet henüz başlamadı`:`${cGot}/${cAll}`}</span></div>${sub}<div class="bfams${sub?" mini":""}">${fams.length?fams.map(card).join(""):`<p class="muted bf-sub">Bu kategorinin bütün rozetleri yukarıda.</p>`}</div>`;
  }
  return html;
}
// Tahmin geçmişi (herkes için) + CSV (yalnızca kendin)
function openHistory(u=S.uid, flt="all", team=""){
  const all=userRecs(u).reverse(), me=u===S.uid;
  let recs = flt==="ok" ? all.filter(x=>x.r.w>0) : flt==="no" ? all.filter(x=>!(x.r.w>0)) : flt==="banko" ? all.filter(x=>x.r.c) : flt==="full" ? all.filter(x=>x.r.w>0&&x.r.m>0&&x.r.s>0) : all;
  if(team) recs=recs.filter(x=>x.home?.abbr===team || x.away?.abbr===team);
  const n=all.length, w=all.filter(x=>x.r.w>0).length, m=all.filter(x=>x.r.m>0).length, sc=all.filter(x=>x.r.s>0).length, pts=all.reduce((t,x)=>t+(x.r.pts||0),0);
  const pc=a=>n?Math.round(a/n*100):0;
  // seriler (kronolojik)
  let cur=0, best=0; for(const x of [...all].reverse()){ if(x.r.w>0){ cur++; best=Math.max(best,cur); } else cur=0; }
  let curNow=0; for(const x of all){ if(x.r.w>0) curNow++; else break; }
  const bank=all.filter(x=>x.r.c), bankOk=bank.filter(x=>x.r.w>0).length;
  // gece gece puan ve o gecenin sırası
  const nights=[...new Set(all.map(x=>x.day))];
  const nInfo=Object.fromEntries(nights.map(d=>{ const dp=dayPoints(d); const mine=dp[u]?.pts??0; const rank=1+S.order.filter(o=>(dp[o]?.pts??-99)>mine).length; return [d,{pts:mine, rank, of:S.order.filter(o=>dp[o]?.n).length}]; }));
  const bestN=nights.reduce((b,d)=>!b||nInfo[d].pts>nInfo[b].pts?d:b, null);
  const last=nights.slice(0,20).reverse(), mx=Math.max(1,...last.map(d=>Math.abs(nInfo[d].pts)));
  const spark = last.length>1 ? `<div class="hs-spark">${last.map(d=>`<i class="${nInfo[d].pts<0?"neg":""}" style="height:${Math.max(6,Math.abs(nInfo[d].pts)/mx*100)}%" title="${dayNice(d,{day:"numeric",month:"short"})}: ${nInfo[d].pts} puan"></i>`).join("")}</div><small class="muted">Son ${last.length} gecede aldığı puanlar</small>` : "";
  const teams=[...new Set(all.flatMap(x=>[x.home?.abbr,x.away?.abbr]).filter(Boolean))].sort();
  const sum = n ? `<div class="hs-sum"><span><b>${n}</b><small>maç</small></span><span><b>%${pc(w)}</b><small>kazanan</small></span><span><b>%${pc(m)}</b><small>fark</small></span><span><b>%${pc(sc)}</b><small>skorer</small></span><span><b>${pts}</b><small>maç puanı</small></span></div>
    <div class="hs-sum hs-sum2"><span><b>${curNow}</b><small>şu anki seri</small></span><span><b>${best}</b><small>en uzun seri</small></span><span><b>${bank.length?`${bankOk}/${bank.length}`:"–"}</b><small>banko</small></span><span><b>${bestN?nInfo[bestN].pts:"–"}</b><small>${bestN?`en iyi gece (${dayNice(bestN,{day:"numeric",month:"short"})})`:"en iyi gece"}</small></span></div>
    ${spark}
    <div class="chips hs-f">${[["all","Hepsi"],["ok","Bildikleri"],["no","Bilemedikleri"],["full","Üçünü de bildikleri"],["banko","Bankolar"]].map(([k,l])=>`<button class="chip" data-hsf="${k}" aria-pressed="${flt===k}">${l}</button>`).join("")}</div>
    <select class="adm-in hs-team" id="hsTeam"><option value="">Bütün takımlar</option>${teams.map(t=>`<option value="${t}" ${t===team?"selected":""}>${esc(ALLP?.teams.find(x=>x.a===t)?.n||t)}</option>`).join("")}</select>` : "";
  const ch=(t,ok)=>`<span class="rc ${ok?"ok":"no"}"><i>${ok?"✓":"✗"}</i>${esc(t)}</span>`;
  const byDay={}; for(const x of recs) (byDay[x.day] ||= []).push(x);
  const rows=Object.entries(byDay).map(([d,list])=>`<div class="hs-n"><div class="hs-nh"><b>${dayNice(d,{day:"numeric",month:"long",weekday:"short"})}</b><span>${nInfo[d]?`${nInfo[d].pts} puan · gece ${nInfo[d].rank}.${nInfo[d].of?`/${nInfo[d].of}`:""}`:""}</span></div>
    ${list.map(x=>{ const g=S.arch.games[x.gid]||{}, fav=g.fav, upset=fav && x.r.pick.w && x.r.pick.w!==fav && x.r.w>0, df=Math.abs((x.home?.score??0)-(x.away?.score??0));
      return `<div class="hs" data-og="${escA(x.day)}|${escA(x.gid)}" role="button" tabindex="0" title="Maçın istatistikleri"><div class="hs-h"><span class="hs-m"><img src="${LOGO_SMALL(x.away.abbr)}" alt="">${escA(x.away.abbr)} <b>${x.away.score??""}–${x.home.score??""}</b> ${escA(x.home.abbr)}<img src="${LOGO_SMALL(x.home.abbr)}" alt="">${g.cup?`<span class="cup-mini">${ICON.cup}</span>`:""}</span><span class="hs-p ${x.r.pts>0?"pos":x.r.pts<0?"neg":""}">${x.r.pts>0?"+":""}${x.r.pts}</span></div>
        <div class="pk">${ch(x.r.pick.w||"–",x.r.w>0)}${ch((x.r.pick.m||"–")+(x.r.m===2?" 🎯":""),x.r.m>0)}${ch(x.r.pick.s||"–",x.r.s>0)}${x.r.c?'<span class="rc"><i>★</i>banko</span>':""}</div>
        <small class="hs-x">Sonuç: ${escA(x.winner||"")} ${df} farkla (${bucketOf(g,df)})${g.top?.length?` · en skorer ${esc(g.top.map(t=>t.name).join(", "))} ${g.top[0].pts}`:""}${fav?` · ESPN favorisi ${esc(fav)}`:""}${upset?' · <b class="hs-up">favorinin tersine bildi</b>':""}</small></div>`; }).join("")}</div>`).join("");
  setTimeout(()=>setCtx("Tahmin geçmişine dön", ()=>openHistory(u, flt, team)));
  openSheet(`<div class="hs-top">${avatar(u,"sm")}<h3 id="shTitle" style="margin:0">${me?"Tahmin geçmişin":`${esc(pname(u))} · tahmin geçmişi`}</h3></div><p class="muted">${n} biten maç${leagueStart()>(S.cfg?.seasonStart||"")?" (bu lig)":""}.</p>
    ${sum}${n?`${me?`<button class="btn" id="csvBtn" type="button">${ICON.download}Excel için indir (CSV)</button>`:""}<div class="hs-list">${rows||emptyBox("filter", "Bu filtrede maç yok.")}</div>`:`<div class="note">${me?"Tahmin yaptığın":"Tahmin yaptığı"} maçlar bittikçe burada listelenecek.</div>`}`);
  $$("#sheet [data-hsf]").forEach(b=>b.onclick=()=>openHistory(u, b.dataset.hsf, team));
  $("#hsTeam")?.addEventListener("change", e=>openHistory(u, flt, e.target.value));
  $("#csvBtn")?.addEventListener("click", ()=>{
    const q=v=>`"${String(v??"").replace(/"/g,'""')}"`;
    const head=["Tarih","Deplasman","Ev sahibi","Skor","Kazanan","Tahminin","Fark tahmini","Skorer tahmini","Banko","Kazanan doğru","Fark doğru","Skorer doğru","Puan"];
    const lines=recs.map(x=>[`${x.day.slice(6)}.${x.day.slice(4,6)}.${x.day.slice(0,4)}`, x.away.abbr, x.home.abbr, `${x.away.score??""}-${x.home.score??""}`, x.winner, x.r.pick.w, x.r.pick.m, x.r.pick.s, x.r.c?"evet":"", x.r.w>0?"evet":"hayır", x.r.m>0?"evet":"hayır", x.r.s>0?"evet":"hayır", x.r.pts].map(q).join(";"));
    const blob=new Blob(["﻿"+[head.map(q).join(";"),...lines].join("\r\n")],{type:"text/csv;charset=utf-8"});
    const a=document.createElement("a"); a.href=URL.createObjectURL(blob); a.download=`nba-tahmin-${slug(pname(u))||"tahminler"}.csv`; document.body.append(a); a.click(); a.remove(); setTimeout(()=>URL.revokeObjectURL(a.href),4000);
  });
}
// 1.49.0: takım sezon istatistikleri ve lig sıraları (data/teamstats.json, günde bir güncellenir)
let TSTATS=null;
async function teamStatsAll(){ if(!TSTATS) TSTATS=IS_EL ? {t:{}} : await getJSON(DATA+"teamstats.json").catch(()=>({t:{}})); return TSTATS; }
const TS_ROWS=[["avgPoints","Sayı",1,1],["fieldGoalPct","İsabet",1,1,"%"],["threePointPct","Üçlük isabeti",1,1,"%"],["avgThreePointFieldGoalsMade","Maç başı üçlük",1,1],
  ["freeThrowPct","Serbest atış",1,1,"%"],["avgRebounds","Ribaund",1,1],["avgOffensiveRebounds","Hücum ribaundu",1,1],["avgAssists","Asist",1,1],
  ["avgSteals","Top çalma",1,1],["avgBlocks","Blok",1,1],["avgTurnovers","Top kaybı",0,1],["assistTurnoverRatio","Asist / top kaybı",1,2]];
async function teamSeasonHTML(abbr){
  const T=(await teamStatsAll()).t||{}, me=T[abbr]; if(!me) return "";
  const all=Object.values(T), n=all.length;
  return `<div class="ts-grid">${TS_ROWS.filter(([k])=>me[k]!=null).map(([k,l,hi,dp,pc])=>{ const v=me[k], r=1+all.filter(x=>x[k]!=null && (hi?x[k]>v:x[k]<v)).length;
    return `<div class="ts-c ${r<=8?"good":r>n-8?"bad":""}"><small>${l}</small><b class="tnum">${pc?"%":""}${v.toFixed(dp).replace(".",",")}</b><i>Ligde ${r}.</i></div>`; }).join("")}</div>
    <p class="cl-hint" style="margin-top:6px">Yeşil: ligin ilk 8'i · kırmızı: son 8'i. Maç başına ortalama.</p>`;
}
// form: oynanan son 15 maçın skor farkı (yukarı galibiyet, aşağı mağlubiyet)
function teamFormHTML(evs, abbr){
  const done=evs.filter(e=>e.competitions?.[0]?.status?.type?.completed).slice(-15); if(done.length<2) return "";
  const sv=v=>+(v?.value ?? v?.displayValue ?? v ?? 0);
  const rows=done.map(e=>{ const c=e.competitions[0], me=c.competitors.find(x=>x.team?.abbreviation===abbr), op=c.competitors.find(x=>x!==me);
    return {m:sv(me?.score)-sv(op?.score), o:op?.team?.abbreviation||"", d:new Date(e.date), h:me?.homeAway==="home", og:`${usDay(e.date)}|${e.id}`}; });
  const mx=Math.max(10,...rows.map(r=>Math.abs(r.m))), w=rows.filter(r=>r.m>0).length, avg=rows.reduce((t,r)=>t+r.m,0)/rows.length;
  return `<div class="tf"><div class="tf-bars">${rows.map(r=>`<span data-og="${escA(r.og)}" role="button" tabindex="0" title="${r.h?"vs":"@"} ${escA(r.o)} ${r.m>0?"+":""}${r.m} · maçı aç"><i class="${r.m>0?"w":"l"}" style="height:${Math.max(6,Math.abs(r.m)/mx*50)}%"></i><img src="${LOGO_SMALL(r.o)}" alt=""></span>`).join("")}</div>
    <p class="cl-hint">Son ${rows.length} maç: ${w} galibiyet, ${rows.length-w} mağlubiyet · ortalama fark ${avg>0?"+":""}${avg.toFixed(1).replace(".",",")}. Çubuklar maç sonu farkı, soldan sağa eskiden yeniye.</p></div>`;
}
// oyuncu kartı: ayrımlar (ev / deplasman, galibiyet / mağlubiyet, aylar, rakipler)
async function athSplitsHTML(id){
  const d=await cached("sp_"+id, `${WEB}/common/v3/sports/basketball/nba/athletes/${id}/splits`, 30*60e3).catch(()=>null); if(!d) return "";
  const lab=d.labels||[], ix=k=>lab.indexOf(k), cats=d.splitCategories||[];
  const pick=(cat,names)=>{ const c=cats.find(x=>x.name===cat); return (c?.splits||[]).filter(s=>!names||names.includes(s.displayName)); };
  const TR={"Home":"İç saha","Road":"Deplasman","Wins":"Galibiyet","Losses":"Mağlubiyet","October":"Ekim","November":"Kasım","December":"Aralık","January":"Ocak","February":"Şubat","March":"Mart","April":"Nisan"};
  const rows=[...pick("split",["Home","Road"]), ...pick("byResult"), ...pick("byMonth",Object.keys(TR))];
  if(!rows.length) return "";
  const cols=[["GP","Maç"],["PTS","Sayı"],["REB","Rib"],["AST","Ast"],["FG%","İsabet %"],["3P%","Üçlük %"],["MIN","Dk"]].filter(([k])=>ix(k)>=0);
  const opp=pick("byOpponent").filter(s=>+s.stats[ix("GP")]>0).sort((a,b)=>parseFloat(b.stats[ix("PTS")])-parseFloat(a.stats[ix("PTS")]));
  const tc=v=>String(v??"").replace(".",",");
  // 1.51.0: sezonluk verim (gerçek isabet, etkili isabet, serbest atış oranı); "All Splits" satırının maç başı isabet-deneme sayılarından
  const al=pick("split",["All Splits"])[0], ma=(k,i)=>al?+String(al.stats[ix(k)]||"0-0").split("-")[i]||0:0;
  let eff="";
  if(al && ma("FG",1)>0){ const fgm=ma("FG",0), fga=ma("FG",1), tpm=ma("3PT",0), ftm=ma("FT",0), fta=ma("FT",1), pts=+al.stats[ix("PTS")]||0;
    const ts=pts/(2*(fga+0.44*fta))*100, efg=(fgm+0.5*tpm)/fga*100, ftr=fta/fga*100, f=v=>"%"+v.toFixed(1).replace(".",",");
    eff=`<div class="sec-title"><h2 style="font-size:20px">Verim</h2><span class="aside">bu sezon</span></div>
      <div class="cards2 ath-k ath-eff"><div class="kpi"><b>${f(ts)}</b><small>Gerçek isabet (TS)</small></div><div class="kpi"><b>${f(efg)}</b><small>Etkili isabet (eFG)</small></div><div class="kpi"><b>${ftr.toFixed(0)}</b><small>Serbest atış oranı</small></div></div>
      <p class="cl-hint" style="margin:6px 0 0">Gerçek isabet serbest atışları da sayar; etkili isabette üçlük 1,5 şut değerindedir. NBA ortalaması yaklaşık TS %57-58, eFG %54-55. Serbest atış oranı: 100 şut denemesine düşen serbest atış denemesi.</p>`; }
  return `${eff}<div class="sec-title"><h2 style="font-size:20px">Ayrımlar</h2><span class="aside">bu sezon, maç başına</span></div>
    <div class="cl-tbl"><table><thead><tr><th></th>${cols.map(([,l])=>`<td>${l}</td>`).join("")}</tr></thead><tbody>${rows.map(s=>`<tr style="cursor:default"><th>${TR[s.displayName]||esc(s.displayName)}</th>${cols.map(([k])=>`<td>${k==="PTS"?`<b>${tc(s.stats[ix(k)])}</b>`:tc(s.stats[ix(k)])}</td>`).join("")}</tr>`).join("")}</tbody></table></div>
    ${opp.length>1?`<p class="cl-hint" style="margin-top:8px">En çok sayı attığı rakip: <b>${esc(opp[0].displayName)}</b> (${tc(opp[0].stats[ix("PTS")])}) · en az: <b>${esc(opp[opp.length-1].displayName)}</b> (${tc(opp[opp.length-1].stats[ix("PTS")])})</p>`:""}`;
}
// Takım sayfası: son maçlar, sıradaki maçlar, sakatlar ve senin bu takımla karnen
S.sched={};
async function openTeam(abbr){ openSheet('<div id="tmRoot"></div>'); const nm=()=>ALLP?.teams?.find(x=>x.a===abbr)?.n||abbr;
  setCtx(`${nm()} sayfasına dön`, ()=>openTeam(abbr)); await teamPage(abbr, $("#tmRoot")); setCtx(`${nm()} sayfasına dön`, ()=>openTeam(abbr)); navBackBtn("t:"+abbr); }
async function teamPage(abbr, root, opts={}){
  await allPlayers().catch(()=>{});
  const t=ALLP?.teams.find(x=>x.a===abbr) || {a:abbr,n:abbr};
  const id=t.id || Object.values(S.days).flatMap(D=>D.games).flatMap(g=>[g.home,g.away]).find(x=>x.abbr===abbr)?.id;
  root.innerHTML=(`<div class="pc-cover team" style="--tc:${YE()?yCol(abbr):tcol(abbr)}"><img src="${LOGO_SMALL(abbr)}" alt=""></div><div class="pc-head on-cover" ${YE()?`style="--tc:${yCol(abbr)};--ti:${yInk(yCol(abbr))}"`:""}><div><h3 ${opts.view?"":'id="shTitle"'} style="margin:0">${esc(t.n)}</h3><small class="muted tmRec">Yükleniyor…</small></div>${opts.head||""}</div><div class="tmTop"></div><div class="tmBody"></div>${opts.view?'<div class="tmMore"></div>':""}`);
  nbaStandings().then(()=>{ const el=root.querySelector(".tmTop"); if(el) el.innerHTML=teamStatsHTML(abbr); }).catch(()=>{});
  let sch=null;
  let evs=[]; if(id){ try{ evs=await teamSched(abbr, id); sch=S.sched[id]?.data; }catch(e){} }
  const side=e=>{ const c=e.competitions[0], me=c.competitors.find(x=>x.team?.abbreviation===abbr), op=c.competitors.find(x=>x!==me); return {c,me,op}; };
  const roster = id ? await loadRoster({id, abbr, logo:LOGO_SMALL(abbr)}).catch(()=>[]) : [];
  await loadInj().catch(()=>{});
  const inj=injOfTeam(abbr);
  const my=userRecs(S.uid).filter(x=>x.home.abbr===abbr||x.away.abbr===abbr), ok=my.filter(x=>x.r.w>0).length;
  if(!root.isConnected) return;
  const DIV={Atlantic:"Atlantik",Central:"Merkez",Southeast:"Güneydoğu",Northwest:"Kuzeybatı",Pacific:"Pasifik",Southwest:"Güneybatı",Eastern:"Doğu",Western:"Batı"};
  const stand=UI_EN ? (sch?.team?.standingSummary||"") : (sch?.team?.standingSummary||"").replace(/^(\d+)\w*\s+in\s+(\w+)\s+(Division|Conference)$/i,(m,n,d,k)=>`${DIV[d]||d} ${/conf/i.test(k)?"Konferansı":"Grubu"}nda ${n}.`);
  root.querySelector(".tmRec").textContent=[sch?.team?.recordSummary?`${sch.team.recordSummary} (G-M)`:"", stand].filter(Boolean).join(" · ");
  root.querySelector(".tmBody").innerHTML=`
    <div class="sec-title"><h2 style="font-size:20px">Fikstür</h2><span class="aside">bütün sezon</span></div><div class="fx-wrap">${fixtureHTML(evs, abbr)}</div>
    ${teamFormHTML(evs, abbr)?`<div class="sec-title"><h2 style="font-size:20px">Form</h2><span class="aside">son maçların farkı</span></div>${teamFormHTML(evs, abbr)}`:""}
    <div class="sec-title"><h2 style="font-size:20px">Sezon istatistikleri</h2><span class="aside">ligdeki sırasıyla</span></div><div class="tmSeas"><p class="cl-none">Yükleniyor…</p></div>
    <div class="sec-title"><h2 style="font-size:20px">Sakatlar</h2></div>
    ${inj.length?`<div class="tm-list">${inj.map(p=>`<button class="tm-g tm-inj" data-ath="${p.id}"><span class="tm-r ${p.o?"L":"T"}"></span><span>${esc(p.n)}<small class="inj-st"><span class="inj-mn" data-injmn="${p.id}" data-injfull="1"></span></small>${p.c?`<small class="inj-c">${esc(p.c)}</small>`:""}</span><small>${UI_EN?({Oynamıyor:"Out",Belirsiz:"Questionable",Cezalı:"Suspended"}[p.s]||p.s):p.s}${p.y?` · ${esc(UI_EN?p.y.toLowerCase():(INJ_PART[p.y]||p.y).toLocaleLowerCase("tr"))}`:""}</small></button>`).join("")}</div>`:emptyBox("heal", "Sakat oyuncu yok.")}
    <div class="sec-title"><h2 style="font-size:20px">Senin karnen</h2></div>
    ${my.length?`<div class="box"><b style="font-size:20px">%${Math.round(ok/my.length*100)}</b> <span class="muted">bu takımın ${my.length} maçında kazananı bildin</span>
      <div class="pk" style="margin-top:8px;display:flex;flex-wrap:wrap;gap:4px">${my.slice(-6).reverse().map(x=>`<span class="rc ${x.r.w>0?"ok":"no"}"><i>${x.r.w>0?"✓":"✗"}</i>${escA(x.away.abbr)}–${escA(x.home.abbr)}</span>`).join("")}</div></div>`:emptyBox("cards", "Bu takımın maçlarına tahmin yaptıkça karnen burada oluşacak.")}`;
  bindFixture(root.querySelector(".fx-wrap"), abbr);
  teamSeasonHTML(abbr).then(h=>{ const el=root.querySelector(".tmSeas"); if(el) el.innerHTML=h||`<p class="cl-none">Sezon istatistiklerine şu an ulaşılamıyor.</p>`; }).catch(()=>{});
  // kadro: seçilen istatistiğe göre (sayı, ribaund, asist, top çalma, blok, saha içi %, üçlük %, maç)
  if(roster.length){
    const box=document.createElement("div"); root.querySelector(".tmBody").appendChild(box);
    const RS={pts:["Sayı",p=>p.pts/p.gp,1],reb:["Ribaund",p=>p.reb/p.gp,1],ast:["Asist",p=>p.ast/p.gp,1],stl:["Top çalma",p=>(p.stl||0)/p.gp,1],blk:["Blok",p=>(p.blk||0)/p.gp,1],
      fg:["Saha içi %",p=>p.fga?p.fgm/p.fga*100:null,0],tp:["Üçlük %",p=>p.tpa?p.tpm/p.tpa*100:null,0],gp:["Maç",p=>p.gp,2]};
    const paint=()=>{ const k=RS[S.rsort]?S.rsort:"pts", [lab,f,fmt]=RS[k];
      const rs=roster.map(p=>{ const st=S.pstats[p.id]; return {...p, v: st&&st.gp ? f(st) : null}; }).sort((a,b)=>(b.v??-1)-(a.v??-1));
      const show=v=> v==null ? "–" : fmt===0 ? "%"+v.toFixed(1) : fmt===2 ? String(v) : v.toFixed(1);
      box.innerHTML=`<div class="sec-title"><h2 style="font-size:20px">Kadro</h2><span class="aside">${lab.toLocaleLowerCase("tr")}${fmt===2?" sayısına":fmt===0?"na":" ortalamasına"} göre</span></div>
        <div class="chips rs-f">${Object.entries(RS).map(([kk,[l]])=>`<button class="chip" data-rs="${kk}" aria-pressed="${kk===k}">${l}</button>`).join("")}</div>
        <div class="roster">${rs.map(p=>`<button class="ro-p" data-ath="${p.id}"><img src="${FACE(p.id)}" alt="" loading="lazy"><span><b>${esc(p.name)}</b><small>${esc(p.pos||"")}${p.jersey?" · #"+p.jersey:""}${S.inj?.[p.id]?` · ${injBadge(p.id)}`:""}</small></span><em>${show(p.v)}</em></button>`).join("")}</div>`;
      box.querySelectorAll("[data-rs]").forEach(b=>b.onclick=e=>{ e.stopPropagation(); S.rsort=b.dataset.rs; paint(); }); };
    paint(); }
  if(opts.view) await opts.after?.(root.querySelector(".tmMore"), {roster, evs});
}

/* ====================================================== Eksik tahmin uyarısı */
function renderAlert(){
  const el=$("#alert"); if(!el) return;
  const D=S.days[S.today];
  el.classList.remove("sticky");
  if(!S.uid || !D || !D.games.length){ el.innerHTML=""; return; }
  const open = D.games.filter(g=>!started(g));
  if(!open.length){ el.innerHTML=""; return; }
  const missing = open.filter(g=>!D.picks[g.id]?.[S.uid]);
  const daily = D.daily[S.uid]||{};
  const noBanko = !daily.confGame && !D.games.some(started);
  const noDp = !daily.dayPlayerId && !D.games.some(started);
  const noQ = !daily.q && !D.games.some(started);
  const inj = injuryAlerts(D);
  if(!missing.length && !noBanko && !noDp && !noQ && !inj.length){ el.innerHTML=""; return; }
  // en yakın kilit: eksik maçlar ya da (günün oyuncusu eksikse) ilk maç
  const locks = missing.map(g=>g.lock.getTime());
  if(noDp || noBanko || noQ || inj.length) locks.push(D.games[0].nightLock.getTime());
  const ms = Math.min(...locks) - Date.now();
  if(ms > 12*36e5 && !inj.length){ el.innerHTML=""; return; }   // 12 saatten uzaksa gösterme (sakatlık hariç)
  const h=Math.floor(ms/36e5), m=Math.max(0,Math.floor(ms%36e5/6e4));
  const when = ms<=0 ? "Tahminler kilitleniyor" : `Kilide ${h?h+" sa ":""}${m} dk kaldı`;
  const parts=[];
  if(inj.length) parts.push(`<b>${inj.map(esc).join(", ")} oynamayacak</b>`);
  if(missing.length) parts.push(`<b>${missing.length} maç eksik</b>`);
  if(noBanko) parts.push("Banko seçilmedi");
  if(noDp) parts.push("Günün oyuncusu seçilmedi");
  if(noQ) parts.push("Gecenin sorusu cevaplanmadı");
  const urgent = ms < 60*60e3;
  // Bu Gece sekmesinde aynı bilgi "Bu gece eksiklerin" kutusunda var; son 1 saate kadar ikinci kez gösterme
  if(!urgent && S.tab==="tahmin" && S.sub==="maclar" && S.day===S.today){ el.innerHTML=""; return; }
  el.classList.toggle("sticky", urgent);   // son 1 saatte ekranın üstüne yapışır
  el.innerHTML = `<button class="alert ${urgent?"urgent":""}" id="alertBtn"><span class="al-dot"></span><span class="al-tx"><span>${when}</span><span>${parts.join(" · ")}</span></span><span class="al-go">Tamamla ›</span></button>`;
  $("#alertBtn").onclick = () => {
    if(S.day!==S.today){ S.day=S.today; }
    S.sub="maclar"; $$("#subSel button").forEach(x=>x.setAttribute("aria-pressed", x.dataset.v==="maclar"));
    $("#subMaclar").classList.remove("hide"); $("#subTahminler").classList.add("hide");
    if(location.hash!=="#tahmin") location.hash="#tahmin"; else showDay();
    setTimeout(()=>{ const first=$(".game.missing"); first?.scrollIntoView({behavior:"smooth",block:"center"}); }, 900);
  };
}
setInterval(()=>{ if(S.uid) { renderAlert(); if(S.tab==="tahmin" && S.sub==="maclar") $$(".lock-note").forEach(el=>{ const g=S.days[S.day]?.games.find(x=>x.id===el.closest(".game")?.dataset.gid); if(g) el.textContent=lockLeft(g); });
  $$("[data-ring]").forEach(el=>{ const g=S.days[S.day]?.games.find(x=>x.id===el.dataset.ring); if(g) el.outerHTML=ringHTML(g); }); } }, 30e3);

/* ====================================================== NBA sekmesi: puan durumu, liderler, takımlar, oyuncular */
const WEB = "https://site.web.api.espn.com/apis";
S.nba = { sub:(()=>{ try{ return localStorage.getItem("nbaSub")||"puan"; }catch(e){ return "puan"; } })(), view:"conf", cat:"pts", q:"", tonight:false };
S.nbaC = {};
async function cached(key, url, ttl=10*60e3){
  const c=S.nbaC[key]; if(c && Date.now()-c.at<ttl) return c.data;
  const data = IS_EL && /espn\.com/.test(url) ? await elWeb(url) : await elFetch(url); S.nbaC[key]={at:Date.now(), data}; return data;
}
const stOf = (e, n) => { const x=e.stats.find(s=>s.name===n || s.type===n || s.abbreviation===n); return x ? (x.displayValue ?? x.value) : ""; };
const wlOf = e => `${stOf(e,"wins")||0}-${stOf(e,"losses")||0}`;
const streakTR = v => String(v||"–").replace(/^W/,"G").replace(/^L/,"M");
async function nbaStandings(){
  const d=await cached("st", `${WEB}/v2/sports/basketball/nba/standings?level=3`);
  const confs=(d.children||[]).map(c=>{ const divs=(c.children||[]).map(dv=>({name:dv.name, entries:dv.standings?.entries||[]}));
    const entries=divs.flatMap(x=>x.entries).sort((a,b)=>(+stOf(a,"playoffSeed")||99)-(+stOf(b,"playoffSeed")||99));
    return {name:c.name, abbr:c.abbreviation, divs, entries}; });
  S.standings=confs; return confs;
}
const DIV_TR={Atlantic:"Atlantik",Central:"Merkez",Southeast:"Güneydoğu",Northwest:"Kuzeybatı",Pacific:"Pasifik",Southwest:"Güneybatı"};
function teamStatsHTML(abbr){
  const all=(S.standings||[]).flatMap(c=>c.entries.map(e=>({e,c}))); const me=all.find(x=>x.e.team.abbreviation===abbr); if(!me) return "";
  const rank=(n,desc=true)=>{ const v=all.map(x=>+stOf(x.e,n)); const mine=+stOf(me.e,n); return 1+v.filter(x=> desc? x>mine : x<mine).length; };
  const k=(v,l,r)=>`<div class="kpi"><b>${v}</b><small>${l}${r?` · Ligde ${r}.`:""}</small></div>`;
  return `<div class="cards2 tm-kpis">${k(wlOf(me.e)||"–","Galibiyet-mağlubiyet")}${k(`${stOf(me.e,"playoffSeed")}.`,`${me.c.abbr==="East"?"Doğu":"Batı"} sırası`)}
    ${k(stOf(me.e,"avgPointsFor"),"Attığı sayı (ort.)",rank("avgPointsFor"))}${k(stOf(me.e,"avgPointsAgainst"),"Yediği sayı (ort.)",rank("avgPointsAgainst",false))}
    ${k(stOf(me.e,"Home")||"–","İç saha")}${k(stOf(me.e,"Road")||"–","Dış saha")}${k(stOf(me.e,"Last Ten Games")||"–","Son 10 maç")}${k(streakTR(stOf(me.e,"streak")),"Seri")}</div>`;
}
// Takımım: favori takımın sayfası + takvim + takım liderleri + ligin bu takımdaki tahminleri
function teamLeadersHTML(abbr){
  const ps=Object.entries(S.pstats||{}).filter(([,p])=>p.t===abbr && p.gp>=2);
  if(!ps.length) return "";
  const pg=(p,k)=>(p[k]||0)/p.gp, pct=(m,a)=>a?m/a*100:null;
  const cats=[["Sayı",p=>pg(p,"pts"),v=>v.toFixed(1)],["Ribaund",p=>pg(p,"reb"),v=>v.toFixed(1)],["Asist",p=>pg(p,"ast"),v=>v.toFixed(1)],
    ["Top çalma + blok",p=>pg(p,"stl")+pg(p,"blk"),v=>v.toFixed(1)],["Saha içi %",p=>(p.fga||0)>=8*p.gp?pct(p.fgm,p.fga):null,v=>"%"+v.toFixed(1)],["Üçlük %",p=>(p.tpa||0)>=3*p.gp?pct(p.tpm,p.tpa):null,v=>"%"+v.toFixed(1)]];
  const cards=cats.map(([l,f,fmt])=>{ const best=ps.map(([id,p])=>({id,p,v:f(p)})).filter(x=>x.v!=null).sort((a,b)=>b.v-a.v)[0]; if(!best) return "";
    return `<button class="tl-c" data-ath="${best.id}"><img src="${FACE(best.id)}" alt="" loading="lazy"><span><small>${l}</small><b>${esc(surname(best.p.n))}</b></span><em class="tnum">${fmt(best.v)}</em></button>`; }).join("");
  return `<div class="sec-title"><h2 style="font-size:20px">Takım liderleri</h2><span class="aside">maç başına, bu sezon</span></div><div class="tl-grid">${cards}</div>`;
}
async function renderTakim(){
  const box=$("#takim"); if(!box) return;
  await allPlayers().catch(()=>{});
  const fav=S.players[S.uid]?.favTeam;
  if(!fav){ box.innerHTML=`${emptyBox("shield","Favori takımını seçersen bu sekmede o takımın maçları, takvimi, kadrosu ve istatistikleri görünür.","Takımını seç")}<button class="btn-primary" id="tkPick" type="button" style="margin-top:12px">Favori takımını seç</button>`;
    $("#tkPick").onclick=()=>IS_EL?(openSheet(`<p class="muted">Yükleniyor…</p>`), elSetup(0)):openProfile(BETA.on?"duz":"ayar"); return; }
  box.innerHTML='<div id="tkRoot"></div>';
  await teamPage(fav, $("#tkRoot"), {view:true, head:`<button class="linkish tk-ch" id="tkChange" type="button">Takımı değiştir</button>`,
    after: async el=>{ if(!el) return;
      el.innerHTML = teamLeadersHTML(fav) + `<div class="sec-title"><h2 style="font-size:20px">Takvim</h2></div><div id="tkCal">${skeletonCards(1)}</div>`;
      if(IS_EL){ $("#tkRoot .tmTop")?.insertAdjacentHTML("beforebegin", `<div id="tkEl">${skeletonCards(1)}</div>`); elTeamExtras(fav).then(h=>{ const x=$("#tkEl"); if(x) x.innerHTML=h; }).catch(()=>{ $("#tkEl")?.remove(); }); }
      try{ $("#tkCal").innerHTML=await calendarHTML(); bindCalendar(); }catch(e){ $("#tkCal").innerHTML='<div class="note">Takvime şu an ulaşılamıyor.</div>'; } } });
  $("#tkChange")?.addEventListener("click", ()=>IS_EL?(openSheet(`<p class="muted">Yükleniyor…</p>`), elSetup(0)):openProfile(BETA.on?"duz":"ayar"));
}
function renderNBA(){
  const box=$("#nba"); if(!box) return;
  const subs=[["puan","Puan durumu"],["kupa","NBA Kupası"],["lider","Liderler"],["takim","Takımlar"],["oyuncu","Oyuncular"]];
  if(S.nba.sub==="takvim") S.nba.sub="puan";
  const head=`<div class="nba-subs">${subs.map(([k,l])=>`<button data-nsub="${k}" aria-pressed="${S.nba.sub===k}">${l}</button>`).join("")}</div><div id="nbaBody">${skeletonCards(1)}</div>`;
  if(!box.querySelector(".nba-subs")) box.innerHTML=head; else box.querySelectorAll("[data-nsub]").forEach(b=>b.setAttribute("aria-pressed", b.dataset.nsub===S.nba.sub));
  const body=$("#nbaBody");
  const fail=()=>{ body.innerHTML=`<div class="note">ESPN'e şu an ulaşılamıyor. Biraz sonra tekrar dene.</div>`; };
  if(S.nba.sub==="puan") nbaStandings().then(c=>{ if(S.nba.sub==="puan") body.innerHTML=standingsHTML(c); }).catch(fail);
  if(S.nba.sub==="kupa") body.innerHTML=cupHTML();
  if(S.nba.sub==="takvim") calendarHTML().then(h=>{ if(S.nba.sub==="takvim"){ body.innerHTML=h; bindCalendar(); } }).catch(fail);
  if(S.nba.sub==="lider") leadersHTML().then(h=>{ if(S.nba.sub==="lider") body.innerHTML=h; }).catch(fail);
  if(S.nba.sub==="takim") nbaStandings().catch(()=>null).then(()=>allPlayers().catch(()=>{})).then(()=>{ if(S.nba.sub==="takim") body.innerHTML=teamsGridHTML(); });
  if(S.nba.sub==="oyuncu") allPlayers().catch(()=>{}).then(()=>{ if(S.nba.sub==="oyuncu"){ body.innerHTML=playersHTML(); bindPlayerSearch();
    body.querySelectorAll("[data-fcat]").forEach(b=>b.onclick=()=>{ S.formCat=b.dataset.fcat; renderNBA(); });
    $("#pcmpBtn")?.addEventListener("click", ()=>openPlayerCompare()); } });
}
// Takvim: favori takımın maçları, NBA Kupası geceleri ve uzun vade kilitleri tek ayda
const CUP_NIGHTS = {"20261030":"Kupa grup","20261106":"Kupa grup","20261113":"Kupa grup","20261120":"Kupa grup","20261124":"Kupa grup","20261125":"Kupa grup","20261127":"Kupa grup","20261204":"Kupa çeyrek final","20261205":"Kupa çeyrek final"};
async function calendarHTML(){
  await allPlayers().catch(()=>{});
  const fav=S.players[S.uid]?.favTeam, team=ALLP?.teams.find(t=>t.a===fav);
  S.calM = S.calM || S.today.slice(0,6);
  let sched={};
  if(team){ const d=await cached("sch_"+team.id, `${ESPN_BASES[0]}/teams/${team.id}/schedule`, 3*36e5).catch(()=>null);
    for(const ev of d?.events||[]){ const c=ev.competitions?.[0]; if(!c) continue; const me=c.competitors.find(x=>x.team?.abbreviation===fav), op=c.competitors.find(x=>x.team?.abbreviation!==fav);
      const day=ymd(new Date(new Date(ev.date).getTime()-8*36e5)); sched[day]={op:op?.team?.abbreviation, home:me?.homeAway==="home", t:new Date(ev.date),
        res: c.status?.type?.completed ? `${me?.winner?"G":"M"} ${me?.score?.displayValue??me?.score??""}-${op?.score?.displayValue??op?.score??""}` : ""}; } }
  const locks={};
  if(IS_EL){ for(const k of S.lt?.elKeys||[]){ const d=ymd(new Date(elMvpLock(k)+3*36e5-8*36e5)); (locks[d] ||= []).push(elMvpTitle(k).split(" · ")[0]); } }
  else for(const k of ltRounds()){ const d=ymd(new Date(ltLock(k)+3*36e5-8*36e5)); (locks[d] ||= []).push(ltTitle(k).split(" · ")[0]); }
  const y=+S.calM.slice(0,4), m=+S.calM.slice(4,6), first=new Date(Date.UTC(y,m-1,1)), days=new Date(Date.UTC(y,m,0)).getUTCDate(), off=(first.getUTCDay()+6)%7;
  let cells=""; for(let i=0;i<off;i++) cells+=`<div class="cal-c empty"></div>`;
  for(let d=1; d<=days; d++){ const k=`${y}${String(m).padStart(2,"0")}${String(d).padStart(2,"0")}`, g=sched[k], cup=IS_EL?null:CUP_NIGHTS[k], lk=locks[k];
    cells+=`<div class="cal-c${k===S.today?" today":""}${cup?" cup":""}"><span class="cal-d">${d}</span>${g?`<span class="cal-g" title="${g.home?"Evde":"Deplasmanda"} ${g.op}"><img src="${LOGO_SMALL(g.op)}" alt="">${g.res?`<small class="${g.res[0]==="G"?"w":"l"}">${g.res.split(" ")[0]}</small>`:`<small>${g.home?"ev":"dep"}</small>`}</span>`:""}${cup?`<i class="cal-cup" title="${cup}">${ICON.cup}</i>`:""}</div>`; }
  const mn=MONTHS_TR[m-1]+" "+y;
  return `<div class="cal-nav"><button class="btn sm" data-calm="-1" type="button">‹</button><b>${mn}</b><button class="btn sm" data-calm="1" type="button">›</button></div>
    <div class="mcal">${["Pzt","Sal","Çar","Per","Cum","Cmt","Paz"].map(x=>`<div class="cal-w">${x}</div>`).join("")}${cells}</div>
    <div class="cal-key">${team?`<span><img src="${LOGO_SMALL(fav)}" alt="">${esc(team.n)} maçları (${IS_EL?"":"ABD tarihi; "}G/M sonuç)</span>`:`<span>Favori takımını seçersen maçları burada görünür (Profil → Ayarlar).</span>`}${IS_EL?"":`<span>${ICON.cup} NBA Kupası gecesi</span>`}</div>`;
}
function bindCalendar(){ $$("[data-calm]").forEach(b=>b.onclick=()=>{ const y=+S.calM.slice(0,4), m=+S.calM.slice(4,6)+ +b.dataset.calm; const d=new Date(Date.UTC(y,m-1,1)); S.calM=`${d.getUTCFullYear()}${String(d.getUTCMonth()+1).padStart(2,"0")}`;
  if(S.tab==="takim") calendarHTML().then(h=>{ const el=$("#tkCal"); if(el){ el.innerHTML=h; bindCalendar(); } }); else renderNBA(); }); }
// NBA Kupası 2026: grup sıralaması biten kupa maçlarından hesaplanır (sync her saat arşive ekler)
const CUP_GROUPS = [["Doğu A",["BKN","DET","MIL","ORL","TOR"]],["Doğu B",["CLE","IND","MIA","NY","PHI"]],["Doğu C",["ATL","BOS","CHA","CHI","WSH"]],
  ["Batı A",["DAL","DEN","HOU","PHX","UTAH"]],["Batı B",["LAC","MEM","MIN","NO","OKC"]],["Batı C",["GS","LAL","POR","SAC","SA"]]];
function cupHTML(){
  const st={}, ko=[], h2h={};
  for(const g of Object.values(S.arch.games||{})){ if(!g.cup) continue;
    if(!/group/i.test(g.cupStage||"Group")){ ko.push(g); continue; }
    h2h[g.home.abbr+"|"+g.away.abbr]=g.winner; h2h[g.away.abbr+"|"+g.home.abbr]=g.winner;
    for(const [me,op] of [["home","away"],["away","home"]]){ const a=g[me].abbr, x=st[a] ||= {w:0,l:0,pd:0,pf:0};
      if(g.winner===a) x.w++; else x.l++; x.pd += (g[me].score||0)-(g[op].score||0); x.pf += g[me].score||0; } }
  // NBA.com sırası: galibiyet yüzdesi (maçı olmayan en sonda), ikili maç, sayı farkı, atılan sayı
  const pct = r => r.w+r.l ? r.w/(r.w+r.l) : -1;
  const cmp = (x,y) => pct(y)-pct(x) || (h2h[x.a+"|"+y.a]===x.a ? -1 : h2h[x.a+"|"+y.a]===y.a ? 1 : 0) || y.pd-x.pd || y.pf-x.pf;
  const fav=S.players[S.uid]?.favTeam, nm=a=>ALLP?.teams.find(t=>t.a===a)?.n?.split(" ").slice(-1)[0] || a;
  const grp=([name,teams])=>{ const rows=teams.map(a=>({a, ...(st[a]||{w:0,l:0,pd:0,pf:0})})).sort(cmp);
    return `<div class="cup-g"><div class="cup-gh">${esc(name)}</div>${rows.map((r,i)=>`<button class="cup-r ${i===0&&r.w?"lead":""} ${r.a===fav?"fav":""}" data-tp="${r.a}" style="--tc:${tcol(r.a)}"><span class="cup-n">${i+1}</span><img src="${LOGO_SMALL(r.a)}" alt=""><b>${esc(nm(r.a))}</b><span class="tnum">${r.w}-${r.l}</span><span class="tnum cup-pd ${r.pd>0?"pos":r.pd<0?"neg":""}">${r.pd>0?"+":""}${r.pd}</span></button>`).join("")}</div>`; };
  const koHTML = ko.length ? `<div class="sec-title"><h2 style="font-size:20px">Eleme turu</h2></div><div class="cup-ko">${ko.sort((a,b)=>a.day.localeCompare(b.day)).map(g=>`<div class="cup-kr"><small>${esc(cupStageTR(g.cupStage))} · ${dayNice(g.day,{day:"numeric",month:"short"})}</small><span><img src="${LOGO_SMALL(g.away.abbr)}" alt="">${escA(g.away.abbr)} <b>${g.away.score}</b> – <b>${g.home.score}</b> ${escA(g.home.abbr)}<img src="${LOGO_SMALL(g.home.abbr)}" alt=""></span></div>`).join("")}</div>` : "";
  if(!ALLP) allPlayers().then(()=>{ if(S.nba.sub==="kupa") $("#nbaBody").innerHTML=cupHTML(); }).catch(()=>{});
  return `<div class="cup-hero">${ICON.cup}<div><b>NBA Kupası 2026</b><small>Grup maçları cuma geceleri, son grup maçları 24-25 Kasım. Çeyrek finaller 4-5 Aralık, final Indianapolis'te. Kupa maçlarına yapılan tahminler 2 kat puan getirir.</small></div></div>
    <div class="cup-grid">${CUP_GROUPS.map(grp).join("")}</div>
    <small class="muted st-key">Her grubun birincisi ve her konferansta en iyi grup ikincisi çeyrek finale çıkar. Eşitlikte sırasıyla ikili maç, sayı farkı ve atılan sayıya bakılır (NBA.com ile aynı).</small>${koHTML}
    <button class="btn awards-btn" data-lt="c_2026" type="button">${ICON.cup}Kupa şampiyonunu ve finalistleri tahmin et (Uzun vade)</button>`;
}
function standingsHTML(confs){
  const fav=S.players[S.uid]?.favTeam;
  const row=(e,i,mode)=>{ const t=e.team, a=t.abbreviation, l10=stOf(e,"Last Ten Games")||"0-0", [w10,lo10]=l10.split("-").map(Number), seed=+stOf(e,"playoffSeed");
    const cls = mode==="conf" ? (seed<=6?"po":seed<=10?"pi":"") : "";
    return `<button class="st-r ${cls} ${a===fav?"fav":""}" data-tp="${a}" style="--tc:${tcol(a)}"><span class="st-n">${mode==="conf"?seed:i+1}</span><img src="${LOGO_SMALL(a)}" alt=""><span class="st-t"><b>${esc(t.shortDisplayName||a)}</b><small>${escA(a)}</small></span>
      <span class="st-wl tnum">${wlOf(e)}</span><span class="st-pct tnum">${stOf(e,"winPercent")}</span><span class="st-gb tnum">${stOf(e,"gamesBehind")}</span>
      <span class="st-l10"><i style="width:${(w10+lo10)?w10/(w10+lo10)*100:0}%"></i><small class="tnum">${l10}</small></span><span class="st-sk ${/^W/.test(stOf(e,"streak"))?"w":"l"} tnum">${(stOf(e,"streak")||"").replace(/^W/,"G").replace(/^L/,"M")}</span></button>`; };
  const hdr=`<div class="st-h"><span>#</span><span></span><span>Takım</span><span>G-M</span><span>%</span><span>Geri</span><span>Son 10</span><span>Seri</span></div>`;
  const tog=`<div class="chips nba-view"><button class="chip" data-nview="conf" aria-pressed="${S.nba.view==="conf"}">Konferans</button><button class="chip" data-nview="div" aria-pressed="${S.nba.view==="div"}">Grup</button></div>`;
  const conf=c=>`<div class="sec-title"><h2 style="font-size:20px">${c.abbr==="East"?"Doğu Konferansı":"Batı Konferansı"}</h2></div>`
    + (S.nba.view==="conf" ? `<div class="st-tbl">${hdr}${c.entries.map((e,i)=>row(e,i,"conf")).join("")}</div>`
      : c.divs.map(d=>`<div class="st-div">${esc(DIV_TR[d.name.replace(/ Division$/,"")]||d.name)}</div><div class="st-tbl">${hdr}${[...d.entries].sort((a,b)=>(+stOf(b,"winPercent"))-(+stOf(a,"winPercent"))).map((e,i)=>row(e,i,"div")).join("")}</div>`).join(""));
  if(BETA.on){ S.nba.conf ||= (fav && confOf(fav)==="W") ? "W" : "E";
    const seg=`<div class="b-seg b-confseg" style="grid-template-columns:1fr 1fr">${[["E","Doğu"],["W","Batı"]].map(([k,l])=>`<button type="button" data-nconf="${k}" aria-pressed="${S.nba.conf===k}">${l}</button>`).join("")}</div>`;
    confs = confs.filter(c=>(c.abbr==="East"?"E":"W")===S.nba.conf); return seg + tog + confs.map(conf).join("") + `<small class="muted st-key"><i class="po"></i>İlk 6: doğrudan play-off <i class="pi"></i>7-10: play-in</small>` + pickedVsReal(); }
  return tog + confs.map(conf).join("") + `<small class="muted st-key"><i class="po"></i>İlk 6: doğrudan play-off <i class="pi"></i>7-10: play-in</small>` + pickedVsReal();
}
// Ligin en çok seçtiği takımlar ve gerçek durumları
function pickedVsReal(){
  const cnt={}, ok={};
  for(const [gid,row] of Object.entries(S.arch.scores.games||{})){ const g=S.arch.games[gid]; if(!g) continue;
    for(const [u,r] of Object.entries(row)){ if(!S.order.includes(u) || !r.pick?.w) continue; cnt[r.pick.w]=(cnt[r.pick.w]||0)+1; if(r.w>0) ok[r.pick.w]=(ok[r.pick.w]||0)+1; } }
  const top=Object.entries(cnt).sort((a,b)=>b[1]-a[1]).slice(0,8); if(!top.length) return "";
  const all=(S.standings||[]).flatMap(c=>c.entries);
  return `<div class="sec-title"><h2 style="font-size:20px">Ligin inandığı takımlar</h2><span class="aside">en çok seçilen ve gerçek durumu</span></div><div class="pvr">${top.map(([a,n])=>{
    const e=all.find(x=>x.team.abbreviation===a); const rec=e?wlOf(e):"–", pct=Math.round((ok[a]||0)/n*100);
    return `<button class="pvr-r" data-tp="${a}" style="--tc:${tcol(a)}"><img src="${LOGO_SMALL(a)}" alt=""><b>${esc(a)}</b><span>${n} kez seçildi</span><span class="muted">tutma %${pct}</span><em class="tnum">${rec}</em></button>`; }).join("")}</div>`;
}
const CATS=[["pts","Sayı","offensive.avgPoints","offensive",0],["reb","Ribaund","general.avgRebounds","general",11],["ast","Asist","offensive.avgAssists","offensive",10],
  ["stl","Top çalma","defensive.avgSteals","defensive",0],["blk","Blok","defensive.avgBlocks","defensive",1],["3pm","Üçlük","offensive.avgThreePointFieldGoalsMade","offensive",4],["fg","İsabet %","offensive.fieldGoalPct","offensive",3]];
async function leadersHTML(){
  const c=CATS.find(x=>x[0]===S.nba.cat)||CATS[0];
  const d=await cached("ld_"+c[0], `${WEB}/common/v3/sports/basketball/nba/statistics/byathlete?region=us&lang=en&contentorigin=espn&isqualified=true&page=1&limit=10&sort=${c[2]}:desc`);
  const val=a=>{ const cat=a.categories.find(x=>x.name===c[3]); const v=+cat?.values?.[c[4]]; return isFinite(v)?(c[0]==="fg"?v.toFixed(1):v.toFixed(1)):"–"; };
  const list=(d.athletes||[]).slice(0,10);
  const chips=`<div class="chips nba-cats">${CATS.map(x=>`<button class="chip" data-ncat="${x[0]}" aria-pressed="${x[0]===c[0]}">${x[1]}</button>`).join("")}</div>`;
  if(!list.length) return chips+`${emptyBox("chart", "Henüz yeterli maç oynanmadı.")}`;
  const [f,...rest]=list, fa=f.athlete;
  const top=`<button class="ld-top" data-ath="${fa.id}" data-athn="${esc(fa.displayName)}" data-atht="${esc(fa.teamShortName||"")}" style="--tc:${tcol(fa.teamShortName)}"><img class="ld-face" src="https://a.espncdn.com/combiner/i?img=/i/headshots/nba/players/full/${fa.id}.png&w=300&h=219&scale=crop&cquality=75" alt=""><span class="ld-info"><small>1. ${c[1]} lideri</small><b>${esc(fa.displayName)}</b><span><img src="${LOGO_SMALL(fa.teamShortName)}" alt="">${escA(fa.teamShortName||"")}</span></span><em class="tnum">${val(f)}</em><span class="ld-spark" id="ldSpark"></span></button>`;
  setTimeout(()=>sparkFor(fa.id, c[0]), 0);
  return chips + top + `<div class="ld-list">${rest.map((x,i)=>`<button class="ld-r" data-ath="${x.athlete.id}" data-athn="${esc(x.athlete.displayName)}" data-atht="${esc(x.athlete.teamShortName||"")}"><span class="ld-n">${i+2}</span><img src="${FACE(x.athlete.id)}" alt="" loading="lazy"><span class="ld-nm"><b>${esc(x.athlete.displayName)}</b><small><img src="${LOGO_SMALL(x.athlete.teamShortName)}" alt="">${escA(x.athlete.teamShortName||"")} · ${escA(x.athlete.position?.abbreviation||"")}</small></span><em class="tnum">${val(x)}</em></button>`).join("")}</div><small class="muted">Kaynak: ESPN, maç başına ortalama (yeterli maçı olan oyuncular).</small>`;
}
// Liderin son maçlarındaki gidişatı (küçük çizgi grafik)
async function sparkFor(id, cat){
  const el=$("#ldSpark"); if(!el) return;
  try{
    const g=await gamelogOf(id); const idx={pts:"points",reb:"totalRebounds",ast:"assists",stl:"steals",blk:"blocks","3pm":"threePointFieldGoalsMade-threePointFieldGoalsAttempted",fg:"fieldGoalPct"}[cat];
    const k=g.names.indexOf(idx); const evs=(g.seasonTypes?.[0]?.categories||[]).flatMap(c=>c.events||[]).slice(0,10).reverse();
    const vals=evs.map(e=>parseFloat(String(e.stats[k]).split("-")[0])).filter(v=>isFinite(v)); if(vals.length<2 || !$("#ldSpark")) return;
    const mx=Math.max(...vals), mn=Math.min(...vals), W=120, H=36, X=i=>(i/(vals.length-1)*W).toFixed(1), Y=v=>(H-3-(v-mn)/((mx-mn)||1)*(H-6)).toFixed(1);
    $("#ldSpark").innerHTML=`<svg viewBox="0 0 ${W} ${H}"><polyline fill="none" stroke="currentColor" stroke-width="2" points="${vals.map((v,i)=>X(i)+","+Y(v)).join(" ")}"/><circle cx="${X(vals.length-1)}" cy="${Y(vals.at(-1))}" r="3" fill="currentColor"/></svg><small>son ${vals.length} maç</small>`;
  }catch(e){}
}
const gamelogOf = id => cached("gl_"+id, `${WEB}/common/v3/sports/basketball/nba/athletes/${id}/gamelog`, 30*60e3);
// İki NBA oyuncusunu yan yana (bu sezonun biten maçlarından)
function openPlayerCompare(){
  S.pc = S.pc || [null,null];
  const slot=i=>{ const id=S.pc[i], p=id&&S.pstats[id], a=id&&(ALLP?.players||[]).find(x=>x.id===id);
    return `<button class="pc-slot" data-pcs="${i}">${id?`<img src="${FACE(id)}" alt=""><b>${esc(surname(p?.n||a?.n||""))}</b><small>${esc(p?.t||a?.t||"")}</small>`:`<span class="pc-plus">+</span><small>Oyuncu seç</small>`}</button>`; };
  const [A,B]=S.pc.map(id=>id&&S.pstats[id]);
  const R=[["Maç",p=>p.gp,0],["Sayı",p=>p.pts/p.gp,1],["Ribaund",p=>p.reb/p.gp,1],["Asist",p=>p.ast/p.gp,1],["Top çalma",p=>(p.stl||0)/p.gp,1],["Blok",p=>(p.blk||0)/p.gp,1],
    ["Saha içi %",p=>p.fga?p.fgm/p.fga*100:null,2],["Üçlük %",p=>p.tpa?p.tpm/p.tpa*100:null,2],["Son 5 maç sayı",p=>p.l5?.length?p.l5.reduce((x,y)=>x+y,0)/p.l5.length:null,1]];
  const fm=(v,k)=>v==null?"–":k===0?String(v):k===2?"%"+v.toFixed(1):v.toFixed(1);
  const rows = A&&B ? R.map(([l,f,k])=>{ const a=f(A), b=f(B); const wa=a!=null&&b!=null&&a>b, wb=a!=null&&b!=null&&b>a;
    return `<div class="pcr"><b class="${wa?"win":""}">${fm(a,k)}</b><span>${l}</span><b class="${wb?"win":""}">${fm(b,k)}</b></div>`; }).join("") : `<p class="muted" style="text-align:center">${S.pc.some(Boolean)&&!(A||B)?"Bu oyuncunun bu sezon kayıtlı maçı yok.":"İki oyuncu seç."}</p>`;
  openSheet(`<h3 id="shTitle">Oyuncu karşılaştır</h3><div class="pc-top">${slot(0)}<span class="pc-vs">VS</span>${slot(1)}</div><div class="pc-rows">${rows}</div>
    <small class="muted">Bu sezonun biten maçlarından, maç başına.</small>`);
  $$("#sheet [data-pcs]").forEach(b=>b.onclick=()=>pickForCompare(+b.dataset.pcs));
}
function pickForCompare(i){
  openSheet(`<h3 id="shTitle">Oyuncu seç</h3><input class="search" id="pcS" placeholder="Oyuncu adı yaz" autocomplete="off"><div id="pcL" class="pl-list"></div><button class="linkish" id="pcBack" type="button">‹ Geri</button>`);
  const inp=$("#pcS"); setTimeout(()=>inp.focus(),60);
  const norm=v=>(v||"").toLocaleLowerCase("tr").normalize("NFD").replace(/[\u0300-\u036f]/g,"");
  const paint=()=>{ const q=norm(inp.value.trim());
    const list=Object.entries(S.pstats||{}).filter(([,p])=>p.gp && (!q || norm(p.n).includes(q))).sort((a,b)=>b[1].pts/b[1].gp-a[1].pts/a[1].gp).slice(0,25);
    $("#pcL").innerHTML=list.map(([id,p])=>`<button class="plr" data-pcp="${id}"><img src="${FACE(id)}" alt="" loading="lazy"><span class="pi"><b>${esc(p.n)}</b><small>${p.t}</small></span><span class="ppg">${(p.pts/p.gp).toFixed(1)}<small>sayı ort.</small></span></button>`).join("")||'<p class="muted">Oyuncu bulunamadı.</p>'; };
  inp.oninput=paint; paint();
  $("#pcL").onclick=e=>{ const b=e.target.closest("[data-pcp]"); if(!b) return; e.stopPropagation(); S.pc[i]=b.dataset.pcp; openPlayerCompare(); };
  $("#pcBack").onclick=()=>openPlayerCompare();
}
function teamsGridHTML(){
  const teams=(ALLP?.teams||[]).slice().sort((a,b)=>a.n.localeCompare(b.n,"tr"));
  const all=(S.standings||[]).flatMap(c=>c.entries);
  return `<div class="tm-grid">${teams.map(t=>{ const e=all.find(x=>x.team.abbreviation===t.a);
    return `<button class="tg" data-tp="${t.a}" style="--tc:${tcol(t.a)}"><span class="tg-l"><img src="${LOGO_SMALL(t.a)}" alt=""></span><b>${esc(t.n.split(" ").slice(-1)[0])}</b><small class="tnum">${e?wlOf(e):""}</small></button>`; }).join("")}</div>`;
}
// Oyuncu aramasında sıralanabilen istatistikler: [etiket, değer, gösterim, en az şart]
const PS_STATS = {
  pts:["Sayı", p=>p.pts/p.gp, v=>v.toFixed(1)], reb:["Ribaund", p=>p.reb/p.gp, v=>v.toFixed(1)], ast:["Asist", p=>p.ast/p.gp, v=>v.toFixed(1)],
  stl:["Top çalma", p=>(p.stl||0)/p.gp, v=>v.toFixed(1)], blk:["Blok", p=>(p.blk||0)/p.gp, v=>v.toFixed(1)],
  eff:["Verimlilik", p=>(p.pts+p.reb+p.ast+(p.stl||0)+(p.blk||0)-((p.fga||0)-(p.fgm||0)))/p.gp, v=>v.toFixed(1)],
  fg:["Saha içi %", p=>(p.fga||0)>=5*p.gp ? p.fgm/p.fga*100 : null, v=>"%"+v.toFixed(1)], tp:["Üçlük %", p=>(p.tpa||0)>=2*p.gp ? p.tpm/p.tpa*100 : null, v=>"%"+v.toFixed(1)],
  tpm:["Maç başı üçlük", p=>(p.tpm||0)/p.gp, v=>v.toFixed(1)], l5:["Son 5 maç sayı", p=>p.l5?.length ? p.l5.reduce((a,b)=>a+b,0)/p.l5.length : null, v=>v.toFixed(1)], gp:["Maç", p=>p.gp, v=>String(v)],
};
function playersHTML(){
  const D=S.days[S.today], tonight=D?.games.length ? new Set(D.games.flatMap(g=>[g.home.abbr,g.away.abbr])) : new Set();
  // formda olanlar: son 5 maç ortalaması sezon ortalamasından en çok yüksek olanlar (bu gece oynayanlar arasında)
  // kategoriler: sayı, ribaund, asist, verimlilik (sayı + ribaund + asist + top çalma + blok − kaçan şut)
  const FC={pts:["Sayı",x=>x[1],p=>p.pts,12],reb:["Ribaund",x=>x[2],p=>p.reb,5],ast:["Asist",x=>x[3],p=>p.ast,4],
    eff:["Verimlilik",x=>x[1]+x[2]+x[3]+x[4]+x[5]-(x[8]-x[7]),p=>p.pts+p.reb+p.ast+(p.stl||0)+(p.blk||0)-((p.fga||0)-(p.fgm||0)),12]};
  const fc=FC[S.formCat]?S.formCat:"pts", [fl,fLast,fTot,fMin]=FC[fc];
  const ps=Object.entries(S.pstats||{}).filter(([,p])=>p.gp>=3 && (p.lg?.length>=3 || (fc==="pts" && p.l5?.length>=3)));
  const form=ps.map(([id,p])=>{ const lg=(p.lg||[]).slice(-5); const l5 = lg.length>=3 ? lg.reduce((a,x)=>a+fLast(x),0)/lg.length : p.l5.reduce((a,b)=>a+b,0)/p.l5.length;
      return {id,p,avg:fTot(p)/p.gp,l5}; }).map(x=>({...x,d:x.l5-x.avg}))
    .filter(x=>!tonight.size || tonight.has(x.p.t)).filter(x=>x.l5>=fMin).sort((a,b)=>b.d-a.d).slice(0,6);
  const fchips=`<div class="chips fm-cat">${Object.entries(FC).map(([k,[l]])=>`<button class="chip" data-fcat="${k}" aria-pressed="${k===fc}">${l}</button>`).join("")}</div>`;
  const formHTML = form.length ? `<div class="sec-title"><h2 style="font-size:20px">Formda olanlar</h2><span class="aside">${tonight.size?"bu gece oynayanlar":"son 5 maç"}</span></div>${fchips}<div class="form-list">${form.map(x=>`<button class="fm" data-ath="${x.id}"><img src="${FACE(x.id)}" alt="" loading="lazy"><b>${esc(surname(x.p.n))}</b><small>${esc(x.p.t)}</small><em class="tnum">${x.l5.toFixed(1)}</em><span class="fm-d">▲ ${x.d.toFixed(1)}</span></button>`).join("")}</div><small class="muted">Son 5 maçtaki ${fl.toLocaleLowerCase("tr")} ortalaması; ▲ sezon ortalamasından ne kadar yüksek olduğu.${fc==="eff"?" Verimlilik: sayı + ribaund + asist + top çalma + blok − kaçan şut.":""}</small>` : fchips+emptyBox("filter", "Bu kategoride şu an öne çıkan oyuncu yok.");
  const f=S.nba, teams=(ALLP?.teams||[]).slice().sort((a,b)=>a.n.localeCompare(b.n,"tr"));
  return `${formHTML}<button class="btn" id="pcmpBtn" type="button" style="width:100%;margin-top:14px">⚖️ İki oyuncuyu karşılaştır</button><div class="sec-title"><h2 style="font-size:20px">Oyuncu ara</h2></div>
    <div class="ps-f">
      <label class="ps-sel"><span>Sırala</span><select id="psSort">${Object.entries(PS_STATS).map(([k,[l]])=>`<option value="${k}" ${k===(f.sort||"pts")?"selected":""}>${l}</option>`).join("")}</select></label>
      <label class="ps-sel"><span>Takım</span><select id="psTeam"><option value="">Bütün takımlar</option>${teams.map(t=>`<option value="${t.a}" ${t.a===f.team?"selected":""}>${esc(t.n)}</option>`).join("")}</select></label>
    </div>
    <div class="chips ps-c">${[["","Hepsi"],["E","Doğu"],["W","Batı"]].map(([k,l])=>`<button class="chip" data-pconf="${k}" aria-pressed="${(f.conf||"")===k}">${l}</button>`).join("")}
      <button class="chip" data-prook="1" aria-pressed="${!!f.rookie}">Çaylaklar</button><button class="chip" data-ntonight="1" aria-pressed="${!!f.tonight}">Bu gece oynayanlar</button></div>
    <input class="search" id="nbaSearch" placeholder="Oyuncu adı yaz (ör. Curry)" autocomplete="off" value="${esc(S.nba.q)}"><div id="nbaPl" class="pl-list"></div>`;
}
function bindPlayerSearch(){
  const D=S.days[S.today], tonight=new Set((D?.games||[]).flatMap(g=>[g.home.abbr,g.away.abbr]));
  const k=PS_STATS[S.nba.sort]?S.nba.sort:"pts", [lab,fv,fm]=PS_STATS[k];
  const paint=()=>{ const q=slug(S.nba.q||""); let list=(ALLP?.players||[]).map(p=>{ const st=S.pstats?.[p.id]; return {...p, v: st&&st.gp ? fv(st) : null}; });
    if(S.nba.tonight) list=list.filter(p=>tonight.has(p.t));
    if(S.nba.team) list=list.filter(p=>p.t===S.nba.team);
    if(S.nba.conf) list=list.filter(p=>confOf(p.t)===S.nba.conf);
    if(S.nba.rookie) list=list.filter(p=>p.r);
    if(q) list=list.filter(p=>slug(p.n).includes(q));
    list.sort((a,b)=>(b.v??-1)-(a.v??-1)); list=list.slice(0, q||S.nba.team?60:30);
    $("#nbaPl").innerHTML = list.length ? list.map((p,n)=>`<button class="plr" data-ath="${p.id}"><span class="ps-n">${n+1}</span><img src="${FACE(p.id)}" alt="" loading="lazy"><span class="pi"><b>${esc(p.n)}${injBadge(p.id)}</b><small>${esc(p.t)}${p.r?" · çaylak":""}</small></span><span class="ppg">${p.v!=null?fm(p.v):"–"}<small>${esc(lab.toLocaleLowerCase("tr"))}</small></span></button>`).join("") : emptyBox("filter","Filtreleri ya da aramayı değiştirmeyi dene.","Bu filtrelerde oyuncu yok"); };
  $("#nbaSearch").oninput=e=>{ S.nba.q=e.target.value; paint(); };
  $("#psSort").onchange=e=>{ S.nba.sort=e.target.value; renderNBA(); };
  $("#psTeam").onchange=e=>{ S.nba.team=e.target.value; renderNBA(); };
  if(!S.inj) loadInj().then(()=>{ if($("#nbaPl")) paint(); }).catch(()=>{});
  paint();
}
// Oyuncu kartı: sezon ortalamaları, son 5 maç, sıradaki maç
// İki oyuncuyu yan yana koy (sezon istatistikleri, son 5 maç, sakatlık)
function openCompare(a, b){
  S.cmp=[a,b||null];
  if(!b){ openSheet(`<h3 id="shTitle">Karşılaştır</h3><p class="muted">${esc((ALLP?.players||[]).find(x=>x.id===a)?.n||"")} kiminle karşılaştırılsın?</p>
      <input class="search" id="cmpQ" placeholder="Oyuncu adı yaz" autocomplete="off"><div id="cmpL" class="pl-list"></div>`);
    const paint=()=>{ const q=slug($("#cmpQ").value||""); let l=(ALLP?.players||[]).filter(p=>p.id!==a && S.pstats?.[p.id]?.gp); if(q) l=l.filter(p=>slug(p.n).includes(q));
      l=l.map(p=>({...p, v:ppg(p.id)??-1})).sort((x,y)=>y.v-x.v).slice(0,30);
      $("#cmpL").innerHTML=l.map(p=>`<button class="plr" data-cmp="${p.id}"><img src="${FACE(p.id)}" alt="" loading="lazy"><span class="pi"><b>${esc(p.n)}</b><small>${esc(p.t)}</small></span><span class="ppg">${p.v>=0?p.v.toFixed(1):"–"}<small>sayı</small></span></button>`).join(""); };
    $("#cmpQ").oninput=paint; $("#cmpL").onclick=e=>{ const x=e.target.closest("[data-cmp]"); if(x) openCompare(a, x.dataset.cmp); }; paint(); $("#cmpQ").focus(); return; }
  const P=id=>{ const q=(ALLP?.players||[]).find(x=>x.id===id)||{}, s=S.pstats?.[id]||{}, g=s.gp||0;
    return {id, n:q.n||s.n||"?", t:q.t||s.t||"", gp:g, pts:g?s.pts/g:null, reb:g?s.reb/g:null, ast:g?s.ast/g:null, stl:g?(s.stl||0)/g:null, blk:g?(s.blk||0)/g:null,
      fg:s.fga?s.fgm/s.fga*100:null, tp:s.tpa?s.tpm/s.tpa*100:null, l5:s.l5||[]}; };
  const A=P(a), B=P(b), rows=[["Sayı","pts"],["Ribaund","reb"],["Asist","ast"],["Top çalma","stl"],["Blok","blk"],["İsabet %","fg"],["Üçlük %","tp"],["Maç","gp"]];
  const cell=(x,y,k)=>{ const v=x[k], o=y[k]; const win=v!=null && o!=null && v>o; return `<span class="${win?"win":""}">${v==null?"–":k==="gp"?v:v.toFixed(1)}</span>`; };
  const head=x=>`<div class="cmp-p" data-ath="${x.id}" ${YE()&&x.t?`style="--tc:${yCol(x.t)};--ti:${yInk(yCol(x.t))}"`:""}><img src="${FACE(x.id)}" alt=""><b>${esc(x.n)}</b><small>${esc(x.t)}</small>${injTxt(x.id)}</div>`;
  openSheet(`<h3 id="shTitle">Karşılaştırma</h3><div class="cmp-h">${head(A)}<span class="rv-vs">VS</span>${head(B)}</div>
    <div class="cmp-g">${rows.map(([l,k])=>`${cell(A,B,k)}<small>${l}</small>${cell(B,A,k)}`).join("")}</div>
    <div class="row-lbl">Son 5 maçta sayı</div><div class="cmp-l5"><span>${A.l5.join(" · ")||"–"}</span><span>${B.l5.join(" · ")||"–"}</span></div>
    <small class="muted">Bu sezon, maç başına ortalama. Kaynak: biten maçların kutu skorları.</small>
    <button class="btn" id="cmpOther" type="button" style="width:100%;margin-top:10px">Başka biriyle karşılaştır</button>`);
  if(!S.inj) loadInj().then(()=>{ if(S.cmp?.[1]===b) openCompare(a,b); });
  $("#cmpOther").onclick=()=>openCompare(a);
}
async function openAthlete(id, hint={}){
  await allPlayers().catch(()=>{});
  const f=(ALLP?.players||[]).find(x=>x.id===id); const p = f || (hint.n ? {n:hint.n, t:hint.t||""} : null);
  openSheet(`<div class="pc-cover photo" style="--pc:${YE()&&p?.t?yCol(p.t):tcol(p?.t||"")};--ti:${YE()&&p?.t?yInk(yCol(p.t)):"#fff"};--cv:url('${IS_EL ? escA(f?.img||"") : `https://a.espncdn.com/combiner/i?img=/i/headshots/nba/players/full/${id}.png&w=600&h=438&scale=crop&cquality=75`}')">${p?.t?`<img class="pc-tlogo" src="${LOGO_SMALL(p.t)}" alt="">`:""}</div><div class="pc-head on-cover"><div><h3 id="shTitle" ${YE()&&(p?.n||"").length>15?"class=uz":""} style="margin:0">${esc(p?.n||"Oyuncu")}</h3><small class="muted">${esc(p?.t||"")}</small></div><button class="btn sm" id="athCmp" type="button">Karşılaştır</button></div><div id="athBody"><p class="muted">Yükleniyor…</p></div>`);
  $("#athCmp").onclick=()=>openCompare(id);
  setCtx(`${p?.n?surname(p.n):"Oyuncu"} kartına dön`, ()=>openAthlete(id, hint)); navBackBtn("a:"+id);
  try{
    const [ov, gl]=await Promise.all([cached("ov_"+id, `${WEB}/common/v3/sports/basketball/nba/athletes/${id}/overview`, 30*60e3), gamelogOf(id).catch(()=>null)]);
    if(!$("#athBody")) return;
    const L={GP:"Maç",MIN:"Dk",PTS:"Sayı",REB:"Rib",AST:"Ast",STL:"Top çalma",BLK:"Blok","FG%":"İsabet %","3P%":"Üçlük %","FT%":"Serbest %",TO:"Top kaybı",PF:"Faul"};
    const lab=ov.statistics?.labels||[], sp=ov.statistics?.splits||[];
    const reg=sp.find(x=>/regular/i.test(x.displayName))||sp[0], car=sp.find(x=>/career/i.test(x.displayName));
    const pick=["PTS","REB","AST","FG%","3P%","STL","BLK","MIN","GP"];
    const kp = reg ? `<div class="cards2 ath-k">${pick.filter(k=>lab.includes(k)).map(k=>`<div class="kpi"><b>${reg.stats[lab.indexOf(k)]}</b><small>${L[k]||k}${car?` · Kariyer ${car.stats[lab.indexOf(k)]}`:""}</small></div>`).join("")}</div>` : `<div class="note">Bu sezon henüz maçı yok.</div>`;
    let last="";
    if(gl){ const evs=(gl.seasonTypes?.[0]?.categories||[]).flatMap(c=>c.events||[]).slice(0,10); const nm=gl.names||[];
      const ix=k=>nm.indexOf(k);
      const pts=evs.map(e=>+e.stats[nm.indexOf("points")]||0).reverse(), mx=Math.max(1,...pts);
      const spark = pts.length>1 ? `<div class="ath-bars">${pts.map((v,k)=>`<span title="${v}"><i style="height:${Math.max(4,v/mx*100)}%"></i><small>${v}</small></span>`).join("")}</div>` : "";
      last = evs.length ? `<div class="sec-title"><h2 style="font-size:20px">Son ${evs.length} maç</h2><span class="aside">sayılar, eskiden yeniye</span></div>${spark}<div class="ath-gl"><div class="agl-h"><span>Rakip</span><span>Skor</span><span>Sayı</span><span>Rib</span><span>Ast</span><span>Dk</span></div>${evs.map(e=>{ const m=gl.events?.[e.eventId]||{};
        return `<div class="agl-r" ${m.gameDate?`data-og="${usDay(m.gameDate)}|${escA(e.eventId)}" role="button" tabindex="0" title="Maçın istatistikleri"`:""}><span>${esc(m.atVs||"")} <img src="${LOGO_SMALL(m.opponent?.abbreviation||"")}" alt="">${escA(m.opponent?.abbreviation||"")}</span><span class="${m.gameResult==="W"?"w":"l"}">${m.gameResult==="W"?"G":"M"} ${esc(m.score||"")}</span><b>${e.stats[ix("points")]}</b><span>${e.stats[ix("totalRebounds")]}</span><span>${e.stats[ix("assists")]}</span><span>${e.stats[ix("minutes")]}</span></div>`; }).join("")}</div>` : "";
    }
    const ng=ov.nextGame?.events?.[0] || ov.nextGame;
    const next = ng?.date ? `<div class="note">Sıradaki maç: ${new Date(ng.date).toLocaleString(LOC,{timeZone:TZ,weekday:"long",day:"numeric",month:"long",hour:"2-digit",minute:"2-digit"})}</div>` : "";
    // ligde bu oyuncu: skorer ve günün oyuncusu seçimleri
    let asSc=0, scOk=0; for(const row of Object.values(S.arch.scores.games||{})) for(const r of Object.values(row)){ if(r.pick?.s && r.pick.s===(p?.n||"")){ asSc++; if(r.s>0) scOk++; } }
    const league = asSc ? `<div class="box ath-lg"><b>${asSc}</b> kez skorer olarak seçildi, <b>${scOk}</b> kez tuttu.</div>` : "";
    await loadInj().catch(()=>{}); const ij=S.inj?.[id];
    const injLine = ij ? `<div class="box ath-inj ${ij.o?"out":""}">${injBadge(id)} ${ij.c?esc(ij.c):""}</div>` : "";
    $("#athBody").innerHTML = `${injLine}<div class="sec-title"><h2 style="font-size:20px">Bu sezon</h2><span class="aside">maç başına ortalama</span></div>${kp}${last}${league?`<div class="sec-title"><h2 style="font-size:20px">Ligde</h2></div>${league}`:""}${next}<small class="muted">Kaynak: ESPN.</small>`;
    if(YE()) yAthUp({id,reg,car,lab,gl});
    athSplitsHTML(id).then(h=>{ const b=$("#athBody"); if(b && h && !b.querySelector(".ath-sp")) b.insertAdjacentHTML("beforeend", `<div class="ath-sp">${h}</div>`); }).catch(()=>{});
  }catch(e){ if($("#athBody")) $("#athBody").innerHTML=`<div class="note">Bilgilere şu an ulaşılamıyor.</div>`; }
}
document.addEventListener("click", e=>{ const a=e.target.closest("[data-ath]"); if(a){ e.stopPropagation(); const bk=backFrom(a); S.navBack = bk ? {...bk, key:"a:"+a.dataset.ath} : null; openAthlete(a.dataset.ath, {n:a.dataset.athn, t:a.dataset.atht}); } });
$("#nba")?.addEventListener("click", e=>{
  const s1=e.target.closest("[data-nsub]"); if(s1){ S.nba.sub=s1.dataset.nsub; lsSet("nbaSub", S.nba.sub); scrollTo({top:Math.min(scrollY, $("#nba").getBoundingClientRect().top+scrollY-70)}); return renderNBA(); }
  const v=e.target.closest("[data-nview]"); if(v){ S.nba.view=v.dataset.nview; return renderNBA(); }
  const cf=e.target.closest("[data-nconf]"); if(cf){ S.nba.conf=cf.dataset.nconf; return renderNBA(); }
  const c=e.target.closest("[data-ncat]"); if(c){ S.nba.cat=c.dataset.ncat; return renderNBA(); }
  const t=e.target.closest("[data-ntonight]");
  if(t){ const D=S.days[S.today];
    if(!S.nba.tonight && !D?.games.length){ openSheet(`<h3 id="shTitle">Bu gece maç yok</h3><p>Bu gece ${LGDE} maç oynanmıyor, o yüzden "Bu gece oynayanlar" listesi boş olurdu. Liste bütün oyuncuları göstermeye devam ediyor.</p><button class="btn-primary" type="button" data-shclose>Tamam</button>`); return; }
    S.nba.tonight=!S.nba.tonight; return renderNBA(); }
  const pc=e.target.closest("[data-pconf]"); if(pc){ S.nba.conf=pc.dataset.pconf; return renderNBA(); }
  const pr=e.target.closest("[data-prook]"); if(pr){ S.nba.rookie=!S.nba.rookie; return renderNBA(); }
});

/* ====================================================== Uzun vadeli tahminler (haftanın, ayın oyuncusu, sezon ödülleri) */
// Kilitler kurallarla aynı: hafta = pazartesi + 71 saat (çarşamba 23.00 UTC, TR 02.00), ay = ayın 15'i 17.00 UTC (TR 20.00),
// NBA Kupası = 4 Aralık 17.00 UTC (çeyrek finallerden önce), sezon = 15 Ocak 2027 17.00 UTC.
const EAST = new Set(["ATL","BOS","BKN","CHA","CHI","CLE","DET","IND","MIA","MIL","NY","ORL","PHI","TOR","WSH"]);
const LT_CATS = {
  w: [["e","Haftanın oyuncusu · Doğu",2,"E"],["w","Haftanın oyuncusu · Batı",2,"W"]],
  m: [["pe","Ayın oyuncusu · Doğu",4,"E"],["pw","Ayın oyuncusu · Batı",4,"W"],["re","Ayın çaylağı · Doğu",3,"E"],["rw","Ayın çaylağı · Batı",3,"W"],["de","Ayın savunmacısı · Doğu",3,"E"],["dw","Ayın savunmacısı · Batı",3,"W"]],
  k: [1,2,3,4,5,6].flatMap(i=>[["e"+i,`Doğu ${i}.`,2,"TE"],["w"+i,`Batı ${i}.`,2,"TW"]]).sort((a,b)=>a[0].localeCompare(b[0])),
  c: [["cw","NBA Kupası şampiyonu",8,"T"],["cfe","Kupa finalisti · Doğu",3,"TE"],["cfw","Kupa finalisti · Batı",3,"TW"],["cmvp","NBA Kupası MVP'si",6,""]],
  s: [["mvp","Most Valuable Player (MVP)",12,""],["roy","Rookie of the Year",8,""],["dpoy","Defensive Player of the Year",8,""],["mip","Most Improved Player",8,""],["smoy","Sixth Man of the Year",8,""],["coy","Coach of the Year (takımı seç)",8,"T"],
      ["champ","NBA Champion",10,"T"],["fe","Eastern Conference Champion",5,"TE"],["fw","Western Conference Champion",5,"TW"]],
};
const LT_SWAP_END = Date.UTC(2027,2,1);
const ltType = k => k[0];
function ltLock(k){
  if(k[0]==="w") return Date.UTC(+k.slice(2,6), +k.slice(6,8)-1, +k.slice(8,10)) + 71*36e5;
  if(k[0]==="m") return Date.UTC(+k.slice(2,6), +k.slice(6,8)-1, 15) + 17*36e5;
  if(k[0]==="c") return Date.UTC(2026,11,4) + 21*36e5;
  if(k[0]==="k") return Date.UTC(2026,11,1) + 17*36e5;
  return Date.UTC(2027,0,15) + 17*36e5;
}
const MONTHS_TR=["Ocak","Şubat","Mart","Nisan","Mayıs","Haziran","Temmuz","Ağustos","Eylül","Ekim","Kasım","Aralık"];
function ltTitle(k){ if(IS_EL) return elMvpTitle(k);
  if(k[0]==="w"){ const a=k.slice(2), b=shiftDay(a,6); return `Haftanın oyuncusu · ${dayNice(a,{day:"numeric",month:"short"})}–${dayNice(b,{day:"numeric",month:"short"})}`; }
  if(k[0]==="m"){ const m=+k.slice(6,8); return `Ayın ödülleri · ${m===11 && k.startsWith("m_2026")?"Ekim-Kasım":MONTHS_TR[m-1]}`; }
  if(k[0]==="c") return "NBA Kupası 2026";
  if(k[0]==="k") return "Konferans sıralaması";
  return "Sezon ödülleri 2026-27";
}
// Gösterilecek turlar: bu hafta, geçen hafta, bu ay, geçen ay, sezon
function ltRounds(){
  const wk=weekKey(S.today);
  const mk=(y,m)=> (y===2026 && (m===10||m===11)) ? "m_202611" : `m_${y}${String(m).padStart(2,"0")}`;
  const y=+S.today.slice(0,4), m=+S.today.slice(4,6), pm=m===1?[y-1,12]:[y,m-1];
  const keys=["w_"+wk, "w_"+shiftDay(wk,-7), mk(y,m), mk(...pm), "c_2026", "s_2027"];
  return [...new Set(keys)].filter(k=>k>="w_20261102" || k[0]!=="w").filter(k=>k!=="m_202610");
}
S.lt = {mine:{}, all:{}, res:{}, loaded:false};
const ltRef = (k,u) => doc(S.db,"lt",`${k}_${u}`);
async function loadLT(){
  if(IS_EL) return elMvpLoad();
  try{ const snap=await getDocs(collection(S.db,"ltResults")); S.lt.res={}; snap.forEach(x=>{ S.lt.res[x.id]=x.data(); }); }catch(e){}
  const keys=[...new Set([...ltRounds(), ...Object.keys(S.lt.res)])];
  const jobs=[];
  for(const k of keys) for(const u of S.order){
    if(u!==S.uid && Date.now()<ltLock(k)) continue;
    jobs.push(getDoc(ltRef(k,u)).then(x=>{ (S.lt.all[k] ||= {})[u] = x.exists() ? x.data() : null; }).catch(()=>{}));
  }
  await Promise.all(jobs); S.lt.loaded=true;
  render(); ltNudge();
}
// Kilide 24 saatten az kalmış ve eksik seçimi olan tur varsa her açılışta bir kez hatırlat
function ltNudge(){
  if(!S.uid || !S.lt.loaded) return;
  const due=ltRounds().filter(k=>{ const ms=ltLock(k)-Date.now(); if(ms<=0 || ms>24*36e5) return false;
    const d=S.lt.all[k]?.[S.uid]; return LT_CATS[ltType(k)].some(([c])=>!d?.picks?.[c]); });
  if(!due.length) return;
  const flag="ltNudge_"+due.join(","); try{ if(sessionStorage.getItem(flag)) return; }catch(e){}
  const tryOpen=(n=0)=>{
    if(!$("#sheet").classList.contains("hide") || S.onboard){ if(n<24) setTimeout(()=>tryOpen(n+1), 5000); return; }
    try{ sessionStorage.setItem(flag,"1"); }catch(e){}
    openSheet(`<div class="ltn-ico">${ICON.cup}</div><h3 id="shTitle" style="text-align:center">Uzun vade kilitleniyor</h3>
      <p class="muted" style="text-align:center">Kilitten sonra seçim yapılamaz. Eksiklerini şimdi tamamla.</p>
      <div class="lt-card">${due.map(k=>{ const ms=ltLock(k)-Date.now(), h=Math.floor(ms/36e5), m=Math.floor(ms%36e5/6e4), d=S.lt.all[k]?.[S.uid], cats=LT_CATS[ltType(k)], n=cats.filter(([c])=>d?.picks?.[c]).length;
        return `<button class="lt-r open" data-ltn2="${k}"><span class="lt-t"><b>${ltTitle(k)}</b><small>Kilide ${h?h+" sa ":""}${m} dk · ${n}/${cats.length} seçim</small></span><span class="lt-n">${n}/${cats.length}</span><span class="lt-go">${ICON.chev}</span></button>`; }).join("")}</div>
      <button class="btn" id="ltnLater" type="button" style="width:100%;margin-top:10px">Sonra</button>`);
    $("#sheet .lt-card").onclick=e=>{ const b=e.target.closest("[data-ltn2]"); if(b) allPlayers().catch(()=>{}).then(()=>openLT(b.dataset.ltn2)); };
    $("#ltnLater").onclick=()=>closeSheet();
  };
  setTimeout(tryOpen, 2500);
}
function ltCatPts(k, r, c, mine, sw, p){
  if(!r?.[c] || !mine) return 0;
  if(k[0]==="k"){ const slot=Object.keys(r).find(x=>x[0]===c[0] && /^[ew]\d+$/.test(x) && String(r[x])===String(mine)); if(!slot) return 0;
    const d=Math.abs(+slot.slice(1) - +c.slice(1)); return d===0 ? p : d===1 ? 1 : 0; }
  return String(mine)===String(r[c]) ? (sw ? Math.floor(p/2) : p) : 0;
}
// Bir oyuncunun uzun vadeden puanı (sonuçlanmış turlar)
function ltPoints(u){
  let t=0;
  for(const [k,r] of Object.entries(S.lt.res)){
    if(!ltInLeague(k)) continue;
    const d=S.lt.all[k]?.[u]; if(!d?.picks) continue;
    for(const [c,,p] of LT_CATS[ltType(k)]||[]){
      if(!r[c]) continue;
      const sw=d.swaps?.[c]; const mine = sw ? sw.to : d.picks[c];
      t += ltCatPts(k, r, c, mine, sw, p);
    }
  }
  return t;
}
function ltStatus(k){
  const lock=ltLock(k), res=S.lt.res[k], open=Date.now()<lock;
  if(open){ const ms=lock-Date.now(), d=Math.floor(ms/864e5), h=Math.floor(ms%864e5/36e5); return {open, txt:`Kilide ${d?d+" gün ":""}${h} sa`}; }
  if(res && LT_CATS[ltType(k)].every(([c])=>res[c])) return {open, done:true, txt:"Sonuçlandı"};
  return {open, txt: res ? "Kısmen sonuçlandı" : "Kilitlendi · sonuç bekleniyor"};
}
function ltCardHTML(){
  const rows=ltRounds().map(k=>{
    const st=ltStatus(k), d=S.lt.all[k]?.[S.uid], cats=LT_CATS[ltType(k)], n=cats.filter(([c])=>d?.picks?.[c]).length;
    let right = st.open ? `<span class="lt-n ${n===cats.length?"ok":""}">${n}/${cats.length}</span>` : "";
    if(!st.open && S.lt.res[k]){ let p=0; const r=S.lt.res[k]; for(const [c,,pt] of cats){ const sw=d?.swaps?.[c]; const mine=sw?sw.to:d?.picks?.[c]; p+=ltCatPts(k, r, c, mine, sw, pt); } right=`<span class="lt-p ${p?"pos":""}">+${p}</span>`; }
    return `<button class="lt-r ${st.open?"open":""}" data-lt="${k}"><span class="lt-t"><b>${ltTitle(k)}</b><small>${st.txt}${!st.open && S.lt.res[k] && !ltInLeague(k) ? " · Deneme haftası, sıralamaya sayılmaz" : ""}</small></span>${right}<span class="lt-go">${ICON.chev}</span></button>`; }).join("");
  return `<div class="lt-card">${rows}</div>`;
}
function renderUzun(){
  const el=$("#uzun"); if(!el) return;
  if(!S.uid){ el.innerHTML=`<div class="note">Uzun vade tahminleri için giriş yap.</div>`; return; }
  const tot=S.order.map(u=>[u, S.lt.loaded?ltPoints(u):0]).sort((a,b)=>b[1]-a[1]);
  el.innerHTML = `<div class="sec-title"><h2>Uzun vade</h2><span class="aside">puanlar sıralamaya eklenir</span></div>
    ${S.lt.loaded ? ltCardHTML() : `<div class="note">Yükleniyor…</div>`}
    <div class="sec-title"><h2>Uzun vade puanları</h2></div>
    <div class="lt-card">${tot.map(([u,p])=>`<div class="lt-r" style="cursor:default"><span class="lt-t"><b style="color:${col(u)}">${esc(pname(u))}</b></span><span class="lt-p ${p?"pos":""}">${p}</span></div>`).join("")}</div>
    <div class="note" style="margin-top:14px"><b>Nasıl oynanır?</b><br>
    · Haftanın oyuncusu (Doğu ve Batı): çarşamba gecesi kilitlenir, doğru tahmin +2.<br>
    · Ayın oyuncusu +4, ayın çaylağı +3, ayın savunmacısı +3 (Doğu ve Batı ayrı): her ayın 15'inde 20.00'de kilitlenir. İlk tur Ekim-Kasım.<br>
    · NBA Kupası: şampiyon takım +8, Doğu ve Batı finalisti +3'er, kupanın MVP'si +6. 4 Aralık 20.00'de, çeyrek finallerden önce kilitlenir.<br>
    · Sezon ödülleri: Most Valuable Player +12; Rookie of the Year, Defensive Player of the Year, Most Improved Player, Sixth Man of the Year ve Coach of the Year +8; NBA Champion +10; Eastern ve Western Conference Champion +5'er. 15 Ocak 20.00'de kilitlenir.<br>
    · Seçtiğin oyuncu 65 maç kuralına takılırsa 1 Mart'a kadar bir kere değiştirebilirsin; değişen seçim puanın yarısını alır.<br>
    · Seçimler kilitten sonra herkese açılır.</div>`;
}
const confOf = abbr => EAST.has(abbr) ? "E" : "W";
function ltName(d, c){ return d?.names?.[c] || ""; }
S.ltDraft = {};
function openLT(k){ if(IS_EL) return elMvpPick(k); if(/^[wm]/.test(k) && !S.ltWk[k]?.m) ltSched(k).then(()=>{ if($("#ltBox") && !S.ltCat) paintLT(); }); if(!S.inj) loadInj().then(()=>{ if($("#ltBox") && !S.ltCat) paintLT(); }); S.ltKey=k; S.ltDraft={...(S.lt.all[k]?.[S.uid]?.picks||{})}; S.ltNames={...(S.lt.all[k]?.[S.uid]?.names||{})}; S.ltCat=null; openSheet(`<div id="ltBox"></div>`); paintLT(); }
function paintLT(){
  const box=$("#ltBox"); if(!box) return;
  const k=S.ltKey, st=ltStatus(k), cats=LT_CATS[ltType(k)], res=S.lt.res[k]||{}, mine=S.lt.all[k]?.[S.uid];
  let h=`<h3 id="shTitle">${ltTitle(k)}</h3><p class="muted">${st.open?`Kilit: ${new Date(ltLock(k)).toLocaleString(LOC,{timeZone:TZ,day:"numeric",month:"long",weekday:"long",hour:"2-digit",minute:"2-digit"})}. O zamana kadar değiştirebilirsin; seçimler kilitten sonra herkese açılır.`:st.txt}</p>`;
  if(st.open){
    if(S.ltCat){ h += ltPicker(k, S.ltCat); box.innerHTML=h; bindLTPicker(); return; }
    h += `<div class="lt-cats">${cats.map(([c,l,p,cf])=>{ const v=S.ltDraft[c], nm=S.ltNames[c];
      return `<button class="lt-c" data-ltc="${c}"><span class="lt-cl"><small>${l} · +${p}</small><b>${v?esc(nm||v):'<span class="muted">Seç</span>'}</b>${v && cf[0]!=="T" ? ltMini(v,k,/^d/.test(c)) : ""}</span>${v?(cf[0]==="T"?`<img class="lt-img logo" src="${LOGO_SMALL(v)}" alt="">`:`<img class="lt-img" src="${FACE(v)}" alt="">`):""}</button>`; }).join("")}</div>
      <button class="btn-primary" id="ltSave" type="button" style="margin-top:12px">Kaydet</button><small class="muted" id="ltMsg"></small>`;
    box.innerHTML=h;
    box.querySelector(".lt-cats").onclick=e=>{ const b=e.target.closest("[data-ltc]"); if(b){ S.ltCat=b.dataset.ltc; paintLT(); } };
    $("#ltSave").onclick=saveLT;
    return;
  }
  // kilitli: herkesin seçimleri
  const swapOk = ltType(k)==="s" && Date.now()<LT_SWAP_END;
  h += cats.map(([c,l,p,cf])=>{
    const rows=YE()?yLtGrup(k,c,p,cf,res):S.order.map(u=>{ const d=S.lt.all[k]?.[u]; const sw=d?.swaps?.[c]; const v=sw?sw.to:d?.picks?.[c]; const nm=sw?sw.toName:ltName(d,c);
      const got = ltCatPts(k, res, c, v, sw, p);
      return `<div class="lt-u"><span style="color:${col(u)};font-weight:700">${esc(pname(u))}</span><span>${v?esc(nm||v):'<span class="muted">seçmedi</span>'}${sw?' <small class="muted">(değiştirdi)</small>':""}</span>${res[c]?`<b class="${got?"ok":"no"}">${got?"+"+got:"0"}</b>`:""}</div>`; }).join("");
    const myv=mine?.picks?.[c], canSwap = swapOk && c!=="coy" && myv && !mine?.swaps?.[c] && (S.ltInelig?.[myv] || S.lt.res.s_2027?.inelig?.[myv]);
    return `<div class="lt-sec"><div class="lt-sh"><b>${l}</b><small>+${p}</small>${res[c]?`<span class="lt-win">Kazanan: ${esc(res.names?.[c]||res[c])}</span>`:""}</div>${rows}
      ${canSwap?`<div class="lt-swap"><span>Seçtiğin oyuncu 65 maç kuralı yüzünden aday olamıyor. Bir kerelik tercihini değiştirebilirsin (puanın yarısı).</span><button class="btn sm" data-swap="${c}">Değiştir</button></div>`:""}</div>`; }).join("");
  box.innerHTML=h;
  box.onclick=e=>{ const b=e.target.closest("[data-swap]"); if(b){ S.ltCat=b.dataset.swap; S.ltSwap=true; box.innerHTML=`<h3 id="shTitle">Tercihini değiştir</h3>`+ltPicker(k,S.ltCat); bindLTPicker(); } };
  if(ltType(k)==="s") checkInelig(k);
}
// Turun tarih aralığı: hafta = pazartesi-pazar, ay = o ay (Ekim-Kasım turu sezon başından), sezon = hepsi
function ltRange(k){
  if(k[0]==="w"){ const a=k.slice(2); return [a, shiftDay(a,6), "bu hafta"]; }
  if(k[0]==="m"){ const y=k.slice(2,6), m=k.slice(6,8); const last=String(new Date(Date.UTC(+y,+m,0)).getUTCDate());
    return k==="m_202611" ? [S.cfg?.seasonStart||"20261020", "20261130", "sezon başından"] : [y+m+"01", y+m+last, "bu ay"]; }
  if(k[0]==="c") return ["20261030","20261220","Kupa"];
  return ["00000000","99999999","sezon"];
}
// Oyuncunun aralıktaki maçları (sync'in tuttuğu son 16 maç), yoksa sezon ortalaması
function ltPStat(id, k){
  const ps=S.pstats?.[id]; if(!ps) return null;
  const [a,b,lab]=ltRange(k);
  // 1.57.1: savunma ribaundu, +/-, dakika, faul (sync v4 sonrası; eski kayıtlarda yok)
  const sx = ps.dreb!=null && ps.gp ? {dreb:ps.dreb/ps.gp, pm:(ps.pm||0)/ps.gp, min:(ps.min||0)/ps.gp, pf:(ps.pf||0)/ps.gp} : {dreb:null, pm:null, min:null, pf:null};
  const ssn = ps.gp ? {pts:ps.pts/ps.gp, reb:ps.reb/ps.gp, ast:ps.ast/ps.gp, stl:(ps.stl||0)/ps.gp, blk:(ps.blk||0)/ps.gp, ...sx} : null;
  if(k[0]!=="s" && k[0]!=="c" && ps.lg){ const g=ps.lg.filter(x=>x[0]>=a && x[0]<=b);
    // haftalık/aylık turda bu aralıkta maçı yoksa sezon ortalaması değil 0 gösterilir (sezon ortalaması ssn'de, sıralamada eşitliği bozar)
    if(!g.length) return {lab, gp:0, pts:0, reb:0, ast:0, stl:0, blk:0, w:0, l:0, fg:null, tp:null, dreb:null, pm:null, min:null, pf:null, none:true, ssn};
    if(g.length){ const sum=i=>g.reduce((t,x)=>t+(x[i]||0),0), n=g.length; return {lab, gp:n, pts:sum(1)/n, reb:sum(2)/n, ast:sum(3)/n, stl:sum(4)/n, blk:sum(5)/n, w:sum(6), l:n-sum(6),
      fg:sum(8)?sum(7)/sum(8):null, tp:sum(10)?sum(9)/sum(10):null, ssn,
      ...(!IS_EL && g.every(x=>x.length>18) ? {dreb:sum(16)/n, pm:sum(17)/n, min:sum(15)/n, pf:sum(18)/n} : {dreb:null, pm:null, min:null, pf:null})}; } }
  if(!ps.gp) return null;
  return {lab:"sezon", gp:ps.gp, pts:ps.pts/ps.gp, reb:ps.reb/ps.gp, ast:ps.ast/ps.gp, stl:(ps.stl||0)/ps.gp, blk:(ps.blk||0)/ps.gp, season:true,
    fg:ps.fga?ps.fgm/ps.fga:null, tp:ps.tpa?ps.tpm/ps.tpa:null, ...sx};
}
// Takımın aralıktaki galibiyet-mağlubiyeti (biten maç arşivinden)
function ltTeamWL(abbr, k){
  const [a,b]=ltRange(k); let w=0,l=0;
  for(const g of Object.values(S.arch.games||{})){ if(!g.day || g.day<a || g.day>b || (k[0]==="c" && !g.cup)) continue; if(g.home?.abbr!==abbr && g.away?.abbr!==abbr) continue; if(g.winner===abbr) w++; else l++; }
  return {w,l};
}
// Turun maç programı (1.57.0): takım -> haftanın/ayın maçları. Geçmiş günler arşivden, bugün ve sonrası ESPN skor tablosundan (30 dk önbellek).
S.ltWk = {};
async function ltSched(k){
  if(k[0]!=="w" && k[0]!=="m") return null;
  const c=S.ltWk[k]; if(c?.m && Date.now()-c.at<30*60e3) return c.m; if(c?.p) return c.p;
  const [a,b]=ltRange(k), days=[]; for(let d=a; d<=b && days.length<62; d=shiftDay(d,1)) days.push(d);
  const today=espnToday(), byDay={};
  for(const g of Object.values(S.arch.games||{})) if(g.day>=a && g.day<=b && g.seasonType!==1) (byDay[g.day] ||= []).push(g);
  const fromArch = g => { const sd=x=>({abbr:x?.abbr, score:x?.score, winner:g.winner===x?.abbr}); return {state:"post", home:sd(g.home), away:sd(g.away)}; };
  const p=(async()=>{
    const res=await Promise.all(days.map(d=> d<today && byDay[d]?.length ? [d, byDay[d].map(fromArch)]
      : espn(`/scoreboard?dates=${d}&limit=50`).then(r=>[d,parseGames(r).filter(g=>g.seasonType!==1)]).catch(()=>[d,[]])));
    const m={};
    for(const [d,gs] of res) for(const g of gs) for(const [me,op,h] of [[g.home,g.away,true],[g.away,g.home,false]]){
      if(!me.abbr) continue;
      (m[me.abbr] ||= []).push({d, o:op.abbr, h, st:g.state, w:me.winner, sc:me.score!=null&&op.score!=null?`${me.score}-${op.score}`:""}); }
    S.ltWk[k]={at:Date.now(), m}; return m; })();
  S.ltWk[k]={...(c||{}), p};
  return p.catch(()=>{ S.ltWk[k]=null; return null; });
}
const ltLeft = (abbr, k) => { const gs=S.ltWk[k]?.m?.[abbr]; return gs ? gs.filter(g=>g.st!=="post").length : null; };
// Takımların savunması ve hücumu (arşivden). Maçların hücum sayısı varsa (sync 1.57.1+) 100 hücumda rating, yoksa maç başı sayı.
// d: savunma (1 = en iyi, en az yiyen), o: hücum (1 = en iyi, en çok atan)
function teamRanks(){
  const gs=S.arch.games||{}, n=Object.keys(gs).length; if(teamRanks.c?.n===n) return teamRanks.c.r;
  const t={}; for(const g of Object.values(gs)){ if(g.seasonType===1 || g.home?.score==null || g.away?.score==null) continue;
    for(const [me,op] of [[g.home,g.away],[g.away,g.home]]){ const x=(t[me.abbr] ||= {g:0,pf:0,pa:0,pg:0,po:0,pdo:0,pfp:0,pap:0});
      x.g++; x.pf+=+me.score; x.pa+=+op.score;
      const pm=g.poss?.[me.abbr], po=g.poss?.[op.abbr]; if(pm && po){ x.pg++; x.po+=pm; x.pdo+=po; x.pfp+=+me.score; x.pap+=+op.score; } } }
  const all=Object.entries(t).filter(([,x])=>x.g>=3), rt=all.length && all.every(([,x])=>x.pg>=3);
  const dv=x=>rt ? x.pap/x.pdo*100 : x.pa/x.g, ov=x=>rt ? x.pfp/x.po*100 : x.pf/x.g;
  const r={}; for(const [a,x] of all) r[a]={d:{v:dv(x)}, o:{v:ov(x)}, rt, of:all.length};
  [...all].sort((p,q)=>dv(p[1])-dv(q[1])).forEach(([a],i)=>{ r[a].d.rk=i+1; });
  [...all].sort((p,q)=>ov(q[1])-ov(p[1])).forEach(([a],i)=>{ r[a].o.rk=i+1; });
  teamRanks.c={n,r}; return r;
}
const nfTR = v => f1(v).replace(".",",");
// Rakip etiketinin rengi: oyuncu kategorisinde rakibin savunmasına, savunma kategorisinde rakibin hücumuna göre (yeşil = işi kolay)
function defCls(abbr, def){ const r=teamRanks()[abbr]; if(!r || r.of<20) return ["",""];
  const x=def?r.o:r.d, what=def?"hücumu":"savunması", unit=r.rt?(def?"100 hücumda attığı":"100 hücumda yediği"):(def?"maç başı attığı":"maç başı yediği");
  return [x.rk>r.of-10 ? " easy" : x.rk<=10 ? " hard" : "", `${abbr} ${what} ligde ${x.rk}. (${unit} ${nfTR(x.v)} sayı)`]; }
// Oyuncunun kendi takımının savunması (savunma kategorisi için)
function teamDefTxt(abbr){ const r=teamRanks()[abbr]; if(!r) return "";
  return `<small class="lt-tdef${r.d.rk<=10?" good":r.d.rk>r.of-10?" bad":""}">Takım savunması ligde <b>${r.d.rk}.</b> · ${r.rt?`savunma ratingi ${nfTR(r.d.v)}`:`maç başı ${nfTR(r.d.v)} sayı yiyor`}</small>`; }
// Oyuncunun takımının turdaki maçları: haftalıkta rakipler tek tek (oynanmışlar G/M, kalanlar savunma rengiyle), aylıkta sayı
function ltWeekTxt(abbr, k, def){
  const gs=S.ltWk[k]?.m?.[abbr]; if((k[0]!=="w" && k[0]!=="m") || !gs) return "";
  const W=k[0]==="w", per=W?"Bu hafta":k==="m_202611"?"Bu turda":"Bu ay";
  if(!gs.length) return `<small class="lt-wk">${per} maçı yok</small>`;
  const left=gs.filter(g=>g.st!=="post").length;
  if(!W){ const rest=gs.filter(g=>g.st!=="post"), cl=rest.map(g=>defCls(g.o,def)[0]), e=cl.filter(c=>c===" easy").length, h=cl.filter(c=>c===" hard").length;
    return `<small class="lt-wk"><b>${per} ${gs.length} maç</b>${left<gs.length?` (${left} kaldı)`:""}${rest.length?` · kalanlarda <span class="wk-n easy">${e} zayıf</span> <span class="wk-n hard">${h} güçlü</span> ${def?"hücum":"savunma"}`:""}</small>`; }
  const chip=g=>{ const day=dayNice(g.d,{weekday:"short"}), vs=(g.h?"":"@")+g.o;
    if(g.st==="post") return `<span class="wk-g done" title="${esc(g.sc)}">${day} ${vs} <i class="${g.w?"ok":"no"}">${g.w?"G":"M"}</i></span>`;
    const [dc,dt]=defCls(g.o, def); return `<span class="wk-g${dc}${g.st==="in"?" live":""}" title="${esc(dt)}">${day} ${vs}</span>`; };
  return `<small class="lt-wk"><b>${gs.length} maç</b>${left<gs.length?` (${left} kaldı)`:""}: ${gs.map(chip).join(" ")}</small>`;
}
// Son 5 maçın sayıları (savunma kategorisinde top çalma + blok) küçük çizgi grafik
function spark5(id, def){
  const lg=S.pstats?.[id]?.lg; if(!lg?.length) return "";
  const g=[...lg].sort((x,y)=>String(x[0]).localeCompare(String(y[0]))).slice(-5); if(g.length<2) return "";
  const v=g.map(x=>def?(x[4]||0)+(x[5]||0):(x[1]||0)), mx=Math.max(...v,1), Wd=40, H=14, avg=v.reduce((t,x)=>t+x,0)/v.length;
  const pts=v.map((y,i)=>[i*Wd/(v.length-1), H-1.5-(y/mx)*(H-3)]), last=pts[pts.length-1];
  return `<span class="lt-spark ${v[v.length-1]>=avg?"up":"down"}" title="Son ${v.length} maç ${def?"top çalma + blok":"sayı"}: ${v.join(", ")}"><svg viewBox="-2 0 ${Wd+4} ${H}" width="${Wd+4}" height="${H}" aria-hidden="true"><polyline points="${pts.map(q=>q.map(n=>n.toFixed(1)).join(",")).join(" ")}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/><circle cx="${last[0].toFixed(1)}" cy="${last[1].toFixed(1)}" r="2" fill="currentColor"/></svg><em>${v.join(" · ")}</em></span>`;
}
const f1 = v => (Math.round(v*10)/10).toFixed(1);
const INJ_PART={Knee:"Diz",Ankle:"Ayak bileği",Foot:"Ayak",Hamstring:"Arka adale",Calf:"Baldır",Back:"Bel",Hip:"Kalça",Shoulder:"Omuz",Wrist:"El bileği",Hand:"El",Finger:"Parmak",Groin:"Kasık",Achilles:"Aşil",Elbow:"Dirsek",Illness:"Hastalık",Concussion:"Beyin sarsıntısı",Thigh:"Uyluk",Toe:"Ayak parmağı",Rest:"Dinlenme",Personal:"Kişisel",Neck:"Boyun",Abdomen:"Karın",Quadriceps:"Ön adale",Leg:"Bacak",Chest:"Göğüs",Face:"Yüz",Eye:"Göz",Shin:"Kaval kemiği",Oblique:"Yan karın",Rib:"Kaburga",Head:"Baş",Nose:"Burun",Heel:"Topuk"};
function injTxt(id){ const i=S.inj?.[id]; if(!i || !i.s) return "";
  const r=i.r ? " · "+dayNice(i.r.replace(/-/g,""),{day:"numeric",month:"short"})+" dönüş" : "";
  return `<span class="inj ${i.s==="Oynamıyor"||i.s==="Cezalı"?"out":""}">${esc(i.s)}${i.y?" · "+esc(INJ_PART[i.y]||i.y):""}${r}</span>`; }
// Sitedeki bütün sakatlık bilgisi buradan gelir (maç kartı, maç önü, takım sayfası, kadro, skorer seçimi, uzun vade).
// ESPN durumu "GTD" olsa bile son 40 saatteki notta "ruled out / will be rested" gibi bir ifade varsa oynamıyor sayılır.
const INJ_OUT_RX = /ruled out|\bis out\b|\bwill be out\b|will not play|won't play|will miss|sitting out|will sit|will be rested|\bout for (?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|tonight)/i;
function injRec(i, a){
  const st=i.status||"", recent=i.date && Date.now()-new Date(i.date).getTime() < 40*36e5;
  const o = /^(out|suspension)$/i.test(st) || !!(recent && INJ_OUT_RX.test(i.shortComment||""));
  return {n:a.displayName||"", t:a.team?.abbreviation||"", o, s:/suspension/i.test(st)?"Cezalı":o?"Oynamıyor":"Belirsiz", y:i.details?.type||"", r:i.details?.returnDate||"", c:i.shortComment||"", d:i.date||""};
}
async function loadInj(force=false){
  if(S.inj && !force && Date.now()-(S.injAt||0) < 10*60e3) return S.inj;
  if(loadInj.p) return loadInj.p;
  loadInj.p = (async()=>{
    try{ const d=await getJSON(`${WEB}/site/v2/sports/basketball/nba/injuries`); const out={};
      for(const t of d.injuries||[]) for(const i of t.injuries||[]){ const a=i.athlete||{}; const id=(a.links||[]).map(l=>(l.href||"").match(/\/id\/(\d+)/)?.[1]).find(Boolean); if(id) out[id]=injRec(i,a); }
      S.inj=out; S.injAt=Date.now();
    }catch(e){ if(!S.inj){ try{ const j=await getJSON(DATA+"injuries.json"); S.inj=Object.fromEntries(Object.entries(j).map(([id,x])=>[id,{...x, o:x.s==="Oynamıyor"||x.s==="Cezalı"}])); }catch(e2){ S.inj={}; } S.injAt=Date.now()-8*60e3; } }
    loadInj.p=null; return S.inj; })();
  return loadInj.p;
}
const injOfTeam = abbr => Object.entries(S.inj||{}).filter(([,x])=>x.t===abbr).map(([id,x])=>({id,...x})).sort((a,b)=>b.o-a.o || a.n.localeCompare(b.n));
const injBadge = id => { const i=S.inj?.[id]; return !i ? "" : `<span class="inj ${i.o?"":"q"}">${i.s}</span>`; };
function ltMini(id,k,def){ const st=ltPStat(id,k), p=(ALLP?.players||[]).find(x=>x.id===id), tw=p?ltTeamWL(p.t,k):{w:0,l:0};
  return `<small class="lt-mini">${st?.none?`${st.lab==="bu hafta"?"Bu hafta":"Bu ay"} henüz maçı yok${st.ssn?` (sezon ${def?`${f1(st.ssn.stl)} çalma · ${f1(st.ssn.blk)} blok`:`${f1(st.ssn.pts)} sayı`})`:""}`:st?(def?`${f1(st.stl)} çalma · ${f1(st.blk)} blok${st.dreb!=null?` · ${f1(st.dreb)} s.rib.`:""}${st.pm!=null?` · +/- ${st.pm>0?"+":""}${f1(st.pm)}`:""}`:`${f1(st.pts)} sayı · ${f1(st.reb)} rib. · ${f1(st.ast)} ast.`)+(st.season?"":` · ${st.w}G-${st.l}M`)+` (${st.lab})`:""}${tw.w+tw.l?` · takım ${tw.w}-${tw.l}`:""}</small>${p&&def?teamDefTxt(p.t):""}${p?ltWeekTxt(p.t,k,def):""}${injTxt(id)}${S.inj?.[id]?.s && lastGameAgo(id)?`<small class="lt-ago">${agoTxt(lastGameAgo(id))}</small>`:""}`; }
function ltPicker(k, c){
  const [ ,l, ,cf]=LT_CATS[ltType(k)].find(x=>x[0]===c);
  if(cf[0]==="T"){ const teams=(ALLP?.teams||[]).filter(t=>!cf[1] || confOf(t.a)===cf[1]).sort((a,b)=>a.n.localeCompare(b.n,"tr"));
    const taken = k[0]==="k" ? new Set(Object.entries(S.ltDraft||{}).filter(([cc,v])=>cc!==c && v).map(([,v])=>v)) : new Set();
    return `<p><b>${l}</b>${cf[1]?` <small class="muted">(yalnızca ${cf[1]==="E"?"Doğu":"Batı"} takımları)</small>`:""}</p><div class="tm-grid">${teams.map(t=>`<button class="tg" data-ltp="${t.a}" data-ltn="${esc(t.n)}" style="--tc:${tcol(t.a)}" ${taken.has(t.a)?"disabled":""}><span class="tg-l"><img src="${LOGO_SMALL(t.a)}" alt=""></span><b>${esc(t.n.split(" ").slice(-1)[0])}</b><small class="tg-wl">${(w=>w.w+w.l?`${w.w}-${w.l}`:"")(ltTeamWL(t.a,k))}</small></button>`).join("")}</div><p class="muted" style="font-size:12px">${k[0]==="c"?"Galibiyet-mağlubiyet NBA Kupası maçlarında.":"Galibiyet-mağlubiyet sezon başından."}</p><button class="linkish" id="ltBack" type="button">‹ Geri</button>`; }
  return `<p><b>${l}</b>${cf?` <small class="muted">(yalnızca ${cf==="E"?"Doğu":"Batı"} takımlarının oyuncuları${/^r/.test(c)?", çaylaklar":""})</small>`:""}</p>
    ${(()=>{ const dfc=/^d/.test(c)||c==="dpoy", so=S.ltSort==="left"&&!/^[wm]/.test(k) || S.ltSort==="tdef"&&!dfc ? "avg" : (S.ltSort||"avg"); S.ltSort=so;
      const bs=[["avg",k[0]==="w"?"Haftalık ortalama":k[0]==="m"?"Aylık ortalama":"Ortalama"], ...(/^[wm]/.test(k)?[["left","Kalan maçı çok olan"]]:[]), ...(dfc?[["tdef","Takım savunması"]]:[])];
      return bs.length>1 ? `<div class="lt-sortsel" role="group" aria-label="Sıralama">${bs.map(([v,l])=>`<button type="button" data-lts="${v}" aria-pressed="${so===v}">${l}</button>`).join("")}</div>` : ""; })()}
    <input class="search" id="ltSearch" placeholder="Oyuncu adı yaz" autocomplete="off">${k[0]==="w"?`<p class="lt-legend"><span class="wk-g easy">yeşil</span> rakibin savunması zayıf (ligin son 10'u) · <span class="wk-g hard">kırmızı</span> güçlü (ilk 10)</p>`:""}<div id="ltList" class="pl-list"></div><button class="linkish" id="ltBack" type="button">‹ Geri</button>`;
}
function bindLTPicker(){
  const k=S.ltKey, c=S.ltCat, cf=LT_CATS[ltType(k)].find(x=>x[0]===c)[3];
  const choose=(id,name)=>{
    if(S.ltSwap){ S.ltSwap=false; return saveSwap(c,id,name); }
    S.ltDraft[c]=id; S.ltNames[c]=name; S.ltCat=null; paintLT(); };
  $("#ltBack").onclick=()=>{ S.ltCat=null; S.ltSwap=false; paintLT(); };
  if(cf[0]==="T"){ $("#ltBox").querySelector(".tm-grid").onclick=e=>{ const b=e.target.closest("[data-ltp]"); if(b) choose(b.dataset.ltp, b.dataset.ltn); }; return; }
  const def = /^d/.test(c) || c==="dpoy", rook = /^r/.test(c) || c==="roy", hasR = (ALLP?.players||[]).some(p=>p.r);
  const paint=()=>{ const q=slug($("#ltSearch").value||"");
    let list=(ALLP?.players||[]).filter(p=>(!cf || confOf(p.t)===cf) && (!rook || !hasR || p.r)).map(p=>{ const st=ltPStat(p.id,k); const kf=x=>def ? x.stl+x.blk+(x.dreb!=null ? x.dreb/4 : x.reb/10) : x.pts;
      // sezon ödüllerinde az maçlı oyuncu (ör. 2 maç) ortalamasıyla öne geçmesin: 10 maça kadar orantılı küçülür
      const wt = k[0]==="s" && st && !st.none ? Math.min(1, st.gp/10) : 1;
      return {...p, st, key: st ? kf(st)*wt : -1, sk: st?.ssn ? kf(st.ssn) : -1}; });
    if(q) list=list.filter(p=>slug(p.n).includes(q)); const byLeft = S.ltSort==="left" && S.ltWk[k]?.m; if(byLeft) list.forEach(p=>{ p.left=ltLeft(p.t,k)??0; });
    const byDef = S.ltSort==="tdef" && def, tr=teamRanks(); if(byDef) list.forEach(p=>{ p.tdr=tr[p.t]?.d.rk ?? 99; });
    list.sort((a,b)=>(byLeft ? b.left-a.left : 0) || (byDef ? a.tdr-b.tdr : 0) || b.key-a.key || b.sk-a.sk); list=list.slice(0,40);
    $("#ltList").innerHTML=list.map(p=>{ const st=p.st, tw=ltTeamWL(p.t,k);
      const pct = v => v==null ? null : "%"+Math.round(v*100);
      const big = st ? (def ? [["TÇ",st.stl],["BLK",st.blk],st.dreb!=null?["S.RİB",st.dreb]:["RİB",st.reb]] : [["SAY",st.pts],["RİB",st.reb],["AST",st.ast]]) : [];
      const pmT = v => (v>0?"+":v<0?"−":"")+nfTR(Math.abs(v));
      const sm = st?.none ? `${st.lab==="bu hafta"?"Bu hafta":"Bu ay"} henüz maçı yok${st.ssn?` · sezonda ${def?`${f1(st.ssn.stl)} top çalma · ${f1(st.ssn.blk)} blok${st.ssn.dreb!=null?` · ${f1(st.ssn.dreb)} s.rib.`:""}`:`${f1(st.ssn.pts)} sayı · ${f1(st.ssn.reb)} rib. · ${f1(st.ssn.ast)} ast.`}`:""}` : st ? [...(def ? [st.pm!=null && `<span class="${st.pm>=0?"pm-up":"pm-dn"}">+/- ${pmT(st.pm)}</span>`, st.min!=null && `${f1(st.min)} dk`, st.pf!=null && `${f1(st.pf)} faul`, `${f1(st.reb)} toplam rib.`, `${f1(st.pts)} sayı`]
        : [`${f1(st.stl)} top çalma · ${f1(st.blk)} blok`, pct(st.fg)&&`${pct(st.fg)} saha içi`, pct(st.tp)&&`${pct(st.tp)} üçlük`]), (st.season ? `${st.gp} maç (${st.lab})` : `${st.gp} maç · ${st.w}G-${st.l}M (${st.lab})`)].filter(Boolean).join(" · ") : "Bu sezon maçı yok";
      return `<button class="plr lt-pl" data-ltp="${p.id}" data-ltn="${esc(p.n)}"><img src="${FACE(p.id)}" alt="" loading="lazy">
        <span class="pi"><b>${esc(p.n)}</b><small>${escA(p.t)}${tw.w+tw.l?` · <span class="lt-wl">takım ${tw.w}-${tw.l}</span>`:""}${spark5(p.id,def)}</small><small class="lt-sm">${sm}</small>${def?teamDefTxt(p.t):""}${ltWeekTxt(p.t,k,def)}${injTxt(p.id)}${S.inj?.[p.id]?.s?`<small class="lt-ago">${agoTxt(lastGameAgo(p.id))}</small>`:""}</span>
        <span class="lt-big${st?.none?" lt-zero":""}">${big.map(([l,v],x)=>`<span class="${x===0?"lt-lead":""}">${f1(v)}<small>${l}</small></span>`).join("") || "<span>–</span>"}</span></button>`; }).join("") || `<p class="muted">Oyuncu bulunamadı.</p>`; };
  $("#ltSearch").oninput=paint;
  $("#ltBox").querySelector(".lt-sortsel")?.addEventListener("click", e=>{ const b=e.target.closest("[data-lts]"); if(!b) return; S.ltSort=b.dataset.lts;
    $$("#ltBox [data-lts]").forEach(x=>x.setAttribute("aria-pressed", x===b)); paint(); });
  $("#ltList").onclick=e=>{ const b=e.target.closest("[data-ltp]"); if(b) choose(b.dataset.ltp, b.dataset.ltn); };
  paint(); $("#ltSearch").focus(); if(!S.inj) loadInj().then(()=>{ if($("#ltList")) paint(); });
  if(/^[wm]/.test(k) && !S.ltWk[k]?.m) ltSched(k).then(()=>{ if($("#ltList")) paint(); });
}
async function saveLT(){
  const k=S.ltKey; if(Date.now()>=ltLock(k)) return toast("Bu tur kilitlendi.");
  const data={uid:S.uid, key:k, picks:{...S.ltDraft}, names:{...S.ltNames}, updatedAt:serverTimestamp()};
  try{ await setDoc(ltRef(k,S.uid), data); (S.lt.all[k] ||= {})[S.uid]={...data}; toast("Uzun vade tahminin kaydedildi."); closeSheet(); render(); }
  catch(e){ $("#ltMsg").textContent="Kaydedilemedi, tekrar dene."; }
}
async function saveSwap(c, id, name){
  const k=S.ltKey, cur=S.lt.all[k]?.[S.uid]; if(!cur) return;
  const swaps={...(cur.swaps||{}), [c]:{from:cur.picks[c], to:id, toName:name}};
  try{ await setDoc(ltRef(k,S.uid), {...cur, swaps, updatedAt:serverTimestamp()}); cur.swaps=swaps; toast("Tercihin değişti."); paintLT(); }
  catch(e){ toast("Değiştirilemedi."); paintLT(); }
}
// 65 maç kuralı: takımın oynadığı maç - oyuncunun oynadığı maç > 17 ise aday olamaz
S.ltInelig = {};
async function checkInelig(k){
  const d=S.lt.all[k]?.[S.uid]; if(!d?.picks || checkInelig.busy) return; checkInelig.busy=true;
  try{ await nbaStandings(); const all=(S.standings||[]).flatMap(c=>c.entries);
    for(const [c,v] of Object.entries(d.picks)){ if(c==="coy" || S.ltInelig[v]!=null) continue;
      const p=(ALLP?.players||[]).find(x=>x.id===v); const e=all.find(x=>x.team.abbreviation===p?.t); if(!e) continue;
      const ov=await cached("ov_"+v, `${WEB}/common/v3/sports/basketball/nba/athletes/${v}/overview`, 60*60e3).catch(()=>null);
      const lab=ov?.statistics?.labels||[], reg=(ov?.statistics?.splits||[]).find(x=>/regular/i.test(x.displayName));
      const gp=reg ? +reg.stats[lab.indexOf("GP")] : 0, tgp=(+stOf(e,"wins")||0)+(+stOf(e,"losses")||0);
      S.ltInelig[v] = (tgp-gp) > 17; }
  }catch(e){}
  checkInelig.busy=false; if($("#ltBox") && S.ltKey===k && !S.ltCat) paintLT();
}
// Yönetim: sonuç girme
function openLTAdmin(){
  const keys=[...new Set([...ltRounds(), ...Object.keys(S.lt.res)])].filter(k=>Date.now()>=ltLock(k) || k[0]==="s" || k[0]==="c").sort().reverse();
  S.ltAdmKey = S.ltAdmKey && keys.includes(S.ltAdmKey) ? S.ltAdmKey : keys[0];
  const k=S.ltAdmKey, r=S.lt.res[k]||{};
  const opts=(ALLP?.players||[]).map(p=>`<option value="${esc(p.n)} · ${p.t} · ${p.id}">`).join("");
  const topts=(ALLP?.teams||[]).map(t=>`<option value="${esc(t.n)} · ${t.a}">`).join("");
  openSheet(`<h3 id="shTitle">Uzun vade sonuçları</h3><p class="muted">Kazananlar Wikipedia'daki sezon sayfasından saatte bir otomatik çekilir. Burada kaydedersen o tur elle girilmiş sayılır ve artık otomatik değişmez.</p>
    <select id="ltAdmK" class="adm-in">${keys.map(x=>`<option value="${x}" ${x===k?"selected":""}>${ltTitle(x)}</option>`).join("")}</select>
    <datalist id="ltPl">${opts}</datalist><datalist id="ltTm">${topts}</datalist>
    ${LT_CATS[ltType(k)].map(([c,l,,cf])=>`<label class="fld"><span>${l}</span><input class="adm-in" data-ltr="${c}" list="${cf[0]==="T"?"ltTm":"ltPl"}" value="${r[c]?esc((r.names?.[c]||"")+(cf[0]==="T"?" · "+r[c]:" ·  · "+r[c])):""}" placeholder="Yazmaya başla, listeden seç"></label>`).join("")}
    ${k[0]==="s"?`<label class="fld"><span>65 maç kuralına takılanlar (oyuncu, virgülle)</span><input class="adm-in" id="ltInel" list="ltPl" value="${esc(Object.keys(r.inelig||{}).join(", "))}" placeholder="oyuncu kimlikleri"></label>`:""}
    <button class="btn-primary" id="ltAdmSave" type="button">Kaydet</button><small class="muted" id="ltAdmMsg"></small>`);
  $("#ltAdmK").onchange=e=>{ S.ltAdmKey=e.target.value; openLTAdmin(); };
  $("#ltAdmSave").onclick=async()=>{
    const out={names:{}, manual:true, at: S.lt.res[k]?.at || serverTimestamp()};
    for(const el of $$("[data-ltr]")){ const v=el.value.trim(); if(!v) continue; const parts=v.split("·").map(x=>x.trim()); const id=parts.at(-1); out[el.dataset.ltr]=id; out.names[el.dataset.ltr]=parts[0]; }
    if($("#ltInel")){ out.inelig={}; for(const x of $("#ltInel").value.split(",").map(s=>s.trim().split("·").pop().trim()).filter(Boolean)) out.inelig[x]=true; }
    try{ await setDoc(doc(S.db,"ltResults",k), out); S.lt.res[k]={...out, at:out.at?.toMillis ? out.at : Timestamp.now()}; $("#ltAdmMsg").textContent="Kaydedildi."; loadLT(); }catch(e){ $("#ltAdmMsg").textContent="Kaydedilemedi."; }
  };
}
document.addEventListener("click", e=>{ const b=e.target.closest("[data-lt]"); if(b){ e.stopPropagation(); allPlayers().catch(()=>{}).then(()=>openLT(b.dataset.lt)); } });

/* ====================================================== gezinme ve yenileme */
// Yeni kazanılan rozeti bir kez kutla (sayılar telefonda saklanır; ilk açılışta sessizce kaydedilir)
function checkNewBadges(){
  if(!S.uid || checkNewBadges.busy || !S.arch?.scores?.games) return;
  const list=badgesOf(S.uid), cur=list.filter(b=>b.n).map(b=>b.id);
  // 1.47.1: görülen rozetler yalnızca eklenir, hiç silinmez. Veri tam yüklenmeden yapılan bir kontrolde eksik görünen rozet
  // (ör. profil bilgisi gelmeden "Kimlik kartı") listeden düşüp her girişte yeniden "Yeni rozet!" diye çıkıyordu.
  const key=lsKey("badges2:"+S.uid); let old=null; try{ old=JSON.parse(localStorage.getItem(key)||"null"); }catch(e){}
  try{ localStorage.setItem(key, JSON.stringify([...new Set([...(old||[]), ...cur])])); }catch(e){}
  if(!lsGet("bIntro1") && !checkNewBadges.intro){ checkNewBadges.intro=true; autoPop(3.5, ()=>!lsGet("bIntro1"), showBadgeIntro); }
  if(!old) return;
  const fresh=list.filter(b=>b.n && !old.includes(b.id)).sort((a,b)=>BTIER[b.tier].p-BTIER[a.tier].p);
  if(!fresh.length) return;
  const b=fresh[0], gain=fresh.reduce((t,x)=>t+BTIER[x.tier].p,0); checkNewBadges.busy=true;
  const el=document.createElement("div"); el.className="badge-pop"; el.setAttribute("role","status");
  el.innerHTML=`<div class="bp-card t-${b.tier}"><div class="bp-ico">${b.ico}</div><b>Yeni rozet!</b><span>${esc(b.name)}</span><em class="bf-lv t-${b.tier}">${BTIER[b.tier].n} · +${BTIER[b.tier].p} rozet puanı</em><small>${esc(b.desc)}</small>${fresh.length>1?`<small>ve ${fresh.length-1} rozet daha · toplam +${gain} puan</small>`:""}</div>`;
  document.body.append(el); confetti?.();
  const close=()=>{ el.classList.add("out"); setTimeout(()=>{ el.remove(); checkNewBadges.busy=false; },350); };
  el.onclick=()=>{ close(); openProf(S.uid,"roz"); }; setTimeout(close, 5200);
}
function showBadgeIntro(){
  lsSet("bIntro1","1");
  const all=badgesOf(S.uid), got=all.filter(b=>b.n), pts=badgePts(all), rank=badgeBoard().findIndex(x=>x.u===S.uid)+1;
  openSheet(`<div class="nudge-d"><div class="lp-ico">🏅</div><h3 id="shTitle">Rozetler yenilendi</h3>
    <p>Artık <b>${BLIST.length} rozet</b> var: tahmin ustalığı, sürpriz ve şans, seriler, zaferler, haftalık ve aylık ödüller, her takım için takım uzmanlığı, yıldız oyuncular için oyuncu uzmanlığı, devamlılık, sosyal ve eğlence.</p>
    <p>Her rozetin bir kademesi var: <span class="bt-chip t-b">Bronz +1</span> <span class="bt-chip t-g">Gümüş +2</span> <span class="bt-chip t-a">Altın +4</span> <span class="bt-chip t-p">Platin +7</span> <span class="bt-chip t-o">Özel +3</span>. Topladığın <b>rozet puanı</b> ana puandan ayrı, Sıralama sekmesindeki <b>Rozet sıralaması</b>nda yarışıyor.</p>
    <p>Şu an <b>${got.length} rozetin</b> ve <b>${pts} rozet puanın</b> var${rank?`; rozet sıralamasında <b>${rank}.</b> sıradasın`:""}.</p>
    <button class="btn primary" id="biGo" type="button" style="width:100%">Rozetlerime bak</button></div>`);
  $("#biGo").onclick=()=>{ closeSheet(); setTimeout(()=>openProf(S.uid,"roz"), 350); };
}
// Canlı akış: çeyrek sonları, son 2 dakikada yakın maç, uzatma ve bitişler (sayfa açıkken biriktirilir)
S.feed = (()=>{ try{ return JSON.parse(sessionStorage.getItem("feed")||"[]"); }catch(e){ return []; } })(); S.feedPrev = {};
function updateFeed(){
  const add=(g,t,k)=>{ const id=g.id+"_"+k; if(S.feed.some(x=>x.id===id)) return; S.feed.unshift({id, t, at:Date.now(), a:g.away.abbr, h:g.home.abbr}); };
  for(const day of [S.today, shiftDay(S.today,-1)]) for(const g of S.days[day]?.games||[]){
    const pv=S.feedPrev[g.id]; S.feedPrev[g.id]={state:g.state, period:g.period};
    if(!pv) continue;   // ilk görüşte geçmişi uydurma
    const sc=`${g.away.abbr} ${g.away.score??0} – ${g.home.score??0} ${g.home.abbr}`;
    if(pv.state==="pre" && g.state==="in") add(g, `Başladı: ${g.away.abbr} @ ${g.home.abbr}`, "start");
    if(g.state==="in" && g.period>pv.period && pv.period>=1) add(g, pv.period<4 ? `${pv.period}. çeyrek bitti: ${sc}` : `Uzatmaya gitti! ${sc}`, "p"+pv.period);
    const clk=/^(\d+):/.exec(g.clock||""); const diff=Math.abs((g.home.score??0)-(g.away.score??0));
    if(g.state==="in" && g.period>=4 && clk && +clk[1]<2 && diff<=5) add(g, `Son 2 dakika, fark ${diff}: ${sc}`, "clutch"+g.period);
    if(pv.state==="in" && g.state==="post") add(g, `Bitti: ${sc}`, "end");
  }
  S.feed=S.feed.filter(x=>Date.now()-x.at<4*36e5).slice(0,20);
  try{ sessionStorage.setItem("feed", JSON.stringify(S.feed)); }catch(e){}
}
function renderFeed(){
  const el=$("#liveFeed"); if(!el) return;
  if(!S.feed.length || S.tab!=="tahmin"){ el.innerHTML=""; return; }
  el.innerHTML=`<div class="feed"><span class="feed-h"><i></i>Canlı</span><div class="feed-s">${S.feed.slice(0,8).map(x=>`<span class="feed-i"><small>${new Date(x.at).toLocaleTimeString(LOC,{timeZone:TZ,hour:"2-digit",minute:"2-digit"})}</small>${esc(x.t)}</span>`).join("")}</div></div>`;
}
function render(){
  if(!S.uid) return;
  if(S.touching){ render.pending=true; return; }
  updateFeed(); renderFeed();
  if(!YE()){ renderBoard(); renderBoardStrip(); renderTicker(); }
  renderBanners();
  renderAlert();
  maybeConfetti(); setTimeout(maybeNightWinner, 900);
  if(!render.bt || Date.now()-render.bt>20e3){ render.bt=Date.now(); setTimeout(checkNewBadges, 1500); }
  const nLive = [S.today, shiftDay(S.today,-1)].reduce((n,d)=>n+(S.days[d]?.games.filter(g=>g.state==="in").length||0),0);
  $("#navLive").classList.toggle("hide", !nLive); $("#navLive").textContent = nLive || "";
  if(S.tab==="tahmin"){ renderDayLabel(); renderStatus(); if(S.sub==="maclar"){ renderDayPlayer(); renderGames(); } else renderDayView(); }
  if(yTab("sonuclar")) renderResults();
  if(yTab("ayrisma")) renderAyrisma();
  if(S.tab==="puan") renderPuan();
  if(S.tab==="uzun") renderUzun();
  if(S.tab==="nba" && !render.nbaAt) { render.nbaAt=1; renderNBA(); }
  if(S.tab==="takim" && !render.tkAt) { render.tkAt=1; renderTakim(); }
  navTeamIcon();
  if(S.tab==="istatistik") renderStats();
  if(BETA.on){ betaRender(); if(BETA.deck) betaDeckPaint(); }
}
function route(){
  const t=(location.hash||"#tahmin").slice(1);
  if(t==="istatistik"){ history.replaceState(null,"","#tahmin"); setTimeout(()=>S.uid && openProf(S.statFor||S.uid,"ist"),50); }
  S.tab=[...(BETA.on?["bugece","profil","rozetler","ayarlar","gece","maclar","lb","takas","canli",...EL_TABS]:[]),"tahmin","sonuclar","ayrisma","puan","uzun","takim","nba"].includes(t)?t:(BETA.on?"bugece":"tahmin");
  if(S.tab!==t && t && !location.hash.startsWith("#tahmin")) try{ history.replaceState(history.state, "", location.pathname+location.search+"#"+S.tab); }catch(e){}
  render.nbaAt=0; render.tkAt=0; S.boardOpen=null;
  $$("[data-view]").forEach(v=>v.classList.toggle("hide", v.id!=="view-"+S.tab));
  $$(".nav a").forEach(a=>a.dataset.tab===S.tab?a.setAttribute("aria-current","page"):a.removeAttribute("aria-current"));
  movePill();
  if(S.tab!=="tahmin"){ $("#pickBar").innerHTML=""; $("#pickBar").classList.remove("show"); }
  render();
}
S.scrollY = {};
window.addEventListener("hashchange", ()=>{ route(); scrollTo({top:S.scrollY[S.tab]||0}); });
addEventListener("scroll", ()=>{ if(S.tab) S.scrollY[S.tab]=scrollY; }, {passive:true});
document.addEventListener("click", e=>{ const a=e.target.closest(".nav a[data-tab]"); if(a && a.dataset.tab===S.tab){ e.preventDefault(); scrollTo({top:0, behavior:"smooth"}); } });
// alt menüde "Takımım" simgesi favori takımın logosu olur
function navTeamIcon(){
  const el=$("#navTeam"); if(!el) return; const fav=S.players?.[S.uid]?.favTeam||"";
  if(el.dataset.t===fav) return; el.dataset.t=fav;
  el.innerHTML = fav ? `<img src="${LOGO_SMALL(fav)}" alt="">` : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3l8 3v6c0 4.5-3.4 8-8 9-4.6-1-8-4.5-8-9V6z"/></svg>`;
}
function movePill(){ if(YE()) return;
  const a=$(`.nav a[data-tab="${S.tab}"]`), pill=$("#navPill"); if(!a||!pill) return;
  const w=Math.min(64, a.offsetWidth-8); pill.style.width=w+"px"; pill.style.transform=`translateX(${a.offsetLeft+(a.offsetWidth-w)/2}px)`;
}
addEventListener("resize", movePill);
// parmak ekrandayken ve dokunuştan hemen sonra yeniden çizme bekletilir
addEventListener("pointerdown", ()=>{ S.touching=true; clearTimeout(S.touchT); S.touchT=setTimeout(()=>{ S.touching=false; if(render.pending){ render.pending=false; render(); } }, 1000); }, {passive:true, capture:true});
const touchEnd=()=>{ clearTimeout(S.touchT); S.touchT=setTimeout(()=>{ S.touching=false; if(render.pending){ render.pending=false; render(); } }, 30); };
addEventListener("pointerup", touchEnd, {passive:true, capture:true}); addEventListener("pointercancel", touchEnd, {passive:true, capture:true});
$("#boardStrip")?.addEventListener("click", ()=>{ S.boardOpen = S.boardOpen===S.tab ? null : S.tab; renderBoardStrip(); });
// Mobilde aşağı kaydırınca üst çubuk ve alt menü saklanır, yukarı kaydırınca (ya da sayfanın sonunda) geri gelir
(()=>{ let last=scrollY, acc=0;
  addEventListener("scroll", ()=>{ const y=scrollY, d=y-last; last=y; acc = (Math.sign(d)===Math.sign(acc)) ? acc+d : d;
    if(Math.abs(acc)<48) return;   // en az ~50 px aynı yöne kaydırınca karar ver
    const atEnd = innerHeight+y >= document.documentElement.scrollHeight-60;
    const hide = acc>0 && y>160 && !atEnd && innerWidth<=760 && $("#sheet").classList.contains("hide");
    acc=0;
    if(hide===document.body.classList.contains("bars-hidden")) return;
    document.body.classList.toggle("bars-hidden", hide);
    document.body.classList.add("bars-moving"); clearTimeout(S.barsT); S.barsT=setTimeout(()=>document.body.classList.remove("bars-moving"), 400); }, {passive:true});
  addEventListener("hashchange", ()=>document.body.classList.remove("bars-hidden"));
})();
async function showDay(){
  S.draft={}; renderDayLabel(); $("#games").innerHTML=skeletonCards(); $("#dayStatus").innerHTML=""; $("#dayPlayer").innerHTML="";
  try{ await loadDay(S.day, {force:true}); }catch(e){ $("#games").innerHTML=`<div class="note">Maçlara şu an ulaşılamıyor. Biraz sonra tekrar dene.</div>`; return; }
  render();
}
$("#dayPrev").onclick=()=>{ S.day=shiftDay(S.day,-1); showDay(); };
$("#dayNext").onclick=()=>{ S.day=shiftDay(S.day,1); showDay(); };

// 1.30.4: arşiv dosyalarını (games/scores/players.json) en fazla 5 dakikada bir yeniden indirir; Firebase okuması yok
async function refreshArch(){
  if(Date.now()-(S.archAt||0) < 5*60e3) return false; S.archAt=Date.now();
  const get = n => getJSON(DATA+n+"?t="+Date.now(), 6000).catch(()=>null);
  const [g,p,s] = await Promise.all([get("games.json"), get("players.json"), get("scores.json")]);
  if(g) S.arch.games=g; if(p) S.pstats=p.p||{};
  if(s){ S.archRaw={days:{},games:{},totals:{},weeks:{},...s}; S.arch.scores=S.archRaw; applyLeague(); }
  return !!(g||s);
}
async function loadArchive(){
  // Önce sitenin kendi kopyası (aynı sunucu, telefonda ek bağlantı kurulmaz); gelmezse GitHub'daki ham dosya
  const raw = (() => { const h=location.hostname; if(!h.endsWith(".github.io")) return "";
    const owner=h.split(".")[0], seg=location.pathname.split("/").filter(Boolean)[0];
    return `https://raw.githubusercontent.com/${owner}/${seg && !seg.includes(".")?seg:h}/main/${DATA}`; })();
  const get = async n => { try{ return await getJSON(DATA+n+"?t="+Date.now(), 6000); }catch(e){ return raw ? getJSON(raw+n+"?t="+Date.now(), 6000).catch(()=>null) : null; } };
  const [g,p,s] = await Promise.all([get("games.json"), get("players.json"), get("scores.json")]);
  if(g) S.arch.games=g; if(p) S.pstats=p.p||{}; if(s) S.arch.scores={days:{},games:{},totals:{},weeks:{},...s};
  S.archRaw = S.arch.scores; S.archAt = Date.now();
  await loadLeague();
}
// Lig: yönetim panelinden sıfırlanınca yalnızca başlangıç gecesinden sonraki geceler sayılır.
// Deneme haftası (league/settings.trial = {end, name}): bitiş gecesinden sonraki gün (TR 08.00) lig kendiliğinden sıfırlanır;
// yönetici siteyi ilk açtığında deneme tablosu "Geçmiş ligler"e kaydedilir. scripts/sync.py da aynı günü kullanır.
const baseStart = () => [S.cfg?.seasonStart||"", S.league?.start||""].sort().pop();
const trialOf = () => { const t=S.league?.trial; return t?.end && !t.done && t.end>=baseStart() ? t : null; };
const trialActive = () => { const t=trialOf(); return !!t && espnToday()<=t.end; };
const trialOver = () => { const t=trialOf(); return !!t && espnToday()>t.end; };
const leagueStart = () => { if(S.lsRange) return S.lsRange[0]; const t=trialOf(); return t && espnToday()>t.end ? shiftDay(t.end,1) : baseStart(); };
const leagueEnd = () => S.lsRange ? S.lsRange[1] : "99999999";
// uzun vade turları: yalnızca lig başladıktan sonra kilitlenen turlar sayılır (başlangıç gecesi TR 15.00)
const dayMs = d => Date.UTC(+d.slice(0,4), +d.slice(4,6)-1, +d.slice(6,8), 12);
const ltInLeague = k => { const l=ltLock(k), en=leagueEnd(); return l >= dayMs(leagueStart()) && (en==="99999999" || l < dayMs(shiftDay(en,1))); };
const inLeague = d => d >= leagueStart() && d <= leagueEnd();
async function loadLeague(){
  try{ const r=await getDoc(doc(S.db,"league","settings")); S.league = r.exists() ? r.data() : {}; }catch(e){ S.league = S.league || {}; }
  try{ const n=await getDoc(doc(S.db,"league","notice")); S.notice = n.exists() ? n.data() : null; }catch(e){}
  applyLeague();
}
function applyLeague(){
  const raw=S.archRaw||S.arch.scores, st=leagueStart(), en=leagueEnd(), ok=d=>d>=st && d<=en;
  const days=Object.fromEntries(Object.entries(raw.days||{}).filter(([d])=>ok(d)));
  const games=Object.fromEntries(Object.entries(raw.games||{}).filter(([gid])=>ok(S.arch.games[gid]?.day||"")));
  const series=Object.fromEntries(Object.entries(raw.series||{}).filter(([,x])=>ok(x.day||"")));
  // haftaları lig gecelerinden yeniden hesapla
  const weeks={};
  for(const [d,row] of Object.entries(days)) for(const [u,v] of Object.entries(row)){ const w=weekKey(d); (weeks[w] ||= {}); weeks[w][u]=(weeks[w][u]||0)+(v.tot ?? (v.pts+(v.sr||0))); }
  S.arch.scores={...raw, days, games, series, weeks};
  honors.k=null;
}
async function refresh(){
  // gün döndüyse (sabah 08.00) "bugün"ü ilerlet; kullanıcı bugündeyse onu da taşı
  const nt=espnToday(); if(nt!==S.today){ if(S.day===S.today) S.day=nt; S.today=nt; renderDayLabel?.(); applyLeague(); maybeLeaguePop(); }
  const jobs=[loadDay(S.today,{force:true})];
  if(yTab("sonuclar") && S.rday && S.rday!==S.today) jobs.push(loadDay(S.rday,{force:true}));
  if(S.day!==S.today) jobs.push(loadDay(S.day,{force:true}));
  // dün henüz arşive (tüm oyuncular için) girmediyse canlı hesap için yükle
  const yd=shiftDay(S.today,-1), archYd=S.arch.scores.days?.[yd];
  if(!archYd || S.order.some(u=>!archYd[u])) jobs.push(loadDay(yd).catch(()=>null));
  await Promise.allSettled(jobs);
  render(); schedule();
}
function schedule(){
  clearTimeout(S.timer);
  const live = Object.values(S.days).some(D=>D.games.some(g=>g.state==="in"));
  S.timer=setTimeout(refresh, document.hidden?10*60e3: live?30e3: 3*60e3);
}
document.addEventListener("visibilitychange", ()=>{ if(!document.hidden && S.uid) refresh(); });
new IntersectionObserver(([e])=>{ S.pbShow = !e.isIntersecting && e.boundingClientRect.top<0; $("#pickBar")?.classList.toggle("show", S.pbShow && !!$("#pickBar").innerHTML); },{rootMargin:"-60px 0px 0px 0px"}).observe($("#dayStatus"));
new IntersectionObserver(([e])=>{ const on=!e.isIntersecting && !!$("#mini").innerHTML; $("#mini").classList.toggle("show",on); $(".topbar").classList.toggle("scrolled",on); },{rootMargin:"-52px 0px 0px 0px"}).observe($("#board"));

/* ====================================================== ad kuralı */
// Ad büyük harfle başlar, küfür/argo/hakaret içermez. Firebase kuralları da en bariz olanları ayrıca engeller.
const LEET={"0":"o","1":"i","2":"z","3":"e","4":"a","5":"s","6":"g","7":"t","8":"b","9":"g","@":"a","$":"s","!":"i","|":"i","€":"e"};
const foldName = s => s.toLocaleLowerCase("tr").replace(/[0-9@$!|€]/g, c=>LEET[c]).normalize("NFD").replace(/[̀-ͯ]/g,"").replace(/ı/g,"i");
const squeeze = s => s.replace(/(.)\1+/g, "$1");
// birleşik yazımda (boşluk/nokta atlatmaları dahil) aranan kökler
const BAD_SUB = ["orospu","orosbu","oruspu","siktir","sikerim","sikeyim","sikiyim","sikik","sikis","sikici","sikko","sokuk",
  "yarrak","yarak","yarag","dalyarak","tasak","tasag","aminak","aminako","amcik","amcig","amck","ibne","ipne","kahpe","kaltak",
  "pezevenk","gavat","yavsak","yavsag","serefsiz","surtuk","fahise","kevase","gerizekali","dangalak","angut","godos","kancik","gotveren",
  "gotlek","gotunu","ananisik","anasini","avradini","bacini","pic kurusu","haysiyetsiz","oglanci",
  "fuck","shit","bitch","cunt","asshole","bastard","whore","slut","nigger","nigga","faggot","retard","pussy","motherf","wanker",
  "dildo","penis","vagina","porn","hitler"].map(x=>squeeze(x.replace(/ /g,"")));
// yalnızca tek başına kelime olarak yasak olanlar (başka adların içinde geçebildikleri için)
const BAD_WORD = new Set(["amk","aq","amq","mk","oc","pic","got","sik","sg","mal","salak","aptal","pust","lan","ulan","ananı","anani","dick","cock","fag","ass","fck","sex","seks","kro","pezo","fuk","nazi","amina","sikim"].map(x=>squeeze(foldName(x))));
function nameProblem(name){
  if(!name) return "Adını yaz.";
  if(name.length > 40) return "Ad en fazla 40 karakter olabilir.";
  if(!/^\p{Lu}/u.test(name)) return "Ad büyük harfle başlamalı (ör. Andaç).";
  if(!/^\p{Lu}[\p{L}\p{N} .'\-]*$/u.test(name)) return "Adda yalnızca harf, rakam, boşluk ve . - ' olabilir.";
  const f = foldName(name), joined = squeeze(f.replace(/[^a-z]/g,"")), words = f.split(/[^a-z]+/).filter(Boolean).map(squeeze);
  if(BAD_SUB.some(x=>joined.includes(x)) || words.some(w=>BAD_WORD.has(w))) return "Bu ad uygun değil. Küfür, argo ya da hakaret içermeyen bir ad seç.";
  return null;
}

// Takım adı (ör. "Kyle Korver Sevenler Derneği"): ad kuralından daha sıkı kontrol.
// Harf oyunları (s.i.k, 4m1n4, siiiktir), tek harflere bölme ve birleşik yazım ayrı ayrı denenir.
const CLUB_BAD_WORD = new Set(["amk","aq","amq","mk","oc","pic","got","sik","sg","mal","salak","aptal","pust","lan","ulan","anani","dick","cock","fag","ass","fck","sex","seks","kro","pezo","fuk","nazi","amina","sikim","sikem","sokam","dalyak","gerzek","embesil","moron","hiyar","oglan","kodum","kodumun","kudur","ebeni","bok","boktan","sic","sicmak","osur","idiot","stupid","loser","porno","meme","gay","lez","travesti","terorist","pkk","isid","isis"].map(x=>squeeze(foldName(x))));
const CLUB_BAD_SUB = [...BAD_SUB, ...["gerizekal","dangalak","yavsak","pezeven","ananin","anan","bacin","avrad","ebeni","sikis","sikti","sikey","sikec","sikin","amina","amcik","yarra","yarag","tasak","daşşak","dassak","godo","kaltak","fahis","orosp","oruspu","ibnel","puşt","pust","kevas","kahpe","sürtük","surtuk","şerefsiz","namussuz","haysiyetsiz","pislik","aşağılık","asagilik","motherfuck","dumbass","jackass","bullshit","fucker","shithead","nigg","kike","chink","retard","dalyak","kodumun","ananiz","sikmis","siksin","sokay","sokar","yalak","yalaka","gotver","gotun","osuruk"].map(x=>squeeze(foldName(x).replace(/[^a-z]/g,"")))];
// kısa kökler ek almış halde de yakalanır: "Mallar", "Götler", "Piçler"
const CLUB_STEM = /^(mal|got|sik|pic|oc|bok|pust|amk|aq|lan|gay|lez|sic|osur|salak|aptal|gerzek|hiyar|moron|idiot)(lar|ler|lari|leri|larin|lerin|cu|ci|cuk|cik|cular|ciler|culer|cilar|lik|luk|um|im|umuz|imiz)?$/;
function clubProblem(t){
  if(!t) return null;
  if(t.length < 3) return "Takım adı en az 3 karakter olmalı.";
  if(t.length > 40) return "Takım adı en fazla 40 karakter olabilir.";
  if(!/^[\p{L}\p{N}][\p{L}\p{N} .'&!\-]*$/u.test(t)) return "Takım adında yalnızca harf, rakam, boşluk ve . - ' & ! olabilir.";
  if(/(.)\1{3,}/u.test(t)) return "Aynı harfi art arda bu kadar çok yazma.";
  const f = foldName(t), joined = squeeze(f.replace(/[^a-z]/g,""));
  const words = f.split(/[^a-z]+/).filter(Boolean).map(squeeze);
  // tek harflere bölünmüş yazımı birleştir: "s i k" -> "sik"
  const glued = f.split(/[^a-z]+/).filter(Boolean).reduce((a,w)=>{ if(w.length===1 && a.length && a[a.length-1].one) a[a.length-1].w+=w; else a.push({w, one:w.length===1}); return a; }, []).map(x=>squeeze(x.w));
  const raw = f.split(/[^a-z]+/).filter(Boolean);
  const bad = raw.some(w=>CLUB_STEM.test(w)) || CLUB_BAD_SUB.some(x=>x.length>=4 && joined.includes(x)) || [...words, ...glued].some(w=>CLUB_BAD_WORD.has(w) || BAD_WORD.has(w) || CLUB_STEM.test(w) || CLUB_BAD_SUB.some(x=>x.length<4 && w===x))
    || textProblem(t) || bioProblem(t);
  return bad ? "Bu takım adı uygun değil. Küfür, argo ya da hakaret içermeyen bir ad seç." : null;
}

/* ====================================================== güvenlik sorusu */
// Herkes bir takım ve bir basketbolcu seçer. Cevap tuzlu SHA-256 olarak saklanır (recovery/{uid});
// "Şifremi unuttum" isteğini GitHub'daki görev birkaç dakikada bir işler.
let ALLP=null;
async function allPlayers(){ if(!ALLP){ ALLP = await getJSON(DATA+"allplayers.json"); if(IS_EL){ for(const p of ALLP.players||[]) if(p.img) EL_IMGS[p.id]=p.img; for(const t of ALLP.teams||[]) if(EL_NICK[t.a]) t.n=EL_NICK[t.a]; } } return ALLP; }
const hex = buf => [...new Uint8Array(buf)].map(x=>x.toString(16).padStart(2,"0")).join("");
const randHex = n => hex(crypto.getRandomValues(new Uint8Array(n)));
const sha256hex = async s => hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s)));
async function saveRecovery(uid, v){
  const salt = randHex(16), h = await sha256hex(`${salt}${v.team}:${v.playerId}`);
  await setDoc(doc(S.db,"recovery",uid), {salt, h, setAt:serverTimestamp()});
}
function secPicker(box, setup){
  const st = {team:"", pid:""};
  box.innerHTML = `${setup?`<div class="sec-tip">🔒 Favori takımını ya da sevdiğin oyuncuyu <b>seçme</b>, arkadaşların kolayca tahmin eder. Seninle hiç alakası olmayan ama aklında kalacak bir takım ve bir oyuncu seç (ör. hiç izlemediğin bir takım, bir yedek oyuncu).</div>`:""}
    <label class="fld"><span>Gizli takımın</span><select class="sec-team"><option value="">Yükleniyor…</option></select></label>
    <label class="fld"><span>Gizli oyuncun</span><input class="sec-pl" autocomplete="off" placeholder="Ara: oyuncunun adı"></label>
    <div class="sec-res"></div>`;
  const sel = box.querySelector(".sec-team"), inp = box.querySelector(".sec-pl"), res = box.querySelector(".sec-res");
  allPlayers().then(d => {
    sel.innerHTML = `<option value="">Takım seç</option>` + d.teams.map(t=>`<option value="${esc(t.a)}">${esc(t.n)}</option>`).join("");
  }).catch(() => { sel.innerHTML = `<option value="">Liste yüklenemedi, sayfayı yenile</option>`; });
  sel.onchange = () => { st.team = sel.value; };
  inp.oninput = async () => {
    st.pid = ""; inp.classList.remove("chosen");
    const q = slug(inp.value);
    if(q.length < 2){ res.innerHTML = ""; return; }
    const d = await allPlayers().catch(()=>null); if(!d) return;
    const hits = d.players.filter(p=>slug(p.n).includes(q)).slice(0,8);
    res.innerHTML = hits.length ? hits.map(p=>`<button type="button" data-id="${esc(p.id)}" data-n="${esc(p.n)}"><img src="${LOGO_SMALL(p.t)}" alt="">${esc(p.n)}<small>${esc(p.t)}</small></button>`).join("")
      : `<p class="muted">Bulunamadı.</p>`;
  };
  res.onclick = e => {
    const b = e.target.closest("button"); if(!b) return;
    st.pid = b.dataset.id; inp.value = b.dataset.n; inp.classList.add("chosen"); res.innerHTML = "";
  };
  return { value: () => (st.team && st.pid) ? {team:st.team, playerId:st.pid} : null, focus: () => sel.focus() };
}
function openRecoverySheet(required){
  openSheet(`<h3 id="shTitle">Güvenlik sorusu</h3>
    <p class="muted">${required?"Şifreni unutursan sıfırlayabilmen için bir kez seçmen gerekiyor.":"Yeni cevabın eskisinin yerine geçer."} Seçtiğin takım ve oyuncuyu kimseye söyleme.</p>
    <div id="recBox"></div><p class="err" id="recErr"></p><button class="btn-primary" id="recSave" type="button">Kaydet</button>`);
  S.sheetLocked = required; $("#shClose").classList.toggle("hide", required);
  const pk = secPicker($("#recBox"), true);
  $("#recSave").onclick = async () => {
    const v = pk.value(); if(!v){ $("#recErr").textContent = "Takımı seç ve listeden bir oyuncuya dokun."; return; }
    $("#recSave").disabled = true;
    try{ await saveRecovery(S.uid, v); S.sheetLocked=false; $("#shClose").classList.remove("hide"); closeSheet(); toast("Güvenlik sorusu kaydedildi."); }
    catch(e){ $("#recErr").textContent = "Kaydedilemedi, tekrar dene."; $("#recSave").disabled = false; }
  };
}
async function checkRecovery(){
  if(S.joinP) await S.joinP.catch(()=>{});
  try{ const r = await getDoc(doc(S.db,"recovery",S.uid)); if(!r.exists()) openRecoverySheet(true); }catch(e){}
}

/* ====================================================== giriş */
// Şifre kutucukları: gerçek input görünmez şekilde 6 kutunun üstünde durur (şifre yöneticileri de çalışır)
function pinBoxes(inp, onFull){
  if(inp.closest(".pinb")) return inp._paint;
  const w=document.createElement("div"); w.className="pinb"; inp.parentNode.insertBefore(w, inp); w.appendChild(inp);
  const cells=document.createElement("div"); cells.className="pinb-cells"; cells.setAttribute("aria-hidden","true"); cells.innerHTML="<i></i>".repeat(6); w.appendChild(cells);
  const paint=()=>{ const v=inp.value.replace(/\D/g,"").slice(0,6); if(v!==inp.value) inp.value=v; const n=v.length, f=document.activeElement===inp;
    [...cells.children].forEach((c,i)=>{ c.className = i<n ? "on" : (i===n && f ? "cur" : ""); c.textContent = i<n ? (inp.dataset.show ? v[i] : "●") : ""; }); };
  inp.addEventListener("input", ()=>{ paint(); if(inp.value.length===6 && onFull) onFull(); });
  inp.addEventListener("focus", paint); inp.addEventListener("blur", paint);
  inp._paint=paint; paint(); return paint;
}
const WEAK_PINS = new Set(["123456","654321","012345","543210","123123","121212","112233","098765","987654","456789","147258","159753"]);
const weakPin = p => /^(\d)\1{5}$/.test(p) || /^(\d\d)\1\1$/.test(p) || /^(\d{3})\1$/.test(p) || WEAK_PINS.has(p);
const nameTaken = n => S.order.some(u=>slug(pname(u))===slug(n));

let authMode="login", authSec=null, resetM="mail";
S.lgUser = null;
function paintLgPick(){
  const box=$("#lgPick"); if(!box) return;
  const show = authMode!=="join" && !S.lgUser && S.order.length && !S.lgType;
  box.classList.toggle("hide", !show);
  $("#fName").classList.toggle("hide", !(authMode!=="join" && !S.lgUser && (S.lgType || !S.order.length)));
  $("#authH").classList.toggle("hide", !show);
  if(show) box.innerHTML = S.order.map(u=>`<button type="button" class="lg-card" data-lgu="${u}" style="--pc:${col(u)}">${avatar(u,"lg")}<b>${esc(pname(u))}</b></button>`).join("")
    + `<button type="button" class="lg-card lg-other" data-lgu=""><span class="av lg">+</span><b>Adımı yazayım</b></button>`;
  const who=$("#lgWho");
  who.classList.toggle("hide", !S.lgUser);
  if(S.lgUser) who.innerHTML = `${avatar(S.lgUser,"lg")}<span><small>${authMode==="reset"?"Şifresi sıfırlanacak oyuncu":"Giriş yapan"}</small><b>${esc(pname(S.lgUser))}</b></span><button type="button" class="linkish" id="lgChange">Değiştir</button>`;
}
$("#lgPick").addEventListener("click", e=>{ const b=e.target.closest("[data-lgu]"); if(!b) return;
  if(!b.dataset.lgu){ S.lgType=true; paintLgPick(); $("#inName").focus(); return; }
  S.lgUser=b.dataset.lgu; $("#inName").value=pname(S.lgUser); paintLgPick(); $("#authErr").textContent="";
  if(authMode==="login") setTimeout(()=>$("#inPin").focus(), 50); });
$("#lgWho").addEventListener("click", e=>{ if(e.target.closest("#lgChange")){ S.lgUser=null; S.lgType=false; $("#inName").value=""; $("#inPin").value=""; $("#inPin")._paint?.(); paintLgPick(); } });

function setAuthMode(m){
  if(m==="join"){ authMode="join"; $$("#authMode .chip").forEach(x=>x.setAttribute("aria-pressed", x.dataset.v==="join")); $("#authForm").classList.add("hide"); $("#joinBox").classList.remove("hide"); paintJoin(); return; }
  $("#joinBox").classList.add("hide"); $("#authForm").classList.remove("hide");
  authMode=m;
  $$("#authMode .chip").forEach(x=>x.setAttribute("aria-pressed", x.dataset.v==="login"));
  const rs = m==="reset";
  $("#rsMethod").classList.toggle("hide", !rs);
  $$("#rsMethod [data-rm]").forEach(b=>b.setAttribute("aria-pressed", b.dataset.rm===resetM));
  $("#fSec").classList.toggle("hide", !(rs && resetM==="sec"));
  $("#rsMail").classList.toggle("hide", !(rs && resetM==="mail"));
  if(rs && resetM==="sec" && !authSec) authSec = secPicker($("#secPick"));
  if(rs && resetM==="mail") paintRsMail();
  const needPin = !rs || resetM==="sec" || S.rsSent;
  $("#fPin").classList.toggle("hide", !needPin);
  $("#authBtn").classList.toggle("hide", rs && resetM==="mail" && !S.rsSent);
  $("#pinLbl").textContent = rs ? "Yeni şifre (6 hane)" : "Şifre (6 hane)";
  $("#inPin").autocomplete = rs ? "new-password" : "current-password";
  $("#authBtn").textContent = rs ? "Şifremi sıfırla" : "Giriş yap";
  $("#forgotBtn").textContent = rs ? "Girişe dön" : "Şifremi unuttum";
  $("#authH").textContent = rs ? "Kimin şifresi?" : "Kimsin?";
  $("#authErr").textContent="";
  paintLgPick();
}
$("#authMode").addEventListener("click", e=>{ const c=e.target.closest(".chip"); if(c) setAuthMode(c.dataset.v); });
$("#forgotBtn").onclick = () => { S.rsSent=null; setAuthMode(authMode==="reset" ? "login" : "reset"); };
$("#rsMethod").addEventListener("click", e=>{ const b=e.target.closest("[data-rm]"); if(b){ resetM=b.dataset.rm; setAuthMode("reset"); } });
$("#howBtn").onclick = () => openHow();
$("#authLang").textContent = LANG==="en" ? "Türkçe" : "English"; $("#authLang").onclick = () => setLang(LANG==="en"?"tr":"en");
pinBoxes($("#inPin"), () => { if(authMode==="login" && $("#inName").value.trim()) $("#authForm").requestSubmit(); });

// Mail ile sıfırlama: 1) ad -> mailReset/{id}; görev onaylı adrese kod yollar  2) kod + yeni şifre -> resets/{id}
function paintRsMail(){
  const box=$("#rsMail");
  if(!S.rsSent){ box.innerHTML = `<p class="muted" style="margin:10px 0 0">Profilinde onayladığın mail adresine 6 haneli bir kod gönderilir. Kod 3 saat geçerli.</p>
      <button class="btn-primary" id="rsSend" type="button">Kod gönder</button><p class="muted" id="rsMsg" style="margin:8px 0 0"></p>`;
    $("#rsSend").onclick = sendResetCode; return; }
  box.innerHTML = `<div class="reset-box ok" style="margin-top:12px"><b>Kod gönderildi</b><p>${esc(S.rsSent.m||"Mail adresine")} adresine bakmayı unutma; gereksiz klasörüne de düşebilir.</p></div>
    <div class="fld"><span>Maildeki kod</span><input id="rsCode" inputmode="numeric" maxlength="6" autocomplete="one-time-code" data-show="1" aria-label="Maildeki kod"></div>
    <button class="linkish" id="rsAgain" type="button">Kod gelmedi, tekrar gönder</button>`;
  pinBoxes($("#rsCode"), ()=>$("#inPin").focus());
  $("#rsAgain").onclick = () => { S.rsSent=null; setAuthMode("reset"); };
}
async function sendResetCode(){
  const name=$("#inName").value.trim(), msg=$("#rsMsg");
  if(!slug(name)){ $("#authErr").textContent="Önce kim olduğunu seç."; return; }
  const id=randHex(12); $("#rsSend").disabled=true; msg.textContent="İstek gönderiliyor…";
  try{ await setDoc(doc(S.db,"mailReset",id), {name, at:serverTimestamp()}); }
  catch(e){ msg.textContent="İstek gönderilemedi, tekrar dene."; $("#rsSend").disabled=false; return; }
  msg.innerHTML=`<span class="spin sm"></span> Kod hazırlanıyor, genelde 1 dakika sürer…`;
  const t0=Date.now();
  const poll=async()=>{
    try{ const r=await getDoc(doc(S.db,"resetStatus",id)); if(r.exists()){ const d=r.data();
      if(d.state==="sent"){ S.rsSent={id, m:d.m, name}; setAuthMode("reset"); return; }
      msg.textContent = {nomail:"Bu hesapta onaylı bir mail adresi yok. Güvenlik sorusuyla sıfırlayabilirsin.", nouser:"Bu adla bir oyuncu bulunamadı.", wait:"Az önce kod gönderildi; 2 dakika sonra tekrar dene.", locked:"Çok fazla yanlış deneme oldu. 1 saat sonra tekrar dene."}[d.state] || "İstek işlenemedi, tekrar dene.";
      if(d.state==="nomail"){ resetM="sec"; setTimeout(()=>setAuthMode("reset"), 2500); }
      $("#rsSend") && ($("#rsSend").disabled=false); return; } }catch(e){}
    if(Date.now()-t0 > 6*6e4){ msg.textContent="Kod hâlâ hazırlanıyor. Biraz sonra tekrar dene."; $("#rsSend").disabled=false; return; }
    setTimeout(poll, 5000);
  };
  setTimeout(poll, 4000);
}
const AUTH_ERR = {
  "auth/invalid-credential":"Şifre yanlış.", "auth/wrong-password":"Şifre yanlış.", "auth/user-not-found":"Bu adla oyuncu yok. Yeni oyuncu sekmesinden katıl.",
  "auth/email-already-in-use":"Bu ad alınmış. Giriş sekmesinden gir ya da başka bir ad seç.", "auth/too-many-requests":"Çok fazla yanlış deneme oldu. Birkaç dakika bekle ya da şifreni sıfırla.",
  "auth/network-request-failed":"İnternet bağlantısı yok gibi görünüyor."
};
$("#authForm").addEventListener("submit", async e=>{
  e.preventDefault();
  if($("#authBtn").disabled) return;
  const name=$("#inName").value.trim(), pin=$("#inPin").value.trim();
  const err=t=>{$("#authErr").textContent=t;};
  if(!slug(name)) return err("Önce kim olduğunu seç ya da adını yaz.");
  if(!/^\d{6}$/.test(pin)) return err(authMode==="reset" ? "Yeni şifre 6 rakam olmalı." : "Şifre 6 rakam olmalı.");
  const email=`${slug(name)}@${S.cfg.authEmailDomain}`;
  $("#authBtn").disabled=true; err("");
  try{
    if(authMode==="login"){
      await signInWithEmailAndPassword(S.auth, email, pin);
      const u=S.order.find(x=>slug(pname(x))===slug(name)); if(u) lsSet("lastUser", u);
    } else {
      const id = randHex(12); let data;
      if(resetM==="mail"){ const code=($("#rsCode")?.value||"").trim(); if(!/^\d{6}$/.test(code)){ $("#authBtn").disabled=false; return err("Maildeki 6 haneli kodu yaz."); }
        if(weakPin(pin)){ $("#authBtn").disabled=false; return err("Bu şifre çok kolay tahmin edilir; başka bir şifre seç."); }
        data={name, code, pin, at:serverTimestamp()}; }
      else { const sec=authSec?.value(); if(!sec){ $("#authBtn").disabled=false; return err("Takımı seç ve listeden bir oyuncuya dokun."); }
        if(weakPin(pin)){ $("#authBtn").disabled=false; return err("Bu şifre çok kolay tahmin edilir; başka bir şifre seç."); }
        data={name, team:sec.team, playerId:sec.playerId, pin, at:serverTimestamp()}; }
      await setDoc(doc(S.db,"resets",id), data);
      lsSet("resetReq", JSON.stringify({id, name, t:Date.now()}));
      S.rsSent=null; showResetWait();
    }
  }catch(x){ err((!S.lgUser && x.code==="auth/invalid-credential") ? "Ad ya da şifre yanlış." : AUTH_ERR[x.code]||(authMode==="reset"?"İstek gönderilemedi, tekrar dene.":"Giriş yapılamadı, tekrar dene.")); if(authMode==="login"){ $("#inPin").value=""; $("#inPin")._paint(); } }
  $("#authBtn").disabled=false;
});

/* ---------- yeni oyuncu: adım adım kayıt (1 ad, 2 şifre, 3 güvenlik sorusu; katıldıktan sonra 4 takım ve avatar, 5 mail) */
S.jw = {step:1, name:"", pin:"", inv:Q.get("davet")||"", ref:Q.get("ref")||""};
const JSTEPS = ["Gerçek adın","Şifren","Güvenlik sorusu","Takım ve avatar","Mail adresin"];
const stepBar = n => `<div class="jw-bar">${JSTEPS.map((t,i)=>`<i class="${i<n?"on":""}"></i>`).join("")}</div><div class="jw-step">Adım ${n}/5 · ${JSTEPS[n-1]}</div>`;
function paintJoin(){
  const box=$("#joinBox"), j=S.jw;
  if(j.step===1){
    box.innerHTML = stepBar(1) + `<label class="fld"><span>Gerçek adın</span><input id="jwName" maxlength="40" autocomplete="username" autocapitalize="words" placeholder="Ör. Andaç" value="${esc(j.name)}"></label>
      <small class="hint" id="jwNameHint">Arkadaşlarının seni tanıyacağı gerçek adın; giriş yaparken de bunu yazacaksın. Takma ad değil: takımına birazdan ayrı bir isim vereceksin. Aynı adda biri varsa soyadının baş harfini ekle (ör. Ali K.).</small>
      ${j.inv ? "" : `<label class="fld"><span>Davet kodu</span><input id="jwInv" autocomplete="off" maxlength="40" placeholder="Seni davet edenden al" value="${esc(j.inv)}"></label>`}
      <p class="err" id="jwErr"></p><button class="btn-primary" id="jwNext" type="button">İleri</button>`;
    const inp=$("#jwName"), hint=$("#jwNameHint");
    inp.addEventListener("input", ()=>{ const v=inp.value; if(v && v[0]!==v[0].toLocaleUpperCase("tr")){ const p=inp.selectionStart; inp.value=v[0].toLocaleUpperCase("tr")+v.slice(1); inp.setSelectionRange(p,p); } });
    const check=()=>{ const v=inp.value.trim(); const p = !v ? null : nameProblem(v) || (nameTaken(v) ? "Bu ad alınmış. Sen isen Giriş sekmesinden gir; değilsen soyadının baş harfini ekle (ör. Ali K.)." : null);
      hint.textContent = p || (v ? "✓ Bu ad uygun." : "Arkadaşlarının seni tanıyacağı gerçek adın; giriş yaparken de bunu yazacaksın. Takma ad değil: takımına birazdan ayrı bir isim vereceksin."); hint.className = "hint "+(p?"bad":v?"good":""); return p; };
    inp.oninput=check; check(); setTimeout(()=>inp.focus(),50);
    $("#jwNext").onclick=()=>{ const v=inp.value.trim(); const p=nameProblem(v) || (nameTaken(v)?"Bu ad alınmış.":null); if(p) return $("#jwErr").textContent=p;
      const inv=j.inv || $("#jwInv")?.value.trim(); if(!inv) return $("#jwErr").textContent="Davet kodunu gir.";
      j.name=v; j.inv=inv; j.step=2; paintJoin(); };
    inp.onkeydown=e=>{ if(e.key==="Enter") $("#jwNext").click(); };
  }
  if(j.step===2){
    box.innerHTML = stepBar(2) + `<div class="fld"><span>6 haneli şifre</span><input id="jwPin" type="password" inputmode="numeric" maxlength="6" autocomplete="new-password" aria-label="Şifre"></div>
      <div class="fld"><span>Şifreyi tekrar yaz</span><input id="jwPin2" type="password" inputmode="numeric" maxlength="6" autocomplete="new-password" aria-label="Şifre tekrar"></div>
      <small class="hint" id="jwPinHint">Doğum yılı, 123456 ya da 111111 gibi kolay şifreler seçme.</small>
      <p class="err" id="jwErr"></p><div class="jw-nav"><button class="btn" id="jwBack" type="button">Geri</button><button class="btn-primary" id="jwNext" type="button">İleri</button></div>`;
    const a=$("#jwPin"), b=$("#jwPin2"), hint=$("#jwPinHint");
    const check=()=>{ const p=a.value, q=b.value; let t="Doğum yılı, 123456 ya da 111111 gibi kolay şifreler seçme.", c="";
      if(p.length===6 && weakPin(p)){ t="Bu şifre çok kolay tahmin edilir; başka bir şifre seç."; c="bad"; }
      else if(q.length===6 && p!==q){ t="İki şifre aynı değil."; c="bad"; }
      else if(p.length===6 && p===q){ t="✓ Şifreler aynı."; c="good"; }
      hint.textContent=t; hint.className="hint "+c; };
    pinBoxes(a, ()=>{ check(); b.focus(); }); pinBoxes(b, check); a.addEventListener("input",check); b.addEventListener("input",check);
    setTimeout(()=>a.focus(),50);
    $("#jwBack").onclick=()=>{ j.step=1; paintJoin(); };
    $("#jwNext").onclick=()=>{ const p=a.value; if(!/^\d{6}$/.test(p)) return $("#jwErr").textContent="Şifre 6 rakam olmalı.";
      if(weakPin(p)) return $("#jwErr").textContent="Bu şifre çok kolay tahmin edilir; başka bir şifre seç.";
      if(p!==b.value) return $("#jwErr").textContent="İki şifre aynı değil.";
      j.pin=p; j.step=3; paintJoin(); };
  }
  if(j.step===3){
    box.innerHTML = stepBar(3) + `<p class="muted" style="margin:8px 0 0">Şifreni unutursan bu takım ve oyuncuyla sıfırlarsın. Kimseye söyleme.</p><div id="jwSec"></div>
      <p class="err" id="jwErr"></p><div class="jw-nav"><button class="btn" id="jwBack" type="button">Geri</button><button class="btn-primary" id="jwNext" type="button">Oyuna katıl</button></div>`;
    const pk=secPicker($("#jwSec"), true);
    $("#jwBack").onclick=()=>{ j.step=2; paintJoin(); };
    $("#jwNext").onclick=async()=>{ const sec=pk.value(); if(!sec) return $("#jwErr").textContent="Takımı seç ve listeden bir oyuncuya dokun.";
      const btn=$("#jwNext"); btn.disabled=true; btn.textContent="Katılıyorsun…"; $("#jwErr").textContent="";
      S.onboard = true;
      try{
        S.joinP = (async()=>{
          const cred=await createUserWithEmailAndPassword(S.auth, `${slug(j.name)}@${S.cfg.authEmailDomain}`, j.pin);
          try{
            const bt=writeBatch(S.db);
            bt.set(doc(S.db,"joins",cred.user.uid),{invite:j.inv});
            const pd={name:j.name, joined:serverTimestamp()}; if(j.ref && S.players[j.ref]) pd.ref=j.ref;
            bt.set(doc(S.db,"players",cred.user.uid),pd);
            await bt.commit();
          }catch(x){ await cred.user.delete().catch(()=>{}); throw {code:"invite"}; }
          await saveRecovery(cred.user.uid, sec).catch(()=>{});
          lsSet("lastUser", cred.user.uid);
        })();
        await S.joinP;
      }catch(x){ S.onboard=false; btn.disabled=false; btn.textContent="Oyuna katıl";
        $("#jwErr").textContent = x.code==="invite" ? "Davet kodu yanlış. Seni davet edenden kontrol etmesini iste." : AUTH_ERR[x.code]||"Katılınamadı, tekrar dene.";
        if(x.code==="invite" && !Q.get("davet")){ j.step=1; j.inv=""; setTimeout(paintJoin, 1800); } }
      S.joinP=null;
    };
  }
}

// Katıldıktan sonra: 4) takım adı + favori takım + avatar (takım adı zorunlu), 5) mail onayı (isteğe bağlı, atlanabilir).
const obLock = on => { S.sheetLocked=on; $("#shClose").classList.toggle("hide", on); };
function openOnboard(step){
  S.obStep=step;
  if(step===4){
    const me=S.players[S.uid]||{}; S.ob = S.ob || {club:me.club||"", team:me.favTeam||"", av:avImg(me.av)?me.av:"", auto:("autoPick" in me) ? !!me.autoPick : null};
    const teams=(ALLP?.teams||[]).slice().sort((a,b)=>a.n.localeCompare(b.n,"tr"));
    openSheet(`${S.onboard?stepBar(4):""}<h3 id="shTitle">Takım adın</h3><p class="muted">Ligdeki takma adın: gerçek adının altında görünür ve istediğin kadar yaratıcı olabilir (ör. Kyle Korver Sevenler Derneği). Zorunlu; sonra Profil → Ayarlar'dan değiştirebilirsin.</p>
      <input id="obClub" class="adm-in" style="width:100%" maxlength="40" placeholder="Ör. Kyle Korver Sevenler Derneği" value="${esc(S.ob.club||"")}"><small class="hint" id="obClubErr"></small>
      <h3 style="margin-top:18px">Favori takımın</h3><p class="muted">Alt menüde bu takıma özel <b>Takımım</b> sekmesi açılır: maçlarını, oyuncularını, sakatlıklarını ve sıralamasını oradan takip edersin. Uygulamanın renkleri de bu takıma göre olur. Sonra Ayarlar'dan değiştirebilirsin.</p>
      <div class="tm-grid ob-teams">${teams.map(t=>`<button class="tg" data-obt="${t.a}" aria-pressed="${S.ob.team===t.a}" style="--tc:${tcol(t.a)}"><span class="tg-l"><img src="${LOGO_SMALL(t.a)}" alt=""></span><b>${esc(t.n.split(" ").slice(-1)[0])}</b></button>`).join("") || `<p class="muted">Takımlar yükleniyor…</p>`}</div>
      <h3 style="margin-top:18px">Avatarın</h3><p class="muted">Bir basketbolcu seç; sıralamada ve tahtada adının yanında fotoğrafı görünür. Sonra profilinden değiştirebilir, listede olmayan bir oyuncuyu da arayabilirsin.</p>
      <div class="pf-avs ob-avs">${[...AV_EXTRA,...STARS].map(([id,n])=>`<button class="pf-av" data-oba="p:${id}" aria-pressed="${S.ob.av===`p:${id}`}"><img src="${avHead(id)}" alt="" loading="lazy"><small>${esc(surname(n))}</small></button>`).join("")}</div><small class="muted" style="display:block;margin:10px 0 6px;font-weight:700">WNBA · 2026 sezonunun en skorerleri</small><div class="pf-avs ob-avs ob-avs-w">${wnbaAvs("data-oba", S.ob.av)}</div>
      <h3 style="margin-top:18px">Otomatik tahmin <small class="req">zorunlu seçim</small></h3><p class="muted">Bir gece hiç tahmin yapmayı unutursan senin yerine her maçta ${FAVN} seçilsin mi? Doğru çıkan <b>her 2 kazanan 1 puan</b> getirir; fark, skorer ve banko yoktur. Sonra Profil → Ayarlar'dan değiştirebilirsin.</p>
      <div class="seg2 ob-auto"><button type="button" data-oap="1" aria-pressed="${S.ob.auto===true}">Açık</button><button type="button" data-oap="0" aria-pressed="${S.ob.auto===false}">Kapalı</button></div>
      <p class="err" id="obErr"></p><button class="btn-primary" id="obNext" type="button">Devam</button>`);
    obLock(true);
    $("#sheet .ob-auto").onclick=e=>{ const b=e.target.closest("[data-oap]"); if(!b) return; S.ob.auto=b.dataset.oap==="1"; $$("#sheet [data-oap]").forEach(x=>x.setAttribute("aria-pressed", x===b)); $("#obErr").textContent=""; };
    if(!ALLP) allPlayers().then(()=>{ if(S.obStep===4) openOnboard(4); }).catch(()=>{});
    const clubInp=$("#obClub");
    const checkClub=()=>{ const v=clubInp.value.trim().replace(/\s+/g," "); S.ob.club=v; const p=v?clubProblem(v):null;
      $("#obClubErr").textContent = p || (v ? "✓ Uygun." : ""); $("#obClubErr").className = "hint "+(p?"bad":v?"good":""); return p; };
    clubInp.oninput=checkClub; if(clubInp.value) checkClub();
    $("#sheet .ob-teams").onclick=e=>{ const b=e.target.closest("[data-obt]"); if(!b) return; S.ob.team=b.dataset.obt; openOnboard(4); };
    $$("#sheet .ob-avs").forEach(g=>g.onclick=e=>{ const b=e.target.closest("[data-oba]"); if(!b) return; S.ob.av=b.dataset.oba; $$("#sheet [data-oba]").forEach(x=>x.setAttribute("aria-pressed", x===b)); });
    $("#obNext").onclick=async()=>{
      const club=clubInp.value.trim().replace(/\s+/g," ");
      if(!club){ $("#obErr").textContent="Bir takım adı yaz."; clubInp.focus(); return; }
      const p=clubProblem(club); if(p){ $("#obErr").textContent=p; clubInp.focus(); return; }
      if(S.ob.auto==null){ $("#obErr").textContent="Otomatik tahminin açık mı kapalı mı olacağını seç."; $("#sheet .ob-auto").scrollIntoView({block:"center",behavior:"smooth"}); return; }
      const patch={club, autoPick:!!S.ob.auto}; if(S.ob.team){ patch.favTeam=S.ob.team; patch.theme="team"; } if(S.ob.av){ patch.av=S.ob.av; patch.emoji=""; }
      $("#obNext").disabled=true;
      try{ await updateDoc(doc(S.db,"players",S.uid), patch); Object.assign(S.players[S.uid], patch); applyTheme(); render(); }
      catch(e){ $("#obErr").textContent="Kaydedilemedi, tekrar dene."; $("#obNext").disabled=false; return; }
      nextOnboard(4);
    };
    return;
  }
  if(step===5){
    const em=S.contact?.email||"", rem=S.contact?.remind ?? true, wk=S.contact?.weekly ?? true;
    const unver = !!em && !S.contact?.verified;
    openSheet(`${S.onboard?stepBar(5):""}<h3 id="shTitle">${unver?"Mail adresini onayla":"Mail adresin"}</h3>
      ${unver?`<div class="inv-note">📩 <b>${esc(em)}</b> kayıtlı ama henüz onaylanmadı. Onaylamazsan hatırlatma ve haftalık özet gelmez; şifreni unutursan mail ile sıfırlayamazsın, sadece güvenlik sorusu kalır. "Kodu tekrar gönder"e bas, gelen 6 haneli kodu gir. Kod gelmezse spam klasörüne bak.</div>`:""}
      <p class="muted">Mail adresini yaz, sana 6 haneli bir onay kodu gönderelim. Kodu <b>şimdi</b> girebilir ya da <b>sonra Profil → Ayarlar'dan</b> girebilirsin. <b>Kodu girene kadar sana hiçbir mail gelmez</b> (hatırlatma, haftalık özet, şifre sıfırlama). Adresini yalnızca sen görürsün.</p>
      <label class="fld"><span>E-posta</span><input id="obMail" type="email" autocomplete="email" inputmode="email" placeholder="ornek@gmail.com" value="${esc(em)}"></label>
      <div class="ob-opts"><b>Hangi mailler gelsin?</b> <small class="muted">İsteğe bağlı, sonra Ayarlar'dan değiştirebilirsin.</small>
        <label class="ob-chk"><input type="checkbox" id="obRemind" ${rem?"checked":""}><span>Eksik tahmin ve sakatlık hatırlatmaları</span></label>
        <label class="ob-chk"><input type="checkbox" id="obWeekly" ${wk?"checked":""}><span>Pazartesi haftalık özet</span></label>
        <label class="ob-chk dis"><input type="checkbox" checked disabled><span>Şifre sıfırlama kodu (her zaman)</span></label></div>
      <button class="btn-primary" id="obSend" type="button">${unver?"Kodu tekrar gönder":"Kaydet ve onay kodu gönder"}</button>
      <div id="obCodeBox" class="${unver?"":"hide"}"><div class="fld"><span>Maildeki 6 haneli kod</span><input id="obCode" inputmode="numeric" maxlength="6" autocomplete="one-time-code" data-show="1" aria-label="Onay kodu"></div>
        <button class="btn-primary" id="obOk" type="button">Onayla ve bitir</button></div>
      <p class="muted" id="obMsg" style="margin-top:8px"></p>
      <button class="linkish ob-skip ${em?"":"hide"}" id="obSkip" type="button">Kodu sonra gireceğim</button>`);
    // mail adresi yazılmadan geçilemez; adres kaydedildikten sonra kod sonraya bırakılabilir
    obLock(!em);
    $("#obSkip").onclick=()=>{ lsSet("mailAsk", String(Date.now())); finishOnboard(); };
    const validMail = e => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e);
    const prefs = () => ({remind:$("#obRemind").checked, weekly:$("#obWeekly").checked});
    pinBoxes($("#obCode"), ()=>$("#obOk").click());
    $("#obSend").onclick=async()=>{ const email=$("#obMail").value.trim(); if(!validMail(email)) return $("#obMsg").textContent="Mail adresi geçerli görünmüyor.";
      $("#obSend").disabled=true;
      try{ const d={email, ...prefs(), verified:false, updatedAt:serverTimestamp()};
        await setDoc(doc(S.db,"contacts",S.uid), d); S.contact={...d};
        await setDoc(doc(S.db,"verifyReq",S.uid), {email, at:serverTimestamp()});
        $("#obCodeBox").classList.remove("hide"); $("#obSend").textContent="Kodu tekrar gönder"; $("#obSend").className="btn"; $("#obSend").style.cssText="width:100%;margin-top:8px";
        $("#obMsg").textContent=`Kod ${email} adresine gidiyor; genelde 1-2 dakika sürer. Gereksiz (spam) klasörüne de bak. Şimdi girmek istemezsen "Kodu sonra gireceğim"e bas.`; setTimeout(()=>$("#obCode").focus(),50);
        $("#obSkip").classList.remove("hide"); obLock(false);
      }catch(e){ $("#obMsg").textContent="İstek gönderilemedi, tekrar dene."; }
      $("#obSend").disabled=false; };
    $("#obOk").onclick=async()=>{ const code=$("#obCode").value.trim(); if(!/^\d{6}$/.test(code)) return $("#obMsg").textContent="Kod 6 rakam olmalı.";
      $("#obOk").disabled=true;
      try{ const d={email:$("#obMail").value.trim(), ...prefs(), verified:true, code, updatedAt:serverTimestamp()};
        await setDoc(doc(S.db,"contacts",S.uid), d); S.contact={...d, code:undefined}; renderBanners(); toast("Mail adresin onaylandı."); nextOnboard(5); }
      catch(e){ $("#obMsg").textContent="Kod yanlış ya da süresi dolmuş. Tekrar dene ya da yeni kod iste."; $("#obCode").value=""; $("#obCode")._paint(); }
      $("#obOk").disabled=false; };
  }
}
const needClub = () => !S.players[S.uid]?.club || !("autoPick" in (S.players[S.uid]||{}));
const needMail = () => !(S.contact?.verified && S.contact?.email);
function nextOnboard(done){
  if(done<5 && needMail()){ lsSet("mailAsk", String(Date.now())); return openOnboard(5); }
  finishOnboard();
}
function finishOnboard(){ const first=S.onboard; S.onboard=false; S.obStep=null; obLock(false); closeSheet(); if(first) setTimeout(()=>openHow(), 350); }
// Girişte: takım adı eksikse zorunlu adım açılır. Onaylı mail eksikse atlanabilir hatırlatma: en fazla 4 saatte bir.
const MAIL_ASK_EVERY = 4*36e5;
function maybeAskMail(){
  if(S.onboard || !S.contact || IS_EL) return;   // hesap adımları NBA tarafında; EuroLeague modunda sorulmaz
  if(!needClub() && !(needMail() && Date.now() - +(lsGet("mailAsk")||0) > MAIL_ASK_EVERY)) return;
  autoPop(1, ()=>needClub() || (needMail() && Date.now() - +(lsGet("mailAsk")||0) > MAIL_ASK_EVERY), ()=>{
    if(!needClub()) lsSet("mailAsk", String(Date.now()));
    S.obStep = S.obStep || 1;   // allPlayers beklenirken başka pencere açılmasın
    allPlayers().catch(()=>{}).finally(()=>{ S.obStep=0; openOnboard(needClub() ? 4 : 5); }); });
}

// Nasıl oynanır: 3 kaydırmalı kart
function openHow(){
  const sl=[
    ["🏀","Her gece tahmin yap","Her maç için kazananı, farkı ve en çok sayı atacak oyuncuyu seç. Her doğru +1; ESPN'in şans vermediği sürpriz kazanan +2 ya da +3. Bir maçı banko yap: kazanan puanı 2 katına çıkar, tutmazsa -1. Her maç başlamadan 10 dakika önce kilitlenir."],
    ["🏆","Puan topla, zirveye çık","Günün oyuncusu +3, gecenin sorusu +1. Gecenin ve haftanın kazananı tahtada taç ve yıldızla görünür; rozetler topla. Tahminler sekmesinde kimin neyi seçtiğini maç maç gör."],
    ["📅","Uzun vadeyi kaçırma","Haftanın ve ayın oyuncusunu, NBA Kupası'nı, sezon ödüllerini ve NBA şampiyonunu önceden tahmin et. Doğru tahminler ana sıralamaya büyük puan olarak eklenir."]];
  openSheet(`<h3 id="shTitle" class="sr">Nasıl oynanır?</h3><div class="how" id="how">${sl.map(([e,t,d])=>`<div class="how-s"><div class="how-e">${e}</div><h3>${t}</h3><p>${d}</p></div>`).join("")}</div>
    <div class="how-dots" id="howDots">${sl.map((_,i)=>`<i class="${i?"":"on"}"></i>`).join("")}</div><button class="btn-primary" id="howNext" type="button">Devam</button>`);
  const how=$("#how"), idx=()=>Math.round(how.scrollLeft/how.clientWidth);
  how.onscroll=()=>{ const i=idx(); $$("#howDots i").forEach((d,k)=>d.classList.toggle("on",k===i)); $("#howNext").textContent = i===sl.length-1 ? (S.uid?"Başla":"Anladım") : "Devam"; };
  $("#howNext").onclick=()=>{ const i=idx(); if(i>=sl.length-1) return closeSheet(); how.scrollTo({left:(i+1)*how.clientWidth, behavior:"smooth"}); };
}

// Giriş ekranının üstü: bu gecenin özeti ve lider
async function renderAuthLive(){
  const el=$("#authLive"); if(!el) return;
  const bits=[];
  try{ const raw=await S.preSB?.p; const g=raw?parseGames(raw):[];
    if(g.length){ const open=g.filter(x=>x.state==="pre"); bits.push(`<span><b>${g.length}</b> maç bu gece</span>`);
      if(open.length===g.length) bits.push(`<span>İlk kilit <b>${timeTR(g[0].lock)}</b></span>`); else if(g.some(x=>x.state==="in")) bits.push(`<span class="lv"><i></i>Maçlar sürüyor</span>`); } }catch(e){}
  try{ const t=seasonTotals(); const r=Object.entries(t).sort((a,b)=>b[1]-a[1]); if(r.length && r[0][1]>0) bits.push(`<span>Lider <b>${esc(pname(r[0][0]))}</b> · ${r[0][1]} puan</span>`); }catch(e){}
  if(S.order.length) bits.push(`<span><b>${S.order.length}</b> oyuncu</span>`);
  el.innerHTML=bits.join("");
  const lg=$("#authLogos"); if(lg && !lg.innerHTML) lg.innerHTML=Object.keys(TEAM_COL).map(a=>`<img src="${LOGO_SMALL(a)}" alt="" loading="lazy">`).join("");
}
function paintAuthInvite(){
  const r=S.jw.ref, el=$("#authInvite"); if(!el) return;
  if(r && S.players[r]){ el.classList.remove("hide"); el.innerHTML=`${avatar(r,"lg")}<span><b>${esc(pname(r))}</b> seni NBA Tahmin ligine davet etti.<small>Aşağıdan birkaç adımda katılabilirsin.</small></span>`; }
  else if(S.jw.inv){ el.classList.remove("hide"); el.innerHTML=`<span class="av lg">🏀</span><span><b>NBA Tahmin ligine davet edildin.</b><small>Aşağıdan birkaç adımda katılabilirsin.</small></span>`; }
}
// Gerçek ad: ad ve giriş adı arka plan görevinde birlikte değişir (Firebase hesabı adla açılıyor)
async function renameMe(v, msgEl){
  const say=t=>{ if(msgEl) msgEl.textContent=t; };
  if(v && v[0]!==v[0].toLocaleUpperCase("tr")) v=v[0].toLocaleUpperCase("tr")+v.slice(1);
  if(v===pname(S.uid)) return say("Adın zaten bu."), false;
  const p = nameProblem(v) || (S.order.some(u=>u!==S.uid && slug(pname(u))===slug(v)) ? "Bu ad alınmış. Soyadının baş harfini ekleyebilirsin (ör. Ali K.)." : null);
  if(p) return say(p), false;
  try{ await deleteDoc(doc(S.db,"renameRes",S.uid)).catch(()=>{}); await setDoc(doc(S.db,"renameReq",S.uid), {name:v, at:serverTimestamp()}); }
  catch(e){ return say("İstek gönderilemedi, tekrar dene."), false; }
  say("Adın değiştiriliyor… (yarım dakika kadar sürebilir)");
  const t0=Date.now();
  while(Date.now()-t0 < 3*60e3){
    await new Promise(r=>setTimeout(r,3000));
    const r=await getDoc(doc(S.db,"renameRes",S.uid)).then(x=>x.data()).catch(()=>null);
    if(r?.state==="ok"){ await loadPlayers().catch(()=>{}); paintMe(); render(); say(""); toast(`Adın artık "${v}". Girişte bu adı yazacaksın.`, 5000); return true; }
    if(r?.state==="error"){ say(r.msg||"Ad değiştirilemedi."); return false; }
  }
  say("İstek sırada; biraz sonra sayfayı yenileyip kontrol et."); return false;
}
// Eski oyunculara bir kez: ligde görünen ad artık gerçek ad
function maybeRealName(){ autoPop(3, ()=>S.uid && !S.isAdmin && !lsGet("realName1"), showRealName); }
function showRealName(){
  lsSet("realName1","1");
  openSheet(`<h3 id="shTitle">Ligde gerçek adlar</h3><p>Herkes birbirini tanısın diye ligde artık <b>gerçek adını</b> kullanıyoruz; takma ad için <b>takım adın</b> var.</p>
    <p class="muted">Şu an ligde adın: <b>${esc(pname(S.uid))}</b>. Gerçek adın değilse şimdi düzelt; girişte de yeni adı yazacaksın, şifren aynı kalır.</p>
    <label class="fld"><span>Gerçek adın</span><input id="rnName" maxlength="40" autocapitalize="words" value="${esc(pname(S.uid))}"></label>
    <p class="err" id="rnErr"></p>
    <button class="btn-primary" id="rnSave" type="button">Kaydet</button>
    <button class="linkish ob-skip" id="rnOk" type="button">Bu zaten gerçek adım</button>`);
  $("#rnOk").onclick=()=>closeSheet();
  $("#rnSave").onclick=async()=>{ const v=$("#rnName").value.trim(); if(v===pname(S.uid)) return closeSheet(); $("#rnSave").disabled=true; const ok=await renameMe(v, $("#rnErr")); $("#rnSave").disabled=false; if(ok) closeSheet(); };
}
// Davet mesajı: bu gecenin ilk kilidi (geçmediyse) ve deneme haftası bilgisiyle
function inviteNote(){
  const D=S.days[S.today], first=D?.games?.length ? D.games[0].nightLock : null, out=[];
  if(first && first.getTime()>Date.now()) out.push(`Bu gecenin ilk maçı ${timeTR(first)}'de kilitleniyor; ondan önce katılırsan bu geceden oynarsın.`);
  const t=trialActive?.() ? trialOf() : null;
  if(t) out.push(`Bu hafta deneme haftası, asıl lig ${dayNice(shiftDay(t.end,1),{day:"numeric",month:"long"})}'da başlıyor.`);
  return out;
}
const inviteText = url => [`${pname(S.uid)} seni NBA Tahmin'e davet ediyor! Her gece NBA maçlarına tahmin yapıp puan topluyoruz.`, ...inviteNote(), `Katılmak için: ${url}`].join(" ");
// Davet linki: herkes kendi linkini paylaşır (ref = davet eden); kaç kişiyi getirdiği profilde görünür
const invitedBy = u => S.order.filter(x=>S.players[x]?.ref===u);
async function shareInvite(msgEl){
  if(!S.invite){ try{ const r=await getDoc(doc(S.db,"config","secret")); S.invite=r.data()?.invite||""; }catch(e){} }
  if(!S.invite){ if(msgEl) msgEl.textContent="Davet kodu alınamadı."; return; }
  const url=`${location.origin}${location.pathname}?davet=${encodeURIComponent(S.invite)}&ref=${S.uid}`;
  const text=inviteText(url);
  try{ if(navigator.share){ await navigator.share({title:"NBA Tahmin", text, url}); return; } }catch(e){ if(e.name==="AbortError") return; }
  try{ await navigator.clipboard.writeText(url); if(msgEl) msgEl.textContent="Link kopyalandı."; else toast("Davet linkin kopyalandı."); }catch(e){ if(msgEl) msgEl.textContent=url; }
}

// Üst çubuktaki Davet et: kişisel davet linkini gösterir, tek dokunuşla kopyala / WhatsApp / paylaş
async function inviteUrl(){
  if(!S.invite){ try{ const r=await getDoc(doc(S.db,"config","secret")); S.invite=r.data()?.invite||""; }catch(e){} }
  return S.invite ? `${location.origin}${location.pathname}?davet=${encodeURIComponent(S.invite)}&ref=${S.uid}` : "";
}
async function openInvite(){
  openSheet(`<div class="rules inv-sh"><h3 id="shTitle">Arkadaşını davet et</h3><p class="muted">Link hazırlanıyor…</p></div>`);
  const url=await inviteUrl(), box=$("#sheet .inv-sh"); if(!box) return;
  if(!url){ box.innerHTML=`<h3 id="shTitle">Arkadaşını davet et</h3><p>Davet linki şu an alınamadı. Biraz sonra tekrar dene.</p>`; return; }
  const text=inviteText(url), mine=invitedBy(S.uid), note=inviteNote();
  box.innerHTML=`<h3 id="shTitle">Arkadaşını davet et</h3>
    <p>Bu link sana özel. Linkle gelen kişiye davet kodu sorulmaz, birkaç adımda lige katılır ve profilinde "Lige getirdiği" olarak senin adınla görünür.</p>
    ${note.length?`<div class="inv-note">⏰ ${note.map(esc).join("<br>")}<br><small class="muted">Bu bilgi WhatsApp ve paylaşma mesajına da ekleniyor.</small></div>`:""}
    <div class="inv-row"><input id="invUrl" readonly value="${esc(url)}" aria-label="Davet linki"><button class="btn" id="invCopy" type="button">${ICON.link}Kopyala</button></div>
    <div class="inv-acts"><a class="btn" id="invWa" href="https://wa.me/?text=${encodeURIComponent(text)}" target="_blank" rel="noopener">WhatsApp'ta gönder</a>${navigator.share?`<button class="btn" id="invShare" type="button">Başka bir uygulamayla paylaş</button>`:""}</div>
    <small class="muted" id="invMsg">${mine.length?`Şimdiye kadar ${mine.length} kişiyi getirdin: ${mine.map(x=>esc(pname(x))).join(", ")}.`:"Henüz linkinle kimse katılmadı."}</small>`;
  $("#invUrl").onclick=e=>e.target.select();
  $("#invCopy").onclick=async()=>{ try{ await navigator.clipboard.writeText(url); $("#invMsg").textContent="Link kopyalandı. Şimdi istediğin yere yapıştırabilirsin."; }catch(e){ $("#invUrl").select(); $("#invMsg").textContent="Kopyalanamadı; linki seçtim, elle kopyalayabilirsin."; } };
  const sh=$("#invShare"); if(sh) sh.onclick=async()=>{ try{ await navigator.share({title:"NBA Tahmin", text, url}); }catch(e){} };
}
$("#invBtn").onclick=()=>openInvite();

/* ====================================================== lig sohbeti */
// chat/{id}: {uid, t (≤500), at (sunucu saati), re:{uid:emoji}, rp:{id,uid,t} yanıt, mn:[uid] etiketlenenler, ed: düzenleme saati}.
// Son 100 mesaj canlı dinlenir; eskiler istenince yüklenir. typing/{uid}: yazıyor göstergesi. chatpin/main: yöneticinin sabitlediği mesaj.
const CHAT_MAX=500, CHAT_EMOJI=["👍","😂","🔥","😮","👏","💀"], CHAT_EDIT=2*60e3, TYPING_TTL=7000;
S.chat=[]; S.chatOld=[]; S.chatMore=false; S.chatErr=false; S.chatPin=null; S.typing={};
const chatTs = m => m.at?.toMillis ? m.at.toMillis() : Date.now();
const chatSeen = () => +(lsGet("chatSeen")||0) || 0;
const setChatSeen = v => lsSet("chatSeen", String(v));
const chatMuted = () => lsGet("chatMute")==="1";
function startChat(){
  if(S.chatUnsub) return;
  S.chatUnsub = onSnapshot(query(collection(S.db,"chat"), orderBy("at","desc"), limit(40)), snap => {
    S.chat = snap.docs.map(d=>({id:d.id, ...d.data({serverTimestamps:"estimate"})}));
    S.chatErr=false;
    if(!S.chatOld.length){ S.chatMore = snap.docs.length>=40; if(S.chatMore) S.chatLastDoc=snap.docs[snap.docs.length-1]; }
    chatBadge(); if(S.chatOpen) paintChatList();
  }, () => { S.chatErr=true; S.chatUnsub=null; if(S.chatOpen) paintChatList(); });
  if(!S.pinUnsub) S.pinUnsub = onSnapshot(doc(S.db,"chatpin","main"), d => { S.chatPin = d.exists() && d.data().id ? d.data() : null; paintPin(); }, () => {});
}
function stopChat(){ stopDMs(); for(const k of ["chatUnsub","pinUnsub","typUnsub"]) if(S[k]){ S[k](); S[k]=null; } S.chat=[]; S.chatOld=[]; S.chatPin=null; chatBadge(); }
function chatAll(){ const m=new Map(); for(const x of [...S.chatOld, ...S.chat]) m.set(x.id, x); return [...m.values()].sort((a,b)=>chatTs(a)-chatTs(b)); }
function chatBadge(){
  const fab=$("#chatFab"); if(!fab) return;
  fab.classList.toggle("hide", !S.uid);
  const seen=chatSeen(), fresh=S.chatOpen ? [] : S.chat.filter(m=>m.uid!==S.uid && chatTs(m)>seen);
  const men=fresh.filter(m=>(m.mn||[]).includes(S.uid)||m.rp?.uid===S.uid).length, muted=chatMuted();
  const dn=dmUnreadN(), n = (muted ? men : fresh.length) + dn, b=$("#chatN");
  b.textContent = men ? `@${muted?"":" "+(n>99?"99+":n)}`.trim() : (n>99 ? "99+" : n);
  b.classList.toggle("hide", !n); b.classList.toggle("ment", !!men);
  fab.classList.toggle("muted", muted);
  fab.setAttribute("aria-label", n ? `Sohbet, ${n} yeni mesaj${dn?`, ${dn} özel mesaj`:""}${men?", seni anan var":""}` : "Sohbet"); paintChTabs();
}
const chatDK = d => d.toLocaleDateString("en-CA",{timeZone:TZ});
const chatDay = ms => { const d=new Date(ms), k=chatDK(d), t=chatDK(new Date()), y=chatDK(new Date(Date.now()-864e5));
  return k===t ? "Bugün" : k===y ? "Dün" : d.toLocaleDateString(LOC,{timeZone:TZ, day:"numeric", month:"long", weekday:"long"}); };
// @etiketler ve bağlantılar: önce metin kaçırılır, sonra işaretlenir
const chatNames = () => S.order.map(u=>[u, pname(u)]).filter(x=>x[1]).sort((a,b)=>b[1].length-a[1].length);
const reEsc = x => x.replace(/[.*+?^${}()|[\]\\]/g,"\\$&");
// tek geçişte en uzun ad önce eşleşir ("@Ali Can" varken "@Ali" ayrıca sayılmaz)
function chatAtRx(escaped){ const ns=chatNames(); if(!ns.length) return null;
  return {rx:new RegExp("@("+ns.map(([u,n])=>reEsc(escaped?esc(n):n)).join("|")+")(?![\\p{L}\\p{N}])","giu"), ns}; }
const chatWho = (ns, hit, escaped) => ns.find(([u,n])=>(escaped?esc(n):n).toLocaleLowerCase("tr")===hit.toLocaleLowerCase("tr"));
function chatMentions(t){ const r=chatAtRx(false); if(!r) return []; const out=new Set();
  for(const m of t.matchAll(r.rx)){ const w=chatWho(r.ns, m[1], false); if(w) out.add(w[0]); } return [...out].slice(0,10); }
function chatRich(t){
  let h=esc(t);
  h=h.replace(/(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"])/g, u=>`<a href="${u}" target="_blank" rel="noopener nofollow">${u.length>48?u.slice(0,45)+"…":u}</a>`);
  const r=chatAtRx(true);
  if(r) h=h.replace(r.rx, (all, nm)=>{ const w=chatWho(r.ns, nm, true); return w ? `<span class="ch-at ${w[0]===S.uid?"me":""}" style="color:${col(w[0])}">@${esc(pname(w[0]))}</span>` : all; });
  return h.replace(/\n/g,"<br>");
}
function chatMsgHTML(m, prev){
  const mine=m.uid===S.uid, same=prev && prev.uid===m.uid && chatTs(m)-chatTs(prev)<5*60e3 && !m.rp;
  const re=m.re||{}, cnt={}; for(const [u,e] of Object.entries(re)) if(CHAT_EMOJI.includes(e)) (cnt[e]=cnt[e]||[]).push(u);
  const chips=Object.entries(cnt).map(([e,us])=>`<button class="ch-re ${us.includes(S.uid)?"on":""}" data-re="${e}" data-m="${esc(m.id)}" type="button" title="${esc(us.map(pname).join(", "))}">${e}<b>${us.length}</b></button>`).join("");
  const forMe = !mine && ((m.mn||[]).includes(S.uid) || m.rp?.uid===S.uid);
  const canEdit = mine && Date.now()-chatTs(m) < CHAT_EDIT - 5000;
  const pinned = S.chatPin?.id===m.id;
  return `<div class="ch-msg ${mine?"me":""} ${same?"cont":""} ${forMe?"forme":""}" data-id="${esc(m.id)}">
    <span class="ch-av">${same ? "" : avatar(m.uid)}</span>
    <div class="ch-b">
      ${same ? "" : `<b class="ch-n" style="color:${col(m.uid)}">${esc(pname(m.uid))}${mine?` <small>(sen)</small>`:""}</b>`}
      ${m.rp?`<button class="ch-q" data-goto="${esc(m.rp.id)}" type="button"><b style="color:${col(m.rp.uid)}">${esc(pname(m.rp.uid))}</b><span>${esc(m.rp.t)}</span></button>`:""}
      <div class="ch-t">${chatRich(m.t)}</div>
      <div class="ch-meta"><span class="ch-tm">${timeTR(new Date(chatTs(m)))}${m.ed?" · düzenlendi":""}${pinned?" · 📌":""}</span>
        <button class="ch-act" data-pick="${esc(m.id)}" type="button" aria-label="Tepki ver">☺︎+</button>
        <button class="ch-act" data-rep="${esc(m.id)}" type="button">Yanıtla</button>
        ${canEdit?`<button class="ch-act" data-edit="${esc(m.id)}" type="button">Düzenle</button>`:""}
        ${S.isAdmin?`<button class="ch-act" data-pin="${esc(m.id)}" type="button">${pinned?"Sabitlemeyi kaldır":"Sabitle"}</button>`:""}
        ${mine||S.isAdmin?`<button class="ch-act" data-del="${esc(m.id)}" type="button" aria-label="Mesajı sil">Sil</button>`:""}</div>
      ${chips?`<div class="ch-res">${chips}</div>`:""}
      ${S.chatPick===m.id?`<div class="ch-pick">${CHAT_EMOJI.map(e=>`<button data-re="${e}" data-m="${esc(m.id)}" type="button" aria-pressed="${re[S.uid]===e}">${e}</button>`).join("")}</div>`:""}
    </div></div>`;
}
function paintChatList(keep){
  const box=$("#chList"); if(!box || S.chMode!=="lig") return;
  const atEnd = box.scrollHeight-box.scrollTop-box.clientHeight < 80, oldH=box.scrollHeight, oldTop=box.scrollTop;
  const ms=chatAll(); let html=S.chatMore?`<button class="btn ch-more" id="chMore" type="button">Daha eski mesajlar</button>`:"", day="";
  if(S.chatErr) html+=`<p class="ch-empty">Sohbet şu an açılamadı. Biraz sonra tekrar dene.</p>`;
  else if(!ms.length) html+=`<p class="ch-empty">Henüz mesaj yok. İlk mesajı sen yaz.</p>`;
  ms.forEach((m,i)=>{ const d=chatDay(chatTs(m)); if(d!==day){ day=d; html+=`<div class="ch-day"><span>${d}</span></div>`; } html+=chatMsgHTML(m, d===chatDay(chatTs(ms[i-1]||{}))?ms[i-1]:null); });
  box.innerHTML=html;
  if(keep==="top") box.scrollTop = box.scrollHeight-oldH+oldTop;
  else if(keep==="stay" || !atEnd) box.scrollTop=oldTop;
  else box.scrollTop=box.scrollHeight;
  if(ms.length) setChatSeen(Math.max(chatSeen(), chatTs(ms[ms.length-1])));
  paintPin();
}
function paintPin(){
  const el=$("#chPin"); if(!el) return; const p=S.chatPin;
  el.classList.toggle("hide", !p);
  if(p) el.innerHTML=`<button class="ch-pin-b" data-goto="${esc(p.id)}" type="button"><span class="ch-pin-i">📌</span><span><b style="color:${col(p.uid)}">${esc(pname(p.uid))}</b> ${esc(p.t)}</span></button>${S.isAdmin?`<button class="ch-act" id="chUnpin" type="button" aria-label="Sabitlemeyi kaldır">✕</button>`:""}`;
}
function paintMute(){ const b=$("#chMute"); if(!b) return; const m=chatMuted(); b.textContent = m ? "🔕" : "🔔"; b.setAttribute("aria-pressed", m); b.title = m ? "Sessizde: yalnızca seni anan mesajlar sayılır" : "Yeni mesajlar baloncukta sayılır"; b.setAttribute("aria-label", b.title); }
/* yazıyor göstergesi: sohbet açıkken dinlenir */
function startTyping(){
  if(S.typUnsub) return;
  S.typUnsub = onSnapshot(collection(S.db,"typing"), snap => { S.typing={}; snap.docs.forEach(d=>{ const a=d.data({serverTimestamps:"estimate"}).at; if(a?.toMillis) S.typing[d.id]=a.toMillis(); }); paintTyping(); }, () => {});
  clearInterval(S.typTick); S.typTick=setInterval(paintTyping, 2000);
}
function stopTyping(){ if(S.typUnsub){ S.typUnsub(); S.typUnsub=null; } clearInterval(S.typTick); clearTyping(); }
function paintTyping(){
  const el=$("#chTyping"); if(!el) return; const now=Date.now();
  const who=Object.entries(S.typing).filter(([u,t])=>u!==S.uid && now-t<TYPING_TTL && S.players[u]).map(([u])=>pname(u));
  el.textContent = !who.length ? "" : who.length===1 ? `${who[0]} yazıyor…` : who.length===2 ? `${who[0]} ve ${who[1]} yazıyor…` : `${who.length} kişi yazıyor…`;
}
function noteTyping(){
  if(S.chMode!=="lig") return;
  const now=Date.now(); if(!$("#chIn").value.trim()) return clearTyping();
  if(now-(S.typSent||0) < 4000) return; S.typSent=now;
  setDoc(doc(S.db,"typing",S.uid), {at:serverTimestamp()}).catch(()=>{});
}
function clearTyping(){ if(!S.typSent || !S.uid) return; S.typSent=0; deleteDoc(doc(S.db,"typing",S.uid)).catch(()=>{}); }
/* yanıt ve düzenleme çubuğu */
function paintCtx(){
  const el=$("#chCtx"), r=S.chatReply, ed=S.chatEdit;
  el.classList.toggle("hide", !r && !ed);
  if(ed) el.innerHTML=`<span><b>Mesajını düzenliyorsun</b></span><button class="ch-act" id="chCtxX" type="button" aria-label="Vazgeç">✕</button>`;
  else if(r) el.innerHTML=`<span><b style="color:${col(r.uid)}">${esc(pname(r.uid))}</b> adlı kişiye yanıt: ${esc(r.t)}</span><button class="ch-act" id="chCtxX" type="button" aria-label="Vazgeç">✕</button>`;
}
function cancelCtx(){ if(S.chatEdit){ $("#chIn").value=""; chatCount(); } S.chatReply=null; S.chatEdit=null; paintCtx(); }
/* @ önerileri */
function paintMent(){
  const inp=$("#chIn"), el=$("#chMent"), before=inp.value.slice(0, inp.selectionStart ?? inp.value.length);
  const m=S.chMode==="lig" && before.match(/(^|\s)@([^\s@]{0,20})$/);
  if(!m){ el.classList.add("hide"); S.mentList=[]; return; }
  const q=m[2].toLocaleLowerCase("tr");
  S.mentList=S.order.filter(u=>u!==S.uid && pname(u).toLocaleLowerCase("tr").startsWith(q)).slice(0,6);
  el.classList.toggle("hide", !S.mentList.length);
  el.innerHTML=S.mentList.map((u,i)=>`<button type="button" data-ment="${u}" class="${i===0?"on":""}">${avatar(u)}<span style="color:${col(u)}">${esc(pname(u))}</span></button>`).join("");
}
function pickMent(u){
  const inp=$("#chIn"), pos=inp.selectionStart ?? inp.value.length, before=inp.value.slice(0,pos), after=inp.value.slice(pos);
  const nb=before.replace(/@([^\s@]{0,20})$/, "@"+pname(u)+" ");
  inp.value=nb+after; inp.focus(); inp.setSelectionRange(nb.length, nb.length); $("#chMent").classList.add("hide"); S.mentList=[]; chatCount();
}
function openChat(){
  S.chatOpen=true; if(!S.chatUnsub) startChat(); startTyping(); const el=$("#chat"); el.classList.remove("hide"); document.body.style.overflow="hidden";
  try{ history.pushState({chat:1}, ""); }catch(e){}
  if(BETA.on) $(".ch-head small").textContent="Küfür ve hakaret yazılamaz · Seçenekler için mesaja dokun";
  paintMute(); S.dmPainted=false; setChMode(dmUnreadN() ? "dms" : "lig"); chatBadge();
  if(matchMedia("(min-width:700px)").matches) $("#chIn").focus();
}
function closeChat(fromPop){
  if(!S.chatOpen) return; S.chatOpen=false; S.chatPick=null; $("#chat").classList.add("hide"); document.body.style.overflow="";
  stopTyping(); $("#chMent").classList.add("hide"); if(S.dmMsgUnsub){ S.dmMsgUnsub(); S.dmMsgUnsub=null; } S.chMode="lig"; S.dmWith=null; $(".ch-foot").classList.remove("hide");
  const ms=S.chat; if(ms.length) setChatSeen(Math.max(chatSeen(), ...ms.map(chatTs)));
  chatBadge(); if(!fromPop && history.state?.chat){ S.popSkip=true; history.back(); }
}
addEventListener("popstate", ()=>{ if(S.chatOpen && !history.state?.chat) closeChat(true); });
document.addEventListener("keydown", e => { if(e.key==="Escape" && S.chatOpen){ if(S.chatReply||S.chatEdit) return cancelCtx(); closeChat(); } });
addEventListener("pagehide", ()=>clearTyping());
async function sendChat(){
  if(S.chMode==="dm") return sendDM();
  const inp=$("#chIn"), msg=$("#chMsg"), t=inp.value.replace(/\s+$/,"").replace(/^\s+/,"");
  if(!t) return;
  if(t.length>CHAT_MAX){ msg.textContent=`Mesaj en fazla ${CHAT_MAX} karakter olabilir.`; return; }
  if(chatProblem(t)){ msg.textContent="Bu mesajda küfür ya da hakaret var, gönderilmedi. Sohbette küfürlü kısaltmalar (amk, aq, oç…) da yazılamıyor."; return; }
  const btn=$("#chSend"); btn.disabled=true; msg.textContent="";
  const mn=chatMentions(t), edit=S.chatEdit, rp=S.chatReply;
  try{
    inp.value=""; chatCount(); $("#chMent").classList.add("hide");
    if(edit){
      S.chatEdit=null; paintCtx();
      await updateDoc(doc(S.db,"chat",edit), {t, mn, ed:serverTimestamp()});
    } else {
      const data={uid:S.uid, t, at:serverTimestamp(), re:{}};
      if(mn.length) data.mn=mn;
      if(rp) data.rp={id:rp.id, uid:rp.uid, t:rp.t};
      S.chatReply=null; paintCtx();
      await setDoc(doc(collection(S.db,"chat")), data);
      $("#chList").scrollTop=$("#chList").scrollHeight;
    }
    clearTyping();
  }catch(e){
    inp.value=inp.value||t; chatCount(); if(edit){ S.chatEdit=edit; } else if(rp){ S.chatReply=rp; } paintCtx();
    msg.textContent = edit && e?.code==="permission-denied" ? "Düzenleme süresi (2 dakika) doldu." : e?.code==="permission-denied" ? "Gönderilemedi. Sayfayı yenileyip tekrar dene." : "Gönderilemedi, bağlantını kontrol edip tekrar dene.";
  }
  btn.disabled=false; inp.focus();
}
function chatCount(){ const n=$("#chIn").value.length; $("#chCnt").textContent = n>CHAT_MAX-100 ? `${n}/${CHAT_MAX}` : ""; $("#chCnt").classList.toggle("over", n>CHAT_MAX);
  const inp=$("#chIn"); inp.style.height="auto"; inp.style.height=Math.min(120, inp.scrollHeight)+"px"; }
function chatGoto(id){
  const el=$(`#chList .ch-msg[data-id="${CSS.escape(id)}"]`);
  if(!el) return toast("Bu mesaj artık görünmüyor.");
  el.scrollIntoView({block:"center", behavior:"smooth"}); el.classList.remove("flash"); void el.offsetWidth; el.classList.add("flash");
}
$("#chatFab").onclick=()=>openChat();
document.addEventListener("click", e=>{ const b=e.target.closest("[data-dmto]"); if(b){ S.dmPainted=false; openDM(b.dataset.dmto); } });
$("#chClose").onclick=()=>closeChat();
$("#chSend").onclick=()=>sendChat();
$("#chMute").onclick=()=>{ lsSet("chatMute", chatMuted()?"0":"1"); paintMute(); chatBadge(); toast(chatMuted()?"Sohbet sessizde: baloncukta yalnızca seni anan mesajlar sayılır.":"Sohbet bildirimleri açık."); };
$("#chIn").addEventListener("input", ()=>{ chatCount(); paintMent(); noteTyping(); });
$("#chIn").addEventListener("click", paintMent);
$("#chIn").addEventListener("blur", ()=>setTimeout(()=>{ if(document.activeElement?.closest?.("#chMent")) return; $("#chMent").classList.add("hide"); }, 200));
$("#chIn").addEventListener("keydown", e => {
  if(S.mentList?.length && !$("#chMent").classList.contains("hide") && (e.key==="Tab" || (e.key==="Enter" && !e.shiftKey))){ e.preventDefault(); return pickMent(S.mentList[0]); }
  if(e.key==="Enter" && !e.shiftKey && !e.isComposing && matchMedia("(hover:hover)").matches){ e.preventDefault(); sendChat(); }
});
$("#chMent").addEventListener("mousedown", e => e.preventDefault());
$("#chMent").addEventListener("click", e => { const b=e.target.closest("[data-ment]"); if(b) pickMent(b.dataset.ment); });
$("#chCtx").addEventListener("click", e => { if(e.target.closest("#chCtxX")) cancelCtx(); });
$("#chPin").addEventListener("click", async e => {
  if(e.target.closest("#chUnpin")){ try{ await setDoc(doc(S.db,"chatpin","main"), {id:""}); }catch(x){ toast("Kaldırılamadı."); } return; }
  const g=e.target.closest("[data-goto]"); if(g) chatGoto(g.dataset.goto);
});
$("#chList").addEventListener("click", async e => {
  if(S.chMode!=="lig"){
    const c=e.target.closest("[data-cht]"); if(c) return setChMode(c.dataset.cht);
    if(e.target.closest("#dmNew")) return setChMode("pick");
    const du=e.target.closest("[data-dmu]"); if(du){ S.dmPainted=false; return openDM(du.dataset.dmu); }
    const dd=e.target.closest("[data-dmdel]"); if(dd){ if(dd.dataset.sure!=="1"){ dd.dataset.sure="1"; dd.textContent="Emin misin?"; setTimeout(()=>{ if(dd.isConnected){ dd.dataset.sure=""; dd.textContent="Sil"; } }, 3000); return; }
      try{ await deleteDoc(doc(S.db,"dm",dmId(S.dmWith),"m",dd.dataset.dmdel)); }catch(x){ toast("Silinemedi."); } return; }
    return;
  }
  if(e.target.closest("#chMore")){
    if(!S.chatLastDoc) return; const qd=await getDocs(query(collection(S.db,"chat"), orderBy("at","desc"), startAfter(S.chatLastDoc), limit(100))).catch(()=>null); if(!qd) return;
    S.chatOld.push(...qd.docs.map(d=>({id:d.id, ...d.data()}))); if(qd.docs.length<100) S.chatMore=false; else S.chatLastDoc=qd.docs[qd.docs.length-1];
    return paintChatList("top");
  }
  if(e.target.closest("a[href]")) return;
  const find = id => chatAll().find(x=>x.id===id);
  const g=e.target.closest("[data-goto]"); if(g) return chatGoto(g.dataset.goto);
  const pk=e.target.closest("[data-pick]"); if(pk){ S.chatPick = S.chatPick===pk.dataset.pick ? null : pk.dataset.pick; return paintChatList("stay"); }
  const rpb=e.target.closest("[data-rep]"); if(rpb){ const m=find(rpb.dataset.rep); if(!m) return;
    if(S.chatEdit){ S.chatEdit=null; $("#chIn").value=""; }
    S.chatReply={id:m.id, uid:m.uid, t:m.t.replace(/\s+/g," ").slice(0,100)}; paintCtx(); $("#chIn").focus(); return; }
  const eb=e.target.closest("[data-edit]"); if(eb){ const m=find(eb.dataset.edit); if(!m) return;
    if(Date.now()-chatTs(m) >= CHAT_EDIT) return toast("Düzenleme süresi (2 dakika) doldu.");
    S.chatReply=null; S.chatEdit=m.id; const inp=$("#chIn"); inp.value=m.t; chatCount(); paintCtx(); inp.focus(); inp.setSelectionRange(inp.value.length, inp.value.length); return; }
  const pb=e.target.closest("[data-pin]"); if(pb){ const m=find(pb.dataset.pin); if(!m) return;
    try{ await setDoc(doc(S.db,"chatpin","main"), S.chatPin?.id===m.id ? {id:""} : {id:m.id, uid:m.uid, t:m.t.replace(/\s+/g," ").slice(0,140), by:S.uid, at:serverTimestamp()}); toast(S.chatPin?.id===m.id?"Sabitleme kaldırıldı.":"Mesaj sabitlendi."); }catch(x){ toast("Sabitlenemedi."); }
    return; }
  const r=e.target.closest("[data-re]"); if(r){
    const m=find(r.dataset.m); if(!m) return; const mine=(m.re||{})[S.uid];
    S.chatPick=null;
    try{ await updateDoc(doc(S.db,"chat",m.id), {[`re.${S.uid}`]: mine===r.dataset.re ? deleteField() : r.dataset.re}); }catch(x){ toast("Tepki kaydedilemedi."); }
    return paintChatList("stay");
  }
  const d=e.target.closest("[data-del]"); if(d){
    if(d.dataset.sure!=="1"){ d.dataset.sure="1"; d.textContent="Emin misin?"; setTimeout(()=>{ if(d.isConnected){ d.dataset.sure=""; d.textContent="Sil"; } }, 3000); return; }
    const id=d.dataset.del;
    try{ await deleteDoc(doc(S.db,"chat",id)); S.chatOld=S.chatOld.filter(x=>x.id!==id); if(S.chatPin?.id===id && S.isAdmin) setDoc(doc(S.db,"chatpin","main"), {id:""}).catch(()=>{}); paintChatList("stay"); }catch(x){ toast("Silinemedi."); }
  }
});

/* ====================================================== özel mesajlar */
// dm/{a_b} (a<b): {u:[a,b], at: son hareket, last:{uid,t}, rd:{uid: okuma saati}, bl:{uid:true} engelleyen}
// dm/{a_b}/m/{id}: {uid, t (≤500), at}. Yalnızca iki kişi okur; yönetici dahil başkası göremez.
S.chMode="lig"; S.dms=[]; S.dmMsgs=[]; S.dmWith=null;
const dmId = u => [S.uid,u].sort().join("_");
const dmTs = v => v?.toMillis ? v.toMillis() : (v ? Date.now() : 0);
const dmOther = d => (d.u||[]).find(x=>x!==S.uid);
const dmUnread = d => d.last && d.last.uid!==S.uid && dmTs(d.at) > dmTs(d.rd?.[S.uid]);
function startDMs(){
  if(S.dmUnsub || !S.uid) return;
  S.dmUnsub = onSnapshot(query(collection(S.db,"dm"), where("u","array-contains",S.uid)), snap => {
    S.dms = snap.docs.map(d=>({id:d.id, ...d.data({serverTimestamps:"estimate"})})).filter(d=>S.players[dmOther(d)]).sort((a,b)=>dmTs(b.at)-dmTs(a.at));
    chatBadge(); paintChTabs();
    if(S.chatOpen && S.chMode==="dms") paintDMs();
    if(S.chatOpen && S.chMode==="dm"){ if(!S.dmMsgUnsub && S.dms.some(d=>d.id===dmId(S.dmWith))) watchThread(); else paintThreadHead(); markDMRead(); }
  }, () => {});
}
function stopDMs(){ for(const k of ["dmUnsub","dmMsgUnsub"]) if(S[k]){ S[k](); S[k]=null; } S.dms=[]; S.dmMsgs=[]; }
function dmUnreadN(){ return (S.dms||[]).filter(dmUnread).length; }
function paintChTabs(){
  const el=$("#chTabs"); if(!el) return; const n=dmUnreadN();
  if(S.chMode==="dm"){ const u=S.dmWith, d=S.dms.find(x=>x.id===dmId(u)), iBl=!!d?.bl?.[S.uid];
    el.innerHTML=`<button class="ch-back" data-cht="dms" type="button" aria-label="Özel mesajlara dön">‹</button>${avatar(u,"sm")}<b class="ch-dmn" style="color:${col(u)}">${esc(pname(u))}</b><span class="ch-lock">🔒 yalnızca ikiniz</span>${d?`<button class="ch-act" id="dmBlock" type="button">${iBl?"Engeli kaldır":"Engelle"}</button>`:""}`; return; }
  el.innerHTML=`<button class="ch-tab ${S.chMode==="lig"?"on":""}" data-cht="lig" type="button">${BETA.on?"Lig":"Lig sohbeti"}</button><button class="ch-tab ${S.chMode!=="lig"?"on":""}" data-cht="dms" type="button">Özel mesajlar${n?`<i class="ch-tn">${n}</i>`:""}</button>`;
}
function setChMode(m){
  S.chMode=m; if(m!=="dm"){ if(S.dmMsgUnsub){ S.dmMsgUnsub(); S.dmMsgUnsub=null; } S.dmWith=null; S.dmMsgs=[]; }
  const lig=m==="lig";
  $("#chPin").classList.toggle("hide", !lig || !S.chatPin);
  $("#chTyping").classList.toggle("hide", !lig);
  $(".ch-foot").classList.toggle("hide", m==="dms" || m==="pick");
  $("#chMent").classList.add("hide"); S.chatReply=null; S.chatEdit=null; paintCtx();
  $("#chIn").placeholder = m==="dm" ? `${pname(S.dmWith)} adlı kişiye yaz…` : BETA.on ? "Mesaj yaz · @ ile etiketle" : "Mesaj yaz…";
  $("#chMsg").textContent="";
  paintChTabs();
  if(lig){ paintChatList(); $("#chList").scrollTop=$("#chList").scrollHeight; } else if(m==="dms") paintDMs(); else if(m==="pick") paintDMPick(); else paintThread();
}
function paintDMs(){
  const box=$("#chList");
  box.innerHTML=`<button class="btn ch-new" id="dmNew" type="button">＋ Yeni mesaj</button>`
    + (S.dms.length ? S.dms.map(d=>{ const u=dmOther(d), un=dmUnread(d), bl=d.bl&&Object.keys(d.bl).length;
        return `<button class="ch-conv ${un?"un":""}" data-dmu="${u}" type="button">${avatar(u)}<span class="ch-ci"><b style="color:${col(u)}">${esc(pname(u))}</b><small>${bl?"🚫 engellendi":d.last?`${d.last.uid===S.uid?"Sen: ":""}${esc(d.last.t)}`:""}</small></span><span class="ch-cm"><small>${d.at?chatDayShort(dmTs(d.at)):""}</small>${un?`<i class="ch-dot"></i>`:""}</span></button>`; }).join("")
      : `<p class="ch-empty">Henüz özel mesajın yok.<br>Ligdeki birine yalnızca onun görebileceği bir mesaj gönder.</p>`);
  box.scrollTop=0;
}
const chatDayShort = ms => { const d=chatDay(ms); return d==="Bugün" ? timeTR(new Date(ms)) : d==="Dün" ? "Dün" : new Date(ms).toLocaleDateString(LOC,{timeZone:TZ, day:"numeric", month:"short"}); };
function paintDMPick(){
  const ppl=S.order.filter(u=>u!==S.uid && S.players[u]).sort((a,b)=>pname(a).localeCompare(pname(b),"tr"));
  $("#chList").innerHTML=`<button class="ch-back-row" data-cht="dms" type="button">‹ Geri</button><p class="ch-hint">Kime yazmak istiyorsun?</p>`
    + ppl.map(u=>`<button class="ch-conv" data-dmu="${u}" type="button">${avatar(u)}<span class="ch-ci"><b style="color:${col(u)}">${esc(S.players[u]?.club||pname(u))}</b><small>${esc(pname(u))}</small></span></button>`).join("");
  paintChTabs();
}
function openDM(u){
  if(!S.players[u] || u===S.uid) return;
  if(!S.chatOpen) openChat();
  S.dmWith=u; setChMode("dm");
  if(S.dms.some(d=>d.id===dmId(u))) watchThread();
  markDMRead();
}
function watchThread(){
  if(S.dmMsgUnsub){ S.dmMsgUnsub(); S.dmMsgUnsub=null; }
  const u=S.dmWith; if(!u) return;
  S.dmMsgUnsub = onSnapshot(query(collection(S.db,"dm",dmId(u),"m"), orderBy("at","desc"), limit(150)), snap => {
    if(S.dmWith!==u) return;
    S.dmMsgs = snap.docs.map(d=>({id:d.id, ...d.data({serverTimestamps:"estimate"})})).reverse();
    paintThread(); markDMRead();
  }, () => { S.dmMsgs=[]; paintThread(); });
}
function paintThreadHead(){ paintChTabs(); }
function paintThread(){
  const box=$("#chList"); if(!box || S.chMode!=="dm") return;
  const atEnd = box.scrollHeight-box.scrollTop-box.clientHeight < 80;
  const d=S.dms.find(x=>x.id===dmId(S.dmWith)), bl=d?.bl||{};
  let html="", day="";
  if(!S.dmMsgs.length) html+=`<p class="ch-empty">Bu konuşmayı yalnızca sen ve ${esc(pname(S.dmWith))} görebilirsiniz.<br>İlk mesajı yaz.</p>`;
  S.dmMsgs.forEach((m,i)=>{ const dd=chatDay(chatTs(m)); if(dd!==day){ day=dd; html+=`<div class="ch-day"><span>${dd}</span></div>`; }
    const prev=S.dmMsgs[i-1], mine=m.uid===S.uid, same=prev && prev.uid===m.uid && chatTs(m)-chatTs(prev)<5*60e3 && chatDay(chatTs(prev))===dd;
    html+=`<div class="ch-msg ${mine?"me":""} ${same?"cont":""}" data-id="${esc(m.id)}"><span class="ch-av">${same||mine?"":avatar(m.uid)}</span><div class="ch-b"><div class="ch-t">${chatRich(m.t)}</div><div class="ch-meta"><span class="ch-tm">${timeTR(new Date(chatTs(m)))}</span>${mine?`<button class="ch-act" data-dmdel="${esc(m.id)}" type="button">Sil</button>`:""}</div></div></div>`; });
  if(bl[S.uid]) html+=`<p class="ch-block">Bu kişiyi engelledin. Engeli kaldırana kadar ikiniz de mesaj gönderemezsiniz.</p>`;
  else if(Object.keys(bl).length) html+=`<p class="ch-block">Bu konuşmaya artık mesaj gönderilemiyor.</p>`;
  box.innerHTML=html;
  $(".ch-foot").classList.toggle("hide", Object.keys(bl).length>0);
  if(atEnd || !S.dmPainted) box.scrollTop=box.scrollHeight; S.dmPainted=true;
}
function markDMRead(){
  const d=S.dms.find(x=>x.id===dmId(S.dmWith)); if(!d || !S.chatOpen || document.hidden) return;
  if(dmUnread(d) || !d.rd?.[S.uid]) updateDoc(doc(S.db,"dm",d.id), {[`rd.${S.uid}`]: serverTimestamp()}).catch(()=>{});
}
async function sendDM(){
  const inp=$("#chIn"), msg=$("#chMsg"), t=inp.value.trim(), u=S.dmWith;
  if(!t || !u) return;
  if(t.length>CHAT_MAX){ msg.textContent=`Mesaj en fazla ${CHAT_MAX} karakter olabilir.`; return; }
  if(chatProblem(t)){ msg.textContent="Bu mesajda küfür ya da hakaret var, gönderilmedi."; return; }
  const btn=$("#chSend"); btn.disabled=true; msg.textContent="";
  const id=dmId(u), had=S.dms.find(x=>x.id===id), last={uid:S.uid, t:t.replace(/\s+/g," ").slice(0,80)};
  try{
    inp.value=""; chatCount();
    const b=writeBatch(S.db), ref=doc(S.db,"dm",id);
    if(had) b.update(ref, {at:serverTimestamp(), last, [`rd.${S.uid}`]:serverTimestamp()});
    else b.set(ref, {u:[S.uid,u].sort(), at:serverTimestamp(), last, rd:{[S.uid]:serverTimestamp()}, bl:{}});
    b.set(doc(collection(S.db,"dm",id,"m")), {uid:S.uid, t, at:serverTimestamp()});
    await b.commit();
    if(!S.dmMsgUnsub) watchThread();
  }catch(e){ inp.value=inp.value||t; chatCount(); msg.textContent = e?.code==="permission-denied" ? "Gönderilemedi. Bu konuşmada engel olabilir ya da sayfayı yenilemen gerekebilir." : "Gönderilemedi, bağlantını kontrol edip tekrar dene."; }
  btn.disabled=false; inp.focus();
}
$("#chTabs").addEventListener("click", async e => {
  const t=e.target.closest("[data-cht]"); if(t) return setChMode(t.dataset.cht);
  if(e.target.closest("#dmBlock")){ const d=S.dms.find(x=>x.id===dmId(S.dmWith)); if(!d) return; const on=!d.bl?.[S.uid];
    try{ await updateDoc(doc(S.db,"dm",d.id), {[`bl.${S.uid}`]: on ? true : deleteField()}); toast(on?"Engellendi. Artık birbirinize mesaj gönderemezsiniz.":"Engel kaldırıldı."); }catch(x){ toast("Kaydedilemedi."); } }
});
document.addEventListener("visibilitychange", ()=>{ if(!document.hidden && S.chatOpen && S.chMode==="dm") markDMRead(); });

// Şifre sıfırlama isteğinin sonucunu bekle (GitHub görevi birkaç dakikada bir çalışır)
const RESET_MSG = {
  ok:      ["ok",   "Şifren değişti. Yeni şifrenle giriş yapabilirsin."],
  wrong:   ["bad",  "Takım ya da oyuncu tutmadı. Tekrar deneyebilirsin (3 yanlıştan sonra 1 saat beklenir)."],
  badcode: ["bad",  "Maildeki kod tutmadı. Tekrar deneyebilirsin (3 yanlıştan sonra kod geçersiz olur, 1 saat sonra yenisini isteyebilirsin)."],
  expired: ["bad",  "Kodun süresi dolmuş. Yeni bir kod iste."],
  locked:  ["bad",  "Çok fazla yanlış deneme oldu. 1 saat sonra tekrar dene."],
  nouser:  ["bad",  "Bu adla bir oyuncu bulunamadı. Adı kayıttaki gibi yazdığından emin ol."],
  nosetup: ["bad",  "Bu hesapta güvenlik sorusu yok. Oyunu kuran kişiden yardım iste."],
  weak:    ["bad",  "Bu şifre çok kolay tahmin edilir; başka bir şifre seç."],
  error:   ["bad",  "İstek işlenemedi. Tekrar dene."]
};
let resetTimer=null;
function showResetWait(){
  let rq=null; try{ rq=JSON.parse(localStorage.getItem("resetReq")||"null"); }catch(e){}
  if(!rq) return;
  if(Date.now()-rq.t > 6*36e5){ try{localStorage.removeItem("resetReq");}catch(e){} return; }
  $("#authForm").classList.add("hide"); $("#authMode").classList.add("hide");
  const box=$("#resetWait"); box.classList.remove("hide");
  const done = () => { clearTimeout(resetTimer); try{localStorage.removeItem("resetReq");}catch(e){} };
  const back = (keep) => { clearTimeout(resetTimer); if(!keep) done(); box.classList.add("hide"); $("#authForm").classList.remove("hide"); $("#authMode").classList.remove("hide"); $("#inName").value=rq.name; $("#inPin").value=""; setAuthMode("login"); };
  const paint = st => {
    const m = st && RESET_MSG[st];
    box.innerHTML = m
      ? `<div class="reset-box ${m[0]}"><b>${m[0]==="ok"?"✓ Tamam":"Olmadı"}</b><p>${m[1]}</p></div><button class="btn-primary" id="rwBack" type="button">${m[0]==="ok"?"Giriş yap":"Geri dön"}</button>`
      : `<div class="reset-box"><div class="spin"></div><b>İsteğin alındı</b><p>Yeni şifren genelde 1-2 dakika içinde geçerli olur. Bu sayfayı açık bırakabilir ya da sonra dönebilirsin, sonuç burada görünür.</p></div><button class="linkish" id="rwBack" type="button">Girişe dön</button>`;
    $("#rwBack").onclick = () => m ? (back(false), m[0]!=="ok" && st!=="locked" && setAuthMode("reset")) : back(true);
    if(m) done();
  };
  paint(null);
  const poll = async () => {
    try{ const r=await getDoc(doc(S.db,"resetStatus",rq.id)); if(r.exists()){ paint(r.data().state); return; } }catch(e){}
    resetTimer=setTimeout(poll, 20e3);
  };
  poll();
}
$("#me").onclick=()=>openProfile();
$("#srch").onclick=()=>openSearch();
// Arama: ligdeki kişiler, NBA takımları ve oyuncular
async function openSearch(){
  openSheet(`<h3 id="shTitle">Ara</h3><input class="search" id="gSearch" placeholder="Kişi, takım ya da oyuncu" autocomplete="off"><div id="gRes" class="pl-list"></div>`);
  const inp=$("#gSearch"); setTimeout(()=>inp.focus(),60);
  await allPlayers().catch(()=>{});
  const norm=v=>(v||"").toLocaleLowerCase("tr").normalize("NFD").replace(/[\u0300-\u036f]/g,"").replace(/ı/g,"i");
  const paint=()=>{ const q=norm(inp.value.trim()); const el=$("#gRes"); if(!el) return;
    if(q.length<2){ el.innerHTML=YE()?yAraBos():'<p class="muted">En az 2 harf yaz.</p>'; return; }
    const ppl=S.order.filter(u=>norm(pname(u)).includes(q)||norm(S.players[u]?.club).includes(q)).slice(0,5);
    const tms=(ALLP?.teams||[]).filter(t=>norm(t.n).includes(q)||norm(t.a)===q).slice(0,5);
    const pls=(ALLP?.players||[]).filter(x=>norm(x.n).includes(q)).slice(0,10);
    el.innerHTML = (ppl.length?`<div class="row-lbl">Ligdekiler</div>`+ppl.map(u=>`<button class="plr" data-gu="${u}">${avatar(u,"sm")}<span class="pi"><b>${esc(pname(u))}</b><small>${esc(S.players[u]?.club||"")}</small></span></button>`).join(""):"")
      + (tms.length?`<div class="row-lbl">Takımlar</div>`+tms.map(t=>`<button class="plr" data-tp="${t.a}"><img src="${LOGO_SMALL(t.a)}" alt=""><span class="pi"><b>${esc(t.n)}</b></span></button>`).join(""):"")
      + (pls.length?`<div class="row-lbl">Oyuncular</div>`+pls.map(x=>`<button class="plr" data-ath="${x.id}" data-athn="${esc(x.n)}" data-atht="${x.t}"><img src="${FACE(x.id)}" alt="" loading="lazy"><span class="pi"><b>${esc(x.n)}</b><small>${x.t}</small></span></button>`).join(""):"")
      || '<p class="muted">Sonuç yok.</p>'; };
  inp.oninput=paint; paint();
  $("#gRes").addEventListener("click", e=>{ const b=e.target.closest("[data-gu]"); if(b) openProf(b.dataset.gu); });
}
async function saveProfile(patch){
  const me=S.players[S.uid]; const old={...me};
  Object.assign(me, patch); applyTheme(); render(); paintProfile();
  try{ await updateDoc(doc(S.db,"players",S.uid), patch); }
  catch(e){ Object.assign(me, old); applyTheme(); render(); paintProfile(); toast("Kaydedilemedi, tekrar dene."); }
}
function paintMail(){
  const inp=$("#pfMail"); if(!inp) return;
  const email=inp.value.trim(), ver=!!(S.contact?.verified && S.contact.email===email);
  $("#pfMailSt").innerHTML = !email ? "" : ver ? '<span class="ok">✓ Onaylı</span>' : '<span class="need">Onaylanmadı</span>';
  $("#pfSendCode").classList.toggle("hide", !email || ver || S.otpSentTo===email);
  $("#pfOtp").classList.toggle("hide", ver || !S.otpSentTo || S.otpSentTo!==email);
}
function openProfile(tab="ozet"){ openProf(S.uid, tab); }
function paintProfile(){
  const box=$("#prof"); if(!box) return;
  const me=S.players[S.uid]||{};
  const usedBy = c => S.order.filter(u=>u!==S.uid && S.players[u]?.color===c).map(pname);
  const teams = ALLP?.teams || Object.keys(TEAM_COL).map(a=>({a,n:a}));
  const myInv=invitedBy(S.uid);
  box.innerHTML = `${!BETA.on && !UI_EN?`<div class="pf-sec"><h4>✨ Yeni görünüm</h4><small class="muted" style="display:block;margin:0 0 8px">Sitenin yeni tasarımına geçebilirsin. Tahminlerin, puanların, her şey aynı kalır; istediğin zaman Daha fazla › Eski görünüm ile geri dönersin.</small><button class="btn" id="pfNewUI" type="button" style="width:100%">Yeni görünüme geç</button></div>`:""}
    <div class="pf-sec pf-auto"><h4>🤖 Otomatik tahmin <span class="pf-st ${me.autoPick?"on":""}">${me.autoPick?"Açık":"Kapalı"}</span></h4><small class="muted" style="margin:0 0 8px;display:block">Bir gece hiç tahmin yapmazsan (maç, banko, günün oyuncusu, soru) her maçta ${FAVN} senin yerine seçilir; doğru çıkan her 2 kazanan 1 puan. Fark, skorer ve banko yoktur.</small>
      <div class="seg2"><button data-ap="1" aria-pressed="${!!me.autoPick}">Açık</button><button data-ap="0" aria-pressed="${!me.autoPick}">Kapalı</button></div></div>
    <div class="pf-sec"><h4>Arkadaşını davet et</h4><small class="muted">Linkinle katılan herkes profilinde "Lige getirdiği" olarak görünür.${myInv.length?` Şimdiye kadar ${myInv.length} kişi getirdin: ${myInv.map(x=>esc(pname(x))).join(", ")}.`:""}</small>
      <button class="btn" id="pfInvite" type="button" style="margin-top:8px">${ICON.link}Davet linkimi paylaş</button><small class="muted" id="pfInvMsg"></small></div>
    <div class="pf-sec"><h4>Gerçek adın</h4><small class="muted">Sıralamada en üstte görünen ad; giriş yaparken de bunu yazarsın. Takma ad için aşağıdaki takım adını kullan.</small>
      <div class="adm-row" style="margin-top:6px"><input id="pfName" class="adm-in" maxlength="40" autocapitalize="words" value="${esc(me.name||"")}"><button class="btn" id="pfNameSave" type="button">Değiştir</button></div>
      <small class="err" id="pfNameErr"></small></div>
    ${IS_EL?`<div class="pf-sec pf-el"><h4>EuroLeague profilin</h4><small class="muted" style="display:block;margin:0 0 8px">Bu ligde görünen takım adın, avatarın, rengin ve favori EuroLeague takımın. NBA profilin bundan etkilenmez.</small><div class="el-card" style="--pc:${elCol(S.uid)}">${elAvatar(S.uid,"lg")}<span><b style="color:${elCol(S.uid)}">${esc(S.elMe?.club||pname(S.uid))}</b><small>${esc(EL_NICK[S.elMe?.favTeam]||"")}</small></span></div><div class="b-two" style="margin-top:8px"><button class="btn" type="button" id="pfElEdit">Düzenle</button><button class="btn" type="button" id="pfElHome">Lig ayarları</button></div></div>`:""}
    <div class="pf-sec ${IS_EL?"hide pf-nba":""}"><h4>Takım adın</h4><small class="muted">Ligdeki takma adın: sıralamada ve profilinde gerçek adının altında görünür (ör. Kyle Korver Sevenler Derneği). En fazla 40 karakter; küfür, argo ve hakaret yazılamaz.</small>
      <div class="adm-row" style="margin-top:6px"><input id="pfClub" class="adm-in" maxlength="40" placeholder="Ör. Kyle Korver Sevenler Derneği" value="${esc(me.club||"")}"><button class="btn" id="pfClubSave" type="button">Kaydet</button></div>
      <small class="err" id="pfClubErr"></small></div>
    <div class="pf-sec"><h4>Hakkında</h4><small class="muted">Profilinde adının altında görünür. En fazla 60 karakter; küfür, argo ve hakaret yazılamaz.</small>
      <div class="adm-row" style="margin-top:6px"><input id="pfBio" class="adm-in" maxlength="60" placeholder="Ör. Lakers'tan ölürüm" value="${esc(me.bio||"")}"><button class="btn" id="pfBioSave" type="button">Kaydet</button></div>
      <small class="err" id="pfBioErr"></small></div>
    <div class="pf-sec ${IS_EL?"hide pf-nba":""}"><h4>Rengin</h4><div class="pf-colors">${(BETA.on?PKEYS:PKEYS.slice(0,10)).map(c=>{ const u=usedBy(c); return `<button class="pf-col" data-col="${c}" style="--c:var(--${c})" aria-pressed="${col(S.uid)===`var(--${c})`}" title="${u.length?esc(u.join(", "))+" de kullanıyor":""}">${u.length?"<i></i>":""}</button>`; }).join("")}</div>
      <small class="muted">Noktalı renkleri başka oyuncular da kullanıyor.</small></div>
    <div class="pf-sec ${IS_EL?"hide pf-nba":""}"><h4>Avatar</h4>
      <small class="muted" style="margin:0 0 8px;display:block">Avatarın bir basketbolcunun fotoğrafı olur.</small>
      <input class="search pf-avq" id="pfAvQ" placeholder="Oyuncu ara (ör. Curry)" autocomplete="off">
      <div class="pf-avs" id="pfAvs">${(()=>{ const cur=(/^p:(\w+)$/.exec(me.av||"")||[])[1]; const list=[...(cur && !STARS.some(x=>x[0]===cur) && !AV_EXTRA.some(x=>x[0]===cur) ? [[cur,(ALLP?.players||[]).find(x=>x.id===cur)?.n||""]] : []), ...AV_EXTRA, ...STARS];
        return list.map(([id,n])=>`<button class="pf-av" data-av="p:${id}" aria-pressed="${me.av===`p:${id}`}" title="${esc(n)}"><img src="${avHead(id)}" alt="" loading="lazy"><small>${esc(surname(n))}</small></button>`).join(""); })()}</div>
        <small class="muted">Liste: CBS Sports'un 2026-27 sezonu ilk 50 oyuncusu. Başka bir oyuncu için yukarıdan ara.</small>
      <h4 style="margin-top:14px;font-size:15px">WNBA <small class="muted" style="font-weight:600">2026 sezonunun en skorer 15 oyuncusu</small></h4>
      <div class="pf-avs" id="pfAvsW">${wnbaAvs("data-av", me.av)}</div>
      ${avImg(me.av)?`<button class="linkish" data-emo="" style="font-size:13px">Fotoğrafı kaldır</button>`:""}</div>
    <div class="pf-sec ${IS_EL?"hide pf-nba":""}"><h4>Favori takım</h4><small class="muted">Avatarının köşesinde küçük logosu görünür; site renklerini de buna göre seçebilirsin. Güvenlik sorusundan bağımsızdır.</small>
      <div class="pf-teams"><button class="pf-tm none" data-tm="" aria-pressed="${!me.favTeam}">Yok</button>${teams.map(t=>`<button class="pf-tm" data-tm="${t.a}" aria-pressed="${me.favTeam===t.a}" title="${esc(t.n)}"><img src="${LOGO_SMALL(t.a)}" alt="${esc(t.n)}"></button>`).join("")}</div></div>
    <div class="pf-sec ${IS_EL?"hide pf-nba":""}"><h4>Site renkleri</h4><div class="seg2 pf-theme"><button data-th="default" aria-pressed="${me.theme!=="team"}">Varsayılan</button><button data-th="team" aria-pressed="${me.theme==="team"}" ${me.favTeam?"":"disabled"}>Favori takımım</button></div>
      <small class="muted">${me.favTeam?"Üst alan ve vurgu renkleri takımının renklerine geçer. Yalnızca sende görünür.":"Önce bir favori takım seç."}</small></div>
    <div class="pf-sec"><h4>Hatırlatma maili</h4><small class="muted" style="margin:0 0 8px">Günde en fazla bir özet maili gelir: akşam 21.00'de (ilk maç daha erkense maçtan 1 saat önce) eksik tahminlerin, seçtiğin oyuncuların sakatlıkları ve uzun vade haberleri tek mailde. Özetten sonra acil bir şey çıkarsa (bu geceki seçimin oynamıyor, uzun vade kilidine birkaç saat kaldı) o gün en fazla bir ek mail gelir. Mail gelmesi için adresini bir kez onaylaman gerekir. Adresini yalnızca sen görürsün.</small>
      <div class="pf-mail"><input id="pfMail" type="email" inputmode="email" autocomplete="email" placeholder="ornek@gmail.com" value="${esc(S.contact?.email||"")}"><span class="mail-st" id="pfMailSt"></span></div>
      <div id="pfOtp" class="pf-otp hide"><small class="muted" id="pfOtpMsg"></small>
        <div class="adm-row"><input id="pfCode" class="adm-in otp-in" inputmode="numeric" maxlength="6" placeholder="6 haneli kod" autocomplete="one-time-code"><button class="btn" id="pfCodeOk" type="button">Onayla</button></div>
        <button class="linkish" id="pfResend" type="button">Kodu tekrar gönder</button></div>
      <button class="btn" id="pfSendCode" type="button" style="margin-top:8px">Onay kodu gönder</button>
      <label class="pf-sw pf-sw2"><input type="checkbox" id="pfRemind" ${S.contact?.remind?"checked":""}><span></span>Eksik tahmin ve sakatlık uyarıları</label>
      <label class="pf-sw pf-sw2"><input type="checkbox" id="pfWeekly" ${S.contact?.weekly?"checked":""}><span></span>Pazartesi günleri haftalık özet</label>
      <button class="btn" id="pfMailSave" style="margin-top:10px">Tercihleri kaydet</button><small class="muted" id="pfMailMsg"></small></div>
    <div class="pf-sec"><button class="btn admin-btn" id="histBtn" type="button">${ICON.list}Tahmin geçmişim</button></div>
    ${S.isAdmin?`<div class="pf-sec"><button class="btn admin-btn" id="adminBtn" type="button">${ICON.tools}Yönetim paneli</button></div>`:""}
    <div class="pf-sec pf-acts"><button class="btn" id="secChange">Güvenlik sorusunu değiştir</button><button class="btn" id="logout">Çıkış yap</button></div>
    ${isStandalone()?"":`<div class="pf-sec"><h4>Ana ekrana ekle</h4><small class="muted" style="display:block;margin:0 0 8px">Siteyi telefonunun ana ekranına uygulama gibi ekle; tek dokunuşla tam ekran açılır.</small><button class="btn" id="pfInstall" type="button">📲 Nasıl eklenir?</button></div>`}
    ${S.isAdmin?"":`<div class="pf-sec pf-del"><h4>Profilimi sil</h4><small class="muted" style="display:block;margin:0 0 8px">Hesabın, bütün tahminlerin, uzun vade seçimlerin, sohbet mesajların ve mail adresin <b>kalıcı olarak</b> silinir; puan tablosundan çıkarsın. Geri alınamaz. Aynı adla sonra yeniden kayıt olabilirsin.</small>
      <div class="adm-row"><input id="pfDelOk" class="adm-in" maxlength="40" autocomplete="off" placeholder="Onay için adını yaz: ${esc(me.name||"")}"><button class="btn danger" id="pfDel" type="button">Profilimi sil</button></div>
      <small class="err" id="pfDelErr"></small></div>`}`;
  if(!ALLP) allPlayers().then(()=>paintProfile()).catch(()=>{});
  box.onclick = e => {
    const c=e.target.closest("[data-col]"); if(c) return saveProfile({color:c.dataset.col});
    const av=e.target.closest("[data-av]"); if(av) return saveProfile({av:av.dataset.av, emoji:""});
    const m=e.target.closest("[data-emo]"); if(m) return saveProfile({emoji:m.dataset.emo, av:""});
    const t=e.target.closest("[data-tm]"); if(t) return saveProfile(t.dataset.tm ? {favTeam:t.dataset.tm} : {favTeam:"", theme:"default"});
    const h=e.target.closest("[data-th]"); if(h && !h.disabled) return saveProfile({theme:h.dataset.th});
    const ap=e.target.closest("[data-ap]"); if(ap) return saveProfile({autoPick: ap.dataset.ap==="1"});
  };
  $("#pfAvQ")?.addEventListener("input", e=>{ const q=slug(e.target.value||""); const box2=$("#pfAvs"); if(!box2) return;
    const list = q.length<2 ? STARS : (ALLP?.players||[]).filter(x=>slug(x.n).includes(q)).slice(0,30).map(x=>[x.id,x.n]);
    box2.innerHTML = list.map(([id,n])=>`<button class="pf-av" data-av="p:${id}" title="${esc(n)}"><img src="${avHead(id)}" alt="" loading="lazy"><small>${esc(surname(n))}</small></button>`).join("") || '<p class="muted">Oyuncu bulunamadı.</p>'; });
  $("#pfNewUI")?.addEventListener("click", ()=>switchUI(true));
  $("#secChange").onclick=()=>openRecoverySheet(false);
  $("#pfElEdit")?.addEventListener("click", ()=>{ openSheet(`<p class="muted">Yükleniyor…</p>`); elSetup(0); });
  $("#pfElHome")?.addEventListener("click", ()=>openEL());
  $("#adminBtn")?.addEventListener("click", openAdmin);
  $("#histBtn").onclick = () => openHistory();
  $("#pfInvite").onclick = () => shareInvite($("#pfInvMsg"));
  $("#pfClub").oninput = () => { const v=$("#pfClub").value.trim().replace(/\s+/g," "); $("#pfClubErr").textContent = v ? (clubProblem(v)||"") : ""; };
  $("#pfNameSave").onclick = () => renameMe($("#pfName").value.trim(), $("#pfNameErr"));
  $("#pfClubSave").onclick = async () => {
    const v=$("#pfClub").value.trim().replace(/\s+/g," "); const p=clubProblem(v);
    if(p) return $("#pfClubErr").textContent=p;
    $("#pfClubErr").textContent=""; await saveProfile({club:v}); toast(v?"Takım adın kaydedildi.":"Takım adın kaldırıldı.");
  };
  $("#pfBioSave").onclick = async () => {
    const v=$("#pfBio").value.trim().replace(/\s+/g," ");
    if(v.length>60) return $("#pfBioErr").textContent="En fazla 60 karakter.";
    if(v && (textProblem(v) || bioProblem(v))) return $("#pfBioErr").textContent="Küfür, argo ya da hakaret içeremez.";
    $("#pfBioErr").textContent=""; await saveProfile({bio:v}); toast(v?"Hakkında yazın kaydedildi.":"Hakkında yazın kaldırıldı.");
  };
  $("#logout").onclick=async()=>{ closeSheet(); S.contact=null; await signOut(S.auth); applyTheme(); };
  $("#pfInstall")?.addEventListener("click", ()=>showInstallHelp());
  $("#pfDel")?.addEventListener("click", ()=>{
    const v=($("#pfDelOk").value||"").trim(), nm=(S.players[S.uid]?.name||"").trim();
    if(!nm || v.toLocaleLowerCase("tr")!==nm.toLocaleLowerCase("tr")){ $("#pfDelErr").textContent=`Onaylamak için kutuya adını (${nm}) yaz.`; return; }
    confirmBtn($("#pfDel"), "Emin misin? Tekrar dokun", async()=>{
      try{ await setDoc(doc(S.db,"deleteReq",S.uid), {at:serverTimestamp()});
        closeSheet(); toast("Profilin siliniyor; yarım dakika içinde tamamen kaldırılır. Görüşmek üzere!", 5000);
        setTimeout(async()=>{ S.contact=null; try{ await signOut(S.auth); }catch(e){} applyTheme(); }, 1500);
      }catch(e){ $("#pfDelErr").textContent="İstek gönderilemedi, tekrar dene."; } });
  });
  if(!S.contact && !S.contactLoading){
    S.contactLoading=true;
    getDoc(doc(S.db,"contacts",S.uid)).then(r=>{ S.contactLoading=false; S.contact = r.exists() ? r.data() : {email:"",remind:false}; if($("#pfMail")){ $("#pfMail").value=S.contact.email||""; $("#pfRemind").checked=!!S.contact.remind; $("#pfWeekly").checked=!!S.contact.weekly; paintMail(); } }).catch(()=>{ S.contactLoading=false; });
  }
  const contactData = (extra={}) => { const email=$("#pfMail").value.trim();
    const ver = !!(S.contact?.verified && S.contact.email===email);
    return {email, remind:$("#pfRemind").checked, weekly:$("#pfWeekly").checked, verified:ver, updatedAt:serverTimestamp(), ...extra}; };
  const validMail = e => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e);
  $("#pfMail").oninput = paintMail;
  $("#pfMailSave").onclick = async () => {
    const d=contactData(), msg=$("#pfMailMsg");
    if(d.email && !validMail(d.email)){ msg.textContent="E-posta adresi geçerli görünmüyor."; return; }
    if((d.remind||d.weekly) && !d.email){ msg.textContent="Önce bir e-posta adresi yaz."; return; }
    $("#pfMailSave").disabled=true;
    try{ await setDoc(doc(S.db,"contacts",S.uid), d); S.contact={...d};
      msg.textContent = !(d.remind||d.weekly) ? "Kaydedildi. Mail gelmeyecek." : d.verified ? "Kaydedildi." : "Kaydedildi. Mail gelmesi için adresini onaylaman gerekiyor."; paintMail(); }
    catch(e){ msg.textContent="Kaydedilemedi, tekrar dene."; }
    $("#pfMailSave").disabled=false;
  };
  const sendCode = async () => {
    const email=$("#pfMail").value.trim(), msg=$("#pfOtpMsg");
    if(!validMail(email)){ $("#pfMailMsg").textContent="Önce geçerli bir e-posta adresi yaz."; return; }
    $("#pfSendCode").disabled=true;
    try{
      const d=contactData(); await setDoc(doc(S.db,"contacts",S.uid), d); S.contact={...d};
      await setDoc(doc(S.db,"verifyReq",S.uid), {email, at:serverTimestamp()});
      S.otpSentTo=email; paintMail();
      msg.textContent=`Kod ${email} adresine gönderilecek. Genelde 1-2 dakika içinde gelir, gelince buraya yaz. Gereksiz klasörüne de bak.`;
    }catch(e){ $("#pfMailMsg").textContent="İstek gönderilemedi, tekrar dene."; }
    $("#pfSendCode").disabled=false;
  };
  $("#pfSendCode").onclick = sendCode;
  $("#pfResend").onclick = sendCode;
  $("#pfCodeOk").onclick = async () => {
    const code=$("#pfCode").value.trim(), msg=$("#pfOtpMsg");
    if(!/^\d{6}$/.test(code)){ msg.textContent="Kod 6 rakam olmalı."; return; }
    $("#pfCodeOk").disabled=true;
    try{ const d=contactData({verified:true, code}); await setDoc(doc(S.db,"contacts",S.uid), d); S.contact={...d, code:undefined}; S.otpSentTo=null;
      $("#pfMailMsg").textContent="E-posta adresin onaylandı."; paintMail(); renderBanners(); toast("E-posta adresin onaylandı."); }
    catch(e){ msg.textContent="Kod yanlış ya da süresi dolmuş. Tekrar dene ya da yeni kod iste."; }
    $("#pfCodeOk").disabled=false;
  };
  paintMail();
  if(BETA.on) betaSplitProf();
}
// Takım teması: üst alan ve vurgu rengi favori takımın renklerine geçer (yalnızca o oyuncuda)
function paintMe(){ const p=S.players[S.uid]||{}; const img=avImg(p.av); $("#me").innerHTML = img ? img.replace('class="av-img','class="me-img') : ("" || esc(pname(S.uid).slice(0,1).toLocaleUpperCase("tr"))); $("#me").style.setProperty("--pc", col(S.uid)); $("#me").classList.add("me-btn"); }
function applyTheme(){
  if(S.uid) paintMe();
  const r=document.documentElement.style, me=S.uid && S.players[S.uid];
  const keys=["--board","--board-2","--board-line","--amber","--amber-ink","--amber-soft","--on-amber"];
  const tc = me && me.theme==="team" && TEAM_COL[me.favTeam];
  if(!tc){ keys.forEach(k=>r.removeProperty(k)); $('meta[name="theme-color"]')?.setAttribute("content","#0f1620"); return; }
  const [c1,c2] = tc.map(h=>"#"+h);
  const acc = lum(tc[1]) > .12 && lum(tc[1]) < .85 ? c2 : lum(tc[0]) > .06 ? c1 : c2;
  const base = `color-mix(in srgb, ${c1} 32%, #070b10)`;
  r.setProperty("--board", base);
  r.setProperty("--board-2", `color-mix(in srgb, ${c1} 30%, #18222e)`);
  r.setProperty("--board-line", `color-mix(in srgb, ${c1} 35%, #2a3646)`);
  r.setProperty("--amber", acc);
  r.setProperty("--on-amber", lum(acc.slice(1)) > .28 ? "#1a1200" : "#fff");   // vurgu renginin üstündeki yazı okunsun
  // yazı olarak kullanılan vurgu rengi: zeminle en az 4.5 zıtlık olana kadar açılır (koyu tema) ya da koyulaşır (açık tema)
  r.setProperty("--amber-ink", readableOn(acc, isDark() ? ["18212c","10161e"] : ["ffffff","eef1f4"]));
  r.setProperty("--amber-soft", `color-mix(in srgb, ${acc} 18%, var(--panel))`);
  // tarayıcı çubuğunun rengi
  const n=parseInt(tc[0],16), mix=v=>Math.round(v*.32+ [7,11,16][mixi++]*.68); let mixi=0;
  $('meta[name="theme-color"]')?.setAttribute("content", "#"+[n>>16&255,n>>8&255,n&255].map(v=>mix(v).toString(16).padStart(2,"0")).join(""));
}

/* ====================================================== yönetim paneli (yalnızca yönetici) */
// İki adımlı onay: ilk dokunuşta düğme "Emin misin?" olur, 4 sn içinde ikinci dokunuş işi yapar
function confirmBtn(btn, label, fn){
  if(btn.dataset.armed){ delete btn.dataset.armed; clearTimeout(btn._t); fn(); return; }
  const old=btn.textContent; btn.dataset.armed="1"; btn.textContent=label; btn.classList.add("armed");
  btn._t=setTimeout(()=>{ delete btn.dataset.armed; btn.textContent=old; btn.classList.remove("armed"); }, 4000);
}
// ---- Maç kilidini uzatma ve oyuncu adına geç tahmin (yönetici) ----
// Kilit uzatmalarını bir gecenin maçlarına uygula: lockExt/{maçId} o maçı, lockExt/{gün} gecenin kilidini (banko, günün oyuncusu, soru) uzatır
function applyExt(list){
  if(!list?.length) return; const day=usDay(list[0].nightBase), ne=S.lockExt?.[day]||0;
  for(const g of list){ g.extUntil=S.lockExt?.[g.id]||0; if(!g.nightLock0) g.nightLock0=g.nightLock;
    g.nightLock = ne>g.nightLock0.getTime() ? new Date(ne) : g.nightLock0; }
}
function watchLockExt(){
  if(S.extUn || !S.db) return;
  S.extUn = onSnapshot(collection(S.db,"lockExt"), snap=>{
    S.lockExt={}; snap.forEach(d=>{ const u=d.data().until?.toMillis?.(); if(u) S.lockExt[d.id]=u; });
    for(const D of Object.values(S.days||{})) applyExt(D?.games);
    try{ render(); if(BETA.on) betaRender(); }catch(e){}
    clearTimeout(S.extT); const nx=Math.min(...Object.values(S.lockExt).filter(u=>u>Date.now()), Infinity);
    if(nx<Infinity) S.extT=setTimeout(()=>{ try{ render(); if(BETA.on) betaRender(); }catch(e){} }, nx-Date.now()+500);
  }, ()=>{});
}
function admLockGames(){ const out=[];
  for(const d of [...new Set([S.today, S.day, shiftDay(S.today,-1)])]) for(const g of S.days[d]?.games||[]) out.push([d,g]);
  return out; }
async function paintAdmLock(){
  const box=$("#admLock"); if(!box) return; const gs=admLockGames();
  if(!gs.length){ box.innerHTML=`<h4>Maç kilidi ve geç tahmin</h4><p class="muted">Yüklü gecede maç yok.</p>`; return; }
  const sel=S.admG && gs.find(([,g])=>g.id===S.admG) ? S.admG : (gs.find(([,g])=>!started(g)) || gs[gs.length-1])[1].id;
  S.admG=sel; const [day,g]=gs.find(([,x])=>x.id===sel);
  const ext=S.lockExt?.[g.id], extOn=ext && ext>Date.now();
  box.innerHTML=`<h4>Maç kilidi ve geç tahmin</h4>
    <p class="muted" style="margin:0 0 8px">Teknik sorun olursa bir maçın kilidini birkaç dakika açabilir ya da oyuncu adına tahmin girebilirsin. Sürüm değişmez, herkese duyuru gitmez.</p>
    <select id="admG" class="adm-in">${gs.map(([d,x])=>`<option value="${x.id}"${x.id===sel?" selected":""}>${dayNice(d,{day:"numeric",month:"short"})} · ${esc(x.away.abbr)} @ ${esc(x.home.abbr)} · ${timeTR(x.start)}${S.lockExt?.[x.id]>Date.now()?" · açık":""}</option>`).join("")}</select>
    <p class="muted" style="margin:6px 0">${extOn?`Kilit uzatıldı: <b>${timeTR(new Date(ext))}</b>'e kadar tahmin açık.`:`Normal kilit ${timeTR(g.lock)}.`}</p>
    <div class="adm-row"><select id="admExtN" class="adm-in" style="width:auto">${[3,5,10,15,30].map(n=>`<option value="${n}"${n===5?" selected":""}>Şu andan ${n} dk</option>`).join("")}</select>
      <button class="btn" id="admExtGo" type="button">Kilidi aç</button>${ext?`<button class="btn danger" id="admExtOff" type="button">Kapat</button>`:""}</div>
    <small class="muted" id="admExtMsg">Açıkken oyuncular bu maça (başlamış olsa da) tahmin girebilir ve değiştirebilir; süre dolunca kendiliğinden kilitlenir.</small>
    <h4 style="margin-top:14px">Oyuncu adına tahmin</h4>
    <select id="admPU" class="adm-in">${S.order.map(u=>`<option value="${u}">${esc(pname(u))}</option>`).join("")}</select>
    <div class="adm-row" style="margin-top:8px"><select id="admPW" class="adm-in"><option value="${esc(g.away.abbr)}">${esc(g.away.abbr)} kazanır</option><option value="${esc(g.home.abbr)}">${esc(g.home.abbr)} kazanır</option></select>
      <input id="admPM" class="adm-in" type="number" min="1" max="40" inputmode="numeric" placeholder="Fark (1-40)" style="width:8em"></div>
    <select id="admPS" class="adm-in" style="margin-top:8px"><option value="">Skorer yükleniyor…</option></select>
    <button class="btn" id="admPGo" type="button" style="margin-top:8px;width:100%">Tahmini kaydet</button>
    <small class="muted" id="admPMsg">Kilitten sonra girilse de sayılır; puan bir sonraki güncellemede (en geç 1 saat) hesaplanır. Oyuncunun eski tahmini varsa üstüne yazılır.</small>
    <h4 style="margin-top:16px">Gecenin seçimleri (${dayNice(day,{day:"numeric",month:"short"})}): banko, günün oyuncusu, soru</h4>
    ${(()=>{ const ne=S.lockExt?.[day], g0=S.days[day]?.games?.[0];
      return `<p class="muted" style="margin:0 0 6px">${ne&&ne>Date.now()?`Gecenin kilidi uzatıldı: <b>${timeTR(new Date(ne))}</b>'e kadar açık.`:`Gecenin kilidi ${g0?timeTR(g0.nightLock0||g0.nightLock):"-"}.`}</p>`; })()}
    <div class="adm-row"><select id="admNExtN" class="adm-in" style="width:auto">${[3,5,10,15,30].map(n=>`<option value="${n}"${n===5?" selected":""}>Şu andan ${n} dk</option>`).join("")}</select>
      <button class="btn" id="admNExtGo" type="button">Gecenin kilidini aç</button>${S.lockExt?.[day]?`<button class="btn danger" id="admNExtOff" type="button">Kapat</button>`:""}</div>
    <small class="muted" id="admNExtMsg">Açıkken herkes banko, günün oyuncusu ve gecenin sorusunu seçip değiştirebilir.</small>
    <h4 style="margin-top:12px">Oyuncu adına gecenin seçimleri</h4>
    <select id="admDU" class="adm-in">${S.order.map(u=>`<option value="${u}">${esc(pname(u))}</option>`).join("")}</select>
    <label class="muted" style="display:block;margin:8px 0 2px">Banko</label>
    <select id="admDB" class="adm-in"><option value="">Değiştirme</option>${(S.days[day]?.games||[]).map(x=>`<option value="${x.id}">${esc(x.away.abbr)} @ ${esc(x.home.abbr)} · ${timeTR(x.start)}</option>`).join("")}</select>
    <label class="muted" style="display:block;margin:8px 0 2px">Günün oyuncusu</label>
    <select id="admDP" class="adm-in"><option value="">Değiştirme</option></select>
    <label class="muted" style="display:block;margin:8px 0 2px">Gecenin sorusu: ${esc(questionOf(day)?.t||"")}</label>
    <select id="admDQ" class="adm-in"><option value="">Değiştirme</option><option value="y">Evet</option><option value="n">Hayır</option></select>
    <button class="btn" id="admDGo" type="button" style="margin-top:8px;width:100%">Gecenin seçimlerini kaydet</button>
    <small class="muted" id="admDMsg">Yalnızca seçtiğin alanlar değişir; "Değiştirme" bırakılanlar oyuncunun eski seçimi olarak kalır.</small>`;
  $("#admG").onchange=e=>{ S.admG=e.target.value; paintAdmLock(); };
  $("#admExtGo").onclick=async()=>{ const n=+$("#admExtN").value;
    try{ await setDoc(doc(S.db,"lockExt",g.id), {until:Timestamp.fromMillis(Date.now()+n*6e4), by:S.uid, at:serverTimestamp()}); toast(`${g.away.abbr}-${g.home.abbr} ${n} dk açık.`); paintAdmLock(); }
    catch(e){ $("#admExtMsg").textContent="Açılamadı: "+(e.code||e.message||"hata"); } };
  $("#admExtOff")?.addEventListener("click", async()=>{ try{ await deleteDoc(doc(S.db,"lockExt",g.id)); toast("Uzatma kaldırıldı."); paintAdmLock(); }catch(e){ $("#admExtMsg").textContent="Kaldırılamadı."; } });
  // skorer listesi: iki takımın kadrosu
  Promise.all([loadRoster(g.away).catch(()=>[]), loadRoster(g.home).catch(()=>[])]).then(([a,h])=>{ const ps=$("#admPS"); if(!ps) return;
    ps.innerHTML=`<option value="">Skorer seç</option>`+[...a,...h].map(p=>`<option value="${esc(p.id)}" data-n="${esc(p.name)}">${esc(p.team)} · ${esc(p.name)}</option>`).join(""); fillAdm(); });
  const fillAdm=async()=>{ const u=$("#admPU")?.value; if(!u) return;
    let p=null; try{ const r=await getDoc(doc(S.db,"picks",`${g.id}_${u}`)); p=r.exists()?r.data():null; }catch(e){}
    if(!$("#admPW")) return; S.admPrev=p;
    if(p){ $("#admPW").value=p.winner; $("#admPM").value=p.margin; if(p.scorerId) $("#admPS").value=p.scorerId; $("#admPMsg").textContent=`Mevcut tahmini: ${p.winner} ${p.margin} fark, ${p.scorerName||"skorer yok"}${p.by?" (yönetici girdi)":""}.`; }
    else { $("#admPM").value=""; $("#admPMsg").textContent="Bu maça kayıtlı tahmini yok (ya da kilitlenmeden görünmüyor)."; } };
  $("#admPU").onchange=fillAdm;
  $("#admPGo").onclick=async()=>{ const u=$("#admPU").value, w=$("#admPW").value, m=parseInt($("#admPM").value,10), o=$("#admPS").selectedOptions[0];
    if(!(m>=1 && m<=40)) return void($("#admPMsg").textContent="Farkı 1 ile 40 arasında yaz.");
    if(!o?.value) return void($("#admPMsg").textContent="Skoreri seç.");
    const prev=S.admPrev?.uid===u && S.admPrev?.gameId===g.id ? S.admPrev : null;
    const data={uid:u, gameId:g.id, day, start:prev?.start || Timestamp.fromDate(g.lockBase), winner:w, margin:String(m), scorerId:o.value, scorerName:o.dataset.n.slice(0,60), updatedAt:serverTimestamp(), by:S.uid};
    try{ await setDoc(doc(S.db,"picks",`${g.id}_${u}`), data); $("#admPMsg").textContent=`Kaydedildi: ${pname(u)} · ${w} ${m} fark · ${o.dataset.n}.`; toast("Tahmin kaydedildi.");
      const D=S.days[day]; if(D?.picks){ (D.picks[g.id] ||= {})[u]={...data, updatedAt:Timestamp.now(), _locked:started(g)}; } }
    catch(e){ $("#admPMsg").textContent="Kaydedilemedi: "+(e.code||e.message||"hata"); } };
  // ---- gecenin seçimleri
  $("#admNExtGo").onclick=async()=>{ const n=+$("#admNExtN").value;
    try{ await setDoc(doc(S.db,"lockExt",day), {until:Timestamp.fromMillis(Date.now()+n*6e4), by:S.uid, at:serverTimestamp()}); toast(`Gecenin kilidi ${n} dk açık.`); paintAdmLock(); }
    catch(e){ $("#admNExtMsg").textContent="Açılamadı: "+(e.code||e.message||"hata"); } };
  $("#admNExtOff")?.addEventListener("click", async()=>{ try{ await deleteDoc(doc(S.db,"lockExt",day)); toast("Uzatma kaldırıldı."); paintAdmLock(); }catch(e){ $("#admNExtMsg").textContent="Kaldırılamadı."; } });
  const nightGames=S.days[day]?.games||[];
  Promise.all(nightGames.flatMap(x=>[loadRoster(x.away).catch(()=>[]), loadRoster(x.home).catch(()=>[])])).then(rs=>{ const el=$("#admDP"); if(!el) return;
    const all=rs.flat().sort((a,b)=>a.team.localeCompare(b.team)||a.name.localeCompare(b.name,"tr"));
    el.innerHTML=`<option value="">Değiştirme</option>`+all.map(p=>`<option value="${esc(p.id)}" data-n="${esc(p.name)}">${esc(p.team)} · ${esc(p.name)}</option>`).join(""); fillDaily(); });
  const fillDaily=async()=>{ const u=$("#admDU")?.value; if(!u) return; let d=null;
    try{ const r=await getDoc(dailyRef(day,u)); d=r.exists()?r.data():null; }catch(e){}
    S.admDaily={u, d}; if(!$("#admDMsg")) return;
    const cg=nightGames.find(x=>x.id===d?.confGame);
    $("#admDMsg").textContent = d ? `Mevcut: banko ${cg?cg.away.abbr+" @ "+cg.home.abbr:"yok"} · günün oyuncusu ${d.dayPlayerName||"yok"} · soru ${d.q==="y"?"Evet":d.q==="n"?"Hayır":"yok"}${d.by?" (yönetici girdi)":""}.` : "Bu geceye kayıtlı seçimi yok (ya da kilitlenmeden görünmüyor).";
  };
  $("#admDU").onchange=fillDaily;
  $("#admDGo").onclick=async()=>{ const u=$("#admDU").value, bg=$("#admDB").value, po=$("#admDP").selectedOptions[0], q=$("#admDQ").value;
    if(!bg && !po?.value && !q) return void($("#admDMsg").textContent="En az bir alan seç.");
    const old=S.admDaily?.u===u ? (S.admDaily.d||{}) : {};
    const first=Math.min(...nightGames.map(x=>x.start.getTime()));
    const data={uid:u, day, firstStart:old.firstStart||Timestamp.fromMillis(first), by:S.uid};
    for(const k of ["confGame","confStart","confAt","dayPlayerId","dayPlayerName","dayAt","q","qAt"]) if(old[k]!==undefined) data[k]=old[k];
    if(bg){ const x=nightGames.find(y=>y.id===bg); data.confGame=bg; data.confStart=Timestamp.fromDate(x.nightBase); data.confAt=serverTimestamp(); }
    if(po?.value){ data.dayPlayerId=po.value; data.dayPlayerName=po.dataset.n.slice(0,60); data.dayAt=serverTimestamp(); }
    if(q){ data.q=q; data.qAt=serverTimestamp(); }
    try{ await setDoc(dailyRef(day,u), data); toast("Gecenin seçimleri kaydedildi."); await fillDaily();
      const D=S.days[day]; if(D?.daily) D.daily[u]={...data, confAt:data.confAt&&Timestamp.now(), dayAt:data.dayAt&&Timestamp.now(), qAt:data.qAt&&Timestamp.now()}; }
    catch(e){ $("#admDMsg").textContent="Kaydedilemedi: "+(e.code||e.message||"hata"); } };
}
async function openAdmin(){
  S.sheetLocked=false;
  openSheet(`<h3 id="shTitle">Yönetim paneli</h3><p class="muted">Bu bölümü yalnızca sen görüyorsun.</p><button class="btn" id="admBeta" type="button" style="width:100%;margin:4px 0 10px">Yeni görünüm (kapalı beta): <b>${betaAllowed()?"Açık":"Kapalı"}</b> · ${betaAllowed()?"kapat":"aç"}</button><div id="adm"><p class="muted">Yükleniyor…</p></div>`);
  $("#admBeta").onclick=()=>switchUI(!betaAllowed());
  let banned=[];
  try{ const snap=await getDocs(collection(S.db,"banned")); snap.forEach(x=>banned.push({uid:x.id,...x.data()})); }catch(e){}
  await loadLeague();
  try{ S.purge=(await getDoc(doc(S.db,"league","purge"))).data()||null; }catch(e){}
  const st=leagueStart(), hist=S.league?.history||[];
  const first=S.days[S.today]?.games.some(started);
  const opts=[[first?shiftDay(S.today,1):S.today, first?"Yarın geceden":"Bu geceden"], [shiftDay(S.today,first?2:1), first?"Öbür geceden":"Yarın geceden"]];
  const tot=seasonTotals();
  // oyuncu durumu: son tahmin gecesi, takım adı, mail onayı
  const cts={}; await Promise.all(S.order.map(u=>getDoc(doc(S.db,"contacts",u)).then(r=>{ cts[u]=r.exists()?r.data():null; }).catch(()=>{})));
  const lastDay=u=>Object.keys(S.arch.scores.days||{}).filter(d=>S.arch.scores.days[d][u]?.n).sort().pop();
  const lastNight=allDays().find(d=>S.arch.scores.days?.[d]); const played=lastNight?S.order.filter(u=>S.arch.scores.days[lastNight]?.[u]?.n).length:0;
  let reports=[]; try{ const snap=await getDocs(collection(S.db,"reports")); snap.forEach(x=>reports.push({id:x.id,...x.data()})); }catch(e){}
  reports.sort((a,b)=>(b.at?.toMillis?.()||0)-(a.at?.toMillis?.()||0));
  const summary = `<div class="pf-sec"><h4>Durum</h4><p class="muted" style="margin:0 0 8px">${lastNight?`Son gece (${dayNice(lastNight,{day:"numeric",month:"short"})}) ${played}/${S.order.length} oyuncu tahmin yaptı.`:""}</p>
      <div class="adm-sum">${S.order.map(u=>{ const ld=lastDay(u), gap=ld?Math.round((parseYmd(S.today)-parseYmd(ld))/864e5):null, c=cts[u];
        return `<div class="adm-s"><span><b style="color:${col(u)}">${esc(pname(u))}</b><small>${esc(S.players[u].club||"takım adı yok")}</small></span>
          <span class="${gap==null||gap>3?"bad":gap>1?"warn":"ok"}">${gap==null?"hiç oynamadı":gap===0?"bu gece":gap===1?"dün":gap+" gündür yok"}</span>
          <span class="${c?.verified?"ok":"bad"}">${c?.verified?"mail onaylı":c?.email?"mail onaysız":"mail yok"}</span>
          <span class="muted">${(()=>{ const nights=Object.values(S.arch.scores.days||{}).filter(r=>r[u]?.n).length, sn=S.players[u]?.seen; const ago=sn?Math.round((Date.now()-sn)/36e5):null;
            return `${nights} gece oynadı · son giriş ${ago==null?"bilinmiyor":ago<1?"az önce":ago<24?ago+" sa önce":Math.round(ago/24)+" gün önce"}${S.players[u]?.autoPick?" · otomatik tahmin açık":""}`; })()}</span></div>`; }).join("")}</div></div>
    <div class="pf-sec"><h4>İstekler ve sorunlar ${reports.length?`<span class="pill-n">${reports.length}</span>`:""}</h4>${reports.length?reports.map(r=>`<div class="adm-rep"><div><b style="color:${col(r.uid)}">${esc(pname(r.uid))}</b> <span class="pill-k">${esc((REP_KINDS.find(x=>x[0]===r.kind)||REP_KINDS[0])[1])}</span> <small class="muted">${r.at?.toDate?r.at.toDate().toLocaleString(LOC,{timeZone:TZ,day:"numeric",month:"short",hour:"2-digit",minute:"2-digit"}):""} · ${esc(r.v||"")} · ${esc(r.tab||"")}</small></div><p>${esc(r.text||"")}</p><small class="muted">${esc(r.ua||"")}</small><button class="btn sm danger" data-repdel="${esc(r.id)}" type="button">Çözüldü, sil</button></div>`).join(""):'<small class="muted">Bildirim yok.</small>'}</div>`;
  $("#adm").innerHTML = summary + `
    <div class="pf-sec"><h4>Lig</h4>
      <p class="muted" style="margin:0 0 8px">Şu anki lig <b>${dayNice(st,{day:"numeric",month:"long"})}</b> gecesinden beri sayılıyor${hist.length?`, ${hist.length} geçmiş lig var`:""}.</p>
      <p style="margin:0 0 8px;font-size:14px">Ligi sıfırlarsan bütün puanlar, rozetler ve istatistikler seçtiğin geceden itibaren sıfırdan sayılır. Şu anki puan durumu "Geçmiş ligler"e kaydedilir, tahminler silinmez.</p>
      <div class="adm-row"><select id="admStart" class="adm-in">${opts.map(([d,l])=>`<option value="${d}">${l} (${dayNice(d,{day:"numeric",month:"long"})})</option>`).join("")}<option value="custom">Başka bir gece…</option></select>
      <input type="date" id="admDate" class="adm-in hide"></div>
      <input id="admSeason" class="adm-in" maxlength="40" placeholder="Biten dönemin adı (ör. 2026 sonbaharı)" style="margin:8px 0">
      <label class="adm-trial"><input type="checkbox" id="admTrialOn"> Deneme haftası olarak başlat; puanlar şu tarihten sonra kendiliğinden sıfırlansın:</label>
      <input type="date" id="admTrialEnd" class="adm-in hide" style="margin:6px 0 8px">
      <button class="btn danger" id="admReset" type="button">Ligi sıfırla / yeni sezon</button><small class="muted" id="admResetMsg"></small>
      ${trialOf()?`<p class="muted" style="margin:10px 0 0">🧪 Deneme haftası ${dayNice(trialOf().end,{day:"numeric",month:"long"})} gecesi bitiyor; ${dayNice(shiftDay(trialOf().end,1),{day:"numeric",month:"long"})} sabahı lig kendiliğinden sıfırlanır.</p>`:""}</div>
    <div class="pf-sec"><h4>Herkesi sil (yeniden kayıt)</h4>
      <p style="margin:0 0 8px;font-size:14px">Senin ve yöneticilerin dışındaki <b>bütün oyuncuların hesabı ve verisi</b> (tahminler, uzun vade seçimleri, sohbet, mail adresleri) kalıcı olarak silinir; aynı adla yeniden kayıt olabilirler. Sohbet de tamamen temizlenir. <b>Geri alınamaz.</b></p>
      <div class="adm-row"><input id="admPurgeOk" class="adm-in" maxlength="10" placeholder='Onay için SİL yaz' autocomplete="off"><button class="btn danger" id="admPurge" type="button">Herkesi sil</button></div>
      <small class="muted" id="admPurgeMsg">${S.purge?.state==="pending"?"Silme isteği sırada; yarım dakika içinde yapılır.":S.purge?.state==="done"?`Son silme: ${S.purge.n||0} oyuncu silindi.`:S.purge?.state==="error"?"Son silme isteği yapılamadı.":""}</small></div>
    <div class="pf-sec"><h4>Oyuncular</h4><div class="adm-pl">${S.order.map(u=>`<div class="adm-p">${avatar(u,"sm")}<span><b>${esc(pname(u))}</b><small>${tot[u]??0} puan · ${new Date(S.players[u].joined).toLocaleDateString(LOC,{timeZone:TZ,day:"numeric",month:"long"})} katıldı</small></span>
      ${u===S.uid?'<small class="muted">sen</small>':`<button class="btn danger sm" data-kick="${u}" type="button">Ligden çıkar</button>`}</div>`).join("")}</div>
      ${banned.length?`<h4 style="margin-top:12px">Çıkarılanlar</h4><div class="adm-pl">${banned.map(b=>`<div class="adm-p"><span class="av sm empty">?</span><span><b>${esc(b.name||"?")}</b><small>tekrar katılamaz</small></span><button class="btn sm" data-unban="${b.uid}" type="button">Geri al</button></div>`).join("")}</div>`:""}
      <small class="muted">Çıkarılan oyuncu sitede görünmez, puanları sayılmaz ve davet koduyla yeniden katılamaz.</small></div>
    <div class="pf-sec"><h4>Davet kodu</h4><div class="adm-row"><input id="admInv" class="adm-in" value="${esc(S.invite||"")}" maxlength="40"><button class="btn" id="admInvSave" type="button">Kaydet</button></div>
      <small class="muted" id="admInvMsg">Yeni oyuncular bu kodla katılır. Kodu değiştirince eski kod ve eski link çalışmaz.</small>
      <button class="btn" id="admLink" type="button" style="margin-top:8px">${ICON.link}Davet linkini paylaş</button></div>
    <div class="pf-sec"><h4>Uzun vade</h4><button class="btn" id="admLT" type="button">${ICON.medal}Sonuçları gir</button></div>
    <div class="pf-sec" id="admLock"></div>
    <div class="pf-sec"><h4>Duyuru</h4><small class="muted" style="margin:0 0 8px">Sitenin üstünde herkese görünür. Kapatan bir daha görmez; yeni duyuru yine çıkar.</small>
      <textarea id="admNotice" class="adm-in" rows="2" maxlength="200" placeholder="Ör. Yeni oyuncu: Zeki 👋">${esc(S.notice?.text||"")}</textarea>
      <label class="adm-row" style="margin-top:8px;gap:8px;align-items:center"><small class="muted">Görünme süresi</small><select id="admNoticeDays" class="adm-in" style="width:auto">${[[1,"1 gün"],[2,"2 gün"],[3,"3 gün"],[7,"1 hafta"],[30,"1 ay"]].map(([v,l])=>`<option value="${v}" ${v===2?"selected":""}>${l}</option>`).join("")}</select></label>
      ${S.notice?.text?`<small class="muted">${Date.now()<(S.notice.until||(S.notice.at||0)+2*864e5)?"Şu an yayında, "+dayNice(ymd(new Date(S.notice.until||(S.notice.at||0)+2*864e5)),{day:"numeric",month:"long"})+" tarihine kadar görünür.":"Süresi doldu, kimseye görünmüyor."}</small>`:""}
      <div class="adm-row" style="margin-top:8px"><button class="btn" id="admNoticeSave" type="button">Yayınla</button>${S.notice?.text?'<button class="btn danger" id="admNoticeDel" type="button">Kaldır</button>':""}</div>
      <small class="muted" id="admNoticeMsg"></small></div>`;
  $("#admLT")?.addEventListener("click", ()=>allPlayers().catch(()=>{}).then(openLTAdmin));
  paintAdmLock();
  $("#admStart").onchange=()=>$("#admDate").classList.toggle("hide", $("#admStart").value!=="custom");
  $("#admTrialOn").onchange=()=>$("#admTrialEnd").classList.toggle("hide", !$("#admTrialOn").checked);
  $("#admPurge").onclick=async()=>{
    const v=($("#admPurgeOk").value||"").trim().toLocaleUpperCase("tr");
    if(v!=="SİL"){ $("#admPurgeMsg").textContent='Onaylamak için kutuya SİL yaz.'; return; }
    try{ await setDoc(doc(S.db,"league","purge"), {state:"pending", by:S.uid, at:serverTimestamp()}); $("#admPurgeMsg").textContent="Silme isteği gönderildi; arka plan görevi yarım dakika içinde yapar. Bu pencere sonucu gösterecek.";
      const t0=Date.now(); const poll=async()=>{ const d=(await getDoc(doc(S.db,"league","purge")).catch(()=>null))?.data(); S.purge=d;
        if(d?.state==="done"){ $("#admPurgeMsg").textContent=`Tamam: ${d.n||0} oyuncu silindi. Sayfa yenileniyor…`; setTimeout(()=>location.reload(), 2500); return; }
        if(d?.state==="error"){ $("#admPurgeMsg").textContent="Silinemedi: "+(d.err||"bilinmeyen hata"); return; }
        if(Date.now()-t0<10*60e3 && $("#admPurgeMsg")) setTimeout(poll, 5000); }; setTimeout(poll, 5000);
    }catch(e){ $("#admPurgeMsg").textContent="İstek gönderilemedi."; }
  };
  $("#admReset").onclick=e=>confirmBtn(e.currentTarget,"Emin misin? Tekrar dokun",async()=>{
    let ns=$("#admStart").value; if(ns==="custom"){ const v=$("#admDate").value; if(!v){ $("#admResetMsg").textContent="Bir tarih seç."; return; } ns=v.replaceAll("-",""); }
    const t=seasonTotals(), nights={}; for(const n of nightsOf()) if(n.w.st==="w") nights[n.w.u]=(nights[n.w.u]||0)+1;
    const rows=[...S.order].sort((a,b)=>(t[b]||0)-(t[a]||0)).map(u=>({uid:u, name:pname(u), pts:t[u]||0, nights:nights[u]||0}));
    const aw=Object.values(S.arch.scores.awards||{}).flatMap(a=>(a.list||[]).filter(x=>x.u?.length).map(x=>`${a.title}: ${x.t} – ${x.u.map(pname).join(", ")}`)).slice(0,30);
    const entry={start:leagueStart(), end:shiftDay(ns,-1), rows, at:new Date().toISOString(), name:($("#admSeason").value||"").trim().slice(0,40), awards:aw,
      lt:Object.fromEntries(S.order.map(u=>[u, S.lt?.loaded?ltPoints(u):0]))};
    const history=[...(S.league?.history||[]), ...(rows.some(r=>r.pts) ? [entry] : [])];
    let trial=null;
    if($("#admTrialOn").checked){ const te=($("#admTrialEnd").value||"").replaceAll("-","");
      if(!/^\d{8}$/.test(te) || te<ns){ $("#admResetMsg").textContent="Deneme haftasının bitiş gecesini seç (başlangıçtan sonra)."; return; }
      trial={end:te, name:"Deneme haftası"}; }
    const next={start:ns, history, ...(trial?{trial}:{})};
    try{ await setDoc(doc(S.db,"league","settings"), next); S.league=next; applyLeague(); render(); renderBanners(); toast(trial?"Lig deneme haftasıyla başladı.":"Lig sıfırlandı."); openAdmin(); }
    catch(err){ $("#admResetMsg").textContent="Kaydedilemedi, tekrar dene."; }
  });
  $("#adm").addEventListener("click", async e=>{ const rd=e.target.closest("[data-repdel]"); if(rd){ try{ await deleteDoc(doc(S.db,"reports",rd.dataset.repdel)); rd.closest(".adm-rep").remove(); }catch(x){ toast("Silinemedi."); } return; } });
  $("#adm").addEventListener("click", e=>{
    const k=e.target.closest("[data-kick]"); if(k) return confirmBtn(k,"Emin misin?",async()=>{
      const u=k.dataset.kick, p=S.players[u];
      try{ await setDoc(doc(S.db,"banned",u), {name:p.name, joined:Timestamp.fromMillis(p.joined), at:serverTimestamp()}); await deleteDoc(doc(S.db,"players",u));
        await loadPlayers(); render(); toast(`${p.name} ligden çıkarıldı.`); openAdmin(); }catch(err){ toast("Yapılamadı, tekrar dene."); }
    });
    const ub=e.target.closest("[data-unban]"); if(ub) return confirmBtn(ub,"Emin misin?",async()=>{
      const b=banned.find(x=>x.uid===ub.dataset.unban);
      try{ await setDoc(doc(S.db,"players",b.uid), {name:b.name, joined:b.joined}); await deleteDoc(doc(S.db,"banned",b.uid));
        await loadPlayers(); render(); toast(`${b.name} geri alındı.`); openAdmin(); }catch(err){ toast("Yapılamadı, tekrar dene."); }
    });
  });
  $("#admLink").onclick=async()=>{
    const url=`${location.origin}${location.pathname}?davet=${encodeURIComponent(S.invite||"")}`;
    const text=`NBA Tahmin'e katıl! Her gece maçlara tahmin yapıyoruz: ${url}`;
    try{ if(navigator.share){ await navigator.share({title:"NBA Tahmin", text, url}); return; } }catch(e){ if(e.name==="AbortError") return; }
    try{ await navigator.clipboard.writeText(url); $("#admInvMsg").textContent="Link kopyalandı: "+url; }catch(e){ $("#admInvMsg").textContent=url; }
  };
  $("#admNoticeSave").onclick=async()=>{ const text=$("#admNotice").value.trim(); if(!text) return;
    const n={text, at:Date.now(), until:Date.now()+(+$("#admNoticeDays").value||2)*864e5};
    try{ await setDoc(doc(S.db,"league","notice"), n); S.notice=n; renderBanners(); $("#admNoticeMsg").textContent="Duyuru yayınlandı."; }catch(e){ $("#admNoticeMsg").textContent="Yayınlanamadı."; } };
  $("#admNoticeDel")?.addEventListener("click", async()=>{ try{ await deleteDoc(doc(S.db,"league","notice")); S.notice=null; renderBanners(); openAdmin(); }catch(e){ $("#admNoticeMsg").textContent="Kaldırılamadı."; } });
  $("#admInvSave").onclick=async()=>{ const v=$("#admInv").value.trim(); if(!v) return;
    try{ await setDoc(doc(S.db,"config","secret"),{invite:v}); S.invite=v; $("#admInvMsg").textContent="Davet kodu değişti."; }catch(err){ $("#admInvMsg").textContent="Kaydedilemedi."; } };
}
/* ====================================================== ana ekrana ekle */
// Android (Chrome / Samsung): tarayıcı izin verirse tek dokunuşla yükleme; vermezse menüden adım adım.
// iOS: yalnızca Safari'den eklenebilir (Instagram / WhatsApp içindeki tarayıcıdan olmaz), adımlar gösterilir.
let installEvt=null;
addEventListener("beforeinstallprompt", e=>{ e.preventDefault(); installEvt=e; });
addEventListener("appinstalled", ()=>{ lsSet("installDone","1"); $("#installBar")?.remove(); });
const isStandalone = () => matchMedia("(display-mode: standalone)").matches || navigator.standalone;
const UA = navigator.userAgent;
const isIOS = () => /iphone|ipad|ipod/i.test(UA) || (/macintosh/i.test(UA) && navigator.maxTouchPoints>1);
const isAndroid = () => /android/i.test(UA);
const inAppBrowser = () => /instagram|fban|fbav|whatsapp|line\/|twitter|tiktok|telegram|snapchat/i.test(UA);
const iosSafari = () => isIOS() && /safari/i.test(UA) && !/crios|fxios|edgios|opios/i.test(UA) && !inAppBrowser();
// Telefonda ana ekrandan açmayanlara önemli pencere: ilk girişte, sonra eklenene kadar 2 günde bir (en fazla 6 kez)
function installPopDue(){
  if(!S.uid || isStandalone() || lsGet("installDone")) return false;
  if(!isIOS() && !isAndroid()) return false;
  const n=+lsGet("installPopN")||0, last=+lsGet("installPopAt")||0;
  return n<6 && Date.now()-last > 46*36e5;
}
function maybeInstallPop(){ autoPop(1.5, installPopDue, ()=>{ lsSet("installPopN", String((+lsGet("installPopN")||0)+1)); lsSet("installPopAt", String(Date.now())); showInstallHelp.auto=true; showInstallHelp(); }); }
function installBanner(){
  if(!S.uid || isStandalone() || lsGet("installDone") || $("#installBar")) return;
  if(!isIOS() && !isAndroid() && !installEvt) return;          // bilgisayarda yalnızca tarayıcı önerirse
  const t=+(lsGet("installAsk")||0); if(Date.now()-t < 5*864e5) return;
  const el=document.createElement("div"); el.id="installBar"; el.className="install-bar";
  el.innerHTML=`<img src="icons/icon-192.png" alt=""><span><b>NBA Tahmin'i ana ekrana ekle</b><small>Uygulama gibi tek dokunuşla açılır, tam ekran çalışır.</small></span><button class="btn" id="instOk" type="button">${installEvt?"Ekle":"Nasıl?"}</button><button class="linkish" id="instNo" type="button" aria-label="Kapat">✕</button>`;
  document.body.appendChild(el);
  $("#instNo").onclick=()=>{ lsSet("installAsk", String(Date.now())); el.remove(); };
  $("#instOk").onclick=async()=>{ el.remove(); lsSet("installAsk", String(Date.now()));
    if(installEvt){ try{ installEvt.prompt(); const c=await installEvt.userChoice; if(c?.outcome==="accepted") lsSet("installDone","1"); }catch(e){} installEvt=null; return; }
    showInstallHelp(); };
}
function showInstallHelp(){
  const step = (n,t) => `<li><span class="ih-n">${n}</span><span>${t}</span></li>`;
  const share = `<svg class="ih-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3v12M8 7l4-4 4 4"/><path d="M5 12v7a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-7"/></svg>`;
  let body;
  if(isStandalone()) body=`<p>Site zaten ana ekrandan açılmış, her şey hazır 👍</p>`;
  else if(isIOS() && !iosSafari()) body=`<p>iPhone'da ana ekrana yalnızca <b>Safari</b>'den eklenebilir. Şu an ${inAppBrowser()?"bir uygulamanın içindeki tarayıcıdasın":"başka bir tarayıcıdasın"}.</p>
    <ol class="ih">${step(1,`Sağ üstteki <b>⋯</b> ya da <b>paylaş</b> menüsünden <b>"Safari'de aç"</b>ı seç (ya da adresi kopyalayıp Safari'ye yapıştır).`)}${step(2,`Safari'de alttaki ${share} <b>Paylaş</b> düğmesine dokun.`)}${step(3,`Listeyi aşağı kaydır, <b>"Ana Ekrana Ekle"</b>ye dokun, sonra <b>Ekle</b>.`)}</ol>`;
  else if(isIOS()) body=`<ol class="ih">${step(1,`Alttaki (iPad'de üstteki) ${share} <b>Paylaş</b> düğmesine dokun.`)}${step(2,`Listeyi aşağı kaydır, <b>"Ana Ekrana Ekle"</b>ye dokun.`)}${step(3,`Sağ üstteki <b>Ekle</b>'ye bas. NBA Tahmin simgesi ana ekranında belirir.`)}</ol>`;
  else if(isAndroid()) body=`${inAppBrowser()?`<p>Önce sayfayı <b>Chrome</b>'da aç: sağ üstteki <b>⋮</b> menüden "Tarayıcıda aç"ı seç.</p>`:""}<ol class="ih">${step(1,`Chrome'da sağ üstteki <b>⋮</b> menüye dokun.`)}${step(2,`<b>"Ana ekrana ekle"</b> ya da <b>"Uygulamayı yükle"</b>yi seç.`)}${step(3,`<b>Yükle / Ekle</b>'ye bas. NBA Tahmin simgesi ana ekranında belirir.`)}</ol><p class="muted">Samsung Internet'te: alttaki <b>☰</b> menü → "Sayfayı ekle" → "Ana ekran".</p>`;
  else body=`<p>Bilgisayarda Chrome ya da Edge'de adres çubuğunun sağındaki <b>yükle</b> simgesine (⊕) basarak uygulama gibi açabilirsin. Telefonda bu pencereyi tekrar açarsan adımları gösteririm.</p>`;
  const auto = showInstallHelp.auto; showInstallHelp.auto=false;
  openSheet(`<div class="nudge-d"><div class="lp-ico"><img src="icons/icon-192.png" alt="" width="64" height="64" style="border-radius:16px"></div><h3 id="shTitle">📲 NBA Tahmin'i ana ekrana ekle</h3>
    ${isStandalone()?"":`<p class="ih-why">Uygulama gibi çalışır: ana ekrandaki simgeye dokununca <b>tek dokunuşla, tam ekran</b> açılır; linki aramana, sekmeler arasında kaybetmene gerek kalmaz. 10 saniye sürer.</p>`}${body}
    ${installEvt?`<button class="btn primary" id="ihGo" type="button" style="width:100%">Şimdi ekle</button>`:""}
    ${auto && !isStandalone()?`<div class="ih-btns"><button class="btn primary" id="ihDone" type="button">Ekledim ✓</button><button class="linkish" id="ihLater" type="button">Sonra hatırlat</button></div>`:""}</div>`);
  $("#ihDone")?.addEventListener("click", ()=>{ lsSet("installDone","1"); closeSheet(); toast("Süper! Artık ana ekrandaki simgeden açabilirsin."); });
  $("#ihLater")?.addEventListener("click", ()=>closeSheet());
  $("#ihGo")?.addEventListener("click", async()=>{ closeSheet(); try{ installEvt.prompt(); const c=await installEvt.userChoice; if(c?.outcome==="accepted") lsSet("installDone","1"); }catch(e){} installEvt=null; });
}
/* ====================================================== başlangıç */
// Servis çalışanı kaldırıldı (mobilde eski/yeni dosya karışmasına yol açıyordu): telefonda kalmışsa silinir, önbelleği temizlenir
if("serviceWorker" in navigator){ navigator.serviceWorker.getRegistrations?.().then(rs=>{ if(!rs.length) return;
  rs.forEach(r=>r.update().catch(()=>{}).finally(()=>r.unregister().catch(()=>{})));
  if("caches" in window) caches.keys().then(ks=>ks.forEach(k=>caches.delete(k))).catch(()=>{}); }).catch(()=>{}); }
(async()=>{
  // Hız: bugünün maç listesi Firebase ve giriş beklenmeden hemen istenir
  if(IS_EL){ document.body.classList.add("el-mode","lg-el"); await elBoot(); }
  { const d=espnToday(); S.preSB = {day:d, p:espn(`/scoreboard?dates=${d}&limit=50`).catch(()=>null)}; }
  let ok=false;
  try{ ok = await initFirebase(); }catch(e){ console.error(e); }
  if(!ok){ $("#auth").classList.remove("hide"); $("#authForm").innerHTML=`<div class="note">Kurulum bekleniyor: config.json içine Firebase bilgileri girilince oyun açılacak.</div>`; return; }
  S.today = espnToday(); S.day = S.today;
  // açılış en fazla 8 sn bekler; geç gelen veri ekran açıldıktan sonra yerine oturur
  const boot = Promise.all([loadPlayers().catch(()=>{}), loadArchive().catch(()=>{})]);
  if(await withTimeout(boot, 8000)==="timeout"){ console.warn("açılış verisi gecikti"); boot.then(()=>{ if(S.uid){ applyLeague?.(); render(); } else paintLgPick?.(); }); }
  { const last=lsGet("lastUser"); if(last && S.players[last]){ S.lgUser=last; $("#inName").value=pname(last); } }
  setAuthMode(Q.get("davet") ? "join" : "login"); paintAuthInvite(); renderAuthLive();
  onAuthStateChanged(S.auth, async user=>{
    if(!user){ S.uid=null; document.documentElement.classList.remove("yeni"); $("#app").classList.add("hide"); $("#me").classList.add("hide"); $("#srch").classList.add("hide"); $("#invBtn").classList.add("hide"); stopChat(); closeChat(); $("#auth").classList.remove("hide"); paintLgPick(); showResetWait(); dispatchEvent(new Event("app-ready")); return; }
    S.uid=user.uid;
    if(S.joinP) await S.joinP.catch(()=>{});
    if(IS_EL){ await loadPlayers().catch(()=>{}); if(S.players[S.uid] && !S.elp?.[S.uid]){ location.replace(location.pathname+"#bugece"); return; } }
    if(S.players?.[S.uid]) S.order=[S.uid, ...S.order.filter(u=>u!==S.uid)];
    else await loadPlayers().catch(()=>{});
    if(!S.players[S.uid]){ // kayıt yarıda kaldıysa ya da bağlantı yavaşsa
      await new Promise(r=>setTimeout(r,800)); await loadPlayers().catch(()=>{});
      if(!S.players[S.uid]){
        // Oturum yalnızca hesabın gerçekten olmadığı SUNUCUDAN doğrulanınca kapatılır; bağlantı hatasında oturum korunur
        let exists=null; for(let i=0;i<3 && exists===null;i++){ exists = await getDoc(doc(S.db,"players",S.uid)).then(r=>r.exists()).catch(()=>null); if(exists===null) await new Promise(r=>setTimeout(r,1500)); }
        if(exists===null){ $("#auth").classList.remove("hide"); $("#authErr").innerHTML=`Bağlantı yavaş, bilgilerin alınamadı. <button class="linkish" type="button" data-reload>Tekrar dene</button>`; dispatchEvent(new Event("app-ready")); return; }
        if(exists){ await loadPlayers().catch(()=>{}); if(!S.players[S.uid]){ location.reload(); return; } }
        else {
          const ban = await getDoc(doc(S.db,"banned",S.uid)).then(r=>r.exists()).catch(()=>false);
          $("#authErr").textContent = ban ? "Bu hesap ligden çıkarıldı. Oyunu kuran kişiyle konuş." : "Hesap bulunamadı. Tekrar katılmayı dene.";
          await signOut(S.auth); return; }
      }
    }
    $("#auth").classList.add("hide"); $("#app").classList.remove("hide");
    $("#me").classList.remove("hide"); $("#srch").classList.remove("hide"); $("#invBtn").classList.remove("hide"); later(()=>{ startChat(); startDMs(); chatBadge(); }); paintMe(); applyTheme();
    S.statFor=S.uid;
    $("#foot").innerHTML=`Kazanan +1 (sürprizde +2 / +3) · Fark ±3 +1 (tam fark +2) · En skorer +1 · Banko 2 kat / -1 · Günün oyuncusu +3 · Gecenin sorusu +1 · Haftada ${STREAK_N} gece +2<br><button class="linkish ver" id="pgFoot" type="button">📖 Puanlama rehberi</button><br>Veriler ${IS_EL?"EuroLeague'in resmî servislerinden":"ESPN'den"} alınır. Maç varken 30 saniyede bir yenilenir.<br><button class="linkish ver" id="verBtn" type="button">Sürüm ${VERSION} · Yenilikler</button> · <button class="linkish ver" id="repBtn" type="button">Sorun bildir</button> · <button class="linkish ver" id="langBtn" type="button">${LANG==="en"?"Türkçe":"English"}</button>`;
    $("#verBtn").onclick=()=>openNews(true); $("#repBtn").onclick=()=>openReport(); $("#langBtn").onclick=()=>setLang(LANG==="en"?"tr":"en");
    // 1.42.3: yeni görünüm açılırken bir hata olursa site eski görünümle açılmaya devam eder (boş ekranda kalmaz)
    if(betaAllowed()){ try{ betaBoot(); }catch(err){ console.error("beta", err); BETA.on=false; document.body.classList.remove("beta"); for(const id of ["bHead","bNav","bStrip","bPlus","bLtStrip"]) $("#"+id)?.remove(); if(location.hash==="#bugece") history.replaceState(null,"",location.pathname+location.search+"#tahmin"); } }
    else if(BETA_TESTERS.includes(S.uid)) setTimeout(betaInvite, 4000);
    idleHome(true);
    route(); showDay(); Promise.resolve(refresh()).catch(()=>{}).finally(()=>dispatchEvent(new Event("app-ready")));
    if(S.onboard){ if(S.joinP) await S.joinP.catch(()=>{}); await loadPlayers().catch(()=>{}); allPlayers().catch(()=>{}).finally(()=>openOnboard(4)); }
    else if(!IS_EL) checkRecovery();
    loadLT(); setTimeout(installBanner, 6000); later(markSeen, 3000); watchLockExt();
    // bilgilendirme pencereleri sıraya girer; açılıştan ~3 sn sonra en önemlisi (varsa) bir tane açılır
    if(IS_EL) setTimeout(maybeNews, 600); else setTimeout(()=>{ maybeNews(); maybeCeremony(); markVisit(); maybePoll(); maybeLeaguePop(); maybeWeekPop(); maybeSelfPlay(); maybeScoringGuide(); maybeInvitePop(); maybeInstallPop(); maybeAskAuto(); maybeRealName(); }, 600);
    later(()=>{ getDoc(doc(S.db,"config","admin")).then(()=>{ S.isAdmin=true; yAc(); maybeArchiveTrial(); if(BETA.on) betaRender(); }).catch(e=>{ S.isAdmin=false; yDegil(e); if(IS_EL && !EL_OPEN){ location.replace(location.pathname+"#bugece"); return; } if(BETA.on && EL_TABS.includes(S.tab)) betaRender(); });   // kapalı beta: EuroLeague modu yalnızca yöneticide
      loadElMe().then(m=>{ if(m && BETA.on) betaRender(); });
      getDoc(doc(S.db,"config","secret")).then(r=>{ S.invite=r.data()?.invite||""; }).catch(()=>{});
      allPlayers().catch(()=>{}); }, 2000);
    getDoc(doc(S.db,"contacts",S.uid)).then(r=>{ S.contact = r.exists() ? r.data() : {email:"",remind:false}; }).catch(()=>{}).finally(()=>{ S.contactLoaded=true; renderBanners(); maybeAskMail(); });
  });
})();

/* ====================================================== YENİ GÖRÜNÜM (kapalı beta) */
// 1.31.0: Yalnızca yönetici açabilir (Yönetim paneli › Yeni görünüm). Açıkken üst çubuk, eski alt menü ve sohbet düğmesi gizlenir;
// yeni başlık, yeni alt menü (Bu gece · Maçlar · + · Sıralama · NBA), + menüsü ve her sayfada eksik şeridi gelir.
// Veri, kayıt ve puan hesabı eskisiyle aynıdır (aynı fonksiyonlar). Henüz yeniden çizilmeyen sayfalar eski hâliyle açılır,
// böylece hiçbir içerik kaybolmaz. Kapatınca site eski görünüme döner.
const BIC={
  ymore:'<path d="M5 12h.01M12 12h.01M19 12h.01" stroke-width="3.2"/>',
  gece:'<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3v18M5.6 5.6c3 2.6 3 10.2 0 12.8M18.4 5.6c-3 2.6-3 10.2 0 12.8"/>',
  mac:'<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M12 4v12M7 9v2M17 9v2M8 20h8"/>',
  sira:'<path d="M8 21h8M12 17v4M7 4h10v4a5 5 0 0 1-10 0z"/><path d="M17 5h3v2a3 3 0 0 1-3 3M7 5H4v2a3 3 0 0 0 3 3"/>',
  nba:'<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M12 5v14"/><circle cx="12" cy="12" r="2.6"/>',
  plus:'<path d="M12 5v14M5 12h14"/>', back:'<path d="M15 5l-7 7 7 7"/>', x:'<path d="M6 6l12 12M18 6L6 18"/>', next:'<path d="M5 12h14M13 6l6 6-6 6"/>',
  srch:'<circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/>', chat:'<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/>',
  hour:'<path d="M6 3h12M6 21h12M7 3c0 5 5 6 5 9s-5 4-5 9M17 3c0 5-5 6-5 9s5 4 5 9"/>', badge:'<circle cx="12" cy="9" r="6"/><path d="M8.5 14l-1.5 7 5-3 5 3-1.5-7"/>',
  book:'<path d="M5 4h11l3 3v13H5z"/><path d="M8 10h8M8 14h6"/>', inv:'<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c.6-3.6 3.2-5.5 6.5-5.5s5.9 1.9 6.5 5.5"/><path d="M19 8v6M16 11h6"/>',
  rules:'<path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v15H6.5A2.5 2.5 0 0 0 4 20.5z"/><path d="M9 8h7M9 11.5h5"/>',
  calc:'<rect x="5" y="2.5" width="14" height="19" rx="2.5"/><path d="M8.5 6.5h7M8.5 11h.01M12 11h.01M15.5 11h.01M8.5 14.5h.01M12 14.5h.01M15.5 14.5h.01M8.5 18h.01M12 18h.01M15.5 18h.01"/>',
  req:'<path d="M4 5h16v11H8l-4 4z"/><path d="M8 9h8M8 12.5h5"/>', news:'<path d="M4 5h13v14H6a2 2 0 0 1-2-2z"/><path d="M17 9h3v8a2 2 0 0 1-2 2M8 9h5M8 13h5"/>',
  moon:'<path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z"/>', sun:'<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>',
  gear:'<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.65 1.65 0 0 0 4.68 15a1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.65 1.65 0 0 0 9 4.68a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.65 1.65 0 0 0 19.4 9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
  old:'<path d="M9 14l-4-4 4-4"/><path d="M5 10h9a5 5 0 0 1 0 10h-2"/>', trade:'<path d="M4 8h14l-4-4M20 16H6l4 4"/>',
  live:'<circle cx="12" cy="12" r="2.4"/><path d="M8.2 8.2a5.4 5.4 0 0 0 0 7.6M15.8 8.2a5.4 5.4 0 0 1 0 7.6M5.3 5.3a9.5 9.5 0 0 0 0 13.4M18.7 5.3a9.5 9.5 0 0 1 0 13.4"/>',
  tah:'<path d="M10 6h10M10 12h10M10 18h10"/><path d="M3.5 6l1.5 1.5L8 4.5M3.5 12l1.5 1.5L8 10.5M3.5 18l1.5 1.5L8 16.5"/>'};
const bic=(k,s=22,w=2)=>`<svg width="${s}" height="${s}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="${w}" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${BIC[k]}</svg>`;
const BTABS={maclar:"maclar", sonuclar:"maclar", ayrisma:"tah", canli:"canli", gece:"", bugece:"bugece", tahmin:"bugece", puan:"sira", nba:"nba", takim:"nba", uzun:""};
const bSur = n => { const p=String(n||"").split(" ").filter(x=>!/^(jr\.?|sr\.?|ii|iii|iv)$/i.test(x)); return p.length>1 ? p.slice(1).join(" ") : (p[0]||""); };
const bLogo = (t, s=22) => `<img class="b-logo" src="${t.logo||LOGO_SMALL(t.abbr)}" alt="" width="${s}" height="${s}" loading="lazy">`;
const bPts = v => `<b class="b-pts ${v>0?"pos":v<0?"neg":""}">${v>0?"+":""}${v}</b>`;
const BX2 = items => `<div class="b-bx">${items.map(([l,v,s,warn,act])=>`<${act?"button":"div"} ${act?`data-bx="${act}"`:""} class="${warn?"warn":""}"><small>${l}</small><b>${v}</b>${s?`<i>${s}</i>`:""}</${act?"button":"div"}>`).join("")}</div>`;

// 1.41.0: yeni görünüm herkeste varsayılan. Yalnızca kendisi "Eski görünüm"ü seçen (betaOff=1) ya da dili İngilizce olan eski görünümde kalır.
function betaAllowed(){ return lsGet("betaOff")!=="1" && !UI_EN; }
const betaSet = on => { lsSet("betaOff", on?"0":"1"); lsSet("beta", on?"1":"0"); };
// 1.42.3: görünüm değiştirirken önce adres ayarlanıp sonra ayrıca yenilenmiyor (telefonda iki gezinme çakışıp sayfa hata veriyordu).
// Tek bir adres değişimi: önbelleği atlayan ?u= ve ana sayfa. Açık pencere ve kilitler temizlenir.
function switchUI(on){ betaSet(on); try{ document.body.style.overflow=""; }catch(e){}
  const q=new URLSearchParams(location.search); q.set("u", VERSION+"."+(Date.now()%100000)); location.replace(location.pathname+"?"+q.toString()+(on?"#bugece":"#tahmin")); }
// 1.40.4: kapalı betayı deneyen oyuncular (yönetici dışında). Yalnızca bu hesaplar eski görünümde "Yeni görünümü dene" kartını görür.
const BETA_TESTERS = ["PPpe7UMqnHeLIHbFZabWRABWFOL2" /* Mustafa Eren */, "hHZvBcumlxSgNSu0s4ZyMgiQ1vh2" /* Aral */];
function betaInvite(){
  if(BETA.on || betaAllowed() || !BETA_TESTERS.includes(S.uid) || $("#betaInv")) return;
  if(lsGet("betaInvLater")===S.today) return;
  if(!$("#sheet").classList.contains("hide") || S.onboard){ setTimeout(betaInvite, 8000); return; }
  document.body.insertAdjacentHTML("beforeend", `<div class="beta-inv" id="betaInv" role="dialog" aria-label="Yeni görünüm"><div class="bi-in"><b>✨ Yeni görünümü ilk sen dene</b>
    <small>Sitenin yeni tasarımı hazırlanıyor ve şimdilik yalnızca sana açık. Tahminlerin, puanların ve her şey aynı kalır; istediğin an Daha fazla › Eski görünüm ile geri dönebilirsin. Gördüğün sorunları İstek / sorun'dan yazarsan çok iyi olur.</small>
    <div class="bi-b"><button class="btn" type="button" id="betaInvNo">Sonra</button><button class="btn-primary" type="button" id="betaInvGo">Yeni görünüme geç</button></div></div></div>`);
  $("#betaInvNo").onclick=()=>{ lsSet("betaInvLater", S.today); $("#betaInv").remove(); };
  $("#betaInvGo").onclick=()=>{ lsSet("bIntroSeen",""); switchUI(true); };
}
function betaBoot(){
  if(BETA.on) return; BETA.on=true; BETA.intro = lsGet("bIntroSeen") ? null : 0;
  const l=document.createElement("link"); l.rel="stylesheet"; l.href=`beta.css?v=${VERSION}`; document.head.appendChild(l);
  if(lsGet("yeniU")===S.uid) yAc();
  document.body.classList.add("beta");
  $("#app .wrap").insertAdjacentHTML("afterbegin", `<header class="b-head" id="bHead"></header>`);
  $("#view-tahmin").insertAdjacentHTML("beforebegin", `<section id="view-bugece" data-view class="hide"><div id="bg"></div></section>`);
  betaEnsurePages();
  document.body.insertAdjacentHTML("beforeend", `<button class="b-strip hide" id="bStrip" type="button"></button><nav class="b-nav" id="bNav" aria-label="Sekmeler"></nav><div class="b-plus hide" id="bPlus" role="dialog" aria-modal="true" aria-label="Daha fazla"></div>`);
  document.addEventListener("click", betaClick);
  document.addEventListener("keydown", e=>{ if(e.key==="Escape" && BETA.plus){ betaPlus(false); } if(BETA.ft?.on && !BETA.ft.done && S.tab==="bugece" && (e.key===" "||e.key==="Enter") && document.activeElement?.dataset?.ft==="shoot"){ e.preventDefault(); ftShoot(); } });
  addEventListener("popstate", ()=>{ if(BETA.plus){ BETA.plusHist=false; betaPlus(false, true); } });
  if(!location.hash || location.hash==="#tahmin") history.replaceState(null, "", "#bugece");
  // beta açılmadan önce çizilmiş yazılar (sabit pencereler, gizli sayfalar) da bir kere taranır
  setTimeout(()=>betaCap(document.body), 0); setTimeout(()=>betaCap(document.body), 2500);
}
function betaRevoke(){ if(BETA.on) switchUI(false); else betaSet(false); }
function betaRender(){
  if(!BETA.on || !S.uid) return;
  document.body.classList.toggle("el-mode", IS_EL);
  // EuroLeague sekmesi sayfaları (puan durumu, fikstür) yalnızca EuroLeague modunda; NBA'de bu adrese gelinirse EuroLeague moduna geçilir
  // EuroLeague modunda Takas ve NBA'ye özgü sayfalar yok: NBA sekmesinin yerini EuroLeague puan durumu alır
  if(IS_EL && ["takas","nba"].includes(S.tab)){ location.replace("#"+(S.tab==="takas"?"bugece":"el-puan")); return; }
  if(EL_TABS.includes(S.tab)){
    if(!IS_EL){ location.replace(location.pathname+"?lg=el#"+S.tab); return; }
    elEnsure(); $("#view-"+S.tab)?.classList.remove("hide"); elRender(); betaHead(); betaNav(S.tab); return; }
  if(YE() && yRoute()) return;
  const tab=BTABS[S.tab] ?? "";
  if(S.tab==="bugece") betaTonight();
  if(["profil","rozetler","ayarlar"].includes(S.tab)) betaPage();
  if(S.tab==="puan") betaRank();
  if(yTab("gece")) betaNight();
  if(S.tab==="maclar"){ history.replaceState(null,"","#sonuclar"); route(); return; }
  if(yTab("sonuclar")) betaResTop();
  if(S.tab==="uzun") betaUzun();
  if(S.tab==="takas") betaTrade();
  if(yTab("canli")) try{ betaCanli(); }catch(e){ console.error(e); const el=$("#bcl"); if(el) el.innerHTML=`<div class="note">Canlı sayfası şu an çizilemedi.</div>`; }
  if(S.tab==="lb" && BETA.lbKey!==(BETA.lbSeg||"akis")+BETA.lb.at){ BETA.lbKey=(BETA.lbSeg||"akis")+BETA.lb.at; betaLb(); }
  betaHead(); betaNav(tab); betaStrip(); betaLtStrip(); setTimeout(betaIntro, 0);
}
function betaHead(){
  const isEL=IS_EL;
  const T={"el-tur":["Bu tur",BETA.elSub||""], "el-fik":["EuroLeague","Fikstür · normal sezon"], "el-sira":["Lig","EuroLeague tahmin ligi"], "el-puan":["EuroLeague","Puan durumu · 2026-27"], "el-lid":["EuroLeague","Liderler · maç başına"], "el-tak":["EuroLeague","Takımlar"], "el-oyu":["EuroLeague","Oyuncular"], takas:["Takas","Takas makinesi · 2026-27 maaş kontrolü"], lb:["LetterBasket","Ligin maç günlüğü"], maclar:["Maçlar",""], gece:["Gece özeti",""], profil:["Profil",""], rozetler:["Rozetler",""], ayarlar:["Ayarlar","Profil bilgilerin Profil › Düzenle’de"], bugece:["Bu gece",""], tahmin:["Bu gece","Klasik maç kartları"], sonuclar:["Maçlar","Skorlar, box score ve öne çıkanlar"], ayrisma:["Tahminler","Kim ne tahmin etti"], canli:["Canlı",""], puan:["Sıralama",""], nba:["NBA",""], takim:[IS_EL?"EuroLeague":"NBA","Takımım"], uzun:["Uzun vade",""]}[S.tab]||["NBA Tahmin",""];
  const seg = (opts) => `<div class="b-seg" style="grid-template-columns:repeat(${opts.length},1fr)">${opts.map(([h,l])=>`<a href="#${h}" aria-pressed="${S.tab===h}">${l}</a>`).join("")}</div>`;
  let sub=T[1], extra="";
  if(S.tab==="bugece") sub=BETA.sub||"";
  if(S.tab==="maclar") sub=BETA.msub||"";
  if(yTab("canli")) sub=BETA.clSub||"";
  if(S.tab==="nba"||S.tab==="takim") extra=`<div class="b-chips b-nbachips"><a class="chip" href="#takim" aria-pressed="${S.tab==="takim"}">Takımım</a>${[["puan","Puan durumu"],["kupa","NBA Kupası"],["lider","Liderler"],["takim","Takımlar"],["oyuncu","Oyuncular"]].map(([k,l])=>`<a class="chip" href="#nba" data-bnsub="${k}" aria-pressed="${S.tab==="nba"&&S.nba?.sub===k}">${l}</a>`).join("")}</div>`;
  if(S.tab==="tahmin") extra=`<a class="b-back" href="#bugece">‹ Yeni Bu gece görünümüne dön</a>`;
  if(IS_EL && (EL_TABS.includes(S.tab) || S.tab==="takim")) extra=`<div class="b-chips b-nbachips">${[["takim","Takımım"],["el-puan","Puan durumu"],["el-fik","Fikstür"],["el-lid","Liderler"],["el-tak","Takımlar"],["el-oyu","Oyuncular"]].map(([h,l])=>`<a class="chip" href="#${h}" aria-pressed="${S.tab===h}">${l}</a>`).join("")}</div>`;
  if(S.tab==="profil"){ const u=betaProfU(); sub = u===S.uid ? "Senin profilin" : esc(pname(u)); }
  if(S.tab==="rozetler"){ const u=betaProfU(); sub = u===S.uid ? "Senin rozetlerin" : esc(pname(u))+" · rozetler"; }
  if(YE() && !IS_EL){ yHead(T, sub); return; }
  const sub2 = ["profil","rozetler","ayarlar","gece","lb","takas"].includes(S.tab);
  $("#bHead").innerHTML = `<div class="b-h1">${sub2?`<button class="b-ib" data-b="back" type="button" aria-label="Geri">${bic("back",20,2.4)}</button>`:""}<span class="t"><b>${T[0]} ${isEL?'<span class="b-beta b-elb">EUROLEAGUE</span>':'<span class="b-beta">BETA</span>'}</b>${sub?`<small>${sub}</small>`:""}</span>
    ${S.isAdmin&&!IS_EL&&!YE()?'<button class="b-ib" style="width:auto;padding:0 12px;font-size:14px;font-weight:700" data-yeniac type="button" aria-label="Yeni tasarıma geç">Yeni</button>':""}${IS_EL||elVisible()?(isEL?`<button class="b-ib b-el b-tonba" data-b="el" type="button" aria-label="NBA'ye dön" title="NBA'ye dön">NBA</button>`:`<button class="b-ib b-el ${S.elMe?"on":""}" data-b="el" type="button" aria-label="EuroLeague moduna geç" title="EuroLeague moduna geç">EL</button>`):""}
    <button class="b-ib" data-b="search" type="button" aria-label="Ara">${bic("srch",19)}</button>
    <button class="b-ib b-me" data-b="me" type="button" aria-label="Profilim">${avatar(S.uid,"")}</button></div>${extra}`;
}
function betaNav(cur){
  const n=$("#chatN"), chatN = n && !n.classList.contains("hide") ? n.textContent : "";
  const it=(k,h,t,icn)=>`<a href="#${h}" ${cur===k?'aria-current="page"':""}>${bic(icn)}<span>${t}</span></a>`;
  if(IS_EL && (EL_TABS.includes(S.tab) || S.tab==="takim")) cur="nba";
  const nLive=[S.today, shiftDay(S.today,-1)].reduce((x,d)=>x+(S.days[d]?.games.filter(g=>g.state==="in").length||0),0);
  // 1.44.0: 6 sekme + ortada artı. Canlı maç sayısı Canlı sekmesinde görünür
  if(YE() && !IS_EL){ yNav(nLive, chatN); return; }
  $("#bNav").innerHTML = `<div class="in in7">${it("bugece","bugece","Bu gece","gece")}${it("canli","canli","Canlı","live").replace("</a>", nLive?`<i class="b-live">${nLive}</i></a>`:"</a>")}${it("maclar","sonuclar","Maçlar","mac")}
    <button type="button" data-b="plus" aria-label="Daha fazla" aria-expanded="${!!BETA.plus}"><span class="pl">${bic("plus",24,2.6)}</span>${chatN?'<i class="b-dot"></i>':""}<span>Daha fazla</span></button>
    ${it("tah","ayrisma","Tahminler","tah")}${it("sira","puan","Sıralama","sira")}${IS_EL?it("nba","el-puan","EuroLeague","nba"):it("nba","nba","NBA","nba")}</div>`;
}
// eksik şeridi: bu gecenin açık maçlarında eksik tahmin ya da eksik banko / günün oyuncusu / soru varsa her sayfada görünür
function betaMissing(){
  const D=S.days[S.today]; if(!D?.games.length) return null;
  const open=D.games.filter(g=>!started(g)); if(!open.length) return null;
  const games=open.filter(g=>!D.picks[g.id]?.[S.uid]);
  const nightOpen=Date.now()<D.games[0].nightLock.getTime(), d=D.daily[S.uid]||{};
  const extras = nightOpen ? [!d.confGame&&["banko","Banko"], !d.dayPlayerId&&["dp","Günün oyuncusu"], !d.q&&["q","Gecenin sorusu"]].filter(Boolean) : [];
  const inj = injuryAlerts(D);
  if(!games.length && !extras.length && !inj.length) return null;
  const lockAt = games.length ? new Date(Math.min(...games.map(g=>g.lock.getTime()))) : D.games[0].nightLock;
  return {games, extras, lockAt, inj};
}
function betaLeft(t){ const ms=t.getTime()-Date.now(); if(ms<=0) return "kilitlendi"; const h=Math.floor(ms/36e5), m=Math.floor(ms%36e5/6e4); return `${h?h+" sa ":""}${m} dk`; }
const trJoin = a => a.length<2 ? (a[0]||"") : a.slice(0,-1).join(", ")+" ve "+a[a.length-1];
const trCap = t => t ? t.charAt(0).toLocaleUpperCase("tr")+t.slice(1) : t;
function betaStrip(){
  const el=$("#bStrip"); const M = $("#sheet").classList.contains("hide") ? betaMissing() : null;
  document.body.classList.toggle("b-hasstrip", !!M); el.classList.toggle("hide", !M); if(!M) return;
  const n=M.games.length, ex=M.extras.map(x=>({banko:"banko", dp:"günün oyuncusu", q:"gecenin sorusu"})[x[0]]);
  let title = n ? `${n} maçın tahmini eksik` : `${trCap(trJoin(ex))} eksik`;
  const lock = `İlk kilit ${timeTR(M.lockAt)}, ${betaLeft(M.lockAt)} sonra.`;
  let sub = n && ex.length ? `${trCap(trJoin(ex))} da eksik. ${lock}` : lock;
  if(M.inj.length && !n && !ex.length){ title = M.inj.length>1 ? "Seçtiğin oyuncular oynamayacak" : "Seçtiğin oyuncu oynamayacak"; sub = `${trJoin(M.inj)}. Değiştirmek için dokun.`; }
  else if(M.inj.length) sub = `⚠ ${trJoin(M.inj)} oynamayacak. ` + sub;
  el.setAttribute("aria-label", `${title}. ${sub} Tamamlamak için dokun.`);
  el.innerHTML = `<span class="n" aria-hidden="true">${n||ex.length}</span><span class="tx"><b>${title}</b><small>${sub}</small></span>${bic("next",22,2.6)}`;
}
function betaFillMissing(){
  const M=betaMissing(); if(!M) return;
  S.day=S.today;
  betaDeckOpen();
}
function betaExtra(k){
  S.day=S.today; const D=S.days[S.today]; if(!D?.games.length) return;
  if(k==="banko") return openBankoPicker();
  if(k==="dp"){ if(D.games.some(started)) return toast("Günün oyuncusu kilitlendi."); return openPlayerPicker({mode:"day"}); }
  if(k==="q"){
    if(D.games.some(started)) return toast("Soru kilitlendi.");
    const q=questionOf(S.today), mine=D.daily[S.uid]?.q;
    openSheet(`<h3 id="shTitle">Gecenin sorusu</h3><p style="font-size:17px;font-weight:700;margin:6px 0 14px">${q.t}</p>
      <div class="b-yn"><button type="button" data-bq="y" aria-pressed="${mine==="y"}">👍 Evet</button><button type="button" data-bq="n" aria-pressed="${mine==="n"}">👎 Hayır</button></div>
      <p class="muted" style="font-size:13px">Doğru cevap +1. Gecenin ilk maçından 10 dk önce kilitlenir.</p>`);
    $$("[data-bq]").forEach(b=>b.onclick=()=>{ closeSheet(); saveDaily({q:b.dataset.bq}); });
  }
}
// Bu gece
function betaRow(g, D){
  if(YE() && g.state==="pre" && !started(g)) return yRow(g, D);
  const my=D.picks[g.id]?.[S.uid], conf=D.daily[S.uid]?.confGame===g.id, st=started(g), live=g.state!=="pre";
  const sc = t => live && t.score!=null ? `<b class="sc tnum">${t.score}</b>` : "";
  const lead = live ? (g.home.score??0)-(g.away.score??0) : 0;
  // 1.51.0: kilitlenen maçta ligin dağılımı (kaç kişi hangi takımı seçti); kilitten önce gizli
  const pk=st ? S.order.map(u=>D.picks[g.id]?.[u]?.winner).filter(Boolean) : [], na=pk.filter(w=>w===g.away.abbr).length, nh=pk.length-na;
  const split = pk.length ? `<span class="b-spl" title="Ligin seçimi: ${escA(g.away.abbr)} ${na}, ${escA(g.home.abbr)} ${nh}" style="--ca:${tcol(g.away.abbr)};--ch:${tcol(g.home.abbr)}"><small class="tnum">${na}</small><i><b style="width:${na/pk.length*100}%"></b></i><small class="tnum">${nh}</small></span>` : "";
  const teams = `<span class="teams">${[g.away,g.home].map((t,i)=>`<span class="t ${g.state==="post"&&((i===0&&lead>0)||(i===1&&lead<0))?"lose":""}">${bLogo(t)}<b>${esc(t.name)}</b>${sc(t)}</span>`).join("")}${split}</span>`;
  const x2 = multOf(g)>1 ? `<small class="amb">${g.cup?"KUPA ":""}×2</small>` : "";
  const mid = g.state==="in" ? `<span class="mid"><b class="live">● ${g.period>4?"UZ":g.period+". Ç"}</b><small class="muted">${esc(g.clock||"")}</small>${x2}</span>`
    : g.state==="post" ? `<span class="mid"><b class="muted">Bitti</b>${x2}</span>`
    : `<span class="mid"><b class="cond tm">${timeTR(g.start)}</b>${x2}</span>`;
  let right;
  if(!my && !st) right=`<b class="amb">Tahmin et ›</b>`;
  else if(!my) right=`<small class="muted">Tahmin yok</small>`;
  else if(live){ const r=scorePick(g, my, conf); right=`${bPts(r.pts)}<small class="muted">${g.state==="in"?(r.w>0?"Tutuyor":"Tutmuyor"):`${r.w>0?"✓":"✗"} ${r.m?"✓":"✗"} ${r.s?"✓":"✗"}`}</small>`; }
  else { const w = my.winner===g.home.abbr ? g.home : g.away;
    right=`<span class="pk">${bLogo(w,20)}<small class="muted ell">+${esc(my.margin)} · ${esc(bSur(my.scorerName))}</small><b class="amb">${conf?"★":""}</b><b class="ok">✓</b></span>${st?'<small class="muted">Kilitli</small>':""}`; }
  const act = !st ? `data-bdeck="${g.id}"` : live ? `data-bbox="${g.id}"` : `data-binfo="${g.id}"`;
  return `<button class="b-row" type="button" ${act}>${teams}${mid}<span class="right">${right}</span></button>`;
}
function betaTonight(){
  const box=$("#bg"); if(!box) return;
  if($("#sheet").classList.contains("hide")) S.day=S.today;
  const D=S.days[S.today];
  if(!D){ box.innerHTML=skeletonCards(3); return; }
  if(!D.games.length){ BETA.sub=dayNice(S.today,{day:"numeric",month:"long"})+" · maç yok"; box.innerHTML=betaOffNight(); return; }
  prefetchInfo(D);
  const daily=D.daily[S.uid]||{}, n=D.games.length, done=D.games.filter(g=>D.picks[g.id]?.[S.uid]).length;
  const anyLive=D.games.some(g=>g.state!=="pre"), locked=D.games.some(started);
  const pts=dayPoints(S.today), mine=pts[S.uid]?.pts||0;
  const rank = S.order.filter(u=>(pts[u]?.pts||0)>mine).length+1;
  const nIn=D.games.filter(g=>g.state==="in").length, nPost=D.games.filter(g=>g.state==="post").length;
  BETA.sub = anyLive ? `Senin puanın ${mine>0?"+":""}${mine} · gecede ${rank}. · ${nIn} canlı · ${nPost} bitti`
    : `${n} maç · ilk kilit ${timeTR(D.games[0].lock)} · ${done}/${n} tamam`;
  const bg = daily.confGame ? D.games.find(g=>g.id===daily.confGame) : null;
  const bTeam = bg ? (D.picks[bg.id]?.[S.uid]?.winner || bg.home.abbr) : "";
  const q = questionOf(S.today);
  let extras;
  if(!locked) extras = BX2([["Banko", bg?`${escA(bTeam)} ★`:"Seç", bg?`${escA(bg.away.abbr)} @ ${escA(bg.home.abbr)}`:"2 kat / -1", !bg, "banko"],
    ["Günün oyuncusu", daily.dayPlayerName?esc(bSur(daily.dayPlayerName)):"Seç", `bilirsen +${dpValue(S.today)}`, !daily.dayPlayerId, "dp"],
    ["Gecenin sorusu", daily.q?(daily.q==="y"?"Evet":"Hayır"):"Cevapla", "doğruysa +1", !daily.q, "q"]]);
  else { const dpr=dayPlayerResult(S.today,S.uid), qr=questionResult(S.today);
    const br = bg ? scorePick(bg, D.picks[bg.id]?.[S.uid], true) : null;
    extras = BX2([["Banko", bg?`${escA(bTeam)} ${bg.state==="post"?(br.w>0?"✓":"✗"):"★"}`:"Yok", bg?(bg.state==="post"?(br.w>0?"2 kat aldı":"-1"):bg.state==="in"?"sürüyor":"bekliyor"):""],
      ["Günün oyuncusu", dpr?esc(bSur(dpr.name)):"Yok", dpr?(dpr.final?(dpr.hit?`+${dpValue(S.today)}`:"tutmadı"):dpr.leading?"şu an önde":"bekliyor"):""],
      ["Gecenin sorusu", daily.q?(daily.q==="y"?"Evet":"Hayır"):"Yok", qr?.final?(qr.ans===daily.q?"+1":`cevap ${qr.ans==="y"?"evet":"hayır"}`):"bekliyor"]]); }
  const prog = YE() ? (D.games.some(g=>g.state==="pre"&&!started(g))?yIndex(D):"") : anyLive ? "" : `<div class="b-prog"><i style="width:${done/n*100}%"></i></div>`;
  const lt=betaLtDue(), ltRow = lt ? `<button class="b-gr b-ltrow" type="button" data-blt2="${lt.k}">⏳ <b>Uzun vade kilitleniyor:</b> ${esc(ltTitle(lt.k).split(" · ")[0])} ${lt.n}/${lt.of} · ${Math.floor(lt.ms/864e5)?Math.floor(lt.ms/864e5)+" gün ":""}${Math.floor(lt.ms%864e5/36e5)} sa kaldı <b class="amb">›</b></button>` : "";
  (YE()?h=>yMorph(box,h):h=>{ box.innerHTML=h; })(`<div class="b-wrap">${prog}${YE()&&yMode()==='sahne'&&!locked?'':extras.replace('class="b-bx"','class="b-bx b-ext"')}${ltRow}
    ${YE()?yTonight(D):`<div class="b-gr">${D.games.map(g=>betaRow(g,D)).join("")}</div>`}
    <p class="b-note">${anyLive?"Satıra dokun: box score, akış ve herkesin seçimi.":YE()?(yMode()==="sahne"?"Kazanacak takıma doğru çek; çektikçe fark artar. Sonra skoreri seç, tahmin kendiliğinden kaydedilir. Kazananı bilirsen +1 (sürprizde +2 ya da +3), fark 3 sayıya kadar yakınsa +1, tam tutarsa +2, skorer +1.":"Kazanacak takıma doğru çek; çektikçe fark artar. Saate dokununca maç kartı açılır."):"Satıra dokununca o maçın kartı açılır: kazanan, fark ve skorer."}</p>
    </div>`);
}
// maç olmayan gece: yarının maçları ve Serbest atış (puanı etkilemez)
BETA.ft={on:false,done:false,shots:0,score:0,streak:0,hist:[],zone:[38,30],pos:0,dir:1,speed:.9,last:"",lastOk:false,raf:0,best:+(lsGet("ftBest")||0)};
function ftZone(w){ return [6+Math.random()*(88-w), w]; }
function ftStart(){ Object.assign(BETA.ft,{on:true,done:false,shots:0,score:0,streak:0,hist:[],zone:ftZone(30),pos:0,dir:1,speed:.9,last:"",lastOk:false,newBest:false}); betaTonight(); ftLoop(); }
function ftLoop(){ const F=BETA.ft; cancelAnimationFrame(F.raf); let prev=performance.now();
  const step=t=>{ if(!F.on||F.done||S.tab!=="bugece") return; const dt=Math.min(40,t-prev); prev=t; F.pos+=F.dir*F.speed*dt/16;
    if(F.pos>=100){F.pos=100;F.dir=-1;} if(F.pos<=0){F.pos=0;F.dir=1;} const m=$("#ftm"); if(m) m.style.left=F.pos+"%"; F.raf=requestAnimationFrame(step); };
  F.raf=requestAnimationFrame(step); }
function ftShoot(){ const F=BETA.ft; if(!F.on||F.done) return; const [l,w]=F.zone, p=F.pos, c=l+w/2; let pts=0, msg;
  if(p>=l && p<=l+w){ const sw=Math.abs(p-c)<=w/6; F.streak++; pts=(sw?3:2)+(F.streak>=3?1:0); msg=(sw?"Filesiz! +":"Girdi +")+pts+(F.streak>=3?" · seri bonusu":""); F.speed=Math.min(2.4,F.speed+.13); F.zone=ftZone(Math.max(9,w-3)); }
  else { F.streak=0; msg=Math.abs(p-c)<w/2+7?"Çemberden döndü":"Hava topu"; F.zone=ftZone(w); }
  F.score+=pts; F.shots++; F.hist.push(pts); F.last=msg; F.lastOk=pts>0;
  if(F.shots>=10){ F.done=true; F.newBest=F.score>F.best; if(F.newBest){ F.best=F.score; lsSet("ftBest",String(F.score)); } ftSaveScore(F.score); }
  betaTonight(); setTimeout(()=>$('[data-ft="shoot"]')?.focus({preventScroll:true}),0); }
function ftCard(){
  const F=BETA.ft, head=`<div class="ft-h"><span class="ft-ic">🏀</span><span><b>Serbest atış</b><small>İşaret yeşildeyken at · ortası filesiz sayılır</small></span></div>`;
  const dots=`<div class="ft-dots">${Array.from({length:10},(_,k)=>`<i class="${F.hist[k]==null?"":F.hist[k]?"ok":"no"}"></i>`).join("")}</div>`;
  if(BETA.ftLb.day!==S.today && !ftCard.l){ ftCard.l=1; ftLoad().then(()=>{ ftCard.l=0; if(S.tab==="bugece") betaTonight(); }); }
  const R=BETA.ftLb.rows||[], lead=R[0];
  const board = R.length ? `<div class="b-lb"><span>LİGDE BUGÜN</span><span>${R.length} kişi oynadı</span></div><div class="b-gr b-rank">${((pl)=>R.slice(0,8).map((x,i)=>`<div class="b-rk ${x.uid===S.uid?"me":""}"><span class="pl">${pl[i]<=3?MEDAL[pl[i]]:pl[i]}</span>${avatar(x.uid,"sm")}<span class="nm"><b style="color:${col(x.uid)}">${esc(S.players[x.uid]?.club||pname(x.uid))}</b></span><span class="pt"><b class="tnum">${x.s}</b></span></div>`).join(""))(sharedPlaces(R,x=>x.s))}</div>` : "";
  if(!F.on) return `<div class="b-gr ft">${head}${BX2([["En iyin",F.best?String(F.best):"–","40 üzerinden"],["Ligde bugün",lead?esc(S.players[lead.uid]?.club||pname(lead.uid))+" "+lead.s:"–",lead?"en iyi skor":"henüz kimse"],["Puan","Etkilemez","sadece eğlence"]])}<button class="btn primary ft-go" type="button" data-ft="start">Oyna · 10 atış</button>${board}</div>`;
  if(F.done) return `<div class="b-gr ft">${head}${dots}<div class="ft-res"><b class="cond tnum">${F.score}</b><small class="${F.newBest?"amb":"muted"}">${F.newBest?"Yeni rekorun!":"En iyin "+F.best}</small></div><button class="btn primary ft-go" type="button" data-ft="start">Tekrar oyna</button>${board}</div>`;
  const [l,w]=F.zone, c=l+w/2;
  return `<div class="b-gr ft">${head}<div class="ft-st"><span>Atış <b>${F.shots+1}/10</b></span><span>Skor <b class="tnum">${F.score}</b></span><span>Seri <b>${F.streak?F.streak+" 🔥":"0"}</b></span></div>${dots}
    <div class="ft-bar" aria-hidden="true"><i class="z" style="left:${l}%;width:${w}%"></i><i class="c" style="left:${c-w/6}%;width:${w/3}%"></i><i id="ftm" class="m" style="left:${F.pos}%"></i></div>
    <b class="ft-msg ${F.last?(F.lastOk?"ok":"no"):""}" role="status">${F.last||"Hazır olunca at"}</b><button class="btn primary ft-go big" type="button" data-ft="shoot">At</button></div>`;
}
function betaOffNight(){
  let tm=shiftDay(S.today,1);
  if(IS_EL){ // ilk maçlı günü bul (en fazla 7 gün ileri)
    for(let i=1;i<=7;i++){ const d=shiftDay(S.today,i); if(!S.days[d]){ tm=d; break; } tm=d; if(S.days[d].games.length) break; }
    if(!S.days[tm] && BETA.tmLoad!==tm){ BETA.tmLoad=tm; loadDay(tm).then(()=>{ BETA.tmLoad=null; if(S.tab==="bugece") render(); }).catch(()=>{}); }
  }
  const T=S.days[tm], isTm = tm===shiftDay(S.today,1), dl = isTm ? "YARIN" : esc(dayNice(tm,{weekday:"long"}).toLocaleUpperCase("tr"));
  if(!IS_EL && !T && !BETA.tmLoad){ BETA.tmLoad=1; loadDay(tm).then(()=>{ if(S.tab==="bugece") render(); }).catch(()=>{}); }
  const first=T?.games[0];
  const list = T ? (T.games.length ? `<div class="b-gr">${T.games.map(g=>`<button class="b-row" type="button" data-binfo="${g.id}" data-bday="${tm}"><span class="teams">${[g.away,g.home].map(t=>`<span class="t">${bLogo(t)}<b>${esc(t.name)}</b></span>`).join("")}</span><span class="mid"><b class="cond tm">${timeTR(g.start)}</b></span><span class="right"><b class="amb">Maç önü ›</b></span></button>`).join("")}</div>` : `<p class="b-note">Yarın da maç yok.</p>`) : skeletonCards(2);
  return `<div class="b-wrap"><div class="b-gr b-empty"><span class="ico">🌙</span><span><b>Bu gece ${LGDE} maç yok</b><small>${first?(isTm?`Yarının ilk maçı ${timeTR(first.start)} · tahminler yarın sabah açılır`:`Sıradaki maçlar ${esc(dayNice(tm,{day:"numeric",month:"long",weekday:"long"}))} ${timeTR(first.start)}'de`):T?"Önümüzdeki günlerde maç yok":"Sıradaki maçlar yükleniyor"}</small></span></div>
    ${ftCard()}<div class="b-lb"><span>${dl} · ${esc(dayNice(tm,{day:"numeric",month:"long"}).toLocaleUpperCase("tr"))}</span><span>${T?.games.length?T.games.length+" maç":""}</span></div>${list}
    <div class="b-two"><a class="btn" href="#sonuclar">Dünün maçları ›</a>${IS_EL?`<a class="btn" href="#el-puan">Puan durumu ›</a>`:`<a class="btn" href="#uzun">Uzun vade ›</a>`}</div></div>`;
}
// + menüsü
function betaPlus(open, fromPop){
  BETA.plus=open; const el=$("#bPlus");
  if(open){
    const n=$("#chatN"), chatN = n && !n.classList.contains("hide") ? n.textContent : "";
    const tb=(k,t,icn)=>`<button type="button" data-p="${k}">${bic(icn,19)}<span>${t}</span></button>`;
    const ball=(k,t,icn,cls,tag="")=>`<button type="button" class="ball" data-p="${k}"><span class="c ${cls}">${bic(icn,26)}${tag}</span><span>${t}</span></button>`;
    el.innerHTML = YE()&&!IS_EL ? yMenu(chatN) : `<div class="b-plus-in"><h3 class="cond">Daha fazla</h3>
      <div class="ptop">${tb("rules","Kurallar","rules")}${tb("score","Puanlama","calc")}${tb("news","Yenilikler","news")}${tb("req","İstek / sorun","req")}${tb("inv","Davet et","inv")}</div>
      <div class="balls">${ball("night","Gece özeti","moon","c1")}${ball("lt","Uzun vade","hour","c2")}${ball("badges","Rozetler","badge","c3")}
        ${ball("chat","Sohbet","chat","c4", chatN?`<i class="tag">${esc(chatN)}</i>`:"")}${ball("lb","LetterBasket","book","c5",'<i class="tag new">YENİ</i>')}${IS_EL?"":ball("trade","Takas","trade","c7",'<i class="tag new">YENİ</i>')}${ball("set","Ayarlar","gear","c6")}</div>
      <div class="pfoot"><button type="button" data-p="theme">${bic(isDark()?"sun":"moon",16)} ${isDark()?"Açık tema":"Koyu tema"}</button><button type="button" data-p="old">${bic("old",16)} Eski görünüm</button></div>
      <button class="closeplus" type="button" data-b="plus" aria-label="Kapat">${bic("x",24,2.8)}</button></div>`;
    el.classList.remove("hide"); document.body.classList.add("b-noscroll");
    if(!BETA.plusHist){ try{ history.pushState({bplus:1},""); BETA.plusHist=true; }catch(e){} }
    setTimeout(()=>(el.querySelector(".closeplus")||el.querySelector(".closeplus2"))?.focus({preventScroll:true}),0);
  } else {
    el.classList.add("hide"); document.body.classList.remove("b-noscroll");
    if(BETA.plusHist && !fromPop){ BETA.plusHist=false; history.back(); }
  }
  betaNav(BTABS[S.tab] ?? "");
}
function betaPlusGo(k){
  // 1.42.3: menü kapanırken geri gidiş (history.back) bitmeden yeni sayfaya geçilmez; telefonda yavaş gelen geri gidiş yeni sayfayı geri alıyordu
  const hadHist=BETA.plusHist; betaPlus(false);
  const go = h => { location.hash=h; };
  const after = fn => { if(!hadHist) return setTimeout(fn, 0); let done=false; const once=()=>{ if(done) return; done=true; removeEventListener("popstate", once); setTimeout(fn, 0); }; addEventListener("popstate", once); setTimeout(once, 700); };
  after(()=>{
    if(k.startsWith("y:")) yOda(k.slice(2)); else if(k==="rules") openRules(); else if(k==="score") openScoringGuide(); else if(k==="news") openNews(true); else if(k==="req") openReport(); else if(k==="inv") openInvite();
    else if(k==="night"){ BETA.nday=null; BETA.navDepth++; location.hash="#gece"; }
    else if(k==="lt") go("#uzun"); else if(k==="badges") betaOpenProf(S.uid,"roz"); else if(k==="chat") openChat();
    else if(k==="lb"){ BETA.navDepth++; location.hash="#lb"; }
    else if(k==="trade"){ BETA.navDepth++; location.hash="#takas"; }
    else if(k==="set") betaOpenProf(S.uid,"ayar");
    else if(k==="theme") $("#theme").click();
    else if(k==="old"){ switchUI(false); }
  });
}
function betaClick(e){
  const t=e.target.closest("[data-blt2],[data-bnsub],[data-bintro],[data-blt],[data-bmd],[data-bms],[data-bmp],[data-bgece],[data-brk],[data-bnd],[data-bshare],[data-bptab],[data-brival],[data-bpu],[data-bhist],[data-bwr],[data-bth],[data-blang],[data-b],[data-p],[data-bx],[data-bdeck],[data-bbox],[data-binfo],[data-ft],#bStrip"); if(!t) return;
  const d=t.dataset;
  if(t.id==="bStrip") return betaFillMissing();
  if(d.blt2){ allPlayers().catch(()=>{}).then(()=>openLT(d.blt2)); return; }
  if(d.bnsub){ S.nba.sub=d.bnsub; if(S.tab==="nba"){ e.preventDefault(); renderNBA(); betaHead(); } return; }
  if(d.bintro!=null){ BETA.intro=0; location.hash="#bugece"; scrollTo({top:0}); setTimeout(betaIntro,300); return; }
  if(d.blt){ BETA.ltOpen = BETA.ltOpen===d.blt ? null : d.blt; renderUzun(); betaUzun(); return; }
  if(d.bmd!=null && d.bgo){ BETA.mday=shiftDay(S.today,+d.bmd); location.hash="#"+d.bgo; return; }
  if(d.bmd!=null){ BETA.mday = d.bmd==="0" ? S.today : shiftDay(betaMDay(), +d.bmd); betaMaclar(); betaHead(); scrollTo({top:0}); return; }
  if(d.bms){ BETA.mseg=d.bms; betaMaclar(); return; }
  if(d.bmp){ BETA.mperson=d.bmp; betaMaclar(); return; }
  if(d.bgece){ BETA.nday=d.bgece; BETA.navDepth++; location.hash="#gece"; return; }
  if(d.brk){ BETA.rankOpen = BETA.rankOpen===d.brk ? null : d.brk; betaRank(); return; }
  if(d.bnd){ const n=shiftDay(betaNightDay(), +d.bnd); if(n>betaNightDay.max()) return; BETA.nday=n; betaNight(); betaHead(); return; }
  if(d.bshare){ S.day=d.bshare; nightSummary(); return; }
  if(d.bptab){ (BETA.prof ||= {u:S.uid}).tab=d.bptab; BETA.pageKey=""; betaPage(); return; }
  if(d.bpu){ return betaOpenProf(d.bpu, d.bput||"ozet"); }
  if(d.bhist) return openHistory(d.bhist);
  if(d.bwr) return openWrapped(d.bwr);
  if(d.brival!=null) return betaRival(d.brival);
  if(d.bth){ betaSetTheme(d.bth); return; }
  if(d.blang){ if(d.blang!==LANG) setLang(d.blang); return; }
  if(d.b==="plus") return betaPlus(!BETA.plus);
  if(d.b==="me") return betaOpenProf(S.uid,"ozet");
  if(d.b==="back"){ if(BETA.navDepth>0){ BETA.navDepth--; history.back(); } else location.hash="#bugece"; return; }
  if(d.b==="search") return openSearch();
  if(d.b==="el") return elToggle();
  if(d.b==="elme") return openEL();
  if(d.p) return betaPlusGo(d.p);
  if(d.bx) return betaExtra(d.bx);
  if(d.ft){ return d.ft==="start" ? ftStart() : ftShoot(); }
  if(d.bdeck){ return betaDeckOpen(d.bdeck); }
  if(d.bbox||d.binfo){ const day=d.bday||S.today, g=S.days[day]?.games.find(x=>x.id===(d.bbox||d.binfo)); if(!g) return; return d.bbox && g.state!=="pre" ? openBox(g) : openInfo(g); }
}

// 1.32.0 (beta): Profil, Rozetler ve Ayarlar ayrı tam sayfalar. Profil: Özet · İstatistik · Düzenle.
// Ayarlar yalnızca ayar (otomatik tahmin, mail, tema, dil, hesap); profil bilgileri Düzenle'de.
BETA.navDepth = 0;
addEventListener("hashchange", ()=>{ if(BETA.on && ["profil","rozetler","ayarlar"].includes((location.hash||"").slice(1))) BETA.pageKey=""; });
function betaProfU(){ const u=BETA.prof?.u; return u && S.players[u] ? u : S.uid; }
function betaOpenProf(u, tab="ozet"){
  if(!S.players[u]) u=S.uid;
  const h = tab==="roz" ? "#rozetler" : tab==="ayar" ? "#ayarlar" : "#profil";
  BETA.prof = {u, tab: tab==="ayar"||tab==="roz" ? (BETA.prof?.tab||"ozet") : (tab==="ist"||tab==="duz" ? tab : "ozet")};
  if(u!==S.uid && BETA.prof.tab==="duz") BETA.prof.tab="ozet";
  BETA.pageKey="";
  const go = () => { if(location.hash===h){ render(); scrollTo({top:0}); } else { BETA.navDepth++; location.hash=h; scrollTo({top:0}); } };
  if(!$("#sheet").classList.contains("hide")){ closeSheet(); setTimeout(go, 120); } else go();
}
async function betaRival(u){
  const cur=S.players[S.uid]?.rival, v=cur===u?"":u;
  try{ await updateDoc(doc(S.db,"players",S.uid),{rival:v}); S.players[S.uid].rival=v; toast(v?`${pname(u)} artık rakibin.`:"Rakip kaldırıldı."); BETA.pageKey=""; render(); }catch(e){ toast("Kaydedilemedi."); }
}
function betaSetTheme(v){
  try{ if(v==="system"){ localStorage.removeItem("theme"); delete document.documentElement.dataset.theme; } else { localStorage.setItem("theme", v); document.documentElement.dataset.theme=v; } }catch(e){}
  try{ paintTheme(); }catch(e){} applyTheme(); BETA.pageKey=""; render();
}
function betaEnsurePages(){
  if($("#view-profil")) return;
  $("#view-bugece").insertAdjacentHTML("afterend", `<section id="view-profil" data-view class="hide"><div id="bpf" class="b-page"></div></section>
    <section id="view-rozetler" data-view class="hide"><div id="brz" class="b-page"></div></section>
    <section id="view-ayarlar" data-view class="hide"><div id="bst" class="b-page"></div></section>
    <section id="view-gece" data-view class="hide"><div id="bnt" class="b-page"></div></section>
    <section id="view-maclar" data-view class="hide"><div id="bmc" class="b-page"></div></section>
    <section id="view-lb" data-view class="hide"><div id="blbx" class="b-page"></div></section>
    <section id="view-takas" data-view class="hide"><div id="btr" class="b-page"></div></section>
    <section id="view-canli" data-view class="hide"><div id="bcl" class="b-page"></div></section>`);
}
function betaPage(){
  betaEnsurePages(); $("#view-"+S.tab)?.classList.remove("hide");
  BETA.prof ||= {u:S.uid, tab:"ozet"};
  const u=betaProfU(), ptab=BETA.prof.tab||"ozet";
  // Özet ve Rozetler veri gelince yenilenir; Düzenle ve Ayarlar yazılırken bozulmasın diye yalnızca sayfaya girişte çizilir
  const live = (S.tab==="profil" && ptab!=="duz") || S.tab==="rozetler" ? `${S.days[S.today]?.fsAt||0}|${Object.keys(S.arch.games||{}).length}|${ALLP?1:0}` : "";
  const key=S.tab+"|"+u+"|"+ptab+"|"+live;
  if(S.tab==="profil") betaProfHead(u);
  if(BETA.pageKey===key) return;
  BETA.pageKey=key;
  // aynı anda yalnızca bir #prof olsun (eski Düzenle/ayar kodu bu kimliği kullanır)
  for(const [id,t] of [["bpf","profil"],["brz","rozetler"],["bst","ayarlar"]]) if(t!==S.tab){ const el=$("#"+id); if(el) el.innerHTML=""; }
  if(S.tab==="profil") betaProfBody(u);
  if(S.tab==="rozetler") betaBadgesPage(u);
  if(S.tab==="ayarlar") betaSettingsPage();
}
function betaProfHead(u){
  const box=$("#bpf"); if(!box) return;
  if(!ALLP && !betaProfHead.w){ betaProfHead.w=1; allPlayers().then(()=>{ if(S.tab==="profil") betaProfHead(betaProfU()); }).catch(()=>{}); }
  if(!box.querySelector("#bpHead")) box.innerHTML=`<div id="bpHead"></div><div id="bpBody"></div>`;
  const me=u===S.uid, p=S.players[u]||{}, st=profStats(u), inv=invitedBy(u);
  const fav=p.favTeam && ALLP?.teams.find(t=>t.a===p.favTeam);
  const daysIn=Math.max(1, Math.floor((Date.now()-(p.joined||Date.now()))/864e5)+1);
  const tab=BETA.prof?.tab||"ozet", tabs=[["ozet","Özet"],["ist","İstatistik"], ...(me?[["duz","Düzenle"]]:[])];
  const rival=S.players[S.uid]?.rival===u;
  $("#bpHead").innerHTML = `<div class="b-gr bq-card" style="--pc:${col(u)}">
      <div class="bq-top">${avatar(u,"lg")}<span class="bq-id"><b style="color:${col(u)}">${esc(pname(u))}</b>${p.club?`<small>${esc(p.club)}</small>`:""}${p.bio?`<i>“${esc(p.bio)}”</i>`:""}</span></div>
      <div class="b-bx"><div><small>Sıra</small><b>${st.rank}.</b><i>${S.order.length} kişi</i></div><div><small>Puan</small><b>${st.tot}</b><i>sezon</i></div><button type="button" data-bpu="${u}" data-bput="roz"><small>Rozet</small><b>${st.badges}</b><i>hepsini gör ›</i></button></div>
      <p class="bq-meta">${p.favTeam?`<button class="linkish" type="button" data-tp="${safeId(p.favTeam)}">${esc(fav?.n||p.favTeam)}</button> taraftarı · `:""}Ligde ${daysIn}. günü${inv.length?` · Lige getirdiği: ${inv.map(x=>`<b style="color:${col(x)}">${esc(pname(x))}</b>`).join(", ")}`:""}</p>
      ${!me?`<div class="b-two"><button class="btn" type="button" data-dmto="${u}">✉️ Mesaj gönder</button><button class="btn ${rival?"on":""}" type="button" data-brival="${u}">${rival?"✓ Rakibim":"Rakibim yap"}</button></div>`:""}
    </div>
    <div class="b-seg" style="grid-template-columns:repeat(${tabs.length},1fr)">${tabs.map(([k,l])=>`<button type="button" data-bptab="${k}" aria-pressed="${tab===k}">${l}</button>`).join("")}</div>`;
}
// 1.51.0: profil › sezon boyu gece puanı çizgisi ve aynı gecelerin lig ortalaması
function nightLineHTML(u, nights){
  const N=(nights||[]).filter(x=>x.p && Object.keys(x.p).length);
  if(!N.length) return "";
  const pts=N.map(x=>{ const vs=Object.values(x.p).map(v=>v?.pts).filter(v=>v!=null); return {d:x.d, v:x.p[u]?.pts??null, a:vs.length?vs.reduce((t,v)=>t+v,0)/vs.length:0, w:x.w?.st==="w"&&x.w.u===u}; });
  const mine=pts.filter(p=>p.v!=null), d1=v=>v.toFixed(1).replace(".",",");
  const myAvg=mine.length?mine.reduce((t,p)=>t+p.v,0)/mine.length:0, lgAvg=pts.reduce((t,p)=>t+p.a,0)/pts.length, above=mine.filter(p=>p.v>p.a).length;
  const W=320, H=110, pad=8, lo=Math.min(0,...mine.map(p=>p.v),...pts.map(p=>p.a)), hi=Math.max(3,...mine.map(p=>p.v),...pts.map(p=>p.a));
  const x=i=>(pts.length<2?W/2:pad+i*(W-2*pad)/(pts.length-1)).toFixed(1), y=v=>(H-pad-(v-lo)/((hi-lo)||1)*(H-2*pad)).toFixed(1);
  const path=(f)=>{ let d="", on=false; pts.forEach((p,i)=>{ const v=f(p); if(v==null){ on=false; return; } d+=`${on?"L":"M"}${x(i)},${y(v)}`; on=true; }); return d; };
  const c=col(u);
  return `<div class="b-lb"><span>SEZON BOYU GECELER</span><span>${pts.length} gece</span></div>
    <div class="b-gr nl"><div class="nl-c"><svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-label="Gece puanları ve lig ortalaması">
      ${lo<0?`<line x1="0" x2="${W}" y1="${y(0)}" y2="${y(0)}" class="z"/>`:""}
      <path d="${path(p=>p.a)}" class="avg"/><path d="${path(p=>p.v)}" style="stroke:${c}" class="me"/>
      ${pts.map((p,i)=>p.v==null?"":`<circle cx="${x(i)}" cy="${y(p.v)}" r="${p.w?4:2.6}" style="fill:${p.w?"var(--amber)":c}"><title>${dayNice(p.d,{day:"numeric",month:"short"})}: ${p.v} puan · lig ort. ${d1(p.a)}</title></circle>`).join("")}</svg>
      ${pts.length<=14?`<div class="nl-vals">${pts.map((p,i)=>p.v==null?"":`<b class="tnum" style="left:${(x(i)/W*100).toFixed(1)}%;top:${(y(p.v)/H*100).toFixed(1)}%">${p.v}</b>`).join("")}</div>`:""}</div>
      <div class="nl-ax"><small>${dayNice(pts[0].d,{day:"numeric",month:"short"})}</small><small>${dayNice(pts[pts.length-1].d,{day:"numeric",month:"short"})}</small></div>
      <div class="nl-k"><span><i style="background:${c}"></i>Gece puanı · ort. <b>${d1(myAvg)}</b></span><span><i class="d"></i>Lig ortalaması · <b>${d1(lgAvg)}</b></span><span><i style="background:var(--amber);border-radius:50%"></i>Kazandığı gece</span></div>
      <p class="cl-hint" style="margin:6px 0 0">Lig ortalamasının üstünde kaldığı gece: <b>${above}/${mine.length}</b>.</p></div>`;
}
function betaProfBody(u){
  const box=$("#bpBody"); if(!box) return;
  const tab=BETA.prof?.tab||"ozet", me=u===S.uid, st=profStats(u);
  if(tab==="duz" && me){ box.innerHTML=`<div class="b-old"><div id="prof"></div></div>`; BETA.profMode="duz"; paintProfile(); return; }
  if(tab==="ist"){
    box.innerHTML = `<div class="b-wrap"><div class="b-two"><button class="btn" type="button" data-bhist="${u}">📋 ${me?"Tahmin geçmişin":"Tahmin geçmişi"}</button><button class="btn" type="button" data-bwr="${u}">✨ Sezon özeti</button></div>
      ${betaIst(u, st)}
      <details class="b-gr bi-more"><summary>Daha ayrıntılı istatistikler<small>ESPN'e karşı, şans, analiz, rekorlar, aylık tablo</small></summary><div class="b-old">${(me?"":compareHTML(S.uid,u)) + espnVsHTML(u) + luckHTML(u) + analysisHTML(u) + recordsHTML(u, st) + statsBody(u)}</div></details></div>`;
    if(!ALLP) allPlayers().then(()=>{ if(S.tab==="profil"){ BETA.pageKey=""; betaPage(); } }).catch(()=>{});
    return;
  }
  // Özet
  const kpi=(l,v,s)=>`<div><small>${l}</small><b>${v}</b>${s?`<i>${s}</i>`:""}</div>`;
  let h = `<div class="b-bx">${kpi("Kazandığı gece", st.won, "")}${kpi("Kazananı bilme", pctTxt(st.w,st.n), st.n+" maç")}${kpi("Tutan banko", `${st.cOk}/${st.c}`, "")}</div>
    <div class="b-bx">${kpi("En uzun seri", st.streak, "gece üst üste")}${kpi("En iyi gece", st.top?st.top.v:"–", st.top?dayNice(st.top.d,{day:"numeric",month:"short"}):"")}${kpi("Bu seri", st.curStreak, "gece")}</div>`;
  h += nightLineHTML(u, st.nights);
  const D=S.days[S.today];
  if(D?.games.length){
    const locked=D.games.some(started), canSee=locked||me;
    h += `<div class="b-lb"><span>BU GECENİN TAHMİNLERİ</span><span>${D.games.length} maç</span></div>`;
    if(!canSee){ const k=D.progress?.[u]?.size||0; h += `<div class="b-gr bq-note">Seçimler ilk kilitte (${timeTR(D.games[0].lock)}) açılır. Şu an ${k}/${D.games.length} maça tahmin yaptı.</div>`; }
    else h += `<div class="b-gr">${D.games.map(g=>{ const pk=D.picks[g.id]?.[u], conf=D.daily[u]?.confGame===g.id;
      const teams=`<span class="teams">${[g.away,g.home].map(t=>`<span class="t">${bLogo(t)}<b>${escA(t.abbr)}</b></span>`).join("")}</span>`;
      let right;
      if(u!==S.uid && !started(g)) right=`<small class="muted">${timeTR(g.lock)}'de açılır</small>`;
      else if(!pk) right=`<small class="muted">Tahmin yok</small>`;
      else { const r=started(g)?scorePick(g,pk,conf):null; const w=pk.winner===g.home.abbr?g.home:g.away;
        right=`<span class="pk">${bLogo(w,20)}<small class="muted ell">+${esc(pk.margin)} · ${esc(bSur(pk.scorerName))}</small><b class="amb">${conf?"★":""}</b><span>${r?bPts(r.pts):""}</span></span>`; }
      return `<div class="b-row bq-row">${teams}<span class="mid"><b class="cond tm">${timeTR(g.start)}</b></span><span class="right">${right}</span></div>`; }).join("")}</div>`;
  }
  const tm={}; for(const x of st.recs) for(const t of [x.home.abbr,x.away.abbr]){ tm[t] ||= {n:0,ok:0}; tm[t].n++; if(x.r.w>0) tm[t].ok++; }
  // 1.51.0: en az 5 maç şartı; en iyi 3 takımın yanında en çok yanıldığı takım
  const TMIN=5, elig=Object.entries(tm).filter(([,v])=>v.n>=TMIN), rt=v=>v.ok/v.n;
  const bestT=[...elig].sort((a,b)=>rt(b[1])-rt(a[1])||b[1].n-a[1].n).slice(0,3);
  const worstT=elig.length>3 ? [...elig].sort((a,b)=>rt(a[1])-rt(b[1])||b[1].n-a[1].n).find(x=>!bestT.includes(x)) : null;
  const tBtn=([k,v],bad)=>`<button type="button" data-tp="${k}" class="${bad?"tm-bad":""}"><img class="b-logo" src="${LOGO_SMALL(k)}" alt="" width="26" height="26"><b>%${Math.round(v.ok/v.n*100)}</b><i>${bad?"en çok yanıldığı · ":""}${v.ok}/${v.n} maç</i></button>`;
  h += `<div class="b-lb"><span>EN İYİ BİLDİĞİ TAKIMLAR</span><span>en az ${TMIN} maç</span></div>`;
  h += bestT.length ? `<div class="b-bx">${bestT.map(x=>tBtn(x)).join("")}</div>${worstT?`<div class="b-bx" style="grid-template-columns:1fr">${tBtn(worstT,true)}</div>`:""}`
    : `<div class="b-gr bq-note">Bir takımın maçlarında en az ${TMIN} tahmin olunca burada çıkar.</div>`;
  if(BETA.lbx.at) h += lbFavHTML(u, lbGames()).replace(/data-lbfavpick/g, 'data-lbfavgo');
  else lbxLoad().then(()=>{ if(S.tab==="profil" && (BETA.prof?.tab||"ozet")==="ozet"){ BETA.pageKey=""; betaPage(); } });
  h += `<button class="btn b-wide" type="button" data-bpu="${u}" data-bput="roz">🏅 Rozetler · ${st.badges} kazanıldı ›</button>`;
  box.innerHTML = `<div class="b-wrap">${h}</div>`;
}
function betaBadgesPage(u){
  const box=$("#brz"); if(!box) return;
  const others = S.order.filter(x=>S.players[x]);
  box.innerHTML = `<div class="b-chips">${others.map(x=>`<button class="chip" type="button" data-bpu="${x}" data-bput="roz" aria-pressed="${x===u}">${esc(pname(x))}</button>`).join("")}</div>
    <div class="b-lb"><span>ROZETLER</span><span>kazanılanlar ve ilerleyenler başta · dokun: ayrıntı</span></div>
    <div class="b-chips" id="bzCats"><button class="chip" type="button" data-bzc="" aria-pressed="${!BETA.bzCat}">Hepsi</button>${BCATS.filter(([c])=>BFAM.some(f=>f[1]===c)).map(([c,i,n])=>`<button class="chip" type="button" data-bzc="${c}" aria-pressed="${BETA.bzCat===c}">${i} ${esc(n.replace(/ \(.*\)$/,""))}</button>`).join("")}</div>
    <div class="b-old b-badges" id="bzAll">${badgesFull(u)}</div>`;
  BETA.bzU=u; betaBzTag(); betaBzFilter();
  const on=box.querySelector('.b-chips [aria-pressed="true"]'); if(on) on.scrollIntoView({inline:"center", block:"nearest"});
}
function betaSettingsPage(){
  const box=$("#bst"); if(!box) return;
  const t=(()=>{ try{ return localStorage.getItem("theme")||"system"; }catch(e){ return "system"; } })();
  box.innerHTML = `<div class="b-wrap">
    <div class="b-lb"><span>GÖRÜNÜM</span><span></span></div>
    <div class="b-gr bs-sec"><b>Tema</b><small>Sistem: telefonun açık / koyu ayarını izler</small>
      <div class="b-seg" style="grid-template-columns:repeat(3,1fr)"><button type="button" data-bth="light" aria-pressed="${t==="light"}">☀ Açık</button><button type="button" data-bth="dark" aria-pressed="${t==="dark"}">☾ Koyu</button><button type="button" data-bth="system" aria-pressed="${t==="system"}">Sistem</button></div>
</div>
    <div class="b-old"><div id="prof"></div></div>
    <div class="b-lb"><span>UYGULAMA</span><span>Sürüm ${VERSION}</span></div>
    <div class="b-two"><button class="btn" type="button" data-p="news">Yenilikler</button><button class="btn" type="button" data-p="req">İstek / sorun</button></div>
    <button class="btn b-wide" type="button" data-bintro>Tanıtımı tekrar göster</button>
    <button class="btn b-wide" type="button" data-p="old">↩ Eski görünüme dön</button>${S.isAdmin&&!IS_EL&&!YE()?'<button class="btn b-wide" type="button" data-yeniac>Yeni tasarımı aç (yalnız sen görürsün)</button>':""}</div>`;
  BETA.profMode="ayar"; paintProfile();
}
// eski Düzenle/ayar kodunun bölümleri: profil bilgileri Düzenle'de, geri kalanı Ayarlar'da
function betaSplitProf(){
  const isProf = h => /^(Gerçek adın|Takım adın|Hakkında|Rengin|Avatar|Favori takım|EuroLeague profilin)/.test(h.trim());
  $$("#prof .pf-sec").forEach(sec=>{ const h=sec.querySelector("h4")?.textContent||""; sec.classList.toggle("hide", sec.classList.contains("pf-nba") || (BETA.profMode==="duz" ? !isProf(h) : isProf(h))); });
  if(BETA.profMode==="duz") betaDuzAcc();
}
// 1.40.1: Düzenle'de her bölüm tek satır (başlık ve şu anki değer); dokununca açılır
function betaDuzAcc(){
  const box=$("#prof"); if(!box) return; const me=S.players[S.uid]||{}; box.classList.add("bd-acc");
  const fav=me.favTeam && ALLP?.teams.find(t=>t.a===me.favTeam);
  const sum={"Gerçek adın":esc(me.name||""), "Takım adın":esc(me.club||"Yok"), "Hakkında":esc(me.bio||"Yok"), "Rengin":`<i class="bd-dot" style="background:${col(S.uid)}"></i>`, "Avatar":avatar(S.uid,"sm"), "Favori takım":me.favTeam?`<img class="b-logo" src="${LOGO_SMALL(me.favTeam)}" alt="">${esc(fav?.n?.split(" ").slice(-1)[0]||escA(me.favTeam))}`:"Yok"};
  const sub={"Gerçek adın":"sıralamada ve girişte görünen ad", "Takım adın":"takma adın, gerçek adının altında", "Hakkında":"profilinde adının altında", "Rengin":"adın ve grafiklerin rengi", "Avatar":"NBA ya da WNBA yıldızları", "Favori takım":"Takımım sekmesi ve logo"};
  $$("#prof .pf-sec:not(.hide)").forEach(sec=>{ if(sec.dataset.acc) return; const h=sec.querySelector("h4"); if(!h) return; const k=Object.keys(sum).find(x=>h.textContent.trim().startsWith(x)); if(!k) return;
    sec.dataset.acc=k; const hd=document.createElement("button"); hd.type="button"; hd.className="bd-acc-h";
    hd.innerHTML=`<span class="m"><b>${k}</b><small>${sub[k]}</small></span><span class="v">${sum[k]}</span><span class="ch">›</span>`;
    const body=document.createElement("div"); body.className="bd-acc-b"; while(sec.firstChild) body.append(sec.firstChild); body.querySelector("h4")?.remove();
    sec.append(hd, body); sec.classList.toggle("open", BETA.duzOpen===k);
    hd.onclick=()=>{ BETA.duzOpen = BETA.duzOpen===k ? null : k; $$("#prof .pf-sec[data-acc]").forEach(x=>x.classList.toggle("open", x.dataset.acc===BETA.duzOpen)); };
  });
}

// tahmin destesinde maç önü: ESPN şansı, son 5 maç, eksikler, son karşılaşma (özet yoksa yüklenir, gelince kart yenilenir)
function betaSwInfo(g){
  if(!S.sums[g.id]?.data && !betaSwInfo.wait?.[g.id]){ (betaSwInfo.wait ||= {})[g.id]=1; loadSummary(g).then(()=>{ if($("#swipe")) paintSwipe(); if(BETA.deck) betaDeckPaint(); }).catch(()=>{}); }
  return (BETA.deck?"":`<div class="row-lbl">Maç önü</div>`) + infoBox(g).replace('<button class="info-box"','<button type="button" data-sw="info" class="info-box sw-info"').replace(/<span class="ib-more">[^<]*<\/span>/,'<span class="ib-more">Takım ve oyuncu istatistikleri ›</span>');
}
document.addEventListener("click", e=>{ if(!e.target.closest("[data-swback]")) return; const i=BETA.swBack||0; openSwipe(); S.swipeIdx=i; paintSwipe(); });
// Yeni görünümde her yazı büyük harfle başlar; ondalıklar virgülle yazılır. Kullanıcı yazıları (sohbet, yorum, profil yazıları) olduğu gibi kalır.
const CAP_SKIP_SEL = "input,textarea,script,style,svg,code,.chat,#chat,.talk,.tk-list,.pf-bio,.bq-id i,[data-nocap],.ch-list,.lbc .tx,.bio,.pf-bio,.ch-q,.ch-t";
const CAP_LOW = /^(vs|ve|veya|ya da|de|da|ile)\b/, CAP_LOW2 = /^(vs|ve|veya|ya da|de|da|ile|dk|sa|sn|ort)\b/;
const capTR = c => c.toLocaleUpperCase("tr");
// 1.40.2: metin kendi kutusunun ilk yazısıysa (önünde yalnızca boşluk ya da satır sonu varsa) büyük harfle başlar; " · " ayracından sonraki parça da öyle
function capStart(t){ for(let p=t.previousSibling; p; p=p.previousSibling){ if(p.nodeType===3 ? p.nodeValue.trim() : p.nodeName!=="BR") return false; } return true; }
function betaCap(root){
  if(!BETA.on || !root) return;
  if(root.nodeType===1 && !root.closest?.(CAP_SKIP_SEL)){
    for(const el of [root, ...root.querySelectorAll?.("input[placeholder],textarea[placeholder]")||[]]){ if(el.type==="email") continue; const ph=el.getAttribute?.("placeholder"); if(ph && /^[a-zçğıöşü]/.test(ph)) el.setAttribute("placeholder", capTR(ph[0])+ph.slice(1)); }
  }
  const w=document.createTreeWalker(root, NodeFilter.SHOW_TEXT); const list=[]; let n; while((n=w.nextNode())) list.push(n);
  for(const t of list){ let v=t.nodeValue; if(!v || !/[a-zçğıöşü.]/.test(v)) continue;
    const par=t.parentElement; if(!par || par.closest(CAP_SKIP_SEL)) continue;
    let nv=v.replace(/(?<![\d.,])(\d+)\.(\d)(?![\d.])/g, "$1,$2");
    const m=nv.match(/^(\s*)([a-zçğıöşü])/);
    if(m && capStart(t) && !CAP_LOW.test(nv.slice(m[1].length)) && !/^\S+@/.test(nv.slice(m[1].length))) nv=m[1]+capTR(m[2])+nv.slice(m[0].length);
    nv=nv.replace(/(·\s+)([a-zçğıöşü])(?=[a-zçğıöşü])/g, (all,a,b,off)=>CAP_LOW2.test(nv.slice(off+a.length)) ? all : a+capTR(b));
    if(nv!==v) t.nodeValue=nv; }
}
(()=>{ let q=new Set(), tm=0;
  const flush=()=>{ tm=0; for(const r of q) if(r.isConnected) betaCap(r); q.clear(); };
  // 1.40.7: sohbet, yorumlar ve canlı akan yerler (oyuncuların yazdıkları) hiç taranmaz; yalnızca sitenin sabit yazıları düzeltilir
  const CAP_LIVE = "#chat,.ch-list,.talk,.tk-list,.lbc .tx,.lbcm";
  new MutationObserver(ms=>{ if(!BETA.on) return; for(const m of ms){ const tg=m.target.nodeType===1?m.target:m.target.parentElement; if(!tg || tg.closest(CAP_LIVE)) continue; if(m.type==="characterData"){ if(m.target.parentElement) q.add(m.target.parentElement); continue; } if(m.type==="attributes"){ q.add(m.target); continue; }
      for(const a of m.addedNodes){ if(a.nodeType===1) q.add(a); else if(a.nodeType===3 && a.parentElement) q.add(a.parentElement); } } if(!tm) tm=setTimeout(flush, 30); })
    .observe(document.body, {childList:true, subtree:true, characterData:true, attributes:true, attributeFilter:["placeholder"]});
})();

// 1.33.0 (beta): Sıralama yeni liste (dokununca açılır), Gece özeti ayrı sayfa (paylaşma isteğe bağlı), Rozetler'de "Sahip olduğun rozetler" en üstte.
const MEDAL={1:"🥇",2:"🥈",3:"🥉"};
// 1.51.2: eşit değerler aynı sırayı paylaşır (sıralı dizi ve değer fonksiyonu → her eleman için sıra)
const sharedPlaces=(arr,val)=>{ let place=0, last; return arr.map((x,i)=>{ const v=val(x); if(i===0 || v!==last){ place=i+1; last=v; } return place; }); };
// 1.51.0: Sıralama › kafa kafaya: sen ve seçtiğin oyuncu (gece gece kim önde, ayrıştığınız maçlar, takımlar)
function h2hHTML(a, b){
  const nights=nightsOf().filter(x=>x.p[a] && x.p[b]);
  let wa=0, wb=0, eq=0; for(const x of nights){ const va=x.p[a].pts||0, vb=x.p[b].pts||0; if(va>vb) wa++; else if(vb>va) wb++; else eq++; }
  const recs=userRecs(a), tm={}; let n=0, ra=0, rb=0;
  for(const x of recs){ const w2=pickW(b, x.gid); if(!w2 || w2===x.r.pick.w || !x.winner) continue; n++;
    const okA=x.r.pick.w===x.winner, okB=w2===x.winner; if(okA) ra++; if(okB) rb++;
    for(const t of [x.home?.abbr, x.away?.abbr].filter(Boolean)){ tm[t] ||= {n:0,a:0,b:0}; tm[t].n++; if(okA) tm[t].a++; if(okB) tm[t].b++; } }
  const top=Object.entries(tm).sort((x,y)=>y[1].n-x[1].n||(y[1].a+y[1].b)-(x[1].a+x[1].b)).slice(0,5);
  const nm=u=>`<b style="color:${col(u)}">${esc(S.players[u]?.club||pname(u))}</b>`;
  const cb=col(b)===col(a)?"var(--muted)":col(b);
  const bar=(x,y)=>{ const t=x+y||1; return `<div class="h2-bar" style="--a:${col(a)};--b:${cb}"><i style="width:${x/t*100}%"></i><i style="width:${y/t*100}%"></i></div>`; };
  return `<div class="h2"><div class="h2-hd"><span>${avatar(a,"lg")}${nm(a)}</span><b class="vs">VS</b><span>${avatar(b,"lg")}${nm(b)}</span></div>
    <div class="b-lb"><span>GECE GECE</span><span>${nights.length} ortak gece</span></div>
    <div class="b-gr h2-box">${nights.length?`<div class="h2-sc"><b class="tnum" style="color:${col(a)}">${wa}</b><small>${eq?`${eq} eşit`:"önde bitirdiği gece"}</small><b class="tnum" style="color:${col(b)}">${wb}</b></div>${bar(wa,wb)}`:`<p class="b-note" style="margin:0">Henüz ikinizin de puan aldığı bir gece yok.</p>`}</div>
    <div class="b-lb"><span>AYRIŞTIĞINIZ MAÇLAR</span><span>farklı takımı seçtiğiniz, biten maçlar</span></div>
    <div class="b-gr h2-box">${n?`<div class="h2-sc"><b class="tnum" style="color:${col(a)}">${ra}</b><small>${n} maçta haklı çıkan</small><b class="tnum" style="color:${col(b)}">${rb}</b></div>${bar(ra,rb)}`:`<p class="b-note" style="margin:0">Henüz farklı takımı seçtiğiniz, biten bir maç yok.</p>`}</div>
    ${top.length?`<div class="b-lb"><span>EN ÇOK AYRIŞTIĞINIZ TAKIMLAR</span><span>kim haklı</span></div><div class="b-gr">${top.map(([t,v])=>`<button type="button" class="b-row h2-t" data-tp="${escA(t)}"><span class="teams"><span class="t"><img class="b-logo" src="${LOGO_SMALL(t)}" alt="" width="22" height="22"><b>${escA(t)}</b></span></span><span class="mid"><small class="muted">${v.n} maç</small></span><span class="right"><span class="h2-tv"><b style="color:${col(a)}">${v.a}</b> – <b style="color:${col(b)}">${v.b}</b></span></span></button>`).join("")}</div>`:""}
    <details class="b-gr bi-more"><summary>Bütün istatistikler yan yana</summary><div class="b-old">${compareHTML(a,b)}</div></details></div>`;
}
document.addEventListener("click", e=>{ const t=e.target.closest("[data-h2h]"); if(!t) return; e.stopPropagation();
  openSheet(`<h3 id="shTitle">Kafa kafaya</h3>${h2hHTML(S.uid, t.dataset.h2h)}`); });
function betaRankRows(){
  if(S.pv==="hafta"||S.pv==="gecen"){
    const curWk=weekKey(S.today), wk=S.pv==="gecen"?weekKey(shiftDay(curWk,-1)):curWk, W=weekStandings(wk);
    const awarded=S.arch.scores.weekAwards?.[wk], on=wk>=WEEK_FROM;
    return W.rows.map(r=>({u:r.u, place:r.place, pts:r.p, prize: awarded ? (awarded.find(x=>x.u===r.u)?.pts||0) : (on && r.p>0 && r.place<=3 ? WEEK_PRIZE[r.place] : 0),
      parts:[["Galip",r.w+r.auto],["Fark",r.m],["Maçın skoreri",r.s],["Günün oyuncusu",r.dp],["Gecenin sorusu",r.q],["Gece birinciliği",r.nw]]}));
  }
  const tot=seasonTotals(), brk=seasonBreakdown(), ranked=rankOrder(tot);
  let place=0;
  return ranked.map((u,i)=>{ if(i===0 || tot[u]!==tot[ranked[i-1]]) place=i+1; const b=brk[u]||{};
    return {u, place, pts:tot[u]||0, parts:[["Galip",(b.w||0)+(b.auto||0)],["Fark",b.m||0],["Maçın skoreri",b.s||0],["Günün oyuncusu",b.dp||0],["Gecenin sorusu",b.q||0],
      ...(b.sr?[["Playoff serileri",b.sr]]:[]),["Uzun vade",b.lt||0],["Bonus ve ödüller",(b.bon||0)+(b.aw||0)+(b.wa||0)],["Rozet (puana dahil değil)",badgesOf(u).filter(x=>x.n).length]]}; });
}
function betaRank(){
  const box=$("#puan"); if(!box || !BETA.on) return;
  const tbl=box.querySelector(".st-wrap"); box.querySelector(".podium")?.classList.add("hide");
  const rows=betaRankRows(), rv=S.players[S.uid]?.rival;
  // 1.51.0: sezon tablosunda son geceye göre sıra değişimi
  const ld=lastNightDay(), mvP=S.pv==="sezon" && Object.keys(dayPoints(ld)).length ? placesWithout(ld) : null;
  const mv=u=>{ if(!mvP) return ""; const d=(mvP.before[u]||0)-(mvP.now[u]||0); return d ? `<i class="mv ${d>0?"up":"dn"}">${d>0?"▲":"▼"}${Math.abs(d)}</i>` : `<i class="mv">–</i>`; };
  const mvNote = mvP ? `<p class="b-note" style="text-align:left;margin:0 0 6px">Oklar: ${ld===S.today?"bu gece":dayNice(ld,{day:"numeric",month:"long"})+" gecesi"}nden önceki sıraya göre değişim.</p>` : "";
  const html = mvNote + `<div class="b-gr b-rank">${rows.map(r=>{ const p=S.players[r.u]||{}, open=BETA.rankOpen===r.u;
    return `<button type="button" class="b-rk ${r.u===S.uid?"me":""} ${r.u===rv?"rv":""}" data-brk="${r.u}" aria-expanded="${open}">
      <span class="pl">${r.place<=3&&r.pts>0?MEDAL[r.place]:r.place}${mv(r.u)}</span>${avatar(r.u,"sm")}
      <span class="nm"><b style="color:${col(r.u)}">${esc(p.club||pname(r.u))}</b><small>${p.club?esc(pname(r.u)):""}${r.u===rv?(p.club?" · ":"")+"Rakibin":""}</small></span>
      <span class="pt"><b class="tnum">${r.pts}</b>${r.prize?`<small class="amb">+${r.prize} ödül</small>`:""}</span><span class="ch">${open?"▴":"▾"}</span></button>
      ${open?`<div class="b-rk-x"><div class="g">${r.parts.map(([l,v])=>`<span><small>${l}</small><b class="tnum">${v}</b></span>`).join("")}</div><div class="b-two"><button class="btn" type="button" data-bpu="${r.u}">Profili aç ›</button>${r.u!==S.uid?`<button class="btn" type="button" data-h2h="${r.u}">Kafa kafaya ›</button>`:""}</div></div>`:""}`; }).join("")}</div>`;
  let el=box.querySelector("#bRank");
  if(!el){ el=document.createElement("div"); el.id="bRank"; (tbl||box.querySelector(".pv-seg"))?.insertAdjacentElement(tbl?"beforebegin":"afterend", el); }
  YE()?yMorph(el,html):el.innerHTML=html;
  if(tbl){ tbl.classList.add("hide"); const n=tbl.nextElementSibling; if(n?.matches("p.muted")) n.textContent = S.pv==="sezon" ? "Satıra dokununca puanın nereden geldiği açılır. Toplam: galip, fark, skorer, günün oyuncusu, soru, uzun vade, bonus ve ödüllerin toplamı." : "Hafta toplamı yalnızca gece puanlarıdır. Satıra dokununca kırılımı açılır."; }
}
// Gece özeti
function betaNightDay(){ if(BETA.nday) return BETA.nday; const T=S.days[S.today]; return T?.games.some(started) ? S.today : shiftDay(S.today,-1); }
function betaNight(){
  const box=$("#bnt"); if(!box) return;
  const d=betaNightDay(), D=S.days[d];
  if(!D){ box.innerHTML=skeletonCards(2); if(!betaNight.l?.[d]){ (betaNight.l ||= {})[d]=1; loadDay(d).then(()=>{ if(yTab("gece")) render(); }).catch(()=>{}); } return; }
  const nav=`<div class="b-dnav"><button class="b-ib" type="button" data-bnd="-1" aria-label="Önceki gece">‹</button><b>${esc(dayNice(d,{day:"numeric",month:"long",weekday:"long"}))}</b><button class="b-ib" type="button" data-bnd="1" aria-label="Sonraki gece" ${d>=betaNightDay.max()?"disabled":""}>›</button></div>`;
  if(!D.games.length){ box.innerHTML=`<div class="b-wrap">${nav}<div class="b-gr bq-note">Bu gece maç yoktu.</div></div>`; return; }
  const pts=dayPoints(d), us=S.order.filter(u=>pts[u]).sort((a,b)=>(pts[b].pts||0)-(pts[a].pts||0));
  const started2=D.games.some(g=>g.state!=="pre"), done=D.games.every(g=>g.state==="post");
  if(!started2){ box.innerHTML=`<div class="b-wrap">${nav}<div class="b-gr bq-note">Gece özeti ilk maç başlayınca dolmaya başlar.</div></div>`; return; }
  const top=us[0], best=top?pts[top].pts:0, leaders=us.filter(u=>pts[u].pts===best);
  // gecenin en skoreri
  let tp=null; for(const g of D.games){ const t=g.state==="post"?topsOf(g):liveTops(g); if(t) for(const x of t) if(!tp||x.pts>tp.pts) tp=x; }
  const q=questionOf(d), qr=questionResult(d);
  const head = `<div class="b-gr b-ntop"><span class="ic">${done?"🏆":"⏱"}</span><span class="tx"><small>${done?"Gecenin kazananı":"Şu an gece lideri"}</small><b>${leaders.map(u=>`<span style="color:${col(u)}">${esc(S.players[u]?.club||pname(u))}</span>`).join(", ")} · ${best>0?"+":""}${best}</b></span></div>
    <div class="b-bx"><div><small>Gecenin en skoreri</small><b>${tp?esc(bSur(tp.name))+" "+tp.pts:"–"}</b><i>${tp?"günün oyuncusu":""}</i></div><div><small>Gecenin sorusu</small><b>${qr?.final?(qr.ans==="y"?"Evet":"Hayır"):"Bekleniyor"}</b><i>${S.order.filter(u=>D.daily[u]?.q).length} kişi cevapladı</i></div><div><small>Maç</small><b>${D.games.filter(g=>g.state==="post").length}/${D.games.length}</b><i>${done?"hepsi bitti":"sürüyor"}</i></div></div>
    <p class="b-q"><b>Soru:</b> ${q.t}</p>`;
  const npl=sharedPlaces(us, u=>pts[u].pts||0);
  const list = `<div class="b-lb"><span>GECENİN PUANLARI</span><span>${done?"kesin":"canlı"}</span></div><div class="b-gr b-rank">${us.map((u,i)=>{ const x=pts[u], p=S.players[u]||{}, pl=npl[i];
    const br=[["Galip",x.w],["Fark",x.m],["Skorer",x.s],["Günün oyuncusu",x.dp],["Soru",x.q]].filter(([,v])=>v).map(([l,v])=>`${l} ${v>0?"+":""}${v}`).join(" · ")||"Puan yok";
    return `<button type="button" class="b-rk ${u===S.uid?"me":""}" data-bpu="${u}"><span class="pl">${pl<=3&&x.pts>0?MEDAL[pl]:pl}</span>${avatar(u,"sm")}<span class="nm"><b style="color:${col(u)}">${esc(p.club||pname(u))}</b><small>${br}</small></span><span class="pt"><b class="tnum">${x.pts>0?"+":""}${x.pts}</b></span></button>`; }).join("")}</div>`;
  const games = `<div class="b-lb"><span>MAÇLAR</span><span>Kaç kişi kazananı bildi</span></div><div class="b-gr">${D.games.map(g=>{ const live=g.state!=="pre", lead=(g.home.score??0)-(g.away.score??0), w=lead>0?g.home.abbr:lead<0?g.away.abbr:null;
    const ps=S.order.map(u=>D.picks[g.id]?.[u]).filter(Boolean), ok=w?ps.filter(p=>p.winner===w).length:0;
    return `<button class="b-row" type="button" data-bbox="${g.id}" data-bday="${d}"><span class="teams">${[g.away,g.home].map((t,i)=>`<span class="t ${g.state==="post"&&((i===0&&lead>0)||(i===1&&lead<0))?"lose":""}">${bLogo(t)}<b>${esc(t.name)}</b>${live&&t.score!=null?`<b class="sc tnum">${t.score}</b>`:""}</span>`).join("")}</span>
      <span class="mid">${g.state==="in"?`<b class="live">● ${g.period>4?"UZ":g.period+". Ç"}</b>`:g.state==="post"?`<b class="muted">Bitti</b>`:`<b class="cond tm">${timeTR(g.start)}</b>`}</span>
      <span class="right">${live&&ps.length?`<b>${ok}/${ps.length}</b><small class="muted">bildi</small>`:`<small class="muted">${ps.length} tahmin</small>`}</span></button>`; }).join("")}</div>`;
  box.innerHTML = `<div class="b-wrap">${nav}${head}${list}${games}
    <button class="btn b-wide primary-ish" type="button" data-bshare="${d}">📤 Gece özetini görsel olarak paylaş</button>
    <a class="btn b-wide" href="#ayrisma" style="display:grid;place-items:center;text-decoration:none;color:var(--ink)">Kim ne tahmin etti ›</a></div>`;
}
betaNightDay.max = () => { const T=S.days[S.today]; return T?.games.some(started) ? S.today : shiftDay(S.today,-1); };
// Rozetler: sahip olunanlar en üstte
function betaOwnedBadges(u){
  const all=badgesOf(u), fams={};
  for(const b of all) if(b.n){ const f=fams[b.fam]; if(!f || b.lvl>f.lvl) fams[b.fam]=b; }
  const list=Object.values(fams);
  if(!list.length) return `<div class="b-lb"><span>SAHİP OLDUĞUN ROZETLER</span><span>0</span></div><div class="b-gr bq-note">${u===S.uid?"Henüz rozetin yok. İlk rozetler birkaç gece içinde gelir.":"Henüz rozeti yok."}</div>`;
  return `<div class="b-lb"><span>${u===S.uid?"SAHİP OLDUĞUN ROZETLER":"SAHİP OLDUĞU ROZETLER"}</span><span>${all.filter(b=>b.n).length} rozet · ${badgePts(all)} puan</span></div>
    <div class="b-gr b-own2">${list.map(b=>{ const nx=all.find(x=>x.fam===b.fam && !x.n);
      return `<div class="ob2 t-${b.tier}"><span class="ic">${b.ico}</span><span class="tx"><b>${esc(b.name)}</b><small class="tr">${b.tier==="o"?"Özel rozet":BTIER[b.tier].n}${b.of>1?` · Seviye ${b.lvl}/${b.of}`:""} · +${BTIER[b.tier].p} puan</small><span class="ds">${esc(b.desc||"")}</span>${nx?`<small class="nx">Sıradaki: ${esc(nx.desc)} · ${esc(nx.prog||"")}</small>`:""}</span></div>`; }).join("")}</div>
`;
}

// 1.34.0 (beta): Maçlar tek sayfa. Gün ‹ ›, gece özeti kartı, "Maç maç" ve "Kişi kişi". Eski Skorlar ve Tahminler sayfaları altta bağlantı olarak durur.
function betaMDay(){ return BETA.mday || S.today; }
function betaLeaders(g){
  const s=S.sums[g.id]?.data, bp=s?boxPlayers(s):[];
  const top=t=>bp.filter(p=>p.team===t.abbr).sort((a,b)=>b.pts-a.pts)[0];
  const row=t=>{ const p=top(t); return p?`<span class="ld">${bLogo(t,16)}<b>${esc(bSur(p.name))}</b> ${p.pts} sayı · ${p.reb} rib. · ${p.ast} ast.</span>`:""; };
  if(!bp.length){ const a=S.arch.games[g.id]?.top; return a?.length?`<span class="ld">⭐ <b>${esc(a.map(x=>bSur(x.name)).join(", "))}</b> ${a[0].pts} sayı · maçın skoreri</span>`:""; }
  return row(g.away)+row(g.home);
}
function betaMaclar(){
  const box=$("#bmc"); if(!box) return;
  const d=betaMDay(), D=S.days[d];
  const lbl = d===S.today?"Bugün":d===shiftDay(S.today,-1)?"Dün":d===shiftDay(S.today,1)?"Yarın":"";
  BETA.msub = `${lbl?lbl+" · ":""}${dayNice(d,{day:"numeric",month:"long"})}${D?` · ${D.games.length} maç`:""}`;
  const nav=`<div class="b-dnav"><button class="b-ib" type="button" data-bmd="-1" aria-label="Önceki gün">‹</button><b>${esc(BETA.msub)}</b><button class="b-ib" type="button" data-bmd="1" aria-label="Sonraki gün">›</button></div>${d!==S.today?`<button class="chip" type="button" data-bmd="0" style="align-self:flex-start">Bugüne dön</button>`:""}`;
  if(!D){ box.innerHTML=`<div class="b-wrap">${nav}${skeletonCards(3)}</div>`; if(!betaMaclar.l?.[d]){ (betaMaclar.l ||= {})[d]=1; loadDay(d).then(()=>{ if(S.tab==="maclar") render(); }).catch(()=>{}); } return; }
  if(!D.games.length){ box.innerHTML=`<div class="b-wrap">${nav}<div class="b-gr b-empty"><span class="ico">🌙</span><span><b>Bu gece maç yok</b><small>‹ › ile diğer günlere bak</small></span></div></div>`; return; }
  const started2=D.games.some(g=>g.state!=="pre"), seg=BETA.mseg||"mac";
  if(started2) D.games.filter(g=>g.state!=="pre" && !S.sums[g.id]).forEach(g=>{ if(!(betaMaclar.s ||= {})[g.id]){ betaMaclar.s[g.id]=1; loadSummary(g).then(()=>{ if(S.tab==="maclar") betaMaclar(); }).catch(()=>{}); } });
  let gece="";
  if(started2){ const pts=dayPoints(d), us=S.order.filter(u=>pts[u]).sort((a,b)=>(pts[b].pts||0)-(pts[a].pts||0)), lead=us[0];
    gece=`<button class="b-gr b-gece" type="button" data-bgece="${d}"><span class="h"><span>GECE ÖZETİ</span><b class="amb">Aç ›</b></span>
      <span class="b-bx"><span><small>Gece lideri</small><b>${gLeadTxt(pts,us)}</b><i>sen ${(pts[S.uid]?.pts||0)>0?"+":""}${pts[S.uid]?.pts||0}</i></span>
      <span><small>Biten maç</small><b>${D.games.filter(g=>g.state==="post").length}/${D.games.length}</b><i>${D.games.filter(g=>g.state==="in").length} canlı</i></span>
      <span><small>Soru</small><b>${(()=>{ const r=questionResult(d); return r?.final?(r.ans==="y"?"Evet":"Hayır"):"Bekleniyor"; })()}</b><i>${S.order.filter(u=>D.daily[u]?.q).length} cevap</i></span></span></button>`; }
  else gece=`<div class="b-gr bq-note"><b>Seçimler kilitle açılır.</b> Kim tahminini bitirdi aşağıda görünür. İlk kilit ${timeTR(D.games[0].lock)}.</div>`;
  const segH=`<div class="b-seg" style="grid-template-columns:1fr 1fr"><button type="button" data-bms="mac" aria-pressed="${seg==="mac"}">Maç maç</button><button type="button" data-bms="kisi" aria-pressed="${seg==="kisi"}">Kişi kişi</button></div>`;
  let list;
  if(seg==="kisi"){
    const u=S.order.includes(BETA.mperson)?BETA.mperson:S.uid;
    list = `<div class="b-chips" id="bmChips">${S.order.map(x=>`<button class="chip" type="button" data-bmp="${x}" aria-pressed="${x===u}">${esc(pname(x))}</button>`).join("")}</div>
      <div class="b-gr">${D.games.map(g=>{ const p=D.picks[g.id]?.[u], conf=D.daily[u]?.confGame===g.id, live=g.state!=="pre";
        const canSee = u===S.uid || started(g);
        let right;
        if(!canSee) right = (D.progress?.[u]?.has?.(g.id)) ? `<small class="muted">✓ Tahmin yaptı</small><small class="muted">Kilitte açılır</small>` : `<small class="muted">Henüz yok</small>`;
        else if(!p) right=`<small class="muted">Tahmin yok</small>`;
        else { const r=live?scorePick(g,p,conf):null, w=p.winner===g.home.abbr?g.home:g.away;
          right=`<span class="pk">${bLogo(w,20)}<small class="muted ell">+${esc(p.margin)} · ${esc(bSur(p.scorerName))}</small><b class="amb">${conf?"★":""}</b><span>${r?bPts(r.pts):""}</span></span>`; }
        return betaMRow(g, right); }).join("")}</div>`;
  } else {
    list = `<div class="b-gr">${D.games.map(g=>{ const me=D.picks[g.id]?.[S.uid], conf=D.daily[S.uid]?.confGame===g.id, live=g.state!=="pre";
      const ps=S.order.map(u=>D.picks[g.id]?.[u]).filter(Boolean);
      let right;
      if(!started(g)){ const did=S.order.filter(u=>u===S.uid ? me : D.progress?.[u]?.has?.(g.id)).length; right=`<small class="muted">${did}/${S.order.length} tahmin yaptı</small><small class="muted">Seçimler kilitte</small>`; }
      else { const na=ps.filter(p=>p.winner===g.away.abbr).length, nh=ps.length-na, r=me&&live?scorePick(g,me,conf):null;
        right=`${r?bPts(r.pts):me?'<small class="muted">Kilitli</small>':'<small class="muted">Tahminin yok</small>'}<span class="split"><i style="width:${ps.length?na/ps.length*100:50}%"></i></span><small class="muted">${escA(g.away.abbr)} ${na} · ${nh} ${escA(g.home.abbr)}</small>`; }
      return betaMRow(g, right, live?betaLeaders(g):""); }).join("")}</div>`;
  }
  box.innerHTML = `<div class="b-wrap">${nav}${gece}${segH}${list}
    <p class="b-note">Satıra dokun: ${started2?"box score, akış ve herkesin seçimi":"maç önü bilgileri"}.</p>
    <div class="b-two"><a class="btn" href="#sonuclar">Ayrıntılı skorlar ›</a><a class="btn" href="#ayrisma">Ayrıntılı tahminler ›</a></div></div>`;
  const c=$("#bmChips"), on=c?.querySelector('[aria-pressed="true"]'); if(on && c) c.scrollLeft = Math.max(0, on.offsetLeft - (c.clientWidth-on.offsetWidth)/2);
}
function betaMRow(g, right, below=""){
  const live=g.state!=="pre", lead=(g.home.score??0)-(g.away.score??0);
  const sc=t=>live&&t.score!=null?`<b class="sc tnum">${t.score}</b>`:"";
  const teams=`<span class="teams">${[g.away,g.home].map((t,i)=>`<span class="t ${g.state==="post"&&((i===0&&lead>0)||(i===1&&lead<0))?"lose":""}">${bLogo(t)}<b>${esc(t.name)}</b>${sc(t)}</span>`).join("")}</span>`;
  const x2 = multOf(g)>1 ? `<small class="amb">${g.cup?"KUPA ":""}×2</small>` : "";
  const mid = g.state==="in" ? `<span class="mid"><b class="live">● ${g.period>4?"UZ":g.period+". Ç"}</b><small class="muted">${esc(g.clock||"")}</small>${x2}</span>`
    : g.state==="post" ? `<span class="mid"><b class="muted">Bitti</b>${x2}</span>` : `<span class="mid"><b class="cond tm">${timeTR(g.start)}</b>${x2}</span>`;
  return `<button class="b-row b-mrow" type="button" ${live?`data-bbox="${g.id}"`:`data-binfo="${g.id}"`} data-bday="${g.day||betaMDay()}"><span class="top">${teams}${mid}<span class="right">${right}</span></span>${below?`<span class="lds">${below}</span>`:""}</button>`;
}

// 1.35.0 (beta): Uzun vade puan listesi sıralamadaki gibi; uzun vade kilidi yaklaşırken gri ince şerit.
function betaLtRounds(u){
  const out=[];
  for(const [k,r] of Object.entries(S.lt.res||{})){ if(!ltInLeague(k)) continue; const d=S.lt.all[k]?.[u]; let p=0;
    for(const [c,,pt] of LT_CATS[ltType(k)]||[]){ if(!r[c]) continue; const sw=d?.swaps?.[c], mine=sw?sw.to:d?.picks?.[c]; p+=ltCatPts(k, r, c, mine, sw, pt); }
    out.push([ltTitle(k), p]); }
  return out.sort((a,b)=>b[1]-a[1]);
}
function betaUzun(){
  const el=$("#uzun"); if(!el || !BETA.on || !S.uid) return;
  if(IS_EL) return elMvpRender(el);
  if(!S.lt.loaded){ el.innerHTML=`<div class="b-wrap"><div class="b-gr" style="padding:16px"><p class="b-note">Yükleniyor…</p></div></div>`; return; }
  const rows=S.order.map(u=>({u, p:ltPoints(u)})).sort((a,b)=>b.p-a.p);
  let place=0; const places={}; rows.forEach((r,i)=>{ if(i===0||r.p!==rows[i-1].p) place=i+1; places[r.u]=place; });
  const rounds=ltRounds(), open=rounds.filter(k=>ltStatus(k).open), past=rounds.filter(k=>!ltStatus(k).open && ltInLeague(k));
  const missing=open.reduce((n,k)=>{ const d=S.lt.all[k]?.[S.uid]; return n+LT_CATS[ltType(k)].filter(([c])=>!d?.picks?.[c]).length; },0);
  const PTS={w:"doğru tahmin +2", m:"oyuncu +4 · çaylak ve savunmacı +3", c:"şampiyon +8 · finalist +3 · MVP +6", s:"MVP +12 · diğerleri +8 · şampiyon +10", k:"doğru sıra +2 · bir sıra şaşarsa +1"};
  const lockTxt=k=>new Date(ltLock(k)).toLocaleString(LOC,{day:"numeric",month:"long",weekday:"long",hour:"2-digit",minute:"2-digit",timeZone:TZ});
  const row=k=>{ const st=ltStatus(k), d=S.lt.all[k]?.[S.uid], cats=LT_CATS[ltType(k)], n=cats.filter(([c])=>d?.picks?.[c]).length, ms=ltLock(k)-Date.now(), soon=st.open && ms<48*36e5 && n<cats.length;
    const names=cats.map(([c])=>ltName(d,c)).filter(Boolean).map(x=>surname(x));
    let right;
    if(st.open) right = n===cats.length ? `<span class="bl-r"><small>seçimin</small><b>${esc(trJoin(names.slice(0,3)))}${names.length>3?" …":""}</b></span>` : n ? `<span class="bl-r"><small>${n}/${cats.length} seçildi</small><b class="amb">Tamamla ›</b></span>` : `<span class="bl-r"><b class="amb">Seç ›</b></span>`;
    else { let p=0; const r=S.lt.res[k]; if(r) for(const [c,,pt] of cats){ const sw=d?.swaps?.[c]; const mine=sw?sw.to:d?.picks?.[c]; p+=ltCatPts(k, r, c, mine, sw, pt); }
      right = r ? `<span class="b-pts ${p?"pos":""}">+${p}</span>` : `<span class="bl-r"><small>${n}/${cats.length}</small><b>Bekleniyor</b></span>`; }
    return `<button type="button" class="b-row bl-row ${soon?"soon":""}" data-lt="${k}"><span class="bl-ic">${st.open?(soon?"⏳":"🗓️"):st.done?"✅":"🔒"}</span>
      <span class="bl-m"><b>${esc(ltTitle(k))}</b><small>${st.open?`Kilit ${esc(lockTxt(k))} · ${PTS[ltType(k)]}`:esc(st.txt)+(S.lt.res[k] && !ltInLeague(k)?" · deneme haftası, sıralamaya sayılmaz":"")}</small>${soon?`<small class="amb">${esc(st.txt)} · ${cats.length-n} seçim eksik</small>`:""}</span>${right}</button>`; };
  (YE()?h=>yMorph(el,h):h=>{ el.innerHTML=h; })(`<div class="b-wrap">
    <div class="b-bx"><div><small>Puanın</small><b class="tnum">${ltPoints(S.uid)}</b><i>uzun vadeden</i></div><div><small>Sıran</small><b class="tnum">${rows.some(r=>r.p)&&places[S.uid]?places[S.uid]+".":"–"}</b><i>${rows.some(r=>r.p)?rows.length+" kişi":"henüz puan yok"}</i></div><div class="${missing?"warn":""}"><small>Eksik</small><b class="tnum">${missing}</b><i>${missing?"açık turlarda":"hepsi tamam"}</i></div></div>
    ${open.length?`<div class="b-lb"><span>AÇIK SEÇİMLER</span><span>kilitten önce değiştirebilirsin</span></div><div class="b-gr">${open.map(YE()?yLtAc:row).join("")}</div>`:""}
    ${past.length?`<div class="b-lb"><span>KİLİTLENENLER</span><span>seçimler herkese açık</span></div><div class="b-gr">${past.map(k=>YE()?yLtKap(k,row(k)):row(k)).join("")}</div>`:""}
    <div class="b-lb"><span>UZUN VADE PUANLARI</span><span>sıralamaya eklenir</span></div>
    <div class="b-gr b-rank" id="bLtRank">${rows.map(r=>{ const p=S.players[r.u]||{}, op=BETA.ltOpen===r.u, rs=op?betaLtRounds(r.u):[], pl=places[r.u];
      return `<button type="button" class="b-rk ${r.u===S.uid?"me":""}" data-blt="${r.u}" aria-expanded="${op}"><span class="pl">${pl<=3&&r.p>0?MEDAL[pl]:pl}</span>${avatar(r.u,"sm")}
        <span class="nm"><b style="color:${col(r.u)}">${esc(p.club||pname(r.u))}</b><small>${p.club?esc(pname(r.u)):""}</small></span><span class="pt"><b class="tnum">${r.p}</b></span><span class="ch">${op?"▴":"▾"}</span></button>
        ${op?`<div class="b-rk-x">${rs.length?`<div class="g">${rs.map(([l,v])=>`<span><small>${esc(l)}</small><b class="tnum">${v}</b></span>`).join("")}</div>`:`<p class="b-note" style="text-align:left;margin:8px 0">Ligde sonuçlanmış uzun vade turu henüz yok.</p>`}</div>`:""}`; }).join("")}</div>
    <p class="b-note" style="text-align:left">Ligin başladığı 9 Kasım'dan önceki deneme haftası turları sıralamaya sayılmaz.</p>
    <details class="b-gr bl-how"><summary>Nasıl oynanır?</summary><ul>
      <li>Haftanın oyuncusu (Doğu ve Batı): çarşamba gecesi kilitlenir, doğru tahmin +2.</li>
      <li>Ayın oyuncusu +4, ayın çaylağı +3, ayın savunmacısı +3 (Doğu ve Batı ayrı): her ayın 15'inde 20.00'de kilitlenir. İlk tur Ekim-Kasım.</li>
      <li>NBA Kupası: şampiyon takım +8, Doğu ve Batı finalisti +3'er, kupanın MVP'si +6. 4 Aralık 20.00'de, çeyrek finallerden önce kilitlenir.</li>
      <li>Sezon ödülleri: MVP +12; Rookie of the Year, Defensive Player of the Year, Most Improved Player, Sixth Man of the Year ve Coach of the Year +8; NBA şampiyonu +10; Doğu ve Batı şampiyonu +5'er. 15 Ocak 20.00'de kilitlenir.</li>
      <li>Seçtiğin oyuncu 65 maç kuralına takılırsa 1 Mart'a kadar bir kere değiştirebilirsin; değişen seçim puanın yarısını alır.</li>
      <li>Seçimler kilitten sonra herkese açılır.</li></ul></details></div>`);
}
// kilide 48 saatten az kalan ve eksik seçimi olan uzun vade turu varsa sarı şeridin üstünde ince gri şerit
function betaLtDue(){
  if(IS_EL){ if(!S.lt?.loaded) return null; const k=(S.lt.elKeys||[]).filter(k=>Date.now()<elMvpLock(k)).sort((a,b)=>elMvpLock(a)-elMvpLock(b))[0]; if(!k) return null; const ms=elMvpLock(k)-Date.now();
    return ms<48*36e5 && !S.lt.all[k]?.[S.uid]?.picks?.mvp ? {k, ms, n:0, of:1} : null; }
  if(!S.lt?.loaded) return null;
  const due=ltRounds().map(k=>({k, ms:ltLock(k)-Date.now()})).filter(x=>x.ms>0 && x.ms<48*36e5).map(x=>{ const d=S.lt.all[x.k]?.[S.uid], cats=LT_CATS[ltType(x.k)]; return {...x, n:cats.filter(([c])=>d?.picks?.[c]).length, of:cats.length}; }).filter(x=>x.n<x.of).sort((a,b)=>a.ms-b.ms);
  return due[0]||null;
}
function betaLtStrip(){
  let el=$("#bLtStrip"); if(!el){ document.body.insertAdjacentHTML("beforeend", `<button class="b-ltstrip hide" id="bLtStrip" type="button"></button>`); el=$("#bLtStrip"); el.onclick=()=>{ const x=betaLtDue(); if(x) allPlayers().catch(()=>{}).then(()=>openLT(x.k)); }; }
  let x = $("#sheet").classList.contains("hide") ? betaLtDue() : null;
  // 1.57.0: kilide 3 saatten az kaldıysa gece şeridi açıkken de görünür ve sarıya döner
  if(x && document.body.classList.contains("b-hasstrip") && x.ms>=3*36e5) x=null;
  document.body.classList.toggle("b-haslt", !!x); el.classList.toggle("hide", !x); if(!x) return;
  const d=Math.floor(x.ms/864e5), h=Math.floor(x.ms%864e5/36e5), m=Math.floor(x.ms%36e5/6e4);
  const urg = x.ms<3*36e5; el.classList.toggle("urgent", urg);
  el.innerHTML = urg ? `<span class="ic">⏳</span><span class="tx"><b>Kilide ${h?h+" sa ":""}${m} dk:</b> ${esc(ltTitle(x.k).split(" · ")[0])} · ${x.of-x.n} seçim eksik</span><span class="go">Seç ›</span>`
    : `<span class="ic">⏳</span><span class="tx"><b>Uzun vade kilitleniyor:</b> ${esc(ltTitle(x.k).split(" · ")[0])} ${x.n}/${x.of} · ${d?d+" gün ":""}${h?h+" sa ":""}${d?"":m+" dk"} kaldı</span><span class="go">›</span>`;
}

// 1.36.0 (beta): Yeni tahmin destesi (tam ekran). Takım kartları, ESPN şansı ve sürpriz eki, maç önü özeti (dokununca ayrıntı),
// fark kaydırıcısı, skorer, banko. Son kartta ekstralar: banko, günün oyuncusu, gecenin sorusu. Kayıt eskisiyle aynı (savePick / saveDaily).
function betaDeckOpen(startId){
  S.day=S.today; const D=S.days[S.today]; if(!D) return;
  const gs=D.games.filter(g=>!started(g)); if(!gs.length) return toast("Açık maç kalmadı.");
  let i = startId ? gs.findIndex(g=>g.id===startId) : gs.findIndex(g=>!D.picks[g.id]?.[S.uid]);
  BETA.deck={ids:gs.map(g=>g.id), i:Math.max(0,i), extras:false};
  if(!startId && gs.every(g=>D.picks[g.id]?.[S.uid])) BETA.deck.extras=true;
  let el=$("#bDeck"); if(!el){ document.body.insertAdjacentHTML("beforeend", `<div class="b-deck hide" id="bDeck" role="dialog" aria-modal="true" aria-label="Tahmin"></div>`); el=$("#bDeck");
    el.addEventListener("click", betaDeckClick); el.addEventListener("input", e=>{ const r=e.target.closest("#bdM"); if(!r) return; const v=+r.value; $("#bdMo").textContent = v>=MARGIN_MAX?`${MARGIN_MAX}+ sayı`:`${v} sayı`; });
    el.addEventListener("change", e=>{ const r=e.target.closest("#bdM"); if(!r) return; const g=betaDeckGame(); if(!g || started(g)) return; const d=draftFor(g); d.margin=String(r.value); d.autoM=false; betaDeckPaint(); });
    let x0=null,y0=0; el.addEventListener("touchstart", e=>{ if(e.target.closest("input")) return; x0=e.touches[0].clientX; y0=e.touches[0].clientY; }, {passive:true});
    el.addEventListener("touchend", e=>{ if(x0==null) return; const dx=e.changedTouches[0].clientX-x0, dy=e.changedTouches[0].clientY-y0; x0=null; if(Math.abs(dx)>70 && Math.abs(dy)<50) betaDeckStep(dx<0?1:-1, false); }, {passive:true}); }
  el.classList.remove("hide"); document.body.classList.add("b-noscroll");
  if(!BETA.deckHist){ try{ history.pushState({bdeck:1},""); BETA.deckHist=true; }catch(e){} }
  betaDeckPaint();
}
addEventListener("popstate", ()=>{ if(BETA.deck && !history.state?.bdeck && !$("#bDeck")?.classList.contains("hide") && $("#sheet").classList.contains("hide")){ BETA.deckHist=false; betaDeckClose(true); } });
function betaDeckClose(fromPop){ const el=$("#bDeck"); if(!el) return; el.classList.add("hide"); document.body.classList.remove("b-noscroll"); BETA.deck=null; if(BETA.deckHist && !fromPop){ BETA.deckHist=false; history.back(); } render(); }
function betaDeckGame(){ const k=BETA.deck; if(!k || k.extras) return null; return S.days[S.today]?.games.find(g=>g.id===k.ids[k.i]); }
const yMar = (g,d,v,st) => `<div class="b-gr bd-sec ymar"><div class="bd-r"><b>Fark</b><span class="yst"><button type="button" class="b-ib" data-ystep="-1" ${st?"disabled":""} aria-label="Farkı azalt">−</button><output id="bdMo" class="tnum">${v==null?"Kaydır":v>=MARGIN_MAX?MARGIN_MAX+"+ sayı":v+" sayı"}</output><button type="button" class="b-ib" data-ystep="1" ${st?"disabled":""} aria-label="Farkı artır">+</button></span></div><small class="muted">Gerçek farka ${MARGIN_TOL} sayı ya da daha yakınsan +1, tam fark +2${d.autoM?" · ESPN'e göre önerildi, değiştirebilirsin":""}</small></div>`;
function betaDeckStep(dir, save=true){
  const k=BETA.deck; if(!k) return;
  if(k.extras){ if(dir<0){ k.extras=false; k.i=k.ids.length-1; betaDeckPaint(-1); } return; }
  const n=k.i+dir; if(n<0) return;
  if(n>=k.ids.length){ k.extras=true; betaDeckPaint(1); return; }
  k.i=n; betaDeckPaint(dir);
}
async function betaDeckSaveNext(){
  const g=betaDeckGame(); if(!g) return;
  const D=S.days[S.today], d=draftFor(g), prev=D.picks[g.id]?.[S.uid], ready=d.winner&&d.margin&&d.scorerId;
  const same = prev && prev.winner===d.winner && prev.margin===d.margin && prev.scorerId===d.scorerId;
  if(started(g)){ toast(lockedMsg(g)); return betaDeckStep(1); }
  if(ready && !same){ BETA.deck.saving=true; betaDeckPaint(); await savePick(g,{quiet:true}); BETA.deck.saving=false;
    if(D.picks[g.id]?.[S.uid]?.winner===d.winner) toast("Kaydedildi"); }
  betaDeckStep(1);
}
function betaDeckPaint(dir=0){
  const el=$("#bDeck"), k=BETA.deck; if(!el || !k) return;
  const D=S.days[S.today], gs=k.ids.map(id=>D.games.find(g=>g.id===id)).filter(Boolean);
  const segs=`<div class="bd-prog">${gs.map((g,i)=>`<i class="${D.picks[g.id]?.[S.uid]?"ok":""} ${!k.extras&&i===k.i?"on":""}"></i>`).join("")}<i class="${k.extras?"on":""} ex"></i></div>`;
  const daily=D.daily[S.uid]||{}, nightOpen=Date.now()<D.games[0].nightLock.getTime();
  if(k.extras){
    const q=questionOf(S.today), bg=daily.confGame?D.games.find(g=>g.id===daily.confGame):null;
    el.innerHTML = `<header class="bd-h"><button class="b-ib" type="button" data-bd="close" aria-label="Kapat">${bic("x",18,2.4)}</button><span class="t"><small>Gecenin ekstraları</small><b>Banko, günün oyuncusu, soru</b></span><span class="n">${gs.length+1}/${gs.length+1}</span></header>${segs}
      <div class="bd-body ${dir>0?"in-r":dir<0?"in-l":""}">
        ${!nightOpen?`<div class="b-gr bq-note">Ekstralar gecenin ilk maçından 10 dk önce kilitlendi.</div>`:""}
        <div class="b-lb"><span>★ BANKO</span><span>Kazanırsa 2 kat, bilemezsen -1</span></div>
        <div class="b-gr">${D.games.map(g=>{ const p=D.picks[g.id]?.[S.uid], on=daily.confGame===g.id, w=p?(p.winner===g.home.abbr?g.home:g.away):null;
          return `<button class="b-row bd-bk ${on?"on":""}" type="button" data-bd="banko" data-g="${g.id}" ${!nightOpen||started(g)?"disabled":""}><span class="teams"><span class="t">${bLogo(g.away)}<b>${escA(g.away.abbr)} @ ${escA(g.home.abbr)}</b></span></span><span class="mid"><b class="cond tm">${timeTR(g.start)}</b></span><span class="right">${w?`<span class="pk">${bLogo(w,20)}<small class="muted ell">+${esc(p.margin)} · ${esc(bSur(p.scorerName))}</small><b class="amb">${on?"★":"☆"}</b><span></span></span>`:`<small class="muted">Önce tahmin et</small>`}</span></button>`; }).join("")}</div>
        <div class="b-lb"><span>GÜNÜN OYUNCUSU</span><span>Gecenin en skorerini bilirsen +${dpValue(S.today)}</span></div>
        <button class="b-gr bd-dp" type="button" data-bd="dp" ${!nightOpen?"disabled":""}>${daily.dayPlayerId?faceImg(daily.dayPlayerId,"bd-face"):`<span class="bd-face ph">?</span>`}<span><b>${daily.dayPlayerName?esc(daily.dayPlayerName):"Oyuncu seç"}</b><small>${daily.dayPlayerName?"Değiştirmek için dokun":"Bu geceki bütün maçlardan biri"}</small></span><b class="amb">›</b></button>
        <div class="b-lb"><span>GECENİN SORUSU</span><span>Doğruysa +1</span></div>
        <div class="b-gr bs-sec"><b style="font-size:15px;line-height:1.35">${q.t}</b><div class="b-yn"><button type="button" data-bd="q" data-v="y" aria-pressed="${daily.q==="y"}" ${!nightOpen?"disabled":""}>👍 Evet</button><button type="button" data-bd="q" data-v="n" aria-pressed="${daily.q==="n"}" ${!nightOpen?"disabled":""}>👎 Hayır</button></div></div>
      </div>
      <footer class="bd-f"><button class="btn" type="button" data-bd="prev">‹ Önceki</button><button class="btn primary-ish" type="button" data-bd="close">Bitti</button></footer>`;
    return;
  }
  const g=gs[k.i]; if(!g){ betaDeckClose(); return; }
  const d=draftFor(g), prev=D.picks[g.id]?.[S.uid], st=started(g), conf=daily.confGame===g.id;
  const ready=d.winner&&d.margin&&d.scorerId, same=prev && prev.winner===d.winner && prev.margin===d.margin && prev.scorerId===d.scorerId;
  const [ca,ch]=pairCols(g.away.abbr,g.home.abbr);
  const hp=homeProb(g), pct=t=> hp==null||isNaN(hp) ? null : Math.round((t===g.home?hp:1-hp)*100);
  const team=(t,side,c)=>{ const p=pct(t), tier=tierOf(g,t.abbr);
    return `<button class="bd-team" type="button" data-bd="win" data-v="${t.abbr}" aria-pressed="${d.winner===t.abbr}" style="--tc:${c}" ${st?"disabled":""}>
      <img src="${t.logo||LOGO_SMALL(t.abbr)}" alt="" width="52" height="52"><b>${esc(t.name)}</b><small>${t.rec||""}${t.rec?" · ":""}${side==="home"?"Ev sahibi":"Deplasman"}</small>
      ${p!=null?`<span class="odds">%${p}${tier>1?`<em>+${tier}</em>`:""}</span>`:""}${d.winner===t.abbr?`<span class="ck">✓</span>`:""}</button>`; };
  const v=/^\d+$/.test(d.margin||"")?+d.margin:null;
  const marginUI = isRules2(g)
    ? `<div class="b-gr bd-sec"><div class="bd-r"><b>Fark</b><output id="bdMo" class="amb">${v==null?"Kaydır":v>=MARGIN_MAX?MARGIN_MAX+"+ sayı":v+" sayı"}</output></div>
        <input id="bdM" type="range" min="1" max="${MARGIN_MAX}" step="1" value="${v??8}" aria-label="Fark" ${st?"disabled":""} class="${v==null?"none":""}">
        <small class="muted">Gerçek farka ${MARGIN_TOL} sayı ya da daha yakınsan +1, tam fark +2${d.autoM?" · "+(IS_EL?"Kazanma şansına":"ESPN'e")+" göre önerildi, değiştirebilirsin":""}</small></div>`
    : `<div class="b-gr bd-sec"><b>Fark</b><div class="b-chips">${marginsFor(g).map(m=>`<button class="chip" type="button" data-bd="mar" data-v="${m}" aria-pressed="${d.margin===m}">${m}</button>`).join("")}</div></div>`;
  const status = st ? `<span class="muted">${lockedMsg(g)}</span>` : same ? `<span class="ok">✓ Kaydedildi</span>` : ready ? `<span class="amb">Kaydetmeye hazır</span>` : `<span class="muted">${[!d.winner&&"kazanan",!d.margin&&"fark",!d.scorerId&&"skorer"].filter(Boolean).join(", ")} eksik</span>`;
  const last=k.i===gs.length-1;
  el.innerHTML = `<header class="bd-h"><button class="b-ib" type="button" data-bd="close" aria-label="Kapat">${bic("x",18,2.4)}</button>
      <span class="t"><small>${timeTR(g.start)} · ${escA(g.away.abbr)} @ ${escA(g.home.abbr)}${multOf(g)>1?` · <b class="amb">${g.cup?"KUPA ":""}×2</b>`:""}</small><b>${st?"Kilitlendi":lockLeft(g).split(" · ")[0]}</b></span><span class="n">${k.i+1}/${gs.length+1}</span></header>${segs}
    <div class="bd-body ${dir>0?"in-r":dir<0?"in-l":""}">
      ${YE()&&isRules2(g)?yField(g,true)+yMar(g,d,v,st):`<div class="bd-teams">${team(g.away,"away",ca)}<span class="vs">VS</span>${team(g.home,"home",ch)}</div>`}
      ${betaSwInfo(g).replace('data-sw="info"','data-bd="info"')}
      ${YE()&&isRules2(g)?"":marginUI}
      <button class="b-gr bd-sc" type="button" data-bd="scorer" ${st?"disabled":""}>${d.scorerId?faceImg(d.scorerId,"bd-face"):`<span class="bd-face ph">?</span>`}<span><small>Maçın en skoreri · bilirsen +1</small><b>${d.scorerName?esc(d.scorerName):"Oyuncu seç"}</b></span><b class="amb">›</b></button>
      <button class="b-gr bd-bank ${conf?"on":""}" type="button" data-bd="banko" data-g="${g.id}" ${!nightOpen||st?"disabled":""}><span class="bd-star">${conf?"★":"☆"}</span><span><b>${conf?"Bu maç bankon":"Bankom yap"}</b><small>Kazanırsan 2 kat, bilemezsen -1 · gecede bir maç</small></span></button>
    </div>
    <footer class="bd-f"><small class="bd-st">${status}</small><div class="b-two"><button class="btn" type="button" data-bd="prev" ${k.i?"":"disabled"}>‹ Önceki</button>
      <button class="btn primary-ish" type="button" data-bd="next" ${BETA.deck.saving?"disabled":""}>${BETA.deck.saving?"Kaydediliyor…":ready&&!same?(last?"Kaydet · ekstralar ›":"Kaydet · sonraki ›"):(last?"Ekstralar ›":"Sonraki ›")}</button></div></footer>`;
}
async function betaDeckClick(e){
  const b=e.target.closest("[data-bd]"); if(!b || b.disabled) return;
  const a=b.dataset.bd, g=betaDeckGame();
  if(a==="close") return betaDeckClose();
  if(a==="prev") return betaDeckStep(-1);
  if(a==="next") return betaDeckSaveNext();
  if(a==="info" && g){ openInfo(g); return; }
  if(a==="win" && g){ if(started(g)) return toast(lockedMsg(g)); const d=draftFor(g); d.winner=b.dataset.v; if(isRules2(g) && !/^\d+$/.test(d.margin||"")){ d.margin=suggestMargin(g,d.winner); d.autoM=true; } return betaDeckPaint(); }
  if(a==="mar" && g){ draftFor(g).margin=b.dataset.v; return betaDeckPaint(); }
  if(a==="scorer" && g){ S.swipeReturn=false; BETA.deckPick=true; return openPlayerPicker({mode:"game", g}); }
  if(a==="banko"){ const D=S.days[S.today], gg=D.games.find(x=>x.id===b.dataset.g); if(!gg) return; if(!D.picks[gg.id]?.[S.uid] && !(g&&g.id===gg.id)) return toast("Önce bu maça tahmin yap.");
    await saveDaily({confGame:gg.id, confStart:gg.nightBase}); return betaDeckPaint(); }
  if(a==="dp"){ BETA.deckPick=true; return openPlayerPicker({mode:"day"}); }
  if(a==="q"){ await saveDaily({q:b.dataset.v}); return betaDeckPaint(); }
}

// İlk açılış tanıtımı (3 adım): maç satırı → deste, + menüsü, sağ üstte profil. Ayarlar'dan tekrar açılır.
const BINTRO=[
  {sel:"#bg .b-row", t:"Maça dokun, tahmin et", d:"Satıra dokununca o maçın kartı açılır: kazanan, fark ve skorer tek yerde. Eksik maç varsa alttaki şerit seni sırayla gezdirir."},
  {sel:"#bNav [data-b=\"plus\"]", t:"Gerisi + menüsünde", d:"Gece özeti, uzun vade, rozetler, sohbet, ayarlar, kurallar ve puanlama buradan açılır."},
  {sel:"#bHead .b-me", t:"Profilin sağ üstte", d:"Her sayfada sağ üstteki yuvarlak senin profilin: istatistiklerin, rozetlerin ve profil düzenleme orada."}];
function betaIntro(){
  if(!BETA.on || BETA.intro==null || S.tab!=="bugece" || BETA.deck || BETA.plus || !$("#sheet").classList.contains("hide")){ $("#bCoach")?.remove(); return; }
  let i=BETA.intro, el=document.querySelector(BINTRO[i]?.sel||"#none");
  if(!el && i===0 && !(S.days[S.today]?.games)){ $("#bCoach")?.remove(); return; }   // maçlar yüklenince başlar
  while(i<BINTRO.length && !(el=document.querySelector(BINTRO[i].sel))) i++;
  if(!el){ $("#bCoach")?.remove(); return; }
  BETA.intro=i; const R=el.getBoundingClientRect(), pad=6, H=innerHeight, below=R.top+R.height/2<H/2, st=BINTRO[i], last=i===BINTRO.length-1;
  let c=$("#bCoach"); if(!c){ document.body.insertAdjacentHTML("beforeend", `<div class="b-coach" id="bCoach" role="dialog" aria-label="Tanıtım"></div>`); c=$("#bCoach"); }
  c.innerHTML = `<div class="hole" style="left:${R.left-pad}px;top:${R.top-pad}px;width:${R.width+pad*2}px;height:${R.height+pad*2}px;border-radius:${Math.min(18,(R.height+pad*2)/2)}px"></div>
    <div class="tip" style="${below?`top:${R.bottom+pad+14}px`:`bottom:${H-R.top+pad+14}px`}"><small class="amb">${i+1} / ${BINTRO.length}</small><b>${st.t}</b><span>${st.d}</span>
    <div class="row">${BINTRO.map((_,k)=>`<i class="${k===i?"on":""}"></i>`).join("")}<span style="flex:1"></span>${last?"":`<button class="btn" type="button" data-bi="skip">Geç</button>`}<button class="btn primary-ish" type="button" data-bi="next">${last?"Başla":"İleri"}</button></div></div>`;
}
document.addEventListener("click", e=>{ const b=e.target.closest("[data-bi]"); if(!b) return; if(b.dataset.bi==="skip" || BETA.intro>=BINTRO.length-1){ BETA.intro=null; lsSet("bIntroSeen","1"); } else BETA.intro++; betaIntro(); });
addEventListener("resize", ()=>{ if(BETA.intro!=null) betaIntro(); });

// 1.37.0 (beta): Maç sayfası. Skor, üç kutu, KUTU SKORU (takım seçimi, ilk beş + yedekler, takım toplamı), takım istatistikleri,
// çeyrekler, ligde kim ne dedi ve maç yorumları. Kutu skoru en üstte.
const BX_STATS=[["fieldGoalPct","Saha içi %",1],["threePointFieldGoalPct","Üçlük %",1],["freeThrowPct","Serbest atış %",1],["totalRebounds","Ribaund",1],["offensiveRebounds","Hücum ribaundu",1],
  ["assists","Asist",1],["steals","Top çalma",1],["blocks","Blok",1],["turnovers","Top kaybı",0],["turnoverPoints","Top kaybından sayı",1],["pointsInPaint","Boyalı alanda sayı",1],
  ["fastBreakPoints","Hızlı hücum sayısı",1],["largestLead","En büyük fark",1],["fouls","Faul",0]];
function betaDayOf(g){ return Object.keys(S.days).find(k=>S.days[k]?.games?.some(x=>x.id===g.id)) || S.today; }
async function betaBox(g){
  BETA.box={g, side:BETA.box?.g?.id===g.id?BETA.box.side:"away", all:false, s:null, ...(YE()&&yBack?.id===g.id?{tab:yBack.tab,all:true}:{})};
  openSheet(YE()?yBoxSkel(g):`<h3 id="shTitle">${esc(g.away.name)} – ${esc(g.home.name)}</h3><p class="muted">Yükleniyor…</p>`);
  try{ BETA.box.s = await loadSummary(g, g.state==="in"); }catch(e){ $("#shBody").innerHTML += `<div class="note">İstatistiklere şu an ulaşılamıyor.</div>`; return; }
  betaBoxPaint();
}
function betaBoxPaint(){
  if(YE()) return yBoxPaint();
  const B=BETA.box; if(!B || $("#sheet").classList.contains("hide")) return; const g=B.g, s=B.s, day=betaDayOf(g), D=S.days[day];
  const bp=boxPlayers(s), top=Math.max(0,...bp.map(p=>p.pts));
  const lead=(g.home.score??0)-(g.away.score??0), w=lead>0?g.home:lead<0?g.away:null;
  const ps=S.order.map(u=>[u,D?.picks?.[g.id]?.[u]]).filter(x=>x[1]), na=ps.filter(([,p])=>p.winner===g.away.abbr).length;
  const tp=bp.filter(p=>p.pts===top&&top>0);
  const head=`<div class="bb-score">${[g.away,g.home].map((t,i)=>`<span class="bb-t ${g.state==="post"&&w&&w!==t?"lose":""}">${bLogo(t,40)}<b>${esc(t.name)}</b><small>${t.rec||""}</small></span>${i===0?`<span class="bb-n"><b class="tnum">${g.away.score??"–"} – ${g.home.score??"–"}</b><small class="${g.state==="in"?"live":""}">${esc(gameStatusTR(g))}</small></span>`:""}`).join("")}</div>
    <div class="b-bx"><div><small>Ligin seçimi</small><b>${escA(g.away.abbr)} ${na}–${ps.length-na} ${escA(g.home.abbr)}</b><i>${ps.length} tahmin</i></div><div><small>Fark</small><b>${w?escA(w.abbr)+" +"+Math.abs(lead):"Eşit"}</b><i>${g.state==="post"?"maç sonu":"şu an"}</i></div><div><small>En skorer</small><b>${tp.length?esc(tp.map(p=>bSur(p.name)).join(", "))+" "+top:"–"}</b><i>${tp.length?escA(tp[0].team):""}</i></div></div>`;
  const t=g[B.side], rows=bp.filter(p=>p.team===t.abbr).sort((a,b)=>(b.starter-a.starter)||(b.pts-a.pts)), st=rows.filter(p=>p.starter), bn=rows.filter(p=>!p.starter);
  const tr=p=>`<tr class="${p.pts===top&&top>0?"top":""}" data-ath="${p.id}" data-athn="${esc(p.name)}"><td>${esc(bSur(p.name)===p.name?p.name:p.name.split(" ")[0][0]+". "+bSur(p.name))}</td><td>${esc(p.min)}</td><td><b>${p.pts}</b></td><td>${p.reb}</td><td>${p.ast}</td><td>${esc(p.fg)}</td><td>${esc(p.tp)}</td><td>${esc(p.ft)}</td><td>${esc(p.pm)}</td></tr>`;
  const sum=k=>rows.reduce((a,p)=>a+(+p[k]||0),0), frac=k=>{ let m=0,a=0; for(const p of rows){ const [x,y]=String(p[k]||"0-0").split("-").map(Number); m+=x||0; a+=y||0; } return `${m}-${a}`; };
  const box=`<div class="b-lb"><span>BOX SCORE</span><span>Tablo yana kayar</span></div>
    <div class="b-seg" style="grid-template-columns:1fr 1fr"><button type="button" data-bxs="away" aria-pressed="${B.side==="away"}">${esc(g.away.name)}</button><button type="button" data-bxs="home" aria-pressed="${B.side==="home"}">${esc(g.home.name)}</button></div>
    <div class="b-gr bb-tbl"><div class="sc"><table><thead><tr><th>Oyuncu</th><th>DK</th><th>SAY</th><th>RİB</th><th>AST</th><th>SA</th><th>3S</th><th>SB</th><th>+/-</th></tr></thead><tbody>
      ${rows.length?`<tr class="grp"><td colspan="9">İlk beş</td></tr>${st.map(tr).join("")}
      ${bn.length?(B.all?`<tr class="grp"><td colspan="9">Yedekler</td></tr>${bn.map(tr).join("")}<tr class="more"><td colspan="9"><button type="button" data-bxall>Yedekleri gizle ⌃</button></td></tr>`:`<tr class="more"><td colspan="9"><button type="button" data-bxall>Yedekler (${bn.length} oyuncu) ⌄</button></td></tr>`):""}
      <tr class="tot"><td>Takım</td><td></td><td><b>${sum("pts")}</b></td><td>${sum("reb")}</td><td>${sum("ast")}</td><td>${frac("fg")}</td><td>${frac("tp")}</td><td>${frac("ft")}</td><td></td></tr>`:`<tr><td colspan="9" class="muted">Maç başlayınca istatistikler burada görünür</td></tr>`}
    </tbody></table></div></div><p class="b-note" style="text-align:left">SA: saha içi isabet-deneme · 3S: üçlük · SB: serbest atış · +/-: sahadayken sayı farkı</p>`;
  const BS=Object.fromEntries((s.boxscore?.teams||[]).map(x=>[x.team?.abbreviation, Object.fromEntries((x.statistics||[]).map(y=>[y.name, y.displayValue]))]));
  const A=BS[g.away.abbr]||{}, H=BS[g.home.abbr]||{};
  const cmp=BX_STATS.filter(([k])=>A[k]!=null||H[k]!=null).map(([k,l,hi])=>{ const x=parseFloat(A[k]), y=parseFloat(H[k]), mx=Math.max(Math.abs(x)||0,Math.abs(y)||0)||1, better=isNaN(x)||isNaN(y)||x===y?0:((hi?x>y:x<y)?-1:1);
    return `<div class="bb-c"><b class="${better<0?"win":""}">${esc(A[k]??"–")}</b><span><small>${l}</small><span class="bars"><i class="l" style="width:${(Math.abs(x)||0)/mx*100}%"></i><i class="r" style="width:${(Math.abs(y)||0)/mx*100}%"></i></span></span><b class="${better>0?"win":""}">${esc(H[k]??"–")}</b></div>`; }).join("");
  const stats = cmp ? `<div class="b-lb"><span>TAKIM İSTATİSTİKLERİ</span><span>${escA(g.away.abbr)} · ${escA(g.home.abbr)}</span></div><div class="b-gr bb-cmp">${cmp}</div>` : "";
  const nq=Math.max(g.away.ls?.length||0, g.home.ls?.length||0);
  const qs = nq ? `<div class="b-lb"><span>ÇEYREKLER</span><span></span></div><div class="b-gr bb-tbl"><div class="sc"><table><thead><tr><th></th>${Array.from({length:nq},(_,i)=>`<th>${i<4?i+1+".":"UZ"+(i>4?i-3:"")}</th>`).join("")}<th>T</th></tr></thead><tbody>
    ${[g.away,g.home].map(t=>`<tr><td>${escA(t.abbr)}</td>${Array.from({length:nq},(_,i)=>`<td>${esc(t.ls?.[i]??"")}</td>`).join("")}<td><b>${t.score??""}</b></td></tr>`).join("")}</tbody></table></div></div>` : "";
  const who = ps.length ? `<div class="b-lb"><span>LİGDE KİM NE DEDİ</span><span>${ps.length} kişi</span></div><div class="b-gr">${ps.map(([u,p])=>{ const conf=D?.daily?.[u]?.confGame===g.id, r=scorePick(g,p,conf), pw=p.winner===g.home.abbr?g.home:g.away;
      return `<button class="b-row bq-row" type="button" data-bpu="${u}"><span class="teams"><span class="t">${avatar(u,"sm")}<b style="color:${col(u)}">${esc(S.players[u]?.club||pname(u))}</b></span></span><span class="right" style="width:150px"><span class="pk">${bLogo(pw,20)}<small class="muted ell">+${esc(p.margin)} · ${esc(bSur(p.scorerName))}</small><b class="amb">${conf?"★":""}</b><span>${bPts(r.pts)}</span></span></span></button>`; }).join("")}</div>` : "";
  const T=D?.talk?.[g.id]||{}, tl=S.order.filter(u=>T[u]&&(T[u].e||T[u].t)), me=T[S.uid]||{};
  const talk = started(g) ? `<div class="b-lb"><span>YORUMLAR</span><span>${tl.length}</span></div><div class="b-gr bb-talk">${tl.map(u=>`<div class="tk">${avatar(u,"sm")}<span><b style="color:${col(u)}">${esc(pname(u))}</b>${T[u].e?` <span class="tk-e">${T[u].e}</span>`:""}${T[u].t?` ${esc(T[u].t)}`:""}</span></div>`).join("")||`<p class="b-note" style="text-align:left;margin:0">Henüz yorum yok.</p>`}
      <div class="b-chips">${TALK_EMOJI.map(e=>`<button class="chip" type="button" data-btk="${e}" aria-pressed="${me.e===e}">${e}</button>`).join("")}<button class="chip" type="button" data-btkw>${me.t?"Yorumunu değiştir":"✍ Yorum yaz"}</button></div></div>` : "";
  const lbBtn = g.state==="post" ? `<button class="btn b-wide" type="button" data-lbl="${g.id}">🏀 LetterBasket'te logla${lbMine(g.id)?" · "+lbFmt(lbMine(g.id).r)+" top":""}</button>` : "";
  const flow = flowChart(g); const flowH = flow ? `<div class="b-lb"><span>SKOR AKIŞI</span><span></span></div><div class="b-gr bb-flow">${flow}</div>` : "";
  // 1.48.0: Canlı sayfasındaki ayrıntılar maç penceresinde de: Box score · Özet · Periyotlar · İstatistik · Tahminler
  const tab=B.tab||"box", np=Math.max(1, nq||g.period||4), gg={...g, period:Math.max(g.period||0, np)};
  const pers=(BETA.cl.pers?.[g.id]||[g.state==="in"?np:np]).filter(p=>p<=np).sort((a,b)=>a-b); if(!pers.length) pers.push(np);
  const tabs=[["box","Box score"],["ozet","Özet"],["per","Periyotlar"],["ist","İstatistik"],["tah","Tahminler"]];
  const hasPlays=(s?.plays||[]).length>0;
  let body="";
  if(tab==="box") body=`${lbBtn}${box}${qs}`;
  else if(!hasPlays) body=`<p class="cl-none">Bu maçın oyun akışı henüz yok.</p>`;
  else if(tab==="ozet"){ const fl=clFlow(gg,s); body=`${clChart(gg,s)}${clWP(gg,s,3)}${clMomentsHTML(gg,s,6)}${fl.last.length?`<div class="cl-sec">SON SAYILAR</div><div class="cl-last">${fl.last.map(p=>`<span>${p.t?bLogo(p.t,16):""}<b>${esc(p.who)}</b><small>${p.k}</small><i class="tnum">${p.at}</i><b class="tnum">${p.sc}</b></span>`).join("")}</div>`:""}`; }
  else if(tab==="per") body=`<div class="cl-pers" role="group" aria-label="Periyot seç (birden fazla seçilebilir)"><button type="button" aria-pressed="${pers.length===np}" data-clper="all" data-g="${g.id}">Tümü</button>${Array.from({length:np},(_,i)=>i+1).map(p=>`<button type="button" aria-pressed="${pers.includes(p)}" data-clper="${p}" data-g="${g.id}">${p<=4?p+". Ç":p===5?"UZ":(p-4)+". UZ"}</button>`).join("")}</div><p class="cl-hint">Birden fazla periyot seçebilirsin; istatistikler seçtiklerinin toplamı.</p>${clPeriod(gg,s,pers)}`;
  else if(tab==="ist") body=clStats(gg,s);
  else body=`${who||`<p class="cl-none">Ligde bu maça tahmin yapan yok.</p>`}${talk}`;
  if(tab==="ist" && !hasPlays) body=stats;
  $("#shBody").innerHTML = `<div class="bb" style="--ca:${tcol(g.away.abbr)};--ch:${tcol(g.home.abbr)}">${head}
    <div class="cl-tabs bb-tabs" role="tablist" aria-label="Maç ayrıntısı">${tabs.map(([k,l])=>`<button type="button" role="tab" aria-selected="${tab===k}" data-bxt="${k}">${l}</button>`).join("")}</div>
    <div class="cl-body">${body}</div></div>`;
  navBackBtn("g:"+g.id);
}
document.addEventListener("click", e=>{
  if(!BETA.on || !BETA.box) return;
  const b=e.target.closest("[data-bxs],[data-bxall],[data-btk],[data-btkw],[data-bxt]"); if(!b || !$("#shBody").contains(b)) return;
  const B=BETA.box, g=B.g;
  if(b.dataset.bxt){ B.tab=b.dataset.bxt; if(YE()) yTabTop(); betaBoxPaint(); $("#shBody")?.scrollTo?.({top:0}); return; }
  if(b.dataset.bxs){ B.side=b.dataset.bxs; B.all=false; return betaBoxPaint(); }
  if(b.hasAttribute("data-bxall")){ B.all=!B.all; return betaBoxPaint(); }
  if(b.dataset.btk){ S.day=betaDayOf(g); const cur=S.days[S.day]?.talk?.[g.id]?.[S.uid]?.e; saveTalk(g,{e: cur===b.dataset.btk?"":b.dataset.btk}).then(betaBoxPaint); setTimeout(betaBoxPaint,50); return; }
  if(b.hasAttribute("data-btkw")){ S.day=betaDayOf(g); openTalk(g); }
});

/* ====================================================== LetterBasket (1.38.0, beta) */
// Maç günlüğü: izlediğin maçı 0,5–5 top ile puanla, nasıl izlediğini, tekrarı, MVP'ni, etiketleri ve yorumunu yaz. Kayıt: lb/{gid}_{uid}.
const LB_TAGS=["Uzatma","Son saniye","Geri dönüş","Savunma savaşı","Sayı yağmuru","Rekor gecesi","Sinir harbi","Tek taraflı","Çaylak şov","Yıldız gecesi"];
const LB_HOW={canli:"Canlı", ozet:"Özet", ceyrek:"Son çeyrek"};
BETA.lb={all:{}, at:0};
// LetterBasket iki ligde ortak: diğer ligin biten maçları da listeye girer (EuroLeague maç kimlikleri 7 haneli, NBA'ninkiler 9)
async function lbOtherLoad(){
  if(BETA.lbOther) return;
  BETA.lbOther={};
  try{ const g=await getJSON((IS_EL?"data/":"data/el/")+"games.json?t="+Math.floor(Date.now()/36e5)); BETA.lbOther=g||{}; }catch(e){}
  if(!IS_EL && !Object.keys(EL_CREST).length) await elBoot().catch(()=>{});
}
const lbLogo = (G, side) => { const a=side==="a"?G.a:G.h; if(!G.lg) return LOGO_SMALL(a); return G.lg==="el" ? (EL_CREST[a]||"") : `logos/${safeId(a).toLowerCase()}.png`; };
async function lbLoad(force=false){
  lbOtherLoad().catch(()=>{});
  if(!force && Date.now()-BETA.lb.at<60e3) return;
  try{ const snap=await getDocs(collection(S.db,"lb")); const all={}; snap.forEach(x=>{ all[x.id]=x.data(); }); BETA.lb={all, at:Date.now()}; }catch(e){ BETA.lb.at=Date.now(); BETA.lb.err=true; }
}
const lbBalls=(r,s=16)=>`<span class="lbb" style="--s:${s}px">${[1,2,3,4,5].map(k=>`<i class="${r>=k?"f":r>=k-.5?"h":""}"></i>`).join("")}</span>`;
const lbFmt=r=>String(r).replace(".",",");
// bütün biten maçlar: arşiv + yüklenmiş günlerde bitenler
function lbGames(){
  const out={};
  for(const [id,g] of Object.entries(S.arch.games||{})) if(g?.home && g?.away) out[id]={id, day:g.day, a:g.away.abbr, h:g.home.abbr, sa:g.away.score, sh:g.home.score, top:g.top||[]};
  for(const [d,D] of Object.entries(S.days)) for(const g of D?.games||[]) if(g.state==="post" && !out[g.id]) out[g.id]={id:g.id, day:d, a:g.away.abbr, h:g.home.abbr, sa:g.away.score, sh:g.home.score, top:topsOf(g)||[]};
  for(const [id,g] of Object.entries(BETA.lbOther||{})) if(g?.home && g?.away && !out[id]) out[id]={id, day:g.day, a:g.away.abbr, h:g.home.abbr, sa:g.away.score, sh:g.home.score, top:g.top||[], lg:IS_EL?"nba":"el"};
  return out;
}
function lbGameLine(G, hide){ return `<span class="lbg">${bLogo({abbr:G.a, logo:lbLogo(G,"a")},18)}<b>${escA(G.a)}</b>${hide?`<span class="muted">· skor gizli ·</span>`:`<b class="tnum">${G.sa??""}–${G.sh??""}</b>`}<b>${escA(G.h)}</b>${bLogo({abbr:G.h, logo:lbLogo(G,"h")},18)}</span>`; }
function lbMine(gid){ return BETA.lb.all[gid+"_"+S.uid]; }
async function betaLb(){
  const box=$("#blbx"); if(!box) return;
  if(!BETA.lb.at){ box.innerHTML=skeletonCards(2); await lbLoad(); }
  if(!BETA.lbs?.at) await lbsLoad();
  const seg=BETA.lbSeg||"akis", G=lbGames(), logs=Object.values(BETA.lb.all).filter(x=>G[x.gid]||x.a).sort((a,b)=>(b.at?.seconds||0)-(a.at?.seconds||0));
  const mine=logs.filter(x=>x.uid===S.uid);
  if(!BETA.lbx.at) await lbxLoad();
  const segH=`<div class="b-chips">${[["akis","Akış"],["gunluk","Günlüğüm"],["listeler","Listeler"],["izle","İzleyeceklerim"],["iyi","En iyiler"]].map(([k,l])=>`<button class="chip" type="button" data-lbs="${k}" aria-pressed="${seg===k}">${l}</button>`).join("")}</div>`;
  const card=x=>{ const g=G[x.gid]||{id:x.gid,a:x.a,h:x.h,day:x.day}; const hide=x.sp && !lbMine(x.gid) && x.uid!==S.uid;
    return `<div class="b-gr lbc"><div class="h">${avatar(x.uid,"sm")}<span class="nm"><b style="color:${col(x.uid)}">${esc(S.players[x.uid]?.club||pname(x.uid))}</b><small>${esc(dayNice(x.day,{day:"numeric",month:"short"}))} maçı · ${LB_HOW[x.how]||""}${x.re?" · 🔁 tekrar":""}</small></span>${lbBalls(x.r)}</div>
      <button type="button" class="lbgl" data-lbg="${x.gid}">${lbGameLine(g, hide)}<b class="amb">›</b></button>
      ${x.txt?`<p class="tx">${hide?`<i class="muted">Spoiler içeriyor; maçı loglayınca görünür.</i>`:esc(x.txt)}</p>`:""}
      ${(x.tags?.length||x.mvpN)?`<div class="tg">${x.mvpN?`<span class="chip sm">⭐ MVP: ${esc(bSur(x.mvpN))}</span>`:""}${(x.tags||[]).map(t=>`<span class="chip sm">#${esc(t)}</span>`).join("")}</div>`:""}${lbSocial(x)}</div>`; };
  let body;
  if(seg==="listeler") body=lbListsBody(G);
  else if(seg==="izle") body=lbWatchBody(G);
  else if(seg==="gunluk"){
    const avg=mine.length?mine.reduce((a,x)=>a+x.r,0)/mine.length:0, tc={}; for(const x of mine) for(const t of [x.a,x.h]) tc[t]=(tc[t]||0)+1;
    const fav=Object.entries(tc).sort((a,b)=>b[1]-a[1])[0], best=[...mine].sort((a,b)=>b.r-a.r)[0];
    const mk=S.today.slice(0,6), mMine=mine.filter(x=>(x.wd||x.day).startsWith(mk)).length;
    const wraps = mine.length ? `<button class="b-gr lbwr" type="button" data-lbwrap="${mk}"><span class="i">🎬</span><span><b>${MONTHS_TR[+mk.slice(4,6)-1]} özetin</b><small>${mMine?mMine+" maç · şimdiye kadar":"Bu ay henüz log yok"}</small></span><b class="amb">Aç ›</b></button><button class="b-gr lbwr" type="button" data-lbwrap="all"><span class="i">🏆</span><span><b>Sezon özetin</b><small>${mine.length} maç · en sevdiğin maç, MVP'lerin</small></span><b class="amb">Aç ›</b></button>` : "";
    body = `${wraps}${BX2([["İzlediğin maç", String(mine.length), "loglanan"],["Ortalama puanın", mine.length?lbFmt(avg.toFixed(1)):"–", "5 üzerinden"],["En çok izlediğin", fav?escA(fav[0]):"–", fav?fav[1]+" maç":""]])}
      ${lbFavHTML(S.uid, G)}
      ${best?`<div class="b-lb"><span>EN SEVDİĞİN MAÇ</span><span>${lbFmt(best.r)} top</span></div><button class="b-gr lbgl big" type="button" data-lbg="${best.gid}">${lbGameLine(G[best.gid]||best)}<b class="amb">›</b></button>`:""}
      <div class="b-lb"><span>GÜNLÜĞÜN</span><span>${mine.length} kayıt</span></div>
      ${mine.length?`<div class="b-gr">${mine.map(x=>`<button class="b-row" type="button" data-lbl="${x.gid}"><span class="teams">${lbGameLine(G[x.gid]||x)}<small class="muted">${esc(dayNice(x.wd||x.day,{day:"numeric",month:"short"}))} · ${LB_HOW[x.how]||""}${x.re?" · 🔁":""}</small></span><span class="right">${lbBalls(x.r,14)}<small class="muted">Düzenle ›</small></span></button>`).join("")}</div>`:`<div class="b-gr bq-note">Henüz maç loglamadın. "Maç logla" ile başla.</div>`}`;
  } else if(seg==="iyi"){
    const by={}; for(const x of logs){ (by[x.gid] ||= []).push(x.r); }
    const rows=Object.entries(by).map(([gid,rs])=>({gid, n:rs.length, avg:rs.reduce((a,b)=>a+b,0)/rs.length})).sort((a,b)=>b.avg-a.avg||b.n-a.n).slice(0,20);
    body = rows.length?`<div class="b-gr">${rows.map((r,i)=>`<button class="b-row" type="button" data-lbg="${r.gid}"><span class="teams"><span class="t"><b class="tnum" style="flex:none;width:20px">${i+1}.</b>${lbGameLine(G[r.gid]||BETA.lb.all[Object.keys(BETA.lb.all).find(k=>k.startsWith(r.gid+"_"))]||{a:"",h:""})}</span></span><span class="right">${lbBalls(r.avg,14)}<small class="muted">${lbFmt(r.avg.toFixed(1))} · ${r.n} kişi</small></span></button>`).join("")}</div>`:`<div class="b-gr bq-note">Henüz puanlanan maç yok.</div>`;
  } else body = logs.length ? logs.slice(0,40).map(card).join("") : `<div class="b-gr bq-note">Ligde henüz kimse maç loglamadı. İlk sen ol!</div>`;
  box.innerHTML = `<div class="b-wrap"><button class="btn b-wide primary-ish" type="button" data-lbpick>＋ Maç logla</button>${segH}${body}</div>`;
}
// maç seç: tarihe göre (ay takvimi) ya da takıma göre
function betaLbPick(){
  const G=lbGames(), mode=BETA.lbMode||"tarih", seen=BETA.lbSeen||"hepsi";
  const list=gs=>{ const f=gs.filter(g=>seen==="hepsi"||(seen==="yok"?!lbMine(g.id):!!lbMine(g.id))).sort((a,b)=>b.day.localeCompare(a.day));
    return f.length?`<div class="b-gr">${f.map(g=>{ const m=lbMine(g.id); return `<button class="b-row" type="button" data-lbl="${g.id}"><span class="teams">${lbGameLine(g)}<small class="muted">${esc(dayNice(g.day,{day:"numeric",month:"short",weekday:"short"}))}</small></span><span class="right">${m?`${lbBalls(m.r,14)}<small class="muted">Düzenle ›</small>`:`<b class="amb">Logla ›</b>`}</span></button>`; }).join("")}</div>`:`<div class="b-gr bq-note">Bu seçimde maç yok.</div>`; };
  const seenH=`<div class="b-seg" style="grid-template-columns:repeat(3,1fr)">${[["hepsi","Hepsi"],["yok","Loglamadıklarım"],["var","Logladıklarım"]].map(([k,l])=>`<button type="button" data-lbseen="${k}" aria-pressed="${seen===k}">${l}</button>`).join("")}</div>`;
  let body;
  if(mode==="takim"){
    const teams=[...new Set(Object.values(G).flatMap(g=>[g.a,g.h]))].sort((a,b)=>TA(a).localeCompare(TA(b)));
    const t=BETA.lbTeam;
    body=`<div class="lbteams">${teams.map(x=>`<button type="button" data-lbt="${x}" aria-pressed="${t===x}">${bLogo({abbr:x},28)}<small>${escA(x)}</small></button>`).join("")}</div>${t?list(Object.values(G).filter(g=>g.a===t||g.h===t)):`<p class="b-note">Bir takım seç.</p>`}`;
  } else {
    const days={}; for(const g of Object.values(G)) days[g.day]=(days[g.day]||0)+1;
    const m=BETA.lbMonth||S.today.slice(0,6), y=+m.slice(0,4), mo=+m.slice(4,6), first=new Date(Date.UTC(y,mo-1,1)), nd=new Date(Date.UTC(y,mo,0)).getUTCDate(), off=(first.getUTCDay()+6)%7, sel=BETA.lbDay;
    let cells=""; for(let i=0;i<off;i++) cells+=`<span></span>`;
    for(let d=1; d<=nd; d++){ const k=m+String(d).padStart(2,"0"), n=days[k]||0; cells+=`<button type="button" data-lbday="${k}" ${n?"":"disabled"} aria-pressed="${sel===k}" class="${k===S.today?"today":""}"><b>${d}</b>${n?`<i>${n}</i>`:""}</button>`; }
    body=`<div class="b-dnav"><button class="b-ib" type="button" data-lbm="-1" aria-label="Önceki ay">‹</button><b>${MONTHS_TR[mo-1]} ${y}</b><button class="b-ib" type="button" data-lbm="1" aria-label="Sonraki ay" ${m>=S.today.slice(0,6)?"disabled":""}>›</button></div>
      <div class="lbcal">${["Pzt","Sal","Çar","Per","Cum","Cmt","Paz"].map(x=>`<small>${x}</small>`).join("")}${cells}</div>${sel?list(Object.values(G).filter(g=>g.day===sel)):`<p class="b-note">Maç olan bir gün seç. Sayı o gün biten maç sayısı.</p>`}`;
  }
  openSheet(`<div class="lbp"><h3 id="shTitle">Maç seç</h3><div class="b-seg" style="grid-template-columns:1fr 1fr"><button type="button" data-lbmode="tarih" aria-pressed="${mode==="tarih"}">Tarihe göre</button><button type="button" data-lbmode="takim" aria-pressed="${mode==="takim"}">Takıma göre</button></div>${seenH}${body}</div>`);
}
// log formu
async function betaLbLog(gid){
  const G=lbGames()[gid] || (()=>{ const x=BETA.lb.all[gid+"_"+S.uid]; return x?{id:gid,day:x.day,a:x.a,h:x.h,top:[]}:null; })(); if(!G) return toast("Maç bulunamadı.");
  const m=lbMine(gid);
  BETA.lbD = m ? {...m, tags:[...(m.tags||[])]} : {gid, day:G.day, a:G.a, h:G.h, r:0, how:"canli", re:false, wd:S.today, mvp:"", mvpN:"", txt:"", tags:[], sp:false};
  BETA.lbG=G; betaLbLogPaint();
  if(!S.sums[gid]) loadSummary({id:gid, state:"post"}).then(()=>{ if(BETA.lbG?.id===gid) betaLbLogPaint(); }).catch(()=>{});
}
function betaLbLogPaint(){
  const D=BETA.lbD, G=BETA.lbG; if(!D||!G) return;
  const bp=S.sums[G.id]?.data ? boxPlayers(S.sums[G.id].data).sort((a,b)=>b.pts-a.pts).slice(0,8) : (G.top||[]).map(x=>({id:x.id,name:x.name,pts:x.pts}));
  const wdOpts=[[G.day,"Maç günü"],[S.today,"Bugün"],[shiftDay(S.today,-1),"Dün"]].filter((x,i,a)=>a.findIndex(y=>y[0]===x[0])===i);
  const txt=$("#lbTxt")?.value; if(txt!=null) D.txt=txt;
  openSheet(`<div class="lbf"><h3 id="shTitle">${lbMine(G.id)?"Logu düzenle":"Maçı logla"}</h3><div class="b-gr lbgl big">${lbGameLine(G)}</div>
    <div class="b-lb"><span>PUANIN</span><span>${D.r?lbFmt(D.r)+" top":"Dokun; ikinci dokunuş yarım"}</span></div>
    <div class="lbrate">${[1,2,3,4,5].map(k=>`<button type="button" data-lbr="${k}" class="${D.r>=k?"f":D.r>=k-.5?"h":""}" aria-label="${k} top"><i></i></button>`).join("")}</div>
    <div class="b-lb"><span>NASIL İZLEDİN</span><span></span></div>
    <div class="b-seg" style="grid-template-columns:repeat(3,1fr)">${Object.entries(LB_HOW).map(([k,l])=>`<button type="button" data-lbhow="${k}" aria-pressed="${D.how===k}">${l}</button>`).join("")}</div>
    <button class="chip ${D.re?"on":""}" type="button" data-lbre aria-pressed="${!!D.re}" style="align-self:flex-start">🔁 Tekrar izledim</button>
    <div class="b-lb"><span>İZLEDİĞİN GÜN</span><span></span></div>
    <div class="b-chips">${wdOpts.map(([k,l])=>`<button class="chip" type="button" data-lbwd="${k}" aria-pressed="${D.wd===k}">${l}</button>`).join("")}</div>
    <div class="b-lb"><span>MVP'N</span><span>İsteğe bağlı</span></div>
    <div class="b-chips lbmvp">${bp.map(p=>`<button class="chip" type="button" data-lbmvp="${p.id}" data-n="${esc(p.name)}" aria-pressed="${D.mvp===p.id}">${esc(bSur(p.name))}${p.pts!=null?` · ${p.pts}`:""}</button>`).join("")||`<small class="muted">Oyuncular yükleniyor…</small>`}</div>
    <div class="b-lb"><span>ETİKETLER</span><span>En fazla 5</span></div>
    <div class="lbtags">${LB_TAGS.map(t=>`<button class="chip" type="button" data-lbtag="${esc(t)}" aria-pressed="${D.tags.includes(t)}">#${esc(t)}</button>`).join("")}</div>
    <div class="b-lb"><span>YORUMUN</span><span>En fazla 280 karakter</span></div>
    <textarea id="lbTxt" class="adm-in" maxlength="280" rows="3" placeholder="Bu maç neden unutulmaz?">${esc(D.txt||"")}</textarea>
    <button class="chip" type="button" data-lbsp aria-pressed="${!!D.sp}" style="align-self:flex-start">⚠️ Spoiler içeriyor</button>
    <p class="err" id="lbErr"></p>
    <div class="b-two">${lbMine(G.id)?`<button class="btn" type="button" data-lbdel>Sil</button>`:""}<button class="btn primary-ish" type="button" data-lbsave ${D.r?"":"disabled"}>${D.r?"Günlüğe kaydet":"Önce puan ver"}</button></div></div>`);
}
async function betaLbSave(){
  const D=BETA.lbD; if(!D?.r) return;
  D.txt=($("#lbTxt")?.value||"").trim().replace(/\s+/g," ");
  if(D.txt && textProblem(D.txt)) { $("#lbErr").textContent="Küfür ve hakaret yazılamaz."; return; }
  const data={uid:S.uid, gid:D.gid, day:D.day, a:D.a, h:D.h, r:D.r, how:D.how, re:!!D.re, wd:D.wd||S.today, mvp:D.mvp||"", mvpN:(D.mvpN||"").slice(0,60), txt:D.txt.slice(0,280), tags:D.tags.slice(0,5), sp:!!D.sp, at:serverTimestamp()};
  try{ await setDoc(doc(S.db,"lb",`${D.gid}_${S.uid}`), data); BETA.lb.all[`${D.gid}_${S.uid}`]={...data, at:{seconds:Date.now()/1e3}}; closeSheet(); toast("Günlüğüne eklendi"); BETA.lbSeg="gunluk"; if(S.tab==="lb") betaLb(); }
  catch(e){ $("#lbErr").textContent="Kaydedilemedi. Tekrar dene."; }
}
async function betaLbDelete(btn){
  const D=BETA.lbD; if(!D) return;
  // 1.41.1: iki adımlı silme (ilk dokunuşta "Emin misin?")
  if(btn && btn.dataset.sure!=="1"){ btn.dataset.sure="1"; btn.textContent="Emin misin?"; setTimeout(()=>{ if(btn.isConnected){ btn.dataset.sure=""; btn.textContent="Sil"; } }, 3000); return; }
  if(BETA.lbDeleting) return; BETA.lbDeleting=true; if(btn) btn.disabled=true;
  try{ await deleteDoc(doc(S.db,"lb",`${D.gid}_${S.uid}`)); delete BETA.lb.all[`${D.gid}_${S.uid}`]; closeSheet(); toast("Log silindi"); if(S.tab==="lb") betaLb(); }catch(e){ toast("Silinemedi."); if(btn) btn.disabled=false; }
  BETA.lbDeleting=false;
}
// bir maçın LetterBasket sayfası
async function betaLbGame(gid){
  await lbLoad(); await lbxLoad(); await lbsLoad(); const G=lbGames()[gid]; const L=Object.values(BETA.lb.all).filter(x=>x.gid===gid);
  const g=G||L[0]; if(!g) return toast("Maç bulunamadı.");
  const avg=L.length?L.reduce((a,x)=>a+x.r,0)/L.length:0, mine=lbMine(gid), hideAll=!mine;
  const dist=[1,2,3,4,5].map(k=>L.filter(x=>Math.ceil(x.r)===k).length), mx=Math.max(1,...dist);
  openSheet(`<div class="lbf"><h3 id="shTitle">LetterBasket</h3><div class="b-gr lbgl big">${lbGameLine(G||{a:g.a,h:g.h})}</div>
    ${BX2([["Ligin puanı", L.length?lbFmt(avg.toFixed(1)):"–", L.length+" log"],["Senin puanın", mine?lbFmt(mine.r):"–", mine?LB_HOW[mine.how]:"loglamadın"],["Tarih", esc(dayNice(g.day,{day:"numeric",month:"short"})), ""]])}
    ${L.length?`<div class="b-gr lbdist">${dist.map((n,i)=>`<span><i style="height:${n/mx*60+4}px"></i><small>${i+1}🏀</small><b>${n}</b></span>`).join("")}</div>`:""}
    ${L.map(x=>`<div class="b-gr lbc"><div class="h">${avatar(x.uid,"sm")}<span class="nm"><b style="color:${col(x.uid)}">${esc(S.players[x.uid]?.club||pname(x.uid))}</b><small>${LB_HOW[x.how]||""}${x.re?" · 🔁":""}${x.mvpN?" · MVP "+esc(bSur(x.mvpN)):""}</small></span>${lbBalls(x.r)}</div>${x.txt?`<p class="tx">${x.sp&&hideAll&&x.uid!==S.uid?`<i class="muted">Spoiler; loglayınca görünür.</i>`:esc(x.txt)}</p>`:""}${lbSocial(x)}</div>`).join("")}
    <button class="btn b-wide primary-ish" type="button" data-lbl="${gid}">${mine?"Logunu düzenle":"Bu maçı logla"}</button>
    <div class="b-two"><button class="btn" type="button" data-lbw="${gid}">${(lbxMe().watch||[]).includes(gid)?"✓ İzleyeceklerimde":"👁 İzleyeceğim"}</button><button class="btn" type="button" data-lbli="${gid}">📋 Listeye ekle</button></div>
    ${mine?`<button class="btn b-wide" type="button" data-lbfav="${gid}">${(lbxMe().fav||[]).includes(gid)?"★ Favori 4 maçında · çıkar":"☆ Favori 4 maçına ekle"}</button>`:""}</div>`);
  BETA.lbGameOpen=gid;
}
document.addEventListener("click", e=>{
  if(!BETA.on) return;
  const b=e.target.closest("[data-lbwrap],[data-lbw],[data-lbli],[data-lbadd],[data-lbnew],[data-lbnewl],[data-lbdl],[data-lbs],[data-lbpick],[data-lbmode],[data-lbseen],[data-lbt],[data-lbday],[data-lbm],[data-lbl],[data-lbg],[data-lbr],[data-lbhow],[data-lbre],[data-lbwd],[data-lbmvp],[data-lbtag],[data-lbsp],[data-lbsave],[data-lbdel]"); if(!b || b.disabled) return;
  const d=b.dataset, D=BETA.lbD;
  if(d.lbs){ BETA.lbSeg=d.lbs; return betaLb(); }
  if(d.lbwrap) return betaLbWrap(S.uid, d.lbwrap==="all"?null:d.lbwrap);
  if(d.lbw){ return lbToggleWatch(d.lbw).then(()=>{ if(!$("#sheet").classList.contains("hide") && $("#shBody").querySelector("[data-lbli]")) betaLbGame(d.lbw); if(S.tab==="lb") betaLb(); }); }
  if(d.lbli) return lbListPick(d.lbli);
  if(d.lbadd){ const L=JSON.parse(JSON.stringify(lbxMe().lists||[])), l=L[+d.lbadd]; if(!l) return; const i=l.g.indexOf(d.g); if(i>=0) l.g.splice(i,1); else l.g.unshift(d.g); return lbxSave({lists:L}).then(ok=>{ if(ok){ toast(i>=0?"Listeden çıkarıldı":"Listeye eklendi"); lbListPick(d.g); } }); }
  if(b.hasAttribute("data-lbnew")){ const n=($("#lbNewL")?.value||"").trim(); if(!n) return toast("Listeye bir ad ver."); if(textProblem(n)) return toast("Küfür ve hakaret yazılamaz."); const L=[...(lbxMe().lists||[]), {n, g:d.g?[d.g]:[]}]; return lbxSave({lists:L}).then(ok=>{ if(ok){ toast("Liste oluşturuldu"); if(d.g) lbListPick(d.g); else { closeSheet(); BETA.lbSeg="listeler"; betaLb(); } } }); }
  if(b.hasAttribute("data-lbnewl")){ openSheet(`<div class="lbf"><h3 id="shTitle">Yeni liste</h3><div class="adm-row" style="display:flex;gap:8px"><input id="lbNewL" class="adm-in" maxlength="40" placeholder="Ör. Sezonun gerilim maçları"><button class="btn primary-ish" type="button" data-lbnew>Oluştur</button></div></div>`); return; }
  if(d.lbdl!=null){ const L=[...(lbxMe().lists||[])]; L.splice(+d.lbdl,1); return lbxSave({lists:L}).then(ok=>{ if(ok){ toast("Liste silindi"); betaLb(); } }); }
  if(b.hasAttribute("data-lbpick")) return betaLbPick();
  if(d.lbmode){ BETA.lbMode=d.lbmode; return betaLbPick(); }
  if(d.lbseen){ BETA.lbSeen=d.lbseen; return betaLbPick(); }
  if(d.lbt){ BETA.lbTeam=BETA.lbTeam===d.lbt?"":d.lbt; return betaLbPick(); }
  if(d.lbday){ BETA.lbDay=d.lbday; return betaLbPick(); }
  if(d.lbm){ const m=BETA.lbMonth||S.today.slice(0,6), dt=new Date(Date.UTC(+m.slice(0,4), +m.slice(4,6)-1 + +d.lbm, 1)); BETA.lbMonth=`${dt.getUTCFullYear()}${String(dt.getUTCMonth()+1).padStart(2,"0")}`; BETA.lbDay=null; return betaLbPick(); }
  if(d.lbl) return betaLbLog(d.lbl);
  if(d.lbg) return betaLbGame(d.lbg);
  if(!D) return;
  const keep=()=>{ const t=$("#lbTxt"); if(t) D.txt=t.value; };
  if(d.lbr){ keep(); const k=+d.lbr; D.r = D.r===k ? k-.5 : k; if(D.r<.5) D.r=.5; return betaLbLogPaint(); }
  if(d.lbhow){ keep(); D.how=d.lbhow; return betaLbLogPaint(); }
  if(b.hasAttribute("data-lbre")){ keep(); D.re=!D.re; return betaLbLogPaint(); }
  if(d.lbwd){ keep(); D.wd=d.lbwd; return betaLbLogPaint(); }
  if(d.lbmvp){ keep(); if(D.mvp===d.lbmvp){ D.mvp=""; D.mvpN=""; } else { D.mvp=d.lbmvp; D.mvpN=d.n||""; } return betaLbLogPaint(); }
  if(d.lbtag){ keep(); const i=D.tags.indexOf(d.lbtag); if(i>=0) D.tags.splice(i,1); else if(D.tags.length<5) D.tags.push(d.lbtag); else toast("En fazla 5 etiket"); return betaLbLogPaint(); }
  if(b.hasAttribute("data-lbsp")){ keep(); D.sp=!D.sp; return betaLbLogPaint(); }
  if(b.hasAttribute("data-lbsave")) return betaLbSave();
  if(b.hasAttribute("data-lbdel")) return betaLbDelete(b);
});

// 1.42.5: gece lideri kutusu — berabere bitince tek kişiyi değil "2 kişi" yazar (manşetle çelişmesin)
function gLeadTxt(pts,us){ const lead=us[0]; if(!lead) return "–"; const v=pts[lead].pts||0, n=us.filter(u=>(pts[u].pts||0)===v).length, sv=(v>0?"+":"")+v;
  return n>1 ? `${n} kişi ${sv}` : esc(S.players[lead]?.club||pname(lead))+" "+sv; }
// 1.38.1: Skorlar'ın başında gece özeti kartı (eski zengin kartlar yeni dilde kalır)
function betaResTop(){
  const r=$("#results"); if(!r) return; const d=resDay(), D=S.days[d];
  r.querySelector("#bResTop")?.remove();
  if(!D?.games?.some(g=>g.state!=="pre")) return;
  const pts=dayPoints(d), us=S.order.filter(u=>pts[u]).sort((a,b)=>(pts[b].pts||0)-(pts[a].pts||0)), lead=us[0], q=questionResult(d);
  r.insertAdjacentHTML("afterbegin", `<button class="b-gr b-gece" id="bResTop" type="button" data-bgece="${d}"><span class="h"><span>GECE ÖZETİ</span><b class="amb">Aç ›</b></span>
    <span class="b-bx"><span><small>Gece lideri</small><b>${gLeadTxt(pts,us)}</b><i>sen ${(pts[S.uid]?.pts||0)>0?"+":""}${pts[S.uid]?.pts||0}</i></span>
    <span><small>Biten maç</small><b>${D.games.filter(g=>g.state==="post").length}/${D.games.length}</b><i>${D.games.filter(g=>g.state==="in").length} canlı</i></span>
    <span><small>Soru</small><b>${q?.final?(q.ans==="y"?"Evet":"Hayır"):"Bekleniyor"}</b><i>${S.order.filter(u=>D.daily[u]?.q).length} cevap</i></span></span></button>`);
}
// aşağı kaydırınca alttaki şeritler gizlenir, yukarı kaydırınca ya da durunca geri gelir
(()=>{ let last=scrollY, t=0;
  addEventListener("scroll", ()=>{ if(!BETA.on) return; const y=scrollY, d=y-last; last=y;
    if(Math.abs(d)<6) return; document.body.classList.toggle("b-stripsaway", d>0 && y>120);
    clearTimeout(t); t=setTimeout(()=>document.body.classList.remove("b-stripsaway"), 1400); }, {passive:true}); })();

/* 1.39.0 (beta): LetterBasket özeti (aylık / sezon hikâye kartları), Listeler, İzleyeceklerim; Serbest atışta ligin günlük sıralaması. */
// lbx/{uid}: {uid, watch:[gid], lists:[{n, g:[gid]}], at}
BETA.lbx={all:{}, at:0};
async function lbxLoad(force=false){
  if(!force && Date.now()-BETA.lbx.at<60e3) return;
  try{ const snap=await getDocs(collection(S.db,"lbx")); const all={}; snap.forEach(x=>{ all[x.id]=x.data(); }); BETA.lbx={all, at:Date.now()}; }catch(e){ BETA.lbx.at=Date.now(); }
}
const lbxMe = () => BETA.lbx.all[S.uid] || {uid:S.uid, watch:[], lists:[]};
async function lbxSave(patch){
  const cur=lbxMe(), data={uid:S.uid, watch:(patch.watch??cur.watch??[]).slice(0,100), lists:(patch.lists??cur.lists??[]).slice(0,20).map(l=>({n:String(l.n||"").slice(0,40), g:(l.g||[]).slice(0,50)})), fav:(patch.fav??cur.fav??[]).slice(0,4), at:serverTimestamp()};
  try{ await setDoc(doc(S.db,"lbx",S.uid), data); BETA.lbx.all[S.uid]={...data}; return true; }catch(e){ toast("Kaydedilemedi."); return false; }
}
async function lbToggleWatch(gid){ await lbxLoad(); const w=[...(lbxMe().watch||[])], i=w.indexOf(gid); if(i>=0) w.splice(i,1); else w.unshift(gid); if(await lbxSave({watch:w})) toast(i>=0?"İzleyeceklerinden çıkarıldı":"İzleyeceklerine eklendi"); }
// liste seçme penceresi
async function lbListPick(gid){
  await lbxLoad(); const L=lbxMe().lists||[];
  openSheet(`<div class="lbf"><h3 id="shTitle">Listeye ekle</h3>
    ${L.length?`<div class="b-gr">${L.map((l,i)=>`<button class="b-row" type="button" data-lbadd="${i}" data-g="${gid}"><span class="teams"><b>${esc(l.n)}</b><small class="muted">${l.g.length} maç</small></span><span class="right"><b class="amb">${l.g.includes(gid)?"✓ Listede":"Ekle ›"}</b></span></button>`).join("")}</div>`:`<p class="b-note">Henüz listen yok.</p>`}
    <div class="b-lb"><span>YENİ LİSTE</span><span>En fazla 40 karakter</span></div>
    <div class="adm-row" style="display:flex;gap:8px"><input id="lbNewL" class="adm-in" maxlength="40" placeholder="Ör. Sezonun gerilim maçları"><button class="btn primary-ish" type="button" data-lbnew data-g="${gid}">Oluştur</button></div></div>`);
}
function lbListsBody(G){
  const me=lbxMe(), mine=me.lists||[], others=Object.values(BETA.lbx.all).filter(x=>x.uid!==S.uid && x.lists?.length);
  const card=(l,u,i)=>`<div class="b-gr lbc"><div class="h">${avatar(u,"sm")}<span class="nm"><b>${esc(l.n)}</b><small>${esc(S.players[u]?.club||pname(u))} · ${l.g.length} maç</small></span>${u===S.uid?`<button class="chip sm" type="button" data-lbdl="${i}">Sil</button>`:""}</div>
    ${l.g.length?l.g.map(gid=>{ const g=G[gid]; return g?`<button type="button" class="lbgl" data-lbg="${gid}">${lbGameLine(g)}<b class="amb">›</b></button>`:""; }).join(""):`<p class="b-note" style="text-align:left;margin:4px 0">Boş liste. Bir maçın LetterBasket sayfasından "Listeye ekle".</p>`}</div>`;
  return `<button class="btn b-wide" type="button" data-lbnewl>＋ Yeni liste</button>
    <div class="b-lb"><span>LİSTELERİN</span><span>${mine.length}</span></div>${mine.length?mine.map((l,i)=>card(l,S.uid,i)).join(""):`<div class="b-gr bq-note">Henüz liste yok. Maç sayfalarından "Listeye ekle" ile başla.</div>`}
    ${others.length?`<div class="b-lb"><span>LİGİN LİSTELERİ</span><span></span></div>${others.flatMap(x=>x.lists.map(l=>card(l,x.uid))).join("")}`:""}`;
}
function lbWatchBody(G){
  const w=(lbxMe().watch||[]).filter(gid=>G[gid]);
  return w.length?`<div class="b-gr">${w.map(gid=>{ const g=G[gid], m=lbMine(gid); return `<div class="b-row"><span class="teams">${lbGameLine(g, true)}<small class="muted">${esc(dayNice(g.day,{day:"numeric",month:"short"}))} · skor gizli</small></span><span class="right"><button class="chip sm" type="button" data-lbl="${gid}">${m?"Düzenle":"İzledim, logla"}</button><button class="chip sm" type="button" data-lbw="${gid}">Çıkar</button></span></div>`; }).join("")}</div>`
    : `<div class="b-gr bq-note">İzleyecek maç eklemedin. Bir maçın LetterBasket sayfasında "İzleyeceğim" de; skor burada gizli kalır.</div>`;
}
// aylık ve sezon özeti: hikâye kartları
function lbWrapData(u, month){
  const G=lbGames(), all=Object.values(BETA.lb.all).filter(x=>x.uid===u && (!month || (x.wd||x.day).startsWith(month)));
  if(!all.length) return null;
  const n=all.length, avg=all.reduce((a,x)=>a+x.r,0)/n, live=all.filter(x=>x.how==="canli").length;
  const best=[...all].sort((a,b)=>b.r-a.r||(b.at?.seconds||0)-(a.at?.seconds||0))[0];
  const tc={}; for(const x of all) for(const t of [x.a,x.h]) tc[t]=(tc[t]||0)+1; const team=Object.entries(tc).sort((a,b)=>b[1]-a[1])[0];
  const mv={}; for(const x of all) if(x.mvpN) mv[x.mvpN]=(mv[x.mvpN]||0)+1; const mvps=Object.entries(mv).sort((a,b)=>b[1]-a[1]).slice(0,3);
  const dist=[1,2,3,4,5].map(k=>all.filter(x=>Math.ceil(x.r)===k).length);
  const league=S.order.map(v=>[v, Object.values(BETA.lb.all).filter(x=>x.uid===v && (!month||(x.wd||x.day).startsWith(month))).length]).sort((a,b)=>b[1]-a[1]);
  const rank=league.findIndex(x=>x[0]===u)+1;
  const tags={}; for(const x of all) for(const t of x.tags||[]) tags[t]=(tags[t]||0)+1; const tag=Object.entries(tags).sort((a,b)=>b[1]-a[1])[0];
  return {n, avg, live, best, bestG:G[best.gid]||best, team, mvps, dist, rank, leader:league[0], tag};
}
function betaLbWrap(u, month){
  const W=lbWrapData(u, month); if(!W) return toast("Bu dönemde log yok.");
  const per = month ? `${MONTHS_TR[+month.slice(4,6)-1]} ${month.slice(0,4)}` : "Sezon";
  const mx=Math.max(1,...W.dist);
  const C=[
    ["#1e5b3f",`<small class="k">LETTERBASKET · ${esc(per.toLocaleUpperCase("tr"))}</small><b class="big">${esc(per)}'da<br>${W.n} maç<br>izledin</b><span class="m">${W.live} tanesini canlı · ortalama puanın ${lbFmt(W.avg.toFixed(1))}</span>`],
    ["#4a3a12",`<small class="k">${month?"AYIN MAÇI":"SEZONUN MAÇI"}</small><span class="lbg big">${lbGameLine(W.bestG)}</span><span>${lbBalls(W.best.r,24)}</span>${W.best.txt?`<span class="m">“${esc(W.best.txt)}”</span>`:""}<span class="m">${esc(dayNice(W.best.day,{day:"numeric",month:"long"}))}</span>`],
    ["#0e2a4a",`<small class="k">EN ÇOK İZLEDİĞİN TAKIM</small>${W.team?`${bLogo({abbr:W.team[0]},88)}<b class="big">${escA(W.team[0])} · ${W.team[1]} maç</b>`:""}${W.tag?`<span class="m">En çok kullandığın etiket: #${esc(W.tag[0])}</span>`:""}`],
    ["#2a1a3a",`<small class="k">MVP'LERİN</small>${W.mvps.length?W.mvps.map(([n,c])=>`<span class="mvr"><b>${esc(n)}</b><b class="cond">${c}×</b></span>`).join(""):`<span class="m">Henüz MVP seçmedin.</span>`}`],
    ["#18304a",`<small class="k">PUAN DAĞILIMIN</small><div class="dist">${W.dist.map((v,k)=>`<span><b>${v}</b><i style="height:${v/mx*100+4}px"></i><small>${k+1}🏀</small></span>`).join("")}</div><span class="m">Ortalaman ${lbFmt(W.avg.toFixed(1))}</span>`],
    ["#3a2a10",`<small class="k">LİGDE</small><b class="big">En çok maç izleyen<br>${W.rank}. kişisin</b><span class="m">1. ${esc(pname(W.leader[0]))} · ${W.leader[1]} maç</span>`]];
  BETA.wrap={C, i:0, per};
  let el=$("#bWrap"); if(!el){ document.body.insertAdjacentHTML("beforeend", `<div class="b-wrapx" id="bWrap" role="dialog" aria-label="LetterBasket özeti"></div>`); el=$("#bWrap");
    el.addEventListener("click", e=>{ if(e.target.closest("[data-wx]")){ el.classList.add("hide"); return; } const r=el.getBoundingClientRect(); BETA.wrap.i += (e.clientX-r.left < r.width/3) ? -1 : 1; if(BETA.wrap.i>=BETA.wrap.C.length){ el.classList.add("hide"); return; } BETA.wrap.i=Math.max(0,BETA.wrap.i); betaWrapPaint(); }); }
  el.classList.remove("hide"); betaWrapPaint();
}
function betaWrapPaint(){ const el=$("#bWrap"), W=BETA.wrap; if(!el||!W) return; const [c,h]=W.C[W.i];
  el.innerHTML=`<div class="wx" style="background:linear-gradient(170deg,${c},#0b1118 75%)"><div class="bars">${W.C.map((_,k)=>`<i class="${k<=W.i?"on":""}"></i>`).join("")}</div>
    <div class="top"><b>LetterBasket · ${esc(W.per)} özeti</b><button class="b-ib" type="button" data-wx aria-label="Kapat">${bic("x",16,2.4)}</button></div><div class="body">${h}</div><small class="hint">Sağa dokun: sonraki · sola dokun: önceki</small></div>`; }
// Serbest atış: ligin bugünkü en iyileri (ft/{gün}_{uid})
BETA.ftLb={day:null, rows:[]};
async function ftLoad(){ try{ const snap=await getDocs(query(collection(S.db,"ft"), where("day","==",S.today))); const r=[]; snap.forEach(x=>r.push(x.data())); BETA.ftLb={day:S.today, rows:r.sort((a,b)=>b.s-a.s)}; }catch(e){ BETA.ftLb={day:S.today, rows:[]}; } }
async function ftSaveScore(sc){ const mine=BETA.ftLb.rows.find(x=>x.uid===S.uid); if(mine && mine.s>=sc) return; try{ await setDoc(doc(S.db,"ft",`${S.today}_${S.uid}`), {uid:S.uid, day:S.today, s:sc, at:serverTimestamp()}); await ftLoad(); if(S.tab==="bugece") betaTonight(); }catch(e){} }

/* ====================================================== beta: gelişmiş skorer seçimi (1.40.0) */
// Sıralama: sezon ortalaması, son 5 maç, bu sezon bu rakibe karşı, dakika. Etiketler: form, rakip, dakika sınırı, sakatlık.
const PK = {sort:"avg", hideOut:true};
function pkLog(gl, opp, skipId){
  const nm=gl?.names||[], ip=nm.indexOf("points"), im=nm.indexOf("minutes");
  const st=curSeasonOf(gl);
  const evs=(st?.categories||[]).flatMap(c=>c.events||[]).filter(e=>String(e.eventId)!==String(skipId));
  const pts=e=>+e.stats?.[ip]||0, mn=e=>+e.stats?.[im]||0;
  const l5=evs.slice(0,5), vs=evs.filter(e=>gl.events?.[e.eventId]?.opponent?.abbreviation===opp);
  const avg=a=>a.length?a.reduce((x,y)=>x+y,0)/a.length:null;
  return {n:evs.length, l5:l5.map(pts).reverse(), f5:avg(l5.map(pts)), m5:avg(l5.map(mn)), vs:avg(vs.map(pts)), vn:vs.length, last:evs[0]?pts(evs[0]):null};
}
async function betaPickerUI(list, mode, g, cur, ready=()=>{}){
  const D=S.days[S.day], games = mode==="game" ? [g] : D.games.filter(x=>!started(x));
  const opp={}, gidOf={}; games.forEach(x=>{ opp[x.away.abbr]=x.home.abbr; opp[x.home.abbr]=x.away.abbr; gidOf[x.away.abbr]=gidOf[x.home.abbr]=x.id; });
  await loadInj().catch(()=>{});
  const LOG={}; let tf="", q="", loading=true;
  const title = mode==="game" ? "Maçın en skoreri" : "Günün oyuncusu";
  const sub = mode==="game" ? `${escA(g.away.abbr)} @ ${escA(g.home.abbr)} · en çok sayıyı kim atar?` : `Bu gece ${games.length} maçın tüm oyuncuları · gecenin en skoreri kim olur?`;
  const SORTS=[["avg","Sezon ort.","sezon ort."],["l5","Son 5 maç","son 5 ort."],["vs","Rakibe karşı","rakibe karşı"],["min","Dakika","dk ort. (son 5)"]];
  const val=(p,k)=>{ const l=LOG[p.id]; return k==="avg"?p.ppg : k==="l5"?l?.f5 : k==="vs"?l?.vs : l?.m5; };
  const tags=p=>{ const out=[], l=LOG[p.id], i=S.inj?.[p.id];
    if(i) out.push(`<span class="inj ${i.o?"":"q"}">${i.s}</span>`);
    if(i && /minute|restrict|dakika/i.test(i.c||"")) out.push(`<span class="pk-t warn">Dakika sınırı</span>`);
    if(l?.f5!=null && p.ppg!=null && l.n>=5){ const d=l.f5-p.ppg; if(d>=4) out.push(`<span class="pk-t hot">Formda +${d.toFixed(1)}</span>`); else if(d<=-4) out.push(`<span class="pk-t cold">Düşüşte ${d.toFixed(1)}</span>`); }
    if(l?.vn && p.ppg!=null && l.vs-p.ppg>=4) out.push(`<span class="pk-t hot">Bu rakibe ${l.vs.toFixed(1)} atıyor</span>`);
    if(l?.m5!=null && l.n>=3 && l.m5<18) out.push(`<span class="pk-t">Az süre alıyor (${Math.round(l.m5)} dk)</span>`);
    if(l?.last!=null && l.last>=35) out.push(`<span class="pk-t hot">Son maçta ${l.last}</span>`);
    return out.join(""); };
  const spark=p=>{ const a=LOG[p.id]?.l5||[]; if(!a.length) return `<span class="pk-spark"></span>`; const mx=Math.max(1,...a);
    return `<span class="pk-spark" title="Son ${a.length} maç: ${a.join(", ")}">${a.map(v=>`<i style="height:${Math.max(8,v/mx*100)}%"></i>`).join("")}</span>`; };
  const row=p=>{ const v=val(p,PK.sort), lab=SORTS.find(s=>s[0]===PK.sort)[2], l=LOG[p.id];
    const vtxt = v==null ? "–" : PK.sort==="min" ? Math.round(v) : v.toFixed(1);
    const extra = PK.sort==="vs" && l?.vn ? ` (${l.vn} maç)` : "";
    return `<button class="plr bpk" data-id="${p.id}" data-name="${esc(p.name)}" data-team="${p.team}" aria-pressed="${p.id===cur}">
      <img src="${p.img}" alt="" loading="lazy"><span class="pi"><b>${esc(p.name)}</b><small>${escA(p.team)} · ${p.pos||"–"} · ${mode==="game"?"":"rakip "}${opp[p.team]?escA(opp[p.team]):""}</small><span class="pk-tags">${tags(p)}</span></span>
      ${spark(p)}<span class="ppg">${vtxt}<small>${lab}${extra}</small></span></button>`; };
  const paint=()=>{ const box=$("#plList"); if(!box) return;
    let a=list.filter(p=>(!tf || p.team===tf) && (!q || slug(p.name).includes(q)) && !(PK.hideOut && S.inj?.[p.id]?.o));
    a=a.slice().sort((x,y)=>(val(y,PK.sort)??-1)-(val(x,PK.sort)??-1) || (y.ppg??-1)-(x.ppg??-1) || x.name.localeCompare(y.name));
    const hidden=list.filter(p=>S.inj?.[p.id]?.o && (!tf||p.team===tf)).length;
    box.innerHTML = (a.length ? a.map(row).join("") : `<p class="muted">Bu filtreyle oyuncu yok.</p>`)
      + (PK.hideOut && hidden ? `<button class="linkish pk-more" data-pkout="1" type="button">Oynamayacak ${hidden} oyuncuyu da göster</button>` : "");
    const n=$("#pkNote"); if(n) n.textContent = loading ? "Son maç verileri yükleniyor…" : PK.sort==="vs" ? "Bu sezon bu rakibe karşı attığı sayı ortalaması. Hiç karşılaşmadıysa en altta." : "Çubuklar son 5 maçta attığı sayılar, en sağdaki son maç.";
  };
  const teamsChips = mode==="game" ? `<div class="chips" id="tmF"><button class="chip" data-v="" aria-pressed="true">Hepsi</button><button class="chip" data-v="${g.away.abbr}" aria-pressed="false">${esc(g.away.name)}</button><button class="chip" data-v="${g.home.abbr}" aria-pressed="false">${esc(g.home.name)}</button></div>` : "";
  $("#shBody").innerHTML = `<h3 id="shTitle">${title}</h3><p class="muted" style="margin:-4px 0 8px;font-size:13px">${sub}</p>
    <div class="seg2 pk-sort" id="pkSort">${SORTS.map(s=>`<button data-pks="${s[0]}" aria-pressed="${s[0]===PK.sort}">${s[1]}</button>`).join("")}</div>
    ${teamsChips}<input class="search" id="plSearch" placeholder="Oyuncu ara" autocomplete="off"><small class="muted pk-note" id="pkNote"></small>
    <div id="plList">${list.length?"":'<p class="muted">Kadro alınamadı.</p>'}</div>`;
  if(!list.length) return ready();
  paint();
  $("#plSearch").oninput=()=>{ q=slug($("#plSearch").value); paint(); };
  $("#pkSort").onclick=e=>{ const b=e.target.closest("[data-pks]"); if(!b) return; PK.sort=b.dataset.pks; $$("#pkSort [data-pks]").forEach(x=>x.setAttribute("aria-pressed", x===b)); paint(); };
  $("#tmF")?.addEventListener("click", e=>{ const c=e.target.closest(".chip"); if(!c) return; tf=c.dataset.v; $$("#tmF .chip").forEach(x=>x.setAttribute("aria-pressed", x===c)); paint(); });
  $("#plList").addEventListener("click", e=>{ if(e.target.closest("[data-pkout]")){ e.stopPropagation(); PK.hideOut=false; paint(); } }, true);
  ready();
  // Son maç kayıtları: oynayacak oyuncular, ortalamaya göre ilk 30 (maç) / 45 (gece); 30 dk önbellek
  const want=list.filter(p=>!S.inj?.[p.id]?.o).slice(0, mode==="game"?30:45);
  let n=0; await Promise.allSettled(want.map(async p=>{ try{ LOG[p.id]=pkLog(await gamelogOf(p.id), opp[p.team], gidOf[p.team]); }catch(e){} if(++n%10===0) paint(); }));
  loading=false; paint();
}

/* ====================================================== beta: sohbet (1.40.0) */
// Mesajın altındaki düğmeler (tepki, yanıtla, düzenle, sil) mesaja dokununca açılır; liste yenilense de açık kalır.
BETA.chOpen=null;
$("#chList").addEventListener("click", e=>{
  if(!BETA.on || S.chMode==="dms" || S.chMode==="pick") return;
  if(e.target.closest("button,a,.ch-pick")) return;
  const m=e.target.closest(".ch-msg"); if(!m) return;
  BETA.chOpen = BETA.chOpen===m.dataset.id ? null : m.dataset.id;
  $$("#chList .ch-msg").forEach(x=>x.classList.toggle("open", x.dataset.id===BETA.chOpen));
});
new MutationObserver(()=>{ if(!BETA.on || !BETA.chOpen) return; const el=$(`#chList .ch-msg[data-id="${CSS.escape(BETA.chOpen)}"]`); if(el && !el.classList.contains("open")) el.classList.add("open"); }).observe($("#chList"), {childList:true});

/* ====================================================== beta: rozetler (1.40.1) */
// Kazanmaya en yakın rozetler, kategori süzgeci ve dokununca açılan rozet ayrıntısı
function betaBzLevels(u, fam){ return badgesOf(u).filter(b=>b.fam===fam); }
function betaNearBadges(u){
  const out=[];
  for(const [id,cat,fico,name] of BFAM){ const lv=betaBzLevels(u,id); if(!lv.length) continue;
    const have=lv.filter(b=>b.n), next=lv.find(b=>!b.n); if(!next) continue;
    const v=lv[0].val||0, prev=have.length?have[have.length-1].t:0, span=(next.t-prev)||1, pct=Math.max(0,Math.min(99,(v-prev)/span*100));
    if(v<=0 || pct<=0) continue; out.push({id, fico, name, next, v, pct, left:next.t-v}); }
  out.sort((a,b)=>b.pct-a.pct || a.left-b.left);
  const top=out.slice(0,5); if(!top.length) return "";
  return `<div class="b-lb"><span>${u===S.uid?"KAZANMANA AZ KALANLAR":"KAZANMASINA AZ KALANLAR"}</span><span>en yakın ${top.length} rozet</span></div>
    <div class="b-gr">${top.map(x=>`<button type="button" class="b-row bz-near" data-bfam="${x.id}"><span class="bl-ic">${x.fico}</span><span class="bl-m"><b>${esc(x.next.name||x.name)}</b><small>${esc(x.next.desc||"")}</small><span class="bd-bar"><i style="width:${x.pct}%"></i></span></span><span class="bl-r"><b class="tnum">${x.v}/${x.next.t}</b><small>${x.left} kaldı</small></span></button>`).join("")}</div>`;
}
function betaBzTag(){
  const box=$("#bzAll"); if(!box) return; let cat=null; const cats=BCATS.filter(([c])=>BFAM.some(f=>f[1]===c)).map(x=>x[0]); let i=-1;
  for(const el of box.children){ if(el.dataset.btop) continue; if(el.classList.contains("sec-title")){ i++; cat=cats[i]; } if(cat) el.dataset.bzc=cat; }
}
function betaBzFilter(){ const c=BETA.bzCat||"";
  $$("#bzAll>[data-bzc]").forEach(el=>el.classList.toggle("hide", !!c && el.dataset.bzc!==c));
  $$("#bzAll>[data-btop] [data-cat]").forEach(el=>el.classList.toggle("hide", !!c && el.dataset.cat!==c));
  $$("#bzAll>.bfams[data-btop]").forEach(g=>g.classList.toggle("hide", !g.querySelector("[data-cat]:not(.hide)"))); }
function betaBzDetail(fam){
  const u=BETA.bzU||S.uid, f=BFAM.find(x=>x[0]===fam); if(!f) return; const lv=betaBzLevels(u,fam); if(!lv.length) return;
  const own={}; for(const x of S.order) for(const b of badgesOf(x)) if(b.n) own[b.id]=(own[b.id]||0)+1;
  const v=lv[0].val||0, cat=BCATS.find(c=>c[0]===f[1]);
  openSheet(`<div class="bz-d"><span class="bz-ic">${f[2]}</span><h3 id="shTitle">${esc(f[3])}</h3><p class="muted">${cat?`${cat[1]} ${esc(cat[2])} · `:""}${lv.length>1?`${lv.length} seviye`:"tek seviye"}${lv[0].val!=null?` · ${u===S.uid?"sende":esc(pname(u))+" için"} şu an ${v}`:""}</p></div>
    <div class="b-gr">${lv.map((b,i)=>`<div class="b-row bz-lv ${b.n?"on":""}"><span class="bl-ic t-${b.tier}">${b.n?"✓":i+1}</span><span class="bl-m"><b>${esc(b.name)}</b><small>${esc(b.desc||"")}</small>${!b.n&&b.t?`<span class="bd-bar"><i style="width:${Math.min(100,v/b.t*100)}%"></i></span>`:""}</span><span class="bl-r"><b>${b.tier==="o"?"Özel":BTIER[b.tier].n}</b><small>+${BTIER[b.tier].p} puan${own[b.id]?` · ligde ${own[b.id]} kişi`:" · ligde kimsede yok"}</small></span></div>`).join("")}</div>
    <p class="b-note" style="text-align:left;margin-top:10px">Her seviye rozet puanına ayrı eklenir. Rozet puanı ana puandan ayrıdır; Sıralama'daki Rozet sıralamasında görünür.</p>`);
}
document.addEventListener("click", e=>{
  if(!BETA.on) return;
  const c=e.target.closest("[data-bzc]"); if(c && c.closest("#bzCats")){ BETA.bzCat=c.dataset.bzc; $$("#bzCats [data-bzc]").forEach(x=>x.setAttribute("aria-pressed", x===c)); betaBzFilter(); return; }
  const f=e.target.closest("[data-bfam]"); if(f && (f.closest("#brz") )) betaBzDetail(f.dataset.bfam);
});

/* ====================================================== beta: profil istatistik (1.40.1) */
function betaIst(u, st){
  const me=u===S.uid, b=seasonBreakdown()[u]||{}, recs=st.recs;
  const kpi=(l,v,x,warn)=>`<div class="${warn?"warn":""}"><small>${l}</small><b>${v}</b>${x?`<i>${x}</i>`:""}</div>`;
  let h=`<div class="b-lb"><span>İSABET</span><span>${st.n} biten maç</span></div>
    <div class="b-bx">${kpi("Kazanan",pctTxt(st.w,st.n),`${st.w}/${st.n}`)}${kpi("Fark",pctTxt(st.m,st.w),`${st.m}/${st.w} · kazananı bildiğinde`)}${kpi("Skorer",pctTxt(st.s,st.n),`${st.s}/${st.n}`)}</div>
    <div class="b-bx">${kpi("Banko",`${st.cOk}/${st.c}`,st.c?pctTxt(st.cOk,st.c):"henüz yok")}${kpi("Günün oyuncusu",`${b.dp||0}`,"puan")}${kpi("Gecenin sorusu",`${b.q||0}`,"puan")}</div>`;
  const src=[["Kazanan (banko ve sürpriz dahil)",b.w],["Fark",b.m],["En skorer",b.s],["Günün oyuncusu",b.dp],["Gecenin sorusu",b.q],["Seri bonusu",b.sr],["Ek puanlar",b.bon],["Uzun vade",b.lt],["Haftalık ve aylık ödüller",(b.aw||0)+(b.wa||0)]].filter(([,v])=>v);
  if(src.length){ const mx=Math.max(...src.map(([,v])=>Math.abs(v)),1);
    h+=`<div class="b-lb"><span>PUANLARIN NEREDEN GELİYOR</span><span>toplam ${b.pts??st.tot}</span></div><div class="b-gr bi-src">${src.map(([l,v])=>`<div><span><span>${l}</span><b class="tnum">${v}</b></span><i><em class="${v<0?"neg":""}" style="width:${Math.abs(v)/mx*100}%"></em></i></div>`).join("")}</div>`; }
  const tm={}; for(const x of recs) for(const t of [x.home.abbr,x.away.abbr]){ tm[t] ||= {n:0,ok:0}; tm[t].n++; if(x.r.w>0) tm[t].ok++; }
  const tl=Object.entries(tm).sort((a,c)=>c[1].n-a[1].n || c[1].ok/c[1].n-a[1].ok/a[1].n).slice(0,15);
  if(tl.length) h+=`<div class="b-lb"><span>TAKIM KARNESİ</span><span>o takımın maçlarında kazananı bilme</span></div><div class="b-gr bi-tk">${tl.sort((a,c)=>c[1].ok/c[1].n-a[1].ok/a[1].n).map(([k,v])=>{ const p=Math.round(v.ok/v.n*100);
    return `<button type="button" data-tp="${k}" class="${p>=50?"ok":"no"}"><img class="b-logo" src="${LOGO_SMALL(k)}" alt="" width="24" height="24"><b class="tnum">%${p}</b><small>${v.ok}/${v.n}</small></button>`; }).join("")}</div>`;
  const mine={}; for(const x of recs) if(x.r.pick?.w && x.winner) mine[x.gid]=x;
  const riv=S.order.filter(v=>v!==u && S.players[v]).map(v=>{ let a=0,c=0,n=0; const tc={};
    for(const x of userRecs(v)){ const m=mine[x.gid]; if(!m || !x.r.pick?.w || x.r.pick.w===m.r.pick.w) continue; n++; if(m.r.pick.w===m.winner) a++; else if(x.r.pick.w===m.winner) c++; for(const t of [m.home.abbr,m.away.abbr]) tc[t]=(tc[t]||0)+1; }
    const topT=Object.entries(tc).sort((p,q)=>q[1]-p[1])[0]; return {v,a,c,n,topT}; }).filter(x=>x.n).sort((p,q)=>q.n-p.n).slice(0,6);
  if(riv.length) h+=`<div class="b-lb"><span>RAKİP ANALİZİ</span><span>farklı seçtiğiniz maçlarda kim haklı çıktı</span></div><div class="b-gr">${riv.map(x=>`<button type="button" class="b-row bi-rv" data-bpu="${x.v}" data-bput="ist">${avatar(x.v,"sm")}<span class="bl-m"><b style="color:${col(x.v)}">${esc(S.players[x.v]?.club||pname(x.v))}${S.players[u]?.rival===x.v?` <small class="amb">rakip</small>`:""}</b><small>${x.n} maçta farklı seçtiniz${x.topT?` · en çok ${esc(TEAM_NICK[x.topT[0]]||escA(x.topT[0]))} maçlarında`:""}</small></span><span class="bl-r"><b class="tnum ${x.a>x.c?"ok":x.a<x.c?"no":""}">${x.a}–${x.c}</b><small>${me?"sen – o":"bu – o"}</small></span></button>`).join("")}</div>`;
  return h;
}

/* ====================================================== beta: yenilikler (1.40.1) */
// Oyunculara görünen değişiklik içermeyen sessiz sürümler tek satırda toplanır
function betaNews(all, since=null){
  const nw = since ? CHANGELOG.filter(c=>!c.quiet && verNum(c.v)>verNum(since)) : [];
  const list = all ? CHANGELOG : nw.length ? nw : CHANGELOG.filter(c=>!c.quiet).slice(0,1);
  let h="", q=[];
  const flush=()=>{ if(!q.length) return; h+=`<div class="bn-q">${q.length===1?`Sürüm ${q[0].v}`:`Sürüm ${q[q.length-1].v} – ${q[0].v}`} · küçük hazırlık ve düzeltmeler</div>`; q=[]; };
  for(const c of list){ if(c.quiet && c.items.length===1 && /Yönetici denemesi|yalnızca yönetici/i.test(c.items[0])){ q.push(c); continue; } flush();
    h+=`<div class="b-gr bn-c"><div class="bn-h"><b>Sürüm ${esc(c.v)}</b><small>${esc(c.d)}</small></div><ul>${c.items.map(x=>`<li>${esc(x)}</li>`).join("")}</ul></div>`; }
  flush();
  openSheet(`<h3 id="shTitle">Yenilikler</h3><p class="muted" style="margin-top:-4px">Sitede neler değişti, en yenisi üstte.</p><div class="bn">${h}</div>
    ${all?"":`<button class="linkish" id="newsAll" type="button">Önceki sürümler</button>`}<button class="btn-primary" id="newsOk" type="button" style="margin-top:12px;width:100%">Tamam</button>`);
  $("#newsOk").onclick=()=>closeSheet(); $("#newsAll")?.addEventListener("click", ()=>openNews(true));
}

/* ====================================================== sürüm takibi (1.40.4) */
// Sayfa açık kaldıkça (telefonda arka planda bekleyen sekme ya da ana ekran uygulaması) yeni sürüm gelince kendiliğinden yenilenir.
// Açık pencere, sohbet, tahmin destesi ya da yazı yazılan bir kutu varken beklenir; kullanıcının işi yarıda kesilmez.
(()=>{ let busyWait=0;
  const busy = () => !$("#sheet").classList.contains("hide") || S.chatOpen || BETA.deck || BETA.plus || /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName||"");
  async function check(){
    if(document.hidden) return;
    let j; try{ j=await (await fetch("version.json?t="+Date.now(), {cache:"no-store"})).json(); }catch(e){ return; }
    if(!j?.v || j.v===VERSION) return;
    if(busy()){ if(++busyWait < 20){ setTimeout(check, 30e3); } return; }
    busyWait=0; window.ntUpdate?.(j.v);
  }
  setInterval(check, 3*60e3);
  document.addEventListener("visibilitychange", ()=>{ if(!document.hidden) check(); });
})();

/* ====================================================== 20 dakika sonra ana sayfa (1.40.6) */
// Siteye 20 dakika içinde geri dönülürse kalınan yer açılır; daha uzun aradan sonra hep Bu gece (eski görünümde Tahmin) açılır.
const IDLE_MS = 20*60e3;
const markIdleSeen = () => { if(S.uid) lsSet("lastSeen", String(Date.now())); };
function idleHome(boot){
  const last=+(lsGet("lastSeen")||0); markIdleSeen();
  if(!last || Date.now()-last < IDLE_MS) return false;
  const home = BETA.on ? "#bugece" : "#tahmin";
  if(location.hash===home) return false;
  if(boot){ history.replaceState(null, "", location.pathname+location.search+home); return true; }
  // arka planda bekleyen sekmeye dönüldüyse: açık pencere, sohbet ya da tahmin destesi yoksa ana sayfaya geç
  if(!$("#sheet").classList.contains("hide") || S.chatOpen || BETA.deck || BETA.plus) return false;
  location.hash = home; scrollTo(0,0); return true;
}
setInterval(()=>{ if(!document.hidden) markIdleSeen(); }, 60e3);
document.addEventListener("visibilitychange", ()=>{ if(document.hidden) markIdleSeen(); else if(S.uid) idleHome(false); });
addEventListener("pagehide", markIdleSeen);

/* ====================================================== beta: LetterBasket beğeni, yorum, favori 4 maç (1.40.7) */
// lbk/{log}_{uid}: beğeni · lbm/{id}: {uid, lid, t ≤200, at} yorum · lbx/{uid}.fav: profilde görünen en sevilen 4 maç
BETA.lbs = {k:{}, m:{}, at:0};
async function lbsLoad(force=false){
  if(!force && Date.now()-BETA.lbs.at<60e3) return;
  try{ const [a,b]=await Promise.all([getDocs(collection(S.db,"lbk")), getDocs(collection(S.db,"lbm"))]); const k={}, m={};
    a.forEach(x=>{ const d=x.data(); (k[d.lid] ||= []).push(d.uid); });
    b.forEach(x=>{ const d=x.data(); (m[d.lid] ||= []).push({id:x.id, ...d}); });
    for(const l of Object.values(m)) l.sort((p,q)=>(p.at?.seconds||0)-(q.at?.seconds||0));
    BETA.lbs={k, m, at:Date.now()}; }catch(e){ BETA.lbs.at=Date.now(); }
}
function lbSocial(x){
  const lid=x.gid+"_"+x.uid, ks=BETA.lbs.k[lid]||[], ms=BETA.lbs.m[lid]||[], liked=ks.includes(S.uid), own=x.uid===S.uid, open=BETA.lbmOpen===lid;
  const who=ks.map(u=>pname(u)).join(", ");
  return `<div class="lbs"><button type="button" class="lbs-b ${liked?"on":""}" data-lbk="${lid}" ${own?"disabled":""} title="${esc(who)}" aria-pressed="${liked}">${liked?"♥":"♡"} <b>${ks.length||""}</b>${own?(ks.length?" beğeni":""):(liked?" Beğendin":" Beğen")}</button>
    <button type="button" class="lbs-b" data-lbmo="${lid}" aria-expanded="${open}">💬 <b>${ms.length||""}</b> ${ms.length?"yorum":"Yorum yaz"}</button></div>
    ${open?`<div class="lbcm">${ms.map(c=>`<div class="lbcm-r">${avatar(c.uid,"sm")}<span><b style="color:${col(c.uid)}">${esc(pname(c.uid))}</b> ${esc(c.t)}</span>${c.uid===S.uid||S.isAdmin?`<button type="button" class="ch-act" data-lbmdel="${c.id}">Sil</button>`:""}</div>`).join("")}
      <div class="lbcm-in"><input id="lbmIn" maxlength="200" placeholder="Yorumun (en fazla 200 karakter)" autocomplete="off"><button type="button" class="btn primary-ish" data-lbmsend="${lid}">Gönder</button></div><small class="err" id="lbmErr"></small></div>`:""}`;
}
function lbFavHTML(u, G){
  const fav=(BETA.lbx.all[u]?.fav||[]).filter(g=>G[g]), me=u===S.uid; if(!me && !fav.length) return "";
  const slot=gid=>{ const g=G[gid]; return `<button type="button" class="lbfv" data-lbg="${gid}" style="--ca:${tcol(g.a)};--ch:${tcol(g.h)}">${bLogo({abbr:g.a, logo:lbLogo(g,"a")},26)}<b class="tnum">${g.sa??""}–${g.sh??""}</b>${bLogo({abbr:g.h, logo:lbLogo(g,"h")},26)}<small>${esc(dayNice(g.day,{day:"numeric",month:"short"}))}</small></button>`; };
  const empty=me?Array.from({length:4-fav.length},()=>`<button type="button" class="lbfv empty" data-lbfavpick>＋<small>Maç seç</small></button>`).join(""):"";
  return `<div class="b-lb"><span>${me?"FAVORİ 4 MAÇIN":"FAVORİ 4 MAÇI"}</span><span>${me?"profilinde görünür":"LetterBasket"}</span></div><div class="lbfvs">${fav.map(slot).join("")}${empty}</div>`;
}
function lbFavPick(){
  const G=lbGames(), mine=Object.values(BETA.lb.all).filter(x=>x.uid===S.uid && G[x.gid]).sort((a,b)=>b.r-a.r), fav=lbxMe().fav||[];
  openSheet(`<div class="lbf"><h3 id="shTitle">Favori maç seç</h3><p class="muted" style="margin-top:-4px">Logladığın maçlardan en fazla 4 tane. Profilinde görünür.</p>
    ${mine.length?`<div class="b-gr">${mine.map(x=>`<button class="b-row" type="button" data-lbfav="${x.gid}"><span class="teams">${lbGameLine(G[x.gid])}<small class="muted">${esc(dayNice(x.day,{day:"numeric",month:"short"}))}</small></span><span class="right">${lbBalls(x.r,14)}<b class="amb">${fav.includes(x.gid)?"★ Seçili":"Ekle ›"}</b></span></button>`).join("")}</div>`:`<div class="b-gr bq-note">Önce bir maç logla, sonra favorilerine ekleyebilirsin.</div>`}</div>`);
}
async function lbFavToggle(gid){
  await lbxLoad(); const f=[...(lbxMe().fav||[])], i=f.indexOf(gid);
  if(i>=0) f.splice(i,1); else { if(f.length>=4) return toast("En fazla 4 favori maç seçebilirsin; önce birini çıkar."); f.push(gid); }
  if(await lbxSave({fav:f})){ toast(i>=0?"Favorilerinden çıkarıldı":"Favori 4 maçına eklendi"); closeSheet(); if(S.tab==="lb") betaLb(); }
}
async function lbRefreshSocial(){ await lbsLoad(true); if(BETA.lbGameOpen && !$("#sheet").classList.contains("hide") && $("#sheet .lbf .lbgl.big")) betaLbGame(BETA.lbGameOpen); else if(S.tab==="lb") betaLb(); }
document.addEventListener("click", async e=>{
  if(!BETA.on) return;
  const k=e.target.closest("[data-lbk]"); if(k){ if(k.disabled) return; const lid=k.dataset.lbk, ref=doc(S.db,"lbk",lid+"_"+S.uid), on=(BETA.lbs.k[lid]||[]).includes(S.uid);
    try{ if(on) await deleteDoc(ref); else await setDoc(ref,{uid:S.uid, lid, at:serverTimestamp()}); }catch(x){ return toast("Kaydedilemedi."); } return lbRefreshSocial(); }
  const mo=e.target.closest("[data-lbmo]"); if(mo){ BETA.lbmOpen = BETA.lbmOpen===mo.dataset.lbmo ? null : mo.dataset.lbmo; await lbRefreshSocial(); setTimeout(()=>$("#lbmIn")?.focus(),50); return; }
  const sd=e.target.closest("[data-lbmsend]"); if(sd){ const t=($("#lbmIn")?.value||"").trim().replace(/\s+/g," ");
    if(!t) return; if(t.length>200) return $("#lbmErr").textContent="En fazla 200 karakter.";
    if(chatProblem(t)) return $("#lbmErr").textContent="Küfür ve hakaret yazılamaz.";
    sd.disabled=true; try{ await setDoc(doc(collection(S.db,"lbm")), {uid:S.uid, lid:sd.dataset.lbmsend, t, at:serverTimestamp()}); }catch(x){ sd.disabled=false; return $("#lbmErr").textContent="Gönderilemedi, tekrar dene."; }
    return lbRefreshSocial(); }
  const md=e.target.closest("[data-lbmdel]"); if(md){ try{ await deleteDoc(doc(S.db,"lbm",md.dataset.lbmdel)); }catch(x){ return toast("Silinemedi."); } return lbRefreshSocial(); }
  if(e.target.closest("[data-lbfavpick]")) return lbFavPick();
  if(e.target.closest("[data-lbfavgo]")){ BETA.lbSeg="gunluk"; BETA.lbKey=""; location.hash="#lb"; return; }
  const fv=e.target.closest("[data-lbfav]"); if(fv) return lbFavToggle(fv.dataset.lbfav);
});
document.addEventListener("keydown", e=>{ if(e.key==="Enter" && e.target.id==="lbmIn"){ e.preventDefault(); $("[data-lbmsend]")?.click(); } });

/* ====================================================== sakatların dakikası (1.40.9) */
// Sakat listelerinde oyuncunun bu sezonki maç başına dakikası ve son maçında kaç dakika oynadığı (ESPN maç kaydı, 30 dk önbellek)
async function fillInjMin(el){
  el.dataset.done="1"; const id=el.dataset.injmn;
  try{ const gl=await gamelogOf(id); const nm=gl.names||[], im=nm.indexOf("minutes"), ip=nm.indexOf("points");
    const st=curSeasonOf(gl);
    const evs=(st?.categories||[]).flatMap(c=>c.events||[]); if(!evs.length || im<0){ if(el.dataset.injfull) el.textContent="Bu sezon henüz oynamadı"; return; }
    const mins=evs.map(e=>+e.stats?.[im]||0), avg=mins.reduce((a,b)=>a+b,0)/mins.length, last=mins[0];
    const f1=v=>v.toFixed(1).replace(".",",");
    // son maçın tarihi ve kaç gün önce olduğu (1.56.3)
    const gd=gl.events?.[evs[0].eventId]?.gameDate, ld=gd?usDay(gd):null;
    const ago = ld && S.today ? Math.max(0, Math.round((Date.UTC(+S.today.slice(0,4),+S.today.slice(4,6)-1,+S.today.slice(6,8)) - Date.UTC(+ld.slice(0,4),+ld.slice(4,6)-1,+ld.slice(6,8)))/864e5)) : null;
    const lastTxt = ago==null ? `son maçında ${last} dk` : `son maçı <b class="inj-ago">${ago===0?"bugün":ago===1?"dün":ago+" gün önce"}</b> (${esc(dayNice(ld,{day:"numeric",month:"short"}))}, ${last} dk)`;
    if(el.dataset.injfull){ const pts=evs.map(e=>+e.stats?.[ip]||0), pa=pts.reduce((a,b)=>a+b,0)/pts.length;
      el.innerHTML=`<b>${f1(pa)}</b> sayı · <b>${f1(avg)}</b> dk · ${lastTxt} <span class="muted">(${evs.length} maç)</span>`; }
    else el.innerHTML=` · <b>${f1(avg)}</b> dk · ${lastTxt}`;
  }catch(e){}
}
new MutationObserver(ms=>{ for(const m of ms) for(const a of m.addedNodes){ if(a.nodeType!==1) continue;
  const els = a.matches?.("[data-injmn]") ? [a] : a.querySelectorAll ? a.querySelectorAll("[data-injmn]:not([data-done])") : [];
  for(const el of els) if(!el.dataset.done) fillInjMin(el); } }).observe(document.body, {childList:true, subtree:true});

// 1.41.2: ESPN maç kaydında bu sezon yoksa geçen sezonu verir; yalnızca içinde bulunulan sezonun (ör. 2026-27) normal sezonu alınır
function curSeasonOf(gl){ const y=+S.today.slice(0,4), m=+S.today.slice(4,6), sy=m>=8?y:y-1, lab=`${sy}-${String((sy+1)%100).padStart(2,"0")}`;
  return (gl?.seasonTypes||[]).find(t=>/regular/i.test(t.displayName||"") && (t.displayName||"").includes(lab)) || null; }

/* ====================================================== takas makinesi (1.42.0) */
// ESPN Trade Machine benzeri: 2 ya da 3 takım, kadrodan oyuncu seç, 2026-27 maaş kurallarına göre geçerli mi bak.
// Maaşlar ESPN kadro verisinden (contract.salary, gelen/giden takas değeri: takas primi dahil). Ölü maaş ve nakit hesaba girmez.
const TR_CAP = {cap:164.961e6, tax:200.428e6, a1:209.015e6, a2:221.686e6, t1:9.1e6, t2:35.2e6};
BETA.tr = {teams:[], sel:{}, ros:{}};   // sel: {oyuncuId: hedef takım}
const trM = v => (v/1e6).toFixed(1).replace(".",",")+" M$";
// 1.42.5: ESPN kadrosunda yeni imzalananların maaşı boş, toplamda ölü maaş yok. Günlük Basketball-Reference özeti (data/payroll.json) ile tamamlanır
let TR_PAY=null;
async function trPayroll(){ if(!TR_PAY) TR_PAY=await getJSON("data/payroll.json").catch(()=>({t:{}})); return TR_PAY; }
const trNorm = n => String(n||"").normalize("NFKD").replace(/[\u0300-\u036f]/g,"").toLowerCase().replace(/\b(jr|sr|ii|iii|iv)\b\.?/g,"").replace(/[^a-z]/g,"");
async function trRoster(a){
  if(BETA.tr.ros[a]) return BETA.tr.ros[a];
  await allPlayers().catch(()=>{}); const t=ALLP?.teams.find(x=>x.a===a); if(!t) return [];
  const [d,PR]=await Promise.all([espn(`/teams/${t.id}/roster`), trPayroll()]); const P=PR?.t?.[a];
  const list=(d.athletes||[]).map(x=>{ const c=x.contract||{}; let sal=+c.salary||0, src="espn";
    const br=P?.p?.[trNorm(x.displayName)]; if(br && (!sal || Math.abs(br-sal)>5e4)){ sal=br; src="br"; }
    const inV=src==="br"?sal:(+c.incomingTradeValue||sal), outV=src==="br"?sal:(+c.outgoingTradeValue||sal);
    return {id:String(x.id), n:x.displayName, pos:x.position?.abbreviation||"", t:a, sal, inV, outV, yrs:+c.yearsRemaining||0, opt:+c.optionType||0, two:!sal, inj:(x.injuries||[])[0]?.status||""}; })
    .sort((p,q)=>q.sal-p.sal);
  const rs=list.reduce((s,p)=>s+p.sal,0);
  BETA.tr.tot ||= {}; BETA.tr.tot[a] = P?.tot && P.tot>rs*0.8 ? Math.max(P.tot, rs) : rs;   // kadroda görünmeyen ölü maaş / bırakılanlar toplama girer
  return BETA.tr.ros[a]=list;
}
function trStatus(pay){ return pay<=TR_CAP.cap?["Cap altı","ok"]:pay<TR_CAP.tax?["Vergi sınırının altı",""]:pay<TR_CAP.a1?["Lüks vergide","warn"]:pay<TR_CAP.a2?["1. apron üstünde","warn"]:["2. apron üstünde","bad"]; }
function trCheck(){
  const T=BETA.tr, out={};
  for(const a of T.teams){ const R=T.ros[a]||[], rsum=R.reduce((s,p)=>s+p.sal,0), pay=T.tot?.[a]||rsum, other=Math.max(0,pay-rsum);
    const go=R.filter(p=>T.sel[p.id]), come=T.teams.filter(b=>b!==a).flatMap(b=>(T.ros[b]||[]).filter(p=>T.sel[p.id]===a));
    const outS=go.reduce((s,p)=>s+p.outV,0), inS=come.reduce((s,p)=>s+p.inV,0), after=pay-go.reduce((s,p)=>s+p.sal,0)+come.reduce((s,p)=>s+p.sal,0);
    const nStd=R.filter(p=>!p.two).length-go.filter(p=>!p.two).length+come.filter(p=>!p.two).length;
    let ok=true, why="", max=null;
    if(!go.length && !come.length){ ok=false; why="Henüz takasa katılmadı: bu takımdan bir oyuncu gönder ya da bu takıma oyuncu yolla"; }
    else if(after<=TR_CAP.cap+1e5){ why="Takastan sonra cap altında kalıyor; maaş eşleşmesi gerekmez"; }
    else if(after>=TR_CAP.a2){ max=outS; if(go.length>1 && come.length) { ok=false; why="Takastan sonra 2. apronu aşıyor: bu durumda birden çok oyuncunun maaşı birleştirilemez, her oyuncu en fazla kendi maaşı kadar getirir"; } else if(inS>outS){ ok=false; why=outS?`Takastan sonra 2. apronu aşıyor: gelen maaş gidenden fazla olamaz (en fazla ${trM(outS)}, şu an ${trM(inS)})`:`Takastan sonra 2. apronu aşıyor: karşılığında en az ${trM(inS)} maaş göndermesi gerekir`; } else why="2. apron üstünde ama gelen maaş gidenden fazla değil"; }
    else if(after>=TR_CAP.a1){ max=outS; if(inS>outS){ ok=false; why=outS?`Takastan sonra 1. apronu aşıyor: gelen maaş gidenden fazla olamaz (en fazla ${trM(outS)}, şu an ${trM(inS)})`:`Takastan sonra 1. apronu aşıyor: karşılığında en az ${trM(inS)} maaş göndermesi gerekir`; } else why="1. apron üstünde ama gelen maaş gidenden fazla değil"; }
    else { const room=Math.max(0, TR_CAP.cap-pay); max=Math.max(outS<=TR_CAP.t1?outS*2+2.5e5:outS<=TR_CAP.t2?outS+TR_CAP.t1:outS*1.25+2.5e5, room+outS+1e5);
      if(inS>max){ ok=false; why=`Gelen maaş en fazla ${trM(max)} olabilir (şu an ${trM(inS)})`; } else why=`Gelen maaş sınırın içinde (en fazla ${trM(max)})`; }
    // ESPN kadrosunda bazı oyuncuların sözleşmesi görünmüyor; sayı yalnızca takas kadroyu büyütüp 15'i aşıyorsa uyarır
    const net=come.filter(p=>!p.two).length-go.filter(p=>!p.two).length, roster = net>0 && nStd>15 ? `Takastan sonra ${nStd} oyuncu olur: önce birini bırakması gerekir` : "";
    out[a]={pay, other, after, outS, inS, ok, why, max, go, come, roster};
  }
  const parts=T.teams.filter(a=>out[a].go.length||out[a].come.length);
  const any=Object.keys(T.sel).length>0, valid=any && T.teams.every(a=>out[a].ok) && parts.length===T.teams.length;
  return {out, valid, any};
}
async function betaTrade(){
  // 1.42.3: Fanspo / ESPN düzeni. Üstte takım sekmeleri ve karar; tek takım görünümü: maaş çubuğu, gelen-giden, kadro. Oyuncuya dokun: gönder / geri al
  const box=$("#btr"); if(!box) return; const T=BETA.tr;
  T.slots ||= []; T.teams=T.slots.filter(Boolean); if(T.view==null || T.view>=T.teams.length) T.view=0;
  await allPlayers().catch(()=>{});
  const nm=a=>ALLP?.teams.find(t=>t.a===a)?.n||a, short=a=>nm(a).split(" ").slice(-1)[0];
  const grid=(title, sub, excl)=>{ const teams=(ALLP?.teams||[]).filter(t=>!excl.includes(t.a)), conf=c=>teams.filter(t=>confOf(t.a)===c).sort((a,b)=>a.n.localeCompare(b.n,"tr"));
    return `<div class="tr-step"><b>${title}</b><small>${sub}</small></div>${[["E","DOĞU"],["W","BATI"]].map(([c,l])=>`<div class="b-lb"><span>${l}</span><span></span></div><div class="tr-tg">${conf(c).map(t=>`<button type="button" data-trt="${t.a}"><img src="${LOGO_SMALL(t.a)}" alt="" width="34" height="34"><b>${esc(t.n.split(" ").slice(-1)[0])}</b></button>`).join("")}</div>`).join("")}`; };
  if(T.teams.length<2 && !T.adding){
    box.innerHTML=`<div class="b-wrap">${T.teams.length?`<div class="tr-tabs">${T.teams.map((a,i)=>`<span class="tr-tab on">${bLogo({abbr:a},22)}<b>${escA(a)}</b><button type="button" data-trdrop="${i}" aria-label="Çıkar">${bic("x",12,2.6)}</button></span>`).join("")}<span class="tr-tab next"><i>2</i><b>Takas ortağı</b></span></div>`:`<div class="tr-tabs"><span class="tr-tab next on"><i>1</i><b>Takımın</b></span><span class="tr-tab next"><i>2</i><b>Takas ortağı</b></span></div>`}
      ${T.teams.length?grid("Takas ortağını seç","Oyuncu göndereceğin ya da alacağın takım.",T.teams):grid("Takımını seç","Hangi takımın yöneticisisin? Sonra takas ortağını seçeceksin.",[])}</div>`;
    return;
  }
  if(T.adding){ box.innerHTML=`<div class="b-wrap"><div class="tr-tabs">${T.teams.map(a=>`<span class="tr-tab on">${bLogo({abbr:a},22)}<b>${escA(a)}</b></span>`).join("")}<span class="tr-tab next on"><i>3</i><b>Üçüncü takım</b></span></div>${grid("Üçüncü takımı seç","Üç takımlı takasta her oyuncunun hangi takıma gideceğini sen seçersin.",T.teams)}<button type="button" class="btn b-wide" data-trcancel>Vazgeç</button></div>`; return; }
  const need=T.teams.filter(a=>!T.ros[a]); if(need.length){ box.innerHTML=`<div class="b-wrap">${skeletonCards(2)}</div>`; await Promise.all(need.map(a=>trRoster(a).catch(()=>[]))); }
  const C=trCheck(), a=T.teams[T.view], o=C.out[a], R=T.ros[a]||[];
  const pts=id=>{ const p=S.pstats?.[id]; return p?.gp ? (p.pts/p.gp) : null; }, f1=v=>v.toFixed(1).replace(".",",");
  // üst: takım sekmeleri
  const tabs=`<div class="tr-tabs">${T.teams.map((b,i)=>{ const ob=C.out[b]; return `<button type="button" class="tr-tab ${i===T.view?"on":""} ${C.any?(ob.ok?"ok":"bad"):""}" data-trview="${i}">${bLogo({abbr:b},22)}<b>${escA(b)}</b>${C.any?(ob.go.length||ob.come.length?`<i class="d">${ob.ok?"✓":"✗"}</i>`:`<i class="d idle">…</i>`):""}</button>`; }).join("")}${T.teams.length<3?`<button type="button" class="tr-tab add" data-tr3 aria-label="Üçüncü takım ekle">＋</button>`:""}</div>`;
  // karar
  const bad=T.teams.filter(b=>!C.out[b].ok);
  const verdict = !C.any ? `<div class="tr-ban idle">👆 <span><b>Bir oyuncuya dokun</b><small>Dokunduğun oyuncu karşı takıma gider. Karşı takımın sekmesine geçip oradan da oyuncu ekle.</small></span></div>`
    : `<div class="tr-ban ${C.valid?"ok":"bad"}">${C.valid?"✓":"✗"} <span><b>${C.valid?"Takas geçerli":"Takas geçersiz"}</b><small>${C.valid?"2026-27 maaş kurallarına uyuyor.":esc(bad.map(b=>`${short(b)}: ${C.out[b].why}`).join(" · "))}</small></span></div>
    <div class="tr-chips">${T.teams.map(b=>{ const ob=C.out[b]; return `<button type="button" class="tr-chip ${ob.go.length||ob.come.length?(ob.ok?"ok":"bad"):"idle"}" data-trview="${T.teams.indexOf(b)}">${bLogo({abbr:b},18)}<span><b>${trM(ob.inS)} gelir</b><small>${ob.max!=null?`en fazla ${trM(ob.max)}`:ob.go.length||ob.come.length?"eşleşme gerekmez":"henüz katılmadı"}</small></span></button>`; }).join("")}</div>`;
  // maaş çubuğu: 0 – 2. apron + %8
  const mx=TR_CAP.a2*1.08, pc=v=>Math.min(100,v/mx*100);
  const bar=`<div class="tr-bar"><i class="was" style="width:${pc(o.pay)}%"></i><i class="now ${o.after>o.pay?"up":"dn"}" style="left:${pc(Math.min(o.pay,o.after))}%;width:${Math.abs(pc(o.after)-pc(o.pay))}%"></i>${[["cap","Cap"],["tax","Vergi"],["a1","1. apron"],["a2","2. apron"]].map(([k,l])=>`<span class="mk" style="left:${pc(TR_CAP[k])}%"><em>${l}</em></span>`).join("")}</div>`;
  const st=trStatus(o.after);
  const head=`<div class="b-gr tr-hd" style="--tc:${tcol(a)}"><div class="t">${bLogo({abbr:a},38)}<span class="m"><b>${esc(nm(a))}</b><small>Maaş toplamı ${trM(o.pay)}${o.after!==o.pay?` → <b class="${o.after>o.pay?"up":"dn"}">${trM(o.after)}</b>`:""}</small></span><span class="tr-st ${st[1]}">${st[0]}</span></div>${bar}
    ${o.other>=5e5?`<small class="tr-oth">Kadroda görünmeyen ${trM(o.other)} (bırakılan oyuncular, ölü maaş) toplama dahil</small>`:""}<div class="tr-io"><span><small>Gönderir</small><b>${o.go.length} oyuncu · ${trM(o.outS)}</b></span><span><small>Alır</small><b>${o.come.length} oyuncu · ${trM(o.inS)}</b></span></div>
    ${C.any?`<p class="trs-why ${o.ok?"":"err"}">${o.ok?"✓":"✗"} ${esc(o.why)}</p>${o.roster?`<p class="trs-why warn">${esc(o.roster)}</p>`:""}`:""}
    ${T.teams.length>2||T.view>0?`<button type="button" class="linkish" data-trdrop="${T.slots.indexOf(a)}">${esc(short(a))} takastan çıksın</button>`:""}</div>`;
  const row=(p,kind)=>{ const pp=pts(p.id), to=T.sel[p.id];
    return `<button type="button" class="tr-r ${kind}" data-trp2="${p.id}" data-tra="${p.t}" ${p.two&&kind==="own"?"disabled":""}><img class="f" src="${FACE(p.id)}" alt="" loading="lazy">
      <span class="m"><b>${esc(p.n)}</b><small>${kind==="in"?`${escA(p.t)}'den geliyor · `:""}${esc(p.pos)}${pp!=null?` · ${f1(pp)} sayı`:""}${p.inj?` · ${p.inj==="Out"?"Oynamıyor":"Belirsiz"}`:""}</small></span>
      <span class="r">${p.two?`<small>Sözleşme bilgisi yok</small>`:`<b class="tnum">${trM(p.sal)}</b><small>${p.yrs?`${p.yrs} yıl`:"Son yılı"}</small>`}</span>
      ${kind==="out"?`<span class="tag">→ ${esc(escA(to))}</span>`:kind==="in"?`<span class="tag in">Gelen</span>`:""}</button>`; };
  const list=`${o.come.length?`<div class="b-lb"><span>GELENLER</span><span>dokun: geri gönder</span></div><div class="b-gr tr-ros">${o.come.map(p=>row(p,"in")).join("")}</div>`:""}
    <div class="b-lb"><span>KADRO</span><span>dokun: ${T.teams.length>2?"kime gideceğini seç":esc(short(T.teams.find(b=>b!==a)))+"'a gönder"}</span></div>
    <div class="b-gr tr-ros">${R.map(p=>row(p, T.sel[p.id]?"out":"own")).join("")}</div>`;
  box.innerHTML=`<div class="b-wrap">${tabs}${verdict}${head}${list}
    ${C.any?`<button type="button" class="btn b-wide primary-ish" data-trshare>📤 Takası paylaş</button>`:""}
    <div class="b-two"><button type="button" class="btn" data-trreset>Seçimleri temizle</button><button type="button" class="btn" data-trnew>Yeni takas</button></div>
    <details class="b-gr bl-how"><summary>Kurallar nasıl hesaplanıyor?</summary><ul>
      <li>Sınırlar (2026-27): cap ${trM(TR_CAP.cap)}, lüks vergi ${trM(TR_CAP.tax)}, 1. apron ${trM(TR_CAP.a1)}, 2. apron ${trM(TR_CAP.a2)}.</li>
      <li>1. apronun altında kalan takım: 9,1 M$'a kadar gönderiyorsa 2 katı + 250 bin $, 9,1–35,2 M$ arası gönderdiği + 9,1 M$, üstünde %125 + 250 bin $ maaş alabilir.</li>
      <li>Takastan sonra cap altında kalan takım için eşleşme gerekmez. 1. apron üstünde gelen maaş gidenden fazla olamaz; 2. apron üstünde birden çok oyuncunun maaşı birleştirilemez.</li>
      <li>Maaşlar ESPN kadrosundan ve her gün güncellenen Basketball-Reference sözleşme listesinden gelir; takım toplamına bırakılan oyuncuların ölü maaşı dahildir. Nakit, takas istisnaları, draft hakları ve önceki hamlelerden gelen hard cap hesaba girmez.</li></ul></details></div>`;
}
function trSendTo(id, own, to){ const T=BETA.tr, p=(T.ros[own]||[]).find(x=>x.id===id); T.sel[id]=to; betaTrade(); if(p) toast(`${bSur(p.n)} → ${(ALLP?.teams.find(t=>t.a===to)?.n||to).split(" ").slice(-1)[0]}`); }
document.addEventListener("click", async e=>{
  if(!BETA.on) return; const T=BETA.tr; if(!e.target.closest("#btr, #sheet")) return;
  const t=e.target.closest("[data-trt]"); if(t){ T.slots ||= []; T.slots.push(t.dataset.trt); T.adding=false; T.view=T.slots.length>1 ? (T.slots.length===2?0:T.slots.length-1) : 0; scrollTo(0,0); return betaTrade(); }
  if(e.target.closest("[data-tr3]")){ T.adding=true; scrollTo(0,0); return betaTrade(); }
  if(e.target.closest("[data-trcancel]")){ T.adding=false; return betaTrade(); }
  const v=e.target.closest("[data-trview]"); if(v){ T.view=+v.dataset.trview; return betaTrade(); }
  const dr=e.target.closest("[data-trdrop]"); if(dr){ const k=+dr.dataset.trdrop, a=T.slots[k]; T.slots.splice(k,1);
    for(const [id,to] of Object.entries(T.sel)) if(to===a || (T.ros[a]||[]).some(p=>p.id===id) || !T.slots.includes(to)) delete T.sel[id];
    T.view=0; return betaTrade(); }
  if(e.target.closest("[data-trreset]")){ T.sel={}; return betaTrade(); }
  if(e.target.closest("[data-trshare]")){ const C=trCheck(), nm=a=>(ALLP?.teams.find(t=>t.a===a)?.n||a).split(" ").slice(-1)[0];
    const txt=`🔁 Takas önerim\n${T.teams.map(a=>{ const o=C.out[a]; return `${nm(a)} alır: ${o.come.map(p=>p.n).join(", ")||"–"} (${trM(o.inS)})`; }).join("\n")}\n${C.valid?"✓ 2026-27 maaş kurallarına uyuyor":"✗ Maaş kurallarına uymuyor"} · NBA Tahmin takas makinesi`;
    try{ if(navigator.share){ await navigator.share({text:txt}); return; } await navigator.clipboard.writeText(txt); toast("Takas metni kopyalandı; sohbete ya da istediğin yere yapıştırabilirsin."); }catch(x){ if(x?.name!=="AbortError") toast("Paylaşılamadı."); } return; }
  if(e.target.closest("[data-trnew]")){ T.sel={}; T.slots=[]; T.view=0; return betaTrade(); }
  const dest=e.target.closest("[data-trdest]"); if(dest){ closeSheet(); return trSendTo(dest.dataset.id, dest.dataset.own, dest.dataset.trdest); }
  const p=e.target.closest("[data-trp2]"); if(p){ const id=p.dataset.trp2, own=p.dataset.tra, others=T.teams.filter(b=>b!==own);
    if(T.sel[id]){ delete T.sel[id]; return betaTrade(); }
    if(others.length===1) return trSendTo(id, own, others[0]);
    const pl=(T.ros[own]||[]).find(x=>x.id===id);
    return openSheet(`<h3 id="shTitle">${esc(pl?.n||"")} kime gitsin?</h3><div class="b-gr">${others.map(b=>`<button type="button" class="b-row" data-trdest="${b}" data-id="${id}" data-own="${own}"><span class="teams"><span class="t">${bLogo({abbr:b},26)}<b>${esc(ALLP?.teams.find(x=>x.a===b)?.n||b)}</b></span></span><span class="right"><b class="amb">Gönder ›</b></span></button>`).join("")}</div>`); }
});

/* 1.44.0 (beta): Canlı sayfası. Süren maçlar ayrıntılı: skor, çeyrek ve süre, kazanma ihtimali, çeyrek skorları, seri,
   son sayılar, takım istatistikleri, iki takımın öne çıkanları ve ligin bu maçtaki tahminleri (şu an bitse kim kaç puan alır).
   Üstte gecenin canlı puan tablosu; maç yoksa sıradaki maçlar ve geri sayım. Veri, sayfanın 30 saniyelik yenilemesinden gelir. */
BETA.cl = {open:{}, all:false};
function clGames(){
  const out=[]; for(const d of [shiftDay(S.today,-1), S.today]){ const D=S.days[d]; if(!D) continue; for(const g of D.games) out.push({g, d, D}); }
  return out;
}
const clPer = g => g.period<=4 ? `${g.period}. çeyrek` : (g.period===5 ? "Uzatma" : `${g.period-4}. uzatma`);
function clStatus(g){
  if(/half/i.test(g.typeName+g.detail)) return "Devre arası";
  if(/end/i.test(g.typeName)) return g.period<=4 ? `${g.period}. çeyrek bitti` : "Uzatma bitti";
  return `${clPer(g)} · ${g.clock}`;
}
// son sayılar ve süren seri (oyun akışı ESPN'den İngilizce gelir; burada yalnızca sayı türü Türkçe yazılır)
function clFlow(g, s){
  const plays=(s?.plays||[]).filter(p=>p.scoringPlay && p.scoreValue>0);
  const byTeam={[String(g.away.id)]:g.away, [String(g.home.id)]:g.home};
  const names=Object.fromEntries(boxPlayers(s).map(p=>[p.id,p.name]));
  const kind=v=>v===3?"üçlük":v===1?"serbest atış":"2 sayı";
  const last=plays.slice(-4).reverse().map(p=>({t:byTeam[String(p.team?.id)], who:surname(names[String(p.participants?.[0]?.athlete?.id)]||""), k:kind(p.scoreValue),
    at:`${p.period?.number<=4?p.period.number+". Ç":"UZ"} ${p.clock?.displayValue||""}`, sc:`${p.awayScore}-${p.homeScore}`}));
  let run=null;
  for(let i=plays.length-1;i>=0;i--){ const tid=String(plays[i].team?.id); if(!run) run={tid, pts:0};
    if(tid!==run.tid) break; run.pts+=plays[i].scoreValue; }
  return {last, run: run && run.pts>=6 ? {t:byTeam[run.tid], pts:run.pts} : null};
}
function clTeamStats(g, s){
  const T=s?.boxscore?.teams||[]; if(T.length<2) return "";
  const get=(abbr,n)=>{ const t=T.find(x=>x.team?.abbreviation===abbr); return t?.statistics?.find(x=>x.name===n)?.displayValue ?? ""; };
  const rows=[["İsabet %","fieldGoalPct",true],["Üçlük","threePointFieldGoalsMade-threePointFieldGoalsAttempted",false],["Ribaund","totalRebounds",true],["Asist","assists",true],["Top kaybı","turnovers",false,true]];
  return `<div class="cl-ts">${rows.map(([l,n,pct,low])=>{ const a=get(g.away.abbr,n), h=get(g.home.abbr,n); if(a===""&&h==="") return "";
    const va=parseFloat(String(a).split("-")[0])||0, vh=parseFloat(String(h).split("-")[0])||0, tot=va+vh||1, wa=Math.round(va/tot*100);
    const better = low ? (va<vh?"a":va>vh?"h":"") : (va>vh?"a":va<vh?"h":"");
    return `<div class="cl-tr"><b class="${better==="a"?"hi":""}">${esc(a)}</b><span><small>${l}</small><i style="--a:${wa}%;--ca:${tcol(g.away.abbr)};--ch:${tcol(g.home.abbr)}"></i></span><b class="${better==="h"?"hi":""}">${esc(h)}</b></div>`; }).join("")}</div>`;
}
function clLeaders(g, s){
  const bp=boxPlayers(s); if(!bp.length) return "";
  const col2=t=>{ const ps=bp.filter(p=>p.team===t.abbr).sort((a,b)=>b.pts-a.pts).slice(0,3);
    return `<div class="cl-ld">${bLogo(t,18)}${ps.map(p=>`<button type="button" class="cl-lp" data-ath="${p.id}" data-athn="${esc(p.name)}"><b>${esc(surname(p.name))}</b><span class="tnum"><b>${p.pts}</b> sy · ${p.reb} rib · ${p.ast} ast</span></button>`).join("")}</div>`; };
  return `<div class="cl-lds">${col2(g.away)}${col2(g.home)}</div>`;
}
function clPicks(g, D){
  const picks=S.order.map(u=>[u, D.picks[g.id]?.[u]]).filter(x=>x[1]);
  if(!picks.length) return `<p class="cl-none">Ligde bu maça tahmin yapan yok.</p>`;
  const side=t=>{ const ps=picks.filter(x=>x[1].winner===t.abbr).map(([u,p])=>{ const cf=D.daily[u]?.confGame===g.id, r=scorePick(g,p,cf); return {u,p,cf,r}; }).sort((a,b)=>b.r.pts-a.r.pts);
    return `<div class="cl-ps"><div class="cl-ph">${bLogo(t,18)}<b>${escA(t.abbr)}</b><small>${ps.length} kişi</small></div>${ps.map(({u,p,cf,r})=>`<button type="button" class="cl-p" data-bpu="${u}">${avatar(u,"sm")}<span><b style="color:${col(u)}">${esc(pname(u))}${cf?' <i class="star">★</i>':""}</b><small>+${p.margin}${r.m?` <em class="ok">fark tutuyor</em>`:""} · ${esc(surname(p.scorerName||""))||"skorer yok"}${r.s?' <em class="ok">✓</em>':""}</small></span>${bPts(r.pts)}</button>`).join("") || `<small class="cl-none">Kimse seçmedi</small>`}</div>`; };
  return `<div class="cl-pk">${side(g.away)}${side(g.home)}</div>`;
}

function clBoard(){
  const D=S.days[S.today]; if(!D?.games.some(g=>g.state!=="pre")) return "";
  const pts=dayPoints(S.today), us=S.order.filter(u=>pts[u]).sort((a,b)=>(pts[b].pts||0)-(pts[a].pts||0));
  if(!us.length) return "";
  // son puan değişimi: değer değişince eski hali saklanır, ok 3 dakika görünür
  const C=BETA.cl; C.cur ||= {}; C.prev ||= {}; C.chAt ||= {};
  for(const u of us){ const v=pts[u].pts||0; if(C.cur[u]!=null && C.cur[u]!==v){ C.prev[u]=C.cur[u]; C.chAt[u]=Date.now(); } C.cur[u]=v; }
  const ch=u=>{ const p=C.prev[u], v=pts[u].pts||0; return p==null||p===v||Date.now()-(C.chAt[u]||0)>3*60e3?"":`<i class="cl-ch ${v>p?"up":"dn"}">${v>p?"▲":"▼"}${Math.abs(v-p)}</i>`; };
  let place=0, last=null; const rows=us.map((u,i)=>{ const v=pts[u].pts||0; if(v!==last){ place=i+1; last=v; } return {u,v,place}; });
  const shown=BETA.cl.all?rows:rows.filter((r,i)=>i<6||r.u===S.uid);
  const html=`<div class="b-lb"><span>GECENİN CANLI PUANLARI</span><span>Maçlar şu an bitse</span></div><div class="b-gr cl-board">${shown.map(r=>`<button type="button" class="cl-br ${r.u===S.uid?"me":""}" data-bpu="${r.u}"><span class="n tnum">${r.place}</span>${avatar(r.u,"sm")}<span class="nm"><b style="color:${col(r.u)}">${esc(pname(r.u))}</b><small>${esc(S.players[r.u]?.club||"")}</small></span>${ch(r.u)}${bPts(r.v)}</button>`).join("")}
    ${rows.length>shown.length||BETA.cl.all?`<button type="button" class="cl-more" data-clall>${BETA.cl.all?"Daha az göster":`Herkesi göster (${rows.length})`}</button>`:""}</div>`;
  return html;
}
// 1.46.0: periyot sınırları (dakika)
const clPerRange = p => p<=4 ? [(p-1)*QLEN, p*QLEN] : [GMIN+(p-5)*5, GMIN+(p-4)*5];
const clPerName = p => p<=4 ? `${p}. çeyrek` : p===5 ? "Uzatma" : `${p-4}. uzatma`;

// 1.47.0: akış grafiği bir ya da birkaç periyot için (seçilmeyen periyotlar soluk)
function clChart(g, s, pers=null){
  let pts=clSeries(g,s); if(pts.length<3) return "";
  const full=Math.max(GMIN, g.period>4?GMIN+(g.period-4)*5:GMIN);
  const sel=pers&&pers.length ? [...pers].sort((a,b)=>a-b) : null;
  const t0=sel?clPerRange(sel[0])[0]:0, t1=sel?clPerRange(sel[sel.length-1])[1]:full;
  if(sel){ const before=[...pts].reverse().find(p=>p.t<=t0)||{t:t0,m:0}; pts=[{t:t0,m:before.m}, ...pts.filter(p=>p.t>t0 && p.t<=t1)]; if(pts.length<2) return `<p class="cl-none">Seçili periyotta henüz sayı yok.</p>`; }
  const W=320, H=96, mid=H/2;
  const mx=Math.max(sel?6:10, ...pts.map(p=>Math.abs(p.m))), x=t=>((t-t0)/(t1-t0)*W).toFixed(1), y=m=>(mid-m/mx*(mid-6)).toFixed(1);
  const line=pts.map((p,i)=>`${i?"L":"M"}${x(p.t)},${y(p.m)}`).join(""), last=pts[pts.length-1];
  const area=`${line}L${x(last.t)},${mid}L${x(pts[0].t)},${mid}Z`;
  const inSel=p=>!sel || sel.some(q=>{ const [a,b]=clPerRange(q); return p.t>=a && p.t<=b; });
  const hiH=Math.max(0,...pts.filter(inSel).map(p=>p.m)), hiA=Math.max(0,...pts.filter(inSel).map(p=>-p.m));
  const all=Array.from({length:Math.max(4,g.period)},(_,i)=>i+1), bounds=all.map(p=>clPerRange(p)[0]).filter(t=>t>t0 && t<t1);
  const dims=sel ? all.filter(p=>!sel.includes(p)).map(p=>clPerRange(p)).filter(([a,b])=>a>=t0 && b<=t1) : [];
  const single=sel&&sel.length===1, qs=single ? [3,6,9].map(k=>t0+(t1-t0)*k/12) : bounds;
  const id="clc"+g.id+(sel?sel.join(""):""), wp=(s?.winprobability||[]).slice(-1)[0], hw=wp?Math.round(wp.homeWinPercentage*100):null;
  const fav = sel||hw==null ? "" : hw>=50 ? `${IS_EL?"Modele":"ESPN'e"} göre ${esc(g.home.name)} %${hw}` : `${IS_EL?"Modele":"ESPN'e"} göre ${esc(g.away.name)} %${100-hw}`;
  const isNow = g.state==="in" && (!sel || sel.includes(g.period));
  return `<figure class="cl-flow" role="img" aria-label="Oyun akışı: ${esc(g.home.name)} en fazla ${hiH}, ${esc(g.away.name)} en fazla ${hiA} sayı önde">
    <div class="cl-chl"><span>${bLogo(g.home,16)} ${escA(g.home.abbr)} önde</span><small>${fav}</small></div>
    <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true"><defs>
      <clipPath id="${id}t"><rect x="0" y="0" width="${W}" height="${mid}"/></clipPath><clipPath id="${id}b"><rect x="0" y="${mid}" width="${W}" height="${mid}"/></clipPath></defs>
      ${qs.map(t=>`<line x1="${x(t)}" x2="${x(t)}" y1="0" y2="${H}" class="q"/>`).join("")}
      <line x1="0" x2="${W}" y1="${mid}" y2="${mid}" class="z"/>
      <path d="${area}" clip-path="url(#${id}t)" class="fh"/><path d="${area}" clip-path="url(#${id}b)" class="fa"/>
      <path d="${line}" fill="none" stroke="var(--ink)" stroke-width="1.4" vector-effect="non-scaling-stroke"/>
      ${dims.map(([a,b])=>`<rect x="${x(a)}" y="0" width="${(x(b)-x(a)).toFixed(1)}" height="${H}" class="dim"/>`).join("")}
      ${isNow?`<circle cx="${x(last.t)}" cy="${y(last.m)}" r="3.5" class="now"/>`:""}</svg>
    <div class="cl-chl"><span>${bLogo(g.away,16)} ${escA(g.away.abbr)} önde</span><small>${single?"Çizgiler: 3'er dakika":"Çizgiler: periyotlar"}</small></div>
    <figcaption>En büyük fark: ${escA(g.home.abbr)} +${hiH} · ${escA(g.away.abbr)} +${hiA}</figcaption></figure>`;
}
// seçili periyotların istatistikleri, oyun akışından hesaplanır (takım ve oyuncu)
function clPlayStats(g, s, pers){
  const set=new Set(pers), side={[String(g.away.id)]:"a", [String(g.home.id)]:"h"};
  const T=()=>({pts:0,fgm:0,fga:0,tpm:0,tpa:0,ftm:0,fta:0,or:0,dr:0,ast:0,stl:0,blk:0,tov:0,pf:0});
  const team={a:T(), h:T()}, pl={};
  const P=(id,sd)=>{ if(!id) return null; return pl[id] ||= {id, sd, ...T()}; };
  for(const p of s?.plays||[]){
    if(!set.has(p.period?.number)) continue;
    const sd=side[String(p.team?.id)]; if(!sd) continue; const op=sd==="a"?"h":"a", ty=p.type?.text||"", txt=p.text||"";
    const a0=String(p.participants?.[0]?.athlete?.id||""), a1=String(p.participants?.[1]?.athlete?.id||"");
    if(p.shootingPlay){
      const made=!!p.scoringPlay, pa=+p.pointsAttempted||(/free throw/i.test(ty)?1:2), pp=P(a0,sd);
      if(pa===1){ team[sd].fta++; if(pp) pp.fta++; if(made){ team[sd].ftm++; if(pp) pp.ftm++; } }
      else { team[sd].fga++; if(pp) pp.fga++; if(pa===3){ team[sd].tpa++; if(pp) pp.tpa++; }
        if(made){ team[sd].fgm++; if(pp) pp.fgm++; if(pa===3){ team[sd].tpm++; if(pp) pp.tpm++; } if(a1){ team[sd].ast++; P(a1,sd).ast++; } }
        else if(/block/i.test(txt)){ team[op].blk++; if(a1) P(a1,op).blk++; } }
      if(made){ team[sd].pts+=p.scoreValue||0; if(pp) pp.pts+=p.scoreValue||0; }
    } else if(/rebound/i.test(ty)){ const o=/offensive/i.test(ty); team[sd][o?"or":"dr"]++; if(a0) P(a0,sd)[o?"or":"dr"]++; }
    else if(/turnover/i.test(ty)){ team[sd].tov++; if(a0) P(a0,sd).tov++; if(/steal/i.test(txt)){ team[op].stl++; if(a1) P(a1,op).stl++; } }
    else if(/foul/i.test(ty)){ team[sd].pf++; }
  }
  return {team, pl:Object.values(pl)};
}
const clPct = (m,a) => a ? `%${Math.round(m/a*100)}` : "–";
function clStatRows(g, rows){
  return `<div class="cl-ts">${rows.map(([l,a,h,va,vh,low])=>{ const tot=(va+vh)||1, wa=Math.round(va/tot*100);
    const better = low ? (va<vh?"a":va>vh?"h":"") : (va>vh?"a":va<vh?"h":"");
    return `<div class="cl-tr"><b class="${better==="a"?"hi":""}">${a}</b><span><small>${l}</small><i style="--a:${wa}%"></i></span><b class="${better==="h"?"hi":""}">${h}</b></div>`; }).join("")}</div>`;
}
function clTeamPlay(g, st){
  const a=st.team.a, h=st.team.h, f=(m,x)=>`${m}/${x}`;
  return clStatRows(g, [
    ["Sayı", a.pts, h.pts, a.pts, h.pts],
    ["Saha içi", `${f(a.fgm,a.fga)} ${clPct(a.fgm,a.fga)}`, `${f(h.fgm,h.fga)} ${clPct(h.fgm,h.fga)}`, a.fga?a.fgm/a.fga:0, h.fga?h.fgm/h.fga:0],
    ["Üçlük", `${f(a.tpm,a.tpa)} ${clPct(a.tpm,a.tpa)}`, `${f(h.tpm,h.tpa)} ${clPct(h.tpm,h.tpa)}`, a.tpm, h.tpm],
    ["Serbest atış", f(a.ftm,a.fta), f(h.ftm,h.fta), a.ftm, h.ftm],
    ["Ribaund (hücum)", `${a.or+a.dr} (${a.or})`, `${h.or+h.dr} (${h.or})`, a.or+a.dr, h.or+h.dr],
    ["Asist", a.ast, h.ast, a.ast, h.ast], ["Top çalma", a.stl, h.stl, a.stl, h.stl], ["Blok", a.blk, h.blk, a.blk, h.blk],
    ["Top kaybı", a.tov, h.tov, a.tov, h.tov, true], ["Faul", a.pf, h.pf, a.pf, h.pf, true]]);
}
function clPlayerTable(g, s, rows, sd, full){
  const names=Object.fromEntries(boxPlayers(s).map(p=>[p.id,p.name])), t=sd==="a"?g.away:g.home;
  // 1.49.0: tam tabloda sütuna dokununca sıralanır; "Ort±": bu maçtaki sayının sezon ortalamasından farkı
  const avg=id=>{ const p=S.pstats?.[id]; return p?.gp>1 ? p.pts/p.gp : null; };
  const num=v=>{ const x=parseFloat(String(v??"").split("-")[0]); return isNaN(x)?-999:x; };
  const COLS=full?[["min","DK",r=>num(r.min)],["pts","SAY",r=>r.pts],["reb","RİB",r=>r.reb],["ast","AST",r=>r.ast],["fg","SA",r=>num(r.fg)],["tp","3S",r=>num(r.tp)],["ft","SÇ",r=>num(r.ft)],["pm","+/-",r=>num(r.pm)],["av","ORT±",r=>avg(r.id)==null?-999:r.pts-avg(r.id)]]:null;
  let list=rows.filter(r=>r.sd===sd);
  if(full){ const st=BETA.cl.bsort?.[g.id]||{k:"pts",d:-1}, c=COLS.find(x=>x[0]===st.k)||COLS[1]; list=[...list].sort((a,b)=>(c[2](b)-c[2](a))*(-st.d)); }
  const head=full?COLS.map(([k,l])=>{ const st=BETA.cl.bsort?.[g.id]||{k:"pts",d:-1}; return `<td><button type="button" class="cl-sort ${st.k===k?"on":""}" data-clsort="${k}" data-g="${g.id}" aria-label="${l} sütununa göre sırala">${l}${st.k===k?(st.d<0?" ↓":" ↑"):""}</button></td>`; }).join(""):["SAY","RİB","AST","SA","3S","SA%"].map(h=>`<td>${h}</td>`).join("");
  const dv=r=>{ const a=avg(r.id); if(a==null) return "–"; const x=r.pts-a; return `<span class="${x>=3?"up":x<=-3?"dn":""}">${x>0?"+":""}${x.toFixed(1).replace(".",",")}</span>`; };
  const body=list.map(r=>`<tr data-ath="${r.id}" data-athn="${esc(names[r.id]||r.name||"")}"><th>${esc(surname(names[r.id]||r.name||""))}</th>${full
    ? `<td>${esc(r.min)}</td><td><b>${r.pts}</b></td><td>${r.reb}</td><td>${r.ast}</td><td>${esc(r.fg)}</td><td>${esc(r.tp)}</td><td>${esc(r.ft)}</td><td>${esc(r.pm)}</td><td class="ortd">${dv(r)}</td>`
    : `<td><b>${r.pts}</b></td><td>${r.or+r.dr}</td><td>${r.ast}</td><td>${r.fgm}/${r.fga}</td><td>${r.tpm}/${r.tpa}</td><td>${clPct(r.fgm,r.fga)}</td>`}</tr>`).join("");
  return `<div class="cl-tbl"><table><thead><tr><th>${bLogo(t,16)} ${escA(t.abbr)}</th>${head}</tr></thead><tbody>${body||`<tr><th colspan="10" class="cl-none">Bu aralıkta oynamadı.</th></tr>`}</tbody></table></div>${full?`<p class="cl-hint">Sütun başlığına dokununca sıralanır. ORT±: bu maçtaki sayısının sezon ortalamasından farkı.</p>`:""}`;
}
// şut haritası: ESPN koordinatları (yarı saha, potadan uzaklık fit). Dolu = isabet, halka = kaçan
function clShots(g, s, pers, key){
  const sd=BETA.cl.shot?.[key] || "h", t=sd==="a"?g.away:g.home, tid=String(t.id), set=pers?new Set(pers):null;
  const all=(s?.plays||[]).filter(p=>p.shootingPlay && String(p.team?.id)===tid && (+p.pointsAttempted||2)>=2 && p.coordinate && Math.abs(p.coordinate.x)<100 && (!set||set.has(p.period?.number)));
  // 1.49.0: oyuncuya göre süzme (en çok şut atan 6 oyuncu)
  const nm=Object.fromEntries(boxPlayers(s).map(p=>[p.id,p.name])), cnt={}; for(const p of all){ const id=String(p.participants?.[0]?.athlete?.id||""); if(id) cnt[id]=(cnt[id]||0)+1; }
  const tops=Object.entries(cnt).sort((a,b)=>b[1]-a[1]).slice(0,6).map(x=>x[0]), pf=BETA.cl.shotP?.[key+sd]||"";
  const shots=pf ? all.filter(p=>String(p.participants?.[0]?.athlete?.id||"")===pf) : all;
  const zone=p=>(+p.pointsAttempted===3)?"3":(Math.abs(p.coordinate.x-25)<=8 && p.coordinate.y<=14)?"p":"m";
  const z={p:[0,0],m:[0,0],3:[0,0]}; for(const p of shots){ const k=zone(p); z[k][1]++; if(p.scoringPlay) z[k][0]++; }
  const Y=v=>Math.max(0.6,Math.min(34.4,v+5.25)).toFixed(2), X=v=>Math.max(0.6,Math.min(49.4,v)).toFixed(2);
  const court=`<rect x="0" y="0" width="50" height="35" class="ct"/><rect x="17" y="0" width="16" height="19" class="ln"/><circle cx="25" cy="19" r="6" class="ln"/>
    <line x1="22" x2="28" y1="4" y2="4" class="ln"/><circle cx="25" cy="5.25" r="0.75" class="ln"/><path d="M21 5.25 A4 4 0 0 0 29 5.25" class="ln"/>
    <path d="M3 0 V14.2 A23.75 23.75 0 0 0 47 14.2 V0" class="ln"/>`;
  return `<div class="cl-shot"><div class="cl-segm" role="tablist" aria-label="Takım">${["a","h"].map(k=>{ const tt=k==="a"?g.away:g.home; return `<button type="button" role="tab" aria-selected="${sd===k}" data-clshot="${k}" data-key="${key}">${bLogo(tt,16)} ${escA(tt.abbr)}</button>`; }).join("")}</div>
    ${tops.length>1?`<div class="cl-pf" role="group" aria-label="Oyuncu"><button type="button" aria-pressed="${!pf}" data-clsp="" data-key="${key+sd}">Hepsi</button>${tops.map(id=>`<button type="button" aria-pressed="${pf===id}" data-clsp="${id}" data-key="${key+sd}">${esc(surname(nm[id]||""))} <small>${cnt[id]}</small></button>`).join("")}</div>`:""}
    <svg viewBox="0 0 50 35" role="img" aria-label="${esc(t.name)} şut haritası: ${shots.filter(p=>p.scoringPlay).length} isabet, ${shots.length} deneme" style="--tc:${tcol(t.abbr)}">${court}
      ${shots.map(p=>p.scoringPlay?`<circle cx="${X(p.coordinate.x)}" cy="${Y(p.coordinate.y)}" r="0.85" class="mk"/>`:`<circle cx="${X(p.coordinate.x)}" cy="${Y(p.coordinate.y)}" r="0.7" class="ms"/>`).join("")}</svg>
    <div class="cl-zn"><span><small>Boyalı alan</small><b>${z.p[0]}/${z.p[1]}</b></span><span><small>Orta mesafe</small><b>${z.m[0]}/${z.m[1]}</b></span><span><small>Üçlük</small><b>${z[3][0]}/${z[3][1]}</b></span><span class="lg"><i class="mk"></i>isabet <i class="ms"></i>kaçan</span></div></div>`;
}
function clPeriod(g, s, pers){
  const names=Object.fromEntries(boxPlayers(s).map(p=>[p.id,p.name])), byTeam={[String(g.away.id)]:g.away, [String(g.home.id)]:g.home};
  const set=new Set(pers), plays=(s?.plays||[]).filter(p=>set.has(p.period?.number) && p.scoringPlay && p.scoreValue>0);
  const a=pers.reduce((x,p)=>x+(+(g.away.ls?.[p-1]??0)),0), h=pers.reduce((x,p)=>x+(+(g.home.ls?.[p-1]??0)),0);
  const lbl=pers.length===Math.max(1,g.period)?"Bütün maç":pers.length===1?clPerName(pers[0]):pers.map(p=>p<=4?p+". Ç":"UZ").join(" + ");
  const st=clPlayStats(g,s,pers), ranges=pers.map(clPerRange);
  const M=clMoments(g,s).list.filter(m=>ranges.some(([t0,t1])=>m.t>t0 && m.t<=t1));
  const live=g.state==="in" && set.has(g.period), kind=v=>v===3?"Üçlük":v===1?"Serbest atış":"2 sayı";
  const sd=BETA.cl.ptab?.[g.id]||"a", rows=st.pl.sort((x,y)=>y.pts-x.pts);
  return `<div class="cl-psc"><span>${bLogo(g.away,22)}<b>${escA(g.away.abbr)}</b></span><b class="tnum">${a}<i>–</i>${h}</b><span><b>${escA(g.home.abbr)}</b>${bLogo(g.home,22)}</span><small>${lbl}${live?" · sürüyor":""} · ${a===h?"berabere":live?`${esc((a>h?g.away:g.home).name)} bu aralıkta ${Math.abs(a-h)} sayı önde`:`${esc((a>h?g.away:g.home).name)} bu aralığı ${Math.abs(a-h)} farkla aldı`}</small></div>
    ${clChart(g,s,pers)}
    <div class="cl-sec">TAKIM İSTATİSTİKLERİ <small>${lbl}</small></div>${clTeamPlay(g,st)}
    <div class="cl-sec">OYUNCULAR <small>${lbl}</small></div>
    <div class="cl-segm" role="tablist" aria-label="Takım">${["a","h"].map(k=>{ const tt=k==="a"?g.away:g.home; return `<button type="button" role="tab" aria-selected="${sd===k}" data-clpt="${k}" data-g="${g.id}">${bLogo(tt,16)} ${esc(tt.name)}</button>`; }).join("")}</div>
    ${clPlayerTable(g,s,rows,sd,false)}
    <div class="cl-sec">ŞUT HARİTASI <small>${lbl}</small></div>${clShots(g,s,pers,g.id+"p")}
    ${M.length?`<div class="cl-sec">ÖNEMLİ ANLAR <small>${M.length>8?"son 8":M.length}</small></div><ol class="cl-mo">${M.slice(0,8).map(m=>`<li><span class="ic" aria-hidden="true">${m.ic}</span><span>${m.txt}</span><i class="tnum">${m.at}</i></li>`).join("")}</ol>`:""}
    <div class="cl-sec">BÜTÜN SAYILAR <small>${plays.length} sayı · yeniden eskiye</small></div>
    <div class="cl-last cl-all">${plays.slice().reverse().map(p=>{ const t=byTeam[String(p.team?.id)]; return `<span>${t?bLogo(t,16):""}<b>${esc(surname(names[String(p.participants?.[0]?.athlete?.id)]||""))}</b><small>${kind(p.scoreValue)}</small><i class="tnum">${clAt(p.period?.number,p.clock?.displayValue)}</i><b class="tnum">${p.awayScore}-${p.homeScore}</b></span>`; }).join("") || `<p class="cl-none">Bu aralıkta henüz sayı yok.</p>`}</div>`;
}
// İstatistik sekmesi: ESPN takım istatistikleri (tamamı), oyuncu tablosu, maçın şut haritası
function clStats(g, s){
  const T=s?.boxscore?.teams||[], get=(abbr,n)=>{ const t=T.find(x=>x.team?.abbreviation===abbr); return t?.statistics?.find(x=>x.name===n)?.displayValue ?? ""; };
  const num=v=>parseFloat(String(v).split("-")[0])||0, A=g.away.abbr, H=g.home.abbr;
  const row=(l,n,low,pct)=>{ const a=get(A,n), h=get(H,n); if(a===""&&h==="") return null; return [l, pct?`${a} %${get(A,pct)}`:a, pct?`${h} %${get(H,pct)}`:h, pct?num(get(A,pct)):num(a), pct?num(get(H,pct)):num(h), low]; };
  const rows=[row("Saha içi","fieldGoalsMade-fieldGoalsAttempted",false,"fieldGoalPct"), row("Üçlük","threePointFieldGoalsMade-threePointFieldGoalsAttempted",false,"threePointFieldGoalPct"),
    row("Serbest atış","freeThrowsMade-freeThrowsAttempted",false,"freeThrowPct"), row("Ribaund","totalRebounds"), row("Hücum ribaundu","offensiveRebounds"), row("Asist","assists"),
    row("Top çalma","steals"), row("Blok","blocks"), row("Top kaybı","totalTurnovers",true), row("Top kaybından sayı","turnoverPoints"), row("Hızlı hücum sayısı","fastBreakPoints"),
    row("Boyalı alan sayısı","pointsInPaint"), row("Faul","fouls",true), row("En büyük fark","largestLead"), row("Önde geçen süre %","leadPercentage")].filter(Boolean);
  const sd=BETA.cl.btab?.[g.id]||"a", bp=boxPlayers(s).map(p=>({...p, sd:p.team===A?"a":"h"})).sort((x,y)=>y.pts-x.pts);
  return `${clFour(g,s)}<div class="cl-sec">TAKIM İSTATİSTİKLERİ <small>bütün maç</small></div>${clStatRows(g,rows)}
    ${clEff(g,s)}<div class="cl-sec">OYUNCULAR <small>bütün maç</small></div>
    <div class="cl-segm" role="tablist" aria-label="Takım">${["a","h"].map(k=>{ const tt=k==="a"?g.away:g.home; return `<button type="button" role="tab" aria-selected="${sd===k}" data-clbt="${k}" data-g="${g.id}">${bLogo(tt,16)} ${esc(tt.name)}</button>`; }).join("")}</div>
    ${clPlayerTable(g,s,bp,sd,true)}
    <div class="cl-sec">ŞUT HARİTASI <small>bütün maç</small></div>${clShots(g,s,null,g.id+"s")}${clInfo(s)}`;
}
// 1.50.0: Dean Oliver'ın dört faktörü + tempo ve hücum verimi (takım box score'undan)
function clFour(g, s){
  const T=s?.boxscore?.teams||[]; if(T.length<2) return "";
  const v=(abbr,n,i=0)=>{ const t=T.find(x=>x.team?.abbreviation===abbr); const d=t?.statistics?.find(x=>x.name===n)?.displayValue; return d==null?NaN:+String(d).split("-")[i]; };
  const st=ab=>({fgm:v(ab,"fieldGoalsMade-fieldGoalsAttempted"), fga:v(ab,"fieldGoalsMade-fieldGoalsAttempted",1), tpm:v(ab,"threePointFieldGoalsMade-threePointFieldGoalsAttempted"),
    ftm:v(ab,"freeThrowsMade-freeThrowsAttempted"), fta:v(ab,"freeThrowsMade-freeThrowsAttempted",1), or:v(ab,"offensiveRebounds"), dr:v(ab,"defensiveRebounds"), to:v(ab,"totalTurnovers")});
  const A=st(g.away.abbr), H=st(g.home.abbr); if(!(A.fga>0 && H.fga>0) || [A,H].some(x=>Object.values(x).some(isNaN))) return "";
  const pos=x=>x.fga-x.or+x.to+0.44*x.fta, P=(pos(A)+pos(H))/2; if(P<20) return "";
  const pa=g.away.score??0, ph=g.home.score??0;
  const f=(x,o)=>({efg:(x.fgm+0.5*x.tpm)/x.fga*100, tov:x.to/pos(x)*100, orb:x.or/((x.or+o.dr)||1)*100, ftr:x.ftm/x.fga*100});
  const a=f(A,H), h=f(H,A), d1=n=>n.toFixed(1).replace(".",","), pc=n=>"%"+d1(n);
  const mins=Math.max(GMIN, g.period>4?GMIN+(g.period-4)*5:GMIN), pace=P*GMIN/mins;
  const rows=[["Etkili isabet (eFG)",pc(a.efg),pc(h.efg),a.efg,h.efg],["Top kaybı oranı",pc(a.tov),pc(h.tov),a.tov,h.tov,true],
    ["Hücum ribaundu oranı",pc(a.orb),pc(h.orb),a.orb,h.orb],["Serbest atış oranı",d1(a.ftr),d1(h.ftr),a.ftr,h.ftr],
    ["100 hücumda sayı",d1(pa/P*100),d1(ph/P*100),pa/P*100,ph/P*100]];
  return `<div class="cl-sec">DÖRT FAKTÖR <small>${g.state==="in"?"şu ana kadar":"bütün maç"}</small></div>${clStatRows(g,rows)}
    <p class="cl-hint">Maçı en çok belirleyen dört şey: isabet (üçlük 1,5 sayılır), topu kaybetmemek, hücum ribaundu ve çizgiye gitmek. Serbest atış oranı: 100 şut denemesine düşen isabetli serbest atış. Tempo ${d1(pace)} hücum (48 dakikaya göre).</p>`;
}
// maçın en verimlileri: Game Score (Hollinger) ve gerçek isabet (TS)
function clEff(g, s){
  const bp=boxPlayers(s).filter(p=>p.min && p.min!=="0"); if(bp.length<4) return "";
  const n=(v,i)=>+String(v||"0-0").split("-")[i]||0;
  const gs=p=>p.pts+0.4*n(p.fg,0)-0.7*n(p.fg,1)-0.4*(n(p.ft,1)-n(p.ft,0))+0.7*p.oreb+0.3*p.dreb+p.stl+0.7*p.ast+0.7*p.blk-0.4*p.pf-p.to;
  const ts=p=>{ const d=2*(n(p.fg,1)+0.44*n(p.ft,1)); return d?p.pts/d*100:null; };
  const top=bp.map(p=>({...p, gs:gs(p), ts:ts(p)})).sort((x,y)=>y.gs-x.gs).slice(0,3);
  const d1=x=>x.toFixed(1).replace(".",",");
  return `<div class="cl-sec">EN VERİMLİLER <small>Game Score</small></div><div class="cl-eff">${top.map((p,i)=>{ const t=p.team===g.away.abbr?g.away:g.home;
    return `<button type="button" class="cl-ef" data-ath="${escA(p.id)}"><i class="tnum">${i+1}</i>${bLogo(t,18)}<span><b>${esc(p.name)}</b><small>${p.pts} sayı · ${p.reb} rib · ${p.ast} ast${p.blk?` · ${p.blk} blok`:""}${p.stl?` · ${p.stl} top çalma`:""}${p.to?` · ${p.to} top kaybı`:""}</small></span><span class="v"><b class="tnum">${d1(p.gs)}</b><small>${p.ts!=null?"TS %"+Math.round(p.ts):""}</small></span></button>`; }).join("")}</div>
    <p class="cl-hint">Game Score; sayı, isabet, ribaund, asist, top çalma, blok, faul ve top kaybını tek sayıda toplar (10 iyi, 20 çok iyi, 30+ olağanüstü). TS: serbest atışlar dahil gerçek isabet.</p>`;
}
// maç bilgisi: salon, seyirci, hakemler
function clInfo(s){
  const gi=s?.gameInfo; if(!gi) return "";
  const v=gi.venue, refs=(gi.officials||[]).map(o=>o.displayName||o.fullName).filter(Boolean);
  const parts=[v?.fullName?`<span><small>Salon</small><b>${esc(v.fullName)}${v.address?.city?`, ${esc(v.address.city)}`:""}</b></span>`:"",
    gi.attendance?`<span><small>Seyirci</small><b class="tnum">${(+gi.attendance).toLocaleString("tr-TR")}</b></span>`:"",
    refs.length?`<span><small>Hakemler</small><b>${refs.map(esc).join(", ")}</b></span>`:""].filter(Boolean);
  return parts.length?`<div class="cl-sec">MAÇ BİLGİSİ</div><div class="cl-info">${parts.join("")}</div>`:"";
}
// 1.50.0: kazanma ihtimali grafiği (ESPN, her oyunda) ve maçı en çok çeviren sayılar
function clWP(g, s, n=3){
  const W=s?.winprobability||[]; if(W.length<10) return "";
  const byId=new Map((s.plays||[]).map(p=>[String(p.id),p]));
  const pts=[]; let prev=null; const sw=[];
  for(const w of W){ const p=byId.get(String(w.playId)); if(!p?.period?.number) continue;
    const t=clMin(p.period.number,p.clock?.displayValue), hw=w.homeWinPercentage*100;
    if(prev!=null && p.scoringPlay && p.scoreValue>0) sw.push({p, t, from:prev, to:hw, d:hw-prev});
    if(!pts.length || t>=pts[pts.length-1].t) pts.push({t, w:hw}); prev=hw; }
  if(pts.length<5) return "";
  const full=Math.max(GMIN, g.period>4?GMIN+(g.period-4)*5:GMIN), X=320, Y=80, x=t=>(t/full*X).toFixed(1), y=w=>(Y-w/100*Y).toFixed(1);
  const line=pts.map((p,i)=>`${i?"L":"M"}${x(p.t)},${y(p.w)}`).join(""), last=pts[pts.length-1];
  const area=`${line}L${x(last.t)},${Y/2}L${x(pts[0].t)},${Y/2}Z`, id="wp"+g.id;
  const bounds=Array.from({length:Math.max(4,g.period)-1},(_,i)=>clPerRange(i+2)[0]);
  const byTeam={[String(g.away.id)]:g.away, [String(g.home.id)]:g.home}, names=Object.fromEntries(boxPlayers(s).map(p=>[p.id,p.name]));
  const kind=v=>v===3?"üçlük":v===1?"serbest atış":"2 sayı";
  const top=sw.sort((a,b)=>Math.abs(b.d)-Math.abs(a.d)).slice(0,n).filter(m=>Math.abs(m.d)>=4).sort((a,b)=>a.t-b.t);
  const lw=Math.round(last.w), lead=lw>=50?g.home:g.away, lp=lw>=50?lw:100-lw;
  const head=g.state==="post"?`<small>Maç sonu</small>`:`<small>Şu an: ${esc(lead.name)} %${lp}</small>`;
  return `<div class="cl-sec">KAZANMA İHTİMALİ <small>${IS_EL?"skor, kalan süre ve maç önü güce göre":"ESPN, her oyunda"}</small></div><figure class="cl-flow cl-wpc" role="img" aria-label="Kazanma ihtimali grafiği">
    <div class="cl-chl"><span>${bLogo(g.home,16)} ${escA(g.home.abbr)} %100</span>${head}</div>
    <svg viewBox="0 0 ${X} ${Y}" preserveAspectRatio="none" aria-hidden="true"><defs><clipPath id="${id}t"><rect x="0" y="0" width="${X}" height="${Y/2}"/></clipPath><clipPath id="${id}b"><rect x="0" y="${Y/2}" width="${X}" height="${Y/2}"/></clipPath></defs>
      ${bounds.map(t=>`<line x1="${x(t)}" x2="${x(t)}" y1="0" y2="${Y}" class="q"/>`).join("")}<line x1="0" x2="${X}" y1="${Y/2}" y2="${Y/2}" class="z"/>
      <path d="${area}" clip-path="url(#${id}t)" class="fh"/><path d="${area}" clip-path="url(#${id}b)" class="fa"/>
      <path d="${line}" fill="none" stroke="var(--ink)" stroke-width="1.4" vector-effect="non-scaling-stroke"/>
      ${top.map(m=>`<circle cx="${x(m.t)}" cy="${y(m.to)}" r="3" class="mk"/>`).join("")}</svg>
    <div class="cl-chl"><span>${bLogo(g.away,16)} ${escA(g.away.abbr)} %100</span><small>${top.length?"Noktalar: maçı çeviren sayılar":"Çizgiler: periyotlar"}</small></div></figure>
    ${top.length?`<div class="cl-sec">MAÇI ÇEVİREN SAYILAR</div><div class="cl-last cl-sw">${top.map(m=>{ const t=byTeam[String(m.p.team?.id)], who=surname(names[String(m.p.participants?.[0]?.athlete?.id)]||""), tw=t===g.home?m.to:100-m.to, fw=t===g.home?m.from:100-m.from;
      return `<span>${t?bLogo(t,16):""}<b>${esc(who)}</b><small>${kind(m.p.scoreValue)} · %${Math.round(fw)} → %${Math.round(tw)}</small><i class="tnum">${clAt(m.p.period.number,m.p.clock?.displayValue)}</i><b class="tnum">${m.p.awayScore}-${m.p.homeScore}</b></span>`; }).join("")}</div>`:""}`;
}

// maç şeridi: canlı maçlar yan yana küçük kartlar; dokunulan maç aşağıda açılır
function clStrip(xs){
  if(xs.length<2) return "";
  return `<div class="cl-strip" role="tablist" aria-label="Canlı maçlar">${xs.map(x=>{ const g=x.g, on=BETA.cl.sel===g.id, my=x.D.picks[x.oid||g.id]?.[S.uid], r=my?scorePick(g,my,x.D.daily[S.uid]?.confGame===(x.oid||g.id)):null;
    return `<button type="button" role="tab" aria-selected="${on}" class="cl-tile ${on?"on":""}" data-clsel="${g.id}" style="--ca:${tcol(g.away.abbr)};--ch:${tcol(g.home.abbr)}">
      <small class="st">${g.state==="post"?"Bitti":`<i class="cl-dot"></i>${g.period<=4?g.period+". Ç":"UZ"} ${esc(g.clock||"")}`}</small>
      <span class="r">${bLogo(g.away,18)}<b>${escA(g.away.abbr)}</b><b class="tnum ${(g.away.score??0)<(g.home.score??0)?"lo":""}">${g.away.score??0}</b></span>
      <span class="r">${bLogo(g.home,18)}<b>${escA(g.home.abbr)}</b><b class="tnum ${(g.home.score??0)<(g.away.score??0)?"lo":""}">${g.home.score??0}</b></span>
      <small class="me">${r?`Sen ${r.pts>0?"+":""}${r.pts}`:"Tahmin yok"}</small></button>`; }).join("")}</div>`;
}
function clCard(x){
  const {g, d, D}=x, oid=x.oid||g.id, s=S.sums[g.id]?.data;
  const tab=BETA.cl.tab||"ozet", np=Math.max(1,g.period||1), pers=(BETA.cl.pers?.[g.id]||[np]).filter(p=>p<=np).sort((a,b)=>a-b); if(!pers.length) pers.push(np);
  const fl=s?clFlow(g,s):{last:[],run:null}, diff=(g.home.score??0)-(g.away.score??0);
  const lead = diff ? `${esc(diff>0?g.home.name:g.away.name)} ${Math.abs(diff)} sayı önde` : "Eşitlik";
  const my=D.picks[oid]?.[S.uid], myR=my?scorePick(g,my,D.daily[S.uid]?.confGame===oid):null;
  const L=(BETA.cl.last ||= {})[g.id], bump={a:L&&L.a!==g.away.score, h:L&&L.h!==g.home.score}; BETA.cl.last[g.id]={a:g.away.score, h:g.home.score};
  const team=(t,sc,other)=>`<span class="cl-tm ${sc<other?"behind":""}">${bLogo(t,40)}<b>${esc(t.name)}</b><small>${esc(t.rec||"")}</small></span>`;
  const tabs=[["ozet","Özet"],["per","Periyotlar"],["ist","İstatistik"],["lig","Tahminler"]];
  let body="";
  if(!s) body=`<p class="cl-none">Maç verisi yükleniyor…</p>`;
  else if(tab==="ozet") body=`${clChart(g,s)}${clWP(g,s,2)}${fl.run?`<div class="cl-run">${bLogo(fl.run.t,18)} <b>${esc(fl.run.t.name)} ${fl.run.pts}-0 seri yakaladı</b></div>`:""}${clMomentsHTML(g,s,3)}
      ${fl.last.length?`<div class="cl-sec">SON SAYILAR</div><div class="cl-last">${fl.last.slice(0,3).map(p=>`<span>${p.t?bLogo(p.t,16):""}<b>${esc(p.who)}</b><small>${p.k}</small><i class="tnum">${p.at}</i><b class="tnum">${p.sc}</b></span>`).join("")}</div>`:""}`;
  else if(tab==="per") body=`${lineScore(g)}<div class="cl-pers" role="group" aria-label="Periyot seç (birden fazla seçilebilir)"><button type="button" aria-pressed="${pers.length===np}" data-clper="all" data-g="${g.id}">Tümü</button>${Array.from({length:np},(_,i)=>i+1).map(p=>`<button type="button" aria-pressed="${pers.includes(p)}" data-clper="${p}" data-g="${g.id}">${p<=4?p+". Ç":p===5?"UZ":(p-4)+". UZ"}</button>`).join("")}</div><p class="cl-hint">Birden fazla periyot seçebilirsin; istatistikler seçtiklerinin toplamı.</p>${clPeriod(g,s,pers)}`;
  else if(tab==="lig") body=`<div class="cl-sec">LİGİN TAHMİNLERİ <small>maç şu an bitse</small></div>${clPicks({...g, id:oid},D)}`;
  else body=clStats(g,s);
  return `<article class="cl-g" style="--ca:${tcol(g.away.abbr)};--ch:${tcol(g.home.abbr)}">
    <div class="cl-top"><span class="cl-st">${g.state==="post"?"Maç bitti":`<i class="cl-dot"></i>${clStatus(g)}`}</span>${myR?`<span class="cl-me">Sen: ${escA(my.winner)} +${my.margin} · ${bPts(myR.pts)}</span>`:`<span class="cl-me muted">Tahminin yok</span>`}</div>
    <div class="cl-sb">${team(g.away,g.away.score??0,g.home.score??0)}<span class="cl-sc tnum"><b class="${bump.a?"bump":""}">${g.away.score??0}</b><i>–</i><b class="${bump.h?"bump":""}">${g.home.score??0}</b><small>${lead}</small></span>${team(g.home,g.home.score??0,g.away.score??0)}</div>
    <div class="cl-tabs" role="tablist" aria-label="Maç ayrıntısı">${tabs.map(([k,l])=>`<button type="button" role="tab" aria-selected="${tab===k}" data-cltab="${k}">${l}</button>`).join("")}</div>
    <div class="cl-body">${body}</div>
    <div class="cl-ft"><button type="button" class="btn primary-ish" data-bbox="${oid}" data-bday="${d}">Box score ›</button></div>
  </article>`;
}

// 1.45.0: oyun akışı. Maçın her sayısındaki fark, geçen süreye göre (dakika). Grafik ve önemli anlar buradan çıkar.
const clMin = (per, clk) => { const len=per<=4?QLEN:5, base=per<=4?(per-1)*QLEN:GMIN+(per-5)*5;
  const s=String(clk||"0"); const m=s.includes(":")?(+s.split(":")[0]+(+s.split(":")[1])/60):(+s)/60; return base+len-(isNaN(m)?0:m); };
const clAt = (per, clk) => `${per<=4?per+". Ç":per===5?"UZ":(per-4)+". UZ"} ${clk||""}`.trim();
function clSeries(g, s){
  const pts=[{t:0, m:0}];
  for(const p of s?.plays||[]){ if(p.awayScore==null || !p.period?.number) continue;
    const t=clMin(p.period.number, p.clock?.displayValue), m=(+p.homeScore)-(+p.awayScore);
    if(t>=pts[pts.length-1].t) pts.push({t, m, p}); }
  return pts;
}

// önemli anlar: liderlik değişimi, eşitlik, 8+ sayılık seri, oyuncunun 20/30/40/50 sayıya ulaşması
function clMoments(g, s){
  const out=[], names=Object.fromEntries(boxPlayers(s).map(p=>[p.id,p.name]));
  const byTeam={[String(g.away.id)]:g.away, [String(g.home.id)]:g.home};
  let sign=0, lc=0, ties=0, run=null; const pp={};
  const flushRun=()=>{ if(run && run.pts>=8) out.push({t:run.t, at:run.at, ic:"🔥", txt:`<b>${esc(run.team.name)}</b> ${run.pts}-0 seri yakaladı`}); };
  for(const p of s?.plays||[]){
    if(!p.scoringPlay || !(p.scoreValue>0) || p.awayScore==null) continue;
    const t=clMin(p.period?.number, p.clock?.displayValue), at=clAt(p.period?.number, p.clock?.displayValue);
    const m=(+p.homeScore)-(+p.awayScore), sg=Math.sign(m), tm=byTeam[String(p.team?.id)];
    if(sg===0 && sign!==0){ ties++; out.push({t, at, ic:"⚖️", txt:`Eşitlik: <b class="tnum">${p.awayScore}-${p.homeScore}</b>`}); }
    if(sg!==0 && sign!==0 && sg!==sign){ lc++; out.push({t, at, ic:"🔁", txt:`<b>${esc((sg>0?g.home:g.away).name)}</b> öne geçti <b class="tnum">${p.awayScore}-${p.homeScore}</b>`}); }
    if(sg!==0) sign=sg; else if(sign===0) sign=0;
    if(tm){ if(!run || run.team!==tm){ flushRun(); run={team:tm, pts:0, t, at}; } run.pts+=p.scoreValue; run.t=t; run.at=at; }
    const pid=String(p.participants?.[0]?.athlete?.id||""); if(pid){ const b=pp[pid]||0, a=b+p.scoreValue; pp[pid]=a;
      for(const k of [20,30,40,50]) if(b<k && a>=k) out.push({t, at, ic:k>=40?"🌟":"🏀", txt:`<b>${esc(names[pid]||"")}</b> ${k} sayıya ulaştı`}); }
  }
  flushRun();
  return {list:out.sort((a,b)=>b.t-a.t), lc, ties};
}
function clMomentsHTML(g, s, n=5){
  const M=clMoments(g,s); if(!M.list.length && !M.lc) return "";
  return `<div class="cl-sec">ÖNEMLİ ANLAR <small>${M.lc} kez liderlik değişti · ${M.ties} eşitlik</small></div>
    <ol class="cl-mo">${M.list.slice(0,n).map(m=>`<li><span class="ic" aria-hidden="true">${m.ic}</span><span>${m.txt}</span><i class="tnum">${m.at}</i></li>`).join("")}</ol>`;
}
// gecenin skorer yarışı: bütün maçlarda en çok sayı atanlar ve onları günün oyuncusu seçenler
function clScorers(){
  const D=S.days[S.today]; if(!D) return "";
  const rows=[]; for(const g of D.games.filter(g=>g.state!=="pre")){ const s=S.sums[g.id]?.data; if(!s) continue; for(const p of boxPlayers(s)) rows.push({...p, g}); }
  if(!rows.length) return "";
  rows.sort((a,b)=>b.pts-a.pts); const top=rows.slice(0,5);
  const pick=id=>S.order.filter(u=>String(D.daily[u]?.dayPlayerId||"")===id);
  const mine=String(D.daily[S.uid]?.dayPlayerId||""), mineRow=mine && !top.some(p=>p.id===mine) ? rows.find(p=>p.id===mine) : null;
  const li=(p,i)=>{ const who=pick(p.id); return `<button type="button" class="cl-sr ${p.id===mine?"me":""}" data-ath="${p.id}" data-athn="${esc(p.name)}"><span class="n tnum">${i}</span><img class="cl-face" src="${HEADSHOT(p.id)}" alt="" loading="lazy"><span class="nm"><b>${esc(p.name)}</b><small>${escA(p.team)} · ${p.g.state==="in"?clStatus(p.g):"bitti"}</small></span><span class="who">${who.slice(0,4).map(u=>avatar(u,"sm")).join("")}${who.length>4?`<i>+${who.length-4}</i>`:""}</span><b class="pt tnum">${p.pts}</b></button>`; };
  return `<div class="b-lb"><span>GÜNÜN OYUNCUSU YARIŞI</span><span>Avatarlar: onu seçenler</span></div><div class="b-gr cl-srs">${top.map((p,i)=>li(p,i+1)).join("")}${mineRow?li(mineRow, rows.indexOf(mineRow)+1):""}</div>`;
}
// maç öncesi: geri sayım, gecenin vitrini ve saat saat program (kilitlenen maçta ligin seçimleri açılır)
function clPreview(today, pre){
  const nx=pre[0]?.g; if(!nx) return "";
  const lock=nx.nightLock||nx.lock;
  let html=`<div class="cl-hero"><small>GECENİN İLK MAÇI</small><b class="tnum" id="clCd" data-t="${nx.start.getTime()}">${clCount(nx.start)}</b>
    <span class="cl-hm">${bLogo(nx.away,28)}<b>${esc(nx.away.name)}</b><i>–</i><b>${esc(nx.home.name)}</b>${bLogo(nx.home,28)}</span>
    <small>Saat ${timeTR(nx.start)} · Tahminler ${timeTR(lock)}'de kilitlenir · Maçlar başlayınca skorlar, oyun akışı ve ligin canlı puanları burada akar</small></div>`;
  const hp=pre.map(x=>({x, h:homeProb(x.g)})).filter(o=>o.h!=null && !isNaN(o.h));
  const card=(lab,o,txt)=>`<button type="button" class="cl-vt" data-binfo="${o.x.g.id}" data-bday="${o.x.d}"><small>${lab}</small><span>${bLogo(o.x.g.away,22)}${bLogo(o.x.g.home,22)}</span><b>${txt}</b><i>${timeTR(o.x.g.start)}</i></button>`;
  if(hp.length>=2){
    const bal=[...hp].sort((a,b)=>Math.abs(a.h-.5)-Math.abs(b.h-.5))[0];
    const und=[...hp].sort((a,b)=>Math.min(a.h,1-a.h)-Math.min(b.h,1-b.h))[0];
    const bigFav=[...hp].sort((a,b)=>Math.max(b.h,1-b.h)-Math.max(a.h,1-a.h))[0];
    const uT=und.h<.5?und.x.g.home:und.x.g.away, uP=Math.round(Math.min(und.h,1-und.h)*100), tr=tierOf(und.x.g,uT.abbr);
    const fT=bigFav.h>=.5?bigFav.x.g.home:bigFav.x.g.away;
    html+=`<div class="b-lb"><span>GECENİN VİTRİNİ</span><span>ESPN maç önü ihtimalleri</span></div><div class="cl-vts">
      ${card("En dengeli maç", bal, `%${Math.round(bal.h*100)} – %${100-Math.round(bal.h*100)}`)}
      ${card("Sürpriz adayı", und, `${esc(uT.name)} %${uP}${tr>1?` · bilen ${tr} kat`:""}`)}
      ${bigFav.x!==und.x?card("En net favori", bigFav, `${esc(fT.name)} %${Math.round(Math.max(bigFav.h,1-bigFav.h)*100)}`):""}</div>`;
  }
  const groups={}; for(const x of pre){ const k=timeTR(x.g.start); (groups[k] ||= []).push(x); }
  html+=`<div class="b-lb"><span>GECENİN PROGRAMI</span><span>${pre.length} maç · Türkiye saati</span></div><div class="cl-tl">${Object.entries(groups).map(([t,xs])=>`<div class="cl-tg"><b class="tnum">${t}</b><div>${xs.map(x=>{ const g=x.g, h=homeProb(g), hp2=h==null||isNaN(h)?null:Math.round(h*100);
      const ps=started(g) ? S.order.map(u=>x.D.picks[g.id]?.[u]).filter(Boolean) : [], na=ps.filter(p=>p.winner===g.away.abbr).length, nh=ps.length-na;
      const my=x.D.picks[g.id]?.[S.uid];
      return `<button type="button" class="cl-tc" data-binfo="${g.id}" data-bday="${x.d}" style="--ca:${tcol(g.away.abbr)};--ch:${tcol(g.home.abbr)}">
        <span class="tm">${bLogo(g.away,22)}<b>${escA(g.away.abbr)}</b></span>
        <span class="bar">${ps.length?`<i style="--a:${Math.round(na/ps.length*100)}%"></i><small>Lig: ${na} – ${nh}</small>`:hp2!=null?`<i style="--a:${100-hp2}%"></i><small>%${100-hp2} – %${hp2}</small>`:`<small>–</small>`}</span>
        <span class="tm r"><b>${escA(g.home.abbr)}</b>${bLogo(g.home,22)}</span>
        <em class="${my?"ok":"miss"}">${my?`Sen: ${escA(my.winner)} +${my.margin}`:"Tahmin yok"}</em></button>`; }).join("")}</div></div>`).join("")}</div>`;
  return html;
}
function clCount(t){ const ms=Math.max(0, t.getTime()-Date.now()), h=Math.floor(ms/36e5), m=Math.floor(ms%36e5/6e4), s=Math.floor(ms%6e4/1e3); return `${h}:${String(m).padStart(2,"0")}:${String(s).padStart(2,"0")}`; }
setInterval(()=>{ const el=document.getElementById("clCd"); if(!el || S.tab!=="canli") return; const t=new Date(+el.dataset.t); el.textContent=clCount(t); if(t.getTime()<=Date.now()) render(); }, 1000);
// canlı maç bölümü: birden fazla maçta şerit + seçili maçın tek kartı
function clLive(xs, title="CANLI MAÇLAR"){
  if(!xs.some(x=>x.g.id===BETA.cl.sel)){ const D=S.days[S.today], bank=D?.daily[S.uid]?.confGame; BETA.cl.sel=(xs.find(x=>(x.oid||x.g.id)===bank)||xs.find(x=>x.D.picks[x.oid||x.g.id]?.[S.uid])||xs[0]).g.id; }
  const cur=xs.find(x=>x.g.id===BETA.cl.sel);
  return `<div class="b-lb"><span>${title}</span><span>${xs.length>1?`${xs.length} maç · birine dokun`:"30 sn'de bir yenilenir"}</span></div>${clStrip(xs)}${clCard(cur)}`;
}
document.addEventListener("click", e=>{
  const t=e.target.closest("[data-clsel],[data-cltab],[data-clper],[data-clshot],[data-clpt],[data-clbt],[data-clsort],[data-clsp]"); if(!t || !BETA.on) return;
  if(t.dataset.clsort){ e.stopPropagation(); const B=(BETA.cl.bsort ||= {}), cur=B[t.dataset.g]||{k:"pts",d:-1}; B[t.dataset.g] = cur.k===t.dataset.clsort ? {k:cur.k, d:-cur.d} : {k:t.dataset.clsort, d:-1}; }
  else if("clsp" in t.dataset){ (BETA.cl.shotP ||= {})[t.dataset.key]=t.dataset.clsp; }
  else
  if(t.dataset.clsel){ BETA.cl.sel=t.dataset.clsel; }
  else if(t.dataset.cltab){ BETA.cl.tab=t.dataset.cltab; }
  else if(t.dataset.clper){ const P=(BETA.cl.pers ||= {}), gid=t.dataset.g, g=clGames().map(x=>x.g).find(x=>x.id===gid) || (BETA.box?.g?.id===gid?BETA.box.g:null), np=Math.max(1,g?.period||4,g?.away?.ls?.length||0);
    if(t.dataset.clper==="all") P[gid]=Array.from({length:np},(_,i)=>i+1);
    else { const v=+t.dataset.clper, cur=new Set(P[gid]||[np]); if(cur.has(v) && cur.size>1) cur.delete(v); else cur.add(v); P[gid]=[...cur]; } }
  else if(t.dataset.clshot){ (BETA.cl.shot ||= {})[t.dataset.key]=t.dataset.clshot; }
  else if(t.dataset.clpt){ (BETA.cl.ptab ||= {})[t.dataset.g]=t.dataset.clpt; }
  else if(t.dataset.clbt){ (BETA.cl.btab ||= {})[t.dataset.g]=t.dataset.clbt; }
  if($("#shBody")?.contains(t)) return betaBoxPaint();
  betaCanli();
});
// 1.51.0: sezon sırası (eşit puan aynı sırayı paylaşır) ve bir gecenin puanları çıkarılınca sıra
function placesOf(tot){ const r=rankOrder(tot), pl={}; let place=0; r.forEach((u,i)=>{ if(i===0 || tot[u]!==tot[r[i-1]]) place=i+1; pl[u]=place; }); return pl; }
function placesWithout(d){ const tot=seasonTotals(), p=dayPoints(d), prev={}; for(const u of S.order) prev[u]=(tot[u]||0)-(p[u]?.pts||0); return {now:placesOf(tot), before:placesOf(prev)}; }
const lastNightDay = () => S.days[S.today]?.games.some(started) ? S.today : shiftDay(S.today,-1);
// Canlı › "gece şu an bitse": gecedeki sıran, puanın, öndekiyle fark ve sezon sırana etkisi
function clMe(){
  const D=S.days[S.today]; if(!D?.games.some(g=>g.state!=="pre")) return "";
  const pts=dayPoints(S.today), me=pts[S.uid]; if(!me) return "";
  const us=S.order.filter(u=>pts[u]).sort((a,b)=>(pts[b].pts||0)-(pts[a].pts||0)), v=me.pts||0;
  const rank=1+us.filter(u=>(pts[u].pts||0)>v).length, best=pts[us[0]].pts||0, above=us.map(u=>pts[u].pts||0).filter(x=>x>v).sort((a,b)=>a-b)[0];
  const P=placesWithout(S.today), sn=P.now[S.uid], sb=P.before[S.uid];
  const done=D.games.every(g=>g.state==="post");
  const gap = rank===1 ? (us.filter(u=>(pts[u].pts||0)===v).length>1?"Liderlik paylaşılıyor":"Gecenin lideri sensin") : `Lidere ${best-v} puan${above!=null&&above!==best?` · bir üstündekine ${above-v}`:""}`;
  const ss = sn&&sb ? (sn!==sb?`Sezon sıran: ${sb}. → <b class="${sn<sb?"up":"dn"}">${sn}.</b>`:`Sezon sıran değişmiyor: <b>${sn}.</b>`) : "";
  return `<div class="b-gr cl-me"><span class="n tnum">${rank}.</span><span class="tx"><small>${done?"Gece bitti":"Gece şu an bitse"}</small><b>${us.length} kişi arasında ${rank}. sıradasın · ${v>0?"+":""}${v} puan</b><small>${gap}${ss?` · ${ss}`:""}</small></span></div>`;
}
function betaCanli(){
  betaEnsurePages(); if(S.tab=="canli") $("#view-canli")?.classList.remove("hide"); const el=$("#bcl"); if(!el) return;
  const all=clGames(), live=all.filter(x=>x.g.state==="in"), today=all.filter(x=>x.d===S.today);
  const pre=today.filter(x=>x.g.state==="pre"), post=today.filter(x=>x.g.state==="post");
  BETA.clSub = live.length ? `${live.length} maç canlı${post.length?` · ${post.length} bitti`:""}${pre.length?` · ${pre.length} sırada`:""}` : pre.length ? `Yayın öncesi · ilk maç ${timeTR(pre[0].g.start)}` : today.length ? "Bu gecenin maçları bitti" : "Bu gece maç yok";
  let html="";
  if(!live.length && !pre.length){
    html+=`<div class="b-gr cl-empty"><b>${today.length?"Bu gecenin maçları bitti":"Bu gece "+LGDE+" maç yok"}</b>
      <small>${today.length?"Gecenin özetine ya da skorlara bakabilirsin.":"Sıradaki geceye Bu gece sayfasından tahmin yapabilirsin."}</small>
      ${today.length?`<span class="cl-eb"><button type="button" class="btn primary-ish" data-bgece="${S.today}">Gece özeti ›</button><a class="btn" href="#sonuclar">Skorlar ›</a></span>`:""}</div>`;
  }
  if(!live.length && !post.length) html+=clPreview(today, pre);
  html+=clMe()+clBoard();
  if(live.length) html+=clLive(live)+clScorers();
  else if(post.length) html+=clScorers();
  const mini=(x,right)=>`<button class="b-row cl-mini" type="button" ${x.g.state==="pre"?`data-binfo="${x.g.id}"`:`data-bbox="${x.g.id}"`} data-bday="${x.d}"><span class="teams">${[x.g.away,x.g.home].map(t=>`<span class="t">${bLogo(t)}<b>${esc(t.name)}</b>${x.g.state!=="pre"?`<b class="sc tnum">${t.score??""}</b>`:""}</span>`).join("")}</span><span class="right">${right}</span></button>`;
  if(pre.length && (live.length || post.length)) html+=`<div class="b-lb"><span>SIRADAKİ MAÇLAR</span><span>Türkiye saati</span></div><div class="b-gr">${pre.map(x=>{ const p=x.D.picks[x.g.id]?.[S.uid]; return mini(x, `<b class="tnum">${timeTR(x.g.start)}</b><small class="muted">${p?`${escA(p.winner)} +${p.margin}`:"Tahmin yok"}</small>`); }).join("")}</div>`;
  if(post.length) html+=`<div class="b-lb"><span>BİTEN MAÇLAR</span><span>${post.length} maç</span></div><div class="b-gr">${post.map(x=>{ const p=x.D.picks[x.g.id]?.[S.uid], r=p?scorePick(x.g,p,x.D.daily[S.uid]?.confGame===x.g.id):null; return mini(x, `<small class="muted">${gameStatusTR(x.g)}</small>${r?bPts(r.pts):""}`); }).join("")}</div>`;
  el.innerHTML=html;
  // canlı maçların özeti eksikse hemen getir; maç önü vitrin için ihtimaller özetten gelir
  const need=[...live, ...(live.length||post.length?[]:pre.filter(x=>homeProb(x.g)==null))].filter(x=>!S.sums[x.g.id]);
  need.forEach(x=>{ if(!(BETA.cl.w ||= {})[x.g.id]){ BETA.cl.w[x.g.id]=1; loadSummary(x.g).then(()=>{ if(yTab("canli")) betaCanli(); }).catch(()=>{}).finally(()=>{ delete BETA.cl.w[x.g.id]; }); } });
}
document.addEventListener("click", e=>{
  const x=e.target.closest("[data-clx],[data-clall]"); if(!x || !BETA.on) return;
  if(x.dataset.clx){ BETA.cl.open[x.dataset.clx] = BETA.cl.open[x.dataset.clx]===false; return betaCanli(); }
  if("clall" in x.dataset){ BETA.cl.all=!BETA.cl.all; return betaCanli(); }
});

/* ====================================================== YENİ SUNUŞ (yalnız yönetici hesabında; bkz. yAc)
   İçerik ve hesap aynı fonksiyonlardan gelir; burada yalnızca nasıl gösterildiği ve dokunuşa nasıl cevap verdiği var. */
const YE = () => document.documentElement.classList.contains("yeni");
// aynı eşzamanlı çizimde tekrar tekrar istenen gece puanları; çizim bitince (microtask) boşalır, eski veri kalmaz
let yMm=null; const yMemo = () => { if(!yMm){ yMm={}; queueMicrotask(()=>{ yMm=null; }); } return yMm; };
const yGm={}; function yGunMac(day){ const a=S.arch.scores.games||{}, b=S.arch.games; if(yGm.a!==a||yGm.b!==b){ yGm.a=a; yGm.b=b; yGm.d={}; for(const e of Object.entries(a)){ const g=b[e[0]]; if(g) (yGm.d[g.day] ||= []).push(e); } } return yGm.d[day]||[]; }
/* yalnız değişen parça yenilenir: fotoğraflar titremez, süren hareketler ve kaydırma yarıda kalmaz */
function yMorph(box, html){ const t=document.createElement("template"); t.innerHTML=html; const N=t.content, k=N.cloneNode(true); if(!box._mt||!box.firstChild||box.firstChild!==box._mk) box.replaceChildren(N); else yDif(box, box._mt, N); box._mt=k; box._mk=box.firstChild; }
function yDif(L, O, N){ const lc=[...L.childNodes], oc=[...O.childNodes], nc=[...N.childNodes];
  if(L.nodeType===1&&L.classList.contains("yscs")&&lc.length===oc.length) return ySira(L, nc);
  if(lc.length!==oc.length||oc.length!==nc.length) return L.replaceChildren(...nc);
  lc.forEach((l,i)=>{ const o=oc[i], n=nc[i], f=l.nodeType===1&&(l.classList.contains("yf")||l.querySelector(".yf")); if(o.isEqualNode(n)&&!f) return; if(l.nodeType===1&&l.classList.contains("drag")) return;
    if(n.nodeType!==1||o.nodeName!==n.nodeName||l.nodeName!==o.nodeName) return l.replaceWith(n); yOz(l,o,n); yDif(l,o,n); }); }
function yOz(l, o, n){ const c=l.closest(".yf"); for(const a of n.attributes) if(o.getAttribute(a.name)!==a.value||(c&&l.getAttribute(a.name)!==a.value&&a.name!=="style")){ if(a.name==="style"){ const h=l.style.getPropertyValue("--hw"); l.setAttribute("style",a.value); if(h) l.style.setProperty("--hw",h); } else { l.setAttribute(a.name,a.value); if(a.name==="value") l.value=a.value; } }
  for(const a of [...o.attributes]) if(!n.hasAttribute(a.name)) l.removeAttribute(a.name); }
// skorer yüzleri: aynı oyuncu aynı düğme olarak kalır, sırası değişince yerine kayar
function ySira(L, nc){ const key=e=>e.dataset?.id||"son", M=new Map([...L.children].map(e=>[key(e),[e,e.offsetLeft]])), out=nc.map(n=>{ const m=n.nodeType===1&&M.get(key(n)); if(!m) return n; const e=m[0]; for(const a of n.attributes) if(e.getAttribute(a.name)!==a.value) e.setAttribute(a.name,a.value); if(e.innerHTML!==n.innerHTML){ const i=e.querySelector("img"), j=n.querySelector("img"); if(i&&j&&i.getAttribute("src")===j.getAttribute("src")) j.replaceWith(i); e.replaceChildren(...n.childNodes); } return e; });
  if(out.length===L.childNodes.length&&out.every((e,i)=>e===L.childNodes[i])) return; const x=L.scrollLeft; L.replaceChildren(...out); L.scrollLeft=x; if(yCalm.matches) return;
  for(const [e,l] of M.values()){ const d=l-e.offsetLeft; if(e.isConnected&&d&&Math.abs(d)<900) e.animate([{transform:`translateX(${d}px)`},{transform:"none"}],{duration:360*yk(),easing:"cubic-bezier(.32,.72,0,1)"}); } }
const yk = () => +getComputedStyle(document.documentElement).getPropertyValue("--k") || 1;
const yCalm = matchMedia("(prefers-reduced-motion: reduce)");
const YOUT = "cubic-bezier(.23,1,.32,1)";
const yInk = c => { const h=/^#(..)(..)(..)$/.exec(c); if(!h) return "#fff"; const l=h.slice(1).map(x=>{ x=parseInt(x,16)/255; return x<=.03928?x/12.92:((x+.055)/1.055)**2.4; }); const y=.2126*l[0]+.7152*l[1]+.0722*l[2]; return y>.205 ? "#121212" : y>.19 ? "#000" : "#fff"; };
const yVal = (g,d) => d?.winner && /^\d+$/.test(d.margin||"") ? (d.winner===g.home.abbr?1:-1)*Math.min(+d.margin, MARGIN_MAX) : 0;
const yDraft = g => { const o=S.day; S.day=S.today; const d=draftFor(g); S.day=o; return d; };
// çekme alanı: iki takım yan yana, kazanacak takıma çekilir. Hem listede hem maç kartında aynı parça
function yField(g, big){
  const d=yDraft(g), v=yVal(g,d), [ca,ch]=pairCols(g.away.abbr,g.home.abbr), hp=homeProb(g), st=started(g);
  const pct=t=>hp==null||isNaN(hp)?"":`%${t===g.home?Math.round(hp*100):100-Math.round(hp*100)}`, side=(t,s)=>{ const tier=tierOf(g,t.abbr);
    return `<span class="ys ${s}">${bLogo(t, big?44:34)}<span><b>${esc(t.name)}</b><small>${t.rec||""}${t.rec&&pct(t)?" · ":""}${pct(t)}${tier>1?` <em>+${tier}</em>`:""}</small>${big?`<small>${s==="h"?"Ev sahibi":"Deplasman"}</small>`:""}</span></span>`; };
  return `<div class="yf ${big?"big":""} ${v<0?"pa":v>0?"ph":""}" data-yg="${g.id}" style="--ca:${ca};--ch:${ch};--ia:${yInk(ca)};--ih:${yInk(ch)}">
    <i class="fl a"></i><i class="fl h"></i>${side(g.away,"a")}${side(g.home,"h")}<i class="yr"></i>
    <span class="yk" style="--v:${v}"><b>${v?(Math.abs(v)>=MARGIN_MAX?MARGIN_MAX+"+":Math.abs(v)):'<svg width="26" height="12" viewBox="0 0 26 12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="m6 1-5 5 5 5M20 1l5 5-5 5"/></svg>'}</b></span>
    <input class="yi" type="range" min="-${MARGIN_MAX}" max="${MARGIN_MAX}" value="${v}" ${st?"disabled":""} aria-label="${escA(g.away.name)}, ${escA(g.home.name)}. Kazanan ve fark" aria-valuetext="${v?`${escA((v<0?g.away:g.home).name)} ${Math.abs(v)} farkla`:"Seçilmedi"}"></div>`;
}
function yRow(g, D){
  const my=D.picks[g.id]?.[S.uid], d=yDraft(g), conf=D.daily[S.uid]?.confGame===g.id, sc=d.scorerId?d.scorerName:"";
  const x2=multOf(g)>1?`<em class="yx">${g.cup?"Kupa ":""}×2</em>`:"";
  return `<div class="yg" data-yrow="${g.id}">${yField(g)}<div class="yfoot"><button type="button" class="ysc" data-ysc="${g.id}">${sc?`${faceImg(d.scorerId,"yface")}<b>${esc(sc)}</b>${yInj(d.scorerId)?`<em class="yin">${yInj(d.scorerId)}</em>`:""}`:`<span>${d.winner?"<b>En skoreri seç</b>":"En skoreri seç"}</span>`}</button>
    <button type="button" class="ymore" data-bdeck="${g.id}" aria-label="${escA(g.away.name)}, ${escA(g.home.name)} maç kartı">${x2}${conf?'<em class="ybk">Banko</em>':""}<span class="tnum">${timeTR(g.start)}</span>${my?'<i class="ok">✓</i>':""}<i class="yc">›</i></button></div></div>`;
}
function yProg(D){
  const ns=D.games.map(g=>{ const my=D.picks[g.id]?.[S.uid], d=yDraft(g); return `<i style="--w:${my?1:d.winner?.5:0}"></i>`; }).join("");
  return `<div class="yprog"><span>${ns}</span><b class="tnum" data-ycd="${D.games[0].lock.getTime()}"></b></div>`;
}
const yTick = () => $$("[data-ycd]").forEach(e=>{ const s=Math.max(0,Math.floor((+e.dataset.ycd-Date.now())/1e3)); const t = s ? `${Math.floor(s/3600)}.${pad(Math.floor(s/60)%60)}.${pad(s%60)}` : "Kilitlendi"; if(e.firstChild) { if(e.firstChild.nodeValue!==t) e.firstChild.nodeValue=t; } else e.textContent=t; });
setInterval(()=>{ if(YE()) yTick(); }, 1000);
const yGame = id => S.days[S.today]?.games.find(g=>g.id===id);
async function ySave(g){
  const d=yDraft(g); if(!(d.winner&&d.margin&&d.scorerId) || BETA.deck){ if(!BETA.deck&&S.tab==="bugece"&&yMode()==="sahne") setTimeout(betaTonight,280*yk()); return; }
  S.day=S.today; const D=S.days[S.today], was=D.picks[g.id]?.[S.uid]&&{...D.picks[g.id][S.uid]}; await savePick(g,{quiet:true});
  if(S.tab==="bugece"){ betaTonight(); betaHead(); } betaStrip(); betaNav(BTABS[S.tab]??"");
  if(S.tab==="bugece") yKayit(g, was);
}
function yPaint(f, g, v){
  const k=f.querySelector(".yk"), a=Math.abs(v); k.style.setProperty("--v", v); f.classList.toggle("pa",v<0); f.classList.toggle("ph",v>0);
  if(v) k.firstChild.textContent = a>=MARGIN_MAX?MARGIN_MAX+"+":a;
  const o=$("#bdMo"); if(o && f.classList.contains("big") && v) o.textContent = a>=MARGIN_MAX?`${MARGIN_MAX}+ sayı`:`${a} sayı`;
}
function yCommit(f, g, v){
  const d=yDraft(g); d.winner=v<0?g.away.abbr:g.home.abbr; d.margin=String(Math.abs(v)); d.autoM=false; f.querySelector(".yi").value=v;
  if(BETA.deck){ betaDeckPaint(); return; }
  const r=f.closest("[data-yrow]"), s=r?.querySelector(".ysc span"); if(s) s.innerHTML="<b>En skoreri seç</b>";
  const pg=$(".yprog span"), i=S.days[S.today].games.findIndex(x=>x.id===g.id); if(pg?.children[i] && !S.days[S.today].picks[g.id]?.[S.uid]) pg.children[i].style.setProperty("--w",".5");
  ySave(g);
}
/* parmağı birebir izler; dikey kaydırma tarayıcıda kalır. Seçilmiş maç kilitlidir: önce dokunulur, sonra çekilir */
document.addEventListener("pointerdown", e=>{
  if(!YE() || e.button) return; const f=e.target.closest(".yf"); if(!f||e.target.closest("[data-yfd]")) return; const g=yGame(f.dataset.yg); if(!g||started(g)||yKayan()) return; yDuzYaz();
  const sn=f.classList.contains("shn"), from=yVal(g,yDraft(g)), kilit=!BETA.deck&&!!from&&yDuz!==g.id, bas=performance.now();
  let x0=e.clientX; const y0=e.clientY, xi=x0, id=e.pointerId, R=f.getBoundingClientRect(), half=R.width/2-(sn?74:44), s=Math.sign(from); let on=false, v=from, L=[];
  const mv=ev=>{ if(ev.pointerId!==id) return; const dy=ev.clientY-y0; let dx=ev.clientX-x0;
      if(!on){ if(Math.abs(dy)>8 && Math.abs(dy)*2>Math.abs(dx)) return end(); if(Math.abs(dx)<18) return; if(kilit){ end(); return yKilitli(f,g,sn); }
        on=true; x0+=Math.sign(dx)*18; dx=ev.clientX-x0; try{ f.setPointerCapture(id); }catch(_){} f.classList.add("drag"); if(yDuz===g.id) yDuzSay(); }
      let px=from/MARGIN_MAX*half+dx; if(s&&px*s<=0) px=px*s>-46?s*.01:px+s*46;   // karşı takıma geçmek belirgin bir çekiş ister
      const over=Math.max(0,Math.abs(px)-half), c=Math.max(-half,Math.min(half,px)); v=Math.round(c/half*MARGIN_MAX); if(!v) v=c<0?-1:1; L.push([performance.now(),v]);
      yPaint(f,g,v); f.querySelector(".yk").style.setProperty("--ov", Math.sign(px)*Math.sqrt(over)*1.6+"px"); },
    up=ev=>{ if(ev.pointerId!==id) return; const tap=!on, now=performance.now(); end();
      if(ev.type==="pointercancel"){ yPaint(f,g,from); return; }
      if(!tap){ const o=L.filter(p=>p[0]<=now-90).pop(); if(o&&Math.abs(o[1]-v)<=3){ v=o[1]; yPaint(f,g,v); }   // parmak kalkarken oynayan son sayı değil, durduğu sayı
        if(v===from) return; if(sn) yDuzAc(f,g,1); return yCommit(f,g,v); }
      if(now-bas>600||Math.abs(ev.clientX-xi)>12) return;
      if(kilit) return sn?yDuzAc(f,g):betaDeckOpen(g.id);
      const sd=ev.clientX<R.left+R.width/2?-1:1; if(s===sd){ if(!BETA.deck&&!sn) betaDeckOpen(g.id); return; }
      if(yDuz===g.id&&now-yDuzT<450) return;
      const m=+suggestMargin(g, sd<0?g.away.abbr:g.home.abbr)||5; v=sd*m; yPaint(f,g,v); if(sn) yDuzAc(f,g,1); setTimeout(()=>yCommit(f,g,v), 230*yk()); },
    end=()=>{ removeEventListener("pointermove",mv); removeEventListener("pointerup",up); removeEventListener("pointercancel",up); f.classList.remove("drag"); f.querySelector(".yk")?.style.setProperty("--ov","0px"); };
  addEventListener("pointermove",mv); addEventListener("pointerup",up); addEventListener("pointercancel",up);
});
/* düzeltme hali: maça dokununca açılır; kaydırınca, başka yere dokununca ya da 8 sn sonra kapanır */
let yDuz=null, yDuzT=0, yDuzY=0, yDuzS=0, yDuzB=0, yDuzF=null;
const yDuzYaz = () => { clearTimeout(yDuzB); const h=yDuzF; yDuzF=null; h?.(); };   // bekleyen − + kaydı
const yDuzSay = () => { clearTimeout(yDuzS); yDuzS=setTimeout(yDuzKap,8000); };
function yDuzAc(f, g, sessiz){ if(yDuz!==g.id){ yDuzKap(); yDuz=g.id; yDuzT=performance.now(); yDuzY=scrollY; f.classList.add("duz"); if(!sessiz) yBar("Farkı çek ya da − ve + ile ayarla."); } yDuzSay(); }
function yDuzKap(){ clearTimeout(yDuzS); yDuzYaz(); if(!yDuz) return; yDuz=null; $$(".yf.duz").forEach(x=>x.classList.remove("duz")); }
function yKilitli(f, g, sn){ yBar("Tahminin kilitli, değişmedi.", "Değiştir", ()=>sn?yDuzAc($(`.yf[data-yg="${g.id}"]`)||f,g):betaDeckOpen(g.id)); }
addEventListener("scroll", ()=>{ if(yDuz&&Math.abs(scrollY-yDuzY)>24) yDuzKap(); }, {passive:true});
document.addEventListener("pointerdown", e=>{ if(yDuz&&!e.target.closest(`.ystg[data-yrow="${yDuz}"],#ybar`)) yDuzKap(); }, true);
document.addEventListener("click", e=>{ const b=e.target.closest("[data-yfd]"); if(!b) return; const f=b.closest(".yf"), g=yGame(f.dataset.yg); if(!g||started(g)||yDuz!==g.id) return; yDuzSay();
  const o=+f.querySelector(".yi").value, s=Math.sign(o)||1, v=s*Math.max(1,Math.min(MARGIN_MAX,Math.abs(o)+ +b.dataset.yfd)); if(v===o) return; f.querySelector(".yi").value=v; yPaint(f,g,v);
  yDuzF=()=>yCommit($(`.yf[data-yg="${g.id}"]`)||f,g,v); clearTimeout(yDuzB); yDuzB=setTimeout(yDuzYaz,700); });
document.addEventListener("input", e=>{ const r=e.target.closest?.(".yi"); if(!r) return; const f=r.closest(".yf"), g=yGame(f.dataset.yg); f.classList.add("kbd"); let v=+r.value; if(!v) return; yPaint(f,g,v); });
document.addEventListener("change", e=>{ const r=e.target.closest?.(".yi"); if(!r||!+r.value) return; const f=r.closest(".yf"), id=f.dataset.yg; yCommit(f, yGame(id), +r.value); setTimeout(()=>$(`.yf[data-yg="${id}"] .yi`)?.focus({preventScroll:true}),60); });
document.addEventListener("click", e=>{
  const s=e.target.closest("[data-ysc]"), st=e.target.closest("[data-ystep]"), j=e.target.closest("[data-yj]");
  if(s){ const g=yGame(s.dataset.ysc); if(!g||started(g)) return; S.day=S.today; S.swipeReturn=false; openPlayerPicker({mode:"game", g}); }
  if(st){ const g=betaDeckGame(), d=g&&draftFor(g); if(!d?.winner||started(g)) return toast("Önce kazananı seç."); d.margin=String(Math.max(1,Math.min(MARGIN_MAX,(+d.margin||5)+ +st.dataset.ystep))); d.autoM=false; betaDeckPaint(); }
  if(j){ const h=yHeads()[+j.dataset.yj]; if(h) scrollTo({top:h.getBoundingClientRect().top+scrollY-62, behavior:yCalm.matches?"auto":"smooth"}); }
});
/* ---- ortak dokunuşlar: kayan sekme, sıralamada yerine kayan satır, uzun sayfada bölüm düğmeleri, cümle düzeni başlık */
const YSEG=".b-seg,.seg2,.pv-seg,.cl-tabs,.bb-tabs,.b-yn";
const yKey = e => (e.closest("[data-view],#sheet,#bDeck,#chat,#bHead")?.id||"")+"|"+[...e.children].map(c=>c.textContent.trim().slice(0,12)).join();
let ySegs=new Map(), yRk=new Map(), yRaf=0;
function yMeasure(){ ySegs=new Map(); $$(YSEG).forEach(s=>{ const a=s.querySelector('[aria-pressed="true"],[aria-selected="true"],.on'); if(a&&a.offsetParent) ySegs.set(yKey(s),{x:a.offsetLeft,w:a.offsetWidth}); });
  yRk=new Map(); $$(".b-rank>.b-rk[data-brk]").forEach(r=>{ if(r.offsetParent) yRk.set(r.closest("[data-view]")?.id+r.dataset.brk, r.offsetTop); }); }
document.addEventListener("click", ()=>{ if(YE()) yMeasure(); }, true);
const YAB={SAS:1,GSW:1,NYK:1,NOP:1,UTA:1,WAS:1,PHX:1,PHO:1,BRK:1,CHO:1}, yAb = w => !!w && !!(YAB[w] || (w.length>1 && w!=="NO" && w!=="SA" && TCOL()[w]));
const YUP={NBA:1,MVP:1,DPOY:1,ESPN:1,PIR:1,TR:1,LB:1};
const yCase = t => { if(!/[A-ZÇĞİÖŞÜ]{3}/.test(t) || /[a-zçğıöşü]/.test(t)) return t; let first=true; const ab=t.split(/[^A-ZÇĞİÖŞÜ]+/).some(yAb);
  return t.split(/(\s+)/).map((w,i,A)=>{ if(!w.trim()) return w; const bare=w.replace(/[^A-ZÇĞİÖŞÜ]/g,""); if(YUP[bare] || yAb(bare) || (bare.length===1 && ab)) { first=false; return w; } const num=/\d/.test(A[i-2]||""); let r=w.toLocaleLowerCase("tr"); if(first||num){ r=r.replace(/[a-zçğıöşü]/, c=>c.toLocaleUpperCase("tr")); } if(/[a-zçğıöşü]/i.test(r)) first=false; if(w==="·") first=true; return r; }).join(""); };
// başlık ve düğmelerin başındaki süs emojileri kalkar; rozetlerin kendi simgeleri ve madalyalı ödül satırları kalır
const YIK={"🔒":'<rect x="5" y="11" width="14" height="9" rx="2.5"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>',"🗓":'<rect x="4" y="5" width="16" height="15" rx="3"/><path d="M4 10h16M9 3v4M15 3v4"/>'}, YEMO=/^\s*(?:[\p{Extended_Pictographic}\u2600-\u27bf]\ufe0f?(?:\u200d\p{Extended_Pictographic}\ufe0f?)*\s*)+(?=\S)/u;
function yIko(n){ const t=n.nodeValue, p=n.parentElement; if(!/[^\x00-\u25ff]/.test(t)) return; const s=t.trim(), k=[...s][0];
  if(p.matches(".pl")){ const i=["🥇","🥈","🥉"].indexOf(s); if(i>=0) n.nodeValue=i+1; return; }
  if(p.matches(".bl-ic")&&YIK[k]){ p.innerHTML=`<svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${YIK[k]}</svg>`; return; }
  if(YEMO.test(t) && p.closest("h2,h3,h4,.sec-title,.wk-ban-h,.chip,.btn,.nx-t,.b-lb,.b-seg button") && !p.closest(".tg,.bt,.bf-ico")) n.nodeValue=t.replace(YEMO,""); }
const YHEAD=".b-lb,.sec-title,.cl-sec,.row-lbl", ySeen=new WeakSet();
const yView = () => $(`#view-${S.tab}`);
const yHeads = () => [...(yView()?.querySelectorAll(".b-lb,.sec-title")||[])].filter(h=>h.offsetParent && !h.closest(".b-gr"));
const yHH = () => $("#bHead .b-h1")?.offsetHeight||0;
function yAfter(){
  yRaf=0; if(!YE()) { $("#yjump")?.remove(); return; }
  yNight();
  // tamamı büyük harf başlıklar cümle düzenine; takım kısaltmaları ve kişi adları olduğu gibi kalır
  const ko=[]; for(const root of [yView(), $("#shBody"), $("#bDeck"), $("#bPlus")]){ if(!root) continue; const w=document.createTreeWalker(root,4); let n; while((n=w.nextNode())){ if(ySeen.has(n)) continue; ySeen.add(n); if(/[^\x00-\u25ff]/.test(n.nodeValue)) ko.push(n); const t=n.nodeValue;
    if(!/[A-ZÇĞİÖŞÜ]{3}/.test(t) || /[a-zçğıöşü]/.test(t)) continue; const p=n.parentElement, hd=p.closest(YHEAD); if(!hd && t.replace(/[^A-ZÇĞİÖŞÜ]/g,"").length<7 || p.closest(".nm,.ch-msg,.av,.th-u,.pd-nm,.bi:not(div),[style*=color]")) continue;
    const c=yCase(t); if(c!==t) n.nodeValue=p.tagName==="B"&&/\p{Ll}\s*$/u.test(n.previousSibling?"":p.previousSibling?.nodeValue||"")?c.toLocaleLowerCase("tr"):c; } } ko.forEach(yIko);
  // ekran okuyucu: bölüm adları başlık, kutular adlı
  yHeads().forEach(h=>{ if(!/^H\d$/.test(h.tagName)&&!h.hasAttribute("role")&&!h.closest("button,a")){ h.setAttribute("role","heading"); h.setAttribute("aria-level","2"); } });
  for(const [q,l] of [["#pfMail","Mail adresin"],["#pfName","Adın"],["#pfDelOk","Hesabı silmek için adını yaz"]]){ const e=$(q); if(e&&!e.ariaLabel) e.setAttribute("aria-label",l); }
  $$(YSEG).forEach(s=>{ const o=ySegs.get(yKey(s)), a=s.querySelector('[aria-pressed="true"],[aria-selected="true"],.on'); if(!o||!a||!a.offsetParent||yCalm.matches) return;
    const dx=o.x-a.offsetLeft; if(Math.abs(dx)<2) return; ySegs.delete(yKey(s));
    a.animate([{transform:`translateX(${dx}px) scaleX(${o.w/a.offsetWidth})`},{transform:"none"}],{duration:260*yk(),easing:"cubic-bezier(.77,0,.175,1)",pseudoElement:"::before"}); });
  if(!yCalm.matches) $$(".b-rank>.b-rk[data-brk]").forEach(r=>{ const k=r.closest("[data-view]")?.id+r.dataset.brk, o=yRk.get(k); if(o==null||!r.offsetParent) return; yRk.delete(k); const dy=o-r.offsetTop; if(Math.abs(dy)>2 && Math.abs(dy)<900) r.animate([{transform:`translateY(${dy}px)`},{transform:"none"}],{duration:320*yk(),easing:"cubic-bezier(.77,0,.175,1)"}); });
  // uzun sayfalar: hiçbir bölüm gizlenmez, üstteki düğmeler o bölüme götürür
  document.body.dataset.yt=S.tab;
  const H=S.tab==="bugece"?[]:yHeads(), hd=$("#bHead"), long=H.length>3 && document.documentElement.scrollHeight>innerHeight*1.7;
  const lbl=h=>{ const w=document.createTreeWalker(h,4); let n,t=""; while((n=w.nextNode())) if(/\p{L}/u.test(n.nodeValue)){ t=n.nodeValue; break; } return t.replace(/[^\p{L}\p{N}'’ .%-]/gu,"").trim().split(" · ")[0].replace(/^(.{22}\S*) .*/,"$1"); };
  const html=long&&S.tab!=="bugece"?H.map((h,i)=>`<button type="button" class="chip" data-yj="${i}">${esc(lbl(h))}</button>`).join(""):""; let j=$("#yjump");
  if(!html) j?.remove(); else { if(!j){ document.body.insertAdjacentHTML("beforeend",'<nav class="yjump" id="yjump" aria-label="Bölümler"></nav>'); j=$("#yjump"); } if(j._h!==html){ j.innerHTML=html; j._h=html; } }
  yPaintBands(); yOdakIz(); if(S.uid) yTelefon();
  ySpy(); yTick(); yObs.takeRecords();   // kendi yazdıklarını yeniden dinlemesin
}
function ySpy(){ const j=$("#yjump"); if(!j) return; j.classList.toggle("on", scrollY>220); const top=80; let k=0; yHeads().forEach((h,i)=>{ if(h.getBoundingClientRect().top<top) k=i; });
  if(j._k===k && j.children[k]?.getAttribute("aria-current")) return; j._k=k; [...j.children].forEach((c,i)=>i===k?c.setAttribute("aria-current","true"):c.removeAttribute("aria-current")); const c=j.children[k]; if(c) j.scrollLeft=c.offsetLeft-j.clientWidth/2+c.offsetWidth/2; }
addEventListener("scroll", ()=>{ if(YE()) requestAnimationFrame(ySpy); }, {passive:true});
const yQ = () => { if(!yRaf){ yRaf=1; queueMicrotask(yAfter); } };
const yObs = new MutationObserver(yQ); 
/* ---- pencereler parmakla iner: başlığından tut, hızlı fırlatınca mesafe aranmaz */
document.addEventListener("pointerdown", e=>{
  if(!YE()||e.button) return; const sh=e.target.closest(".sheet,.b-plus-in"); if(!sh||S.sheetLocked) return;
  const bar=e.target.closest(".sh-bar,.yh"); if(!bar||e.target.closest("button")) return;
  const y0=e.clientY, t0=performance.now(), id=e.pointerId; let y=0; sh.style.transition="none"; try{ bar.setPointerCapture(id); }catch(_){}
  const mv=ev=>{ if(ev.pointerId!==id) return; const d=ev.clientY-y0; y=d<0?-Math.sqrt(-d)*1.4:d; sh.style.transform=`translateY(${y}px)`; },
    up=ev=>{ if(ev.pointerId!==id) return; removeEventListener("pointermove",mv); removeEventListener("pointerup",up); removeEventListener("pointercancel",up);
      const go=y>sh.offsetHeight*.35 || (y>12 && y/(performance.now()-t0)>.4); sh.style.transition=""; sh.style.transform=""; if(go) sh.closest("#bPlus") ? betaPlus(false) : closeSheet(); };
  addEventListener("pointermove",mv); addEventListener("pointerup",up); addEventListener("pointercancel",up);
});
// topuzun gidebileceği yol, alanın genişliğine göre
const yRO = new ResizeObserver(()=>$$(".yf").forEach(f=>f.style.setProperty("--hw", f.clientWidth/2-(f.classList.contains("shn")?74:44)+"px"))); 
const yMO = new MutationObserver(m=>{ if(YE()) for(const f of $$(".yf")) if(!f.style.getPropertyValue("--hw")) f.style.setProperty("--hw", f.clientWidth/2-(f.classList.contains("shn")?74:44)+"px"); });
addEventListener("pagehide", ()=>yDuzYaz());
/* pencere kapanınca odak, onu açan düğmeye döner (klavye ve ekran okuyucu) */
let ySonO=null; const YPEN="#sheet,#bPlus,#chat";
addEventListener("focusin", e=>{ if(YE()&&!e.target.closest?.(YPEN)) ySonO=e.target; });
const yOdO=new MutationObserver(L=>{ if(!YE()||!ySonO||!L.some(m=>m.target.classList.contains("hide")&&!/\bhide\b/.test(m.oldValue||""))) return;
  setTimeout(()=>{ if($$(YPEN).some(x=>!x.classList.contains("hide"))) return; const a=document.activeElement; if(a&&a!==document.body&&!a.closest(YPEN)) return; let o=ySonO;
    if(!o.isConnected){ const n=[...o.attributes||[]].find(x=>x.name.startsWith("data-")&&x.value); o=n&&document.querySelector(`[${n.name}="${CSS.escape(n.value)}"]`); } o?.focus?.({preventScroll:true}); },90); });
function yOdakIz(){ $$(YPEN).forEach(x=>{ if(!x._oi){ x._oi=1; yOdO.observe(x,{attributes:true,attributeFilter:["class"],attributeOldValue:true}); } }); }

/* ====================================================== GECE EKSENİ 
   Skorlar, Tahminler, Gece özeti ve Canlı ayrı sayfa değildir; aynı fonksiyonlar çizer, hepsi seçili gecenin altında toplanır. */
const YDAY = () => BETA.yd || S.today;
const yStarted = D => !!D?.games.some(g=>g.state!=="pre"||started(g));
// eski sayfaların kendi kendini yenilediği yerler gece sayfasında da çalışsın
function yTab(t){ if(S.tab===t) return true; if(!YE()||S.tab!=="bugece") return false; const d=YDAY(), D=S.days[d];
  return t==="canli" ? d===S.today : t==="sonuclar" ? d!==S.today || yStarted(D) : d<S.today || (d===S.today && yStarted(D)); }
const yLast = () => { const T=S.days[S.today]; if(yStarted(T)) return S.today; const g=Object.values(S.arch.games).map(x=>x.day).filter(d=>d<S.today).sort().pop(); return g||shiftDay(S.today,-1); };
function yRoute(){ // eski bağlantılar (#sonuclar, #ayrisma, #gece, #canli) ilgili geceye çıkar
  yMount(YE()); if(!YE()){ $("#yhub")?.remove(); $("#bHead").classList.remove("hide"); } for(const x of ["#ynStrip","#ynBody"]) if($(x)) $(x).hidden=!YE(); if(!YE()&&!S.rday){ S.rday=yLast(); S.thDay=yLast(); BETA.nday=yLast(); } if(!YE()||IS_EL||!["canli","sonuclar","ayrisma","gece"].includes(S.tab)) return false;
  const d = S.tab==="canli" ? S.today : S.tab==="gece" && BETA.nday ? BETA.nday : BETA.yd && BETA.yd!==S.today ? BETA.yd : yLast();
  ySet(d); history.replaceState(history.state,"","#bugece"); route(); return true; }
function ySet(d){ BETA.yd=d; S.rday=d; S.thDay=d===S.today?null:d; BETA.nday=d; }
const YHOME={results:"view-sonuclar",ayrisma:"view-ayrisma",bnt:"view-gece",bcl:"view-canli"};
function yMount(on){ const v=$("#view-bugece"); if(!v) return;
  if(on && !$("#ynBody")){ v.insertAdjacentHTML("afterbegin",`<nav id="ynStrip" aria-label="Geceler"></nav><div id="ynBody"><header id="ynHead"></header><div id="ynBands"></div></div>`); $("#ynBands").onclick=yBandClick; }
  const b=$("#ynBody"); if(!b) return; const inB=b.contains($("#results"));
  if(on && !inB){ b.append($("#bg")); for(const k in YHOME){ const e=$("#"+k); if(e) b.append(e); } ySet(YDAY()); }
  if(!on && inB){ $("#ynBands").innerHTML=""; v.append($("#bg")); for(const k in YHOME){ const e=$("#"+k); if(e) $("#"+YHOME[k]).append(e); } S.rday=yLast(); S.thDay=yLast(); BETA.nday=yLast(); } }
function yBandClick(e){ const h=e.target.closest(".ybh"); if(h){ const b=h.parentElement, on=!b.classList.contains("on"); yAcil(b,on); h.setAttribute("aria-expanded",on); on?YO.add(b.dataset.g):YO.delete(b.dataset.g); if(on&&YDAY()===S.today&&yGame(b.dataset.g)?.state==="in"&&BETA.cl.sel!==b.dataset.g){ BETA.cl.sel=b.dataset.g; betaCanli(); } return; }
  if(e.target.closest(".rg")) return window.__rg?.(e); $("#ayrisma").onclick?.(e); }
const YO=new Set();
/* gün şeridi: her gecenin altında o gece kazananların renkleri */
let ySt="";
function yStrip(){ const el=$("#ynStrip"); if(!el||!S.today) return; const by={}; for(const g of Object.values(S.arch.games)) (by[g.day] ||= []).push(tcol(g.winner||g.home.abbr));
  const T=S.days[S.today], from="20261020", key=Object.keys(S.arch.games).length+"|"+(T?.games.length||0)+"|"+isDark()+"|"+S.today+"|"+Object.values(S.days).filter(x=>x.games.length).length;
  if(ySt!==key||!el.firstChild){ ySt=key; let h="", mon=""; for(let d=from, n=0; n<420 && d<=shiftDay(S.today,45); d=shiftDay(d,1), n++){ const D=S.days[d], c = by[d] || (D?.games||[]).flatMap(g=>pairCols(g.away.abbr,g.home.abbr));
      const l = d===S.today?"Bu gece":d===shiftDay(S.today,1)?"Yarın":dayNice(d,{weekday:"short"}), m=dayNice(d,{month:"short"});
      h+=`<button type="button" data-yd="${d}" aria-label="${esc(dayNice(d))}"><span>${l}</span><b class="tnum">${+d.slice(6)}${m!==mon?` ${m}`:""}</b><i class="${c.length?"":"no"}">${c.map(x=>`<u style="background:${x}"></u>`).join("")}</i></button>`; mon=m; }
    el.innerHTML=h; el._d=""; }
  const d=YDAY(); if(el._d!==d){ const first=!el._d; el._d=d; for(const b of el.children) b.dataset.yd===d?b.setAttribute("aria-current","date"):b.removeAttribute("aria-current"); const c=el.querySelector("[aria-current]"); if(c) el.scrollTo({left:c.offsetLeft-el.clientWidth/2+c.offsetWidth/2, behavior:first||yCalm.matches?"instant":"smooth"}); } }
function yGo(d, dir){ if(d===YDAY()) return scrollTo({top:0,behavior:"smooth"}); const b=$("#ynBody"); dir ??= d>YDAY()?1:-1;
  const vt=yGec(dir,()=>{ b.style.transform=""; yGoC(d); },yGo.dx); if(!vt&&!yCalm.matches) b.animate([{transform:`translateX(${dir*46}%)`,opacity:.2},{transform:"none",opacity:1}],{duration:320*yk(),easing:"cubic-bezier(.32,.72,0,1)"}); }
function yGoC(d){ ySet(d); YO.clear(); scrollTo(0,0);
  $("#ynBands").innerHTML=""; $("#results").innerHTML=""; $("#ayrisma").innerHTML=""; $("#bnt").innerHTML="";
  const ciz=()=>{ if(yTab("sonuclar")) renderResults(); if(yTab("ayrisma")) renderAyrisma(); betaRender(); }; ciz(); loadDay(d).then(()=>{ if(YDAY()===d && S.tab==="bugece") ciz(); }).catch(()=>{}); }
/* biten, süren ve kilitlenen maç: kazananın rengi yarıyı kaplar, altında seçilen kişinin tahmini */
function yBand(g, D, d){ const lead=(g.home.score??0)-(g.away.score??0), [ca,ch]=pairCols(g.away.abbr,g.home.abbr), live=g.state!=="pre", w=live?lead:0, u=S.thFilter&&S.order.includes(S.thFilter)?S.thFilter:S.uid;
  const ps=S.order.map(x=>D.picks[g.id]?.[x]).filter(Boolean), wn=lead>0?g.home.abbr:lead<0?g.away.abbr:"", ok=ps.filter(p=>p.winner===wn).length, p=D.picks[g.id]?.[u], cf=D.daily[u]?.confGame===g.id, r=p&&live?scorePick(g,p,cf):null;
  const side=(t,s,c,on)=>`<span class="yt ${s} ${on?"":"off"}" style="--i:${yInk(c)}"><b>${esc(t.name)}</b><small class="tnum">${t.rec||""}</small></span>`;
  const st=g.state==="in"?`<em class="lv">${g.period>4?"UZ":g.period+". Ç"} ${esc(g.clock||"")}</em>`:g.state==="post"?gameStatusTR(g):timeTR(g.start), t=p&&(p.winner===g.home.abbr?g.home:g.away);
  const pick = !started(g)&&!live ? "" : p?`${u===S.uid?"":esc(pname(u))+": "}<b>${esc(t.name)} ${esc(p.margin)}</b>, ${esc(bSur(p.scorerName))}${cf?" ★":""}`:`${u===S.uid?"Tahminin yok":esc(pname(u))+" seçmedi"}`;
  const on0=!live||w<=0, on1=!live||w>=0;
  return `<${live||started(g)?`button type="button" class="ybh" aria-expanded="${YO.has(g.id)}"`:`button type="button" class="ybh" data-binfo="${g.id}" data-bday="${d}"`}><span class="ybc ${live?"":"pre"}"><i class="a ${on0?"":"off"}" style="background:${ca}"></i><i class="h ${on1?"":"off"}" style="background:${ch}"></i>${side(g.away,"a",ca,on0)}${live?`<span class="ys1 tnum ${on0?"":"off"}" style="--i:${yInk(ca)}">${g.away.score??""}</span><span class="ys2 tnum ${on1?"":"off"}" style="--i:${yInk(ch)}">${g.home.score??""}</span>`:`<span class="ytm tnum">${timeTR(g.start)}</span>`}${side(g.home,"h",ch,on1)}</span>
    ${live||started(g)?`<span class="ybf"><span class="ypk">${pick}</span>${multOf(g)>1?`<em class="yx">${g.cup?"Kupa ":""}×2</em>`:""}<span class="tnum">${st}</span>${live&&ps.length?`<span class="tnum">${ok}/${ps.length} bildi</span>`:""}${r?`<b class="ypt ${r.pts>0?"p":r.pts<0?"m":""}">${r.pts>0?"+":""}${r.pts}</b>`:""}</span>`:""}</button>`; }
function yNight(){ if(S.tab!=="bugece"||!$("#ynBody")||IS_EL) return; const d=YDAY(), D=S.days[d], B=$("#ynBands"); yStrip();
  const st=yStarted(D), all=D?.games||[], n=all.length, body=$("#ynBody");
  body.dataset.st = !D?"load":!n?"bos":d===S.today&&!st?"on":d>S.today?"ileri":all.some(g=>g.state==="in")?"canli":"son"; body.dataset.gun=d===S.today?"bu":"";
  const T=d===S.today?"Bu gece":d===shiftDay(S.today,-1)?"Dün gece":d===shiftDay(S.today,1)?"Yarın":dayNice(d,{day:"numeric",month:"long"});
  const sub=d===S.today&&n?(BETA.sub||""):`${dayNice(d,Math.abs(parseYmd(d)-parseYmd(S.today))<2*864e5?{day:"numeric",month:"long",weekday:"long"}:{weekday:"long"})}${D?` · ${n?n+" maç":"Maç yok"}`:""} · ABD tarihi`;
  const hh=`<span><h1>${T}</h1><small>${sub}</small></span>${d!==S.today?`<button type="button" class="chip" data-yd="${S.today}">Bu gece</button>`:""}${elVisible()?`<button class="b-ib b-el" data-b="el" type="button" aria-label="EuroLeague moduna geç">EL</button>`:""}<button type="button" class="yeski" data-p="old" aria-label="Eski görünüme dön">Eski</button><button class="b-ib" data-b="search" type="button" aria-label="Ara">${bic("srch",20)}</button>`;
  const H=$("#ynHead"); if(H._h!==hh){ H.innerHTML=hh; H._h=hh; }
  yBos(D&&!n?d:""); yMe(); yRenk();
  if(!D) return; const ns=all.filter(g=>S.sums[g.id]?.data).length+"|"+all.map(g=>(g.home.score??"")+g.state).join(); if(B._ns!==d+ns){ B._ns=d+ns; if(st) setTimeout(()=>{ if(YDAY()===d&&yTab("ayrisma")){ renderAyrisma(); betaNight(); } },0); }
  const o={in:0,post:1,pre:2}, G=all.filter(g=>d!==S.today||g.state!=="pre"||started(g)).sort((a,b)=>o[a.state]-o[b.state]||a.start-b.start), ids=G.map(g=>g.id).join();
  if(B._ids!==d+ids||B.children.length!==G.length){ B.innerHTML=G.map(g=>`<div class="yb ${YO.has(g.id)?"on":""}" data-g="${g.id}"><div class="ybs"></div><div class="x"><div><div class="scl"></div><div class="sfo"></div><div class="srg"></div></div></div></div>`).join(""); B._ids=d+ids; }
  G.forEach((g,i)=>{ const w=B.children[i], s=w.querySelector(".ybs")||w.querySelector(".ybh"), h=yBand(g,D,d); if(w._h!==h){ w._h=h; s.outerHTML=h; } });
  // puanı son üç dakikada değişenlerin ▲▼ işareti gecenin puan tablosunda görünür (yalnız ilk 6 kişi değil, herkes)
  if(d===S.today&&BETA.cl?.cur){ const C=BETA.cl; $$("#bnt .b-rk").forEach(r=>{ const u=r.dataset.brk||r.dataset.bpu||r.dataset.blt, p=C.prev?.[u], v=C.cur[u], on=p!=null&&p!==v&&Date.now()-(C.chAt[u]||0)<18e4, o=r.querySelector(":scope>.nm .cl-ch"); if(!on) return o?.remove(); const t=(v>p?"▲":"▼")+Math.abs(v-p); if(o?.textContent===t) return; o?.remove(); r.querySelector(":scope>.nm b")?.insertAdjacentHTML("beforeend",` <i class="cl-ch ${v>p?"up":"dn"}">${t}</i>`); }); }
  // canlı maçın kartı (akış, periyotlar, istatistik, tahminler) o maçın bandının içinde açılır; seçili canlı maç ilk gelişte açıktır
  { const c=$("#bcl .cl-g"), id=BETA.cl?.sel, w=c&&d===S.today&&B.querySelector(`[data-g="${id}"]`); if(w){ $$("#ynBands .scl").forEach(x=>{ if(!w.contains(x)) x.replaceChildren(); }); w.querySelector(".scl").replaceChildren(c); if(!yNight.o){ yNight.o=1; YO.add(id); w.classList.add("on"); w.querySelector(".ybh").setAttribute("aria-expanded",true); } } }
  $$("#results .rg[data-g]").forEach(r=>{ const w=B.querySelector(`[data-g="${r.dataset.g}"] .srg`); if(w) w.replaceChildren(r); });
  $$("#ayrisma .faceoff").forEach(f=>{ const id=f.querySelector("[data-box]")?.dataset.box, w=id&&B.querySelector(`[data-g="${id}"] .sfo`); if(w) w.replaceChildren(f); }); }
/* maçsız gece: boş sayfa yerine en yakın iki maçlı gece */
function yBos(d){ let b=$("#ynBos"); if(!d) return b?.remove(); const has=x=>S.days[x]?.games.length||Object.values(S.arch.games).filter(g=>g.day===x).length, near=k=>{ for(let x=shiftDay(d,k),i=0;i<14;i++,x=shiftDay(x,k)) if(has(x)) return x; }, p=near(-1), q=near(1);
  const bt=(x,l)=>x?`<button type="button" data-yd="${x}"><small>${l}</small><b>${x===S.today?"Bu gece":dayNice(x,{day:"numeric",month:"long"})}</b><small>${has(x)} maç</small></button>`:"", h=`<p>Bu gece NBA'de maç oynanmadı.</p><div>${bt(p,"Önceki")}${bt(q,"Sonraki")}</div>`.replace("Bu gece NBA'de maç oynanmadı", d>=S.today?"NBA'de maç yok":"NBA'de maç oynanmadı");
  if(!b){ $("#ynBands").insertAdjacentHTML("beforebegin",'<div id="ynBos"></div>'); b=$("#ynBos"); } if(b._h!==h){ b.innerHTML=h; b._h=h; } }
document.addEventListener("click", e=>{ const b=e.target.closest("[data-yd]"); if(b) yGo(b.dataset.yd); const h=e.target.closest("[data-yh]"); if(h){ const [t,s]=h.dataset.yh.split("/"); if(s) S.nba.sub=s; if(location.hash==="#"+t){ render.nbaAt=0; route(); } else { BETA.navDepth=(BETA.navDepth||0)+1; location.hash="#"+t; } scrollTo(0,0); } });
/* yana kaydırınca gece değişir; maç alanı ve kendi içinde kayan şeritler kendi hareketini korur */
document.addEventListener("pointerdown", e=>{ if(!YE()||e.button||S.tab!=="bugece"||e.pointerType==="mouse") return; const b=e.target.closest("#ynBody"); if(!b||e.target.closest(".yf,.yscs,.yix,input,.chips,.b-chips,.b-seg,table,.ls-w")) return;
  if(e.clientX<24||e.clientX>innerWidth-24||yKayan()) return;
  const x=e.clientX,y=e.clientY,id=e.pointerId,t=performance.now(); let on=0,dx=0; const mv=m=>{ if(m.pointerId!==id) return; dx=m.clientX-x; const dy=m.clientY-y; if(!on){ if(Math.abs(dy)>10&&Math.abs(dy)*2>Math.abs(dx)) return end(); if(Math.abs(dx)<20) return; on=1; } b.style.transform=`translateX(${dx*.85}px)`; },
    up=m=>{ if(m.pointerId!==id) return; end(); if(!on) return; addEventListener("click",ev=>{ ev.stopPropagation(); ev.preventDefault(); },{capture:true,once:true}); setTimeout(()=>dispatchEvent(new Event("yclr")),0);
      if(m.type!=="pointercancel"&&(Math.abs(dx)>140||(Math.abs(dx)>70&&Math.abs(dx)/(performance.now()-t)>.6))){ const k=dx<0?1:-1, bt=$(`#ynStrip [data-yd="${shiftDay(YDAY(),k)}"]`); if(bt){ yGo.dx=dx*.85; yGo(bt.dataset.yd,k); yGo.dx=0; return; } b.style.transform=""; }
      const f=b.style.transform; b.style.transform=""; if(f) b.animate([{transform:f},{transform:"none"}],{duration:240*yk(),easing:YOUT}); },
    end=()=>{ removeEventListener("pointermove",mv); removeEventListener("pointerup",up); removeEventListener("pointercancel",up); };
  addEventListener("pointermove",mv); addEventListener("pointerup",up); addEventListener("pointercancel",up); });
/* dört yer: Gece, Lig, NBA, Sen */
const YPAR={puan:"sira",uzun:"uzun",lb:"menu",nba:"nba",takim:"nba",takas:"nba",profil:"sen",rozetler:"sen",ayarlar:"sen",bugece:"gece"};
function yNav(nLive, chatN){ return yDock(nLive, chatN); const c=YPAR[S.tab]||"", cur=k=>c===k?'aria-current="page"':"";
  $("#bNav").innerHTML=`<div class="in"><a href="#bugece" ${cur("gece")} data-yg>Gece${nLive?`<i class="b-live">${nLive}</i>`:""}</a><a href="#puan" ${cur("lig")}>Lig${chatN?'<i class="b-dot"></i>':""}</a><a href="#nba" data-yh="nba/puan" ${cur("nba")}>NBA</a><button type="button" data-b="me" ${cur("sen")}>Sen</button></div>`; }
document.addEventListener("click", e=>{ const a=e.target.closest("a[data-yg]"); if(!a||!YE()) return; e.preventDefault(); if(S.tab==="bugece") return yGo(S.today); yGec(0,()=>{ if(BETA.yd!==S.today) ySet(S.today); location.hash="bugece"; }); }, true);
const YSUB={puan:"Puan durumu",kupa:"NBA Kupası",lider:"Liderler",takim:"Takımlar",oyuncu:"Oyuncular"};
function yHead(T, sub){ return yHeadV(T[0], sub); const t=S.tab, nb=t==="nba"&&S.nba.sub!=="puan", own=betaProfU()===S.uid, hub=t==="puan"||(t==="nba"&&!nb)||(t==="profil"&&own), h=$("#bHead");
  h.classList.toggle("hide", t==="bugece"); if(t==="bugece"){ $("#yhub")?.remove(); h.innerHTML=""; return; }
  const ttl=t==="puan"?"Lig":nb?YSUB[S.nba.sub]:t==="takim"?"Takımım":t==="profil"&&own?"Sen":T[0], up={uzun:"puan",lb:"puan",takim:"nba/puan",takas:"nba/puan",nba:"nba/puan",ayarlar:"",rozetler:""}[t];
  h.innerHTML=`<div class="b-h1">${hub?"":up?`<button class="b-ib" data-yh="${up}" type="button" aria-label="Geri">${bic("back",20,2.4)}</button>`:`<button class="b-ib" data-b="back" type="button" aria-label="Geri">${bic("back",20,2.4)}</button>`}<span class="t"><b class="${ttl.length>10?"uz":""}">${ttl}</b>${sub&&sub!==ttl?`<small>${sub}</small>`:""}</span><button class="b-ib" data-b="search" type="button" aria-label="Ara">${bic("srch",20)}</button></div>`;
  const n=$("#chatN"), cn=n&&!n.classList.contains("hide")?n.textContent:"", lt=betaLtDue?.(), go=(a,l,s="")=>`<button type="button" ${a}><b>${l}</b><small>${s}</small></button>`, fav=S.players[S.uid]?.favTeam;
  const html=!hub?"":t==="puan"?go('data-yh="uzun"',"Uzun vade",lt?"Kilitleniyor":"Hafta, ay, sezon")+go('data-p="chat"',"Sohbet",cn?esc(cn)+" yeni":"Lig ve özel mesajlar")+go('data-yh="lb"',"LetterBasket","Ligin maç günlüğü")+go('data-p="inv"',"Davet et","Arkadaşını çağır")
    :t==="nba"?go('data-yh="takim"',"Takımım",fav?esc(ALLP?.teams.find(x=>x.a===fav)?.n||fav):"Takımını seç")+go('data-yh="nba/lider"',"Liderler","Sayı, ribaund, asist")+go('data-yh="nba/oyuncu"',"Oyuncular","Formda olanlar, arama")+go('data-yh="nba/takim"',"Takımlar","30 takım")+go('data-yh="nba/kupa"',"NBA Kupası","Gruplar ve eleme")+go('data-yh="takas"',"Takas","Takas makinesi")
    :go('data-p="badges"',"Rozetler",`${badgesOf(S.uid).filter(x=>x.n).length} rozet`)+go('data-p="set"',"Ayarlar","Tema, mail, otomatik tahmin")+go('data-p="score"',"Puanlama","Örneklerle")+go('data-p="rules"',"Kurallar")+go('data-p="news"',"Yenilikler","Sürüm "+VERSION)+go('data-p="req"',"İstek / sorun","Bize yaz")+go('data-p="theme"',isDark()?"Açık tema":"Koyu tema")+go('data-p="old"',"Eski görünüm");
  let b=$("#yhub"); if(!html) return b?.remove(); if(!b){ h.insertAdjacentHTML("afterend",'<div id="yhub"></div>'); b=$("#yhub"); } if(b._h!==html){ b.innerHTML=html; b._h=html; } }
/* takım rengi: kişi satırı favori takımının (yoksa en çok bildiği takımın) renginde, lig tablosu takımın kendi renginde */
let yTm={k:""}; function yTeamOf(u){ const k=Object.keys(S.arch.scores?.games||{}).length+""; if(yTm.k!==k){ yTm={k}; const C={}; for(const row of Object.values(S.arch.scores?.games||{})) for(const [x,v] of Object.entries(row)) if(v.pick&&v.w>0){ (C[x] ||= {}); C[x][v.pick.w]=(C[x][v.pick.w]||0)+1; } for(const x in C) yTm[x]=Object.entries(C[x]).sort((a,b)=>b[1]-a[1])[0][0]; } return S.players[u]?.favTeam||yTm[u]||""; }
const yCol = a => { const c=tcol(a); return /^#/.test(c)?(isDark()&&lum(c.slice(1))<.022?"#"+(TCOL()[a]?.[1]||"3a3a3e"):c):"#6b6b70"; };
function yOver(r, c, w){ const k=c+w+r.childElementCount; r.classList.add("yov"); let o=r.querySelector(":scope>.yo"); const src=[...r.children].filter(x=>x!==o).map(x=>x.outerHTML).join(""); const h=k+src; if(o&&o._h===h) return; if(!o){ o=document.createElement("span"); o.className="yo"; o.setAttribute("aria-hidden","true"); r.append(o); } o._h=h; o.innerHTML=src.replace(/ id="[^"]*"/g,""); o.style.cssText=`background:${c};color:${yInk(c)};clip-path:inset(0 ${((1-w)*100).toFixed(1)}% 0 0)`; }
function yPaintBands(){
  $$(".b-rank").forEach(L=>{ const R=[...L.children].filter(x=>x.matches(".b-rk")), num=r=>Math.max(0,parseFloat((r.querySelector(".pt b")?.textContent||"0").replace("+","").replace(",","."))||0), mx=Math.max(1,...R.map(num)); R.forEach(r=>{ const u=r.dataset.brk||r.dataset.bpu||r.dataset.blt; if(u) yOver(r, yTeamOf(u)?yCol(yTeamOf(u)):(isDark()?"#333337":"#d9d9d6"), Math.max(.03,num(r)/mx)*.78); }); });
  yLadder(); yAfterTonight();
  $$("button.st-r[data-tp]").forEach(r=>{ const p=parseFloat("0"+(r.querySelector(".st-pct")?.textContent||"0").replace(",",".")); const c=yCol(r.dataset.tp); r.classList.add("yst2"); r.style.setProperty("--tc",c); r.style.setProperty("--ti",yInk(c)); r.style.setProperty("--p",Math.min(1,p)); });
  $$(".cup-r[data-tp]").forEach(r=>{ if(r._c) return; r._c=1; const c=yCol(r.dataset.tp); r.style.setProperty("--tc",c); r.style.setProperty("--ti",yInk(c)); });
  $$(".pvr-r").forEach(r=>{ const a=r.querySelector("b")?.textContent.trim(); if(TCOL()[a]||TCOL()[{SAS:"SA",GSW:"GS",NYK:"NY",NOP:"NO",UTA:"UTAH",WAS:"WSH"}[a]]) r.style.setProperty("--tc", yCol(TCOL()[a]?a:{SAS:"SA",GSW:"GS",NYK:"NY",NOP:"NO",UTA:"UTAH",WAS:"WSH"}[a])); });
  $$(".tg,.pvr-r").forEach(r=>{ const c=getComputedStyle(r).backgroundColor.match(/\d+/g); if(c&&!r._t){ r._t=1; r.style.setProperty("--ti", yInk("#"+c.slice(0,3).map(x=>(+x).toString(16).padStart(2,"0")).join(""))); } });
  const pc=$("#view-profil .bq-card"); if(pc&&S.tab==="profil"){ const a=yTeamOf(betaProfU()), c=a?yCol(a):""; if(c){ pc.style.setProperty("--tc",c); pc.style.setProperty("--ti",yInk(c)); } }
  { const c=$("#takim .pc-cover.team"), hd=$("#takim .pc-head.on-cover"); if(c&&hd){ const m=getComputedStyle(c).backgroundColor.match(/\d+/g); if(m){ const x="#"+m.slice(0,3).map(v=>(+v).toString(16).padStart(2,"0")).join(""); hd.style.setProperty("--tc",x); hd.style.setProperty("--ti",yInk(x)); } } }
  document.body.dataset.inj = /⚠|oynamayacak/i.test($("#bStrip")?.textContent||"") ? "1" : ""; }

/* ---- geçişler: eski ve yeni sayfa birlikte kayar. Tarayıcı ikisinin görüntüsünü kendi taşır; dokunma hiç kilitlenmez, yeni bir geçiş eskisini hemen bitirir.
   dir: 1 ileri, -1 geri, 0 yer değiştirme (alt çubuk, kısa solma). Destek yoksa 0 döner ve iş hemen yapılır */
function yGec(dir, fn, dx=0){ const R=document.documentElement; if(!document.startViewTransition||yCalm.matches||document.hidden||BETA.plus||IS_EL){ fn(); return false; }
  R.dataset.yv=dir>0?"ileri":dir<0?"geri":"yer"; R.style.setProperty("--yx",Math.round(dx||0)+"px");
  const t=document.startViewTransition(()=>{ const h=location.hash; fn(); return location.hash===h?undefined:new Promise(r=>{ const k=()=>{ removeEventListener("hashchange",k); clearTimeout(z); r(); }, z=setTimeout(k,250); addEventListener("hashchange",k); }); });
  yGec.t=t; t.ready.catch(()=>{}); t.updateCallbackDone.catch(e=>console.error(e)); t.finished.catch(()=>{}).then(()=>{ if(yGec.t===t) delete R.dataset.yv; }); return true; }
/* maç bandı: açılan parça yerleşir, altındakiler yalnız kaydırılarak yerine gelir; yarıda tersine çevrilebilir */
function yAcil(w, on){ const x=w.querySelector(":scope>.x"), h0=w._h2||0; let o=w.classList.contains("on")||w.classList.contains("ac")?x.offsetHeight:0; if(w._an){ const m=new DOMMatrix(getComputedStyle(w._an[0].effect.target).transform); o=h0+m.m42; w._an.forEach(a=>a.cancel()); w._an=null; }
  w.classList.toggle("on",on); w.classList.add("ac"); const h=x.offsetHeight, to=on?h:0, dur=yCalm.matches?0:Math.max(200,Math.min(380,180+Math.abs(to-o)*.35))*yk(), sif=()=>{ w._an=null; w.classList.remove("ac"); }; w._h2=h; if(!dur||!h) return sif();
  const y=w.getBoundingClientRect().bottom-1, C=[...w.parentElement.children,...$$("#bnt>.b-wrap>*,#ayrisma>*,#bcl>*,#bg>.b-wrap>*")].filter(e=>{ if(e===w) return false; const r=e.getBoundingClientRect(); return r.height&&r.top>=y&&r.top<innerHeight+h; }), op={duration:dur,easing:"cubic-bezier(.32,.72,0,1)",fill:"both"};
  const A=[x.firstElementChild.animate([{transform:"none",clipPath:`inset(0 0 ${Math.max(0,h-o)}px 0)`},{transform:"none",clipPath:`inset(0 0 ${h-to}px 0)`}],op),...C.map(e=>e.animate([{transform:`translateY(${o-h}px)`},{transform:`translateY(${to-h}px)`}],op))]; if(C.length) A.push(A.shift());
  w._an=A; A[0].onfinish=()=>{ if(w._an!==A) return; sif(); A.forEach(a=>a.cancel()); }; }
// açılış ekranının renkleri: bu gecenin ilk maçı, yoksa favori takım
function yRenk(){ const g=S.days[S.today]?.games[0], f=S.players[S.uid]?.favTeam, c=g?pairCols(g.away.abbr,g.home.abbr):f?[yCol(f),"#121212"]:null; if(!c) return; const v=JSON.stringify([c[0],c[1],yInk(c[0]),yInk(c[1])]); if(yRenk.v!==v){ yRenk.v=v; lsSet("yeniAc",v); } }
// geçiş sürerken dokunulursa geçiş hemen biter ve dokunuş altındaki düğmeye gider
document.addEventListener("pointerdown", e=>{ const t=yGec.t; if(!t||!document.documentElement.dataset.yv||!YE()) return; yGec.k=e.target===document.documentElement?performance.now():0; t.skipTransition(); }, true);
document.addEventListener("click", e=>{ if(!yGec.k||e.target!==document.documentElement&&e.target!==document.body) { yGec.k=0; return; } const y=performance.now()-yGec.k<700; yGec.k=0; const el=y&&document.elementFromPoint(e.clientX,e.clientY); if(el&&el!==document.documentElement&&el!==document.body){ e.stopPropagation(); el.dispatchEvent(new MouseEvent("click",{bubbles:true,cancelable:true,clientX:e.clientX,clientY:e.clientY})); } }, true);

/* ====================================================== iç sayfalar: maç, oyuncu, takım */
// renk zeminde kaybolmasın (koyu temada lacivert, açık temada beyaz takımlar)
const yVis = c => { let h=/^#(..)(..)(..)$/.exec(c); if(!h) return c; let v=h.slice(1).map(x=>parseInt(x,16)); const dk=isDark(), L=()=>lum(v.map(x=>Math.round(x).toString(16).padStart(2,"0")).join(""));
  for(let i=0;i<12 && (dk?L()<.055:L()>.62);i++) v=v.map(x=>dk?x+(255-x)*.12:x*.9); return "#"+v.map(x=>Math.round(x).toString(16).padStart(2,"0")).join(""); };
const yD1 = x => (Math.round(x*10)/10).toFixed(1).replace(".",","), yMA = v => String(v||"0-0").split("-").map(x=>+x||0);
const YTABS=[["box","Box score"],["ozet","Özet"],["per","Periyot"],["ist","İstatistik"],["tah","Tahminler"]];
const yCols = g => { const [a,h]=pairCols(g.away.abbr,g.home.abbr), A=/^#/.test(a)?yVis(a):"#77777c", H=/^#/.test(h)?yVis(h):"#77777c"; return {a:A,h:H,ia:yInk(A),ih:yInk(H)}; };

function yBoxHead(g){
  const c=yCols(g), d=(g.home.score??0)-(g.away.score??0), pre=g.state==="pre", w=pre||!d?"":d>0?"h":"a", nq=Math.max(g.away.ls?.length||0,g.home.ls?.length||0,pre?0:4);
  const half=(t,s)=>`<span class="yhs ${s} ${w===s?"win":""}"><span class="tm">${bLogo(t,34)}<span><b>${esc(t.name)}</b><small>${t.rec||""}</small></span></span><strong class="tnum">${t.score??"–"}</strong></span>`;
  const q=nq?`<div class="yqs" style="--n:${nq}" role="table" aria-label="Çeyrek çeyrek skor"><span class="hd" role="row"><i role="cell">${esc(gameStatusTR(g))}</i>${Array.from({length:nq},(_,i)=>`<i role="columnheader">${i<4?i+1+".":"UZ"+(i>4?i-3:"")}</i>`).join("")}</span>${[["a",g.away,g.home],["h",g.home,g.away]].map(([s,t,o])=>`<span class="${s}" role="row"><i role="rowheader">${escA(t.abbr)}</i>${Array.from({length:nq},(_,i)=>{ const x=t.ls?.[i], y=o.ls?.[i]; return `<b role="cell" class="tnum ${x!=null&&y!=null&&+x>+y?"w":""}">${esc(x??"–")}</b>`; }).join("")}</span>`).join("")}</div>`:"";
  return `<h3 id="shTitle" class="sr">${esc(g.away.name)} ${g.away.score??""}, ${esc(g.home.name)} ${g.home.score??""}</h3><div class="yhm ${w}" style="--ca:${c.a};--ch:${c.h};--ia:${c.ia};--ih:${c.ih}"><i class="bg"></i>${half(g.away,"a")}${half(g.home,"h")}</div>${q}`;
}
const yBoxWrap = (g,head,tab,pane,facts) => { const c=yCols(g); return `<div class="bb ybx" data-g="${g.id}" style="--ca:${c.a};--ch:${c.h};--ia:${c.ia};--ih:${c.ih}"><div class="ytop">${head}<div class="yfc">${facts}</div></div>
  <div class="ytabs" role="tablist" aria-label="Maç ayrıntısı" style="--i:${Math.max(0,YTABS.findIndex(x=>x[0]===tab))}">${YTABS.map(([k,l])=>`<button type="button" role="tab" aria-selected="${tab===k}" data-bxt="${k}">${l}</button>`).join("")}<i class="ln" aria-hidden="true"></i></div>
  <div class="ypan"><div class="ypn cl-body">${pane}</div></div></div>`; };
// yüklenirken pencere son boyunda açılır: skor zaten belli, yalnız ayrıntı beklenir
const yBoxSkel = g => yBoxWrap(g, yBoxHead(g), BETA.box?.tab||"box", `<div class="ysk" aria-hidden="true">${"<i></i>".repeat(9)}</div><p class="sr">Yükleniyor…</p>`, BX2([["Ligin seçimi","–","&nbsp;"],["Fark","–","&nbsp;"],["En skorer","–","&nbsp;"]]));

function yBoxFacts(g,s,D,bp){
  const lead=(g.home.score??0)-(g.away.score??0), w=lead>0?g.home:lead<0?g.away:null, ps=S.order.map(u=>D?.picks?.[g.id]?.[u]).filter(Boolean), na=ps.filter(p=>p.winner===g.away.abbr).length;
  const top=Math.max(0,...bp.map(p=>p.pts)), tp=bp.filter(p=>p.pts===top&&top>0);
  return BX2([["Ligin seçimi",`${escA(g.away.abbr)} ${na}–${ps.length-na} ${escA(g.home.abbr)}`,`${ps.length} tahmin`],["Fark",w?`${escA(w.abbr)} +${Math.abs(lead)}`:"Eşit",g.state==="post"?"maç sonu":"şu an"],["En skorer",tp.length?`${esc(tp.map(p=>bSur(p.name)).join(", "))} ${top}`:"–",tp.length?escA(tp[0].team):""]]);
}
// iki takımın en iyileri yüz yüze
function yDuel(g,bp){
  const best=(ab,k)=>{ const r=bp.filter(p=>p.team===ab).sort((x,y)=>y[k]-x[k]||y.pts-x.pts)[0]; return r&&r[k]>0?r:null; };
  const rows=[["pts","Sayı"],["reb","Ribaund"],["ast","Asist"],["stl","Top çalma"],["blk","Blok"]].map(([k,l])=>[k,l,best(g.away.abbr,k),best(g.home.abbr,k)]).filter(r=>r[2]||r[3]);
  if(!rows.length) return "";
  const side=(p,k,s,o)=>p?`<button type="button" class="${s} ${p[k]>=(o?.[k]||0)?"w":""}" data-ath="${escA(p.id)}" data-athn="${escA(p.name)}">${faceImg(p.id,"yface")}<span>${esc(bSur(p.name))}</span><b class="tnum">${p[k]}</b></button>`:`<span class="${s} yok">–</span>`;
  return `<div class="cl-sec">EN İYİLER <small>oyuncuya dokun, aç</small></div><div class="yduel">${rows.map(([k,l,a,h])=>`<div>${side(a,k,"a",h)}<small>${l}</small>${side(h,k,"h",a)}</div>`).join("")}</div>`;
}
function yBoxTable(g,bp,B){
  const t=g[B.side], rows=bp.filter(p=>p.team===t.abbr).sort((a,b)=>(b.starter-a.starter)||(b.pts-a.pts)), st=rows.filter(p=>p.starter), bn=rows.filter(p=>!p.starter), top=Math.max(1,...bp.map(p=>p.pts)), sd=B.side==="away"?"a":"h";
  const ek=p=>[p.stl&&`${p.stl} top çalma`,p.blk&&`${p.blk} blok`,p.to&&`${p.to} top kaybı`,p.pf&&`${p.pf} faul`].filter(Boolean).join(" · ");
  const row=p=>`<button type="button" class="ypr ${p.pts===top?"top":""}" data-ath="${p.id}" data-athn="${escA(p.name)}" style="--w:${(p.pts/top).toFixed(3)}">${faceImg(p.id,"yface")}<span class="nm"><b>${esc(p.name)}</b><small>${esc(p.min)} dk</small></span><b class="tnum p">${p.pts}</b><b class="tnum">${p.reb}</b><b class="tnum">${p.ast}</b><b class="tnum pm">${esc(p.pm||"–")}</b>
    <span class="d tnum">SA ${esc(p.fg||"0-0")} · 3S ${esc(p.tp||"0-0")} · SB ${esc(p.ft||"0-0")}${ek(p)?` · ${ek(p)}`:""}</span><i class="br"></i></button>`;
  const hd=l=>`<div class="yph"><span>${l}</span><i>SAY</i><i>RİB</i><i>AST</i><i>+/-</i></div>`, sum=k=>rows.reduce((a,p)=>a+(+p[k]||0),0), fr=k=>rows.reduce((a,p)=>{ const [m,n]=yMA(p[k]); return [a[0]+m,a[1]+n]; },[0,0]).join("-");
  return `<div class="cl-sec">BOX SCORE</div><div class="yside" role="group" aria-label="Takım">${[["away","a",g.away],["home","h",g.home]].map(([k,c,x])=>`<button type="button" class="${c}" data-bxs="${k}" aria-pressed="${B.side===k}">${bLogo(x,24)}${esc(x.name)}</button>`).join("")}</div>
    <div class="ypl ${sd}">${rows.length?`${hd("İlk beş")}${st.map(row).join("")}${bn.length?(B.all?`${hd("Yedekler")}${bn.map(row).join("")}`:"")+`<button type="button" class="ymr" data-bxall aria-expanded="${!!B.all}">${B.all?"Yedekleri gizle":`Yedekler (${bn.length} oyuncu)`}</button>`:""}
    <div class="ypr tot"><span class="nm"><b>Takım</b></span><b class="tnum p">${sum("pts")}</b><b class="tnum">${sum("reb")}</b><b class="tnum">${sum("ast")}</b><b></b><span class="d tnum">SA ${fr("fg")} · 3S ${fr("tp")} · SB ${fr("ft")} · ${sum("stl")} top çalma · ${sum("blk")} blok · ${sum("to")} top kaybı</span></div>`:`<p class="cl-none">Maç başlayınca istatistikler burada görünür</p>`}</div>
    <p class="cl-hint">SA: saha içi isabet-deneme · 3S: üçlük · SB: serbest atış · +/-: sahadayken sayı farkı</p>`;
}
// istatistik: ilk beş ve yedek katkısı, gerçek isabet, asist / top kaybı
function yDepth(g,bp){
  const f=ab=>{ const r=bp.filter(p=>p.team===ab), s=(l,k)=>l.reduce((a,p)=>a+(+p[k]||0),0), fga=r.reduce((a,p)=>a+yMA(p.fg)[1],0), fta=r.reduce((a,p)=>a+yMA(p.ft)[1],0), d=2*(fga+.44*fta), pts=s(r,"pts");
    return {st:s(r.filter(p=>p.starter),"pts"), bn:s(r.filter(p=>!p.starter),"pts"), ts:d?pts/d*100:0, at:s(r,"to")?s(r,"ast")/s(r,"to"):s(r,"ast"), ten:r.filter(p=>p.pts>=10).length, n:r.length}; };
  const a=f(g.away.abbr), h=f(g.home.abbr); if(!a.n||!h.n) return "";
  return `<div class="cl-sec">KADRO KATKISI <small>${g.state==="in"?"şu ana kadar":"bütün maç"}</small></div>${clStatRows(g,[["İlk beşten sayı",a.st,h.st,a.st,h.st],["Yedeklerden sayı",a.bn,h.bn,a.bn,h.bn],["10 sayıyı geçen oyuncu",a.ten,h.ten,a.ten,h.ten],["Gerçek isabet (TS)","%"+yD1(a.ts),"%"+yD1(h.ts),a.ts,h.ts],["Top kaybı başına asist",yD1(a.at),yD1(h.at),a.at,h.at]])}`;
}
// özet: maçın dört sayısı
function yStory(g,s){
  const M=clMoments(g,s), pts=clSeries(g,s); if(pts.length<3) return ""; const hi=pts.reduce((a,p)=>Math.abs(p.m)>Math.abs(a.m)?p:a,pts[0]);
  let run={t:null,n:0}, cur={t:null,n:0}; const by={[String(g.away.id)]:g.away,[String(g.home.id)]:g.home};
  for(const p of (s.plays||[]).filter(p=>p.scoringPlay&&p.scoreValue>0)){ const t=String(p.team?.id); if(t!==cur.t) cur={t,n:0}; cur.n+=p.scoreValue; if(cur.n>run.n) run={...cur}; }
  return `<div class="ystory"><span><b class="tnum">${M.lc}</b><small>kez liderlik değişti</small></span><span><b class="tnum">${M.ties}</b><small>kez eşitlik oldu</small></span><span><b class="tnum">${hi.m?Math.abs(hi.m):0}</b><small>en büyük fark${hi.m?`, ${esc((hi.m>0?g.home:g.away).name)}`:""}</small></span><span><b class="tnum">${run.n}-0</b><small>en uzun seri${by[run.t]?`, ${esc(by[run.t].name)}`:""}</small></span></div>`;
}
// tahminler: kim kimi seçti, tuttu mu
function yWho(g,D){
  const ps=S.order.map(u=>[u,D?.picks?.[g.id]?.[u]]).filter(x=>x[1]); if(!ps.length) return `<p class="cl-none">Ligde bu maça tahmin yapan yok.</p>`;
  const R=ps.map(([u,p])=>{ const conf=D?.daily?.[u]?.confGame===g.id; return {u,p,conf,r:scorePick(g,p,conf)}; }), n=k=>R.filter(x=>x.p.winner===g[k].abbr).length, na=n("away"), nh=n("home");
  const avg=k=>{ const l=R.filter(x=>x.p.winner===g[k].abbr).map(x=>+x.p.margin).filter(x=>x>0); return l.length?`ortalama +${yD1(l.reduce((a,b)=>a+b,0)/l.length)}`:"kimse seçmedi"; };
  const grp=k=>{ const l=R.filter(x=>x.p.winner===g[k].abbr).sort((a,b)=>b.r.pts-a.r.pts||b.p.margin-a.p.margin); return l.length?`<div class="ywg ${k==="away"?"a":"h"}"><div class="ywh">${bLogo(g[k],26)}<b>${esc(g[k].name)}</b><small>${l.length} kişi · ${avg(k)}</small></div>${l.map(({u,p,conf,r})=>`<button type="button" class="ywr" data-bpu="${u}">${avatar(u,"sm")}<span class="nm"><b>${esc(S.players[u]?.club||pname(u))}</b><small>+${esc(p.margin)} fark · ${esc(p.scorerName||"skorer yok")}${conf?` · <em>★ Banko</em>`:""}</small></span>${bPts(r.pts)}</button>`).join("")}</div>`:""; };
  return `<div class="cl-sec">LİGDE KİM NE DEDİ <small>${ps.length} kişi</small></div><div class="ysplit" role="img" aria-label="${escA(g.away.name)} ${na}, ${escA(g.home.name)} ${nh} seçim"><i class="a" style="flex:${na||.001}">${na||""}</i><i class="h" style="flex:${nh||.001}">${nh||""}</i></div>${grp("away")}${grp("home")}`;
}
function yBoxTab(tab){
  const B=BETA.box, g=B.g, s=B.s, D=S.days[betaDayOf(g)], bp=boxPlayers(s), np=Math.max(1,g.away.ls?.length||0,g.home.ls?.length||0,g.period||4), gg={...g,period:Math.max(g.period||0,np)}, has=(s?.plays||[]).length>0;
  if(tab==="box") return `${yDuel(g,bp)}${yBoxTable(g,bp,B)}${g.state==="post"?`<button class="btn b-wide" type="button" data-lbl="${g.id}">🏀 LetterBasket'te logla${lbMine(g.id)?" · "+lbFmt(lbMine(g.id).r)+" top":""}</button>`:""}`;
  if(tab==="tah"){ const T=D?.talk?.[g.id]||{}, tl=S.order.filter(u=>T[u]&&(T[u].e||T[u].t)), me=T[S.uid]||{};
    return `${yWho(g,D)}${started(g)?`<div class="cl-sec">YORUMLAR <small>${tl.length}</small></div><div class="bb-talk">${tl.map(u=>`<div class="tk">${avatar(u,"sm")}<span><b style="color:${col(u)}">${esc(pname(u))}</b>${T[u].e?` <span class="tk-e">${T[u].e}</span>`:""}${T[u].t?` ${esc(T[u].t)}`:""}</span></div>`).join("")||`<p class="cl-none">Henüz yorum yok.</p>`}<div class="b-chips">${TALK_EMOJI.map(e=>`<button class="chip" type="button" data-btk="${e}" aria-pressed="${me.e===e}">${e}</button>`).join("")}<button class="chip" type="button" data-btkw>${me.t?"Yorumunu değiştir":"✍ Yorum yaz"}</button></div></div>`:""}`; }
  if(tab==="ist") return (has||s?.boxscore?.teams?.length>1) ? clStats(gg,s).replace(/<div class="cl-sec">EN VERİMLİLER/, m=>yDepth(g,bp)+m) : `<p class="cl-none">Bu maçın istatistikleri henüz yok.</p>`;
  if(!has) return `<p class="cl-none">Bu maçın oyun akışı henüz yok.</p>`;
  if(tab==="ozet"){ const fl=clFlow(gg,s); return `${yStory(gg,s)}<div class="cl-sec">OYUN AKIŞI</div>${clChart(gg,s)}${clWP(gg,s,3)}${clMomentsHTML(gg,s,6)}${fl.last.length?`<div class="cl-sec">SON SAYILAR</div><div class="cl-last">${fl.last.map(p=>`<span>${p.t?bLogo(p.t,16):""}<b>${esc(p.who)}</b><small>${p.k}</small><i class="tnum">${p.at}</i><b class="tnum">${p.sc}</b></span>`).join("")}</div>`:""}`; }
  const pers=(BETA.cl.pers?.[g.id]||[np]).filter(p=>p<=np).sort((a,b)=>a-b); if(!pers.length) pers.push(np);
  return `<div class="cl-pers" role="group" aria-label="Periyot seç (birden fazla seçilebilir)"><button type="button" aria-pressed="${pers.length===np}" data-clper="all" data-g="${g.id}">Tümü</button>${Array.from({length:np},(_,i)=>i+1).map(p=>`<button type="button" aria-pressed="${pers.includes(p)}" data-clper="${p}" data-g="${g.id}">${p<=4?p+". Ç":p===5?"UZ":(p-4)+". UZ"}</button>`).join("")}</div><p class="cl-hint">Birden fazla periyot seçebilirsin; istatistikler seçtiklerinin toplamı.</p>${clPeriod(gg,s,pers)}`;
}
const yPut = (e,h) => { if(e && e._h!==h){ e.innerHTML=h; e._h=h; } };
function yBoxPaint(){
  const B=BETA.box; if(!B?.s || $("#sheet").classList.contains("hide")) return; const g=B.g, D=S.days[betaDayOf(g)], tab=B.tab||"box", hd=yBoxHead(g), fc=yBoxFacts(g,B.s,D,boxPlayers(B.s)), pn=yBoxTab(tab);
  let r=$("#shBody .ybx"); if(!r || r.dataset.g!==g.id){ $("#shBody").innerHTML=yBoxWrap(g,hd,tab,pn,fc); r=$("#shBody .ybx"); r.querySelector(".ypn")._h=pn; }
  else { const t=r.querySelector(".ytop"); if(t._k!==hd+fc){ t.innerHTML=`${hd}<div class="yfc">${fc}</div>`; } const i=YTABS.findIndex(x=>x[0]===tab); r.querySelector(".ytabs").style.setProperty("--i",i); r.querySelectorAll("[data-bxt]").forEach(b=>b.setAttribute("aria-selected",b.dataset.bxt===tab)); if(!YP) yPut(r.querySelector(".ypn"),pn); }
  r.querySelector(".ytop")._k=hd+fc; navBackBtn("g:"+g.id); if(yBack?.id===g.id){ const y=yBack.y; yBack=null; $("#sheet .sheet").scrollTop=y; }
}
// sekme değişince okuduğun yer korunur: yapışık sekmenin altından başlar
const yTabTop = () => { const sh=$("#sheet .sheet"), t=$("#shBody .ytabs"); if(!sh||!t) return; const y=$("#shBody .ytop").offsetHeight+$("#shBody .ytop").offsetTop-($("#sheet .sh-bar")?.offsetHeight||0); if(sh.scrollTop>y) sh.scrollTop=y; };

// maçtan oyuncuya gidip dönünce kaldığın sekme ve satır korunur; pencere kapanırsa sıfırlanır
let yBack=null;
document.addEventListener("click", e=>{ if(!YE()) return; if(e.target.closest("#shClose")||e.target.id==="sheet"){ yBack=null; return; } const B=BETA.box, b=e.target.closest(".ybx [data-ath],.ybx [data-bpu],.ybx [data-lbl]"); if(b&&B) yBack={id:B.g.id,tab:B.tab,y:$("#sheet .sheet").scrollTop}; }, true);
/* sekmeler arasında yana çekme: parmağı birebir izler, yarıda bırakılırsa döner, dönerken yeniden yakalanabilir */
let YP=null;
const yPX = el => { const m=getComputedStyle(el).transform; return m==="none"?0:new DOMMatrixReadOnly(m).m41; };
document.addEventListener("pointerdown", e=>{
  if(!YE()||e.button) return; const pan=e.target.closest(".ypan"), B=BETA.box; if(!pan||!B?.s||e.target.closest("input,.cl-tbl,.cl-pf,.sc,.cl-strip,.b-chips")) return;
  const cur=pan.querySelector(".ypn:not(.nx)"), id=e.pointerId, x0=e.clientX, y0=e.clientY, W=pan.clientWidth, i=YTABS.findIndex(x=>x[0]===(B.tab||"box")), base=YP?yPX(cur):0;
  if(YP){ clearTimeout(YP.t); cur.style.transition="none"; YP.nx&&(YP.nx.style.transition="none"); cur.style.transform=`translateX(${base}px)`; if(YP.nx) YP.nx.style.transform=`translateX(${base+YP.s*W}px)`; }
  let on=!!YP, x=base, L=[[e.timeStamp,x0]];
  const nxt=s=>{ if(YP?.s===s) return; YP?.nx?.remove(); const j=i+s, ok=j>=0&&j<YTABS.length; let nx=null; if(ok){ nx=document.createElement("div"); nx.className="ypn nx cl-body"; const h=yBoxTab(YTABS[j][0]); nx.innerHTML=h; nx._h=h; const top=Math.max(0,($("#sheet .ytabs").getBoundingClientRect().bottom)-pan.getBoundingClientRect().top); nx.style.top=top+"px"; pan.append(nx); } YP={s,nx,j}; };
  const mv=ev=>{ if(ev.pointerId!==id) return; const dx=ev.clientX-x0, dy=ev.clientY-y0; if(!on){ if(Math.abs(dy)>8&&Math.abs(dy)>=Math.abs(dx)) return off(); if(Math.abs(dx)<10) return; on=true; try{ pan.setPointerCapture(id); }catch(_){} pan.classList.add("drag"); }
      x=base+dx; const s=x<0?1:-1; nxt(s); if(!YP.nx) x=Math.sign(x)*Math.sqrt(Math.abs(x))*3; L.push([ev.timeStamp,ev.clientX]); if(L.length>5) L.shift();
      cur.style.transition="none"; cur.style.transform=`translateX(${x}px)`; if(YP.nx) YP.nx.style.transform=`translateX(${x+s*W}px)`; $("#shBody .ytabs").style.setProperty("--i", YP.nx?i-x/W:i); $("#shBody .ytabs").classList.add("drag"); },
    off=()=>{ removeEventListener("pointermove",mv); removeEventListener("pointerup",up); removeEventListener("pointercancel",up); },
    up=ev=>{ if(ev.pointerId!==id) return; off(); pan.classList.remove("drag"); $("#shBody .ytabs")?.classList.remove("drag"); if(!YP) return; if(on){ const st=c=>{ c.stopPropagation(); c.preventDefault(); }; pan.addEventListener("click",st,{capture:true,once:true}); setTimeout(()=>pan.removeEventListener("click",st,true),60); }
      const a=L[0], b=L[L.length-1], v=(b[1]-a[1])/Math.max(1,b[0]-a[0]), go=ev.type!=="pointercancel" && YP.nx && (Math.abs(v)>.3 ? Math.sign(v)===-YP.s : Math.abs(x)>W*.42), P=YP, d=yCalm.matches?0:Math.max(160,Math.min(320,(go?W-Math.abs(x):Math.abs(x))/Math.max(.9,Math.abs(v))))*yk();
      const tr=`transform ${d}ms cubic-bezier(.23,1,.32,1)`; cur.style.transition=tr; if(P.nx) P.nx.style.transition=tr; cur.style.transform=`translateX(${go?-P.s*W:0}px)`; if(P.nx) P.nx.style.transform=`translateX(${go?0:P.s*W}px)`;
      $("#shBody .ytabs")?.style.setProperty("--i",go?P.j:i); if(go) B.tab=YTABS[P.j][0];
      P.t=setTimeout(()=>{ if(YP!==P) return; YP=null; if(go){ P.nx.classList.remove("nx"); P.nx.style.cssText=""; cur.remove(); yTabTop(); yBoxPaint(); } else { P.nx?.remove(); cur.style.cssText=""; } }, d+20); };
  addEventListener("pointermove",mv); addEventListener("pointerup",up); addEventListener("pointercancel",up);
});

/* oyuncu: üç büyük sayı, kariyerle kıyas, sezonun öne çıkanları */
function yAthUp({id,reg,car,lab,gl}){
  const b=$("#athBody"); if(!b) return; const v=(r,k)=>r?.stats?.[lab.indexOf(k)], n=x=>parseFloat(String(x??"").replace(",",".")), tr=x=>String(x??"–").replace(".",","), t=(ALLP?.players||[]).find(x=>x.id===id)?.t;
  const c=t?yCol(t):"#6b6b70", tm=(ALLP?.teams||[]).find(x=>x.a===t)?.n, sb=$("#shBody"); sb.style.setProperty("--tc",c); sb.style.setProperty("--ti",yInk(c)); sb.style.setProperty("--tv",yVis(c));
  const sub=sb.querySelector(".pc-head.on-cover small"); if(sub&&tm) sub.textContent=tm;
  const df=k=>{ const a=n(v(reg,k)), d=n(v(car,k)); if(isNaN(a)||isNaN(d)) return ""; const x=a-d; const lw=k==="TO"||k==="PF"; return k==="MIN"?`<i>${x>0?"+":""}${yD1(x)}</i>`:`<i class="${x>=.05?(lw?"dn":"up"):x<=-.05?(lw?"up":"dn"):""}">${x>0?"+":""}${yD1(x)}</i>`; };
  const kp=b.querySelector(".ath-k"), N={GP:"Maç",MIN:"Dakika",PTS:"Sayı",REB:"Ribaund",AST:"Asist",STL:"Top çalma",BLK:"Blok","FG%":"İsabet %","3P%":"Üçlük %","FT%":"Serbest atış %",TO:"Top kaybı",PF:"Faul"};
  if(kp&&reg){ b.insertAdjacentHTML("afterbegin",`<div class="ya3">${["PTS","REB","AST"].filter(k=>lab.includes(k)).map(k=>`<div><b class="tnum">${tr(v(reg,k))}</b><small>${N[k]}</small>${car?`<small class="k">Kariyer ${tr(v(car,k))} ${df(k)}</small>`:""}</div>`).join("")}</div>`); kp.outerHTML=`<div class="yag">${["FG%","3P%","FT%","STL","BLK","TO","PF","MIN","GP"].filter(k=>lab.includes(k)).map(k=>`<div><small>${N[k]}</small><b class="tnum">${tr(v(reg,k))}</b>${car?`<small class="k">Kariyer ${tr(v(car,k))}${k==="GP"?"":" "+df(k)}</small>`:""}</div>`).join("")}</div>`; }
  const ev=(gl?.seasonTypes||[]).find(x=>/regular/i.test(x.displayName||""))||gl?.seasonTypes?.[0], nm=gl?.names||[], E=(ev?.categories||[]).flatMap(x=>x.events||[]).filter(e=>e.stats?.length); if(E.length<2) return;
  const ix=k=>nm.indexOf(k), g=(e,k)=>+e.stats[ix(k)]||0, K=["points","totalRebounds","assists"], best=k=>E.reduce((a,e)=>g(e,k)>g(a,k)?e:a,E[0]), av=(l,k)=>yD1(l.reduce((a,e)=>a+g(e,k),0)/l.length);
  const opp=e=>{ const m=gl.events?.[e.eventId]||{}; return `${m.atVs==="@"?"@":"vs"} ${escA(m.opponent?.abbreviation||"")}${m.gameDate?`, ${new Date(m.gameDate).toLocaleDateString(LOC,{day:"numeric",month:"short",timeZone:TZ})}`:""}`; }, og=e=>{ const m=gl.events?.[e.eventId]||{}; return m.gameDate?`data-og="${usDay(m.gameDate)}|${escA(e.eventId)}"`:""; };
  const f5=E.slice(0,5), two=E.filter(e=>K.filter(k=>g(e,k)>=10).length>=2).length, tri=E.filter(e=>K.every(k=>g(e,k)>=10)).length, c30=E.filter(e=>g(e,"points")>=30).length, c20=E.filter(e=>g(e,"points")>=20).length;
  const h=`<div class="yhl"><div class="sec-title"><h2>Sezonun en iyileri</h2><span class="aside">maça dokun, aç</span></div><div class="yag">${[["points","En çok sayı"],["totalRebounds","En çok ribaund"],["assists","En çok asist"]].map(([k,l])=>{ const e=best(k); return `<button type="button" ${og(e)}><small>${l}</small><b class="tnum">${g(e,k)}</b><small class="k">${opp(e)}</small></button>`; }).join("")}<div><small>20 sayı ve üstü</small><b class="tnum">${c20}</b><small class="k">${E.length} maçta${c30?`, ${c30} kez 30+`:""}</small></div><div><small>Double-double</small><b class="tnum">${two}</b><small class="k">${tri?`${tri} triple-double`:"sayı, ribaund, asist"}</small></div><div><small>Son 5 maç</small><b class="tnum">${av(f5,"points")}</b><small class="k">${av(f5,"totalRebounds")} rib · ${av(f5,"assists")} ast</small></div></div></div>`;
  (b.querySelector(".yag"))?.insertAdjacentHTML("afterend",h);
  const bars=b.querySelector(".ath-bars"); if(bars){ const p=E.slice(0,10).map(e=>g(e,"points")), mx=Math.max(1,...p), a=n(v(reg,"PTS")); if(a) bars.insertAdjacentHTML("beforeend",`<em style="--h:${Math.min(1,a/mx).toFixed(3)}"><u>ort. ${tr(v(reg,"PTS"))}</u></em>`); }
}

const yPairSt = g => { const c=yCols(g); return `style="--ca:${c.a};--ch:${c.h};--ia:${c.ia};--ih:${c.ih};--p0:${c.a};--p1:${c.h}"`; };
// maç önü: iki takım kendi renginde, ortada kazanma şansı
function yPreHead(g, ph, src){
  const h=ph==null?null:Math.round(ph), f=(t,s,v)=>`<span class="yhs ${s} win"><span class="tm">${bLogo(t,34)}<span><b>${esc(t.name)}</b><small>${t.rec||""}</small></span></span><strong class="tnum">${v==null?(s==="a"?"":timeTR(g.start)):`%${v}`}</strong></span>`;
  return `<div class="yhm pre" style="--pa:${h==null?50:Math.max(41,Math.min(59,100-h))}%"><i class="bg a"></i><i class="bg h"></i>${f(g.away,"a",h==null?null:100-h)}${f(g.home,"h",h)}</div><p class="yhn">${h==null?"Maç saati":`${src} kazanma şansı`}</p>`;
}

/* ---- arama: yazmadan önce ligdekiler ve takımlar hazır durur */
function yAraBos(){ return `<div class="row-lbl">Ligdekiler</div><div class="yag kisi">${S.order.map(u=>`<button type="button" data-gu="${u}">${avatar(u,"")}<b>${esc(pname(u))}</b></button>`).join("")}</div>${ALLP?.teams?.length?`<div class="row-lbl">Takımlar</div><div class="yag tak">${[...ALLP.teams].sort((a,b)=>a.n.localeCompare(b.n,"tr")).map(t=>`<button type="button" data-tp="${t.a}" aria-label="${escA(t.n)}"><img src="${LOGO_SMALL(t.a)}" alt="" loading="lazy"></button>`).join("")}</div>`:""}`; }
/* ---- banko: maçlar takım renkleriyle, seçtiğin takım dolu */
function yBankoB(g, p, D){ const c=yCols(g), b=D.daily[S.uid]?.confGame===g.id, s=(t,k)=>`<span class="${k} ${p&&p.winner!==t.abbr?"off":""}"><b>${esc(t.name)}</b></span>`;
  return `<button class="ybb" data-ndb="${g.id}" type="button" aria-pressed="${b}" style="--ca:${c.a};--ch:${c.h};--ia:${c.ia};--ih:${c.ih}"><span class="ybr">${s(g.away,"a")}${s(g.home,"h")}</span><small>${p?`Seçimin ${esc((p.winner===g.home.abbr?g.home:g.away).name)}, ${esc(p.margin)} fark`:"Henüz tahmin yok"}<span>${b?"Şu anki bankon":timeTR(g.start)}</span></small></button>`; }
/* ---- kilitlenen uzun vade turu: kim kimi seçti, aynı seçim bir arada */
function yLtGrup(k, c, p, cf, res){ const M=new Map(), no=[]; for(const u of S.order){ const d=S.lt.all[k]?.[u], sw=d?.swaps?.[c], v=sw?sw.to:d?.picks?.[c]; if(!v){ no.push(u); continue; } if(!M.has(v)) M.set(v,{n:(sw?sw.toName:ltName(d,c))||S.pstats?.[v]?.n||v,u:[]}); M.get(v).u.push([u,sw]); }
  const kisi=(u,sw)=>{ const d=S.lt.all[k]?.[u], g=ltCatPts(k,res,c,sw?sw.to:d?.picks?.[c],sw,p); return `<span class="${u===S.uid?"ben":""}">${esc(pname(u))}${sw?" (değiştirdi)":""}${res[c]?` <b class="${g?"ok":""}">${g?"+"+g:"0"}</b>`:""}</span>`; };
  return [...M].sort((a,b)=>b[1].u.length-a[1].u.length).map(([v,x])=>`<div class="ylg2 ${res[c]===v?"dogru":""}">${cf[0]==="T"?`<img class="yfc lg" src="${LOGO_SMALL(v)}" alt="">`:faceImg(v,"yfc")}<div><b>${esc(x.n)}</b><p>${x.u.map(z=>kisi(...z)).join(", ")}</p></div><b class="tnum">${x.u.length}</b></div>`).join("")+(no.length?`<p class="ylg2n">Seçmeyenler: ${no.map(u=>esc(pname(u))).join(", ")}</p>`:""); }
/* ---- telefon ayrıntıları */
// parmakla kullanırken odak çerçevesi görünmez, klavyeyle görünür
document.addEventListener("keydown", e=>{ if(e.key==="Tab"||e.key.startsWith("Arrow")) document.documentElement.classList.add("klv"); }, true);
document.addEventListener("pointerdown", ()=>document.documentElement.classList.remove("klv"), true);
// dokunmatikte takılı kalan üzerine gelme renkleri kaldırılır; durum çubuğu sayfanın rengini alır; sohbet kendi takımının rengindedir
function yTelefon(){ if(matchMedia("(hover: none)").matches) for(const sh of document.styleSheets){ let R; try{ R=sh.cssRules; }catch(e){ continue; } if(!/(style|beta)\.css/.test(sh.href||"")||sh._yh===R.length) continue; for(let i=R.length;i--;) if(R[i].selectorText?.includes(":hover")&&!R[i].selectorText.includes("focus")) sh.deleteRule(i); sh._yh=R.length; }
  const m=document.querySelector('meta[name="theme-color"]'), c=isDark()?"#0c0c0d":"#ffffff"; if(m&&m.content!==c) m.content=c; const t=yTeamOf(S.uid), k=t?yCol(t):"#3a3a3f", h=$("#chat"); if(h&&h._k!==k){ h._k=k; h.style.setProperty("--mc",k); h.style.setProperty("--mi",yInk(k)); } }

/* ====================================================== SAHNE: her maç kendi sahnesi, odalar başlıktan, alt çubukta canlı sayılar */
const yMode = () => lsGet("yMode")==="liste"?"liste":"sahne";
// sakatlık durumu: "Belirsiz" (oynaması kesin değil) ya da "Oynamıyor"; veri sonradan gelirse yüzler yeniden çizilir
const yInj = id => { const x=S.inj?.[id]; return !x?"":x.o?(x.s||"Oynamıyor"):"Belirsiz"; };
function yInjYuk(){ if(S.inj||yInjYuk.w) return; yInjYuk.w=1; loadInj().then(()=>{ if(S.tab==="bugece"&&BETA.on) betaTonight(); }).catch(()=>{ yInjYuk.w=0; }); }
const yCand = (g,t) => { yInjYuk(); const R=S.rosters[t.id]; const l=(R?.length?R:Object.entries(S.pstats||{}).filter(([,p])=>p.t===t.abbr&&p.gp>1).map(([id,p])=>({id,name:p.n}))).filter(p=>!S.inj?.[p.id]?.o).map(p=>({...p,v:ppg(p.id)})).filter(p=>p.v!=null).sort((a,b)=>b.v-a.v).slice(0,5);
  if(!R&&!(yCand.w ||= {})[t.id]){ yCand.w[t.id]=1; loadRoster(t).then(()=>{ if(S.tab==="bugece"&&BETA.on) betaTonight(); }).catch(()=>{}); } return l.map(p=>({...p,t:t.abbr})); };
function yStage(g, D){
  const my=D.picks[g.id]?.[S.uid], d=yDraft(g), conf=D.daily[S.uid]?.confGame===g.id, night=Date.now()<D.games[0].nightLock.getTime(), v=yVal(g,d), c=yCols(g);
  let L=[...yCand(g,g.away),...yCand(g,g.home)].sort((a,b)=>b.v-a.v); if(d.winner){ L=[...L.filter(p=>p.t===d.winner),...L.filter(p=>p.t!==d.winner)]; }
  if(d.scorerId){ const i=L.findIndex(p=>p.id===d.scorerId); if(i<0) L.unshift({id:d.scorerId,name:d.scorerName,t:"",v:ppg(d.scorerId)}); }
  const miss=[!v&&"kazanan",!d.scorerId&&"skorer"].filter(Boolean), same=my&&my.winner===d.winner&&my.margin===d.margin&&my.scorerId===d.scorerId;
  const st=same?`<b class="ok">Kaydedildi</b>`:BETA.ysv===g.id?`<b>Kaydediliyor</b>`:`<span>${trCap(trJoin(miss))||"Tahmin"} eksik</span>`;
  return `<section class="ystg ${same?"tamam":""}" id="st${g.id}" data-yrow="${g.id}" style="--ca:${c.a};--ch:${c.h};--ia:${c.ia};--ih:${c.ih}" aria-label="${escA(g.away.name)}, ${escA(g.home.name)}">
    ${yField(g).replace(/<\/div>\s*$/,'<span class="yfd"><button type="button" data-yfd="-1" aria-label="Farkı bir azalt">−</button><button type="button" data-yfd="1" aria-label="Farkı bir artır">+</button></span></div>').replace('class="yf ',`class="yf shn ${yDuz===g.id?"duz ":""}`).replace('<small>','<small>Dep · ').replace(/<small>(?!Dep)/,'<small>Ev · ').replace(/<b>([^<]{11,})<\/b>/g,'<b class="uz">$1</b>')}
    <div class="ysc2"><div class="ysh"><b>En skorer</b><span>${d.scorerName?esc(d.scorerName)+(yInj(d.scorerId)?`, <em>${yInj(d.scorerId).toLocaleLowerCase("tr")}</em>`:""):"Maçın en çok sayı atanı, +1"}</span></div><div class="yscs" data-sc="${g.id}">${L.map(p=>`<button type="button" data-yscp="${g.id}" data-id="${escA(p.id)}" data-name="${escA(p.name)}" aria-pressed="${p.id===d.scorerId}" class="${p.t===g.away.abbr?"a":p.t===g.home.abbr?"h":""}">${faceImg(p.id,"yfc")}<b>${esc(bSur(p.name))}</b><small class="tnum">${p.v!=null?p.v.toFixed(1).replace(".",","):"–"}</small>${yInj(p.id)?`<em>${yInj(p.id)}</em>`:""}</button>`).join("")}<button type="button" class="hep" data-ysc="${g.id}"><i>${bic("srch",22)}</i><b>Tüm kadro</b><small>ara</small></button></div></div>
    <div class="ysf"><button type="button" class="ybn" data-ybk="${g.id}" aria-pressed="${conf}" ${night?"":"disabled"}><b>${conf?"Bankon":"Banko yap"}</b><small>2 kat, bilemezsen -1</small></button><button type="button" class="ybn" data-yinf="${g.id}"><b>Maç önü</b><small>Form, sakatlar, istatistik</small></button>
    <span class="yst"><b class="tnum">${timeTR(g.start)}${multOf(g)>1?` · ${g.cup?"Kupa ":""}×2`:""}</b>${st}</span></div></section>`;
}
// gecenin ekstraları: soru ekranı ikiye böler, banko ve günün oyuncusu yanında
function yExtra(D){
  const d=D.daily[S.uid]||{}, q=questionOf(S.today), bg=d.confGame?D.games.find(g=>g.id===d.confGame):null, w=bg&&D.picks[bg.id]?.[S.uid]?.winner, bt=bg&&(w===bg.away.abbr?bg.away:bg.home);
  return `<section class="yexs" id="stx"><h2>${q.t}</h2><p>Gecenin sorusu. Doğruysa +1, ${timeTR(D.games[0].nightLock)} kilitlenir.</p><div class="yeh" role="group" aria-label="Gecenin sorusu">${[["y","Evet"],["n","Hayır"]].map(([k,l])=>`<button type="button" data-yq="${k}" aria-pressed="${d.q===k}">${l}</button>`).join("")}</div>
    <button type="button" class="yer" data-bx="dp">${d.dayPlayerId?faceImg(d.dayPlayerId,"yfc"):`<i class="yfc"></i>`}<span><small>Günün oyuncusu, bilirsen +${dpValue(S.today)}</small><b>${d.dayPlayerName?esc(d.dayPlayerName):"Seç"}</b>${yInj(d.dayPlayerId)?`<em>${yInj(d.dayPlayerId)}</em>`:""}</span></button>
    <button type="button" class="yer" data-bx="banko">${bt?bLogo(bt,52).replace("b-logo","b-logo yfc"):`<i class="yfc"></i>`}<span><small>Banko, 2 kat ya da -1</small><b>${bt?`${esc(bt.name)}`:"Seç"}</b>${bg?`<small>${escA(bg.away.abbr)} @ ${escA(bg.home.abbr)}</small>`:""}</span></button></section>`;
}
// üstteki sıra: her maç bir düğme, iki takımın renginde; dolu olan tamam
function yIndex(D){
  const G=D.games.filter(g=>g.state==="pre"&&!started(g)), m=yMode();
  return `<div class="yidx"><div class="yix" role="group" aria-label="Maçlar">${G.map(g=>{ const [a,h]=pairCols(g.away.abbr,g.home.abbr), ok=!!D.picks[g.id]?.[S.uid]; return `<button type="button" data-yst="${m==="sahne"?"st"+g.id:""}" data-g="${g.id}" class="${ok?"ok":""}" aria-label="${escA(g.away.abbr)} ${escA(g.home.abbr)}, ${ok?"tamam":"eksik"}"><i style="--a:${a};--h:${h}"></i></button>`; }).join("")}</div><b class="tnum" data-ycd="${(G[0]||D.games[0]).lock.getTime()}"></b><button type="button" class="ymd" data-ymode="${m==="sahne"?"liste":"sahne"}">${m==="sahne"?"Liste":"Sahne"}</button></div>`;
}
function yTonight(D){
  const G=D.games.filter(g=>g.state==="pre"&&!started(g)); if(!G.length) return "";
  if(yMode()==="liste") return `<div class="ylist ${D.games.length>8?"sik":""}">${G.map(g=>yRow(g,D)).join("")}</div>${yUzSatir()}`;
  return `<div class="ysts">${G.map(g=>yStage(g,D)).join("")}${Date.now()<D.games[0].nightLock.getTime()&&!D.games.some(started)?yExtra(D):""}${yUzSatir()}</div>`;
}
// sıradaki düğme: ekranda hangi maç varsa o belirgin
function yIzle(){ if(S.tab!=="bugece") return; const T=$("#ynStrip"), I=$(".yix"); if(!T||!I) return; const h=T.offsetHeight; if(yIzle.h!==h){ yIzle.h=h; $("#ynBody").style.setProperty("--ysh",h+"px"); }
  const y=h+44+innerHeight*.3, L=yMode()==="sahne"?$$(".ystg"):$$(".yg"); let c=""; for(const e of L){ const r=e.getBoundingClientRect(); if(r.top<y) c=e.dataset.yrow; } if($("#stx")?.getBoundingClientRect().top<y) c="";
  for(const b of I.children){ const on=b.dataset.g===c; if(on===b.hasAttribute("aria-current")) continue; if(on){ b.setAttribute("aria-current","true"); if(I.scrollWidth>I.clientWidth) I.scrollTo({left:b.offsetLeft-I.offsetLeft-I.clientWidth/2+20,behavior:"smooth"}); } else b.removeAttribute("aria-current"); } }
addEventListener("scroll", ()=>{ if(!yIzle.r) yIzle.r=requestAnimationFrame(()=>{ yIzle.r=0; if(YE()) yIzle(); }); }, {passive:true});
const yTo = el => { if(!el) return; const b=($(".yidx")?.offsetHeight||0)+($("#ynStrip")?.offsetHeight||0); scrollTo({top:el.getBoundingClientRect().top+scrollY-b,behavior:yCalm.matches?"auto":"smooth"}); };
// kadro şeridinin yeri yeniden çizimde korunur
const ySx={}; document.addEventListener("scroll", e=>{ const s=e.target; if(s.dataset?.sc) ySx[s.dataset.sc]=s.scrollLeft; }, true);
function yAfterTonight(){ $$(".yscs").forEach(s=>{ const x=ySx[s.dataset.sc]; if(x) s.scrollLeft=x; }); yIzle(); }
/* ---- yanlış dokunmaya karşı: sayfa kendiliğinden kaymaz, kayıtlı seçim tek dokunuşla değişmez, değişen her şey geri alınabilir */
let ySonK=0; addEventListener("scroll", ()=>{ ySonK=performance.now(); }, {passive:true,capture:true});
const yKayan = () => performance.now()-ySonK<200;   // kayan sayfayı durduran dokunuş seçim sayılmaz
let yDur=false; addEventListener("pointerdown", e=>{ yDur=YE()&&e.pointerType==="touch"&&yKayan()&&!!e.target.closest?.("[data-view]"); }, true);
addEventListener("click", e=>{ if(yDur&&e.target.closest?.("[data-view]")){ e.preventDefault(); e.stopImmediatePropagation(); } yDur=false; }, true);
function yBar(t, l, fn){ let b=$("#ybar"); if(!b){ document.body.insertAdjacentHTML("beforeend",'<div id="ybar" role="status"><span></span><button type="button"></button></div>'); b=$("#ybar"); b.querySelector("button").onclick=()=>{ const f=b._f; yBarK(); f?.(); }; }
  b.querySelector("span").textContent=t; const k=b.querySelector("button"); k.textContent=l||""; k.hidden=!l; b._f=fn; b.offsetWidth; b.classList.add("ac"); clearTimeout(b._t); b._t=setTimeout(yBarK, l?6000:2400); }
const yBarK = () => { const b=$("#ybar"); if(b){ b.classList.remove("ac"); b._f=null; clearTimeout(b._t); } };
function yKayit(g, was){ const D=S.days[S.today], p=D.picks[g.id]?.[S.uid]; if(!p) return; const ad=x=>x===g.home.abbr?g.home.name:g.away.name, geri=yKayit.geri; yKayit.geri=0;
  if(was){ if(geri||(was.winner===p.winner&&was.margin===p.margin&&was.scorerId===p.scorerId)) return geri&&yBar("Geri alındı"); return yBar(`${ad(p.winner)} ${+p.margin>=MARGIN_MAX?MARGIN_MAX+"+":p.margin}, ${bSur(p.scorerName)} oldu`,"Geri al",()=>{ if(started(g)) return toast("Bu maç kilitlendi."); Object.assign(yDraft(g),{winner:was.winner,margin:was.margin,scorerId:was.scorerId,scorerName:was.scorerName,autoS:false,autoM:false}); yKayit.geri=1; ySave(g); }); }
  const G=D.games.filter(x=>!started(x)), i=G.findIndex(x=>x.id===g.id), n=[...G.slice(i+1),...G.slice(0,i)].find(x=>!D.picks[x.id]?.[S.uid]), d=D.daily[S.uid]||{};
  if(n) return yBar("Kaydedildi","Sıradaki maç",()=>yTo($("#st"+n.id)||$(`[data-yrow="${n.id}"]`))); if($("#stx")&&(!d.q||!d.dayPlayerId||!d.confGame)) return yBar("Bütün maçlar tamam","Gecenin sorusu",()=>yTo($("#stx"))); yBar("Bütün maçlar tamam"); }
// geri dönüşü zor düğmeler iki dokunuş ister; ikincisi gelmezse düğme eski hâline döner
function yOnay(b, l, s){ const T=b.querySelector("b")||b, A=b.querySelector("small"); if(b._on){ clearTimeout(b._on); b._son(); return true; } const o=T.textContent, q=A?.textContent, w=b.offsetWidth; T.textContent=l; if(A) A.textContent=s||""; b.style.minWidth=w+"px"; b.classList.add("onay"); b._son=()=>{ b._on=0; b.classList.remove("onay"); b.style.minWidth=""; if(T.textContent===l) T.textContent=o; if(A&&A.textContent===(s||"")) A.textContent=q; }; b._on=setTimeout(b._son,3500); return false; }
document.addEventListener("click", e=>{ const b=e.target.closest(".yeski"); if(b&&YE()&&!yOnay(b,"Eskiye dön?")){ e.preventDefault(); e.stopImmediatePropagation(); } }, true);
document.addEventListener("click", async e=>{
  if(!YE()) return; const T=e.target, q=s=>T.closest(s); let b;
  if(b=q("[data-yst]")) return b.dataset.yst ? yTo($("#"+b.dataset.yst)) : yTo($(`[data-yrow="${b.dataset.g}"]`));
  if(b=q("[data-ymode]")){ lsSet("yMode",b.dataset.ymode); betaTonight(); return; }
  if(b=q("[data-yinf]")){ const g=yGame(b.dataset.yinf); return g&&openInfo(g); }
  if(b=q("[data-yscp]")){ const g=yGame(b.dataset.yscp); if(!g||started(g)) return; const d=yDraft(g), was=S.days[S.today].picks[g.id]?.[S.uid]; d.scorerId=b.dataset.id; d.scorerName=b.dataset.name; d.autoS=false;
    b.parentElement.querySelectorAll("[data-yscp]").forEach(x=>x.setAttribute("aria-pressed",x===b)); const n=b.closest(".ysc2").querySelector(".ysh span"); if(n) n.textContent=d.scorerName;
    if(d.winner&&d.margin) await ySave(g); else toast("Şimdi kazanan takıma doğru çek."); return; }
  if(b=q("[data-ybk]")){ const g=yGame(b.dataset.ybk), D=S.days[S.today]; if(!g||started(g)) return; if(D.daily[S.uid]?.confGame===g.id) return toast("Bankoyu başka maça taşıyabilirsin, kaldıramazsın."); if(!D.picks[g.id]?.[S.uid]) return toast("Önce bu maçın tahminini tamamla."); if(!yOnay(b,"Emin misin?","Tekrar dokun")) return; S.day=S.today; await saveDaily({confGame:g.id,confStart:g.nightBase}); betaTonight(); yBar(`Bankon: ${g.away.name}, ${g.home.name}`); return; }
  if(b=q("[data-yq]")){ const o=S.days[S.today].daily[S.uid]?.q, y=b.dataset.yq; if(o===y) return; const yaz=async v=>{ S.day=S.today; await saveDaily({q:v}); betaTonight(); }; await yaz(y); o?yBar(`Cevabın ${y==="y"?"Evet":"Hayır"} oldu`,"Geri al",()=>yaz(o)):yBar(`Cevabın: ${y==="y"?"Evet":"Hayır"}`); return; }
});

/* ---- sayfalar: alt çubukta beş yer, her şeyin listesi Menü'de. NBA ve Sen'in alt sayfaları başlığın altında, hepsi görünür */
const YROOM={ nba:[["nba/puan","Tablo"],["takim","Takımım"],["nba/lider","Liderler"],["nba/oyuncu","Oyuncular"],["nba/takim","Takımlar"],["nba/kupa","Kupa"],["takas","Takas"]], sen:[["profil","Profil"],["rozetler","Rozetler"],["ayarlar","Ayarlar"]] };
const YTTL={puan:"Sıralama",uzun:"Uzun vade",lb:"LetterBasket",nba:"NBA",takim:"NBA",takas:"NBA",profil:"Sen",rozetler:"Sen",ayarlar:"Sen"};
const yHere = () => S.tab==="nba"?"nba/"+(S.nba.sub||"puan"):S.tab;
function yOda(k){ if(k==="+chat") return openChat(); if(k==="+ara") return openSearch(); if(k==="profil") return betaOpenProf(S.uid); const [t,s]=k.split("/"); if(s) S.nba.sub=s; if(location.hash==="#"+t){ render.nbaAt=0; route(); } else location.hash="#"+t; scrollTo(0,0); }
function yHeadV(sub, alt){
  const t=S.tab, h=$("#bHead"), own=!["profil","rozetler"].includes(t)||betaProfU()===S.uid, room=own?YROOM[YPAR[t]]:null, here=yHere(), geri=!own||["lb","profil","rozetler","ayarlar"].includes(t);
  h.classList.toggle("hide", t==="bugece"||!!IS_EL); $("#yhub")?.remove(); if(t==="bugece"){ if(h.firstChild) h.innerHTML=""; h._v=""; return; }
  const html=`<div class="b-h1">${geri?`<button class="b-ib" data-b="back" type="button" aria-label="Geri">${bic("back",20,2.4)}</button>`:""}<span class="t"><b role="heading" aria-level="1">${own?YTTL[t]||esc(sub||""):esc(pname(betaProfU()))}</b></span><button type="button" class="yeski" data-p="old" aria-label="Eski görünüme dön">Eski</button><button class="b-ib" data-b="search" type="button" aria-label="Ara">${bic("srch",20)}</button></div>
    ${room?`<nav class="ytb" aria-label="${YTTL[t]} sayfaları">${room.map(([k,l])=>`<button type="button" data-yoda="${k}" ${k===here?'aria-current="page"':""}>${l}</button>`).join("")}</nav>`:""}${t==="takas"&&alt?`<p>${alt}</p>`:""}`;
  if(h._v!==html||!h.firstChild){ yMorph(h,html); h._v=html; }
  if(t==="puan") yLig(); else $("#ylig")?.remove();
}
/* uzun vade: eksik seçimler alt çubukta, Menü'de ve gecenin sonunda görünür */
function yUzE(){ if(!S.lt?.loaded) return null; const R=ltRounds().filter(k=>ltStatus(k).open).map(k=>{ const d=S.lt.all[k]?.[S.uid], c=LT_CATS[ltType(k)]; return {k,n:c.filter(([x])=>!d?.picks?.[x]).length,ms:ltLock(k)-Date.now()}; }).filter(x=>x.n).sort((a,b)=>a.ms-b.ms); return {n:R.reduce((t,x)=>t+x.n,0), k:R[0]?.k, ms:R[0]?.ms}; }
const yKalan = ms => { const g=Math.floor(ms/864e5), s=Math.floor(ms%864e5/36e5); return g>1?`${g} gün kaldı`:g?`1 gün ${s} saat kaldı`:s?`${s} saat kaldı`:`${Math.max(1,Math.floor(ms/6e4))} dakika kaldı`; };
function yUzSatir(){ const u=yUzE(); return u?.n?`<button type="button" class="yer yuz" data-yoda1="uzun"><i class="yfc">${bic("hour",22)}</i><span><small>Uzun vade</small><b>${u.n} seçimin eksik</b><small>${esc(ltTitle(u.k).split(" · ")[0])}, ${yKalan(u.ms)}</small></span></button>`:""; }
const yLtTam = l => l.replace("Most Valuable Player (MVP)","MVP");
function yLtAc(k){ // açık tur: her ödül kendi yuvasında, dokununca doğrudan o seçime gider
  const d=S.lt.all[k]?.[S.uid], C=LT_CATS[ltType(k)], n=C.filter(([c])=>d?.picks?.[c]).length, ms=ltLock(k)-Date.now();
  return `<section class="ylt"><button type="button" class="ylth" data-lt="${k}"><span><b>${esc(ltTitle(k))}</b><small>${esc(new Date(ltLock(k)).toLocaleString(LOC,{day:"numeric",month:"long",weekday:"long",hour:"2-digit",minute:"2-digit",timeZone:TZ}))} kilitlenir, ${yKalan(ms)}</small></span><b class="tnum ${n<C.length?"ek":""}">${n}/${C.length}</b></button>
    <div class="yls">${C.map(([c,l,p,cf])=>{ const v=d?.picks?.[c]; return `<button type="button" data-yltc="${k}|${c}" class="${v?"":"bos"}">${v?(cf[0]==="T"?`<img class="yfc lg" src="${LOGO_SMALL(v)}" alt="">`:faceImg(v,"yfc")):'<i class="yfc">+</i>'}<span><small>${esc(yLtTam(l))}, +${p}</small><b>${v?esc(ltName(d,c)||S.pstats?.[v]?.n||v):"Seç"}</b></span></button>`; }).join("")}</div></section>`; }
function yLtKap(k, row){ const d=S.lt.all[k]?.[S.uid], N=LT_CATS[ltType(k)].map(([c])=>ltName(d,c)||S.pstats?.[d?.picks?.[c]]?.n).filter(Boolean); return row+(N.length?`<p class="ylk">Seçtiklerin: ${N.map(x=>`<b>${esc(x)}</b>`).join(", ")}</p>`:""); }
document.addEventListener("click", e=>{ const b=e.target.closest("[data-yltc]"); if(!b||!YE()) return; const [k,c]=b.dataset.yltc.split("|"); allPlayers().catch(()=>{}).then(()=>{ openLT(k); S.ltCat=c; paintLT(); }); });
/* Menü: sitedeki her sayfa tek ekranda, yanında o anki durumu */
function yMenu(chatN){
  const D=S.days[S.today], n=D?.games.length||0, dn=D?D.games.filter(g=>D.picks[g.id]?.[S.uid]).length:0, live=D?D.games.filter(g=>g.state==="in").length:0, t=seasonTotals(), my=t[S.uid]||0, rk=S.order.filter(u=>(t[u]||0)>my).length+1, u=yUzE(), fav=S.players[S.uid]?.favTeam; let rz=""; try{ rz=badgesOf(S.uid).filter(b=>b.n).length+" rozetin var"; }catch(e){}
  const L=yLast(), lt=L===S.today?"Bu gecenin maçları":dayNice(L,{day:"numeric",month:"long"});
  const it=(k,ic,l,s,w)=>`<button type="button" data-p="${k}">${bic(ic,22)}<span><b>${l}</b><small class="${w?"ek":""}">${s}</small></span></button>`, ch=(k,l)=>`<button type="button" data-p="${k}">${l}</button>`;
  return `<div class="b-plus-in ymn"><div class="yh"><i></i></div><div class="ymt"><button type="button" class="ymp" data-p="y:profil">${avatar(S.uid,"")}<span><b>${esc(pname(S.uid))}</b><small>${rk}. sıra, ${my} puan</small></span></button><button type="button" class="b-ib" data-p="y:+ara" aria-label="Ara">${bic("srch",20)}</button><button class="b-ib closeplus2" type="button" data-b="plus" aria-label="Kapat">${bic("x",20,2.4)}</button></div>
    <h3>Oyun</h3><div class="ymg">${it("y:bugece","gece","Bu gece",live?`${live} maç canlı`:n?`${dn}/${n} tahmin tamam`:"Maç yok",n&&dn<n&&!live)}${it("lt","hour","Uzun vade",u?.n?`${u.n} seçim eksik`:"Hafta, ay, sezon, kupa",u?.n)}${it("night","mac","Skorlar ve tahminler",lt)}${it("y:puan","sira","Sıralama",`${rk}. sıradasın`)}</div>
    <h3>Lig</h3><div class="ymg">${it("chat","chat","Sohbet",chatN?`${esc(chatN)} yeni mesaj`:"Lig ve özel mesajlar",chatN)}${it("lb","book","LetterBasket","İzlediğin maçların günlüğü")}${it("badges","badge","Rozetler",rz)}${it("inv","inv","Davet et","Arkadaşını lige çağır")}</div>
    <h3>NBA</h3><div class="ymc">${YROOM.nba.map(([k,l])=>ch("y:"+k,k==="takim"&&fav?`${l}, ${esc(fav)}`:l)).join("")}</div>
    <h3>Ayarlar ve yardım</h3><div class="ymc">${ch("set","Ayarlar")}${ch("score","Puanlama")}${ch("rules","Kurallar")}${ch("news","Yenilikler")}${ch("req","İstek ya da sorun")}${ch("theme",isDark()?"Açık tema":"Koyu tema")}${ch("old","Eski görünüm")}</div></div>`; }
// sıralama: önce yerin ve komşuların, sonra puan aralarıyla açılan merdiven
function yLig(){
  const R=betaRankRows(), i=R.findIndex(r=>r.u===S.uid), v=$("#view-puan"); if(i<0||!v) return $("#ylig")?.remove(); const m=R[i], nm=u=>esc(S.players[u]?.club||pname(u)), up=[...R.slice(0,i)].reverse().find(r=>r.pts>m.pts), dn=R.slice(i+1).find(r=>r.pts<m.pts), eq=R.filter(r=>r.pts===m.pts&&r.u!==S.uid);
  const w=S.pv==="hafta"?"Bu hafta":S.pv==="gecen"?"Geçen hafta":"Sezonda", html=`<div class="ylg"><b class="tnum">${m.place}.</b><span><b class="tnum">${m.pts}</b> puan</span></div><p>${w} ${up?`<b>${nm(up.u)}</b> ${up.pts-m.pts} puan önünde.`:"lider sensin."}${eq.length?` ${eq.length===1?`<b>${nm(eq[0].u)}</b> ile berabersin.`:`${eq.length} kişiyle berabersin.`}`:""}${dn?` <b>${nm(dn.u)}</b> ${m.pts-dn.pts} puan arkanda.`:""}</p>`;
  let b=$("#ylig"); if(!b){ v.insertAdjacentHTML("afterbegin",'<section id="ylig"></section>'); b=$("#ylig"); } if(b._h!==html){ b.innerHTML=html; b._h=html; } }
function yLadder(){ const L=$("#bRank .b-rank"); if(!L) return; const R=[...L.querySelectorAll(":scope>.b-rk")], n=r=>parseFloat(r.querySelector(".pt b")?.textContent)||0, G=R.map((r,i)=>i?n(R[i-1])-n(r):0), mx=Math.max(1,...G);
  R.forEach((r,i)=>{ const g=G[i]; if(r._g===g&&r.style.getPropertyValue("--gap")) return; r._g=g; r.style.setProperty("--gap", g>0?Math.round(22+Math.sqrt(g/mx)*56)+"px":"0px"); g>0?r.dataset.gap=`${g} puan fark`:delete r.dataset.gap; }); }
document.addEventListener("click", e=>{ const b=e.target.closest("[data-yoda]"); if(!b||!YE()) return; if(b.getAttribute("aria-current")) return scrollTo({top:0,behavior:"smooth"}); const R=YROOM[YPAR[S.tab]]||[], i=R.findIndex(x=>x[0]===yHere()), j=R.findIndex(x=>x[0]===b.dataset.yoda); yGit(b.dataset.yoda, j>i?1:-1); });
// odalar arası gidiş; destek yoksa yalnız yeni sayfa kayar
function yGit(k, dir, dx, v){ if(k[0]==="+"){ if(v) v.style.transform=""; return yOda(k); } if(!yGec(dir,()=>{ if(v) v.style.transform=""; yOda(k); },dx)&&dir) yGir(dir); }
const yGir = dir => { if(yCalm.matches) return; const m=$(`#view-${S.tab}`); requestAnimationFrame(()=>m?.animate([{transform:`translateX(${dir*40}%)`,opacity:.1},{transform:"none",opacity:1}],{duration:300*yk(),easing:"cubic-bezier(.32,.72,0,1)"})); };
document.addEventListener("pointerdown", e=>{ if(!YE()||e.button||e.pointerType==="mouse"||S.tab==="bugece") return; const v=e.target.closest(`#view-${S.tab}`), R=YROOM[YPAR[S.tab]]; if(!v||!R||e.target.closest("input,select,textarea,table,.cl-tbl,.b-seg,.seg2")) return;
  for(let n=e.target;n&&n!==v;n=n.parentElement) if(n.scrollWidth>n.clientWidth+4&&/auto|scroll/.test(getComputedStyle(n).overflowX)) return;
  const i=R.findIndex(x=>x[0]===yHere()), x=e.clientX, y=e.clientY, id=e.pointerId; if(i<0||x<24||x>innerWidth-24||yKayan()) return; let on=0, dx=0, L=[[e.timeStamp,x]];
  const mv=m=>{ if(m.pointerId!==id) return; dx=m.clientX-x; const dy=m.clientY-y; if(!on){ if(Math.abs(dy)>10&&Math.abs(dy)*2>Math.abs(dx)) return end(); if(Math.abs(dx)<20) return; on=1; } L.push([m.timeStamp,m.clientX]); if(L.length>5) L.shift(); const n=R[i+(dx<0?1:-1)]; v.style.transform=`translateX(${n?dx:Math.sign(dx)*Math.sqrt(Math.abs(dx))*3}px)`; },
    up=m=>{ if(m.pointerId!==id) return; end(); if(!on) return; const st=c=>{ c.stopPropagation(); c.preventDefault(); }; addEventListener("click",st,{capture:true,once:true}); setTimeout(()=>removeEventListener("click",st,true),60);
      const vx=(L.at(-1)[1]-L[0][1])/Math.max(1,L.at(-1)[0]-L[0][0]), k=dx<0?1:-1, n=R[i+k], go=n&&m.type!=="pointercancel"&&(Math.abs(vx)>.5&&Math.abs(dx)>60?Math.sign(vx)===-k:Math.abs(dx)>v.clientWidth*.42), f=v.style.transform;
      if(go) return yGit(n[0],k,dx,v); v.style.transform=""; if(!yCalm.matches) v.animate([{transform:f},{transform:"none"}],{duration:240*yk(),easing:YOUT}); },
    end=()=>{ removeEventListener("pointermove",mv); removeEventListener("pointerup",up); removeEventListener("pointercancel",up); };
  addEventListener("pointermove",mv); addEventListener("pointerup",up); addEventListener("pointercancel",up); });

/* ---- alt çubuk: dört yer, her birinde o anki sayı */
const yRec = a => { const e=(S.standings||[]).flatMap(x=>x.entries).find(x=>x.team.abbreviation===a); if(e) return wlOf(e); for(const d of Object.keys(S.days).sort().reverse()) for(const g of S.days[d].games) for(const t of [g.home,g.away]) if(t.abbr===a&&/^\d+-\d+$/.test(t.rec||"")&&g.state!=="in") return t.rec;
  let w=0,l=0; for(const g of Object.values(S.arch.games)) if(g.winner&&(g.home?.abbr===a||g.away?.abbr===a)) g.winner===a?w++:l++; return w+l?`${w}-${l}`:""; };
function yDock(nLive, chatN){
  const c=S.chatOpen?"menu":YPAR[S.tab]||"", M=betaMissing(), u=yUzE(), inj=M?.inj.length, say=(n,cl="")=>n?`<i class="yby tnum ${cl}">${n}</i>`:"";
  const it=(k,l,ic,a,b)=>`<a ${a} ${c===k?'aria-current="page"':""}><span class="yic">${bic(ic,24,c===k?2.4:1.9)}${b||""}</span><span>${l}</span></a>`;
  const html=`<div class="in">${it("gece",nLive?`${nLive} canlı`:"Bu gece","gece",'href="#bugece" data-yg',nLive?say(nLive,"lv"):inj?say("!","lv"):say(M?.games.length))}${it("uzun","Uzun vade","hour",'href="#uzun" data-yoda1="uzun"',say(u?.n))}${it("sira","Sıralama","sira",'href="#puan" data-yoda1="puan"')}${it("nba","NBA","nba",'href="#nba" data-yoda1="nba/puan"')}<button type="button" data-b="plus" aria-expanded="${!!BETA.plus}" ${c==="menu"||c==="sen"?'aria-current="page"':""}><span class="yic"><svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" aria-hidden="true"><path d="M4 7h16M4 12h16M4 17h16"/></svg>${say(chatN,"lv")}</span><span>Menü</span></button></div>`, el=$("#bNav"); if(el._h!==html||!el.firstChild){ yMorph(el,html); el._h=html; } }
document.addEventListener("click", e=>{ const a=e.target.closest("[data-yoda1]"); if(!a||!YE()) return; e.preventDefault(); const k=a.dataset.yoda1; if(yHere()===k) return scrollTo({top:0,behavior:"smooth"}); BETA.navDepth=(BETA.navDepth||0)+1; yGit(k,0); }, true);
document.addEventListener("click", e=>{ const a=e.target.closest('#bHead [data-b="back"]'); if(!a||!YE()) return; e.preventDefault(); e.stopPropagation(); yGec(-1,()=>{ if(BETA.navDepth>0){ BETA.navDepth--; history.back(); } else location.hash="#bugece"; }); }, true);

/* ---- geçmiş gece: senin gecen en üstte, büyük */
function yMe(){ const B=$("#ynBody"), d=YDAY(), D=S.days[d]; let b=$("#ynMe"); const u=S.thFilter&&S.order.includes(S.thFilter)?S.thFilter:S.uid, all=dayPoints(d), x=all[u]; if(!B||!D||!yStarted(D)||d>S.today||!x) return b?.remove();
  const rk=Object.keys(all).filter(k=>S.order.includes(k)&&(all[k].pts||0)>(x.pts||0)).length+1, P=[["Galip",x.w],["Fark",x.m],["Skorer",x.s],["Günün oyuncusu",x.dp],["Soru",x.q]], done=D.games.every(g=>g.state==="post"), t=yTeamOf(u), c=t?yCol(t):"#333337", ok=D.games.filter(g=>D.picks[g.id]?.[u]&&g.state==="post"&&scorePick(g,D.picks[g.id][u],false).w>0).length, tot=D.games.filter(g=>D.picks[g.id]?.[u]&&g.state==="post").length;
  const html=`<div class="ym1"><strong class="tnum">${x.pts>0?"+":""}${x.pts||0}</strong><span><b>${u===S.uid?(done?"Gecen":"Şu anki puanın"):esc(pname(u))}</b><span>Gecede ${rk}. · ${tot} maçın ${ok} kazananı doğru</span></span></div><div class="ym2">${P.map(([l,v])=>`<span class="${v?"":"z"}"><b class="tnum">${v>0?"+":""}${v||0}</b><small>${l}</small></span>`).join("")}</div>`;
  if(!b){ $("#ynHead").insertAdjacentHTML("afterend",'<section id="ynMe"></section>'); b=$("#ynMe"); } b.style.setProperty("--tc",c); b.style.setProperty("--ti",yInk(c)); if(b._h!==html){ b.innerHTML=html; b._h=html; } }

/* ====================================================== YENİ TASARIM: AÇMA VE KAPAMA
   Yalnız yönetici hesabında (config/admin okunabiliyorsa) ve NBA modunda açılır. Diğer herkes için YE() hep kapalıdır; hiçbir şey yüklenmez, dinlenmez. */
function yAc(){
  if(IS_EL || !BETA.on || YE() || yAc.p || lsGet("yeniKapali")) return; yAc.p=1; lsSet("yeniU", S.uid);
  const css=(h)=>{ const l=document.createElement("link"); l.rel="stylesheet"; l.href=h; document.head.appendChild(l); return l; };
  css("https://fonts.googleapis.com/css2?family=Archivo:wdth,wght@75..125,400..900&display=swap");
  const l=css(`yeni.css?v=${VERSION}`);
  l.onload=()=>{ yAc.p=0; if(!S.uid) return; document.documentElement.classList.add("yeni"); if(!yAc.o){ yAc.o=1; yObs.observe(document.body,{childList:true,subtree:true}); yMO.observe(document.body,{childList:true,subtree:true}); yRO.observe(document.body); }
    try{ route(); render(); yQ(); }catch(e){ console.error("yeni", e); yKapat(); } };
  l.onerror=()=>{ yAc.p=0; l.remove(); };
}
const ySil = k => { try{ localStorage.removeItem(lsKey(k)); }catch(e){} };
function yKapat(){ lsSet("yeniKapali","1"); ySil("yeniU"); location.reload(); }
function yDegil(e){ if(e?.code!=="permission-denied") return; ySil("yeniU"); if(YE()) location.reload(); }
document.addEventListener("click", e=>{ const k=e.target.closest('[data-p="old"]'), a=e.target.closest("[data-yeniac]"); if(k&&YE()){ e.preventDefault(); e.stopPropagation(); yKapat(); } if(a){ ySil("yeniKapali"); lsSet("yeniU",S.uid); location.reload(); } }, true);
