# Fas 2 – Universal Virtual Folder Structure

## Implementation och utvecklingsgrund

Lokal implementation på `universal-workspace-fas-4-6` vid `acde333ea646c9e9b07c98fb1742e74f135b0608`. Före implementationen var checklistan modifierad och de två fas 1-rapporterna samt `live-server-fas8.tar.gz` ospårade. Deras innehåll bevarades och checklistan fick ett nytt avsnitt. Se [arkitekturgranskningen](virtual-folder-fas1-architecture-audit.md) och [benchmarkdefinitionen](virtual-folder-benchmark-baseline.md).

Det nya interna gränssnittet i Electron-main har `listResources` och `readResource` för `/workspace/files`. Referensen består av existerande projekt-ID och app-workspace-ID, relativ resursväg och ett separat, kortlivat observationstoken. Referensens logiska identitet ändras vid namnbyte. Borttagna, flyttade, ändrade eller ej auktoriserade resurser kan kräva ny listning och upplösning. En läsning returnerar även samma SHA-256-version som runnern använder, och kan kräva en viss SHA-version. Listningen läser metadata och öppnar ingen filtext. Innehåll läses först vid behov. Befintliga tillåtna filreferenser kan användas, med `#L2-10` eller `#L2` för radintervall i en virtuell kontextförfrågan.

## Faktisk kodväg och återanvändning

1. `TeamService.makeRun` hämtar den befintliga app-arbetsytan via `Workspaces.resolver.resolve(projectId, "team-run")`. Registry och WorkspaceResolver äger fortfarande arbetsyteidentiteterna. Den nya resolvern aktiveras med projektets befintliga `AccessService` i teamkörningen.
2. För en uttrycklig handoff i en planerad specialistuppgift använder `resolveHandoff` tillåtna leveranser och godkända referenser. Den behåller kontrollen av vilken uppgift som äger filen. `TeamRun` använder den aktuella agentens befintliga läsbehörighet. Virtuella filförfrågningar och godkända radintervall går via `resolveNeed`, som bildar scope från plan, beroenden och tillåtna filer. De ordinarie äldre arbetsflödena och Computer access till användarbeviljade mappar finns kvar.
3. `listResources` och `readResource` verifierar scope och arbetsyteidentitet. `AccessService.inspectWorkspaceFile` använder den befintliga app-roten, `liveRoot`, `resolveForRead`, `inside` och befintlig sökvägsvalidering. Absoluta lokala sökvägar och filesystemfel går inte ut i svaret från resolvern. Planerade appuppgifter och Computer access har separata behörighetskällor.
4. `AccessService.readWorkspaceFile` kontrollerar sökväg och metadata igen. Den öppnar den validerade filen med no-follow där operativsystemet erbjuder flaggan, verifierar öppet handtag och aktuell sökväg före och efter den storleksbegränsade läsningen och avvisar bland annat länkar, hard links och byte av filidentitet/version. Digest beräknas på exakt de bytes som används till texten. Utanförscope och osäker upplösning returnerar inget innehåll.
5. Runnern sparar den faktiskt lästa versionen i sin befintliga versionskontroll. Den kontrollerar Reviewerns källor och leveranser före och efter granskning och kan bygga om handoff om den föråldrats. Samma promptformat och samma granskningsunderlag används. Manager får inget nytt verktyg eller nytt specialistinnehåll från resolvern. Ingen separat AI-förfrågan, lagring, IPC-kanal eller UI infördes.

Fas 2 adresserar endast app-arbetsytan. En Git-checkout eller delad spegel kan vara registrerad för samma projekt och håller sin befintliga identitet, men projiceras inte genom den här läsvägen.

## Filer

| Fil | Ändring |
|---|---|
| `apps/desktop/src/main/workspace/virtual-resources.ts` | Intern namespace, logisk filreferens, metadata och läsning. |
| `apps/desktop/src/main/workspace/virtual-resources.test.ts` | Sex tester för scope, versionsbyte, läsning, metadata, Windows-junction/hard link och specialistintegration. |
| `apps/desktop/src/main/access/access-service.ts` | Metadata och descriptor-bunden läsning för godkända filer i app-workspace. |
| `apps/desktop/src/main/team/team-service.ts`, `team/runner.ts` | Koppling till befintlig teamkörning med läsbehörighet och versionskontroll för underlaget. |
| `apps/desktop/src/main/team/handoff.ts`, `team/context-request.ts` | Återanvändning av handoff, filägarskap och kontextväg. |
| `apps/desktop/src/main/team/workspace.ts` | Delad befintlig SHA-256-beräkning. |
| Denna rapport och `0rqestra stages.txt` | Dokumentation av implementering, mätning och öppna verifieringspunkter. |

