#!/usr/bin/env python3
"""Builds runner/regions.json: what warm-up knows about each country.

Written by hand below: each country's languages (with rough shares of what its people read online), its big
cities (for everyday searches such as the weather), its well-known shops, the search engines people there use
when it isn't nearly all Google, the days its weekend falls on, and a few everyday words per language.

Checked against the live services here, so nothing that doesn't exist is shipped:
  * which Google News editions exist (a country and language Google News has no edition for answers with nothing);
  * which countries Apple's music chart covers;
  * that every shop's address resolves.
Time zones and the countries they lie in come from this computer's zone.tab.

Usage: scripts/build-regions.py            probe, and write runner/regions.json
       scripts/build-regions.py --offline  reuse the last probe (build/regions-probe.json)
"""
from __future__ import annotations

import json
import re
import socket
import sys
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "runner" / "regions.json"
PROBE = ROOT / "build" / "regions-probe.json"
UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36"

# code | languages (lang or lang:share,…) | cities | shops
COUNTRIES = """
US | en:.9,es:.1 | New York, Los Angeles, Chicago, Houston, Phoenix, Dallas, Miami, Seattle, Boston, Atlanta, Denver | amazon.com ebay.com walmart.com target.com bestbuy.com etsy.com
GB | en | London, Manchester, Birmingham, Leeds, Glasgow, Liverpool, Bristol, Edinburgh | amazon.co.uk ebay.co.uk argos.co.uk currys.co.uk johnlewis.com
CA | en:.78,fr:.22 | Toronto, Montreal, Vancouver, Calgary, Ottawa, Edmonton | amazon.ca walmart.ca canadiantire.ca bestbuy.ca kijiji.ca
AU | en | Sydney, Melbourne, Brisbane, Perth, Adelaide | amazon.com.au ebay.com.au jbhifi.com.au kmart.com.au gumtree.com.au
IE | en | Dublin, Cork, Galway, Limerick | amazon.ie donedeal.ie adverts.ie
NZ | en | Auckland, Wellington, Christchurch | trademe.co.nz thewarehouse.co.nz
DE | de | Berlin, Hamburg, München, Köln, Frankfurt, Stuttgart, Düsseldorf, Leipzig | amazon.de ebay.de otto.de idealo.de kleinanzeigen.de mediamarkt.de
AT | de | Wien, Graz, Linz, Salzburg, Innsbruck | amazon.de willhaben.at geizhals.at
CH | de:.65,fr:.25,it:.1 | Zürich, Genève, Basel, Bern, Lausanne | digitec.ch galaxus.ch ricardo.ch
LI | de | Vaduz |
FR | fr | Paris, Lyon, Marseille, Toulouse, Nice, Nantes, Bordeaux, Lille | amazon.fr cdiscount.com leboncoin.fr fnac.com darty.com
MC | fr | Monaco |
BE | nl:.58,fr:.42 | Brussel, Antwerpen, Gent, Liège, Charleroi | bol.com coolblue.be 2dehands.be
NL | nl | Amsterdam, Rotterdam, Den Haag, Utrecht, Eindhoven | bol.com coolblue.nl marktplaats.nl
LU | fr:.5,de:.5 | Luxembourg |
ES | es | Madrid, Barcelona, Valencia, Sevilla, Zaragoza, Málaga, Bilbao | amazon.es elcorteingles.es pccomponentes.com wallapop.com milanuncios.com
AD | ca:.6,es:.4 | Andorra la Vella |
PT | pt | Lisboa, Porto, Braga, Coimbra | worten.pt olx.pt fnac.pt
IT | it | Roma, Milano, Napoli, Torino, Palermo, Bologna, Firenze | amazon.it subito.it mediaworld.it unieuro.it
SM | it | San Marino |
VA | it | Roma |
MT | en:.6,mt:.4 | Valletta |
GR | el | Αθήνα, Θεσσαλονίκη, Πάτρα, Ηράκλειο, Λάρισα | skroutz.gr public.gr plaisio.gr kotsovolos.gr e-shop.gr
CY | el:.8,en:.2 | Λευκωσία, Λεμεσός, Λάρνακα |
PL | pl | Warszawa, Kraków, Łódź, Wrocław, Poznań, Gdańsk | allegro.pl olx.pl ceneo.pl mediaexpert.pl
CZ | cs | Praha, Brno, Ostrava, Plzeň | alza.cz heureka.cz mall.cz bazos.cz
SK | sk | Bratislava, Košice, Žilina | alza.sk heureka.sk bazos.sk
HU | hu | Budapest, Debrecen, Szeged, Pécs | emag.hu arukereso.hu jofogas.hu
RO | ro | București, Cluj-Napoca, Timișoara, Iași, Constanța | emag.ro olx.ro altex.ro
MD | ro:.7,ru:.3 | Chișinău |
BG | bg | София, Пловдив, Варна, Бургас | emag.bg olx.bg technopolis.bg
RS | sr | Beograd, Novi Sad, Niš | kupujemprodajem.com gigatron.rs
ME | sr | Podgorica |
BA | bs | Sarajevo, Banja Luka | olx.ba
HR | hr | Zagreb, Split, Rijeka, Osijek | njuskalo.hr
SI | sl | Ljubljana, Maribor | bolha.com mimovrste.com
MK | mk | Скопје, Битола |
AL | sq | Tiranë, Durrës |
XK | sq | Prishtinë |
LT | lt | Vilnius, Kaunas, Klaipėda | pigu.lt skelbiu.lt
LV | lv:.65,ru:.35 | Rīga, Daugavpils | 220.lv ss.com
EE | et:.7,ru:.3 | Tallinn, Tartu | kaup24.ee okidoki.ee
FI | fi:.93,sv:.07 | Helsinki, Tampere, Turku, Oulu | verkkokauppa.com tori.fi gigantti.fi
SE | sv | Stockholm, Göteborg, Malmö, Uppsala | blocket.se prisjakt.nu elgiganten.se
NO | no | Oslo, Bergen, Trondheim, Stavanger | finn.no komplett.no elkjop.no
DK | da | København, Aarhus, Odense, Aalborg | dba.dk pricerunner.dk elgiganten.dk
IS | is | Reykjavík |
RU | ru | Москва, Санкт-Петербург, Новосибирск, Екатеринбург, Казань, Нижний Новгород | ozon.ru wildberries.ru avito.ru dns-shop.ru
UA | uk:.6,ru:.4 | Київ, Харків, Одеса, Дніпро, Львів | rozetka.com.ua olx.ua prom.ua
BY | ru:.85,be:.15 | Минск, Гомель, Брест | onliner.by kufar.by
KZ | ru:.6,kk:.4 | Алматы, Астана, Шымкент | kaspi.kz olx.kz
UZ | uz:.65,ru:.35 | Toshkent, Samarqand | olx.uz
KG | ru:.5,ky:.5 | Бишкек |
TJ | tg:.7,ru:.3 | Душанбе |
TM | tk:.7,ru:.3 | Aşgabat |
AZ | az:.8,ru:.2 | Bakı, Gəncə |
AM | hy:.85,ru:.15 | Երևան |
GE | ka:.85,ru:.15 | თბილისი, ბათუმი |
TR | tr | İstanbul, Ankara, İzmir, Bursa, Antalya | trendyol.com hepsiburada.com sahibinden.com n11.com
IL | he:.8,ar:.1,ru:.1 | תל אביב, ירושלים, חיפה | ksp.co.il zap.co.il yad2.co.il
PS | ar | رام الله, غزة |
SA | ar | الرياض, جدة, مكة, الدمام | noon.com amazon.sa jarir.com
AE | ar:.5,en:.5 | Dubai, Abu Dhabi, Sharjah | noon.com amazon.ae dubizzle.com
QA | ar:.5,en:.5 | Doha |
KW | ar:.8,en:.2 | الكويت |
BH | ar:.7,en:.3 | المنامة |
OM | ar:.8,en:.2 | مسقط |
YE | ar | صنعاء, عدن |
JO | ar | عمان, إربد, الزرقاء, العقبة |
LB | ar:.7,fr:.15,en:.15 | بيروت |
SY | ar | دمشق, حلب |
IQ | ar:.85,ku:.15 | بغداد, البصرة, أربيل |
IR | fa | تهران, مشهد, اصفهان | digikala.com divar.ir
AF | fa:.6,ps:.4 | کابل |
EG | ar | القاهرة, الإسكندرية, الجيزة | amazon.eg jumia.com.eg
LY | ar | طرابلس, بنغازي |
TN | ar:.6,fr:.4 | Tunis, Sfax, Sousse | jumia.com.tn tayara.tn
DZ | ar:.6,fr:.4 | Alger, Oran, Constantine | ouedkniss.com jumia.dz
MA | ar:.55,fr:.45 | Casablanca, Rabat, Marrakech, Fès, Tanger | jumia.ma avito.ma
MR | ar:.6,fr:.4 | Nouakchott |
SD | ar | الخرطوم |
IN | en:.55,hi:.45 | Mumbai, Delhi, Bengaluru, Hyderabad, Chennai, Kolkata, Pune, Ahmedabad | flipkart.com amazon.in myntra.com meesho.com croma.com
PK | en:.6,ur:.4 | Karachi, Lahore, Islamabad, Faisalabad | daraz.pk olx.com.pk
BD | bn:.75,en:.25 | ঢাকা, চট্টগ্রাম, খুলনা | daraz.com.bd bikroy.com
LK | si:.6,en:.25,ta:.15 | Colombo, Kandy | daraz.lk ikman.lk
NP | ne:.7,en:.3 | Kathmandu, Pokhara | daraz.com.np
BT | en | Thimphu |
MV | en | Malé |
ID | id | Jakarta, Surabaya, Bandung, Medan, Semarang | tokopedia.com shopee.co.id bukalapak.com lazada.co.id
MY | ms:.55,en:.3,zh:.15 | Kuala Lumpur, Johor Bahru, Penang | shopee.com.my lazada.com.my mudah.my
SG | en:.7,zh:.3 | Singapore | shopee.sg lazada.sg carousell.sg
BN | ms:.7,en:.3 | Bandar Seri Begawan |
PH | en:.6,tl:.4 | Manila, Cebu, Davao, Quezon City | shopee.ph lazada.com.ph
TH | th | กรุงเทพ, เชียงใหม่, ภูเก็ต | shopee.co.th lazada.co.th
VN | vi | Hà Nội, Hồ Chí Minh, Đà Nẵng | shopee.vn tiki.vn lazada.vn
KH | km | Phnom Penh |
LA | lo | Vientiane |
MM | my | Yangon |
TL | pt:.5,id:.5 | Dili |
JP | ja | 東京, 大阪, 名古屋, 札幌, 福岡, 横浜 | rakuten.co.jp amazon.co.jp kakaku.com
KR | ko | 서울, 부산, 인천, 대구 | coupang.com gmarket.co.kr 11st.co.kr
KP | ko | 평양 |
CN | zh | 北京, 上海, 广州, 深圳, 成都 | jd.com taobao.com
TW | zh | 台北, 高雄, 台中 | shopee.tw momoshop.com.tw pchome.com.tw
HK | zh:.75,en:.25 | 香港 | hktvmall.com price.com.hk
MO | zh | 澳門 |
MN | mn | Улаанбаатар |
MX | es | Ciudad de México, Guadalajara, Monterrey, Puebla, Tijuana | mercadolibre.com.mx amazon.com.mx liverpool.com.mx coppel.com
GT | es | Guatemala |
BZ | en | Belize City |
SV | es | San Salvador |
HN | es | Tegucigalpa, San Pedro Sula |
NI | es | Managua |
CR | es | San José |
PA | es | Panamá |
CU | es | La Habana |
DO | es | Santo Domingo, Santiago |
PR | es:.8,en:.2 | San Juan |
HT | fr | Port-au-Prince |
JM | en | Kingston |
TT | en | Port of Spain |
BS | en | Nassau |
BB | en | Bridgetown |
AG | en | |
DM | en | |
GD | en | |
KN | en | |
LC | en | |
VC | en | |
KY | en | |
BM | en | |
VG | en | |
VI | en | |
TC | en | |
AW | nl | |
CW | nl | |
GP | fr | |
MQ | fr | |
GF | fr | |
CO | es | Bogotá, Medellín, Cali, Barranquilla | mercadolibre.com.co falabella.com.co
VE | es | Caracas, Maracaibo, Valencia | mercadolibre.com.ve
EC | es | Quito, Guayaquil | mercadolibre.com.ec
PE | es | Lima, Arequipa, Trujillo | mercadolibre.com.pe falabella.com.pe
BO | es | La Paz, Santa Cruz, Cochabamba |
CL | es | Santiago, Valparaíso, Concepción | mercadolibre.cl falabella.com
AR | es | Buenos Aires, Córdoba, Rosario, Mendoza | mercadolibre.com.ar
UY | es | Montevideo | mercadolibre.com.uy
PY | es | Asunción |
BR | pt | São Paulo, Rio de Janeiro, Belo Horizonte, Brasília, Salvador, Curitiba, Fortaleza | mercadolivre.com.br amazon.com.br magazineluiza.com.br americanas.com.br olx.com.br
GY | en | Georgetown |
SR | nl | Paramaribo |
ZA | en:.85,af:.15 | Johannesburg, Cape Town, Durban, Pretoria | takealot.com gumtree.co.za makro.co.za
NG | en | Lagos, Abuja, Kano, Ibadan | jumia.com.ng jiji.ng konga.com
GH | en | Accra, Kumasi | jumia.com.gh jiji.com.gh
KE | en:.8,sw:.2 | Nairobi, Mombasa | jumia.co.ke jiji.co.ke
TZ | sw:.6,en:.4 | Dar es Salaam, Dodoma |
UG | en | Kampala | jumia.ug jiji.ug
ET | am:.6,en:.4 | Addis Ababa |
RW | en:.6,fr:.4 | Kigali |
ZW | en | Harare |
ZM | en | Lusaka |
BW | en | Gaborone |
NA | en | Windhoek |
MW | en | Lilongwe |
LS | en | Maseru |
SZ | en | Mbabane |
LR | en | Monrovia |
SL | en | Freetown |
GM | en | Banjul |
SS | en | Juba |
ER | en | Asmara |
SO | so:.6,ar:.2,en:.2 | Mogadishu |
SN | fr | Dakar | jumia.sn
CI | fr | Abidjan | jumia.ci
CM | fr:.75,en:.25 | Douala, Yaoundé |
ML | fr | Bamako |
BF | fr | Ouagadougou |
NE | fr | Niamey |
TG | fr | Lomé |
BJ | fr | Cotonou |
GN | fr | Conakry |
CD | fr | Kinshasa |
CG | fr | Brazzaville |
GA | fr | Libreville |
TD | fr:.6,ar:.4 | N'Djamena |
CF | fr | Bangui |
BI | fr | Bujumbura |
DJ | fr:.6,ar:.4 | Djibouti |
KM | fr:.6,ar:.4 | Moroni |
MG | fr:.6,mg:.4 | Antananarivo |
MU | fr:.6,en:.4 | Port Louis |
SC | en:.5,fr:.5 | Victoria |
RE | fr | Saint-Denis |
YT | fr | |
AO | pt | Luanda |
MZ | pt | Maputo |
CV | pt | Praia |
GW | pt | Bissau |
ST | pt | |
GQ | es | Malabo |
FJ | en | Suva |
PG | en | Port Moresby |
WS | en | |
TO | en | |
SB | en | |
VU | en:.5,fr:.5 | |
GU | en | |
NC | fr | Nouméa |
PF | fr | Papeete |
"""

