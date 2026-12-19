# Driftsättning av Commercial: körplan

Status 14 december 2026: **planen är klar, ingenting är driftsatt.** Vad som är gjort står i [driftsattning-logg.md](driftsattning-logg.md). Philip godkände den 14 december:

- en DigitalOcean-droplet Basic Regular, 2 vCPU och 4 GB, för högst 24 USD i månaden före skatt;
- en egen förhandsvisningsdomän för högst 15 USD om året. Slutligt val 17 dec: `orqestra-sites.se`, med huvuddomänen `orqestra.se`;
- Cloudflares gratisplan;
- en AI-testbudget på totalt 5 USD för de sex molntesterna.

Beslut den 15 december: molnworkern får en **egen droplet**. Webbappen, hemsidan och Live-servern körs på den
befintliga dropleten (201.79.3.175), utan extra kostnad. Workern kör kod som AI-modellerna har skrivit och kräver root.
På en egen maskin når den varken Live-servern, webbappen eller deras nycklar.

Inget annat kostar pengar i den här planen. Inga riktiga betalningar och ingen offentlig lansering.

## Vem gör vad

| Vem | Gör |
|---|---|
| **Claude i Chrome** (på Philips dator) | Stegen i webbpaneler: Supabase, DigitalOcean, Cloudflare, Stripe (testläge) |
| **Claude Code** (på Philips dator, eller i molnet med datorn ansluten via Remote Control) | Kommandon: Supabase CLI, `ssh`, `deploy.sh`, `verify-server.sh`, kontrollerna |
| **Philip** | Logga in, skriva in lösenord och nycklar direkt i panelerna, och **slutföra varje köp själv** |

**Regler under hela körningen:**
1. **Stoppa före varje köp.** Visa totalpriset, det återkommande priset (per månad eller år, även förnyelsen efter
   första året) och vad som ingår. Philip klickar själv på köpknappen. Fortsätt först när Philip säger att köpet är klart.
2. **Nycklar och lösenord** skrivs bara in i panelerna eller i `/etc/orqestra/*.env` på servern, aldrig i chatten, git eller
   en fil i repot. Kopiera dem inte via skärmbilder.
3. **Dev-projektet** (`wlwspolislzdkdqukdfd`) och Tentify ändras inte. Allt nedan gäller bara Commercial
   (`pcvfhmoedimxzpvsybkh`).
4. **Molnet är avstängt** tills alla kontroller på den riktiga servern går igenom (steg 9).
5. Första testomgången görs med **testkonton och påhittade projektfiler**, aldrig riktiga kunders data.

## Läget i Commercial före driftsättningen

Kontrollerat från Claude Code den 14 december med testkontot och `supabase/tests/live-api-probe.py` (läser bara):
- alla migreringar till och med `20261208220000` finns;
- de sex nya saknas helt: 72 tabeller, kolumner och funktioner;
- användarnas tokens signeras med en asymmetrisk nyckel (ES256). Därför använder workern ett eget konto och en
  access token hook, inte den gamla JWT-hemligheten ([molnproduktion.md](molnproduktion.md), avsnitt 4).

## Steg 1. Säkerhetskopia (Claude i Chrome och Philip)

1. Öppna Supabase → projektet **orqestra-commercial** → Database → Backups.
2. Kontrollera planen överst. Läs av datum och tid för den senaste säkerhetskopian.
   - **Finns en från de senaste 24 timmarna:** skriv ned tiden. Den är återställningspunkten.
   - **Finns ingen** (gratisplanen saknar säkerhetskopior som kan hämtas): gör en egen kopia på Philips dator innan något
     ändras. Supabase CLI frågar efter databasens lösenord:

     ```bash
     supabase db dump --project-ref pcvfhmoedimxzpvsybkh -f commercial-schema-2026-12-14.sql
     ```

     ```bash
     supabase db dump --project-ref pcvfhmoedimxzpvsybkh --data-only -f commercial-data-2026-12-14.sql
     ```

     Filerna innehåller användardata. Lägg dem utanför repot, i en mapp bara Philip når, och radera dem när
     driftsättningen är klar och provad.
3. **Stopp om ingen kopia finns.** Kör inga migreringar då.

## Steg 2. Migreringarna (Claude i Chrome i SQL-redigeraren)

Kör blocken ett i taget och i den här ordningen. Klistra in **hela** filen och kör. Varje block är en transaktion med
migreringen och raden i historiken. Antingen går allt in eller ingenting. Ett block som redan är kört avbryts utan ändring.

