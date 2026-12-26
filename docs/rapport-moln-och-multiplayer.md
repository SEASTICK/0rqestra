# Enhetlig molndrift och multiplayer: lägesrapport

Datum: 2026-12-24 (Edwin). Gren: `claude/cool-rubin-opoum1`, utkast i [PR #473](https://github.com/0rqestra/0rqestra/pull/473).
Plan och inventering: `docs/plan-moln-och-multiplayer.md`. Provning mellan två datorer: `docs/provning-tva-datorer.md`.

## Bedömning: **inte klart** (Not ready)

Kravet som blockerar: flödet mellan två datorer på olika nät är **inte färdigprovat** (påbörjat 2026-12-26, se ”Tvådatorprovet”).
Projektdatabas är inte byggd. Philip och Edwin har godkänt Dev: tre migrationer är tillämpade där och testare är påslagna sedan
2026-12-26 09:11 UTC. Den nya Dev-workern är installerad (nedan).

## 1. Byggt på grenen

| Del | Var |
|---|---|
| Versionerad projektkonfiguration; typ, plattformar och sammanfattning i Nytt projekt | `packages/contracts`, `ui/NewProject.jsx` |
| Tester: databasregler, bjud in, ta bort, öppna. Avslagen tills brytaren slås på | migration `20261224100000`, `main/hosting/`, `ui/` |
| ”Add player”: upp till 8 fönster med egen lagring | `main/hosting/hosted-windows.ts` |
| Exempelspel med lobby, matchning, återanslutning och topplista | `apps/cloud/examples/lobby-game/` |
| Bara godkända filer serveras för statiska appar | `apps/cloud/src/hosting/publish.ts` |
| Paus efter 15 minuter utan användning; väckning vid nästa besök | `apps/cloud/src/hosting/` |
| Ny driftsättning av sig själv när filerna ändrats och varit stilla i 20 s | migration `20261224120000`, `hosting/service.ts` |
| CPU, minne och disk per app, mot gränserna | `hosting/controller.ts`, `ui/HostingBar.jsx` |
| Rättat: förhandsvisningen av en molnkörning gick aldrig att öppna | `main/cloud/cloud-runs.ts` |
| Rättat: CI-jobbet gVisor hoppade över sina tester men blev grönt | `.github/workflows/cloud.yml` |
| En molnapp startar själv första gången ägaren öppnar den, utan Deploy. Fungerade inte i nya projekt före rättningen 2026-12-26 (regeln väntade på Live-vyn, som är avstängd från början); inte sedd på skärm efter rättningen | `ui/HostingBar.jsx`, `hosting-ui.mjs` |
| Projektets typ och plattformar delas med medlemmarna | migration `20261225100000` (bara Dev) |
| En rad om projektet följer med Managerns chatt och teamets körningar (Kevins område: granska) | `ui/App.jsx`, `new-project.mjs` |

Omstart efter krasch och återtagning efter omstart av workern fanns redan och används som de är.

## Dev-workern, 2026-12-26

Driftsatt från GitHub med godkännande i `worker-dev`: `gh-20261226-070755-70e1bf517aa6`
([körning](https://github.com/0rqestra/0rqestra/actions/runs/51912973845)). Före: `dev-20261223-ee9e197`.

| Provat på Dev | Resultat |
|---|---|
| status, verify, deploy (verify kördes igen efter deploy) | Godkända |
| Nyckeln nekas andra kommandon | Godkänt |
| Heartbeat; `hosting_auto_deploy` anropas | Godkänt |
| CPU, minne och disk rapporteras för den körande appen | Godkänt |
| Paus efter 15 minuter | Godkänt (07:23 UTC) |
| Start (Run) och driftsättning (Deploy) från Dev-appen | Godkänt: körde efter 6 s respektive 4 s |
| Appen öppnad från en Mac över reläet (WSS) | Godkänt (07:49 UTC) |
| Källfilsskydd för en statisk app på den körande workern | Godkänt: `/private-notes.txt`, `/server-secret.mjs`, `/.env` och `/.git/config` gav 404; filerna fanns i arbetsytan vid driftsättningen |
| Väckning av en pausad app | Godkänt: pausad 08:51:27 UTC, 15 min efter senaste besöket; besök 08:55:36, körande igen ungefär 4 s senare (ett försök) |
| Ny driftsättning vid filändring, WebSocket inifrån en hostad app | **Inte provat** |
| Återställning (`rollback`, `drill`) på maskinen | **Inte provat** |

Appraderna provades av Edwin i Dev-appen på macOS (skärmbilder i sessionen), med serverns rader som stöd.

Hittat vid provningen:
- Den automatiska första starten kördes aldrig i ett nytt projekt. Rättat, men inte sett på skärm efter rättningen.
- En medlems filer kom cirka 2 minuter efter att det delade projektet öppnades första gången. Orsak: appen gav åtkomst till projektmappen innan den fanns, felet svaldes och synken startade först vid nästa omläsning (var 120:e sekund). Rättat med test; kräver en ny app-build. Projekt som lagts till så före rättningen saknar mappbehörigheten för agenterna; följden är inte provad.
- ”Its files are not on this computer” stod kvar för en medlem även när filerna hämtats. Texten är borttagen.
- Förhandsvisningen visade datorns egen kopia även med Remote valt. Nu visar den appen på servern. Den stiger undan medan appen är öppen i eget fönster och startar inte en pausad app. Provat i riktiga Electron-fönster mot testservern (`tools/lifecycle-window`, 88 kontroller), inte på en användares dator.
- En statisk app pausar aldrig och håller Devs enda plats tills någon trycker Stop.
- Ett svar som fortfarande strömmade (lobbyspelets `api/events`) bröts inte när åtkomsten togs bort, räknades inte som användning mot paus och kunde hänga workerns avstängning. Gatewayen tittar nu på pågående svar på samma sätt som på WebSocket. Rättat med test och på Dev-workern sedan 09:08 UTC (`gh-20261226-090807-6b1236ef2e2a`). `main` har samma brist.

Testare slogs på i Dev 2026-12-26 08:56 UTC efter källfils- och väckningsprovet, och av igen 08:57 när bristen ovan upptäcktes. Ingen var tillagd.

Workern med rättningen driftsattes med godkännande ([körning](https://github.com/0rqestra/0rqestra/actions/runs/51925502344)): kontrollerna efteråt godkändes, Commercial-workern var aktiv, heartbeat kom och appen som körde före omstarten rapporterades fortfarande körande. **Testare slogs på igen 09:11 UTC.** Testarrollen och indragningen är inte provade med ett riktigt konto.

## Tvådatorprovet, 2026-12-26 (pågår)

En Mac (ägaren) och en Windows-pc (inbjuden medlem) med varsitt konto, båda med PR:ens app-build mot Dev. Tider i UTC ur
Supabase-raderna och loggarna; ett försök av varje.

| Provat | Resultat |
|---|---|
| Projekt i 0rqestra Cloud, vänförfrågan och inbjudan | Godkänt: inbjudan accepterad på pc:n 10:28:58 |
| Filer till medlemmen utan mappval eller GitHub | Godkänt: fem filer, var och en på pc:n 0,24–0,73 s efter att Mac:en började ladda upp den (då på samma nät) |
| Serverappen får en ruta av sig själv | **Underkänt**, se nedan |
| Driftsättning av lobbyspelet | Godkänt: körde efter 11 s (arbetsyta version 14, 5 filer, 14 KB) |
| Olika nät | 10:40–11:02 en egen offentlig IPv4-adress för var och en, alltså olika nät. Från 11:04 samma adress igen |
| Spel byggt av Managern och två agenter, driftsatt i 0rqestra Cloud | Godkänt: körde 22 s efter Deploy (13 filer, 128 KB, `npm install` 14 s; 51 MB minne och 11 % CPU i drift) |
| Spela det spelet från två datorer | Båda kan spela (rapporterat av användaren), **men räknas inte för provet över olika nät**: datorerna var då på samma nät |
| Ändra spelet från den andra datorn (steg 6) | **Underkänt**: Managerns utvecklare kunde inte läsa `public/game.js` och uppgiften blockerades |
| Återanslutning, ny version vid ändring, paus, Testare | **Inte provat än** |

**Varför steg 6 föll, och rättningen 2026-12-26.** En teamkörning arbetar i appens egen mapp för projektet. I ett
molnprojekt ligger filerna i den delade kopian, så bara datorn vars agenter skrivit dem hade dem i körmappen.
Nu hämtas de delade filerna dit innan teamet planerar eller startar (`workspace/run-folder.ts`). Det mappen själv
ändrat och ändringar som väntar på granskning skrivs aldrig över. Testat automatiskt, **inte sett i appen**:
kräver ny build på båda datorerna.

**”Ingen agent kan göra uppgiften”, samma försök.** En hämtning av medlemsträden som startade före en sparning
kunde lägga tillbaka det äldre trädet, och då försvann nyss tillagda agenter ur trädet mitt i körningen. Agenten
nekas då vid nästa anrop. Felet i hämtningen är återskapat i ett test och rättat. Att det var just det som hände
på datorn är en **slutsats**: den första frågan gick igenom, nästa nekades och trädet har fyra kopior av samma
utvecklare, men appens egen logg från datorn har vi inte sett.

Hittat: en serverapp som bara fanns i molnprojektets arbetsyta listades aldrig, så den fick varken ruta, hostingrad eller
Deploy. Appen letade efter appar bara i sin egen mapp. För att provet skulle gå vidare lades spelets delade nod in för hand i
Dev-databasen (`project_artifacts`, samma värden som appen själv räknar ut). Rättat med test: serverappar läses också ur
0rqestra Cloud-arbetsytans kopia, visas utan **Start app**, och listan läses om efter en ändring i **Files**.
**Kräver en ny app-build och är inte sett i appen.**

Hittat: i ett eget molnprojekt stoppades agenternas filer vid granskningen (”has no write access in this project”) och
driftsättningen hade därför inga filer. Appen gav bara agenter åtkomst när någon kryssade i den.
**Beslut 2026-12-26:** agenterna ska ha full åtkomst till projektets 0rqestra-arbetsyta. Nu får varje agent utan egna kryss
**Read**, **Apply reviewed changes** och **Run approved checks** på den datorns kopia av arbetsytan, men inte på mappar man
själv lagt till. Bortkryssad åtkomst och **Revoke all** gäller fortsatt. Ändringar skrivs som förut först efter **Review
changes** → **Apply selected changes**. **Kräver en ny app-build och är inte sett i appen.**

## 2. Inte byggt eller inte visat

| Del | Läge | Förslag (inte beslutat) |
|---|---|---|
| Databas per projekt | Inte byggd. Appens container har **inget nät ut** (`host-box.ts`, avsiktligt), så den når inte Supabase | Välj en av två: (a) workern förmedlar till Supabase Dev med en tabell per projekt, som ursprungsuppdraget säger; (b) en egen skrivbar mapp per projekt med SQLite på workern: enklare, men diskkvot på en maskin som delas med Commercial måste lösas. Kräver Philips beslut |
| Beständigt spelläge i multiplayer | Inte byggt, väntar på databasen | |
| Ändra typ och plattformar i efterhand | Inte byggt | |
| Åtkomst direkt efter accepterad inbjudan | Provat en gång med två riktiga konton: filerna kom utan mappval. Att medlemmens Manager känner projektets typ är inte provat | Steg 4 i provningen |
| Senast fungerande förhandsvisning visas tydligt vid misslyckat bygge | Gamla versionen ligger kvar; felet syns i bygg-loggen | |
| Flera workers, kölista vid fullt | Vid fullt nekas start med ett meddelande | |

Begränsningar i det byggda:
- Automatisk driftsättning gäller bara molnarbetsytor. Första starten sker när ägaren öppnar appens förhandsvisning.
- En pausad app tappar det den har i minnet, till exempel pågående lobbyer. Öppen WebSocket räknas som användning;
  en lång HTTP-ström utan nya anrop (som exempelspelet använder) gör det inte.
- I en statisk app utan egen mapp publiceras bara det sidorna pekar på, plus media i vanliga mappar.
- En app med egen server visar det dess egen kod väljer att visa.

## 3. Säkerhetsfynd

| Fynd | Läge |
|---|---|
| Statisk app utan byggsteg serverade hela mappen, även källkod och `.env` | Rättat på grenen, provat med direkta adresser, sökvägstrick och återkallad åtkomst. På Dev-workern sedan 2026-12-26 och provat där (”Dev-workern”) |
| Ett bygge kunde länka ut ur sin mapp och få filen serverad | Rättat, provat mot riktig Docker |
| Root-testerna i CI hade inte körts | Rättat. Helhetstestet hade ett föråldrat antagande om vem förhandsvisningen litar på; kontrollen av vem som får en länk ligger i funktionen `cloud-preview`. Philip bör bekräfta |
| Spelarfönstren är samma inloggade person för Orqestra | Så avsett |

## 4. CI

På `b523359` (med `main` inslagen) var de fyra obligatoriska jobben gröna på Windows och macOS, liksom SQL och Docker.
gVisor-jobbets helhetstest föll ibland med `blocked`: workern dödades innan journalen sagt att underagenternas resultat
var lästa, och testets skriptade AI hämtade dem då inte igen. Motorn gjorde rätt. Skriptet rättat, kraven oförändrade.
Aktuell status för senaste commit står i pull requesten.

## 4b. Sammanslagning och driftsättning

- En sammanslagning till `main` driftsätter automatiskt webbens **staging**, som går mot **Commercial** Supabase
  (`apps/web/deploy/orqestra-web-deploy`). Därför är PR:en inte sammanslagen; det behöver ett uttryckligt ja.
- Arbetsflödet `Deploy cloud worker` uppdaterar Commercial-workern. Dev-workern driftsätts med `Deploy Dev hosting worker`
  efter godkännande i miljön `worker-dev` (`docs/provning-tva-datorer.md`).

## 5. Provningar

Tabellen nedan gäller en molncontainer (Linux, Node 24) och GitHubs CI. Det som provats på Dev står under ”Dev-workern”.
Provet på två datorer pågår, se ”Tvådatorprovet” nedan.

| Prov | Resultat |
|---|---|
| `npm run check` med databastesterna | 408 testfiler gröna, 9 överhoppade; 4188 tester gröna, 59 överhoppade |
| Hosting mot riktig Docker | 13 av 13, bland annat paus, väckning och avläsning av resurser |
| Lobbyspelet i två webbläsarprofiler, samma maskin | Fungerade (tidigare omgång) |
| ”Add player” och Tester-panelen på skärmen | **Inte sedda** |

Mätvärden: deploy av lobbyspelet och en omgång 2,3 s (1 körning), omstart efter minnesstopp 3,3 s (1), klick till
motspelarens skärm 37–47 ms (5, samma maskin). Väckningstid, tid till ny version och synktid är **inte mätta**.

## 6. Beroenden och godkännanden

| Vem | Vad |
|---|---|
| Philip | Godkänt 2026-12-24: migrationerna (tillämpade), sammanslagning och Dev-driftsättning. Kvar: bekräfta cloud-e2e-ändringen; projektdatabasen (valet ovan) |
| Kevin | Granska raden om projektet i chatt och körningar |
| Edwin | Granska; bestäm om hostingbrytaren på Dev ska stå på (den gör det, testdokumentet säger av); provningen med två datorer |

Ingen annan öppen pull request rör hosting. PR #459 ändrar också `migration-environments.json`.
Grenen är större än repots riktmärke på 400 rader och bör delas vid granskning.

## 7. Återställning

- Kod: slå inte ihop, eller backa commits.
- Databas (om tillämpad): kör `supabase/deploy/rollback-20261225100000_project_configs.sql`, `rollback-20261224120000_hosting_auto_deploy.sql`, sedan
  `rollback-20261224100000_hosting_testers.sql`. Båda körs före rollback av äldre hostingmigrationer.
- Utan rollback: `testers = false` och `auto_deploy = false` i `private.hosting_settings`; `ORQ_HOSTING_IDLE_MINUTES=0`
  stänger av pausen.

## 8. Kostnader

**Noll.** Inget köpt, ingen betald AI-API, inget ändrat i DigitalOcean eller Commercial. I Supabase Dev är bara de två migrationerna tillämpade.