# Where it isn't nearly all Google. Shares are rough, from StatCounter's country pages (2026).
ENGINES = {
    "RU": {"yandex": 0.70, "google": 0.28, "bing": 0.02},
    "BY": {"google": 0.60, "yandex": 0.38, "bing": 0.02},
    "KZ": {"google": 0.72, "yandex": 0.26, "bing": 0.02},
    "TR": {"google": 0.80, "yandex": 0.15, "bing": 0.05},
    "KR": {"google": 0.48, "naver": 0.43, "bing": 0.09},
    "JP": {"google": 0.62, "bing": 0.26, "yahoo_jp": 0.12},
    "CZ": {"google": 0.81, "seznam": 0.14, "bing": 0.05},
    "CN": {"bing": 1.0},
    "US": {"google": 0.80, "bing": 0.15, "duckduckgo": 0.05},
    "GB": {"google": 0.86, "bing": 0.11, "duckduckgo": 0.03},
    "DE": {"google": 0.83, "bing": 0.12, "duckduckgo": 0.05},
    "FR": {"google": 0.86, "bing": 0.11, "duckduckgo": 0.03},
    "CA": {"google": 0.85, "bing": 0.12, "duckduckgo": 0.03},
    "AU": {"google": 0.88, "bing": 0.10, "duckduckgo": 0.02},
}
DEFAULT_ENGINES = {"google": 0.92, "bing": 0.06, "duckduckgo": 0.02}

