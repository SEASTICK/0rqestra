# Dev Worker: så skapas och registreras identiteten

Status: **förslag och körordning** (2026-12-22, Edwin). Inget av detta är gjort. Det som står som verifierat är läst i koden eller i Dev-databasen
(skrivskyddat). Det som kräver Philip eller en server står som det.

**Beslut som redan är fattade:** ingen ny droplet, ingen uppgradering, ingen ny databas, ingen domän, inga betalda tjänster. Dev-workern är en separat
process på `orqestra-worker-1`, inte en ny maskin. Commercial rörs inte.

## Vad som redan finns på Dev (läst 2026-12-22, skrivskyddat)

| Fråga | Svar |
|---|---|
| Registrerade hostingworkers (`private.hosting_workers`) | 0 |
| Hostingbrytaren (`private.hosting_settings.enabled`) | av |
| Migrationerna `20261222100000` till `130000` | tillämpade (4 av 4) |
| `20261222140000_hosting_workspace_managed` | **tillämpad på Dev 2026-12-22** (på Edwins uppdrag, som uppgav att Philip godkänt; jag har inte sett det godkännandet) |
| `20261222150000_hosting_worker_heartbeat` | **tillämpad på Dev 2026-12-22**, på samma sätt |
| Arbetsrum på Dev | 11 stycken, **alla Cloud-arbetsrum** (`managed`), inga på en arbetsrumsserver |
| Hostade projekt | 0 |

Det sista om arbetsrummen är det som avgör ordningen: utan `20261222140000` kan en deploy av ett delat projekt inte läsa några filer på Dev, eftersom
biljetten från `20261222100000` bara gäller en arbetsrumsserver. Det finns ett test som visar det (`hosting-workspace-managed.pg.test.ts`).

## Varför det inte går att göra helt från den här sessionen

Auth-användaren och registreringen **kan** göras härifrån: jag har gjort exakt det med tillfälliga identiteter (en rad i `auth.users` med ett bcrypt-hash, plus `admin_hosting_worker_register`), och hooken på Dev är nu på. Det som saknas är det sista ledet:
**att lösenordet hamnar i `/etc/orqestra/worker-dev.env` på maskinen utan att passera chatten, git eller GitHub.** Det kräver att något körs på `orqestra-worker-1`, och sessionen har ingen väg dit:

- Maskinen nås bara genom CI-nyckeln i miljön `worker-production`, och den nyckeln kan **bara fyra saker** (sshd:s forced command `orqestra-worker-ssh`): `deploy`, `rollback`, `status` och `verify`. Inget av dem skriver en settings-fil eller installerar en tjänst. Det är med flit (minsta möjliga behörighet), och att ändra det är att ändra maskinens säkerhetsmodell.
- DigitalOcean-verktygen kan lista, skapa och stänga av droplets, men inte köra ett kommando på en befintlig. Det som körs som kommando är DigitalOcean:s sandlådor och MicroVM:ar, som är nya betalda resurser och inte maskinen.
- Det finns ingen SSH-nyckel, ingen dator ansluten till sessionen och inget Management-API-token. Att lägga lösenordet som en GitHub-hemlighet vore att låta det passera GitHub (och det finns ändå inget kommando på maskinen som läser det).
- Att generera lösenordet *här* och flytta det dit är samma sak: det måste passera något. Därför genereras det på maskinen.

**Lösningen är att vända på flödet:** lösenordet skapas på maskinen och lämnar den aldrig; det enda som kommer ut är dess bcrypt-hash, som inte går att logga in med. Hashen räcker för att jag ska kunna skapa och registrera kontot. Därför behövs **en enda åtgärd av någon med root på maskinen** (en SSH-nyckel eller DigitalOcean:s webbkonsol), inte Dashboard.

## Körordning

