# Fas 3 – Intelligent File Discovery & Resource Index

## Leverans

Implementerad lokalt på `universal-workspace-fas-4-6` vid `acde333ea646c9e9b07c98fb1742e74f135b0608`, ovanpå den godkända lokala fas 2-koden. Tidigare lokala ändringar och rapporter bevarades.

`workspace/resource-index.ts` lägger till det logiska namnutrymmet `/index` ovanpå Folder Management. En sökträff refererar till `/index/<workspace-id>/<relativ-sökväg>` med valfritt radintervall. Träffen innehåller filtyp, kategori, aktuell metadatafingerprint och en SHA-256-version när innehåll har inspekterats. Indexet kan härleda JavaScript-/TypeScript-deklarationer och exporter, relativa importer, beroenden, relaterade testfiler, enkla route-deklarationer samt SQL-definitioner. API- och schemofiler kan även upptäckas genom sökväg.

Sökningen rangordnar deterministiskt efter exakta namn, delträffar, symboler och beroende- eller testrelationer. Åtta träffar returneras som mest. Filsökning använder metadata. Text- och symbolsökning läser ett avgränsat urval under befintliga AccessService-gränser. Indexet sparar härledd metadata och ett matchande radnummer för senaste textsökningen per fil. Det sparar inga kopior av hela filtexter och kräver ingen bakgrundsprocess eller databas.

## Återanvändning och arbetsflöde

- WorkspaceRegistry och WorkspaceResolver identifierar appens arbetsyta och andra registrerade lokala arbetsytor. Explicit beviljade lokala mappar och olänkade Git-checkouts hålls isär med befintliga arbetsyte-ID:n. Teams-länkade checkouts, delade speglar och fjärrarbetsytor ingår inte.
- `VirtualResources.listResources/readResource` och AccessService kontrollerar identitet, filväg, aktuell åtkomst samt läst filversion. Filupptäckten återanvänder sökvandring och textmatchning från Computer access. Indexet återanvänder även `importSpecifiers`, `resolveImport`, befintlig testfilsigenkänning och radintervall.
- Vid förfrågan listar indexet tillåten metadata på nytt. Ändrade fingerprints ogiltigförklarar tidigare derivat. Nya, borttagna och omdöpta filer återspeglas i nästa sökning. Beroenden löses mot aktuell tillåten katalog. Oförändrade derivat återanvänds inom körningen. Den befintliga bevakaren gäller synkade arbetsytor, som är utanför denna lokala slice.
- Befintliga discovery-uppgifter får en kort instruktion och högst fyra relevanta referenser före första kontextrundan. Specialisten söker med en befintlig `search`-begäran, till exempel `/index/symbol:submitForm` eller `/index/text:needle`. En efterföljande `file`-begäran kan hämta ett avgränsat utdrag. Återanvändning av indexunderlag kontrolleras för den aktuella mottagaren. En Reviewer utan åtkomst till nödvändigt indexunderlag får inget privat innehåll, och uppgiften kan då markeras som ej verifierad.
- Manager- och soloflödena har ingen ny indexkoppling. Sökning och resursupplösning sker i kod. En modell som själv ber om mer kontext använder sitt befintliga antal kontextrundor. Vanliga specialistuppgifter får ingen automatisk indexsökning.
- Befintlig Graphify är fortsatt användbar för djupare grafträffar och kodutdrag när en karta redan finns och uppgiften väljer Graphify. CLI:t finns lokalt, men checkouten hade ingen `graphify-out/graph.json`. Befintliga graftester kördes. Ingen livegraf byggdes eller användes för mätningen. Lokalt `/index` fungerar utan Graphify.

## Benchmark

Samma två fixturer och skriptade Developer- och Reviewer-adapters som tidigare. Optimeringen återanvänder SHA-256 från den faktiskt lästa bilagan när runnern initierar sin skrivbaslinje. Säkerhetskontroller och kontroller runt Reviewerns anrop behölls. Faserna mäter samma logiska innehållsläsningar.

| Mått | Formulärfix, fas 2 → 3 | Träningslogg, fas 2 → 3 |
|---|---:|---:|
| Filläsningar | 15 → 14 | 51 → 48 |
| Omläsningar av samma filversion | 12 → 11 | 44 → 41 |
| Kontextförfrågningar | 0 → 0 | 0 → 0 |
| Extra exakta helfilsförekomster inom en prompt | 1 → 1 | 1 → 1 |
| Distinkta helfilversioner i båda rollernas prompter | 2 → 2 | 5 → 5 |
| Skriptade Developer / Reviewer-anrop | 1 / 1 → 1 / 1 | 3 / 3 → 3 / 3 |
| Externt testutfall | 1/1 → 1/1 | 3/3 → 3/3 |

Promptarnas SHA-256 överensstämde med fas 2. Ingen modellusage eller tokenbesparing mättes. En separat discovery-körning på samma fixturer gav:

| Fråga | Formulärfix | Träningslogg |
|---|---:|---:|
| Exakt filsökning | 4,34 ms, 0 innehållsläsningar | 6,35 ms, 0 |
| Första symbolsökning | 13,00 ms, 2 läsningar | 23,12 ms, 4 |
| Samma symbolsökning igen | 3,13 ms, 0 läsningar | 5,84 ms, 0 |

Tider är en lokal observation, inklusive uppdaterad metadata. Ingen indexfråga behövdes i de ordinarie benchmarkuppgifterna. I den separata integrationstesten gick search och radläsning genom runnerns befintliga kontextväg.

## Verifiering, begränsningar och fas 4

`npm run typecheck` och `npm run lint` passerade. **96 riktade tester passerade i nio sviter**, med täckning för indexträffar, ändring/radering/omdöpning, behörigheter, flerarbetsyteisolering, privat Reviewer-underlag, specialistflöde, Manager-isolering och befintlig Graphify-kod. Den fulla sviten och tidigare blockerade symlänkfall kördes inte om som del av denna prototypfas. Resterande plattforms- och produktionstester från fas 2 förblir öppna.

Sökningen är avsiktligt begränsad. Vid innehållsanalys inspekteras högst 64 prioriterade kandidater per fråga och upp till 32 000 tecken per fil analyseras. Symbolerna är lexikala och importanalysen löser relativa importer inom samma workspace. Resultatet innehåller ingen full språkserveranalys, typresolution eller fullständig API- eller SQL-tolkning.

Inför fas 4 rekommenderas att behålla det stabila referensformatet och prova urval och ranking på representativa större projekt, med samma oberoende Reviewer-kontroller. Den framtida Orchestration Index bör bygga vidare på Folder Management och existerande plan-, roll- och behörighetskällor för playbooks, rollkrav, uppgifter, handoffs och bedömningsmallar. Fas 3 inför inga sådana register. Go för fortsatt lokal prototyp efter godkännande.