# The days (Monday = 0) the weekend falls on, where it isn't Saturday and Sunday.
WEEKENDS = {**{c: [4, 5] for c in "SA EG DZ LY IQ JO KW BH OM QA YE SY PS SD IL BD MV DJ".split()}, "IR": [3, 4], "AF": [3, 4], "NP": [5], "SO": [4]}

# A few everyday words per language: what a search for the weather, a recipe, the TV listings, a horoscope or "how to…"
# starts with, and five pastimes. The search engine's own suggestions turn each into what people there really type.
KEYS = ["weather", "recipe", "tv", "horoscope", "how", "cars", "travel", "games", "fashion"]
PHRASES = {
    "en": "weather | recipe | tv guide | horoscope | how to | cars | travel | games | fashion",
    "es": "clima | receta | programación tv | horóscopo | cómo hacer | coches | viajes | juegos | moda",
    "pt": "previsão do tempo | receita | programação tv | horóscopo | como fazer | carros | viagens | jogos | moda",
    "fr": "météo | recette | programme tv | horoscope | comment faire | voiture | voyage | jeux | mode",
    "de": "wetter | rezept | tv programm | horoskop | wie | auto | reisen | spiele | mode",
    "it": "meteo | ricetta | programmi tv | oroscopo | come fare | auto | viaggi | giochi | moda",
    "nl": "weer | recept | tv gids | horoscoop | hoe | auto | reizen | spellen | mode",
    "pl": "pogoda | przepis | program tv | horoskop | jak zrobić | samochody | podróże | gry | moda",
    "ru": "погода | рецепт | телепрограмма | гороскоп | как сделать | автомобили | путешествия | игры | мода",
    "uk": "погода | рецепт | телепрограма | гороскоп | як зробити | автомобілі | подорожі | ігри | мода",
    "tr": "hava durumu | yemek tarifi | tv yayın akışı | burç yorumları | nasıl yapılır | araba | tatil | oyunlar | moda",
    "el": "καιρός | συνταγή | πρόγραμμα τηλεόρασης | ζώδια | πώς να | αυτοκίνητα | ταξίδια | παιχνίδια | μόδα",
    "bg": "времето | рецепта | тв програма | хороскоп | как да | автомобили | пътуване | игри | мода",
    "ro": "vremea | rețetă | program tv | horoscop | cum să | mașini | vacanță | jocuri | modă",
    "hu": "időjárás | recept | tv műsor | horoszkóp | hogyan | autó | utazás | játékok | divat",
    "cs": "počasí | recept | tv program | horoskop | jak | auta | dovolená | hry | móda",
    "sk": "počasie | recept | tv program | horoskop | ako | autá | dovolenka | hry | móda",
    "sr": "vremenska prognoza | recept | tv program | horoskop | kako | automobili | putovanja | igre | moda",
    "hr": "vremenska prognoza | recept | tv program | horoskop | kako | automobili | putovanja | igre | moda",
    "bs": "vremenska prognoza | recept | tv program | horoskop | kako | automobili | putovanja | igre | moda",
    "sl": "vreme | recept | tv spored | horoskop | kako | avtomobili | potovanja | igre | moda",
    "lt": "orai | receptas | tv programa | horoskopas | kaip | automobiliai | kelionės | žaidimai | mada",
    "lv": "laika prognoze | recepte | tv programma | horoskops | kā | auto | ceļojumi | spēles | mode",
    "et": "ilm | retsept | telekava | horoskoop | kuidas | autod | reisid | mängud | mood",
    "fi": "sää | resepti | tv ohjelmat | horoskooppi | miten | autot | matkat | pelit | muoti",
    "sv": "väder | recept | tv tablå | horoskop | hur | bilar | resor | spel | mode",
    "no": "vær | oppskrift | tv guide | horoskop | hvordan | biler | reiser | spill | mote",
    "da": "vejr | opskrift | tv guide | horoskop | hvordan | biler | rejser | spil | mode",
    "ar": "الطقس | طريقة عمل | | الأبراج | كيف | سيارات | السفر | ألعاب | موضة",
    "he": "מזג אוויר | מתכון | לוח שידורים | הורוסקופ | איך | רכב | טיולים | משחקים | אופנה",
    "fa": "هواشناسی | طرز تهیه | | فال | چگونه | خودرو | سفر | بازی | مد",
    "hi": "मौसम | रेसिपी | | राशिफल | कैसे | कार | यात्रा | गेम | फैशन",
    "bn": "আবহাওয়া | রেসিপি | | রাশিফল | কিভাবে | গাড়ি | ভ্রমণ | গেম | ফ্যাশন",
    "ur": "موسم | بنانے کا طریقہ | | | کیسے | گاڑی | سفر | گیمز | فیشن",
    "id": "cuaca | resep | jadwal tv | zodiak | cara | mobil | wisata | game | fashion",
    "ms": "cuaca | resepi | jadual tv | | cara | kereta | pelancongan | permainan | fesyen",
    "th": "พยากรณ์อากาศ | สูตร | ผังรายการทีวี | ดูดวง | วิธี | รถยนต์ | ที่เที่ยว | เกม | แฟชั่น",
    "vi": "thời tiết | cách làm | lịch phát sóng | tử vi | cách | xe ô tô | du lịch | game | thời trang",
    "ja": "天気 | レシピ | テレビ番組表 | 占い | やり方 | 車 | 旅行 | ゲーム | ファッション",
    "ko": "날씨 | 레시피 | 편성표 | 운세 | 하는 법 | 자동차 | 여행 | 게임 | 패션",
    "zh": "天气 | 做法 | 电视节目表 | 星座运势 | 怎么 | 汽车 | 旅游 | 游戏 | 时尚",
    # Where a country says it differently from the rest of its language.
    "es-ES": "el tiempo | | | | | | | |",
    "pt-PT": "tempo | | | | | | | |",
    "en-GB": "| | | | | | holidays | |",
}

