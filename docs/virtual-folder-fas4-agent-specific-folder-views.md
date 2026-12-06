# Fas 4 – Agent-Specific Folder Views & Role Index

## Implementerat

Lokalt på `universal-workspace-fas-4-6` vid `acde333ea646c9e9b07c98fb1742e74f135b0608`, ovanpå den godkända fas 3-koden. Tidigare lokala ändringar bevarades.

- `workspace/agent-folders.ts` härleder läsvyer från uppdraget, aktuellt team och befintliga Can Do-/May-regler. Specialister kan öppna `/context` med körningens befintliga filförfrågan och begära en enskild relevant vy. Folder Management, `/workspace/files`, `/index`, AccessService och befintliga radintervall återanvänds. `/project/<path>` är ett uppdragsbundet alias. Likvärdiga alias dedupliceras i samma kontextflöde.
- `/project` listar upp till tolv relevanta filer. En vanlig specialist och Reviewer utgår från tilldelningens lässcope. Befintliga discovery-uppdrag kan söka bredare inom sin godkända uppgift. `/resources` visar tillgängliga arbetsytereferenser, `/tasks` den egna uppgiften och dess beroenden, och `/context` mål, kriterier och verifieringsuppgift. Indexsökning kan ge avgränsade symbol-, beroende- och testträffar.
- `/skills` visar tilldelade skills som handoff faktiskt efterfrågar. `/tools` visar id och etikett för godkända kontroller när både May och Computer access tillåter det. `/shared` återger metadata ur uppgiftens synliga handoffs. Dessa vyer visas bara när innehåll finns. `/memory` väntar på en agentavgränsad åtkomstmodell.
- Metadata hämtas på begäran för aktuell mottagare. Vid återanvändning hämtas mappmetadata om från den aktuella tilldelningen och roster. Innehåll läses genom befintlig resolver och omfattas av versions- och granskningskontrollerna. Reviewer får behålla sitt oberoende underlag och kan själv begära relevanta utdrag. Manager får samordningsvyn för uppgifter och team via befintlig kompakt Manager-kontext.

## Rollindex och tilldelning

`RoleIndex` är en härledd vy över det lokala projektets befintliga agentlista och runnerns live-status. `/orchestration/index`, `/orchestration/roles`, `/orchestration/capabilities` och `/orchestration/agents` skiljer på stabilt agent-ID, roll, förmågor, aktuella behörigheter, provider, tillgänglighet, tilldelning och reservrelationer. Projektmedlemskap här betyder medlemskap i den lokala projektrostern. En privat anslutning id-märks generiskt. Inga autentiseringsuppgifter, privata providerinställningar eller absoluta sökvägar ingår.

Ordinarie kandidatval använder samma `qualified` och samma reservregel genom indexet. Kö, prioritet, belastningsbalansering och beroendegrindar ligger kvar i TeamRun. En reserv tar inte ett upptaget primärteams arbete före en kvotgräns. Tillgänglighet visas separat från kvalificering, och aktuell åtkomst kontrolleras när en resurs begärs. Inga nya AI-anrop krävs för tilldelning eller mappupplösning.

## Verifiering och benchmark

Typkontroll och lint passerade. **110 riktade tester i tio sviter passerade.** De täcker Manager, Developer, Reviewer, Researcher, Database, egna förmågor, behörighetsändring, uppdragsscope, reservagenter, workspace-isolering och befintliga specialist- och soloflöden. Det integrerade provet verifierade att en Reviewer får sitt underlag och att två alias för samma radintervall ger ett enda utdrag. Den fulla sviten och tidigare miljöblockerade länkfall kördes inte om i fas 4.

| Mått, fas 3 → fas 4 | Formulärfix | Träningslogg |
|---|---:|---:|
| Filläsningar | 14 → 14 | 48 → 48 |
| Omläsningar av samma version | 11 → 11 | 41 → 41 |
| Kontextförfrågningar | 0 → 0 | 0 → 0 |
| Extra exakta helfilsförekomster inom prompt | 1 → 1 | 1 → 1 |
| Distinkta helfilversioner i båda rollernas prompter | 2 → 2 | 5 → 5 |
| Prompttecken, Developer och Reviewer tillsammans | 3 979 → 4 147 | 19 864 → 20 368 |
| Skriptade Developer- och Reviewer-anrop | 1 + 1 → 1 + 1 | 3 + 3 → 3 + 3 |
| Externt testutfall | 1/1 → 1/1 | 3/3 → 3/3 |

Promptökningen är 84 tecken per anrop för den korta hänvisningen till mappvyn. Ingen automatisk indexsökning gjordes i de två vanliga uppgifterna. I den uppmätta körningen gick alla fyra uppgifter till kvalificerade Developers med oberoende Reviewer. Träningsloggens två parallella uppgifter gick till två olika Developers. Siffrorna bygger på skriptade adapters och visar ingen faktisk tokenförbrukning.

En separat discovery-kontroll på 200 kandidater från repots desktop-main hittade rätt fil med 0 innehållsläsningar och hittade symbolen `matchingLines` på rätt rad. Den första symbolsökningen läste 64 kandidater enligt fas 3:s gräns. Omfrågan gav samma träff med 0 nya innehållsläsningar. De observerade tiderna var cirka 436 ms för filsökning, 930 ms för första symbolsökning och 389 ms för upprepningen. En observation ger ingen generell latensbaslinje.

## Begränsningar och nästa fas

Fas 4 är en lokal prototyp. Mappvyerna är interna och uppdragsbundna. Lokal roster och stabila referenser kan senare länkas till gemensam projektidentitet. Manager Bridge och existerande Live Sync är kvar, och privat indexdata och agentkonfiguration synkroniseras inte.

