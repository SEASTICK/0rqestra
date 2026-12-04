# Lightweight Manager & Specialized Agent Architecture: fas 3, obligatorisk rollbaserad delegering

Datum: 2026-12-04. Gren: `universal-workspace-fas-4-6`. Bygger på [fas 1](manager-fas1-granskning.md) och
[fas 2](manager-fas2-strikt-roll.md).

När ett agentteam är konfigurerat tilldelas varje specialistuppgift en behörig agent. Valet bygger på
uppgiftens krav, agentens tillgänglighet och teamets konfigurerade prioritet. Managern anger vad uppgiften
kräver. Vanlig kod sköter matchning, behörighetskontroll, prioritet, kö och reservagenter. Inga AI-anrop
används för att välja agent, och Managern väcks inte när en agent blir ledig.

Märkning: **[test]** = permanent regressionstest; **[körning]** = verifierat mot riktiga Claude Code 2.1.327
och Codex CLI 0.170.0 den 2026-12-04 genom appens egen `ChatService` och `TeamRun`; **[kod]** = stöds av koden
men inte kört; **[återstår]** = inte verifierat.

## Ändrade filer

| Fil | Ändring |
|---|---|
| `apps/desktop/src/main/team/assignment.ts` (ny) | Förmågor och behörigheter per roll och agent, uppgiftens krav (`taskNeeds`), behörighetskontroll (`qualifies`), ordning (`qualified`), vad som saknas (`missingText`), agentlås med FIFO-kö (`AgentLocks`) |
| `apps/desktop/src/main/team/plan.ts` | `requires` och `review` på uppgifter; `requiredCapabilities` rättar kraven efter leveransfilerna (.sql och `migrations/` blir databasarbete, kodfiler blir kodarbete); nya standardroller i `TEAM_ROLES` |
| `apps/desktop/src/main/team/runner.ts` | Tilldelning i `schedule` via `assign`; status `queued`; kontroll mot aktuella agenter före start (`agentsNow`); lås per agent och uppgift (`hold`); granskare efter kompetens (`reviewerFor`, `reviewersFor`); alla uppgifter granskas, även test- och granskaruppgifter; reservagenter måste uppfylla samma krav och vara lediga; `unassignable` och `needsOf` ersätter rollkontrollen |
| `apps/desktop/src/main/team/prompts.ts` | Granskningsfokus (säkerhet) i `reviewPrompt` |
| `apps/desktop/src/main/team/team-service.ts`, `team-ipc.ts`, `apps/desktop/src/preload/preload.ts` | `capabilities` och `permissions` på agenter; `updateAgents` och IPC `team:agents` (teamet som det ser ut nu, under en körning); omförsökets beredskap kontrolleras efter kompetens |
| `apps/desktop/src/main/providers/history.ts`, `types.ts` | Managern anger `requires` och `review`; roller Developer, Researcher, Reviewer och Database; teamet visar deklarerade förmågor och behörigheter |
| `apps/desktop/src/main/manager-role.ts`, `chat-service.ts` | Direktläget väljer Developer efter förmågan `code` och behörigheten att ändra filer, i prioritetsordning; blockerartexter |
| `apps/desktop/src/ui/live-chat.mjs`, `tree-rules.mjs`, `TeamRun.jsx`, `App.jsx`, `AgentsPage.jsx` | Nya roller; fälten skickas till huvudprocessen; statusen "Queued (agent busy)"; fält i agenteditorn för "Can do" och "May"; teamet skickas vid ändringar under en körning |
| `apps/desktop/src/main/team/assignment.test.ts` (ny) | 18 regressionstester |
| `handoff.test.ts`, `tree-rules.test.mjs`, `live-chat.test.mjs` | Tre förväntningar uppdaterade avsiktligt: planformatet använder Developer, rollistan har fyra nya roller och teammedlemmarna har prioritet |

Testsviten har 1 325 godkända och 19 överhoppade tester. De 12 som faller är samma Windows-fel för symlänk-
och temp-behörighet (`EPERM`) som före fas 2 och 3, i filer som inte rörts. `typecheck` och `eslint` är rena.

## Hur tilldelningen fungerar

1. **Managern anger kravet.** Varje uppgift får `requires`, till exempel `code`, `research`, `review`,
   `security-review`, `test`, `database` eller `debug`, och `review`, som är `review` som standard plus
   `security-review` vid inloggning, betalning, personuppgifter eller server. Saknas `requires` används rollens
   standard. Leveransfilerna rättar kravet deterministiskt, så att uppgiften går till rätt specialist oavsett
   storlek: en ändring på en rad i `.sql` är databasarbete. **[test] [körning W2, W3]**