1. ~~Tillämpa `20261222140000` och `150000` på Dev~~ **Gjort** (på Edwins uppdrag). ~~Hooken~~ **Påslagen och verifierad** (en token fick `role: hosting_worker` och `worker_id`).
2. **En Dev-release av workern** (maskinens `gh-20261218-180250-5402c2017397` är från före hosting och kan inte köra Dev-läget). Den byggs av CI från exakt den här committen och går att kontrollera:
   - Bygget är `worker.cjs` från `apps/cloud` (`npm --prefix apps/cloud run build`). Arbetsflödet `Deploy cloud worker` bygger det på varje PR-körning och sparar det som artefakten `worker`; loggen skriver dess `sha256`.
   - **Samma byggfil kan byggas om lokalt och ger samma sha256** (provat: lokalt bygge och CI-bygget av `06ce93bf` gav båda `5c98563ebd818111406e53a34b6fd094934fdfaa6c449704c177ba872d78d216`). Det är kontrollen att ingen har bytt filen.
   - Den nya releasen läggs i `/opt/orqestra-worker-dev/releases/<version>/` med en egen `current`-länk. **Commercials `/opt/orqestra-worker/current` rörs aldrig**, och installationen startar, stoppar eller laddar om ingenting.
   - Installationen vägrar en fil vars sha256 inte stämmer, och en fil som inte har hosting-stöd (den startas en gång utan inställningar och måste svara att hosting-läget behöver `ORQ_HOSTING`; en build från före hosting gör det inte).
   - **Bygget måste innehålla rättningen i gatewayen** (commit `dde95d3`, grenen `claude/nice-newton-iv5wt8`). Med ett bygge från `main` före den frågar
     gatewayen databasen med fel projekt-id och nekar varje besökare, och raderade projekt städas inte från maskinen. Bygget från grenen (commit `b4424f7`) har sha256
     `f51f2141103f1766d89b067a29ca687688c822b947f97d9f56e0516dfb3cf8e5` (byggt två gånger i rena kopior, samma resultat).
     **Läget 2026-12-23:** Codex rapporterar att releasen `dev-20261223-b4424f7` är installerad och startad om 08:35:30 UTC, med 29 godkända kontroller efter start. **Läst i Dev:s loggar:** den nya processen anropar
     `hosting_purge_claim` var 15:e sekund, alltid med svaret 200, och den förra processens sista anrop kom 08:35:29. Ett raderat testprojekt togs om hand av workern 4,2 sekunder efter ägarens tredje steg (utan container på maskinen).
3. **Någon med root på maskinen** (inget av detta startar något):
   ```bash
   # 1. På en dator med repot och gh inloggad: hämta CI:s build av committen och kontrollera den
   gh run download <körningens id> -R 0rqestra/0rqestra -n worker -D dev-worker-artifact
   sha256sum dev-worker-artifact/worker.cjs      # ska vara samma som i bygglogen och som `npm --prefix apps/cloud run build` ger lokalt
   # 2. Kopiera filerna till maskinen
   scp dev-worker-artifact/worker.cjs apps/cloud/deploy/{install-dev-release.sh,setup-dev-worker.sh,verify-hosting.sh,orqestra-worker-dev.service,worker-dev.env.example} root@161.35.194.152:/root/dev-worker/
   # 3. På maskinen, som root
   cd /root/dev-worker
   bash install-dev-release.sh install worker.cjs <sha256 från steg 1> dev-<datum>-<commit7>
   ORQ_SUPABASE_PUBLISHABLE_KEY=<Dev-projektets publishable key, den offentliga i apps/desktop/teams-config.json> bash setup-dev-worker.sh
   ```
   `install-dev-release.sh` skriver var releasen hamnade. `setup-dev-worker.sh` skapar `/etc/orqestra/worker-dev.env` (root:root, 0600) med ett genererat lösenord och en gateway-hemlighet, lägger enheten på plats **utan att aktivera eller starta den**, rör inte `worker.env`
   och **ändrar inte rättigheterna på `/etc/orqestra`** (root-only, 0700; finns mappen lämnas den som den är), och skriver **en enda rad** till standard ut:
   `{"worker":"dev-hosting-1","email":"dev-hosting-1@workers.invalid","bcrypt":"$2b$10$…"}`. Den raden innehåller ingen hemlighet och klistras in i chatten. Saknas ett bcrypt-verktyg säger skriptet vilket paket som behövs
   (`python3-bcrypt`, `whois` eller `apache2-utils`); att installera ett paket är ert beslut, inte skriptets.