# The words of the eight news sections, for the countries Google News has no edition for: its search is asked for
# them instead (with one of the country's cities, where other countries share the language).
TOPICS = ["nation", "world", "business", "technology", "entertainment", "sports", "science", "health"]
TOPIC_WORDS = {
    "en": "news | world | business | technology | entertainment | sports | science | health",
    "es": "noticias | mundo | economía | tecnología | espectáculos | deportes | ciencia | salud",
    "fr": "actualités | monde | économie | technologie | culture | sport | science | santé",
    "pt": "notícias | mundo | economia | tecnologia | entretenimento | desporto | ciência | saúde",
    "ar": "أخبار | العالم | اقتصاد | تكنولوجيا | ترفيه | رياضة | علوم | صحة",
    "ru": "новости | мир | экономика | технологии | шоу-бизнес | спорт | наука | здоровье",
    "de": "nachrichten | welt | wirtschaft | technik | unterhaltung | sport | wissenschaft | gesundheit",
    "it": "notizie | mondo | economia | tecnologia | spettacoli | sport | scienza | salute",
    "nl": "nieuws | wereld | economie | technologie | entertainment | sport | wetenschap | gezondheid",
    "el": "ειδήσεις | κόσμος | οικονομία | τεχνολογία | showbiz | αθλητικά | επιστήμη | υγεία",
    "ro": "știri | lume | economie | tehnologie | divertisment | sport | știință | sănătate",
    "sr": "vesti | svet | ekonomija | tehnologija | zabava | sport | nauka | zdravlje",
    "da": "nyheder | udland | økonomi | teknologi | underholdning | sport | videnskab | sundhed",
    "fi": "uutiset | ulkomaat | talous | teknologia | viihde | urheilu | tiede | terveys",
    "hr": "vijesti | svijet | gospodarstvo | tehnologija | showbiz | sport | znanost | zdravlje",
    "bs": "vijesti | svijet | ekonomija | tehnologija | showbiz | sport | nauka | zdravlje",
    "et": "uudised | välismaa | majandus | tehnoloogia | meelelahutus | sport | teadus | tervis",
    "sq": "lajme | bota | ekonomi | teknologji | argëtim | sport | shkencë | shëndet",
    "mk": "вести | свет | економија | технологија | забава | спорт | наука | здравје",
    "is": "fréttir | erlent | viðskipti | tækni | afþreying | íþróttir | vísindi | heilsa",
    "fa": "اخبار | جهان | اقتصاد | فناوری | سرگرمی | ورزش | علم | سلامت",
    "ur": "خبریں | دنیا | کاروبار | ٹیکنالوجی | تفریح | کھیل | سائنس | صحت",
    "ms": "berita | dunia | ekonomi | teknologi | hiburan | sukan | sains | kesihatan",
    "az": "xəbərlər | dünya | iqtisadiyyat | texnologiya | əyləncə | idman | elm | sağlamlıq",
    "kk": "жаңалықтар | әлем | экономика | технология | ойын-сауық | спорт | ғылым | денсаулық",
    "ka": "ახალი ამბები | მსოფლიო | ეკონომიკა | ტექნოლოგიები | გართობა | სპორტი | მეცნიერება | ჯანმრთელობა",
    "hy": "լուրեր | աշխարհ | տնտեսություն | տեխնոլոգիա | ժամանց | սպորտ | գիտություն | առողջություն",
    "sw": "habari | dunia | uchumi | teknolojia | burudani | michezo | sayansi | afya",
    "tl": "balita | mundo | negosyo | teknolohiya | showbiz | sports | agham | kalusugan",
    "ne": "समाचार | विश्व | अर्थ | प्रविधि | मनोरञ्जन | खेलकुद | विज्ञान | स्वास्थ्य",
    "si": "පුවත් | ලෝකය | ව්‍යාපාර | තාක්ෂණය | විනෝදාස්වාදය | ක්‍රීඩා | විද්‍යාව | සෞඛ්‍ය",
    "km": "ព័ត៌មាន | ពិភពលោក | សេដ្ឋកិច្ច | បច្ចេកវិទ្យា | កម្សាន្ត | កីឡា | វិទ្យាសាស្ត្រ | សុខភាព",
    "my": "သတင်း | ကမ္ဘာ | စီးပွားရေး | နည်းပညာ | ဖျော်ဖြေရေး | အားကစား | သိပ္ပံ | ကျန်းမာရေး",
    "mn": "мэдээ | дэлхий | эдийн засаг | технологи | энтертайнмент | спорт | шинжлэх ухаан | эрүүл мэнд",
    "uz": "yangiliklar | dunyo | iqtisodiyot | texnologiya | ko'ngilochar | sport | fan | salomatlik",
    "am": "ዜና | ዓለም | ቢዝነስ | ቴክኖሎጂ | መዝናኛ | ስፖርት | ሳይንስ | ጤና",
}