| # | Fil i `supabase/deploy/` | Innehåll |
|---|---|---|
| 1 | `commercial-20261211120000_account_sync.sql` | Kontosynk mellan webb och skrivbord |
| 2 | `commercial-20261212100000_billing_stripe.sql` | Stripe, krediter, prenumerationer |
| 3 | `commercial-20261213100000_beta_guard.sql` | Testare, admin, skydd mot missbruk av gratiskrediter |
| 4 | `commercial-20261214100000_cloud_runs.sql` | Molnkörningar: kö, händelser, godkännanden |
| 5 | `commercial-20261215100000_cloud_c1.sql` | Workerns roll, körningstoken, kostnadsredovisning |
| 6 | `commercial-20261216100000_cloud_production.sql` | Workerns konto och hook, filer per körning, avstängning. **Stänger av molnet** |

**Före det första blocket:** kör frågan nedan och skriv av svaret (åtta rader med namn och md5). Den visar
trafikskyddets funktioner, som redan är körda (del 0). Efter det sjätte blocket körs samma fråga igen, och svaret ska
vara exakt detsamma. De sex blocken är kontrollerade att inte röra skyddet
(`supabase/tests/local/commercial-order.local.mjs`). Ett annat svar betyder stopp.

```sql
select p.proname, md5(pg_get_functiondef(p.oid)) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname in ('public', 'private') and p.proname in ('append_work_event', 'append_workspace_event',
  'announce_member_tree_change', 'traffic_take', 'send_limited', 'work_event_critical', 'ms_to_next_minute', 'traffic_report')
order by 1;
```

SHA-256 (de första 16 tecknen) för filerna på main, så att det går att se att rätt fil klistras in:

| Fil | SHA-256 |
|---|---|
| `commercial-20261211120000_account_sync.sql` | `4ccc3e0e3c039c56` |
| `commercial-20261212100000_billing_stripe.sql` | `e721291a468a6d76` |
| `commercial-20261213100000_beta_guard.sql` | `634fbc6e42e2ab59` |
| `commercial-20261214100000_cloud_runs.sql` | `3b05a8b2ee309c59` |
| `commercial-20261215100000_cloud_c1.sql` | `335f0c87b730fb16` |
| `commercial-20261216100000_cloud_production.sql` | `6eab3b4c5df24c85` |

Efter varje block: kontrollera att det står "Success" och inget fel. Vid ett fel: stoppa, kopiera felmeddelandet (inga
data) och kör inget mer.

Kontroll efteråt (läser bara):

```sql
select version, name from supabase_migrations.schema_migrations where version >= '20261211000000' order by version;
select public.admin_cloud_status();
```

- Sju rader: de sex och trafikskyddet `20261217100000`.
- `admin_cloud_status` visar `"enabled": false`.
- Trafikskyddets md5-värden är desamma som före det första blocket.

Claude Code kör sedan `live-api-probe.py` igen och ska få 0 saknade.

**Återställning** om något går fel efter körningen. Det finns två vägar:

- **A. Återställningsfilen** `supabase/deploy/rollback-commercial-six.sql` (provad lokalt med
  `supabase/tests/local/commercial-six-rollback.local.mjs`, 12/12):
  - Den tar bort allt som de sex lade till.
  - Den återställer de tre funktioner som de ändrade (`gateway_account`, `gateway_reserve`, `my_ai_billing`).
  - Den lämnar trafikskyddet och alla befintliga konton orörda.
  - Raderna i de nya tabellerna försvinner.
  - Den vägrar köras om ett konto har planen Max eller Business.
  - Stäng först av de två Auth-hookarna i Dashboard (se filens början).
  - Därefter kan de sex köras igen.
- **B. Säkerhetskopian** (Database → Backups → Restore). Den återställer hela databasen till kopians tidpunkt, så allt
  som hänt sedan dess försvinner också.

### Godkännandepaket (före "godkänd migrering Commercial")

Gör i den här ordningen. Stoppa vid första avvikelse.

1. **Trafikskyddets live-test** mot Commercial ska ha gått igenom (`e2e-commercial.yml`, fasen live: fem av fem).
   Testet kräver att Philip har kört `setup-e2e-dev.ps1 -Target commercial` en gång ([e2e-commercial.md](e2e-commercial.md)).
2. **Färsk säkerhetskopia:** Database → Backups visar en kopia från de senaste 24 timmarna, med Restore-knappen
   tillgänglig. Skriv ned tiden i loggen.
