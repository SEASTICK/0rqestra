# Fas 7 – Multiplayer Folder & Orchestration Synchronization

Implementerad lokalt i `SEASTICK/0rqestra` på `universal-workspace-fas-4-6` vid `acde333`. Två lokala klienter med separata medlemsidentiteter har passerat mot en isolerad PostgreSQL-fixture. Den driftade 0rqestra-databasen har den tidigare beslutstabellen och dess RLS. Fas 7-migrationen är förberedd och verifierad lokalt. Ingen driftändring har gjorts.

## Delade resurser och orkestrering

| Logisk resurs | Källa och användning |
|---|---|
| `/orchestration/shared`, `/orchestration/shared/playbook` | Länkar till relevanta resurser, godkänd playbookrevision och uppdragets låsta revision. Den befintliga RoleIndex och TeamRun använder regelkraven. |
| `/tasks`, `/tasks/<id>`, `/context` | Lokala uppdrag och handoffs behåller sina vägar. Manager Bridge och den befintliga `shared_tasks`-vyn visar ansvarig, roll, status, beroenden, blockerare och reservationsdata. Kända förmågor och tillämpad playbookrevision registreras via den befintliga claim-skyddade uppdateringen. |
| `/shared/decisions/<id>`, `/shared/resources/<id>` | Godkända beslut, uppdragsavgränsade handoffs och uttryckligen publicerade assessments. Handoff kräver ett verifierat källuppdrag och ett registrerat beroende till det mottagande uppdraget. |
| `/memory/shared/<id>` | Uttryckligen delat, verifierat projektminne med provenance, relativa källreferenser, SHA-256-versioner och relevanta beslutsversioner. |

En ägare kan godkänna och återkalla playbooken. En redigerare kan lämna förslag bundna till den revision förslaget utgick från. Versionsjämförelsen sker under samma projektlås som befintliga beslut. En konflikt returnerar aktuell revision och kräver granskning av utgångsläget. En pågående körning följer den policy som låstes vid start. Nya körningar hämtar aktuell playbook. Aktuell behörighet, reservation och verifieringskrav gäller vid användning. Offlineutkast kan redigeras lokalt och får ett uttryckligt versionsbeslut vid publicering.

Båda Managers och deras team fortsätter att köras på respektive dator. Agentträden delar ID, visningsnamn, roll, förmågor, layout och lokal tillgänglighetsstatus. Provider, modell, skills, instruktioner, lokala identifierare och May-grants filtreras i renderer, Electron-main och migrationslagrets skrivtrigger. Befintliga snapshots filtreras också när de läses. DigitalOcean transporterar små versionsnotiser via Manager Bridge. Supabase Realtime och återanslutningen hämtar auktoritativa snapshots. En brytning eller borttagen åtkomst rensar den användbara spegeln. Notisernas innehåll ersätter aldrig en snapshot.

Om en känd reservation eller ett känt delat beroende stoppar en del av planen går den oberoende delen genom samma reservations- och claimkontroll. De berörda uppdragen blir blockerade och kan återförsökas. Om konflikten saknar tillräcklig information för en säker uppdelning behålls det ordinarie blockerade startutfallet.

### Bedömningar och minnesgiltighet

Versionsbundna rollmallar följer den kompatibla klientbuilden. Ett uttryckligen delat assessment innehåller mallens ID och version, högst två uppdragskriterier och verifierade källreferenser. Delade uppgifter använder den befintliga statusmodellen för `passed`, `failed`, `blocked` och `not_run`. Manager får ett kort, relevant urval. Reviewer behåller det nödvändiga källunderlaget och gör sin egen bedömning.

Electron-main publicerar minne och handoffs från den befintliga, oberoende verifierade resultatloggen. Mottagaren kontrollerar medlemskap, uppgiftskoppling, källa, aktuell läsbehörighet, filversion och beslutsversion innan återbruk. Sökvägar är relativa. Filerna följer befintlig Workspace Sync eller Git-väg. Återkallade och inaktuella resurser filtreras bort. `/memory` lokalt och `/memory/shared` är skilda vyer.

## Verifiering

