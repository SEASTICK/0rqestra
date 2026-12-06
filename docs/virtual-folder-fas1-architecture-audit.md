# Fas 1 – Architecture Audit för Virtual Folder Structure

Granskad 6 december 2026 i den lokala checkouten `merge-c053ead` för `SEASTICK/0rqestra`. Före granskningen visade `git status --short --branch` en ren `main` mot den lokala spårningsreferensen `origin/main`. HEAD var `3198afd6b3443574b2790941bbbd11fa916d7ed8`. Källgranskningen gäller denna revision.

## 1. MCPFS Architecture Research

MCPFS projicerar MCP-kataloger som virtuella mappar. Resurser, skills och verktyg har egna vyer per server. Aggregerade vyer kvalificerar krockande namn med servernamn, och reserverade mappnamn hanteras separat. Katalogen hämtas och pagineras vid montering. Lokala sökningar läser katalogens namn och beskrivningar. En konkret resurs från en URI-mall kan anges separat. Innehåll läses vid öppning. Skills upptäcks via extensionens manifest och resurslistor, med verifiering av annonserad storlek och digest. Verktygens metadata kan inspekteras separat från själva anropet. [MCPFS – Files and names](https://github.com/openai/mcpfs#files-and-names)

Den ursprungliga URI:n, MIME-typ och vissa schemas lagras som metadata i projektionen. Innehållscachen är begränsad per server och använder TTL, resursnotiser där de stöds och tömning efter verktygsanrop. En öppnad fil behåller sin snapshot. Namn och verktygsscheman uppdateras genom ommontering. Långsam discovery kan blockera monteringen, och katalogen har gemensamma storleksgränser. En klient som får köra verktyg kan agera med serveranslutningens credentials. Timeout ger ingen garanti om utfallet av en extern skrivning. [MCPFS – Mount cache](https://github.com/openai/mcpfs#mount-cache) · [MCPFS – Invocation ABI](https://github.com/openai/mcpfs#invocation-abi)

0rqestra kan återanvända principerna om källkvalificerade referenser, discovery av metadata och innehåll vid behov i Electron-main. Virtual Folder Structure kan presentera samma referens i flera vyer. Kvalificera identiteten redan vid skapandet så att ett nytt namndubblettfall lämnar gamla länkar giltiga. Behåll upptäckt och anrop som separata operationer. MCPFS:s Linux-montering och exekverbara verktygsfiler ligger utanför fas 2.

## 2. Single Source of Truth

| Resurs | Befintlig auktoritet och möjlig referens |
|---|---|
| Projektfiler | Filsystemet i `projectWorkspace` för agentleveranser. Den länkade Git-checkouten har sina egna filer. Projektlänken är inget byte av arbetsrot för `TeamService`. |
| Projektidentitet | Rendererprojektets lagrade `id` för det lokala projektet. För Teams gäller Supabase-projektets ID i kombination med server och konto vid resolution. `RepoIdentity.key` matchar GitHub-remoten. |
| Arbetsytor | `team/workspace.ts` härleder den lokala roten från projekt-ID. `teams/local-store.ts` håller den kontobundna checkout-länken. |
| Filversioner | Arbetskopian är aktuell källa. Git ger committad revision och blob i Git-checkouten. `team/history.ts` lagrar begränsade återställningsbilder före körningar och saknar generell versionshistorik för arbetskopian. |
| Filreservationer | Supabase-reservations-RPC och migrationsregler, konsumerade av `ReservationCoordinator`. Lokala vyer återger serverläget. Skrivskyddet har egen kontroll i körningen. |
| Agentbehörigheter | Projektgraf och godkänd plan uttrycker tilldelning och scope. Main validerar team och plan. `readableFiles`, handoff, leveransvalidering och skrivguard har olika ansvar. Leverantörens runtime har egna restriktioner. |
| Skills | Ingen gemensam 0rqestra-katalog i den granskade körvägen. Eventuella leverantörsspecifika skills kräver en källa som redan äger identitet och åtkomst. |
| Connectors | Ingen gemensam katalog för agentconnectors. Befintliga provideradaptrar och Teams-konfiguration äger respektive integration. Providerkonton och Supabase-sessioner har egna autentiseringsvägar. |
| Uppgifter | Godkänd `Plan.tasks` i körningen, med plan och körhändelser återgivna i lokala projektmeddelanden. Kvalificera uppgifts-ID med run-ID vid referens. |
| Projektbeslut | Godkända `plan.rules`, handoff-beslut och avgränsade beslut i tidigare `ReturnBrief`. Ingen separat beständig beslutslogg verifierad. Markera ursprung och skillnad på plan och agentuppgift. |
| Gemensamma kontrakt | Projektfiler och planregler där kontraktet uttryckligen finns. Handoff refererar till fil eller resultat. För appens TypeScript-typer är `packages/contracts` källan. |
| Projektminne | Projektmeddelanden i rendererns `localStorage`, körningens handoffs och briefs samt Teams work briefs och aktivitet för delad historik. Ingen samlad auktoritativ minnesdatabas. |
| Agentstatus | `TeamRun` och dess events för aktiv uppgift, renderer för återgiven historik. Teams presence gäller användare och sessioner. Providerstatus gäller anslutning och tillgänglighet. |
| Verifieringsresultat | Runnerns leverans- och syntaxkontroller, reviewutfall och `ReturnBrief.verified` med proveniens. Körkort och delade sammanfattningar visar resultatet. |

Källor: [App](../apps/desktop/src/ui/App.jsx) · [TeamService](../apps/desktop/src/main/team/team-service.ts) · [Workspace](../apps/desktop/src/main/team/workspace.ts) · [Historik](../apps/desktop/src/main/team/history.ts) · [Teams](../apps/desktop/src/main/teams/teams-ipc.ts) · [Lokal Teams-lagring](../apps/desktop/src/main/teams/local-store.ts) · [Reservationer](../apps/desktop/src/main/teams/reservations.ts) · [Runner](../apps/desktop/src/main/team/runner.ts) · [Kontrakt](../packages/contracts/src/index.ts)

## 3. Resource Identity & Namespace

- Lokala projekt- och agent-ID:n kommer från den lagrade projektgrafen. De håller över omstart i samma profil så länge projektet och grafen finns kvar. Inget synkavtal för dem mellan datorer verifierades. Agentnamn och roller är presentation respektive tilldelning. Task-ID är planlokalt. Ett fynd som `task.f1` behöver också run-scope. Tidsbegränsad kördata kan saknas efter omstart.
- Delad projektidentitet använder Teams server och projekt-ID. `RepoIdentity.key` normaliserar GitHub SSH och HTTPS till samma repo, men en ny remote eller ett omdöpt repo kräver ny länkverifiering. Absoluta lokala checkout-sökvägar går via `LinkStore` och kan skilja mellan datorer. Två arbetsytor kan ha samma Git-repo och samma relativa namn men olika innehåll. Behåll skilda locatorer för appens workspace och en verifierad checkout. Övriga checkouts saknar etablerade identiteter och ingår först när en befintlig källa kan identifiera dem entydigt.
- Behåll planens relativa sökväg med `/` i referensen. Hämta fysisk rot i main. Använd filens faktiska stavning och särskilj matchningsregeln för policy från filidentiteten. Viss befintlig matchning använder gemener. På en skiftlägeskänslig volym kan två filer då dela policynyckel och ska flaggas som tvetydiga. Testa Windows-enheter, UNC, reserverade komponenter, skiftläge och Unicode-normalisering på både Windows och macOS.
- Referera till objektet med projekt, källa, arbetsyta, typ och källans egen nyckel. Version är ett separat villkor. Vid ändring kan aktuella länkar lösa om, medan en versionsbunden referens ska ge föråldrat resultat om den inte kan leverera rätt revision. Använd Git-objekt för committade versioner och innehållsdigest för explicita versionskrav på arbetskopian. Ändring och borttagning ska kunna skiljas åt. En flytt gör en sökvägsreferens ogiltig tills källan kan ge en verifierad ny locator.
- För skills och connectors används källans dokumenterade ID när en behörig katalog finns. Tilldelade namn och URI:er från olika källor kan krocka. Tolka därför displaynamn inom sin projektion och låt identiteten behålla källans kvalificering.

Källor: [Repoidentitet](../apps/desktop/src/main/teams/repo-identity.ts) · [Plan och sökvägar](../apps/desktop/src/main/team/plan.ts) · [Context request](../apps/desktop/src/main/team/context-request.ts)

## 4. Lazy Loading & Context Efficiency

| Tidpunkt | Lokal läsning och återanvändning | Överföring till modellen |
|---|---|---|
| Appstart | Registrerar IPC och adaptrar. Renderer hämtar lagrade projekt, grafer och meddelanden som en samling. Konto- och providerstatus samt Teams lokala status och uppdatering hanteras via egna vägar. | Ingen projektprompt utlöses av själva läsningen. |
| Projektval och preview | Valet använder redan laddad projektdata. Produktlistning och preview läser berörda workspace-filer när de begärs. | Ett projektval skickar ingen katalog till modellen. |
| Managerfråga | Historik och team formas från rendererns tillstånd. TeamNow hämtas för relevant kontext. | `buildPrompt` lägger till appinstruktioner och en avgränsad historik, högst 20 turer och 24 000 historiktecken. Planformat används vid arbetsavsikt eller ny planpassage. |
| Planner och start | `TeamService.plan` listar workspace-namn till Planner. `prepare` validerar godkänd plan och kontrollerar att nödvändiga projektreferenser finns. | Planner får brief, team och filnamn. Körvalideringen är lokal. |
| Specialist startar | `resolveHandoff` läser valda referenser. Öppen direktuppgift listar och samlar arbetsytans tillgängliga filer inom kontextbudgeten. Inläsning kan läsa hela en fil före teckentrunkering. | Rå uppgiftsprompt med roll, uppgiftskrav och tillåten kontext. Inga Manager-transkript via runnern. |
| Beroenden och mer kontext | Runnern återanvänder leveranser och briefs i minnet. `resolveNeed` svarar från godkänt scope eller routar en begränsad följdfråga. Högst två kontextrundor per uppgift. | Relevanta fynd och filinnehåll från handoff eller begäran serialiseras till nästa anrop. En routed fråga kan kosta ett extra anrop. |
| Reviewer och omförsök | Runnern återanvänder handoff, brief och leveransens före/efter-data. | Reviewer får kriterier, diff eller helfil, appkontroller och källkontext inom 6 000 tecken. Worker-omförsök får prompten igen med problem och föregående leverans. Delat lokalt innehåll kan alltså skickas flera gånger. |

I denna väg finns körningslokala snapshots, men ingen verifierad generell innehållscache som följer ändringar av arbetsfiler och agentbehörighet. Behörigheten för stämplade referenser behöver kontrolleras vid varje resolution och igen inför överföring. Invalidera vid planbyte, länkbyte, återkallad åtkomst och ändrad filversion. Information som redan skickats kan ha behandlats av leverantören.

Börja med att undvika dubbla referenser inom ett anrop, begränsa läsning före allokering och flytta bred kontext från öppna uppgifter till auktoriserade urval där ett jämförbart scenario kan verifieras. Behåll initialt Reviewerns källunderlag och nuvarande kontroller. Mät både godkända leveranser och kostnaden för följdfrågor vid ändrade urval.

Källor: [Main](../apps/desktop/src/main/main.ts) · [App](../apps/desktop/src/ui/App.jsx) · [Planner](../apps/desktop/src/main/team/team-service.ts) · [Runner](../apps/desktop/src/main/team/runner.ts) · [Prompter](../apps/desktop/src/main/team/prompts.ts) · [Historik och promptbygge](../apps/desktop/src/main/providers/history.ts)

## 5. Provider-Specific Overhead

| Kostnadspost | Vad 0rqestra kan påverka |
|---|---|
| 0rqestras system- och rollinstruktioner | Redigera promptmallar och när planformatet inkluderas. Specialistprompt skickas som rå text. |
| Leverantörens systemprompter | Leverantören bestämmer innehåll och overhead. Befintliga totalsiffror isolerar den inte. |
| Projektkontext och filläsning | Styr vilka namn, utdrag, diffar eller hela filer som skickas. Lokal IO och prompttecken kan mätas separat. |
| Skill-instruktioner och verktygsscheman | Appen har ingen verifierad skill-discovery i körvägen. Claude-adaptern stänger av verktyg, MCP och subagenter via sina startinställningar. Codex har ephemeral tråd, read-only och approval never. Konfigurationen bevisar inget generellt bortfall av leverantörens egna schemas eller discovery. |
| Tidigare konversationer | Managerprompten återsänder avgränsad historik. Runnern skickar tom historik och bygger aktuell prompt. Claude stänger av sessionspersistens. |
| Cachelagrade tokens | Normalisera providerusage via `providers/usage.ts`. Cachade inputtoken ingår i normaliserad input. Leverantören styr cacheträff och villkor. |
| Kontextförfrågningar och upprepade anrop | Handoff och rena lokala uppslag kan undvika anrop. Reviewer, retries, routed följdfrågor och Manager-omfrågning räknas var för sig. Antal underliggande modellanrop kan avvika från antalet adapteranrop. Saknad usage ger partiella totalsiffror. |

Den historiska Manager-mätningen den 20 november 2026 visade att reviewer utan tillräcklig källtext kunde fastna och slå i tidsgränsen. Detta motiverar att bevara källunderlaget vid jämförelser. Historiska Codex-proben den 16 november rapporterade 13 719 inputtoken och 5 outputtoken för en enkel OK-tur, samt cirka 29 000 inputtoken för scenariot med begärt skrivkommando. Den proben isolerar varken leverantörens overhead eller effekten av handoff och matchar inget fas 2-scenario. Ingen jämförbar numerisk Manager-baslinje hittades i denna checkout. Inga nya provideranrop gjordes i granskningen. Vid framtida jämförelse håll adapter, modell, effort, uppgift, granskningskrav och cacheförutsättningar fasta, och redovisa lokala läsningar, utsända tecken, rapporterade tokens och antal anrop per roll. [Managerhistorik](backend-plan.md) · [Historiska providerresultat](provider-runtime-results.md) · [Usage ledger](../apps/desktop/src/main/team/usage-ledger.ts) · [Codex](../apps/desktop/src/main/providers/codex.ts) · [Claude Code](../apps/desktop/src/main/providers/claude-code.ts)

## 6. Security & Permission Boundaries

| Risk | Villkor för virtuell exponering |
|---|---|
| Obehöriga referenser och sökresultat | Härled projekt, arbetsyta, körning, uppgift och roll i main från verifierad kontext. Återanvänd planens tillåtna referenser, beroenden och `readableFiles`. Filtrera före sökning, paginering, antal och metadata. Använd samma behörighetsbeslut vid innehållsläsning. |
| Traversal, symlänkar och junctions | Återanvänd `safeRelativePath` och `inside` i befintlig arbetsyta. De gör segment-, rot- och länkvalidering. Ny läsare behöver även verifiera fysisk containment för betrodd rot och avvisa länkar enligt samma policy, inklusive kontroll av byte av länk mellan kontroll och öppning. Kör plattformstester för den valda läsmekanismen. |
| Läckage av metadata | Filnamn, URI, sökantal, mtime och fel kan avslöja privata resurser. Exponera godkända fält efter kontroll, dölj absoluta sökvägar och redovisa otillgängliga resurser utan att avslöja deras privata metadata. Nuvarande Planner får en bred workspace-fillista och behöver en uttrycklig orkestreringspolicy. |
| Föråldrad behörighet och isolering | Återverifiera konto, projektlänk, körning och uppgifts-scope vid användning. Återanvänd Teams medlemskapsregler och RLS för delad data. Filreservationer skyddar befintliga skrivflöden och ger ingen läsrätt. Kräv uttrycklig projektbehörighet även när två projekt delar repoidentitet. |
| Privata skills, connectors och credentials | Exponera först när källan kan avgöra åtkomst för aktuell identitet. Låt SessionStore, Electron safeStorage och providerklienter hantera autentisering. Håll token, privata konfigurationsvärden och lokala credentialpaths utanför katalogen. |
| Prompt injection | Behandla filinnehåll, beskrivningar och externa svar som data med källproveniens, avgränsade i prompten. Behörighet och beslut om bieffekter ligger i appens körvägar. Innehåll får aldrig omtolka roller, skapa behörighet eller automatiskt eskalera till nästa verktyg. |
| Externa bieffekter och Managergräns | Metadataupptäckt och läsning får inte trigga verktyg. Manager får arbetsstatus och godkänd samordningsmetadata. Specialistinnehåll routas via planen till rätt uppgift. Behåll nuvarande exekveringsgränser. Lägg externa verktygsanrop utanför fas 2:s första slice. |

Källor: [IPC och behörighetsgräns](../apps/desktop/src/main/team/team-ipc.ts) · [Sökvägskontroller](../apps/desktop/src/main/team/workspace.ts) · [Teams-migrationer](../supabase/migrations/) · [Context request](../apps/desktop/src/main/team/context-request.ts)

### Deterministisk verifiering

Det befintliga `npm test` rapporterade 477 godkända och fyra misslyckade av 481 tester både i sandlådan och vid omkörning utanför den. De fyra stoppen inträffade vid `fs.symlinkSync` med `EPERM` före assertionerna i `history.test.ts`, `team.test.ts` och `products.test.ts`. Därmed är länkskyddet granskat i källan och fortfarande öppet för runtime-verifiering i en miljö som kan skapa testlänkar. Ingen macOS-, liveprovider- eller produktionsverifiering gjordes.

## 7. Phase 2 Architecture Proposal

Placera en intern TypeScript-modul `VirtualResourceRegistry` under `apps/desktop/src/main/team/` nära `TeamService`, `handoff` och `context-request`. Bygg katalogvyn vid behov från aktuell validerad plan och befintlig arbetsyta. Registry är i första steget en resolver för två operationer, lista godkända beskrivningar och läsa en godkänd referens. Börja med lokala uppgiftsfiler och projektfilsreferenser. Lägg till fynd eller delad metadata först när deras livslängd och ägarskap kan uttryckas av befintliga källor.

| Åtgärd | Komponenter |
|---|---|
| Återanvänd | Befintliga projekt- och agent-ID:n, `Plan`, `ReturnBrief`, TeamRun-händelser, workspace-härledning, provideradaptrar, autentisering, checkout-länkning och reservationsflöde. Behåll leverans-, syntax- och reviewkontroller. |
| Anpassa | För in samma verifierade kontext från `TeamService` i handoff och context requests. Konsolidera tillåtna filreferenser kring befintlig planpolicy. Använd en säker läsoperation som tillämpar storleksgräns före läsning och kontrollerar identitet och version. |
| Lägg till | Ett internt referenstypkontrakt, en resolver med lokal filkälla och ett begränsat metadataresultat. Lägg till projektbunden IPC endast om en faktisk rendererfunktion behöver den. |

En virtuell sökväg kan visas som `/workspace/files/<relativ-sökväg>`. Resolvern använder en strukturerad referens med `projectId`, källa, arbetsyta, resurstyp, källnyckel och eventuell revision. Bind referensen till aktuell behörighetskontext vid varje användning. Validera sökvägens segment efter en entydig avkodning, mappa till den betrodda workspace-roten och inhämta bytes direkt från filkällan. Katalogen lagrar inga filkopior eller nya permanenta index. Börja med direktläsning, och återanvänd befintlig körningsdata inom dess livstid. En cache kan övervägas vid uppmätt behov med avgränsning per kontext och version.

Behåll legacy handoff och nuvarande relativa filnamn som indata. Resolvern kan översätta dem inom det projekt och scope som redan fastställts av körningen. En äldre projektprofil ska kunna öppnas och köras utan migrering. Den länkade Git-checkouten ska fortsätta fungera via befintlig Teams-väg. Beroendena är en betrodd arbetsrot, verifierbar plan och kompatibla filkontroller. De största riskerna är förväxling av workspaces, bredare metadataåtkomst, föråldrad behörighet och tappat verifieringsunderlag.

### Acceptanskriterier för fas 2

1. Ett äldre projekt med och utan explicit handoff kan köras genom ordinarie flöde. Referenser löser från befintlig arbetsyta och plan utan migrering, nya persistenta register eller tjänster.
2. Likadana namn från olika källor och workspaces ger entydiga referenser. Casekollisioner dokumenteras och testas på tillämpliga filsystem. Flytt, borttagning och föråldrad version ger definierade resultat.
3. Listning, sökning, metadata och läsning respekterar aktuellt projekt och uppgift. En behörighetsändring mellan listning och läsning tar verkan. Tester täcker traversal, länkar, junctions och kontobyte på tillämpliga plattformar.
4. Manager kan upptäcka tillåten samordningsmetadata. Filinnehåll för specialistarbete kräver godkänd uppgiftskontext. Listning och läsning orsakar inga externa verktygsanrop.
5. Kataloglistning läser ingen filtext. Innehåll hämtas först när det behövs och inom budget. Deterministiska jämförelser redovisar lokala läsningar, prompttecken och anrop. Reviewer har underlag och verifieringsutfall för samma fall som före ändringen.
6. Windows- och macOS-tester klargör kompatibilitet och länkskydd. Den nya vägen använder befintlig lokal lagring och existerande behörighetsflöden, utan nya driftskostnader eller AI-lager.

# Slutkontroll före fas 2 – 6 december 2026

**Revisionsrättelse.** Avsnitt 1–7 ovan är den ursprungliga granskningen av `merge-c053ead` på `main` vid `3198afd`. Samma GitHub-repo, `SEASTICK/0rqestra`, finns i `C:/Users/Min Dator/OneDrive/Dokument/GitHub/0rqestra` på `universal-workspace-fas-4-6` vid `acde333ea646c9e9b07c98fb1742e74f135b0608`. Den är 201 commits före den första revisionen och hade det ospårade paketet `live-server-fas8.tar.gz` vid kontrollen. Den nyare grenen ligger till grund för slutsatserna nedan. Rapporten och checklistan ligger kvar i den checkout där de skapades. Källvägar i denna slutkontroll som gäller nya funktioner avser den nyare checkouten. De två grenarnas beteenden och testresultat redovisas per revision.

## 1. Token- och prestandabaslinje

**Tidigare körning, 4 december.** Se `docs/manager-fas1-granskning.md` §4.3 och dess reproduktionsavsnitt i den nyare checkouten. Mätningen använde appens `ChatService` och `TeamRun`, Claude Code 2.1.327 och Codex CLI 0.170.0. Fall B gällde en liten formulärfix i `index.html`. Fall C gällde en syntetisk träningslogg med tre uppgifter. Repo och commit för två fasta benchmarkfixtures är ej belagda. Mätskriptet låg i sessionens scratchpad och checkades aldrig in.

| Fall och roll | Modell | Adapteranrop | Input, varav cachat | Output |
|---|---|---:|---:|---:|
| B Manager | Claude Sonnet 5.5 | 1 | 6 789 / 649 | 859 |
| B Developer (Builder) | Claude Opus 5.5 | 1 | 3 787 / 649 | 761 |
| B Code Reviewer | Codex GPT-6.2 Sol | 1 | 20 097 / 15 232 | 128 |
| C Manager | Claude Sonnet 5.5 | 1 | 6 824 / 1 635 | 3 178 |
| C Sidbyggare | Claude Opus 5.5 | 1 | 3 945 / 1 711 | 4 160 |
| C Logikbyggare | Codex GPT-6.2 Sol | 1 | 20 217 / 15 232 | 2 188 |
| C Testare | Codex GPT-6.2 Sol | 1 | 22 090 / 15 232 | 1 758 |
| C Code Reviewer | Codex GPT-6.2 Sol | 1 | 22 567 / 15 232 | 263 |
| C Security Reviewer | Claude Opus 5.5 | 1 | 7 112 / 1 711 | 1 253 |

Källan avser `completed.usage` och inspelade adapteranrop. Fall B godkändes första gången. Testuppgiften i C blev `unverified`. Det finns ingen fullständig uppdelning av B och C per uppgiftstid, kontextförfrågan, logisk filläsning, upprepade läsningar av samma version, omskickade bytes eller tokens, CPU/minne eller kontrollerat kallt/varmt cacheläge. Antal underliggande modellturer är okänt. Historisk Manager-granskning på `0db9f3d` mätte dessutom fyra kontroll- och statusanrop i syntetisk projektstatus. Codex default gav 19 159 input/5 output på 5,3 s för kontrollen och 19 818/24 på 4,1 s för status, båda med 15 232 cachelästa inputtoken. Exakt Codex-modell sparades inte. Det är ett overheadprov utan Developer och Reviewer.

**Tidigare fas 7.1.** `docs/manager-fas7-1-reviewer-optimization-performance.md` §4 redovisar A/B för granskning med riktiga modeller. Totalt token i den redovisade jämförelsen för fullt → kompakt var 336 559 → 381 291 med Claude Haiku och 237 753 → 430 860 med Codex. Anropen ökade 45 → 64 respektive 15 → 29 och kontextförfrågningarna 0 → 23 respektive 0 → 18. Kompakt gav tre omstridda Claude-larm på korrekt kod. En separat fönsterkörning med fyra parallella uppgifter tog ungefär 30 s. Det är total tid för det fallet, ingen uppdelning av B/C. Rapporterad minskning av Codex fast kontext på cirka 31 % hör till en separat provideroptimering.

**Fas 9.** En nära återupprepning av de beskrivna fallen är möjlig. Exakt reproduktion är öppen tills samma fixture och revision eller innehållsdigest, ursprunglig prompt och plan, modell/CLI/effort, operativsystem, parallellitet och cacheförutsättningar är fixerade. Spara ett litet och ett större fall inklusive gemensamt granskningsunderlag. Appens `UsageLedger`, `workSections` och `reviewSections` är startpunkter. Komplettera med tillfällig mätning vid läsning och promptsändning per roll, filversion och byteantal, samt väggtid per uppgift. Kör ny baslinje före promptändring och återanvänd samma fixture i fas 9. Ingen ny providerkörning gjordes i slutkontrollen.

## 2. Befintlig funktionalitet på acde333

| Del | Finns i körvägen | Återanvänd direkt | Anpassa eller bygg | Utgår som nybyggnad |
|---|---|---|---|---|
| Universal Workspace | Lokal, checkout och fjärr-/hanterad arbetsyta. `workspace/index.ts Workspaces`, `registry.ts WorkspaceRegistry`, `resolver.ts WorkspaceResolver.resolve(projectId, purpose)`. | Registry, ändamålsstyrd root, remote/mirror och befintlig synk. | Adapter för virtuella metadata och referenser. | Ny generell workspace-katalog, root-resolver och separat synk. |
| Access och sökning | `access/access-service.ts AccessService.read/search`, `ComputerGate`, workspace-IPC och befintliga path/synkregler. | Befintlig grant- och pathpolicy. | Ett behörighetsfiltrerat virtuellt listresultat samt projektion av godkända träffar. | Ny fristående behörighetsmotor eller sökindex för första leveransen. |
| Graphify | `team/graph.ts`, runnerns `graphNotes` och `graphInstructions`. Befintlig graf kan användas, första grafbygget är explicit. | Kodkartans befintliga integration. | Eventuell virtuell grafreferens senare. | Ny automatisk Graphify-indexering i fas 2. |
| Plan, uppgifter och granskning | `TeamRun`, `resolveHandoff`, `resolveNeed`, `reviewPrompt`, `UsageLedger`; senare granskning med kö och kompetensval. | Planvalidering, tilldelning, rapportering och kontroller. | Knyt filreferenser till samma godkända scope och version. | Ett parallellt uppgiftsregister, ny reviewmotor och ny generell telemetrilagring. |
| Skills, plugins och connectors | Skills hanteras i `main/capabilities/skill-store.ts SkillStore` och `capabilities/registry.ts skillsFor/loadSkill` och används av `TeamRun`. Providerkonfigurationen styr verktygsåtkomst. | Befintlig skillauth och tilldelning där en identitet redan finns. | Senare read-only projektion av godkänd metadata. En gemensam connector-discovery är ej fastställd. | Ny separat skills-katalog för fas 2. |
| Multiplayer | `teams/live-sync.ts LiveSyncClient`, `teams-ipc.ts`, `TeamBridge.jsx`, `teams/multiplayer/bridge*.ts` och Supabase RPC/RLS. | Befintliga snapshots, event, medlemskap och reservationer. | En projektion kan senare återge godkänd status med versions- och färskhetsinformation. | Ny transport, driftmiljö och live-eventdatabas. |

I Virtual Folder-roadmapen innebär det att fas 2 återanvänder workspace-stöd och rotresolution, fas 3 återanvänder sökning och Graphify-koppling, fas 4 återanvänder behörighetsgrunden, fas 5 återanvänder skill-lagring och tilldelning, och fas 7 återanvänder multiplayertransport, reservationer och reconnect. Fas 3:s symbolindexering och ranking, fulla rollanpassade virtuella vyer, gemensam connector/MCP-discovery, versionsbundet projektminne och Workspace Explorer återstår enligt respektive fas. Befintliga tjänster täcker delarna i tabellen och ersätter behovet att bygga motsvarande infrastruktur igen. Den här granskningen låser inga beslut om senare användarfunktioner.

## 3. Developer och Reviewer

**Kod.** `resolveHandoff` läser och deduplicerar bilagor inom ett uppdrag. Runnern återanvänder de laddade bilagorna för review. `reviewPrompt` skickar överlappande kriterier, referenser och källunderlag och lägger till ändringen, verifieringsresultat och författarens påståenden. Reviewerns payload kan därför innehålla samma bytes som Developerns, även när dess byggande saknar en andra diskläsning. `readFiles` kan dessutom anropas igen för utgångsversionen inför diff och för en separat kontextbegäran. Över olika uppgifter kan samma källa läsas och skickas på nytt. `workSections/reviewSections` uppskattar sektionernas tecken. Inget uppmätt överlapp i bytes eller token per filversion återfanns för B/C. Den äldre grenen har en särskild 6 000-teckensregel för källpaketet. Fas 7.1 behöll det fulla underlaget efter A/B.

Oberoende review behöver självständigt bedömbart underlag, aktuell diff eller helfil, relevanta krav och bevis samt tydlig skillnad mellan kontroller och författarens egna påståenden. Behåll därför källmaterialet för båda roller när fallet kräver det. Dubbel listning, likadana bilagor inom en enskild prompt och omläsningar av samma verifierade version är möjliga att minska. Skilj den lokala snapshotens livstid från leverantörens promptcache. Handoff-cachen följer task/körning, skrivning uppdaterar arbetskopian och review binds till senaste leverans. Tidigare reviewresultat kan bli föråldrade vid integrationsändring. Leverantörens cacheträff är en rapporterad observation. För den virtuella vägen behövs omkontroll vid återkallad grant, ändrad länk, filversion, uppgift eller plan. Börja med återanvändning av redan lästa bytes inom samma auktoriserade körning, käll- och versionsdeduplicering i en prompt samt lokal metadataresolution. Ändra mängden Reviewer-underlag först efter jämförbart A/B-test med mätning av larm, verifieringsutfall, följdanrop och totaltoken. En referens som modellen saknar behörighet eller verktyg att läsa ersätter inget granskningsbevis.

## 4. Tester och grenavvikelse

- **Faktisk körning på 3198afd:** full `npm test` enligt den revisionens Vitest-konfiguration, 45 filer, 477 godkända och 4 underkända av 481. Samma resultat utanför sandlådan. SQL, live tvåkontostest och manuell UI-verifiering ingick inte i Vitest-körningen.
- **Faktisk körning på acde333 i slutkontrollen:** full `npm test`, 151 filer och 1 565 tester. 1 528 passerade, 12 underkändes och 25 hoppades över. Elva underkändes vid skapande av symlänk, och ett i `providers/text-cli.test.ts` vid borttagning av dess temporära katalog. Samtliga gav Windows EPERM. Felgruppen stämmer med fas 8:s rapporterade baslinje. Det historiskt instabila Live Work-testet föll inte denna gång. Ingen ny regression identifierades i denna körning.
- **Historiska rapporter på nyare kod:** fas 7.1 rapporterade 1 433 godkända, 12 underkända och 19 överhoppade. Fas 8 rapporterade 1 486–1 487 godkända, 12–13 underkända och 25 överhoppade av 1 524. Det extra felet var det tidskänsliga e2e-test som fas 8-rapporten beskriver. Git-diffen mellan revisionerna visar 122 tillagda och 28 ändrade paths som matchar `*test*`. Nyare Vitest-konfiguration inkluderar även `supabase/functions/**/*.test.ts`. Det visar en skillnad i kod och testomfattning. Rapporterade counts kan inte användas som regressionstest av 3198afd. Lokal historik visar även att tre äldre demotestfiler togs bort i `71b7a82` före båda jämförda revisionerna.
- **Närvaro:** den äldre checkouten har handoff-steg 1–3 och tidigare Teams, men saknar dagens Manager-fas 1–8-rapporter och fas 5–8-implementation. De finns på `acde333`, bland annat `9422f86` och `0cd31f6`. Fas 8:s end-to-end-verifiering har kvarstående punkter. Inget nytt produktfel fastställdes genom den äldre testkörningen.
- **Fyra EPERM från 3198afd:** `team/history.test.ts` – *refuses runs it knows nothing about, bad ids, and paths through links* (länkfixture blockerar testet av snapshot/undo); `team/team.test.ts` – *never writes through a symbolic link* (skrivskydd); `preview/products.test.ts` – *skips links* (produktdiscovery) och *refuses files reached through a link* (previewläsning via fil- eller kataloglänk). Windows stoppade själva skapandet av symlänkar. De fyra säkerhetsassertionerna är fortfarande öppna i runtime och räknas inte som pass.

## 5. Reviderat förslag för Electron-main på acde333

Föreslagen fil `apps/desktop/src/main/workspace/virtual-resources.ts` med interna typer och funktionerna `listResources(context, namespace)` och `readResource(context, ref, limits)`. Anpassa befintliga anropsställen i handoff/runner och vid behov context-request. Lägg IPC först när UI behöver en katalog. Ingen separat adapterfil krävs för en enda filkälla.

1. Skapa requester-kontext i main från verifierat konto, projekt, uppgift, roll, grants och körning. Bestäm tillåten typ och operation. Renderer- eller modellreferenser anger bara vad som efterfrågas.
2. En referens innehåller projekt-ID, namespace, arbetsyteidentitet eller befintligt locator-ID, normaliserad relativ väg och valfri version. En virtuell displayväg är ett alias. Låt `Workspaces.registry` och `WorkspaceResolver.resolve` återlösa rätt arbetsyta och ändamål, och kräv att resultatet matchar referensens källa. Ett agentworkspace-ID får aldrig lösas med checkout som reservväg. Delad mirror, checkout och privat agentrot är olika läsmål.
3. Bygg metadata från källan vid begäran och filtrera redan före sökträff, antal och presentation. För innehåll, kontrollera plan/handoff-scope och använd `AccessService`/`ComputerGate` när beviljad datoråtkomst behövs. För lokal uppgiftsdata används befintliga workspace-kontroller med fysisk containment och länkskydd återverifierade för den nya vägen. Revalidera grant och version före läsning och inför sändning av ett tidigare hämtat resultat. Returnera avgränsat innehåll med proveniens eller typat fel för saknat, otillgängligt, tvetydigt eller föråldrat. Undvik att obehöriga svar bekräftar existens.
4. Projektets workspace-registry, fil/mirror, repo och Teams service fortsätter äga sina respektive data. Håll katalogen härledd, med eventuell kortlivad snapshot inom godkänd task och version. Undvik en permanent indexkopia. Ingen listing ska läsa filtext eller få externa bieffekter.
5. Koppla Manager enbart till tillåten status- och koordinationsmetadata. Ingen generell `readResource` i Manager-flödet. Bevara `ChatService.start/startDirect` med `coordinatorOnly` i teamläge och `TeamRun`-delegering. Solovägen behåller sitt befintliga kontrakt. Om en specialist redan behöver källan kan den deterministiskt infogas i det planerade anropet. Resolution, cacheträff och avslag sker i kod. Behåll nuvarande Reviewer-bevis initialt.
6. Första slice kan använda `/workspace/files` för auktoriserade befintliga uppgifts- och projektreferenser. Kompakt `/runs/.../tasks` är möjligt från befintlig lokal runstate om en vy behöver det. Separat projicering av länkad checkout, delad mirror, multiplayerhistorik, skills, privata connectors, verktyg och fjärrresurser väntar tills källa, behörighet och färskhet kan verifieras per namespace. Ingen exekvering hör till listning eller läsning.

## 6. Multiplayer

**Kod på acde333.** `TeamBridge.jsx` har en read-only vy för andra användares Managers och agenter. `teams-ipc.ts` kopplar `LiveSyncClient` till work-store via event och snapshot. Trädets version kommer via shared-tree RPC, liveagentstatus och aktivitetsfeed via Live Sync. Länken måste gälla samma shared project-ID med verifierat medlemskap. Presence, briefs, reservationer, filsynk och liveaktivitet är olika flöden. Lokala körloggar och privata konversationer ingår inte i live-work. Den gamla checkouten har tidigare Supabase-baserad Team Bridge med Managers, presence och briefs, utan den nyare specialistvyn.

**Tidigare verifiering.** `a32b77e` rapporterar två appsessioner mot live Supabase för Teams 1–5 och fix för medlemskap som tidigare krävde omstart. Fas 8-rapporten redovisar riktig lokal PostgreSQL och lokal Live Event Server, automatiserade scenarier och simulerade klienter. De senare produktionsanteckningarna i §20a ska läsas före den äldre sammanfattningstabellen. De dokumenterar att migrationer lades på befintligt Supabase, med readback av tabeller, RLS och rättigheter. Fixen `2d901f2` aktiverar Live Sync i byggd app via `liveUrl`. Rapporten lämnar droplet-uppdatering och testrelease öppna, med efterföljande tvådatorstest som separat kontroll. Ingen ny testning mot DigitalOcean eller Supabase gjordes här.

**Tvåkontosymptomet.** En konkret orsak i tidigare byggd app är åtgärdad i kod. Det finns ingen verifierad körning här som bekräftar att de två berörda installerade klienterna har rätt build, valt samma delade projekt, har korrekt workspace-länk och ser varandras träd och aktiviteter efter initial snapshot och reconnect. Därför är det konkreta supportfallet öppet. Låt första resolver-slicen bero på lokala källor. Senare delad projektion måste hantera osynkade snapshots, borttaget medlemskap, reservationer som går ut, versionskonflikter, samma konto på två datorer och ägarstyrd server där fas 8-rapporten lämnar reservationskontroll öppen.

## 7. Slutbedömning

Arkitekturgranskningen, inventeringen, identifierare, källor, laddning, providergränser, säkerhetsanalysen och minsta implementation är dokumenterade. Fas 1 är **delvis uppfylld** som acceptansgrind. En revisionsbunden och reproducerbar baslinje för virtuella resurser, runtime-täckning för länkskydd och verifiering av det rapporterade tvåkontosymptomet återstår. Största risken är att implementera mot den gamla checkouten och bygga om tjänster som redan finns. Därefter följer förväxling av workspace och checkout, stale grants och att en mindre Reviewer-prompt ger fler anrop. Lås därför målrevision i den nyare kodlinjen, frys baslinjefixturerna och stäng länktestluckan innan en ny läsväg införs. Tvåkontokontrollen blockerar delade namespaces. Rekommendationen är att invänta godkännande och stänga de lokala grindarna innan fas 2 påbörjas. Ingen funktionalitet har implementerats i slutkontrollen.

# Fas 1.1 – Baseline & Architecture Verification

## 1. Låst utvecklingsgrund

Lokal utvecklingscheckout är `C:/Users/Min Dator/OneDrive/Dokument/GitHub/0rqestra`, gren `universal-workspace-fas-4-6` vid `acde333ea646c9e9b07c98fb1742e74f135b0608`. `git ls-remote` och en separat kort fetch verifierade att samma gren på GitHub pekar på samma revision. Det enda ospårade objektet före arbetet var `live-server-fas8.tar.gz`. Manager-fas 1–8 och 7.1:s valda optimeringar finns på revisionen, inklusive `coordinatorOnly`, kompakt Manager-kontext, UsageLedger, Reviewer-köer och Codex optimering av oanvända funktioner. Fullt Reviewer-underlag är kvar. `WorkspaceRegistry`, `WorkspaceResolver`, `AccessService`, Team Bridge och Live Sync finns. Se slutkontrollens källhänvisningar och `docs/manager-fas7-1-reviewer-optimization-performance.md`.

Vid den senare remotejämförelsen pekade GitHubs `main` på `5686615e0ae2a577d2968c36600af6767695ed99`, med `acde333` som förfader. Det fanns nya ändringar för bland annat projektträdet, underagenter, modellstatus och separata Live Sync-miljöer för Dev och Commercial. Den lokala spårningsreferensen låg kvar på den gamla revisionen. Ingen checkout, merge eller produktionsändring gjordes. **Rekommenderad exakt grund för första lokala fas 2-slicen är `acde333ea646c9e9b07c98fb1742e74f135b0608`**, eftersom det är den granskade och testade arbetsgrenen. Ett byte till nyare main kräver först beslut om målgren och en upprepad kontroll av berörda kodvägar och baslinje där. Fas 1.1 ändrar inte orqestra-commercial.

## 2. Benchmark och mätbarhet

[Benchmarkdefinitionen](virtual-folder-benchmark-baseline.md) fryser en liten formuläruppgift och en större träningslogg med tre beroende leveranser. Den innehåller generator, exakta uppdrag, konfiguration, testkrav, återställning och mätpunkter. Generatorn kördes upprepat och gav samma digests. Node-testet på startläget gav det avsedda röda utfallet, A 1 av 1 och B 3 av 3 underkända funktionsassertioner. Detta är fixture-verifiering före ändring. Ingen ny Manager-, Developer- eller Reviewer-tokenmätning gjordes. Full workflow-replay med riktiga modeller återstår. Historiska tokenvärden är dokumenterade separat och kan jämföras först när scenario och förutsättningar matchar.

Kodläsningen visar två typer av möjlig dubblering. En diff för en kort ändrad fil kan åtföljas av samma ändrade rader i helfilen via `team/prompts.ts changesText`. Vid kontext och verifiering kan `readFiles` läsa texten och `fileVersions` läsa samma fil igen för SHA-256, bland annat runt `TeamRun`s versionskontroller och memo. `memo.take` kontrollerar åtkomstfingeravtryck och aktuell digest, så även ett logiskt cacheutfall kan innebära faktisk filläsning. En framtida optimering kan härleda hash och utdrag från en redan godkänd bytebild inom samma version, utan att slå ihop två kontroller som ska upptäcka en samtidig ändring. Reviewer ska behålla sitt källunderlag och sitt självständiga beslut. Historiska +13 % för Claude och +81 % för Codex gör att komprimering behöver kvalitets- och totalkostnadsmätning. Inga Reviewer-prompter, krav eller produktfunktioner ändrades.

## 3. Säkerhet och testutfall

**Ny faktisk Windows-körning på acde333.** `npm test -- apps/desktop/src/main/workspace apps/desktop/src/main/access apps/desktop/src/main/teams/live-sync.test.ts apps/live-server/src/live-sync.e2e.test.mjs apps/live-server/src/bridge.e2e.test.mjs apps/desktop/src/main/team/history.test.ts apps/desktop/src/main/team/team.test.ts apps/desktop/src/main/preview/products.test.ts` gav 153 passerade och 4 underkända av 157. Workspace-, access- och lokala live-sviter passerade. Detta ger lokal täckning för sökvägsvalidering, projekt-/grantgränser och läsning från godkänd arbetsyta inom de testade fallen. Samma fyra testfixturer i historik, skrivning, produktlistning och preview förblev underkända med `EPERM` före assertionerna. Windows säkerhetsinställningar ändrades inte. Ubuntu via WSL finns installerat. Det fanns ingen Linux-Node eller Docker körbar i den inventerade miljön. Det npm som hittades pekade på Windows-installationen. Säkerhetsverifieringen för symboliska länkar är därför ofullständig.

**De 25 överhoppade i den tidigare fulla körningen på samma revision.** Runtime-villkoren nedan finns i respektive Vitest-svit:

| Fil | Antal | Varför |
|---|---:|---|
| `apps/live-server/src/bench.e2e.test.ts` | 1 | Opt-in via `MP_BENCH`, för latency/reconnect/resursmätning. |
| `apps/desktop/src/main/tool-engine/isolation.test.ts` | 4 | Kräver native sandbox, och den testade Windows-miljön uppfyllde inte villkoret. |
| `apps/desktop/src/main/teams/multiplayer/multiplayer.pg.test.ts` | 5 | `PG_BIN` saknades. |
| `apps/desktop/src/main/teams/shared-tasks.pg.test.ts` | 7 | `PG_BIN` saknades. |
| `apps/desktop/src/main/teams/two-managers.pg.test.ts` | 8 | `PG_BIN` saknades. |

## 4. Multiplayer – faktisk kontroll och manuellt protokoll

**Ny driftkontroll.** En skrivskyddad HTTPS GET mot den befintliga Dev-liveadressen gav status 200 och `{"ok":true,"service":"0rqestra-live","protocol":1}`. Det bekräftar att hälsorouten svarade. Byggrevision, prenumerationer och tvåkontosynlighet går inte att fastställa därifrån. Ingen ny autentiserad Supabase-körning utfördes. Dokumentationen för Manager-fas 8 innehåller tidigare live-Supabase-schema- och RLS-kontroller. Den riktade testkörningen ovan verifierade lokala Live Sync- och Bridge-sviter, utan två riktiga konton på driftmiljön.

**Manuellt tvåkontoprotokoll i befintlig Dev-miljö.** Använd ett befintligt godkänt delat testprojekt och två redan inloggade Dev-klienter med separata profiler och konton. Använd inga privata eller produktionsrelaterade testdata. Versions- och kontrollerna nedan kräver de två klienternas medverkan.

1. Registrera version/build, endpoint, samma shared project-ID, två olika medlems-ID:n och länkad arbetsyta. Spara tidsstämplade vyer för båda. Om miljö eller medlemskap skiljer sig, avbryt och dokumentera skillnaden.
2. Öppna projektet på klient A, sedan på B. Bekräfta i båda riktningarna att Team Bridge visar rätt Manager, godkänt delat agentträd samt redan existerande status från initial snapshot. Kontrollera återöppning av projektet utan dubbel aktivitet. Registrera eventuella legacy/placeholder-markeringar.
3. Observera en redan planerad eller pågående godkänd körning, utan att starta betalda anrop för testet. Notera lokalt och fjärrvisat agent-ID, uppgift och statusövergång, samt tid mellan observationerna. Kontrollera att mottagaren bara ser avsedd metadata, och att privata chattar, prompttext, råa agentloggar, credentials och privata skills saknas. Om inget aktivt arbete finns, markera liveövergången som ej körd.
4. Bryt B:s nätverk lokalt. Observera markeringen för föråldrad status. Återanslut B efter att en godkänd statusövergång har observerats på A. Bekräfta att snapshot och efterföljande event konvergerar till A:s aktuella läge, utan dubbletter eller återkomst av färdig aktivitet som aktiv. Upprepa med A offline. Inga serverinställningar eller produktionsrader behöver ändras.
5. Dokumentera per påstående pass, fail eller ej kört, med version, projekt-ID maskerat i delad rapport, riktning, tid och kort belägg. Lämna det ursprungliga tvåkontosymptomet öppet tills båda riktningarna passerar.

## 5. Beslutspunkt före fas 2

**Lokal resolver – villkorat Go för avgränsningen, No-Go för att starta nu.** Fas 2:s första slice är en liten intern resolver i Electron-main, `workspace/virtual-resources.ts`, med `listResources`, `readResource` och `/workspace/files`. Den återanvänder befintliga arbetsyte-ID:n, resursreferenser, `WorkspaceResolver.resolve` och access-/planpolicy. Agentarbetsyta, Git-checkout och delad spegel behåller egna identiteter. Resolution sker deterministiskt med versionsvillkor och nytt åtkomstbeslut. Listning exponerar filtrerad metadata, läsning sker först vid behov. Inga nya skriv- eller exekveringsgränssnitt ingår. Kvar före start är uttryckligt godkännande av målrevision och scope. Symlänkfallen behöver verifieras i kompatibel miljö innan den nya läsvägen kan godkännas. Godkänn tillfällig instrumentering och kör en jämförbar verklig baslinje före ändringar som ska utvärderas mot den.

**Delade resurser – No-Go.** Tvåkontosymptomet är öppet. En hälsokontroll och lokala testsviter räcker inte för att godkänna delad exponering. Övriga namespaces, avancerad sökning, skills, MCP, connectors och projektminne ligger kvar i senare faser. Ingen fas 2-implementation gjordes.

# Sista verifiering före fas 2

## 1. Jämförelse av utvecklingsgrenarna

GitHub-referenser hämtades i en separat tillfällig Git-katalog. `universal-workspace-fas-4-6` pekade på `acde333ea646c9e9b07c98fb1742e74f135b0608` och `main` på `5686615e0ae2a577d2968c36600af6767695ed99`. Den lokala utvecklingscheckouten låg kvar på `acde333`. Jämförelsen använder den förstnämnda revisionen som förfader till den andra. De två lokala rapporterna, checklistan och det redan ospårade paketet bevarades. Ingen gren byttes eller fast-forwardades.

| Område | Skillnad från acde333 till 5686615 och påverkan |
|---|---|
| Universal Workspace och Workspace Registry | Ingen diff i `apps/desktop/src/main/workspace/`. `Workspaces`, `WorkspaceRegistry` och `WorkspaceResolver.resolve` är samma grund för den lokala resolvern. |
| Access Service och lokala filbehörigheter | Ingen diff i `main/access/`, `team/workspace.ts`, planens filscope eller handoff-läsningen. Tool Engine ändrades i `baab6c2` för underagenter inom förälderns arbetsområde och har eget djup- och antalsstak. En ny resursvy ska aldrig ge åtkomst genom trädets föräldrarelation eller display-ID. |
| Team Runner och uppgiftskontext | `TeamRun.askNow` i main inkluderar modell och effort i output och ledger. `prompts.ts instructionsText` lägger även till `MATH_FORMAT` på main via `99c3ebc`. Samma läsflöde kan därför ge annan promptstorlek. Ingen diff i `context-request.ts` eller `handoff.ts`. |
| Manager Bridge | Ingen diff i `main/teams/multiplayer/` eller `ui/TeamBridge.jsx`. `teams-ipc.ts` ändrades i Live Sync-kopplingen. Nyare `ProjectTree.jsx` och `App.jsx` påverkar var användaren ser agentaktivitet. |
| Live Sync | `baab6c2` lägger till valfria model/provider/family-fält och förhandlar funktionen `agent.model` med servern. `79ae475` styr installerad klients URL från paketet och kontrollerar att serverns miljö stämmer. Klientens `LiveSyncClient` hanterar `ready`, snapshot och fortsatt eventström. Målbuild och Dev-miljö behöver därför vara kända vid tvåkontostestet. |
| Agent Tree | Ändringarna `00163e5`, `50bb83b`, `baab6c2` och `0edbabd` lägger till projektträd, hierarki och samarbetsfunktioner i vyn. Använd befintlig arbetsyte- och uppgiftsidentitet för resursåtkomst och UI-träddata för presentation. |
| Tidigare tokenoptimeringar | Codex-adapterns funktioner och de centrala handoff-/context-request-modulerna är oförändrade i diffen. `UsageLedger.record` på main kan dessutom redovisa effort och debiterad mikrovaluta där providern rapporterar detta. `ChatService` och model routing har ny Lead/Auto-väg, bland annat `5b9064f`. Frys explicit provider, modell, effort och revision vid mätning så att routing- och promptskillnader blir synliga. |

Git log tillskriver ovan nämnda träds-, routing- och Live Sync-ändringar Philip Sjöqvist. Det är de verifierade ändringarna i det delade repot som berör arbetet. Git-historiken bevisar inget om vem som använder ett visst klientkonto. Kodläsning visar att den lokala resolverns underliggande tjänster är stabila mellan revisionerna. **Rekommendation för första lokala fas 2-slice: behåll `universal-workspace-fas-4-6` vid `acde333ea646c9e9b07c98fb1742e74f135b0608`.** Där finns den körda baslinjen för utveckling och test. Main ger en separerbar integrationspunkt om den nya projektvyn ska inkluderas. En sådan måländring behöver versionstroget replay och test av rätt Dev-build innan token- eller liveutfall jämförs.

## 2. Baslinje för det lokala körflödet

En temporär Node-harness körde appens riktiga `parsePlan` och `TeamRun` med fixerad plan, skriptade Developer- och Reviewer-svar och `usage: null`. Båda fixture-verifieringarna passerade efter replay. Team Runnerns anrop och läsningar kunde därmed mätas utan provideranrop. Formulärfixturen hade 12 läsningar, varav 9 upprepningar av samma filversion. Träningsloggen hade 40 läsningar, varav 33 upprepningar. Följande definitioner och hela körningen finns i [benchmarkrapporten](virtual-folder-benchmark-baseline.md). Inget modellutfall, tokenvärde, cacheutfall eller oberoende Reviewer-kvalitetsmått kan härledas ur den skriptade replaysiffran. Historiska riktiga värden står kvar som historisk evidens.

Minsta fortsatta instrumentering är en testwrapper runt adaptergränsen för Manager/Developer/Reviewer med befintliga usage-events, `UsageLedger` och tider, plus en scoped hook för lyckade fixture-läsningar. De rapporterade dubbleringsvärdena räknar bara hela filversioner som matchade exakt. Precis spårning av truncerade diffar eller överlappande utdrag kräver att befintlig rendering registrerar filversion och intervall vid testkörning. Produktionsprompterna, behörigheterna och arbetsflödet i repo är oförändrade.

## 3. Symlink Security

Ny riktad Windows-körning på acde333 gav 153 passerade och 4 underkända av 157. Samtliga fyra länktest stoppades vid fs.symlinkSync med EPERM. En ny kontroll i den installerade Ubuntu-miljön hittade fortfarande ingen Linux-Node eller container-runtime. Access-, workspace- och lokala Live Sync/Bridge-sviter passerade. Inga systemkomponenter installerades.

Källgranskning på båda revisionerna ger samma skyddsvägar. `team/workspace.ts inside` validerar relativa segment och avvisar länkar på existerande segment. `writeFiles` kontrollerar förälderns fysiska sökväg mot den betrodda roten och avvisar länk vid destinationen innan filen ersätts. `team/history.ts RunSnapshot.before/undoRun` använder workspace-kontrollerna på historikens mål. `preview/products.ts findProducts` hoppar över symlänkar under discovery, och `resolvePreview` validerar sökväg och containment inför läsning.

| Test | Assertion som kräver fungerande länkfixture |
|---|---|
| `history.test.ts` | `RunSnapshot.before(["linked/x.txt"])` ska vägra snapshot av mål genom länk. Testnamnet omfattar också undo för okända körningar och ogiltiga värden. Ett separat end-to-end-undo genom befintlig länk kan behövas för att täcka själva återställningsoperationen. |
| `team.test.ts` | `writeFiles` ska kasta vid skrivning genom länken, och mappen utanför workspace ska fortfarande vara tom. |
| `products.test.ts` discovery | Enbart en länkad extern produkt ska ge tom lista. |
| `products.test.ts` preview | Resursvägen via länkad katalog och den länkade filen ska båda vägras. |

No-Go för att godkänna länkskyddet utan runtimebelägg. Kör samma oförändrade tester med en befintlig kostnadsfri kompatibel Linux- eller macOS-miljö med Node 24, eller en Windows-miljö där länkbehörighet redan finns. Ändra säkerhetsinställningar först efter uttryckligt godkännande. Bevara samtliga assertions.

## 4. Multiplayer – klienttest

Använd två klienter av **samma Dev-build från `acde333`** för test av den rekommenderade basen. Registrera version och full byggrevision för båda. Om teamet i stället testar den nya projektvyn ska båda använda samma Dev-build från `5686615` och resultatet märkas med den revisionen. Verifiera att anslutningen på main accepterar Dev-serverns miljö och kontrollera förhandlad `agent.model` innan avsaknad av modellbadges bedöms som fel. Blanda inte builds i acceptanskörningen.

1. Anslut i två separata redan inloggade Dev-profiler med olika medlems-ID. Välj samma delade projekt från Teams och kontrollera shared project-ID, medlemskap och respektive lokala checkout-länk.
2. Öppna A medan B har en befintlig synlig aktivitet och kontrollera att A visar B:s Manager, publicerade agentträd och tillgängliga status från första snapshot utan att B behöver göra en ny ändring. Upprepa omvänt. Jämför dokumenterade agent-ID:n och särskilj referens/placeholder från faktiskt delat träd.
3. Med en redan planerad godkänd aktivitet, jämför A:s lokala start, statusbyte och avslut med B:s fjärrvy och aktivitet. Upprepa B → A. Logga tidsstämplar och eventuella dubbletter. Kontrollera att råa loggar, privata prompts och credentials saknas i fjärrvyn.
4. Bryt B:s nätverk lokalt. Låt A gå vidare till ett synligt nytt tillstånd. Återanslut B och kontrollera att mottagen snapshot och nästa event ger rätt träd och aktuell status, utan att föråldrad aktivitet blir aktiv på nytt. Upprepa A → B. Registrera status per steg som pass, fail eller ej kört. Inga produktionsdata eller inställningar ska ändras.

Klientvägarna är granskade i kod. De två verkliga profilerna och deras liveutfall har inte verifierats här. Utfallet för delad exponering är **No-Go** tills protokollet passerat i båda riktningarna.

## 5. Beslut

Villkorat Go för avgränsningen **lokal, skrivskyddad** resolver i Electron-main, endast `listResources`, `readResource` och `/workspace/files`, med befintliga arbetsyte-ID:n, versionskontroll och behörigheter. Fastställ målrevision och godkänn start separat. Länkskyddets runtime-assertions och full modellbaslinje står öppna. Inga delade resurser, nya skrivgränssnitt, nya tjänster eller produktionsändringar ingår i denna leverans.