3. **Förkontroll** i SQL-redigeraren. Frågan läser bara. Svaret ska vara exakt de tre raderna nedan. Det visar att Commercial har
   samma versioner av funktionerna som återställningsfilen lägger tillbaka:

   ```sql
   select p.proname, md5(replace(p.prosrc, chr(13), '')) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname in ('gateway_account', 'gateway_reserve', 'my_ai_billing') order by 1;
   ```

   | proname | md5 |
   |---|---|
   | `gateway_account` | `e3ba1d476e2e60883e19b5e695af61f8` |
   | `gateway_reserve` | `e0a928786df74e89b5597325ab1d1de2` |
   | `my_ai_billing` | `6b7d486489322f2cbb57d6115c2111f1` |

   Om en rad avviker körs inget. Claude Code tar då fram en ny återställningsfil.

   Frågan bortser från vagnreturer (`chr(13)`). I Commercial är `gateway_reserve` sparad med Windows-radslut (CRLF), så
   utan `replace` blir md5 `7de61b3824449005e1e009293cdd50c0`. Med `replace` blir den `e0a928786df74e89b5597325ab1d1de2`,
   alltså samma källkod som `20261208220000` och som återställningsfilen lägger tillbaka (kontrollerat 17 dec, läsning
   i SQL-redigeraren).
4. Kör trafikskyddets md5-fråga ovan och spara svaret.
5. Först därefter: Philip skriver "godkänd migrering Commercial", och blocken körs enligt tabellen.

## Steg 3. Edge Functions (Claude Code på Philips dator)

Från en ren checkout av `main`, med Supabase CLI inloggad som Philip. Driftsätt bara mot Commercial:

```bash
supabase functions deploy ai-gateway --project-ref pcvfhmoedimxzpvsybkh
```

```bash
supabase functions deploy billing --no-verify-jwt --project-ref pcvfhmoedimxzpvsybkh
```

`cloud-preview` driftsätts i steg 8, när förhandsvisningsdomänen finns.

Kontroll: Claude Code loggar in med testkontot och läser modellistan från gatewayen. Ett litet textanrop till en billig
modell kostar under 0,01 USD och visas i AI & Billing. Gatewayens nuvarande hemligheter och flaggor lämnas orörda.

## Steg 4. Konton: admin, testare och e-post (Claude i Chrome och SQL)

1. **Admin och testare.** Philip och Edwin loggar in i appen minst en gång, så att kontona finns. Sedan i SQL-redigeraren:

   ```sql
   insert into private.admins (user_id) select id from auth.users where email = '<Philips e-post>';
   insert into public.billing_testers (user_id) select id from auth.users where email in ('<Philips e-post>', '<Edwins e-post>');
   ```

2. **E-post.** Resend kräver en egen domän för appen: `mail.orqestra.se`. Förhandsvisningsdomänen `orqestra-sites.se`
   får aldrig användas för appen eller e-posten ([molnproduktion.md](molnproduktion.md), avsnitt 5).
   - Tills vidare: Supabases inbyggda e-post. Den skickar bara till medlemmar i Supabase-organisationen. Räcker för
     Philip och Edwin om båda är medlemmar (Organization → Team). Gränsen är några brev i timmen.
   - Resend tas i bruk enligt [epost.md](epost.md) när `orqestra.se` är köpt.
3. **Inloggningsinställningar** enligt [epost.md](epost.md), steg 7–8. Site URL är webbappens adress från steg 6.

## Steg 5. Stripe i testläge (Claude i Chrome och Philip)

Bara testläge (testnycklar, testkort 4242 …). Inga riktiga betalningar.

1. Stripe → slå på **Test mode**.
2. Skapa de två begränsade testnycklarna enligt [betalning.md](betalning.md). Philip skriver in dem.
3. Claude Code kör `tools/billing/stripe-setup.mjs --portal` med adminnyckeln och klistrar in SQL:en som skrivs ut.
4. Hemligheterna för funktionen `billing` (namnen står överst i `supabase/functions/billing/index.ts`). Philip skriver
   in värdena under Edge Functions → Secrets.
5. Webhooken mot `https://pcvfhmoedimxzpvsybkh.supabase.co/functions/v1/billing/webhook`, med händelserna i
   [betalning.md](betalning.md). Sedan `STRIPE_WEBHOOK_SECRET`.
6. **Prova:** en testare köper Pro med testkortet. Krediterna kommer en gång, och adminpanelen visar betalningen.

## Steg 6. Webbappen och hemsidan (Claude Code)

Webbappen körs på den befintliga dropleten (201.79.3.175), där Live-servern redan körs. Det kostar inget extra
([webbhosting.md](webbhosting.md), alternativ A). Den ska **inte** ligga på workerns droplet.