4. ~~**Jag** skapar Auth-kontot och registrerar workern~~ **Gjort 2026-12-23** på Dev med raden som `setup-dev-worker.sh` skrev ut (bcrypt-hashen; lösenordet har jag aldrig sett): en rad i `auth.users` och `auth.identities` för `dev-hosting-1@workers.invalid`
   och `admin_hosting_worker_register('dev-hosting-1', <id>, 30)`. Kontrollerat mot Dev: registrerad, giltig i cirka 30 dagar (förnyas med ett nytt anrop), inte återkallad, **medlem i inget team** (kontot är aldrig en person), åtkomsthooken ger `role: hosting_worker` och `worker_id: dev-hosting-1`,
   och hostingbrytaren (`private.hosting_settings.enabled`) är **fortfarande av**. Det här är inte samma sak som `ORQ_HOSTING=1` i `worker-dev.env`: den inställningen gör bara att processen körs i hosting-läge; det är databasbrytaren som släpper in begäranden, och den är inte slagen på.
   Att kontot faktiskt loggar in med lösenordet på maskinen visar bara `--check-auth` nedan; det kan jag inte se härifrån.
5. **Serverkontrollerna**, i två steg som inte blandas ihop. `orqestra-verify` (åtgärden `verify` i `Deploy cloud worker`) är **körd och godkänd 2026-12-23** (körning 51210219442, alla kontroller).
   - **Före start** (inget körs än): `bash verify-hosting.sh --before-start`. Det kontrollerar inställningar, release, att Dev och Commercial hålls isär, brandväggen och Dev:s Caddy-fil, och att tjänsten inte är startad och att inget lyssnar på gatewayens eller proxyns port. Den tittar inte på gatewayen eller på hostade projekt, som inte kan finnas än.
     Dessutom: `set -a; . /etc/orqestra/worker-dev.env; set +a; node /opt/orqestra-worker-dev/current/worker.cjs --check-auth`, som visar att kontot loggar in och bara är en worker.
   - **Efter start**: `bash verify-hosting.sh --after-start`: tjänsten kör, gatewayen (`127.0.0.1:8831`) och Dev:s proxy (`127.0.0.1:8832`) lyssnar bara på loopbacken, en förfrågan genom proxyn når gatewayen, och varje hostat projekts container är låst. Utan argument körs båda stegen på en gång (det gamla beteendet).
   Att "gatewayen lyssnar inte" och "Caddy saknar `reverse_proxy`" inte är fel före start (tjänsten kör inte, filen finns inte) var skälet till uppdelningen.
6. **Dev:s Caddy** (se nedan), som root, **före** start så att `--before-start` kan kontrollera filen: `install -d -m 755 /etc/caddy-dev && install -m 644 Caddyfile.hosting-dev.example /etc/caddy-dev/Caddyfile && caddy validate --config /etc/caddy-dev/Caddyfile --adapter caddyfile` och `install -m 644 orqestra-caddy-dev.service /etc/systemd/system/ && systemctl daemon-reload` (laddar bara om systemd, startar och aktiverar inget).
7. **Först därefter, och bara när `--before-start` och `--check-auth` har passerat**: `systemctl start orqestra-worker-dev`, sedan `systemctl start orqestra-caddy-dev`, sedan `bash verify-hosting.sh --after-start`. Att slå på databasbrytaren (`update private.hosting_settings set enabled = true`, Dev) är ett eget steg efter det, och inget som görs här. `enable` (start vid omstart av maskinen) väntar tills allt har gått rent.

Passerar inte en kontroll: stoppa, och `systemctl` rörs inte. `--rotate` byter lösenordet (då upprepas steg 3 med en ny hash).

## Dev:s Caddy: en egen, bara på loopbacken

Förslaget (`Caddyfile.hosting-dev.example` och `orqestra-caddy-dev.service`, **inte installerade**) är en **andra Caddy-process** bredvid Commercials, inte ett block i `/etc/caddy/Caddyfile`. Den filen är Commercials förhandsvisningar (443 bara för Cloudflare, ett origin-certifikat, förhandsbackenden), och en ändring eller omladdning av den vore en risk för Commercial
för en Dev-funktion. Därför importerar, inkluderar och laddar Dev:s Caddy aldrig om något av Commercials, och `verify-hosting.sh` kontrollerar att Commercials Caddyfile inte nämner Dev:s portar.