# How Google News names a language in an edition, where it isn't the bare code; and the countries whose own form
# of it comes first (asked for the other, Google News answers too, in the wrong form).
NEWS_LANG = {"es": ["es-419", "es"], "pt": ["pt-419", "pt-150"], "zh": ["zh-Hans", "zh-Hant"], "tl": ["fil"]}
NEWS_OWN = {("ES", "es"): "es", ("PT", "pt"): "pt-150", ("TW", "zh"): "zh-Hant", ("HK", "zh"): "zh-Hant", ("MO", "zh"): "zh-Hant"}


def parse_countries() -> dict:
    out = {}
    for line in COUNTRIES.strip().splitlines():
        code, langs, cities, shops = [p.strip() for p in line.split("|")]
        pairs = []
        for item in langs.split(","):
            lang, _, share = item.partition(":")
            pairs.append([lang.strip(), float(share) if share else 1.0])
        total = sum(s for _, s in pairs)
        out[code] = {"langs": [[lang, round(s / total, 2)] for lang, s in pairs],
                     "cities": [c.strip() for c in cities.split(",") if c.strip()],
                     "shops": shops.split()}
    return out


def words(table: dict, keys: list[str]) -> dict:
    out = {}
    for lang, line in table.items():
        parts = [p.strip() for p in line.split("|")]
        assert len(parts) == len(keys), f"{lang}: {len(parts)} words for {len(keys)} keys"
        out[lang] = {k: w for k, w in zip(keys, parts) if w}
    return out


