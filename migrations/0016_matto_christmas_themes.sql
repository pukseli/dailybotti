-- Add seasonal tag support to matto_themes and seed Finnish Christmas & New Year themes
-- for December 1–31 (12-01..12-31) and New Year's Day (01-01).

ALTER TABLE matto_themes ADD COLUMN season_tag TEXT;
CREATE INDEX IF NOT EXISTS matto_themes_season_tag ON matto_themes(season_tag);

INSERT INTO matto_themes (text, text_key, kind, win_stat, lose_stat, season_tag, added_by, added_at) VALUES
  -- 12-01
  ('Joulukalenterin kaikkien luukkujen avaaminen kerralla ilman huonoa omaatuntoa', 'joulukalenterin kaikkien luukkujen avaaminen kerralla ilman huonoa omaatuntoa', 'funny', 'wis', 'con', '12-01', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Glögikauden avaus ja kiehuvan glögin juominen kieltä polttamatta', 'glögikauden avaus ja kiehuvan glögin juominen kieltä polttamatta', 'funny', 'con', 'wis', '12-01', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Joulukuun loskan ja vaakasuoran räntäsateen selättäminen ilman sateenvarjoa', 'joulukuun loskan ja vaakasuoran räntäsateen selättäminen ilman sateenvarjoa', 'funny', 'con', 'dex', '12-01', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Kauppojen tauottoman joulumusiikin sietäminen ensimmäisenä joulukuun päivänä', 'kauppojen tauottoman joulumusiikin sietäminen ensimmäisenä joulukuun päivänä', 'funny', 'wis', 'cha', '12-01', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),

  -- 12-02
  ('Varastosta kaivetun jouluvalosotkun selvittäminen viidessä minuutissa', 'varastosta kaivetun jouluvalosotkun selvittäminen viidessä minuutissa', 'funny', 'int', 'dex', '12-02', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Parvekkeen jouluvalojen virittäminen pakkasessa ilman jäätyneitä sormia', 'parvekkeen jouluvalojen virittäminen pakkasessa ilman jäätyneitä sormia', 'funny', 'dex', 'con', '12-02', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Sarjakytketyn kynttelikön yhden palaneen lampun jäljittäminen ja korjaus', 'sarjakytketyn kynttelikön yhden palaneen lampun jäljittäminen ja korjaus', 'serious', 'int', 'wis', '12-02', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Naapurin pihan valoshown päihittäminen taktisella koristelulla', 'naapurin pihan valoshown päihittäminen taktisella koristelulla', 'funny', 'cha', 'int', '12-02', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),

  -- 12-03
  ('Raakaan piparkakkutaikinaan kajoaminen ja salasyönti jäämättä kiinni', 'raakaan piparkakkutaikinaan kajoaminen ja salasyönti jäämättä kiinni', 'funny', 'dex', 'con', '12-03', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Piparkakkutalon rakentaminen sulalla sokerilla ja tomusokerikuorrutteella ilman romahdusta', 'piparkakkutalon rakentaminen sulalla sokerilla ja tomusokerikuorrutteella ilman romahdusta', 'serious', 'dex', 'int', '12-03', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Uunissa mustuneiden piparien pelastaminen ja syöminen pokka pitäen', 'uunissa mustuneiden piparien pelastaminen ja syöminen pokka pitäen', 'funny', 'con', 'cha', '12-03', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Piparimuottisodan voittaminen keittiössä ja täydellisen possumuotin omiminen', 'piparimuottisodan voittaminen keittiössä ja täydellisen possumuotin omiminen', 'funny', 'str', 'dex', '12-03', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),

  -- 12-04
  ('Firman pikkujoulubudjetin venyttäminen maksimaaliseen tarjoiluun', 'firman pikkujoulubudjetin venyttäminen maksimaaliseen tarjoiluun', 'funny', 'int', 'wis', '12-04', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Pikkujoulukaraoken haltuunotto ja yleisön hurmaaminen jouluklassikolla', 'pikkujoulukaraoken haltuunotto ja yleisön hurmaaminen jouluklassikolla', 'funny', 'cha', 'wis', '12-04', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Pikkujoulubuffetin strateginen tyhjentäminen ennen pomon puhetta', 'pikkujoulubuffetin strateginen tyhjentäminen ennen pomon puhetta', 'funny', 'dex', 'con', '12-04', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Pikkujoulujen jatkoilta kotiin selviäminen ilman kadonneita kenkiä tai mainetta', 'pikkujoulujen jatkoilta kotiin selviäminen ilman kadonneita kenkiä tai mainetta', 'funny', 'con', 'wis', '12-04', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),

  -- 12-05
  ('Joulutorttujen virheetön tähtitaitto ja hillosilmän keskittäminen', 'joulutorttujen virheetön tähtitaitto ja hillosilmän keskittäminen', 'serious', 'dex', 'wis', '12-05', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Luumuhillo vs. vihreä kuula -joulutorttuväittelyn voittaminen kahvipöydässä', 'luumuhillo vs. vihreä kuula -joulutorttuväittelyn voittaminen kahvipöydässä', 'funny', 'cha', 'int', '12-05', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Tulikuumien joulutorttujen syöntihaaste ilman tomusokerin vetämistä henkeen', 'tulikuumien joulutorttujen syöntihaaste ilman tomusokerin vetämistä henkeen', 'funny', 'con', 'dex', '12-05', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Kivikovan lehtitaikinan sulatus paniikissa juuri ennen vieraiden saapumista', 'kivikovan lehtitaikinan sulatus paniikissa juuri ennen vieraiden saapumista', 'funny', 'int', 'wis', '12-05', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),

  -- 12-06
  ('Itsenäisyyspäivän ja joulunaloituksen yhdistäminen: glögikattila ja kaksi kynttilää ikkunalla', 'itsenäisyyspäivän ja joulunaloituksen yhdistäminen: glögikattila ja kaksi kynttilää ikkunalla', 'serious', 'wis', 'cha', '12-06', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Joulupiparien leivonta ja Linnan juhlien lähetyksen seuraaminen nukahtamatta sohvalle', 'joulupiparien leivonta ja linnan juhlien lähetyksen seuraaminen nukahtamatta sohvalle', 'funny', 'con', 'wis', '12-06', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Pikkujoulujen juhlapuvun silittäminen ja tonttulakin yhdistäminen etikettiin', 'pikkujoulujen juhlapuvun silittäminen ja tonttulakin yhdistäminen etikettiin', 'funny', 'cha', 'dex', '12-06', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Jouluglögin ja juhlaboolin makutesti ilman liiallista maistelua ennen iltauutisia', 'jouluglögin ja juhlaboolin makutesti ilman liiallista maistelua ennen iltauutisia', 'funny', 'con', 'int', '12-06', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),

  -- 12-07
  ('Joulutorin käsityökojulla tinkiminen ja lämpimien villalapasten nappaaminen', 'joulutorin käsityökojulla tinkiminen ja lämpimien villalapasten nappaaminen', 'funny', 'cha', 'wis', '12-07', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Pakkasessa ulkojoulutorilla tarkeneminen pelkän kylmän glögimukin voimin', 'pakkasessa ulkojoulutorilla tarkeneminen pelkän kylmän glögimukin voimin', 'funny', 'con', 'str', '12-07', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Ostoskeskuksen joulupukkikuvassa poseeraaminen pokka pitäen koko porukalla', 'ostoskeskuksen joulupukkikuvassa poseeraaminen pokka pitäen koko porukalla', 'funny', 'cha', 'con', '12-07', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Suuren kattilallisen riisipuuroa keittäminen pohjaan polttamatta', 'suuren kattilallisen riisipuuroa keittäminen pohjaan polttamatta', 'serious', 'wis', 'dex', '12-07', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),

  -- 12-08
  ('Kaveriporukan salaisen joululahja-arvonnan 15 euron täydellisen lahjan keksiminen', 'kaveriporukan salaisen joululahja-arvonnan 15 euron täydellisen lahjan keksiminen', 'funny', 'int', 'cha', '12-08', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Villasukkaparin kutominen joululahjaksi viime tingassa ennen kantapään hajoamista', 'villasukkaparin kutominen joululahjaksi viime tingassa ennen kantapään hajoamista', 'serious', 'dex', 'con', '12-08', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Joulukorttien askartelu ja punaisen kuoripinoon postittaminen ajoissa halvemmalla ikimerkillä', 'joulukorttien askartelu ja punaisen kuoripinoon postittaminen ajoissa halvemmalla ikimerkillä', 'funny', 'wis', 'dex', '12-08', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Sukulaisille lähetettävän joulukirjeen kirjoittaminen kehuskelematta liikaa', 'sukulaisille lähetettävän joulukirjeen kirjoittaminen kehuskelematta liikaa', 'funny', 'cha', 'wis', '12-08', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),

  -- 12-09
  ('Whamageddon-selviytyminen kauppakeskuksessa: Last Christmasin väistely kuukauden ajan', 'whamageddon-selviytyminen kauppakeskuksessa: last christmasin väistely kuukauden ajan', 'funny', 'dex', 'wis', '12-09', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Kauneimmat joululaulut -tilaisuudessa kovinta ja puhtainta laulaminen kirkon penkissä', 'kauneimmat joululaulut -tilaisuudessa kovinta ja puhtainta laulaminen kirkon penkissä', 'funny', 'cha', 'con', '12-09', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Kaikkien suomalaisten joululaulujen kolmansien säkeistöjen muistaminen ulkoa', 'kaikkien suomalaisten joululaulujen kolmansien säkeistöjen muistaminen ulkoa', 'serious', 'int', 'cha', '12-09', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Vakavan ja uskottavan esitelmän pitäminen tonttulakki päässä', 'vakavan ja uskottavan esitelmän pitäminen tonttulakki päässä', 'funny', 'cha', 'wis', '12-09', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),

  -- 12-10
  ('Nettikaupan joululahjatilausten ajoittaminen Postin ruuhka-aikana niin, että paketit ehtivät', 'nettikaupan joululahjatilausten ajoittaminen postin ruuhka-aikana niin, että paketit ehtivät', 'serious', 'int', 'wis', '12-10', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Kadonneen joulupaketin metsästys täydestä pakettiautomaatista ja asiakaspalvelusta', 'kadonneen joulupaketin metsästys täydestä pakettiautomaatista ja asiakaspalvelusta', 'funny', 'wis', 'cha', '12-10', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Oman lahjatoivelistan vihjaileminen sukulaisille hienovaraisesti mutta tehokkaasti', 'oman lahjatoivelistan vihjaileminen sukulaisille hienovaraisesti mutta tehokkaasti', 'funny', 'cha', 'wis', '12-10', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Joulubudjetissa pysyminen ilman yhtäkään heräteostosta itselle lahjaosastolta', 'joulubudjetissa pysyminen ilman yhtäkään heräteostosta itselle lahjaosastolta', 'serious', 'wis', 'cha', '12-10', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),

  -- 12-11
  ('Liukkaan tonttupolkujuoksun selättäminen jääkelillä ilman nastakenkiä', 'liukkaan tonttupolkujuoksun selättäminen jääkelillä ilman nastakenkiä', 'funny', 'dex', 'con', '12-11', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Glögin terästäminen täydellisessä makusuhteessa koko seurueelle', 'glögin terästäminen täydellisessä makusuhteessa koko seurueelle', 'funny', 'int', 'wis', '12-11', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Rusinoiden ja kuorittujen mantelien kalastus glögimukin pohjalta ilman lusikkaa', 'rusinoiden ja kuorittujen mantelien kalastus glögimukin pohjalta ilman lusikkaa', 'funny', 'dex', 'cha', '12-11', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Työpaikan joulupuurotarjoilussa kanelin, sokerin ja voisilmän taktinen optimointi', 'työpaikan joulupuurotarjoilussa kanelin, sokerin ja voisilmän taktinen optimointi', 'funny', 'wis', 'str', '12-11', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),

  -- 12-12
  ('Pihan massiivisten lumitöiden urakointi lumikolalla ennen jouluvieraiden tuloa', 'pihan massiivisten lumitöiden urakointi lumikolalla ennen jouluvieraiden tuloa', 'serious', 'str', 'con', '12-12', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Kolmemetrisen lumiukon rakentaminen nuoskalumesta naapurin pihaa korkeammaksi', 'kolmemetrisen lumiukon rakentaminen nuoskalumesta naapurin pihaa korkeammaksi', 'funny', 'str', 'dex', '12-12', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Pulkkamäen nopeusennätys jäisessä rinteessä tonttulakki päässä kaatumatta', 'pulkkamäen nopeusennätys jäisessä rinteessä tonttulakki päässä kaatumatta', 'funny', 'dex', 'con', '12-12', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Jäätyneen auton oven ja tuulilasin avaaminen joulukuun kireässä pakkasessa', 'jäätyneen auton oven ja tuulilasin avaaminen joulukuun kireässä pakkasessa', 'funny', 'str', 'wis', '12-12', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),

  -- 12-13
  ('Lucian kynttiläkruunun kantaminen päässä vahan tippumatta ja hiusten syttymättä', 'lucian kynttiläkruunun kantaminen päässä vahan tippumatta ja hiusten syttymättä', 'serious', 'dex', 'con', '12-13', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Kultankeltaisten sahramipullien leivonta ja kuohkeuden varmistaminen', 'kultankeltaisten sahramipullien leivonta ja kuohkeuden varmistaminen', 'serious', 'int', 'dex', '12-13', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Pimeimmän joulukuun aamun selättäminen herätyskellon soidessa ilman torkuttamista', 'pimeimmän joulukuun aamun selättäminen herätyskellon soidessa ilman torkuttamista', 'funny', 'con', 'wis', '12-13', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Joulujuhlan tonttuleikin ja piirileikin johtaminen uskottavasti', 'joulujuhlan tonttuleikin ja piirileikin johtaminen uskottavasti', 'funny', 'cha', 'con', '12-13', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),

  -- 12-14
  ('Koko asunnon joulusiivouksen suorittaminen yhdessä iltapäivässä puhtaaksi', 'koko asunnon joulusiivouksen suorittaminen yhdessä iltapäivässä puhtaaksi', 'serious', 'con', 'str', '12-14', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Joulusaunan lauteiden ja kinkku-uunin kuuraaminen säihkyvään kuntoon', 'joulusaunan lauteiden ja kinkku-uunin kuuraaminen säihkyvään kuntoon', 'serious', 'str', 'con', '12-14', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Mattojen tamppaus lumihangessa pakkasella ennätysajassa', 'mattojen tamppaus lumihangessa pakkasella ennätysajassa', 'funny', 'str', 'dex', '12-14', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Kaikkien sotkuisten rojujen piilottaminen komeroihin ennen jouluvieraiden ovikelloa', 'kaikkien sotkuisten rojujen piilottaminen komeroihin ennen jouluvieraiden ovikelloa', 'funny', 'dex', 'int', '12-14', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),

  -- 12-15
  ('Kolmimetrisen joulukuusen kaataminen ja sullominen pieneen henkilöautoon', 'kolmimetrisen joulukuusen kaataminen ja sullominen pieneen henkilöautoon', 'funny', 'str', 'int', '12-15', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Joulukuusen ruuvaaminen kuusenjalkaan luotisuoraan ilman ainuttakaan kirosanaa', 'joulukuusen ruuvaaminen kuusenjalkaan luotisuoraan ilman ainuttakaan kirosanaa', 'funny', 'wis', 'str', '12-15', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Muovikuusen kokoaminen värikoodattujen oksien puuttuessa ilman käyttöohjetta', 'muovikuusen kokoaminen värikoodattujen oksien puuttuessa ilman käyttöohjetta', 'funny', 'int', 'wis', '12-15', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Joulukuusen kastelusta huolehtiminen niin, ettei yksikään neulanen putoa ennen loppiaista', 'joulukuusen kastelusta huolehtiminen niin, ettei yksikään neulanen putoa ennen loppiaista', 'serious', 'wis', 'con', '12-15', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),

  -- 12-16
  ('Joululahjojen paketointi tylsillä saksilla ja juuri loppuvalla teippirullalla', 'joululahjojen paketointi tylsillä saksilla ja juuri loppuvalla teippirullalla', 'funny', 'dex', 'int', '12-16', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Epäsäännöllisen muotoisen lahjan paketointi täysin tunnistamattomaksi paketiksi', 'epäsäännöllisen muotoisen lahjan paketointi täysin tunnistamattomaksi paketiksi', 'funny', 'int', 'dex', '12-16', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Lahjapakettien kätkeminen kotiin niin, etteivät uteliaat löydä niitä ennen aattoa', 'lahjapakettien kätkeminen kotiin niin, etteivät uteliaat löydä niitä ennen aattoa', 'funny', 'wis', 'cha', '12-16', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Tavaratalon ilmaisen lahjapaketointipisteen jonon taktinen voittaminen', 'tavaratalon ilmaisen lahjapaketointipisteen jonon taktinen voittaminen', 'funny', 'cha', 'wis', '12-16', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),

  -- 12-17
  ('Konvehtirasian salasyönti alemmasta kerroksesta niin, ettei päällikerros näytä kosketulta', 'konvehtirasian salasyönti alemmasta kerroksesta niin, ettei päällikerros näytä kosketulta', 'funny', 'dex', 'wis', '12-17', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Joulukonvehtirasian parhaiden suklaiden taktinen kahmiminen heti avaushetkellä', 'joulukonvehtirasian parhaiden suklaiden taktinen kahmiminen heti avaushetkellä', 'funny', 'dex', 'cha', '12-17', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Vihreiden kuulien syöntihaaste: kokonainen rasia yhdellä istumalla', 'vihreiden kuulien syöntihaaste: kokonainen rasia yhdellä istumalla', 'funny', 'con', 'wis', '12-17', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Piparkakku- ja suklaasokerihumalan kestäminen ennen viimeistä työpäivää', 'piparkakku- ja suklaasokerihumalan kestäminen ennen viimeistä työpäivää', 'funny', 'con', 'int', '12-17', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),

  -- 12-18
  ('Joulua edeltävän viimeisen työviikon selviäminen absoluuttisella minimisuorituksella', 'joulua edeltävän viimeisen työviikon selviäminen absoluuttisella minimisuorituksella', 'funny', 'int', 'con', '12-18', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Tyylikkään passiivis-aggressiivisen joululoman poissaoloviestin laatiminen sähköpostiin', 'tyylikkään passiivis-aggressiivisen joululoman poissaoloviestin laatiminen sähköpostiin', 'funny', 'cha', 'int', '12-18', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Työnantajan joululahjakorin todellisen arvon laskeminen ja suhteuttaminen bonuksiin', 'työnantajan joululahjakorin todellisen arvon laskeminen ja suhteuttaminen bonuksiin', 'funny', 'int', 'wis', '12-18', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Kaveriporukan joululoman avajaissaunaillan järjestäminen aikataulussa', 'kaveriporukan joululoman avajaissaunaillan järjestäminen aikataulussa', 'funny', 'cha', 'con', '12-18', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),

  -- 12-19
  ('Koko viikon jouluruokaostosten tekeminen täpötäydessä hypermarketissa ilman raivokohtausta', 'koko viikon jouluruokaostosten tekeminen täpötäydessä hypermarketissa ilman raivokohtausta', 'funny', 'con', 'wis', '12-19', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Parkkipaikan nappaaminen marketin jouluruuhkassa suoraan ulko-oven edestä', 'parkkipaikan nappaaminen marketin jouluruuhkassa suoraan ulko-oven edestä', 'funny', 'dex', 'cha', '12-19', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Alkon jouluruuhkan läpäiseminen ja joulupöydän juomien valinta sommelierin varmuudella', 'alkon jouluruuhkan läpäiseminen ja joulupöydän juomien valinta sommelierin varmuudella', 'serious', 'wis', 'cha', '12-19', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Täyteen ahdettujen ostoskärryjen taittoajo kapeilla käytävillä jouluruuhkassa', 'täyteen ahdettujen ostoskärryjen taittoajo kapeilla käytävillä jouluruuhkassa', 'funny', 'dex', 'str', '12-19', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),

  -- 12-20
  ('Lanttu-, porkkana- ja perunalaatikoiden imellyttäminen ja paistaminen alusta asti', 'lanttu-, porkkana- ja perunalaatikoiden imellyttäminen ja paistaminen alusta asti', 'serious', 'int', 'con', '12-20', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Maksalaatikon rusinakiistan lopullinen ratkaiseminen ja voittaminen', 'maksalaatikon rusinakiistan lopullinen ratkaiseminen ja voittaminen', 'funny', 'cha', 'int', '12-20', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Rosollin leikkaaminen niin, ettei punajuuri värjää kaikkea ennen tarjoilua', 'rosollin leikkaaminen niin, ettei punajuuri värjää kaikkea ennen tarjoilua', 'serious', 'dex', 'wis', '12-20', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Graavilohen täydellisten ohuiden siivujen leikkaaminen fileointiveitsellä', 'graavilohen täydellisten ohuiden siivujen leikkaaminen fileointiveitsellä', 'serious', 'dex', 'str', '12-20', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),

  -- 12-21
  ('Talvipäivänseisauksen pimeimmän päivän voittaminen pelkällä joulumielellä', 'talvipäivänseisauksen pimeimmän päivän voittaminen pelkällä joulumielellä', 'funny', 'con', 'wis', '12-21', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Kivijäisen 8 kilon joulukinkun sulatuksen tarkka ajoittaminen jääkaapissa', 'kivijäisen 8 kilon joulukinkun sulatuksen tarkka ajoittaminen jääkaapissa', 'serious', 'int', 'wis', '12-21', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Joulun menoliikenteen valtatiejonosta selviäminen ilman hermojen menetystä', 'joulun menoliikenteen valtatiejonosta selviäminen ilman hermojen menetystä', 'funny', 'con', 'dex', '12-21', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Sukulaisten ympäripyöreiden lahjatoiveiden ("ei tarvitse ostaa mitään") tulkinta oikein', 'sukulaisten ympäripyöreiden lahjatoiveiden ("ei tarvitse ostaa mitään") tulkinta oikein', 'funny', 'wis', 'int', '12-21', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),

  -- 12-22
  ('Viime hetken lahjapaniikkiostokset kauppakeskuksessa juuri ennen sulkemisaikaa', 'viime hetken lahjapaniikkiostokset kauppakeskuksessa juuri ennen sulkemisaikaa', 'funny', 'dex', 'wis', '12-22', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('ABC-huoltoasemalta ostetun varalahjan uskottava ja sydämellinen perustelu', 'abc-huoltoasemalta ostetun varalahjan uskottava ja sydämellinen perustelu', 'funny', 'cha', 'wis', '12-22', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Jouluruuhkan junalipun tai kotimatkakyydin järjestäminen täydestä kalenterista', 'jouluruuhkan junalipun tai kotimatkakyydin järjestäminen täydestä kalenterista', 'serious', 'int', 'cha', '12-22', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Kaveriporukan joululahjojen pikavaihto ja glögitreffit ennen maalle lähtöä', 'kaveriporukan joululahjojen pikavaihto ja glögitreffit ennen maalle lähtöä', 'funny', 'cha', 'dex', '12-22', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),

  -- 12-23 (Aatonaatto)
  ('Joulukinkun yöpaisto ja paistolämpömittarin vahtiminen hereillä klo 03:00', 'joulukinkun yöpaisto ja paistolämpömittarin vahtiminen hereillä klo 03:00', 'serious', 'con', 'wis', '12-23', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Joulukuusen koristelu aatonaattona rikkomatta yhtäkään suvun vanhaa lasipalloa', 'joulukuusen koristelu aatonaattona rikkomatta yhtäkään suvun vanhaa lasipalloa', 'serious', 'dex', 'wis', '12-23', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Kinkun ensimmäisen lämpimän maistiaisen leikkaaminen ja nahan kuorrutus sinappihunnulla', 'kinkun ensimmäisen lämpimän maistiaisen leikkaaminen ja nahan kuorrutus sinappihunnulla', 'funny', 'str', 'wis', '12-23', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Aatonaaton viimeisen maitokauppakeikan selviytyminen ilman puuttuvia kinkkusinappeja', 'aatonaaton viimeisen maitokauppakeikan selviytyminen ilman puuttuvia kinkkusinappeja', 'funny', 'dex', 'int', '12-23', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),

  -- 12-24 (Jouluaatto)
  ('Joulurauhan julistuksen kuunteleminen Turusta klo 12:00 täydessä hartaudessa ja ryhdissä', 'joulurauhan julistuksen kuunteleminen turusta klo 12:00 täydessä hartaudessa ja ryhdissä', 'serious', 'wis', 'cha', '12-24', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Joulupuuron mantelin löytäminen taktisella kauhomisella nielaisematta sitä vahingossa', 'joulupuuron mantelin löytäminen taktisella kauhomisella nielaisematta sitä vahingossa', 'funny', 'wis', 'dex', '12-24', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Joulusaunan kovimpien löylyjen kestäminen ja lumihankeen pulahtaminen ennen joulupöytää', 'joulusaunan kovimpien löylyjen kestäminen ja lumihankeen pulahtaminen ennen joulupöytää', 'serious', 'con', 'str', '12-24', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Joulupukin keikan vetäminen suvun lapsille paljastumatta ja lahjasäkkiä unohtamatta', 'joulupukin keikan vetäminen suvun lapsille paljastumatta ja lahjasäkkiä unohtamatta', 'funny', 'cha', 'wis', '12-24', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Joulupöydän kolmen santsikierroksen (kinkku, laatikot, kalat, rosolli) selättäminen ennen lahjoja', 'joulupöydän kolmen santsikierroksen (kinkku, laatikot, kalat, rosolli) selättäminen ennen lahjoja', 'funny', 'con', 'str', '12-24', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),

  -- 12-25 (Joulupäivä)
  ('Joulupäivän täydellinen pyjamakooma sohvalla liikkumatta muualle kuin jääkaapille', 'joulupäivän täydellinen pyjamakooma sohvalla liikkumatta muualle kuin jääkaapille', 'funny', 'con', 'dex', '12-25', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Konvehtirasian ja Vihreiden kuulien tyhjennys joulupäivän elokuvamaratonin aikana', 'konvehtirasian ja vihreiden kuulien tyhjennys joulupäivän elokuvamaratonin aikana', 'funny', 'con', 'wis', '12-25', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Joulupäivän kinkkurääppiäisten ja ylijääneen joulupöydän luovin tuunaaminen gourmet-ateriaksi', 'joulupäivän kinkkurääppiäisten ja ylijääneen joulupöydän luovin tuunaaminen gourmet-ateriaksi', 'serious', 'int', 'cha', '12-25', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Joulupäivän yöelämään ja kotikylän paikallisbaariin selviäminen vanhoja koulukavereita väistellen', 'joulupäivän yöelämään ja kotikylän paikallisbaariin selviäminen vanhoja koulukavereita väistellen', 'funny', 'cha', 'con', '12-25', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Koko suvun joulupäivän lautapeli-illan voittaminen ilman perheriitaa tai pelilaudan kaatamista', 'koko suvun joulupäivän lautapeli-illan voittaminen ilman perheriitaa tai pelilaudan kaatamista', 'funny', 'int', 'cha', '12-25', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),

  -- 12-26 (Tapaninpäivä)
  ('Tapaninpäivän tansseissa lattian haltuunotto ja viimeisen valssin voittaminen kinkkuähkyssä', 'tapaninpäivän tansseissa lattian haltuunotto ja viimeisen valssin voittaminen kinkkuähkyssä', 'funny', 'dex', 'con', '12-26', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Tapaninajelu ja joulun paluuliikenteestä selviäminen lumipyryssä nelostiellä', 'tapaninajelu ja joulun paluuliikenteestä selviäminen lumipyryssä nelostiellä', 'serious', 'dex', 'wis', '12-26', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Väärien tai tuplana tulleiden joululahjojen diplomaattinen kehuminen ja vaihtokuitin urkkiminen', 'väärien tai tuplana tulleiden joululahjojen diplomaattinen kehuminen ja vaihtokuitin urkkiminen', 'funny', 'cha', 'wis', '12-26', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Joulun viimeisten sukulaiskahvitusten (glögi, piparit ja tortut) kestäminen kohteliaasti hymyillen', 'joulun viimeisten sukulaiskahvitusten (glögi, piparit ja tortut) kestäminen kohteliaasti hymyillen', 'funny', 'cha', 'con', '12-26', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Kolmannen peräkkäisen päivän jouluruokien syöminen kyllästymättä ja sinappihunnun pelastaminen', 'kolmannen peräkkäisen päivän jouluruokien syöminen kyllästymättä ja sinappihunnun pelastaminen', 'funny', 'con', 'str', '12-26', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),

  -- 12-27 (Välipäivät)
  ('Välipäiväalejen ryntäyksessä parhaiden alelöytöjen nappaaminen kauppakeskuksessa', 'välipäiväalejen ryntäyksessä parhaiden alelöytöjen nappaaminen kauppakeskuksessa', 'funny', 'dex', 'str', '12-27', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Rakettimyynnin avauspäivänä parhaan ilotulitepaketin tinkiminen parkkipaikan myyntikojulta', 'rakettimyynnin avauspäivänä parhaan ilotulitepaketin tinkiminen parkkipaikan myyntikojulta', 'funny', 'cha', 'int', '12-27', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Välipäivien ajantajun katoaminen: oikean viikonpäivän päättely katsomatta puhelinta', 'välipäivien ajantajun katoaminen: oikean viikonpäivän päättely katsomatta puhelinta', 'funny', 'wis', 'int', '12-27', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Joulukinkun jämistä maailman parhaan hernekeiton tai kinkkukiusauksen taikominen', 'joulukinkun jämistä maailman parhaan hernekeiton tai kinkkukiusauksen taikominen', 'serious', 'int', 'wis', '12-27', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),

  -- 12-28 (Välipäivät)
  ('Konvehtirasian pohjan inhokkimakujen syöttäminen muille vakuuttavalla myyntipuheella', 'konvehtirasian pohjan inhokkimakujen syöttäminen muille vakuuttavalla myyntipuheella', 'funny', 'cha', 'wis', '12-28', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Kuivuvan joulukuusen varisevien neulasten imurointi tukkimatta pölynimuria', 'kuivuvan joulukuusen varisevien neulasten imurointi tukkimatta pölynimuria', 'funny', 'dex', 'int', '12-28', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Välipäivien ensimmäiselle kuntosalitreenille selviäminen joulukinkkukuurin jälkeen', 'välipäivien ensimmäiselle kuntosalitreenille selviäminen joulukinkkukuurin jälkeen', 'serious', 'str', 'con', '12-28', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Välipäivien etätyöpäivän selättäminen Teamsissa vihreänä pysyen tekemättä mitään', 'välipäivien etätyöpäivän selättäminen teamsissa vihreänä pysyen tekemättä mitään', 'funny', 'int', 'wis', '12-28', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),

  -- 12-29 (Välipäivät)
  ('Ilotulitebudjetin optimointi alle 50 eurolla niin, että ruutia riittää koko yöksi', 'ilotulitebudjetin optimointi alle 50 eurolla niin, että ruutia riittää koko yöksi', 'serious', 'int', 'cha', '12-29', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Uudenvuoden mökkireissun tai kaveribileiden logistiikan järjestäminen viime hetkellä', 'uudenvuoden mökkireissun tai kaveribileiden logistiikan järjestäminen viime hetkellä', 'serious', 'cha', 'int', '12-29', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Epäonnistuneiden joululahjojen myyminen Tori.fi:ssä jäämättä kiinni lahjan antajalle', 'epäonnistuneiden joululahjojen myyminen tori.fi:ssä jäämättä kiinni lahjan antajalle', 'funny', 'cha', 'wis', '12-29', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Välipäivien ulkojäät ja pakkashuuruinen pipolätkämatsi lähipuiston kentällä', 'välipäivien ulkojäät ja pakkashuuruinen pipolätkämatsi lähipuiston kentällä', 'serious', 'dex', 'con', '12-29', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),

  -- 12-30 (Välipäivät)
  ('Viimeisten nakkipakettien ja perunasalaatin nappaaminen tyhjennetyn marketin hyllystä', 'viimeisten nakkipakettien ja perunasalaatin nappaaminen tyhjennetyn marketin hyllystä', 'funny', 'dex', 'str', '12-30', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Alkon uudenvuodenruuhkan läpäiseminen ja täydellisen kuohuviinin valinta illalle', 'alkon uudenvuodenruuhkan läpäiseminen ja täydellisen kuohuviinin valinta illalle', 'serious', 'wis', 'cha', '12-30', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Uudenvuoden mehiläisvahan ja tähtisädetikkujen metsästys loppuunmyydyistä kaupoista', 'uudenvuoden mehiläisvahan ja tähtisädetikkujen metsästys loppuunmyydyistä kaupoista', 'funny', 'wis', 'dex', '12-30', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Vuoden viimeisten rästitöiden ja laskujen hoitaminen ennen vuoden vaihtumista', 'vuoden viimeisten rästitöiden ja laskujen hoitaminen ennen vuoden vaihtumista', 'serious', 'int', 'con', '12-30', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),

  -- 12-31 (Uudenvuodenaatto)
  ('Ilotulitteiden ja rakettien ampuminen klo 18–02: sytytyspuikon, ampumatelineen ja suojalasien hallinta pakkastuulessa', 'ilotulitteiden ja rakettien ampuminen klo 18–02: sytytyspuikon, ampumatelineen ja suojalasien hallinta pakkastuulessa', 'serious', 'dex', 'wis', '12-31', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Naapuruston näyttävimmän rakettishow''n ja ilotulitepatojen koreografiointi keskiyön hetkeen', 'naapuruston näyttävimmän rakettishow''n ja ilotulitepatojen koreografiointi keskiyön hetkeen', 'funny', 'int', 'cha', '12-31', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Suutariksi jääneen raketin turvallinen käsittely ja kylmän rauhallinen 10 minuutin odotus pakkasessa', 'suutariksi jääneen raketin turvallinen käsittely ja kylmän rauhallinen 10 minuutin odotus pakkasessa', 'serious', 'wis', 'con', '12-31', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Uudenvuodentinan tai mehiläisvahan valaminen kauhalla vesiämpäriin ja tulevan vuoden ennustaminen mestarillisesti', 'uudenvuodentinan tai mehiläisvahan valaminen kauhalla vesiämpäriin ja tulevan vuoden ennustaminen mestarillisesti', 'funny', 'wis', 'dex', '12-31', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Nakit, perunasalaatti ja kuohuviinipullon korkin poksautus tarkalleen klo 00:00 osumatta kattolamppuun', 'nakit, perunasalaatti ja kuohuviinipullon korkin poksautus tarkalleen klo 00:00 osumatta kattolamppuun', 'funny', 'dex', 'cha', '12-31', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Kaupungin torin uudenvuodenjuhlassa ja ilotulituksessa selviäminen kovassa pakkasessa keskiyöhön asti', 'kaupungin torin uudenvuodenjuhlassa ja ilotulituksessa selviäminen kovassa pakkasessa keskiyöhön asti', 'serious', 'con', 'str', '12-31', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),

  -- 01-01 (Uudenvuodenpäivä)
  ('Uudenvuodenpäivän rakettiroskien, keppien ja tyhjien ilotulitepatojen siivoaminen lumihangesta aamupäivällä', 'uudenvuodenpäivän rakettiroskien, keppien ja tyhjien ilotulitepatojen siivoaminen lumihangesta aamupäivällä', 'serious', 'con', 'str', '01-01', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Uudenvuodenpäivän darra-aamu: pizzan tilaaminen ja eloon herääminen ennen klo 16:00', 'uudenvuodenpäivän darra-aamu: pizzan tilaaminen ja eloon herääminen ennen klo 16:00', 'funny', 'con', 'wis', '01-01', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Keski-Euroopan mäkiviikon (Garmisch-Partenkirchen) asiantunteva selostaminen sohvalta käsin', 'keski-euroopan mäkiviikon (garmisch-partenkirchen) asiantunteva selostaminen sohvalta käsin', 'funny', 'cha', 'int', '01-01', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Tipattoman tammikuun ja uuden vuoden kuntokuurin aloittaminen vakuuttavasti ensimmäisenä päivänä', 'tipattoman tammikuun ja uuden vuoden kuntokuurin aloittaminen vakuuttavasti ensimmäisenä päivänä', 'funny', 'wis', 'con', '01-01', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Kadonneiden hanskojen, tonttulakin ja kotiavaimien jäljittäminen uudenvuodenyön jäljiltä', 'kadonneiden hanskojen, tonttulakin ja kotiavaimien jäljittäminen uudenvuodenyön jäljiltä', 'funny', 'int', 'wis', '01-01', 0, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
ON CONFLICT(text_key) DO NOTHING;