- **100 riktade tester passerade i tio testfiler.** Lokala PostgreSQL-prov verifierade två separata medlemsidentiteter, ägargräns, nekad åtkomst för viewer och utomstående, versionskonflikt, frånkoppling och återhämtning, dubbelt task claim, beroendegrind, file lease, selektiv handoff, minnesåterbruk, ändrad filversion och återkallelse. Testerna för befintligt Live Sync och Manager Bridge gick över lokala WebSocket-flöden.
- **Typecheck, lint och offline desktop-bygge passerade.** Electron-smoke verifierade den nya IPC-vägen från den isolerade renderern. I den byggda appen öppnade jag Solo-projektets agentträd och panelen **Environment → Manage → Project playbook and memory** med en separat offlineprofil. En testregel sparades och panelen visade **Local playbook v2**. Delade kontroller och uppdateringar mellan två riktiga Electronkonton återstår.
- [DigitalOcean-hälsorouten](https://201-79-3-175.sslip.io/healthz) svarade `ok` med Live-protokoll 1. Den driftade Supabase-inspektionen bekräftade befintlig besluts-RPC och aktiverad RLS. Den nya snapshot-RPC:n saknas i drift. Ingen ny server eller betald tjänst behövs.

| Mått, fas 6 → fas 7 | Formulärfix | Träningslogg |
|---|---:|---:|
| Filläsningar och omläsningar | 12 / 9 → 12 / 9 | 44 / 37 → 44 / 37 |
| Developer, prompttecken | 2 211 → 2 188 | 10 696 → 10 627 |
| Reviewer, prompttecken | 2 085 → 2 067 | 10 119 → 10 065 |
| Totala prompttecken | 4 296 → 4 255 | 20 815 → 20 692 |
| Skriptade adapteranrop | 2 → 2 | 6 → 6 |
| Extern testverifiering | 1/1 | 3/3 |
| Observerad runner-/totaltid inklusive verifiering | 52 / 222 ms | 98 / 312 ms |

De två standardreplayerna hämtade inga delade beslut eller minnesposter. De kortare bedömningsmallarna gav 41 respektive 123 färre prompttecken. Tvåklientprovet mätte cirka 257 ms från publicering till den andra klientens auktoritativa snapshot i den lokala fixturen. Sju aviseringspayloads var 141–174 byte styck före WebSocket-inramning. Den selektiva handoffen var 410 JSON-tecken, minnesposten 405 och beslutet 188. Provet gav en lyckad handoff, ett minnesåterbruk och inga modellförfrågningar för synk. Faktisk tokenförbrukning, driftlatens och verklig tvåkontoverifiering återstår.

## Driftgräns och verkligt tvåkontotest

Efter uttryckligt godkännande behöver den befintliga 0rqestra-databasen migrationen `20261206171811_shared_orchestration_resources.sql`. Den lägger till en JSON-kolumn i befintliga delade beslut, två medlemskontrollerade RPC:er och trädprojektion. Den skapar ett privat administratörsarkiv utan att lägga till en publik datatabell eller synktjänst. Den driftade DigitalOcean-imagen behöver uppdateras för fas 7:s Bridge-notiser. Trädprojektionen rensar även redan sparade privata fält ur de delade visuella träden. Därför bör båda deltagarna använda samma kompatibla Dev-build.

1. Edwin och SEASTICK öppnar samma godkända testprojekt med sina egna konton och kontrollerar initial snapshot, båda läsbara agentträd, status och samma playbookrevision i Team Bridge.
2. Edwin skapar ett avgränsat uppdrag. SEASTICK kontrollerar ägare, roll, status, beroende och reservation. Prova att en överlappande uppgift stoppas medan en oberoende uppgift går vidare.
3. Ägaren godkänner ett projektbeslut. Teamet med en oberoende verifierad leverans delar minne och en handoff till det registrerade beroendet. Kontrollera att mottagaren får relevant referens och att en orelaterad uppgift saknar den.
4. Ändra en källfil eller återkalla beslutet/minnet. Koppla sedan från en klient, ändra en resursrevision och anslut igen. Kontrollera att den auktoritativa revisionen återställs och att den tidigare posten inte återanvänds.
5. Kontrollera att en peer aldrig får providerinställningar, privata skills, OAuth-uppgifter, samtal eller körloggar. Verifiera fortsatt åtkomstkontroll när en medlems behörighet sänks.

Tidigare blockerade Windows-symlinkprov och macOS-verifiering kvarstår. Fas 8 bör bygga vidare på de befintliga logiska referenserna och den faktiska tvåkontoverifieringen. Fas 8 inväntar godkännande.

## Förberedelse för drift – 6 december 2026

### Supabase

**Skrivskyddad driftkontroll.** Det befintliga projektet `wlwspolislzdkdqukdfd` kör PostgreSQL 17.12. Projekt-, medlems-, uppgifts-, reservations-, besluts- och trädtabellerna finns med RLS. De kontrollerade projektbaserade läspolicyerna använder `private.is_project_member`. Befintliga medlems- och redigerarkontroller finns. `authenticated` hade `TRUNCATE` på `shared_tasks` och `shared_decisions`. Det privilegiet omfattas inte av RLS. De nya RPC:erna och arkivet saknas i drift. Läsningen gav 6 projekt, 21 uppgifter, 0 beslut, 12 medlemsträd och 0 äldre projektträd.

**Exakt förslag för godkännande.** [Migration 20261206171811](../supabase/migrations/20261206171811_shared_orchestration_resources.sql), SHA-256 `04EB1B5ADAB755BD17F89C9D25B1E94F906E8FB7C75C671BF4D8266F63B0DEB1`.

| Berörd resurs | Effekt |
|---|---|
| `public.shared_decisions` | Lägger till `resource` (JSONB) och en begränsning för fas 7:s typade orkestreringsresurser. Befintliga beslut stöds. |
| `public.shared_tasks`, `public.shared_decisions` | Återkallar `TRUNCATE` för `PUBLIC`, `anon` och `authenticated`. Befintliga uppgifts- och reservationsflöden fortsätter använda sina RPC:er. |
| `public.shared_orchestration_view(uuid)`, `public.write_shared_orchestration(uuid,text,integer,jsonb,text[])` | Ny projektsnapshot och versionskontrollerad skrivning över den befintliga beslutstabellen. RPC:erna återanvänder medlemskap, projektroll och verifierad uppgiftsevidens och är tillgängliga för autentiserade klienter enligt dessa kontroller. |
| `public.member_trees`, `public.project_trees` | Triggers begränsar delade träd till visningsmetadata. Med dagens innehåll berörs 12 medlemsträd och 0 äldre projektträd. Som del av samma transaktion valideras radidentitet, version och projektion. |
| `private.phase7_tree_preimages` | Sparar de exakta originalraderna för ändrade träd före projektion. RLS är aktiv och åtkomst återkallas för `PUBLIC`, `anon`, `authenticated` och `service_role`. Lokala agentkonfigurationer påverkas inte. Inga projekt- eller uppgiftsrader tas bort. |

**Rollback.** Vid en misslyckad migration ska transaktionen avbrytas. Efter en lyckad migration stänger [rollback-SQL](../supabase/rollback/20261206171811_phase7_disable_hosted_orchestration.sql) båda nya RPC:erna och begär omladdning av PostgREST-schemat. SHA-256 `0B4AFF98B16573E209077AE97ACF6B88A48D723268F4DDCF26CB46E892A6B98A`. Sparade beslut, trädskydd, originalarkiv och indragna `TRUNCATE`-privilegier behålls. Vid behov av dataåterställning bedömer administratören arkivet separat. Privat metadata får inte återföras till klienternas delade träd.

**Faktisk lokal körning.** Åtta PostgreSQL-tester passerade på version 18 med isolerad testdatabas. Testerna verifierade projektion av befintliga träd, bevarade original, trädradernas identitet och version, arkivets och tabellernas privilegier samt att rollback stängde de nya RPC:erna och bevarade äldre RPC:er och sparade rader. Två lokala klienter gav 356 ms från publicering till den andra klientens snapshot, sju aviseringspayloads på 141–174 byte och noll ytterligare modellanrop för synk. Typecheck för live-servern och lint passerade. Testet kördes inte mot driftens PostgreSQL 17.12.

### DigitalOcean

**Skrivskyddad driftkontroll.** `orqestra-live` är frisk och healthz svarade med protokoll 1. Den körande imagen `orqestra-live:gh-6460006494f5` saknar `bridge.message` i både kompilerad protokoll- och serverkod. Kandidaten på `acde333` har stödet och använder samma protokollversion enligt kodläsning. Serverbygget och 22 lokala tester för protokollet, Manager Bridge och Live Sync passerade. Kandidaten är ännu inte byggd som Docker-image på värden.

**Exakt förslag för godkännande.** Bygg det lokalt förberedda källarkivet `0rqestra-live-fas7-acde333.tar.gz` som `orqestra-live:fas7-acde333` på befintlig värd. Arkivets SHA-256 är `771500DA1BEC122C4A5C44190C95544C6A734B7C2D14A799A4FF5B6930FAD060`. Paketet innehåller enbart serverns byggfiler, källkod, distributionsskript och rotmanifest. Kör befintliga [deploy.sh](../apps/live-server/deploy/deploy.sh) med taggen `fas7-acde333`. Skriptet hälsokontrollerar kandidaten på `127.0.0.1:8788` före byte, sparar den tidigare taggen, startar om live-tjänsten och laddar om eller startar om Caddy. Den skrivskyddade kontrollen visade att porten var ledig. Befintliga miljövariabler, hemligheter och Caddy-konfiguration används på plats. Kontrollera publik hälsoroute och klientåteranslutning efteråt.

**Rollback.** Den nuvarande imagen finns lokalt på värden. Efter ett byte kan `deploy.sh --rollback` återställa den till `gh-6460006494f5` och starta om live-tjänsten. Kontrollera därefter hälsorouten och vid behov stäng de nya Supabase-RPC:erna med rollback-SQL. Inga driftfiler har laddats upp eller ändrats.

### Verkligt tvåkontotest

Använd Edwin och SEASTICKs befintliga konton, varsitt lokalt team och samma godkända befintliga testprojekt efter aktivering. Den skrivskyddade profilläsningen identifierade SEASTICK men kunde inte matcha Edwin till en profil under det namnet. Därför återstår att bekräfta Edwins profilnamn i appen och ett befintligt projekt där båda redan har åtkomst. Skapa inga konton, medlemskap eller projekt som del av den här förberedelsen.

Båda använder samma matchande desktop-Dev-build (`0.1.0`, Electron `44.10.1`, fas 7:s lokala ändringar på `acde333`). Kontrollera vid handoff att båda kör identiska byggartefakter. Referensens SHA-256 är `BD8536A9B52AFBFFEB519B6ABCEBE48B3E2D949CB415C6E5B44AD893FBF0CEE7` för `app.js`, `9BB3D4AC159A9244C4CC9C3BBFD5594E08C5BB0465C0419513C628E0602883A5` för `main.js` och `6A445E6288093DA7BB6AC5A594736BDF50C842C95B92FA23D7F3045FD513401D` för `preload.js`.

| Verifiering | Godkänt utfall i drift |
|---|---|
| Initial snapshot och båda riktningarna | Båda Managers och agentträden visas vid start. Flytta en agent eller uppdatera en godkänd testaktivitet i varje riktning och se förändringen hos den andra klienten utan omladdning. |
| Playbook, beslut och assessment | Läs samma godkända playbookrevision och beslut på båda klienterna. Jämför assessmentmallens ID/version och det publicerade verifieringsresultatet. |
| Uppgifter, beroenden, reservationer | En uppgift visas hos båda med samma status och beroende. Prova samtidig reservation av samma testfil. En klient får reservationen. |
| Handoff och minne | Publicera en selektiv handoff från en verifierad leverans. Det beroende uppdraget kan återanvända verifierat minne. En orelaterad uppgift får inte underlaget. |
| Återkallelse, uppdatering och reconnect | Återkalla en minnespost, uppdatera en regel och publicera en revision under ett avbrott. Efter återanslutning ser båda aktuell revision och den gamla versionen återanvänds inte. |
| Integritet och kontroll | Den andra klienten ser endast tillåtna trädfält och kan inte starta, stoppa eller konfigurera den andras agenter. Kontrollera i mottagna snapshots och i gränssnittet. |

Mät minst fem ändringar i vardera riktningen från bekräftad publicering till att mottagaren visar samma revision. Använd en gemensam observationsklocka eller synkroniserade klientklockor och registrera median och max för respektive riktning. Jämför adapterns modellräknare på båda klienterna före och efter en sekvens som enbart kör synk och återanslutning. Registrera noll som godkänt resultat först när räknarna faktiskt har lästs av.

**Status.** Supabase-migration och DigitalOcean-distribution inväntar separata uttryckliga godkännanden. Det verkliga tvåkontotestet, dess latens och dess AI-räkning återstår. Fas 7 är lokalt verifierad för de körda fallen. Driftaktiveringen och produktionsgodkännandet är öppna.

## Fas 7.1 – Friends-kompatibilitet

### Projektinbjudan och åtkomst

Den lokala prototypen granskades på `universal-workspace-fas-4-6` vid `acde333` med befintliga arbetskopieändringar. En skrivskyddad kontroll av GitHub gav `747b9d1` för `main` och `acde333` för prototypgrenen. Själva Friends-vyn, Share Project-vyn, inbjudningstjänsten och Supabase-migrationerna är identiska mellan de två commitversionerna. Inget grenbyte eller någon merge gjordes.

| Kodväg | Verifiering |
|---|---|
| [FriendsPage.jsx](../apps/desktop/src/ui/FriendsPage.jsx) och [ShareProject.jsx](../apps/desktop/src/ui/ShareProject.jsx) | Friends söker och accepterar vänskap, väljer ett projekt att dela och ger mottagaren **Accept & Join Project**. Det finns inget manuellt steg för att skapa ett Team. |
| [TeamsService.startProjectTogether och respondProjectInvite](../apps/desktop/src/main/teams/teams-service.ts) och [inbjudnings-SQL](../supabase/migrations/20261126212451_project_invites.sql) | Projektägaren bjuder in en accepterad vän. Vid ett nytt delat projekt skapar RPC:n den interna grupperingen automatiskt. Vid ett befintligt projekt måste projektet vara ensamt i grupperingen. En väntande inbjudan lämnar begränsad inbjudningsmetadata. Accept lägger till medlemskap under lås och kan upprepas utan dubblett. En annan användare kan inte acceptera inbjudan. |
| `teams`, `team_members`, `shared_projects.team_id`, `teams:*`-IPC och `TeamBridge.jsx` | Interna namn och komponenter finns kvar. Supabase och Live Sync behöver medlemsraden och dess roll. `teams:create-team` och äldre inbjudningsfunktioner finns kvar som interna eller äldre gränssnitt, utan anrop från Friends-flödet. Äldre feltext kan fortfarande säga ”Teams server”. Team Bridge visar samordning för delade projekt. Lokala agentteam är användarens egen konfiguration. |
| [workspace och AccessService](../apps/desktop/src/main/workspace/virtual-resources.ts), [multiplayer-IPC](../apps/desktop/src/main/teams/teams-ipc.ts) och [shared-orchestration](../apps/desktop/src/main/teams/multiplayer/shared-orchestration.ts) | Fas 7 använder projektlänken, medlemsrollen och projektets uppgiftsreferenser. Playbooks, assessments, beslut, verifierat minne, handoffs, ägda uppgifter, beroenden, filreservationer och Universal Folder Management använder samma projektavgränsning som före Friends-flödet. Filåtkomst prövas även i respektive arbetsyta. Manager, agenter, providerinställningar och abonnemang tillhör den lokala appen på respektive dator. |

**Faktisk lokal körning.** Det nya PostgreSQL-provet etablerade en accepterad vänskap via RPC, skapade ett projekt med den befintliga Friends-RPC:n, kontrollerade stängd åtkomst före och under den väntande inbjudan, nekade accept från fel konto och verifierade idempotent accept. Efter accept fick mottagaren projektlistning, Workspace Sync, delad uppgiftsvy och playbook för det inbjudna projektet. Det andra projektet förblev otillgängligt. Provet verifierade också att Friends avvisar en inbjudan till ett projekt vars äldre interna grupp innehåller ett annat projekt. Nio PostgreSQL-tester passerade efter att provet justerats för skalära SQL-svar. Övriga sju riktade testfiler gav 93 godkända fall för klienttjänst, Live Sync, liveaktivitet, virtuella resurser, Bridge och protokoll. Typkontroll och lint passerade. Den separata lokala tvåklientsfixturen gav 275 ms i omkörningen och registrerade noll ytterligare modellanrop för synk.

### Kandidater för befintlig drift

- **Supabase.** Migration `20261206171811_shared_orchestration_resources.sql` är kompatibel och byteidentisk med fas 7-förslaget ovan. Den använder `private.is_project_member` och projektroll för åtkomst, och ändrar inga Friends- eller inbjudnings-RPC:er. Skrivskyddad driftkontroll fann vänskaps- och inbjudningstabellerna och verifierade att de sex kontrollerade RPC:erna är körbara för `authenticated` och spärrade för `anon`. Samtliga sex befintliga projekt är ensamma i sina interna grupper. De nya fas 7-RPC:erna saknas fortfarande i drift.
- **DigitalOcean.** `fas7-acde333` är byteidentisk med paketet ovan och kompatibel med den aktuella lokala Dev-prototypen. [supabase-auth.ts](../apps/live-server/src/supabase-auth.ts) läser projekt och medlemsroll med den autentiserade användarens token. Det finns ingen behörighetsväg via vänlistan. Manager Bridge och Live Sync behåller protokoll 1. Skrivskyddad SSH-kontroll visade den befintliga legacy-Dev-tjänsten `orqestra-live` med image `gh-6460006494f5` och ledig kontrollport 8788.
- **Nyare main.** `747b9d1` lägger till miljöidentifiering och det valfria Live Sync-tillägget `agent.model` samt ett nyare distributionsflöde. Kodläsning visar att den nyare Dev-klienten godtar ett äldre svar utan miljöfälten och utelämnar modelltillägget när servern inte annonserar det. `fas7-acde333` avser den matchande lokala Dev-builden. Nyare mains modellvisning och distributionsflöde ingår inte i det här provet.

### Test med Edwin och SEASTICK efter godkänd aktivering

1. Båda använder samma matchande Dev-build och sina befintliga konton. Bekräfta användarnamnen i appen. Öppna Friends, sök på det andra kontots användarnamn och acceptera en vänförfrågan. Om de redan är vänner, registrera det och använd befintlig vänskap.
2. Välj ett befintligt, överenskommet testprojekt med en tillgänglig arbetsyta. Kontrollera som vän före accept att projektinnehåll och livekanal är stängda. Ägaren skickar en projektinbjudan från Friends. Kontrollera begränsad inbjudningsmetadata, acceptera med **Accept & Join Project** och kontrollera att båda klienterna öppnar samma delade projekt med åtkomst till rätt arbetsyta.
3. Jämför båda användarnas initiala agentträd, lokala Manager och egna AI-anslutningar. Kontrollera aktivitet i båda riktningarna. Den andra användarens agentsystem visas i tillåten omfattning och kan inte kontrolleras från mottagarens app. Verifiera att privata agentinställningar, instruktioner, skills, samtal och autentiseringsuppgifter saknas i den delade datan.
4. Kör fas 7-matrisen ovan för playbook, assessments, beslut, selektiv handoff, verifierat minne och återkallelse. Låt Managers tilldela testuppgifter med ett beroende och konkurrera om samma filreservation. Kontrollera att bara en får reservationen. Kontrollera att godkänd uppgift och resursrevision visas hos båda.
5. Koppla från en klient, ändra en resurs och återanslut. Verifiera aktuell snapshot och att återkallad eller äldre kontext inte återanvänds. Mät latens i båda riktningarna enligt matrisen. Läs av modelladaptrarnas räknare före och efter rena synk- och återanslutningssteg på båda datorerna. Registrera noll först efter avläsningen.

**Beslut.** Friends-kompatibiliteten är verifierad lokalt. Inga materiella kandidatändringar behövs för den matchande Dev-prototypen. Den tidigare begäran om separata godkännanden för Supabase och DigitalOcean kvarstår. Ingen driftaktivering och inget verkligt tvåkontotest har utförts.

## Fas 7.2 – Aktivering i befintlig Dev-miljö

### Supabase

Migrationen `20261206171811_shared_orchestration_resources.sql` matchade granskningssumman `04EB1B5ADAB755BD17F89C9D25B1E94F906E8FB7C75C671BF4D8266F63B0DEB1` och tillämpades på projektet `wlwspolislzdkdqukdfd` under PostgreSQL 17.12. Supabase-verktyget registrerade den med driftversion `20261206182342` och namnet `shared_orchestration_resources`. Detta är samma SQL som filversionen `20261206171811`. Vid en framtida CLI-migrering måste dessa versionsidentifierare hanteras som samma ändring.

- Alla **6 projekt och 21 uppgifter** hade samma radantal och samlade radkontrollsummor före och efter tillämpningen. Både `teams` och `team_members` finns kvar.
- Alla **12 medlemsträd** behöll sina rader. Summan över de 12 originalen i `private.phase7_tree_preimages` matchade summan före migreringen. Inget delat medlemsträd avvek från visningsprojektionen. Arkivet har RLS och kan inte läsas av `authenticated` eller `service_role`.
- De nya RPC:erna är körbara för autentiserade användare och spärrade för anonyma. De kontrollerade delade tabellerna har RLS. Klientrollen saknar `TRUNCATE` på uppgifter och beslut.
- Ett test med två tillfälliga identiteter körde de faktiska RPC:erna på driftens PostgreSQL i en transaktion som rullades tillbaka. Vänskap öppnade inget privat projekt. En väntande inbjudan öppnade varken projekt, arbetsyta eller orkestrering. Accept gav rätt medlemsroll och åtkomst till bara det inbjudna projektet. Provet verifierade trädprojektion och lässkydd för privat metadata, playbook och versionskonflikt, beslut, assessment, verifierat minne, handoff, uppgiftsägarskap, blockerad dubbelreservation, beroenden och återkallelse. Efter rollback återstod noll testanvändare, testprojekt och testresurser. Inga inloggningsmejl eller modellanrop behövdes.
- Den senaste körningen tog **6,11 ms** inne i databasen från playbookskrivning till läsning som den andra medlemmen. Den siffran mäter databasoperationerna. Klienternas synklatens mäts i fas 7.3.

[Förberedd SQL-rollback](../supabase/rollback/20261206171811_phase7_disable_hosted_orchestration.sql) stänger de två nya RPC:erna och behåller lagrade rader, arkiv och trädfiltrering. Den verifierades tidigare lokalt. Rollback av den driftade migrationen behövdes inte.

### DigitalOcean och Live Sync

Det godkända källpaketet matchade SHA-256 `771500DA1BEC122C4A5C44190C95544C6A734B7C2D14A799A4FF5B6930FAD060` både lokalt och på värden. Befintliga distributionsskriptet byggde och hälsokontrollerade kandidaten på loopback före bytet. Den aktiva tjänsten kör nu **`orqestra-live:fas7-acde333`** med image-ID `sha256:e933d834db079e3fcbe4247d960de04b98533b717d16fa5a90f33e3b00e089c7`. HTTPS-hälsorouten svarade med protokoll 1. `bridge.message` verifierades i den körande imagens kompilerade protokoll- och serverkod. Befintlig konfiguration och samma autentiseringsfil användes. Filens ändringstid föregår bytet. Den tidigare imagen `gh-6460006494f5` finns kvar och är registrerad i `image.previous` för `deploy.sh --rollback`.

Den första efterkontrollen avbröts av ett skalparserfel efter att distributionsskriptet redan rapporterat lyckat byte. En separat SSH-kontroll bekräftade aktiv tjänst, korrekt image, frisk container, HTTPS, tidigare rollbacktagg och Bridge-kod. Ingen driftrollback behövdes.

Tre publika WSS-anslutningar öppnades på samma TLS-endpoint. En oinloggad projektanslutning och ett oinloggat återupptagningsförsök gav `not_authenticated`. En ogiltig sessionstoken avvisades med `invalid_session`. Uppkopplingarna tog **91–114 ms** och svaren kom efter **122–210 ms** från anslutningsstart. Databasprovet verifierade positivt medlemskap och projektisolering. De lokala Bridge-proven från fas 7.1 verifierade riktad leverans, återanslutning och replay. Signerad klientinloggning, riktad leverans och återställning av snapshot hela vägen via den publika WebSocketen återstår i fas 7.3. Backendproverna gjorde noll AI-anrop. Nolltillägget i riktiga klienter ska verifieras under tvåkontotestet.

Fas 7.2 använder `acde333` med fas 7:s lokala klientändringar. `main` jämfördes i fas 7.1 och mergades inte. Det valfria tillägget `agent.model` visar modellinformation för en aktivitet när servern annonserar stödet. Det behövs inte för agentträd, status, Bridge eller något godkännandefall i fas 7.3. Särskilda modellnamn används inte som acceptanskriterium.

### Fas 7.3 – Matchande Dev-build och körordning

**Build.** Båda använder samma Windows x64 Dev-zip `0rqestra-dev-0.1.0-fas72-win-x64.zip` med Electron `44.10.1`. Zip-SHA-256 är `D6B4A85A356CCFE2F5C522973EA43FCD469D8D594D504B557FCD7B4888EF1192` och SHA-256 för `resources/app.asar` är `1F2AA9CA414772429709D117C416C01F4BF573276C9FF15A5A1C6786B6307484`. Packa upp varsin kopia och kör `win-unpacked/0rqestra.exe`. Paketet är en osignerad Dev-build och passerade appens smoke-test i en isolerad profil. Windows x64 är den paketerade målplattformen. En macOS-build har inte framställts i den här fasen.

1. **Konton och projekt.** Edwin och SEASTICK loggar in med sina egna befintliga konton och läser av sina `@`-användarnamn i kontovyn. Bekräfta båda visningsnamnen i Friends. Välj ett befintligt Dev-testprojekt med en tillgänglig arbetsyta och en ofarlig testfil. Bekräfta samma projektnamn och arbetsyta hos båda. Om båda redan är medlemmar, använd det projektet för synk och ett annat befintligt, överenskommet testprojekt där bara ägaren är medlem för själva inbjudningsprovet.
2. **Friendship och inbjudan.** Om det behövs, skicka en vänförfrågan från Friends och acceptera från det andra kontot. Ägaren väljer vännen och bjuder in till det avsedda projektet. Under väntan ska mottagaren se inbjudan men sakna arbetsyta och projektinnehåll. Välj **Accept & Join Project** och kontrollera att rätt projekt öppnas och att ett annat privat projekt förblir stängt.
3. **Agentträd och samtidighet.** Öppna projektet på båda datorerna och jämför initial snapshot i Team Bridge. Se att båda Managers och respektive agentträd visas. Kontrollera att mottagaren varken ser privat konfiguration eller kan styra den andras agenter. Kör två korta avgränsade uppdrag samtidigt inom befintliga abonnemang. Se att aktivitet från båda dyker upp hos motparten.
4. **Konflikt och kunskap.** Försök reservera samma testfil samtidigt och verifiera att endast en får reservationen. Lägg till ett oberoende uppdrag och verifiera att det kan fortgå. Publicera en playbookrevision och ett godkänt beslut. Kontrollera samma revision, assessmentmall, resultat, verifierat minne och mottagarspecifik handoff. Koppla från den ena klienten, publicera en ny revision och återkalla äldre material under avbrottet. Bekräfta återställd snapshot och uteblivet återbruk av äldre innehåll efter återanslutning.
5. **Mätning.** Följ minst fem synkändringar i varje riktning. Mät från avsändarens bekräftelse till att samma projekt- eller resursrevision syns hos mottagaren. Använd en gemensam observationsklocka eller synkroniserade klientklockor och registrera median och max per riktning. Kör sedan en separat sekvens med enbart metadataändringar, publicering och återanslutning, utan pågående AI-uppdrag. Jämför registrerade AI-anrop hos båda klienterna före och efter. Vid aktiva jämförelsekörningar kan teamkörningarnas **Usage** visa anrop per körning. Vid ren synk behöver även Manager- och providervägarna observeras med tillgänglig lokal telemetri. Om någon räknare saknas, markera den delen som ej uppmätt. Mätningen av riktiga klienter ska inte baseras på databas- eller WSS-provsiffrorna ovan.

**Status.** Fas 7.2 är aktiverad i befintlig Dev-miljö. Fas 7.3 är förberedd. Edwin och SEASTICKs verkliga tvåkontotest, driftens klient-till-klient-latens och räknade AI-anrop i den körningen återstår.

## Integrerad Dev-preview 0.2.0

Universal Folder Management och fas 7.2 integrerades från utvecklingscommit `d44ddb9d156f77466f8b73f890e7e548c9984511` i mergecommit `78effd214622c04601534787e395bd53f8ed84e6`, med GitHubs dåvarande `main` `ff3105796d7ffdc3fd0a0bf1e43c2fa3956e24a3` som första förälder. Integreringen behåller Friends, nyare agentträd, lila projektgränssnitt och det valfria Live Sync-tillägget för modellvisning. Fas 7-funktionerna och Manager-kontexten ligger kvar. Releasebyggets källrevision anges av taggen [test-v0.2.0](https://github.com/SEASTICK/0rqestra/releases/tag/test-v0.2.0).

- Typecheck, lint, produktionsbygge och Electron-smoke passerade på Windows. Nio lokala PostgreSQL-tester passerade, inklusive Friends-medlemskap, uppgiftskonflikter, privata trädfält och rollback.
- Hela lokala Vitest-körningen gav 1 714 godkända och 51 överhoppade fall. 11 länkprov blockerades av Windows `EPERM` när fixturerna försökte skapa symboliska länkar. Ett tidigare providerprov nådde städningen men fick `EPERM` vid borttagning av sin testmapp. Det nya testet för migrationsmiljöer anpassades till den uttryckligen Dev-specifika fas 7-migrationen och passerade vid omkörning. Blockerade fall räknas inte som verifierade.
- Den befintliga driftens hälsokontroll och Supabase-katalog bekräftade image `fas7-acde333`, protokoll 1 och samma tillämpade migration (`20261206171811` i Git och `20261206182342` i drifthistoriken). Den integrerade Dev-klientens kompatibilitetsprov täcker protokoll 1-servrar som saknar miljö- och modellannons. Varken databasmigration eller serverdistribution kördes på nytt.
- Den befintliga GitHub-pipelinen används med `channel=test` och `version=0.2.0`. Windows x64-installationsfilen och den universella macOS-builden (Intel och Apple Silicon) tillhör testappen **0rqestra Updater Test**. Testappen installeras separat och använder Dev-backend. Verifieringsresultaten för båda paketen framgår av Actions-körningen som hör till releasen.

Nästa ordning är fas 7.3 (Edwin och SEASTICKs tvåkontotest), fas 7.4 (AI-leverantörer och modellval), fas 9 (teknisk verifiering och benchmark), fas 8 (slutlig UI/UX) och slutlig demovalidering. Tvåkontosynk i drift, klientlatens, faktisk AI-räkning och bred modellbenchmark återstår.