Inför fas 5 rekommenderas att utöka den befintliga, behörighetsstyrda upptäckten av tilldelade skills och godkända verktyg med kompakta referenser. Delad Manager Playbook och assessments hör till fas 6, där båda Managers kan använda samma godkända projektregler och behålla kontroll över sina respektive team. Indexsynkronisering hör till fas 7. Fas 5 inväntar godkännande.

## Riktad funktionell förbättring av fas 4 och 5

`TeamRun.resourceHint` tar fram upp till fyra relevanta, skrivskyddade referenser före specialistens svar. Den använder titel, mål och acceptanskriterier tillsammans med uppdragets lässcope och aktuell rosterbehörighet. Normala uppdrag och Reviewer använder den uppdragsavgränsade arbetsytan. Discovery-uppdrag kan dessutom använda sina godkända källor. Redan namngivna filer, egna leverabler, bifogat underlag och referenser som redan skickats via kontextflödet upprepas inte i förslaget. Föreslagen filsökning läser metadata. Vid begäran om innehåll kontrollerar den befintliga resolvern behörighet och filversion genom AccessService.

Den tidigare generella mapphänvisningen om 84 tecken tas bort. När indexet hittar användbara referenser får agenten dem direkt. Discovery-uppdrag får även instruktionen för indexsökning. `/context`, `/project` och manuella kontextförfrågningar finns kvar. Reviewer får fortsatt underlag från sin egen granskningsväg, och Manager får samordningsmetadata.

`RoleIndex.candidates`, `TeamRun.assign` och `TeamRun.matchesTaskCapabilities` använder samma kvalificering, prioritet, körstatus, beroenden, reservregler och aktuella behörigheter som ordinarie teamflöde. Åttakonfigurationsprovet valde kod-Developer, test-Developer, Researcher, egen Data Analyst och Database-reserv med den krävda skillen. Fem uppdrag slutfördes med oberoende Reviewer och ett uppdrag stannade på saknad förmåga. Körningen tog 267 ms med tio skriptade adapteranrop. De riktade tilldelningsproven täcker också överlappande kandidater, kö, återkallad behörighet medan ett uppdrag väntar och automatisk reserv vid leverantörskvot.

### Omkörning av fas 4/5-fixturer

| Mått | Formulärfix, före → efter | Träningslogg, före → efter |
|---|---:|---:|
| Filläsningar | 14 → 14 | 48 → 48 |
| Omläsningar av samma version | 11 → 11 | 41 → 41 |
| Kontextförfrågningar | 0 → 0 | 0 → 0 |
| Extra exakta helfilsförekomster inom prompt | 1 → 1 | 1 → 1 |
| Distinkta helfilversioner i båda rollernas prompter | 2 → 2 | 5 → 5 |
| Prompttecken, Developer och Reviewer tillsammans | 4 147 → 3 979 | 20 368 → 19 864 |
| Skriptade Developer- och Reviewer-anrop | 1 + 1 → 1 + 1 | 3 + 3 → 3 + 3 |
| Körbar verifiering | 1/1 → 1/1 | 3/3 → 3/3 |
| Observerad runner-/totaltid inklusive verifiering | 181 / 864 ms | 393 / 903 ms |

Samma fixturegenerator och TeamRun-replay användes med temporära kataloger normaliserade genom `fs.realpathSync.native` på Windows. Tiderna är observationer från slutkörningen under parallella lokala kontroller. Tecken är uppmätta promptlängder. Modelltoken och providercache mättes inte.

### Discovery på 200 TypeScript-filer i desktop-main

En separat lokal körning använde 200 kandidater från `apps/desktop/src/main`, inklusive de berörda index-, åtkomst- och teamfilerna. `ResourceIndex.search` kördes mot resolver och AccessService med en räknare runt `readWorkspaceFile`. Tabellen visar innehållsläsningar och tecken i formaterat söksvar.

| Fråga | Relevanta träffar | Läsningar | Tid | Tecken |
|---|---|---:|---:|---:|
| Fil, AccessService | access-service.ts | 0 | 497 ms | 70 |
| Fil, ResourceIndex och dess tester | resource-index.test.ts, resource-index.ts | 0 | 483 ms | 152 |
| Symbol, matchingLines | access-service.ts, rad 38 | 64 | 1 080 ms | 626 |
| Samma symbol igen | Samma träff | 0 | 465 ms | 626 |
| Importberoenden, resource-index.ts | Källfilen och fyra interna beroenden | 1 | 483 ms | 1 556 |
| Relaterade tester, resource-index.ts | Källfilen och resource-index.test.ts | 4 | 487 ms | 951 |

Före sista rankingjusteringen visades upp till åtta träffar i de två naturliga filfrågorna. Ord som service och tests gav orelaterade träffar. Delade namn som AccessService får nu poäng utifrån filnamnet, generiska ord filtreras och svaga träffar utelämnas när ett starkt filnamn matchar. Exakta symbolnamn rankas före delträffar. Kall symbolupptäckt har fortsatt en gräns på 64 innehållsläsningar och filmetadata kontrolleras på nytt vid omfrågan. Filsökningen gör ingen innehållsskanning.

Typkontroll och lint passerade. Av 155 riktade testfall passerade 154. Windows blockerade det befintliga testet `never writes through a symbolic link` vid `symlinkSync` med EPERM, innan assertionerna för skrivskydd kördes. Kvarstående plattforms- och tvåkontoverifiering gäller fortfarande före delad exponering.