2. **Behörighet.** En agent kvalificerar sig om den har alla förmågor och alla behörigheter uppgiften kräver.
   Förmågor kommer från rollen (Developer och Builder: `code`; Researcher: `research`; Reviewer och Code
   Reviewer: `review`; Security Reviewer: `security-review`; Tester: `test`; Database: `database`; Debugger:
   `debug`) plus det agenten deklarerar. Behörigheter (`read`, `write`, `report`, `run`) kommer från rollen,
   eller från en deklarerad lista som då ersätter rollens. Att ändra projektfiler kräver `write`; en rapport
   (`notes/`, `.md`, `.txt`) kräver `report`. Managern kvalificerar sig aldrig. **[test] [körning W4]**
3. **Ordning.** Först standardrollen för arbetet, sedan teamets prioritet (lägre tal först, oförändrad
   innebörd: prioritet ordnar agenter inom en roll), sedan namnet. En agent som Managern eller användaren
   namngett går först om den är behörig. Regeln som sprider uppgifter mellan prenumerationer
   (`balanceWorkers`) gäller som förut. **[test] [körning W4]**
4. **Kö eller start.** `schedule` kontrollerar varje startbar uppgift mot teamet *som det ser ut nu*
   (`agentsNow`, som fönstret uppdaterar via `team:agents`) och gör något av tre:
   - startar uppgiften på en ledig behörig agent och tar agentens lås;
   - ställer den i kö (`queued`, med vem den väntar på) när alla behöriga och arbetsdugliga agenter är upptagna;
   - blockerar den och väntar på användaren när ingen agent är behörig (`agent_missing`, med vilken förmåga
     eller behörighet som saknas) eller när de behöriga inte kan arbeta (`signed_out`).
   En uppgift i kö kontrolleras igen när en agent blir ledig. Har behörigheten dragits in startar den inte.
   **[test] [körning W5, W6, W7]**
5. **Lås.** En agent har en uppgift i taget (FIFO). När körningen har en AI-pool har agenten en plats per AI.
   Författaren släpper sin agent medan granskarna arbetar och får den tillbaka för en rättning. Ingen uppgift
   håller två agenter samtidigt, så låsningen kan inte låsa sig själv. Avbrott släpper alla som väntar. Samma
   uppgift kan inte starta två gånger: schemaläggaren är den enda som startar uppgifter, och omförsök nekas
   medan körningen arbetar eller när uppgiften är klar. **[test]**

### Kö eller reservagent

- **En behörig agent är upptagen och en annan behörig agent är ledig:** den lediga tar uppgiften. Det är den
  befintliga regeln (AC-21, högst prioriterade lediga agenten med rollen), nu efter kompetens.
- **Alla behöriga är upptagna:** uppgiften köas och startar när någon av dem blir ledig.
- **Reservagenter (`backups`)** används som förut bara efter en kvotgräns, i den ordning användaren satt.
  Nytt är att reserven måste uppfylla samma krav (förmåga och behörighet) och vara ledig. En reserv utan
  behörighet hoppas över. **[test]** (Kvotgränser kan inte framkallas mot riktiga verktyg; vägen är bara testad.)
- **Beslut (2026-12-04, användaren):** en konfigurerad reservagent tar *inte* över när den ordinarie agenten
  är upptagen, inte som standard. Uppgiften köas. Reservagenter används bara vid kvotgräns. Ett eventuellt
  val för att låta reserver ta över vid upptagen agent måste i så fall vara avstängt från början.

### Granskarval och testuppgifter

- Granskaren väljs efter **granskningskompetens först**: `review` för kodgranskning och `security-review` för
  säkerhetsgranskning. Bland de behöriga föredras ett annat verktyg än författarens (som förut), sedan
  standardrollen och prioriteten. En Security Reviewer får alltså inte en vanlig kodgranskning, och en Code
  Reviewer får inte en säkerhetsgranskning, om de inte deklarerar den förmågan. En agent kan ha flera
  granskningskompetenser och täcker dem då i en granskning. **[test]**
- **Alla uppgifter granskas**, också test- och granskaruppgifter. Författaren granskar aldrig sitt eget arbete.
  Saknas en granskare för något av granskningskraven blir uppgiften `unverified` med en förklaring, aldrig
  `done`. **[test] [körning W3R, W3B]**

## Fas 2:s rollspärr