| Egenskap | Värde | Varför |
|---|---|---|
| Adress | `:8832`, med `bind 127.0.0.1` | bara loopbacken: inget nytt öppet mot internet, och inget i ufw |
| Certifikat | `auto_https off` | ingen certifikatbegäran, ingen port 80 eller 443 |
| Adminport | `admin off` | Commercials Caddy har redan 2019; en andra skulle krocka eller öppna en styrport till |
| Mål | `reverse_proxy 127.0.0.1:8831` (gatewayen) | allt går genom gatewayen, som avgör vem som får öppna vilket projekt; aldrig direkt till ett projekt |
| Tjänsten | egen systemd-enhet, `DynamicUser`, inga capabilities, `IPAddressDeny=any` utom loopbacken, `BindsTo` Dev-workern | kan inte nå något annat än gatewayen, och stannar med workern |

Maskinens Caddy är **2.6.2**: `persist_config` finns inte där ("unrecognized global option"), så den raden är borta, och Caddy får en skrivbar konfigurationsmapp i minnet (`RuntimeDirectory=orqestra-caddy-dev`, `XDG_CONFIG_HOME=/run/orqestra-caddy-dev`) i stället för en på disk. Codex körde den justerade enheten på maskinen.
Provat med en riktig Caddy **2.6.2** och **2.10.0** (utan tjänsten): konfigurationen är giltig, den lyssnar bara på `127.0.0.1:8832` (ingen 80, 443 eller 2019), vidarebefordrar med `Host` intakt, och en WebSocket-uppgradering (`101`) går igenom. **Inte provat av mig:** tjänsten som systemd-enhet, och mot den riktiga gatewayen (Codex rapporterar att den körs på maskinen, 24/24 före start och 29/29 efter).
**Det här är inte en publik adress.** En publik `https://<projekt>.<adress>.sslip.io` finns inte med och är ett beslut (se nästa avsnitt).

## Brandväggen och de två workers: vad som är kontrollerat och vad som kolliderar

`verify-hosting.sh` kontrollerar (och `apps/cloud/src/dev-worker-machine.test.ts` visar mot falska systemverktyg att varje kontroll slår till vid fel): att `/etc/orqestra` är root-only, att Dev-filen är 0600, att Dev och Commercial har olika id, Supabase-projekt, konto, arbetsmapp och portar,
att Dev-tjänsten kör Dev-releasen och Dev-filen, att ingen Dev-port är öppen i ufw eller i en INPUT-regel utan bro, och att varje workers körnätverk (hittade på etiketten `dev.orqestra.owner`) bara får nå sin egen workers proxy och spegel. Det som en worker städar vid start rör bara det som har dess egen etikett,
och en bros brandväggsregler heter efter en hash av körningen, så Dev:s byggboxar och Commercials körningar delar aldrig en bro. Ingenting av detta är **körts på maskinen** ännu.

**En kollision som inte går att lösa med en inställning:** hosting på `sslip.io` behöver ett certifikat per namn, och Let's Encrypt måste nå port 443 (eller 80) från vem som helst. Maskinens ufw öppnar 443 bara för Cloudflare, och `verify-server.sh` kräver det ("443 is open only to Cloudflare"); det är det som håller Commercials förhandsvisningar stängda för alla andra.
`verify-hosting.sh` öppnar därför **inte** 443 och skriver varför. Dev-workern kan köra, bygga och hosta med gatewayen på 127.0.0.1 utan det; det som kräver beslut av maskinens ägare är en publik adress med giltigt certifikat (öppna 443 för alla och ändra Commercials kontroll, eller en domän, vilket är ett köp som ni gör).

## Läget på riktiga Dev, första provet (2026-12-22, hooken var då av)