## Tester och verifieringsgränser

- Samtliga sex nya resolverprov passerade i Windows, inklusive simulerat byte av målfil vid descriptoröppning, faktisk Windows-junction som leder ut ur workspace, hard link, projektisolering, återkallad läsrätt, stale versions och radintervall.
- Fullständiga Vitest-sviten på fas 2 före den sista generella spärren för återkallad läsrätt i äldre filförfrågningar gav 1 534 passerade, 12 underkända och 25 överhoppade av 1 571. Underkännandena var samma Windows-fel som i fas 1.1. Elva var EPERM vid skapande av symlänk och ett EPERM vid bortstädning av temporär katalog. De fyra ursprungliga blockerade symlänktesterna räknas fortfarande som ej verifierade.
- Riktad omkörning efter den sista spärren och typkontroll redovisas under Slutkontroll nedan.
- macOS har inte körtestats. Den Windows-specifika junction-körningen verifierar inte äldre symlänkassertions eller alla möjliga race på båda plattformar. Innan produktionsgodkännande krävs kompatibel Linux- eller macOS-miljö alternativt Windows med redan tillgänglig behörighet att skapa testlänkar. Kör relevanta oförändrade tester och plattformstest för sökvägar.

## Benchmark före och efter

Samma två fixturer, fixerade planer, skriptade Developer- och Reviewer-adapters samt externa Node-verifieringar som fas 1.1. Replayen kördes med samma TeamRun med resolvern urkopplad respektive inkopplad. Baslinjeräkningarna återkom exakt. Testharnessen räknade både befintliga `readFileSync`-anrop och de nya lyckade descriptor-läsningarna, utan dubbelräkning. Tiderna nedan är väggtid inklusive fixture-verifiering från en sekventiell jämförelse. En andra jämförelse under annan lokal last bekräftade räknarna och verifierade hela promptsträngarnas SHA-256 före och efter.

| Mått | Formulär före → efter | Träningslogg före → efter |
|---|---:|---:|
| Filläsningar | 12 → 15 | 40 → 51 |
| Omläsningar av samma version | 9 → 12 | 33 → 44 |
| Exakta extra helfilsförekomster inom samma prompt | 1 → 1 | 1 → 1 |
| Distinkta helfilversioner i mer än ett anrop | 2 → 2 | 5 → 5 |
| Distinkta helfilversioner i bägge rollernas prompts | 2 → 2 | 5 → 5 |
| Developer / Reviewer, skriptade anrop | 1 / 1 → 1 / 1 | 3 / 3 → 3 / 3 |
| Kontextförfrågningar | 0 → 0 | 0 → 0 |
| Listanrop / returnerade referenser / läsanrop i resolvern | 0 / 0 / 0 → 1 / 2 / 2 | 0 / 0 / 0 → 3 / 8 / 8 |
| AccessService-inspektioner med rot- och sökvägskontroll | 0 → 8 | 0 → 32 |
| Versionkontroller på öppet virtuellt handtag | 0 → 4 | 0 → 16 |
| Runnerns väggtid | 42 → 55 ms | 64 → 104 ms |
| Väggtid genom verifiering | 213 → 231 ms | 239 → 274 ms |
| Externa testassertions | 1/1 → 1/1 | 3/3 → 3/3 |

Varje virtuell läsning jämför också observationstoken före öppning. Tabellen räknar de nya anropen till `AccessService.inspectWorkspaceFile` och descriptor-verifieringen separat. Övriga befintliga behörighets- och versionskontroller räknas inte i de två raderna. Omläsningar ökade främst genom versionkontroller före och efter review. Tidsvärdena visar lokal overhead i de skriptade fallen och varierade med last. De är inte ett estimat för verklig modelltid. Promptarnas SHA-256-mängd matchade exakt i båda fallen. Det är ingen uppmätt tokenbesparing. Providerinput, output, cache och verklig modellbaslinje är fortsatt öppna.

## Main och beslut

Provider-routing, Manager-prompter, Reviewer-prompter, Solo Mode, Teams-konfiguration och multiplayertransport ändrades inte i denna fas. Ändringarna är avgränsade till app-arbetsytans huvudprocess och befintliga specialistflöde. Den jämförda main-revisionen har egna ändringar i `team/runner.ts` och `team/team-service.ts` som behöver granskas vid senare integration. Ingen merge eller körning av fas 2 på main gjordes.

**Go för fortsatt lokal verifiering. No-Go för produktionsanvändning och delad exponering.** Slutför den öppna runtime-verifieringen av länkskyddet och plattformskompatibiliteten. Innan senare kontextoptimeringar jämförs ska en verklig modellbaslinje säkras. Inför fas 3 rekommenderas att behålla det nya interna läskontraktet och mäta den avsedda sökvägen, med Reviewer-underlaget intakt. Fas 3 inväntar godkännande.