- Managern finns aldrig bland kandidaterna (`qualifies`, `withoutManager`): inte vid tilldelning, i kön, vid
  omförsök, för `switchTo`, som reserv eller när en körning återupptas. **[test]**
- I direktläget väljs en Developer efter kompetens och behörighet. Har teamet ingen sådan visas en blockerare
  och inget AI-anrop görs. **[test] [körning W8]**
- Sololäget är oförändrat. **[körning W9]**
- Fas 2:s 22 regressionstester går fortfarande igenom.

## Verifiering

| Krav | Resultat | Belägg |
|---|---|---|
| Developer, trivial kodändring | Managerns plan: `role: Developer, requires: [code]`; Utvecklare (Codex) gjorde den, Granskare (Claude) godkände | [körning W2] [test] |
| Researcher | Forskare (Claude) gjorde researchen, Granskare 2 godkände | [körning W3R] [test] |
| Reviewer, kodgranskning | Granskare (Claude) granskade `auth.js`; vid rättningen eskalerades till Granskare 2, och Granskare godkände | [körning W3B] [test] |
| Database | Databas (Codex) ändrade `db/schema.sql`, Granskare godkände | [körning W3R] [test] |
| Flera specialiteter i en begäran | Managern delade upp i tre uppgifter: Database, Researcher, Security Reviewer | [körning W3] |
| Anpassad roll | Dataanalytiker (`capabilities: [database]`) tog databasuppgiften | [körning W4] [test] |
| Två behöriga med olika prioritet, högprioriterad utan behörighet | "Hög utan skriv" (prioritet 0) hoppades över; Utvecklare 1 (prioritet 1) valdes före Utvecklare 2 | [körning W4] [test] |
| Kö när rätt agent är upptagen | Den andra uppgiften köades och startade en gång när Utvecklare blev ledig (ett arbetsanrop per uppgift) | [körning W5] [test] |
| Godkänd reservagent | Efter en kvotgräns tog den konfigurerade reserven som uppfyller kraven över; en reserv utan skrivbehörighet hoppades över | [test] |
| Behörighet återkallas medan uppgiften väntar | Uppgiften blockerades (`agent_missing`, "may not change project files"); inget arbetsanrop gjordes för den | [körning W6] [test] |
| Team utan lämplig specialist | Säkerhetsgranskning utan Security Reviewer: blockerad med vad som saknas, 0 anrop; efter användarens beslut (agent tillagd, Retry) kördes allt | [körning W3, W3R, W7] [test] |
| Kö och saknad agent skiljs åt | `queued` med vem uppgiften väntar på; `blocked` med `agent_missing` eller `signed_out` | [körning W5, W7] [test] |
| Ingen Manager-övertagning via direktläge, omförsök eller återupptagning | Blockerare respektive nekat omförsök; inga anrop till Managern | [körning W8] [test] |
| Sololäge | Oförändrat | [körning W9] [test] |
| Inga AI-anrop för agentval | Anropen var exakt arbete plus granskningar i alla körningar | [körning] [test] |

## Token (Manager och specialister separat)

Källa: `completed.usage` som adaptern rapporterar och runnerns `UsageLedger`; ett försök per fall. *In*
omfattar cachade token.

| Fall | Manager in / ut: fas 1 → fas 2 → fas 3 | Managerns prompt (tecken) | Specialister in / ut, fas 3 |
|---|---|---|---|
| Statusfråga | 5 280 / 303 → 5 367 / 314 → 5 271 / 296 | 5 672 → 5 972 → 5 693 | – |
| Liten kodändring | 6 789 / 859 → 6 938 / 900 → 7 020 / 799 | 12 760 → 13 265 → 13 586 | 23 739 / 997 (2 anrop; fas 1: 23 884 / 889) |
| Sololäge | 3 510 / 480 → 3 508 / 519 → 3 509 / 458 | 2 903 i alla | – |
| Tre specialiteter (W3) | – → – → 7 057 / 2 018 | 13 655 | W3R: 73 486 / 8 945 (6 anrop) |
| Anpassad roll och prioritet (W4) | Ingen Manager (fast plan) | – | 29 981 / 1 683 (4 anrop) |
| Kö (W5) | Ingen Manager | – | 45 175 / 1 203 (4 anrop) |

- **Managerns prompt i planläget** blev cirka 300 tecken längre (fälten `requires` och `review` och de nya
  rollerna). Utdatan och indatan ligger inom variationen mellan körningar. Ingen minskning eller ökning är
  påvisad.