En tillfällig, registrerad worker-identitet (utgång efter ett dygn, skapad utan att lösenordet passerade chatten: slumpat lokalt, bara hashen gick till databasen) loggade in genom Auth-API:t och fick en
token med livslängd 3600 s. **Dess roll var `authenticated`, inget `worker_id`: åtkomsthooken `public.hosting_access_token_hook` är inte påslagen på Dev.** Utan hooken blir workerns token aldrig
`hosting_worker`, så ingenting av det som den rollen får göra går att pröva över HTTP. Att slå på hooken görs i Dashboard (*Authentication, Hooks, Customize Access Token*) eller med en
Management-API-token, och sessionen har ingen av dem.

Genom de riktiga HTTP-API:erna med den token (utan worker-roll) nekades: att köra `hosting_claim` och `hosting_workspace_open` (403, 42501), att skriva i bucketen `workspaces` (`AccessDenied`),
att läsa ett objekt i den (`NoSuchKey`) och att nå registertabellen (404). Det visar att en registrerad identitet utan roll inte får något. Det bevisar **inte** att workern med rätt roll får läsa rätt filer.

När Philip har skapat identiteten, registrerat den och slagit på hooken körs Storage-kontrollen så här (token fångas i en variabel och skrivs aldrig ut eller sparas):

```bash
ORQ_WORKER_JWT=$(set -a; . /etc/orqestra/worker-dev.env; set +a; node tools/hosting-worker-token.mjs) \
  ORQ_STORAGE_URL=https://wlwspolislzdkdqukdfd.supabase.co node tools/hosting-storage-check.mjs <projekt-id> <sha256> <annat-projekt-id> <sha256>
```

`hosting-worker-token.mjs` vägrar skriva ut en token som saknar worker-rollen och säger då att hooken är av. Kontrollen kräver att en deploy av det första projektet pågår (workern håller den)
och att båda projekten har ett lagrat innehåll; den prövar läsning av eget och andras innehåll, skrivning och borttagning.

## Läget på riktiga Dev, andra provet (2026-12-23, hooken är på)

Hooken tog **inte** effekt vid de första fyra inloggningarna (sista 00:12 UTC) och tog det vid nästa (00:22 UTC). Orsaken syns inte i något jag kan läsa: Auth-konfigurationen kan inte läsas härifrån (ingen Management-API-token),
funktionen och dess behörigheter var hela tiden korrekta (anropad direkt gav den rätt claims, `supabase_auth_admin` har `EXECUTE`, funktionen körs som ägaren), Auth-loggarna visar ingen hook-aktivitet och inget fel,
och tokens `iss` bekräftade att det är Dev-projektets Auth. Det mest troliga är att inställningen slogs på eller sparades efter det fjärde provet. **Det är en slutsats, inte något jag har sett.**
Jag installerade tillfälligt en probe-version av funktionen som loggade varje anrop (som `postgres`, med händelsens nycklar `claims, user_id, metadata, authentication_method`, utan något dolt fel), och återställde sedan originalet.

Med hooken på och en registrerad identitet gav Auth en token med `role: hosting_worker` och `worker_id` och körde hela Storage-provet över HTTPS: se `docs/hosting-verifieringsrapport.md`. **Edge-cachen:**
Supabase svarar på samma URL med samma token från sitt edge-cacheminne (`cf-cache-status: HIT`, `Vary: Authorization, apikey`) även efter att deployen avslutats. Cachen är per token, så en annan användare eller anon får den inte
(provat), men workern kunde läsa om en fil den redan läst tills token går ut (högst en timme). Workerns läsningar av ett Cloud-arbetsrum använder därför en egen URL varje gång (`?fresh=…`, bara för den bucketen), och kontrollskriptet gör det också.

## Läget på riktiga Dev, tredje provet (2026-12-23, hostingbrytaren är på)

Edwin bad om att brytaren skulle slås på, och den är på sedan 09:37:45 UTC. Workern är `dev-20261223-b4424f7`. **Läst i Dev:s rader och API-loggar:**

- Workern förnyade sin inloggning själv 09:30:31 UTC, utan något fel.
- Ett tillfälligt projekt utan filer nekades på 2,8 sekunder med "The project has no files in the workspace yet.". Projektet raderades sedan med de tre stegen, och workern hade städat det efter 8,7 sekunder.
- Vem som får begära (i en transaktion som rullades tillbaka): ägaren får, en läsare och en utomstående nekas, och ett andra kommando medan ett väntar nekas.
- Den första deployen med filer (testprojektet i `docs/hosting-dev-realtest.md`) föll 09:45 på hemligheterna. Med `20261223130000` tillämpad 10:10 UTC körde projektet i en container 10:11:38. Tiden från begäran till klart, för samma projekt:

| Kommando | Resultat | Sekunder |
|---|---|---|
| Deploy (första) | version 2 kör, filerna ur arbetsrummets version 2 | 12,5 |
| Restart, Stop, Run | klara | 5,2, 1,1 och 4,7 |
| Deploy efter en ändrad fil | version 3 kör | 10,2 |
| Previous version | tillbaka till version 2 | 3,6 |
| Deploy med en trasig `package.json` | nekad av `npm install`, version 2 fortsatte att köra | 6,7 |
| Deploy, och Restart med en ny hemlighet | version 5 kör | 10,0 och 4,7 |

**Inte provat ännu:** kontrollerna inifrån containern (isolering, gränser), en öppnad app genom gatewayen, något utifrån, och borttagning av en riktig container.

**Samma fel i en funktion till, rättat på Dev 2026-12-23 12:54 UTC:** `hosting_secrets_list` var också märkt `STABLE` men skapar projektets hostingrad när den saknas. Hemligheterna gick därför inte att öppna innan
projektet hade deployats en gång. `20261223140000_hosting_secrets_list_volatile.sql` ändrar bara den märkningen. Edwin gav ja till att tillämpa den på Dev, på frågan om Philip har godkänt den. **Kontrollerat på Dev, i transaktioner som rullades
tillbaka:** före gav anropet felkod 25006, efter svarar det med noll namn för ett projekt som aldrig har hostats, och både en utomstående och ett anrop utan inloggning nekas. Funktionens innehåll, ägare och behörigheter är oförändrade.
**Inte provat genom API:et** med ett inloggat konto, för ett projekt som aldrig har hostats. Commercial är inte ändrat.

## Hur det går att kontrollera utan att något läcker

Det här är skrivskyddade frågor som Edwin eller jag kan köra mot Dev när stegen är gjorda (de returnerar antal och sant eller falskt, aldrig ett värde):

```sql
select (select count(*) from private.hosting_workers where revoked_at is null and expires_at > now()) as live_workers,
       (select enabled from private.hosting_settings) as hosting_enabled,
       (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'hosting_workspace_open') as open_function;
```

Efter att workern har gått att logga in (och `150000` är tillämpad): att `last_seen_at` på workerns rad flyttar sig var några sekunder visar heartbeat, och att den
flyttar sig igen efter `systemctl restart orqestra-worker-dev` visar återanslutning. Provat i Postgres (`dev-hosting-worker.pg.test.ts`: bara den egna raden, bara med
workerns egen token, inte för en återkallad worker, och att den kan tas bort igen), och sedan 2026-12-23 sett på Dev: tiden flyttar sig var tredje sekund, också efter omstarten 08:35:30 UTC.

## Återkalla

`select public.admin_hosting_worker_revoke('dev-hosting-1', 'varför');` (service-rollen). Workerns token slutar fungera vid nästa anrop, och det den höll stängs som
misslyckat i stället för att lämnas vidare. Provat i Postgres (`dev-hosting-worker.pg.test.ts`), inte mot en riktig worker.

## Vad som skiljer Dev från Commercial (separationen)

| | Dev | Commercial |
|---|---|---|
| Databas | `wlwspolislzdkdqukdfd` | `pcvfhmoedimxzpvsybkh` |
| Workerns roll i databasen | `hosting_worker` (sex funktioner, inga tabeller, inget `private`/`auth`) | `cloud_worker` |
| Workerns Auth-användare, lösenord och token | egna, bara i Dev | egna, bara i Commercial |
| Systemd-tjänst och env-fil | `orqestra-worker-dev`, `/etc/orqestra/worker-dev.env` | `orqestra-worker`, `/etc/orqestra/worker.env` |
| Arbetsmappar | `ORQ_WORK_ROOT=/var/lib/orqestra-dev/runs`, egen, mode 0700 | egen |
| Containrar | märks `dev.orqestra.worker=<id>` och städas bara av den workern | märks med Commercials id |
| Nätverk | egna Docker-nätverk per projekt (`--internal`) | egna |
| Hostingbrytare | `private.hosting_settings` på Dev | på Commercial |