## Slutkontroll

Efter den sista behörighetsspärren passerade typkontrollen i samtliga workspaces. Den riktade Vitest-körningen av resolver, usage, körkedja och Computer discovery gav **27 godkända av 27** i fyra filer. ESLint kontrollerades för ändrade TypeScript-filer och `git diff --check` rapporterade inga blankstegsfel.

## Slutverifiering inför fas 3

### Varför filläsningarna ökade

Den befintliga harnessen kördes på slutversionen med och utan resolver. En tillfällig stack-trace registrerades per logisk filläsning, för både `readFileSync` och den descriptor-bundna läsningen. En fil kan räknas vid flera uppgifter, även när dess bytes är identiska. OS-diskcache räknas separat och mättes inte.

| Funktion och tidpunkt | Klassificering | Formulär, delta | Träningslogg, delta |
|---|---|---:|---:|
| `resolveHandoff.attach`: `readFiles` ersätts av `VirtualResources.readResource` → `AccessService.readWorkspaceFile` | Samma nödvändiga innehållsläsning, med förstärkt säkerhetskontroll | 2 ersatta, netto 0 | 8 ersatta, netto 0 |
| `TeamRun.noteReads` → `fileVersions`: tidigare extra hashning av referensfiler | Undvikbar omläsning som redan eliminerats genom att spara digest från de bytes som handoff faktiskt använde | −1 | −5 |
| `TeamRun.runTaskOnce.verifyReviewSources` → `fileVersions`, källor före Reviewer-anrop | Nödvändig versionskontroll efter kö, före promptexponering | +1 | +5 |
| Samma funktion, leveranser före Reviewer-anrop | Nödvändig versionskontroll av den inskickade leveransen före review | +1 | +3 |
| Samma funktion, källor efter Reviewer-anrop | Nödvändig versionskontroll före att reviewresultatet godtas | +1 | +5 |
| Samma funktion, leveranser efter Reviewer-anrop | Nödvändig verifiering att reviewresultatet gäller den aktuella leveransen | +1 | +3 |
| **Netto** | | **+3, 12 → 15** | **+11, 40 → 51** |

I formulärfallet läses `test/verify.test.mjs` och `src/form.mjs` vid båda review-kontrollerna. I träningsloggen läses `test/verify.test.mjs` för varje uppgift, och `src/entry.mjs` samt `src/summary.mjs` som källor för integrationsuppgiften, vid båda kontrollpunkterna. `src/entry.mjs`, `src/summary.mjs` och `src/log.mjs` kontrolleras även som respektive uppgifts leverans. Det ger åtta extra läsningar före review och åtta efter. Listning, traversal-/länkkontroller och verifiering av descriptor använder metadata. Därför tillförde varken duplicerad resursupplösning eller metadataförfrågningar filinnehållsläsningar i detta replay.

Befintlig SHA-256 är ett korrekt **förväntat** värde för en handoff, leverans och review. Den visar inte vilken version som ligger på disk efter kö eller medan Reviewer arbetar. Behåll färskhetskontrollerna vid båda gränserna. En konkret möjlig senare förenkling finns i `runTaskOnce` när `this.seen` initieras. Funktionen läser en egen leverans med `fileVersions` och ersätter sedan samma post med digest från den virtuella bilagan. För filer med en verifierad, faktiskt bifogad version kan den första hashningen hoppas över, med samma reservväg när sådan version saknas. Läsningen finns även i fas 1.1 och förklarar inget av nettoökningen. Beräkna också förväntad SHA för den oföränderliga leveranssträngen en gång per reviewgrupp om CPU-mätning motiverar det. Detta sparar ingen diskläsning. Delad verifiering mellan samtidiga reviewers kräver belägg för samma filgeneration vid varje kontrollpunkt. Storlek, mtime eller ett gammalt filfingeravtryck är otillräckliga som ensamma bevis. Ingen produktionskod eller cache ändrades i slutverifieringen.

### Senaste regressionstest