- **Specialisternas fördelning beror på teamet.** I fas 3 låg Developer på Codex och kostar då cirka 15 000
  cachade token fast overhead (19 880 in för 264 ut). I fas 1 låg Builder på Claude.
- **Nya AI-anrop:** inga nya typer. Tilldelning, kö, behörighetskontroll och reserver görs i kod. Fas 3
  återinför däremot en obligatorisk granskning för test- och granskaruppgifter, som tidigare lämnades
  ogranskade. Det ger ett granskningsanrop per sådan uppgift, plus ett rättningsanrop om granskningen nekar
  (W3B: 4 anrop). Det är en återställd kvalitetskontroll, inte en ny anropstyp.
- **Okända värden:** cacheskrivning, kostnad i kronor och spridning mellan körningar.

## Tidigare problem som har åtgärdats

| Problem | Från | Status |
|---|---|---|
| Inga roller för research och databas, ingen förmågedeklaration | Fas 1 lucka 7 | Åtgärdat: Developer, Researcher, Reviewer och Database, samt deklarerade förmågor och behörigheter |
| Upptagen specialist köas inte (körs parallellt på samma agent) | Fas 1 lucka 8 | Åtgärdat: lås per agent och kön `queued` |
| Saknad specialist stoppar körningen och eskalerar inte med vad som saknas | Fas 1 lucka 9 | Delvis: användaren får en tydlig fråga med vad som saknas, och Managern tar inte över. Saknas en agent redan vid start väntar hela körningen som förut; saknas den under körningen blockeras bara den uppgiften |
| Tester-uppgifter granskas aldrig; granskare väljs efter verktyg före roll | Fas 1 lucka 10 | Åtgärdat |
| Granskaruppgifter blir *unverified* | Fas 2 kända begränsningar | Åtgärdat: de granskas av en annan granskare; *unverified* bara när ingen finns |
| Builder-valet i direktläget följer bara trädets ordning | Fas 2 kända begränsningar | Åtgärdat: kompetens, behörighet och prioritet |

## Återstående verifiering

Från fas 2, oförändrat:

1. Manuell kontroll i appen: Manager-noden med Haiku och Sonnet, en statusfråga, en plan som startas,
   direktläge med team, Ask Anything med och utan team, samt blockerarens hjälptext.
2. Gemini, Copilot och en API-anslutning som Manager med team, mot riktiga verktyg.
3. Spärren i körningen mot riktig Codex och Claude, med ett fall där modellen faktiskt försöker använda ett
   verktyg.
4. Omförsök, återupptagning efter omstart och reservbyte i en riktig körning. Omförsök efter användarens beslut
   är nu verifierat (W3R); återupptagning efter omstart och reservbyte vid kvotgräns är bara testade.
5. Upprepade mätningar per fall för att se spridningen.

Nytt i fas 3:

6. Fälten i agenteditorn ("Can do", "May") och att `team:agents` skickas från ett riktigt fönster, så att en
   behörighet som dras in i trädet når en köad uppgift. Huvudprocessens väg är testad och körd med
   `agentsNow`.
7. Kö i en körning med AI-pool (en plats per AI) mot riktiga verktyg.
8. Granskning med säkerhetskrav, `review: [review, security-review]`, mot riktiga verktyg med både en Code
   Reviewer och en Security Reviewer i teamet.

> Fas 4 är klar ([rapport](manager-fas4-kompakt-kontext.md)). Den uppdaterade färdplanen och listan över
> återstående verifieringar finns där.

## Färdplan efter fas 3

| Fas | Innehåll, uppdaterat efter verifierade resultat |
|---|---|
| 1 Granskning och baslinje | Klar |
| 2 Strikt Manager-roll | Klar |
| 3 Obligatorisk rollbaserad delegering | Klar. Beslut: reservagenter tar inte över vid upptagen agent som standard (uppgiften köas) |
| 4 Kontextoptimering | Historik på 20 turer och 24 000 tecken per Manager-anrop; låg och varierande cacheträff i planläget (1 635 av cirka 7 000 i W2, W3); `teamSection` växer med förmågor och behörigheter |
| 5 Planoptimering och bredare orkestrering | Planen är fortfarande Managerns största post (799–2 018 utdatatoken). Uppgifter som saknar en agent redan vid start stoppar hela körningen; oberoende uppgifter skulle kunna köra. Valfri automatisk omplanering när en specialist saknas |
| 6 Leverantörsoptimering | Codex har cirka 15 000–20 000 token fast overhead per anrop. Det slog igenom i fas 3 när Developer och Reviewer låg på Codex (W2, W3R, W5) |