def get(url: str, timeout: float = 20) -> str:
    try:
        with urllib.request.urlopen(urllib.request.Request(url, headers={"User-Agent": UA}), timeout=timeout) as r:
            return r.read().decode("utf-8", "replace") if r.status == 200 else ""
    except Exception:
        return ""


def news_edition(code: str, lang: str) -> str | None:
    """The Google News edition for this country and language ("GR:el" with its hl), if there is one."""
    forms = NEWS_LANG.get(lang, [lang])
    for hl in sorted(forms, key=lambda f: f != NEWS_OWN.get((code, lang))):
        xml = get(f"https://news.google.com/rss?hl={hl}&gl={code}&ceid={code}:{hl}")
        link = re.search(r"<link>(.*?)</link>", xml)
        if xml.count("<item>") >= 10 and link and f"gl={code}" in link.group(1):
            return hl
    return None


def has_music(code: str) -> bool:
    raw = get(f"https://rss.marketingtools.apple.com/api/v2/{code.lower()}/music/most-played/10/songs.json")
    try:
        return len(json.loads(raw)["feed"]["results"]) >= 5
    except Exception:
        return False


def resolves(host: str) -> bool:
    try:
        socket.getaddrinfo(host, 443)
        return True
    except OSError:
        return False


def zones() -> dict:
    out = {}
    for line in Path("/usr/share/zoneinfo/zone.tab").read_text().splitlines():
        if line and not line.startswith("#"):
            code, _coords, zone = line.split("\t")[:3]
            out[zone] = code
    return out