**Det som delas, och därför inte är fullständig isolering:** maskinen, kärnan, Docker-daemonen, gVisor, minnet och disken. En flykt ur en projektcontainer kan nå
bådas workers. Det är accepterat för utvärdering (beslut), men det är lägre än en egen maskin, och Dev-workern ska inte startas om Commercial riskerar att
påverkas. **Att brandväggsreglerna inte krockar mellan de två processerna är inte verifierat.**

## Hostingbrytaren: vad den styr

`private.hosting_settings.enabled` prövas bara när en person begär något (`hosting_request`, `hosting_request_shared`). Därför gäller (läst 2026-12-23 i Dev:s funktioner och i workerns kod):

- **Av nekar allt, också Stop.** Stoppa projektet först och slå av brytaren sedan.
- **Av stoppar ingenting som redan kör**, och en begäran som redan ligger i kön körs ändå. Att stoppa tjänsten `orqestra-worker-dev` stoppar inte heller projekten: workern tar tillbaka dem när den startar igen.
- **Radering av ett projekt fungerar även när brytaren är av**, och tar bort hostingen (provat med ett testprojekt utan container).
- Brytaren gäller alla med ett Dev-konto. Hur många projekt som får köra bestäms av workern (`ORQ_HOSTING_MAX_PROJECTS=1`).

## Dev-releaser: vilken som kör, och vilken som inte ska installeras

Läst och återbyggt 2026-12-23. Det som är återbyggt av mig är återbyggt från commiten; att en release är installerad och körs på maskinen är **rapporterat** (Codex, via sessionen på `claude/nice-newton-iv5wt8`) och inte kontrollerat av mig.

| Release | Commit | `worker.cjs` sha256 | Gatewayrättningen | Städning av raderade projekt | Status |
|---|---|---|---|---|---|
| `dev-20261223-81db0a3` | `81db0a36` (#303) | `5c98563ebd818111406e53a34b6fd094934fdfaa6c449704c177ba872d78d216` | nej (varje besökare nekas) | nej | ersatt |
| (bara ett CI-bygge, aldrig installerat) | `91abf4b2` (#405), CI-körning [51288939421](https://github.com/0rqestra/0rqestra/actions/runs/51288939421), artefakt 17644316303 | `c075d4f92c96580fa03c4dc4e4ccf63b13af81e9867a8c3a312b5122f3ff89c0` | ja (#407) | **nej** | **installeras inte**: den skulle ta bort städningen ur releasen som kör |
| `dev-20261223-b4424f7` | `b4424f71` (grenen `claude/nice-newton-iv5wt8`) | `f51f2141103f1766d89b067a29ca687688c822b947f97d9f56e0516dfb3cf8e5` | ja | ja (`hosting_purge_claim`, `hosting_purge_finish`) | **den som körs** (installerad och Dev-tjänsten omstartad 08:35:30 UTC, enligt Codex) |

- Bygget av `b4424f71` ger exakt `f51f2141…`: det är återbyggt av mig, 360696 byte, och innehåller `projectOf`, `hosting_purge_claim` och `hosting_purge_finish`. Bygget av `91abf4b2` har `projectOf` men ingen städning (`hosting_purge_claim` finns inte i `apps/cloud/src` på #405, #407 eller #408).
- Migrationen `20261223110000` (raderade projekt) är tillämpad på Dev. En release utan städningen skulle lämna containrar, nätverk och filer av ett raderat projekt kvar på maskinen.
- Byte åt något håll sker med `install-dev-release.sh switch <version>` (bara en release som redan är installerad och vars fil fortfarande stämmer med sin kontrollsumma), följt av en omstart av **Dev-tjänsten**. Skriptet startar inte om något.
- **Hosting aktiveras inte** förrän en release med rättningen körs och `verify-hosting.sh --after-start` har passerat. Det är uppfyllt enligt Codex (29 godkända kontroller), och brytaren är på sedan 2026-12-23 09:37:45 UTC, för ett testprojekt. Den slås av när testet är städat.

