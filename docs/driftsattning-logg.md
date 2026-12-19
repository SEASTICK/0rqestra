# Driftsättningslogg

Löpande logg över vad som är gjort enligt [driftsattning.md](driftsattning.md), så att arbetet kan återupptas utan
dubbelarbete. Den som gör ett steg skriver in datum, vad som gjordes och resultatet. Inga nycklar, lösenord eller
personuppgifter här.

## Godkänt av Philip (15 december 2026)

| Vad | Tak |
|---|---|
| DigitalOcean-droplet för workern, 2 vCPU, 4 GB, 80 GB | 24 USD/månad |
| Hemsidan och webbappen på den befintliga dropleten | 0 (om Edwin godkänner och kapaciteten räcker) |
| Förhandsvisningsdomän (`orqestra-sites.se`) | 15 USD/år, även vid förnyelse (se steg 8: Loopias förnyelse ligger över) |
| Huvuddomän (`orqestra.se`) | cirka 10–15 USD/år |
| Cloudflare, Resend | gratisplan |
| Stripe | bara testläge |
| Supabase | befintlig plan |
| AI under driftsättning och tester | 5 USD totalt |

Inga köp görs av Claude. Philip klickar själv på köpknappen efter att ha sett totalpriset och förnyelsepriset.

## Status