1. Kontrollera först att det finns plats: `free -m`, `df -h /` och `uptime`. Cirka 200 MB ledigt minne och 1 GB disk räcker.
2. Bygg paketet på Philips dator (`apps/web/deploy/bundle.sh`), kopiera det och kör `install.sh --check` och sedan
   `install.sh` på dropleten.
3. Öppna `https://web.201-79-3-175.sslip.io`. Hemsidan visas på `/`, och **Start Orqestra** öppnar appen på `/app/`.
4. Adminpanelen körs helst lokalt hos Philip ([beta-skydd.md](beta-skydd.md)), inte på den öppna servern.

Huvuddomänen är `orqestra.se` (slutligt val 17 dec, köps av Philip). När den är köpt och ligger i Cloudflare kör
Philip `deploy/domain.sh orqestra.se` enligt [driftsattning-chrome.md](driftsattning-chrome.md), del G.

## Steg 7. Workerns droplet (Claude i Chrome och Philip)

1. DigitalOcean → Create → Droplets:
   - Region: Amsterdam (AMS3) eller Frankfurt (FRA1).
   - Image: Ubuntu 24.04 LTS x64.
   - Size: **Basic → Regular → 2 vCPU / 4 GB / 80 GB SSD**.
   - Authentication: **SSH key** (Philips; Edwins om han ska kunna logga in). Inget lösenord.
   - **Backups: av.** Det skulle kosta 20 % extra och ingår inte i godkännandet. Workern har ingen egen data.
   - Monitoring: på (gratis).
   - User data: hela `apps/cloud/deploy/cloud-init.yaml`.
   - Hostname: `orqestra-worker-1`.
2. **Stopp före Create Droplet.** Visa priset på sidan, som ska vara 24 USD i månaden, plus eventuell skatt. Inga andra
   tillval: ingen volym, inga backups, ingen lastbalanserare. Philip klickar själv på **Create Droplet**.
3. Skriv ned dropletens IP-adress. Den är inte hemlig.
4. Vänta cirka fem minuter, så att cloud-init hinner klart. Logga sedan in och kör maskinkontrollen. Den ska gå igenom
   allt utom workerns inställningar, som inte finns än:

   ```bash
   ssh root@<ip> 'cloud-init status --wait; bash -s' < apps/cloud/deploy/verify-server.sh
   ```

## Steg 8. Förhandsvisningsdomänen, Cloudflare och HTTPS (Claude i Chrome och Philip)

Förhandsvisningar kör kod som modellerna har skrivit. Därför ska de ligga på en egen registrerbar domän, skild från appen.

1. **Cloudflare-konto**, gratisplanen. Philip loggar in eller skapar kontot.
2. **Domänen `orqestra-sites.se`** (slutligt val 17 dec). Cloudflare Registrar säljer inte `.se`, så den köps hos en
   registrar för `.se`, och namnservrarna pekas sedan till Cloudflare (Add a site → Free). Den används **bara** för
   användargenererade webbplatser, aldrig för appen eller e-post. **Stopp före köpet.** Visa:
   - priset första året;
   - priset för förnyelse per år;
   - eventuell skatt;
   - totalen.

   Förnyelsen måste också vara högst 15 USD per år. Annars stannar vi och Philip bestämmer. Philip slutför köpet själv.
3. **DNS** i Cloudflare för domänen:
   - en post `A`, namn `*`, värde dropletens IP, **Proxied** (orange moln);
   - SSL/TLS → läge **Full (strict)**.
4. **Origin-certifikat:** SSL/TLS → Origin Server → Create Certificate, för `*.orqestra-sites.se` och `orqestra-sites.se`, i 15 år.
   Certifikatet och nyckeln läggs bara på servern i `/etc/orqestra/preview-origin.pem` och
   `/etc/orqestra/preview-origin.key` (root, mode 600). Visa dem inte i chatten.
5. **Servern:** kopiera skriptet och kör det. Det installerar Caddy på 443 med origin-certifikatet, skickar vidare till
   `127.0.0.1:8080` och öppnar 443 bara för Cloudflares adresser:

   ```bash
   scp apps/cloud/deploy/preview-cloudflare.sh root@<ip>:/usr/local/sbin/orqestra-previews
   ```

   ```bash
   ssh root@<ip> 'bash /usr/local/sbin/orqestra-previews orqestra-sites.se'
   ```