- Hela `npm test` efter sista behörighetsändringen: **1 534 godkända, 12 underkända och 25 överhoppade av 1 571** i 152 testfiler. Underkännandena matchar den kända Windows-gruppen: elva `EPERM` vid länkfixtur och ett `EPERM` vid temporär städning. Ingen ny regression identifierades i denna körning.
- Hela `npm run typecheck` och `npm run lint` passerade. Riktad körning gav **59/59**, inklusive resolver, Manager-roll och Manager-kontext, usage, körkedja och Computer discovery.
- Resolverproven verifierar aktuell och återkallad läsrätt, isolering mellan två projekt, scope, radintervall, ändrad eller flyttad fil, utbytt fil vid öppning samt Windows-junction och hard link. Kodspårningen visar att `TeamService.makeRun` kopplar resolvern till specialistkörningen. Manager-kontextproven kontrollerar att samordningsdetaljer kan visas utan specialistkod. De lokala A/B-replayerna gav identiska prompt-SHA-256 för alla åtta Developer- och Reviewer-anrop, samma antal anrop och verifieringsutfall 1/1 och 3/3. Inga verkliga AI-anrop kördes.
- `VirtualResources.listResources/readResource` går via `AccessService.inspectWorkspaceFile/readWorkspaceFile`. Vid misslyckad virtuell upplösning lämnas inget innehåll via en reservläsare. `resolveHandoff` blockerar en otillgänglig obligatorisk virtuell referens, och `resolveNeed` nekar den virtuella begäran. Äldre, icke-virtuella anropsvägar finns kvar. Versionsjämförelsen runt Reviewer använder runnerns befintliga `fileVersions`, som ger tillbaka en digest och aldrig materialiserar filtext i en prompt. Den är en separat kontroll från AccessService-vägen. Utvärdera en gemensam säker öppningsmekanism även för den kontrollen när versionsläsningen senare ses över, med bibehållen revalidering och utan att utöka scope.
- De fyra tidigare länkassertionerna i historik, skrivning, produktdiscovery och preview är fortfarande **ej verifierade i runtime**. Windows återstår med normal fil- och katalogsymlänk samt tester vid ändrad länk under upplösning. macOS behöver köra de befintliga och nya länkproven i kompatibel miljö, inklusive legitima sökvägsalias och skiftlägesvariationer på tillämpliga volymer. Nyckeln är att validera både workspace-roten och den öppnade filens identitet. Junction- och hard-link-proven på Windows ersätter ingen av dessa kontroller.

### Rekommenderad förberedelse inför fas 3

| Område | Befintlig byggsten | Vad fas 3 behöver för första lokala leveransen |
|---|---|---|
| Filsökning | `AccessService.search` matchar filnamn och rader inom beviljade Computer-mappar. `listFiles` ger den lokala appens relativa paths. | Återanvänd sökgränser, exclusions och träffformat. Sök bara bland uppgiftens tillåtna lokala kandidater och producera `/workspace/files`-referenser. Rendererens `workspace-search.mjs` söker projekt och chattar och är ingen kodkälla. |
| Symboler och funktioner | `AccessService.search` hittar ord i text. `execution.ts exportsOf/importedNames` känner igen relevanta importer och exporter för integreringskontrollen. | Börja med deterministiskt rankade namn- och radträffar. En verifierad, generell symboltolkning för flera språk kräver separat arbete. |
| Importer och beroenden | `execution.ts importSpecifiers/resolveImport/importsOf/readSet` och `integrationCheck` används för befintligt kod- och beroendeflöde. | Återanvänd stödda importrelationer och befintliga relativa paths. Täck stödgränser, exempelvis okända språk och dynamiska importer, i provfallen. |
| Filfingeravtryck | `workspaceFileStamp`, `fileVersion/fileVersions` och `graph.ts fingerprint`. Det sistnämnda använder HEAD, storlek och mtime för grafens färskhet. | Använd metadata för kandidatfiltrering och SHA för versionsbunden sanning. Validera vid innehållsläsning. En metadatafingerprint ersätter ingen säkerhetskontroll. |
| Kodindexering och Graphify | `graph.ts cliGraph/codeFiles/parseQuery/graphExcerpts` återanvänder befintlig graf och kan uppdatera en föråldrad graf. `TeamRun.useGraph` kopplar den till uppgiften. | Behandla Graphify som valfri källa. Filtrera grafträffar mot samma scope som ordinarie sökning. Börja med lokal sökning utan nytt persistent index eller krav på att en graf finns. |
| Kontext och resursreferenser | `context-request.ts resolveNeed`, `VirtualResources`, `ContextMemo` och befintlig versionskontroll. | Återanvänd den avgränsade kontextvägen för versionerade träffar och läs valda utdrag först vid begäran. Mät sök-IO och omskickad kontext separat. |

**Go för fortsatt lokal utveckling efter godkännande. No-Go för produktionsanvändning och delad exponering.** Första fas 3-förslaget är avgränsad, behörighetsfiltrerad lokal fil- och textsökning med återanvändning av importanalys, begränsade radutdrag och oförändrat Reviewer-underlag. Symbolindex, avancerad caching och delade resurser kräver ytterligare underlag. Kör kvarvarande länk- och plattformstest innan produktionsgodkännande och säkra en verklig modellbaslinje före jämförelser av tokenbesparing. Fas 3 har inte påbörjats.