def probe(countries: dict) -> dict:
    jobs = [("news", c, lang) for c, d in countries.items() for lang, _ in d["langs"]]
    jobs += [("music", c, "") for c in countries]
    jobs += [("shop", h, "") for h in sorted({h for d in countries.values() for h in d["shops"]})]

    def run(job):
        kind, a, b = job
        return job, news_edition(a, b) if kind == "news" else has_music(a) if kind == "music" else resolves(a)

    got = {"news": {}, "music": {}, "shop": {}}
    with ThreadPoolExecutor(8) as pool:
        for n, ((kind, a, b), value) in enumerate(pool.map(run, jobs)):
            got[kind][f"{a}:{b}" if b else a] = value
            if n % 50 == 0:
                print(f"  {n}/{len(jobs)}", file=sys.stderr)
    return got


def main() -> None:
    countries = parse_countries()
    if "--offline" in sys.argv and PROBE.exists():
        got = json.loads(PROBE.read_text())
    else:
        got = probe(countries)
        PROBE.parent.mkdir(parents=True, exist_ok=True)
        PROBE.write_text(json.dumps(got, ensure_ascii=False, indent=1))
    out = {}
    for code, d in sorted(countries.items()):
        entry: dict = {"langs": d["langs"]}
        news = {lang: f"{code}:{got['news'][f'{code}:{lang}']}" for lang, _ in d["langs"] if got["news"].get(f"{code}:{lang}")}
        if news:
            entry["news"] = news
        if got["music"].get(code):
            entry["music"] = True
        if d["cities"]:
            entry["cities"] = d["cities"]
        shops = [h for h in d["shops"] if got["shop"].get(h)]
        if shops:
            entry["shops"] = shops
        if code in ENGINES:
            entry["engines"] = ENGINES[code]
        if code in WEEKENDS:
            entry["weekend"] = WEEKENDS[code]
        out[code] = entry
    dead = sorted(h for h, ok in got["shop"].items() if not ok)
    data = {"default_engines": DEFAULT_ENGINES, "countries": out, "phrases": words(PHRASES, KEYS), "topics": words(TOPIC_WORDS, TOPICS),
            "zones": zones()}
    OUT.write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":"), sort_keys=True) + "\n")
    with_news = sum(1 for e in out.values() if e.get("news"))
    print(f"{len(out)} countries: {with_news} with a news edition, {sum(1 for e in out.values() if e.get('music'))} with a music chart, "
          f"{sum(1 for e in out.values() if e.get('shops'))} with shops; {OUT.stat().st_size // 1024} KB")
    if dead:
        print("shops left out (address doesn't resolve): " + ", ".join(dead))
    print("no news edition: " + " ".join(sorted(f"{c}:{lang}" for c, d in countries.items() for lang, _ in d["langs"] if not got["news"].get(f"{c}:{lang}"))))


if __name__ == "__main__":
    main()