| Steg | Status | Datum | Anteckning |
|---|---|---|---|
| Förberedelser | Klart | 14–15 dec | PR 152, 153, 154 och 157 mergade. Workern loggar in med eget konto och access token hook (ES256) |
| Avläsning av Commercial | Klart | 14 och 17 dec | Bara läsning. 17 dec kördes `live-api-probe.py` med den publika nyckeln. Allt till och med 20261208220000 och trafikskyddet finns, utom `shared_orchestration_resources`, som avsiktligt inte körs i Commercial. Alla 70 objekt från de sex väntande migreringarna saknas, som väntat. Läget stämmer alltså med utgångsläget för återställningsfilen |
| Inventering i panelerna | Klart | 15 dec | Philips Claude i Chrome, bara läsning. Se avsnittet nedan |
| 1. Säkerhetskopia | Delvis | 15 dec | Daglig fysisk backup finns, senast 15 dec 02:07 UTC. PITR är av. Ny backup tas före migreringen |
| 2. Migreringar | Kört i Commercial | 18 dec | Alla sex migreringar är körda i Commercial med Philips godkännande (Philip bekräftade uttryckligen 18 dec att `account_sync` och `billing_stripe` kördes med hans godkännande; Claude i Chrome körde dem). Avläsning 18 dec 06:43 UTC med `live-api-probe.py` och den publika nyckeln, bara GET: alla objekt finns (account_sync 4/4, billing_stripe 15/15, beta_guard 21/21, cloud_runs 13/13, cloud_c1 6/6, cloud_production 16/16, trafikskyddet 1/1, totalt 76/76). Varje objekt räknas bara som närvarande på positivt bevis: 200, 42501 (saknar rättighet) eller 22P02 (typfel i dummyvärdet); inget nät- eller serverfel räknades. De enda tre som saknas är `shared_orchestration_resources` (`shared_decisions.resource`, `shared_orchestration_view`, `write_shared_orchestration`), som avsiktligt inte körs i Commercial. Dev: inte rört |
| Trafikskyddet (20261217100000) | Kört i Commercial | 16 dec ca 19:10 | Claude i Chrome, del 0. Backup 16 dec 02:07 UTC med Restore-knapp. Kontroll före: 20261208220000 / true / 3. Filen identisk med main (SHA-256), "Success". Kontroll efter: true / 5 / true, senaste migrering 20261217100000. Supabase föreslog RLS på `private.traffic_counts`; inte gjort, eftersom schemat `private` inte nås via API:t och filen återkallar alla rättigheter. **Live-testet med två testkonton godkänt 18 dec** (e2e-commercial körning 11, 5 av 5). Återställning: `supabase/deploy/rollback-commercial-20261217100000_traffic_guard.sql`. Dev: inte kört |
| 3. Edge Functions | **`billing` driftsatt** | 18 dec | Driftsätts via GitHub Actions (`supabase-functions.yml`, en funktion per körning, miljön `supabase-commercial` med granskare). Philip godkände 17 dec en **begränsad token: bara Commercial och Edge Functions, ingen åtkomst till Dev eller Tentify**. Arbetsflödet bevisar före driftsättningen att tokenen når Commercial och **inte** Dev eller Tentify, att projektlistan bara visar Commercial och att fingeravtrycket är det Philip granskat (`SUPABASE_TOKEN_REVIEWED`, satt av Philip 18 dec). Körning 1 stoppade vid den saknade granskningen. **Körning 2** ([50242714866](https://github.com/SEASTICK/0rqestra/actions/runs/50242714866), f99dfff, godkänd av Philip) lyckades: "Deployed Functions on project pcvfhmoedimxzpvsybkh: billing". **Oberoende kontroll** (Claude Code, 07:01 och 13:17 UTC, utan skrivning): OPTIONS ger 204, en webhook med en kropp som inte är JSON ger 400 `bad_event`, och checkout utan inloggning ger 401 `not_signed_in`. Funktionen körs alltså med sina hemligheter (inte 503 `not_enabled`). `cloud-preview` driftsattes senare samma dag: [50354263705](https://github.com/SEASTICK/0rqestra/actions/runs/50354263705) success (se steg 7). |
| 4. Admin, testare, e-post | E-post klar, testare inte verifierade | 18 dec | **Resend och SMTP i Supabase Commercial är klara** (Claude i Chrome), med `mail.orqestra.se`. **Det tredje testkontot är skapat** (Claude i Chrome och Philip). Migreringen `beta_guard` är körd 18 dec (steg 2). **Kvar:** Philip och Edwin i `billing_testers` (via adminpanelen eller SQL), samt ett provbrev vid registrering. Inget av det är verifierat än |
| 5. Stripe (testläge) | Testköp rapporterat godkänt, uppsägning behöver återtest | 19 dec | Sandlådans Customer Portal och sex testpriser är konfigurerade. **Rapporterat i #201 den 18 dec:** [testköpet](https://github.com/SEASTICK/0rqestra/issues/201#issuecomment-7848281338) gav Max och rätt kreditsaldo i appen. [Uppsägningen](https://github.com/SEASTICK/0rqestra/issues/201#issuecomment-7848454690) schemalades i Stripe, men Commercials flagga och appens text visade fortsatt förnyelse. Rättelsen [#221](https://github.com/SEASTICK/0rqestra/pull/221) finns på main. [CODE:s test](https://github.com/SEASTICK/0rqestra/issues/201#issuecomment-7854998009) använder simulerad Stripe/DB. **Kvar:** separat godkänd billing-driftsättning, verifierad version, ny unik `customer.subscription.updated` i sandlådan (en redan behandlad händelse synkar inte om), därefter kontroll av DB/UI och att inga extra krediter ges. Inga riktiga betalningar. |
| 6. Webbappen på befintliga dropleten | Installerad, produktion och staging verifierade vid olika versioner | 19 dec | Installationen med Caddy-rättningen #208 rapporterades [18 dec](https://github.com/SEASTICK/0rqestra/issues/201#issuecomment-7834011397); Live var ok före och efter. Stagingnycklarnas formatering rättades i #211 och #212. **GitHub-jobb verifierade:** [50337840907](https://github.com/SEASTICK/0rqestra/actions/runs/50337840907) hade godkända build-, staging- och production-jobb; [Chrome rapporterade](https://github.com/SEASTICK/0rqestra/issues/201#issuecomment-7847538770) att produktion körde `gh-5402c2017397` med godkända acceptanskontroller. Senare [50402474026](https://github.com/SEASTICK/0rqestra/actions/runs/50402474026) på `389dd50` har godkänd build och staging, production skipped. Det bekräftar inte att den versionen körs i produktion eller att hela kundresan fungerar. Ny produktionsuppdatering kräver ordinarie review. |
| 7. Workerns droplet | Driftsatt och serverkontroll godkänd | 19 dec | `orqestra-worker-1`, FRA1, 2 vCPU / 4 GB / 80 GB, 24 USD/mån enligt tidigare driftlogg. [Chrome rapporterade](https://github.com/SEASTICK/0rqestra/issues/201#issuecomment-7849019212) den 18 dec att `worker.env`, workerregistrering, hook och preview-certifikat/Cloudflare var klara. [50354263705](https://github.com/SEASTICK/0rqestra/actions/runs/50354263705) cloud-preview-deploy success. [50355697698](https://github.com/SEASTICK/0rqestra/actions/runs/50355697698) build/deploy success efter rättad tjänstesökväg (#220). [50362041310](https://github.com/SEASTICK/0rqestra/actions/runs/50362041310) manage/verify success. [Rapporterade kontroller](https://github.com/SEASTICK/0rqestra/issues/201#issuecomment-7850106604): gVisor, nätisolering, diskgräns, preview via Cloudflare, begränsad workerroll och inga service-/AI-nycklar på servern. Verifierad första användarkörning med preview saknas. |
| 8. Domäner, Cloudflare, HTTPS | Köpta, namnservrar bytta 17 dec | 17 dec | **Köpta av Philip hos Loopia:** `orqestra.se` (huvuddomän: hemsida, app, admin, staging, e-post) och `orqestra-sites.se` (bara användargenererade webbplatser, wildcard `*.orqestra-sites.se`). Pris 22,50 kr inklusive moms för första året. Förnyelse 289 kr/år per domän. **Det är över taket:** cirka 26–29 USD/år per domän, med 10–11 kr/USD, mot taket på 15 USD/år. Planen är att flytta båda till Inleed (179 kr/år) före förnyelsen. Även det är cirka 16–18 USD/år, alltså fortfarande något över taket. Philip beslutar före förnyelsen. Köpet av getorqestra.app och orqestra-preview.com hos Cloudflare avbröts innan något betalades. Båda zonerna ligger i Cloudflare Free med Full (strict), Always Use HTTPS och lägsta TLS 1.2. Inga gamla DNS-poster följde med. Namnservrar: `henry.ns.cloudflare.com` och `mona.ns.cloudflare.com`. A-posten `*.orqestra-sites.se` → 161.35.194.152 (proxied) är sparad 17 dec. **Namnservrarna är bytta** till Cloudflare (17 dec, enligt Philip). **Cloudflare och Zero Trust Access är klara** (17 dec, Claude i Chrome): DNS för `orqestra.se`, Access för `admin.` och `staging.`. Därefter skapas webbposterna för `orqestra.se` mot 201.79.3.175 (Edwin har godkänt 17 dec), origin-certifikaten, Resend och Zero Trust Access ([demo-installation.md](demo-installation.md)) |
| 9. Workern, kontroller, påslag | Serververifiering godkänd; molnaktivering obekräftad | 19 dec | Worker- och preview-driftsättning samt serverkontroll enligt steg 7. Senaste uttryckliga status i [#201](https://github.com/SEASTICK/0rqestra/issues/201#issuecomment-7850719742) anger att aktuell Commercial-status, färsk återställningsbar backup, testarlista, budgetspärrar och avstängningsfunktion kräver kontroll före aktivering. Ingen verifierad aktivering eller användarkörning därefter. Håll molnet avstängt tills kontroller och uttryckligt ägarbeslut finns. Därefter separat budgetgodkännande och ett första avgränsat molntest inklusive kostnadsrad, isolering och förhandsvisning. |
| 10. Tester | **e2e-commercial godkänd** | 18 dec | e2e-commercial mot Commercial med två testkonton. Körning 1–2: hemligheter saknades. Körning 3: byggfel (PR 185). Körning 4, 6 och 7 stoppade i testets egna steg, eftersom gränssnittet hade ändrats: två knappar hette "New project", Docker-steget visas vid första starten, och dialogen för nytt projekt hade blivit en guide (PR 188, 192 och 195). Körning 8–9: allt gick igenom utom viloperioden, som stoppades av stegets tidsgräns (PR 198). **Körning 11** (18 dec, main 69081ad): **49 av 49 kontroller gick igenom.** Där ingick vänskap, ett delat projekt med Cloud-arbetsyta och inbjudan, teamchatt, checklista, filsynk, samtidiga ändringar, nätverksavbrott och återhämtning, och **live-testet av trafikskyddet: 5 av 5, inga överhoppade**. Viloperioden på 15 minuter: båda var anslutna ("Connected · Live") före och efter, med 5 loggposter på 15 minuter (4 workspace.version och 1 file.put). Granskningen fann inga dubbletter, inga upprepningar, högst en arbetsyteversion per medlem och 15 sekunder och varje avslutad uppgift lagrad en gång. Inga AI-anrop |
| 11. Övervakning | Väntar | | |

## Historisk lägesbild 18 december kl. 13 UTC

Denna ögonblicksbild är från före eftermiddagens betalnings-, worker- och webbkontroller. Aktuell status och återstående steg står i tabellen ovan (uppdaterad 19 dec); listan nedan är inte en ny arbetskö.

**Oberoende bevis.** Detta är kontrollerat av Claude Code med egna anrop eller ur GitHub Actions loggar, inte bara rapporterat:
- Migreringarna (steg 2): `live-api-probe.py` med statuskoder, 76/76.
- `billing` driftsatt (körning 50242714866) och svarar som väntat utan inloggning.
- Webbens staging-driftsättning (körning 50290483046) och svaren på `orqestra.se` och `app.orqestra.se`.
- Live Commercial är frisk.
- e2e-commercial körning 11: 49/49.

**Rapporterat av Claude i Chrome eller Philip i #201** (skärmbild eller panel, inte oberoende kontrollerat):
- serverkontrollen på workern;
- användarna och nycklarna på båda servrarna;
- repo-hemligheterna: inga driftsättningshemligheter på repo-nivå, kontrollerat i panelen 07:30;
- DNS-posterna och origin-certifikatet för `orqestra.se`;
- Stripe-sandlådans planer;
- installationsstegen på webbservern.

**Återstår att testa på riktigt:**
1. Inloggad webb: kundresan efter inloggning på `app.orqestra.se` (del G och I), först efter produktionsuppdateringen eller på staging.
2. Stripe-sandlådan: testköp med 4242, betalningen i adminpanelen och krediterna en gång.
3. Workern: `worker.env`, driftsättning, `verify --previews`, en förhandsvisning på `*.orqestra-sites.se` och isoleringen i drift.
4. Kostnader: en molnkörning inom AI-taket på 5 USD totalt, med kostnadsraden kontrollerad (`verify-costs.sql`).
5. Övervakning (steg 11).

**Uppföljning utan påverkan på demon:** `workspace-join.e2e.test.mjs` ("Owner-run workspace server … server restart") faller ibland på macOS med `[]` i stället för `['plan.md']`. Det har hänt 11 dec och 18 dec, och testet gick igenom 15 av 15 gånger på Linux. Felet är troligen en kapplöpning efter serveromstarten. Det ska felsökas separat och påverkar inte Live.

Staging får tillfälligt använda Commercial enligt villkoren i [staging.md](staging.md) (Philip, 16 dec). På sikt får den en egen backend.

**Varning, 16 dec:** förslaget `supabase/proposed/20261216090000_stop_workspace_log_loop.sql` skriver om
`public.append_work_event` och `private.append_workspace_event`, samma funktioner som trafikskyddet. Om det körs som det
är tas trafikskyddet bort. **Samordnat 16 dec:** det ersätts av `supabase/proposed/20261218100000_work_log_cleanup.sql`,
som behåller skyddet ordagrant och bara lägger till den del som inte krockar (rensning efter 7 dagar av poster som får
försvinna). Se [realtime-trafik.md](realtime-trafik.md#samordning-med-förslaget-20261216090000). Inte kört någonstans; kräver
Philips godkännande per databas. Testet `tools/traffic-guard/guard.test.mjs` fäller CI om en fil som kan köras skulle ta
bort skyddet, eller om det gamla förslaget flyttas till `migrations/` eller `deploy/`.

## Kostnader hittills

| Datum | Vad | Belopp |
|---|---|---|
| – | Inget köpt ännu | 0 |

AI-testbudget använd: 0 av 5 USD.

## Inventering 15 december (bara läsning)

**Supabase Commercial**

- Planen är Pro. Organisationen ligger över kvoten för Realtime Messages (6,63 M av 5 M) med spend cap på, så Realtime kan strypas. Allt annat ligger långt under gränserna. Orsaken utreds separat, eftersom 9 aktiva användare inte borde ge så många meddelanden.
- Dagliga backups finns för 8–15 dec. Point in Time Recovery är av.
- JWT: den aktuella nyckeln är ECC P-256 (ES256). Den gamla HS256-hemligheten står som "previously used" och är inte återkallad. Om den ska återkallas avgörs efter att vi har kontrollerat att inget längre använder de gamla JWT-baserade nycklarna.
- Inga Auth hooks finns än. Workerns hook slås på i steg 9.
- Edge Functions: bara `ai-gateway`, som driftsattes omkring 11 dec.
- Databasen: 3 användare (alla bekräftade), 3 betalkonton, 905 rader i `ai_usage`, 39 migreringar, den senaste 20261208220000.
- E-post: egen SMTP är av, så projektet använder Supabase inbyggda e-post. Site URL är `http://localhost:3000` och det finns inga Redirect URLs. Båda måste ändras när webbappen har en domän (steg 4 och 8).

**DigitalOcean**

- Det finns en droplet, 201.79.3.175 i FRA1, med 2 vCPU, 4 GB RAM och 120 GB disk. Den kostar cirka 32 USD/mån plus backup cirka 6,40 USD/mån, exklusive moms.
- Senaste 7 dagarna: CPU oftast under 1 %, minne 18–19 %, disk 2–3 %. Det finns gott om plats för webbappen och hemsidan.
- Veckovisa backups och övervakning är på.

**Domäner (Cloudflare Registrar, USD, utan moms).** Historik från 15 dec. Slutligt val 17 dec: `orqestra.se` och `orqestra-sites.se` (se steg 8).

Alla `orqestra.*` och `getorqestra.com`, `orqestrahq.com` och `useorqestra.com` är upptagna. Lediga inom budget:

| Domän | År 1 | Förnyelse/år | Till |
|---|---|---|---|
| getorqestra.app | 8,20 | 14,20 | webbappen och hemsidan |
| getorqestra.dev | 8,20 | 12,20 | webbappen och hemsidan |
| orqestrahq.app | 8,20 | 14,20 | webbappen och hemsidan |
| orqestrahq.dev | 8,20 | 12,20 | webbappen och hemsidan |
| useorqestra.dev | 8,20 | 12,20 | webbappen och hemsidan |
| orqestra-preview.com | 11,17 | 11,17 | förhandsvisningar |
| orqestrapreview.com | 11,17 | 11,17 | förhandsvisningar |
| orqestra-sites.com | 11,17 | 11,17 | förhandsvisningar |
| orqestra-preview.app | 8,20 | 14,20 | förhandsvisningar |

Inget är köpt.