6. **Funktionen `cloud-preview`:**
   - En slumpad `ORQ_PREVIEW_SECRET` på minst 32 tecken (`openssl rand -base64 48`). Den genereras på servern och
     skrivs in i Supabase av Philip.
   - `ORQ_PREVIEW_DOMAIN=orqestra-sites.se` i workerns `worker.env` (inte `preview.…`: varje förhandsvisning får en
     värd på en nivå, `<token>.orqestra-sites.se`, som Cloudflares gratiscertifikat täcker).
   - Samma två värden (`ORQ_PREVIEW_DOMAIN` och `ORQ_PREVIEW_SECRET`) som hemligheter i Commercial.
   - Workern, funktionen och skriptet vägrar `orqestra.se` och dess underdomäner som förhandsvisningsdomän.
   - Driftsätt funktionen:

     ```bash
     supabase functions deploy cloud-preview --project-ref pcvfhmoedimxzpvsybkh
     ```

## Steg 9. Workern, kontrollerna och påslag (Claude Code, Claude i Chrome för Supabase)

1. **Workerns konto** i Supabase ([molnproduktion.md](molnproduktion.md), avsnitt 4):
   - Authentication → Users → Add user → `worker-do-fra1-1@workers.orqestra.se`, med Auto Confirm. Adressen tar aldrig emot e-post.
   - Lösenordet genereras på servern (`openssl rand -base64 33`) och skrivs in av Philip.
2. **Registrera** i SQL-redigeraren:

   ```sql
   select public.admin_cloud_worker_register('do-fra1-1', 'worker-do-fra1-1@workers.orqestra.se', 30);
   ```

3. **Hooken:** Authentication → Hooks → Customize Access Token (JWT) Claims → Postgres →
   `public` / `cloud_access_token_hook` → Enable.
   - Logga sedan ut och in i appen med testkontot. Inloggningen ska fungera som förut. Hooken ändrar ingenting för
     andra än workern.
4. **`/etc/orqestra/worker.env`** på servern utifrån `worker.env.example` (root, mode 600). Bara:
   - URL:en och den publika nyckeln;
   - workerns e-post och lösenord;
   - förhandsvisningens domän och hemlighet.

   Ingen servicenyckel och inga AI-nycklar.
5. **Driftsätt** från Philips dator:

   ```bash
   apps/cloud/deploy/deploy.sh root@<ip>
   ```

6. **Alla kontroller** på servern:

   ```bash
   ssh root@<ip> 'orqestra-verify --previews'
   ```

   - Varje rad ska vara `PASS`.
   - Workerns inloggning mot Supabase ska visa att token är `cloud_worker`, att workerns egen funktion svarar och att
     allt annat nekas.
   - **Ett enda `FAIL` betyder att molnet förblir avstängt.**
7. **Slå på** med låga gränser i SQL-redigeraren:

   ```sql
   update private.cloud_settings set max_concurrent = 1, runs_per_day = 5;
   select public.admin_cloud_resume();
   ```

## Steg 10. Första testomgången (Claude Code och Philip)

Testplanen för de sex scenarierna finns i [molnproduktion.md](molnproduktion.md), avsnitt 8.

**Budget**
- Totalt högst 5 USD.
- Varje körning startas med en egen budget på 0,25–1 USD, så att summan aldrig kan passera 5 USD.
- Gatewayens globala månadstak ligger kvar som ett extra skydd. Kontrollera först hur mycket av månadens tak som redan
  är använt.

**Data:** bara testkonton och påhittade projektfiler.

**Efter varje körning:** kör `apps/cloud/deploy/verify-costs.sql` i SQL-redigeraren. Den läser bara, och ska inte ge
några fynd.

## Steg 11. Övervakning och avstängning

- **Hälsokontroll:** var femte minut på servern. DigitalOceans Monitoring larmar för CPU, minne och disk till Philips
  e-post. Ställ in larmen under Monitoring → Create Alert, gratis.
- **Avstängning:** se nedan, och [molnproduktion.md](molnproduktion.md), avsnitt 6.

  ```sql
  select public.admin_cloud_kill('Orsak');
  ```

- **Misstänkt intrång på servern:**

  ```sql
  select public.admin_cloud_worker_revoke('do-fra1-1', 'Orsak');
  ```

  Spärra sedan workerns konto (Authentication → Users → Ban), och stäng av dropleten i DigitalOcean.

## Efter driftsättningen: molnkörning i gemensamma projekt

När steg 10 har gått igenom byggs molnkörning för gemensamma Friends-projekt, så att Philip och Edwin kan arbeta med
samma agenter i samma projekt. Det är utveckling, och planeras då. Det ingår inte i den här driftsättningen.
