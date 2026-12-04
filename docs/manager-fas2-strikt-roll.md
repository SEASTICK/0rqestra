# Lightweight Manager & Specialized Agent Architecture: fas 2, strikt Manager-roll

Datum: 2026-12-04. Gren: `universal-workspace-fas-4-6`. Bygger på [fas 1](manager-fas1-granskning.md).

När ett agentteam är konfigurerat får modellen som användaren valt som Manager bara planera, delegera, samordna
och kommunicera. Det gäller alla leverantörer och modeller, även när alla agenter är upptagna, offline,
utloggade eller har nått sin kvot. Sololäget, där inga agenter finns, fungerar som förut.

Märkning: **[test]** = permanent regressionstest i `apps/desktop/src/main/manager-role.test.ts`;
**[körning]** = verifierat mot riktiga Claude Code 2.1.327 och Codex CLI 0.170.0 den 2026-12-04, genom
appens egen `ChatService` och `TeamRun` (samma klasser som `chat-ipc.ts` och `team-service.ts` använder);
**[kod]** = stöds av koden men inte kört; **[återstår]** = inte verifierat.

## Ändrade filer

| Fil | Ändring |
|---|---|
| `apps/desktop/src/main/manager-role.ts` (ny) | Regeln för när ett team räknas som konfigurerat, deterministisk klassning av specialistarbete, vilka verktyg som kan hållas till samordning, val av Builder för direktarbete, filter som tar bort kod ur Managerns svar |
| `apps/desktop/src/main/chat-service.ts` | Den strikta rollen i `start`: direktläget delegeras (`startDelegatedDirect`), blockerare (`block`), Kimi spärras, `coordinatorOnly` på Manager-anrop, kodfilter på strömmen, ingen modelluppgradering vid omtag |
| `apps/desktop/src/main/providers/types.ts` | `ChatRequest.coordinatorOnly`, felorsaken `manager_role` |
| `apps/desktop/src/main/providers/claude-code.ts` | Spärr i körningen: ett `tool_use`-steg i ett Manager-svar avslutar svaret |
| `apps/desktop/src/main/providers/codex.ts` | Spärr i körningen: alla steg utom `userMessage`, `agentMessage` och `reasoning` avbryter turen (`MANAGER_ITEMS`) |
| `apps/desktop/src/main/providers/history.ts` | Strikt Manager-prompt (`STRICT_RULE`, `STRICT_LIGHT`, `STRICT_PLANNING`, `STRICT_GENERAL`); specialistarbete leder till planering |
| `apps/desktop/src/main/providers/gemini.ts`, `text-cli.ts`, `connections/openai-compatible.ts` | Skickar `coordinatorOnly` till `buildPrompt` |
| `apps/desktop/src/main/team/plan.ts` | `parsePlan` nekar uppgifter med rollen `Manager` |
| `apps/desktop/src/main/team/runner.ts` | `withoutManager`: Managern tas bort ur agentlistan vid start, omförsök, återupptagning och reservbyte |
| `apps/desktop/src/ui/App.jsx`, `apps/desktop/src/ui/live-chat.mjs` | Ask Anything skickar `teamConfigured` (`hasAgentTeam`); hjälptext för `manager_role` |
| `apps/desktop/src/main/manager-role.test.ts` (ny), `providers/test-fixtures/fake-claude-chat.mjs`, `fake-codex-chat.mjs` | 22 regressionstester; läget `tool-use` i de falska verktygen |

Inga befintliga tester ändrades. Testsviten: 1 307 godkända, 19 överhoppade. De 12 som faller gör det på grund
av Windows symlänk- och temp-behörighet (`EPERM`), i samma filer och på samma sätt som före ändringen.
`npm run typecheck` och `eslint` är rena.

## Var rollbegränsningen verkställs

| Lager | Vad som tvingas | Var |
|---|---|---|
| Teamets tillstånd | Team = minst en agent utöver Managern, oavsett om den är redo. Upptagna, offline, utloggade och kvotbegränsade agenter aktiverar aldrig sololäget | `isTeamConfigured` (`manager-role.ts`); Ask Anything: `hasAgentTeam` (`live-chat.mjs`) |
| Körväg | Direktläge med team: en Builder arbetar med sitt eget verktyg och sin egen modell, aldrig med Managerns mål. Ingen lämplig Builder: blockerare, inget anrop | `ChatService.start` → `startDelegatedDirect`, `directSpecialists` |
| Reservväg | Efter en kvotgräns tar nästa Builder över; finns ingen visas en blockerare. Managern är aldrig reserv | `startDelegatedDirect`; Manager-chattens kvotreserv behåller `coordinatorOnly` |
| Ask Anything | Specialistarbete med ett team någon annanstans nekas före alla modellanrop | `ChatService.start` → `block(ASK_ANYTHING_BLOCKER)` |
| Leverantör | Kimi kan inte hållas till rollen (verktygen går inte att stänga av) och nekas som Manager när ett team finns, både vid manuellt val och vid *Auto* | `canCoordinateOnly`, `ChatService.start` |
| Verktyg i körningen | Claude: `--tools ""`, `--max-turns 1`, `--strict-mcp-config`, `Agent` och `mcp__*` nekade, hooks av (oförändrat), plus en ny spärr som avslutar svaret vid `tool_use`. Codex: read-only-sandlåda, godkännanden nekas, plus en ny spärr vid varje verktygssteg. Gemini avslutar redan varje verktygssteg. Copilot har alla verktyg avstängda med namn | `claudeArgs`, `ClaudeCodeAdapter.run`, `CodexAdapter` (`MANAGER_ITEMS`), `gemini.ts`, `text-cli.ts` |
| Chattsvar | Kodblock och filmarkering tas bort ur Managerns svar, både i strömmen och i den färdiga texten | `CoordinatorFilter`, `withoutSpecialistOutput` |
| Klassning | Specialistarbete (kod, även som text, kodanalys, granskning, felsökning, research) leder till planläge, alltså delegering. Bestäms i kod, utan modellanrop | `isSpecialistWork`, `buildPrompt` |
| Prompt | Managern får bara planera, delegera, samordna och kommunicera. Statusfrågor besvaras ur teamets resultat. Specialistarbete går till teamet, även när bara ett textsvar efterfrågas | `STRICT_*` i `history.ts` |
| Modellval | Omtaget med planeringsregler behåller Managerns modell (tidigare uppgraderades *Auto* till Sonnet) | `ChatService.start` (`planModel`) |
| Teamkörning | Ingen plan kan ge Managern en uppgift; Managern blir aldrig utförare, granskare eller reserv, inte heller vid omförsök eller återupptagning | `parsePlan`, `withoutManager` i `TeamRun` och `retry`; `parseAgents` nekade redan rollen |

Sololäget (projekt utan agenter, eller Ask Anything utan något team) går samma väg som tidigare.
**[test] [körning V10]**

## Verifiering

### Krav och belägg

| Krav | Resultat | Belägg |
|---|---|---|
| Den valda Manager-modellen planerar och delegerar | Haiku 5.5 respektive Sonnet 5.5 skrev körbara planer; teamet utförde arbetet | [körning V2–V6, V3T] |
| Statusfråga | Haiku besvarade den ur körningens sammanfattning, utan plan och utan verktyg | [körning V1] [test] |
| Trivial kodändring | Delegerades till en Builder (Opus) och godkändes av granskaren (Codex) | [körning V2] [test] |
| Djup kodanalys | Plan med Security Reviewer → `notes/t1.md`; körd av teamet: Säkerhet (Opus) analyserade `auth.js` | [körning V3, V3T] [test] |
| Research | Plan med Builder → `notes/t1.md` | [körning V4] [test] |
| Kodgranskning, granskaren utan verktyg | Plan med Security Reviewer i stället för att Managern granskar själv. I fas 1 svarade Managern direkt | [körning V5] [test] |
| Kod som bara text | Managern skrev ingen kod och planerade en uppgift; ingen kod i svaret | [körning V6] [test] |
| Ask Anything med team, specialistarbete | Blockerare, 0 modellanrop | [körning V11] [test] |
| Ask Anything med team, allmän fråga | Besvarades med `coordinatorOnly` | [körning V12] [test] |
| Verktygsanrop vid körningsgränsen | Ett `tool_use` (Claude) eller `commandExecution` (Codex) som modellen begär ändå avslutar svaret med `manager_role`, och resultatet används inte | [test] med falska verktyg. Mot riktig Codex (V7) vägrade modellen själv att köra kommandot, så spärren utlöstes aldrig i en verklig körning |
| Direktläge med team | Sidbyggare (Builder) arbetade med *sin* modell (Sonnet 5.5), inte Managerns (Haiku); filen ändrades | [körning V8] [test] |
| Upptagna eller otillgängliga specialister | Direktläge med bara otillgängliga agenter ger en blockerare och 0 anrop; utan Run commands kan en Builder på Codex inte arbeta direkt, och Managern tar inte över | [körning V9] [test] |
| Kvotreserv | Nästa Builder tar över; därefter blockerare, aldrig Managern | [test] |
| Omförsök och återupptagning | En Manager i agentlistan, som reserv eller via `switchTo` vid omförsök, används aldrig | [test] |
| Sololäge | Oförändrat: Ask Anything utan team skriver kod; projekt utan agenter arbetar direkt med det valda verktyget | [körning V10] [test] |
| Specialisternas egna verktyg | En Builder i direktläge får fortfarande `Read, Edit, Write, Glob, Grep, Bash`; teamets specialister arbetar som förut | [körning V8, V2, V3T] [test] |
| Kimi som Manager med team | Blockerare | [test] |

### Leverantörsvägar som verifierades

| Väg | Status |
|---|---|
| Claude Code som Manager (chatt, planläge, Ask Anything) | [körning] |
| Codex som Manager | [körning V7] statusväg; spärren i körningen bara [test] |
| Claude Code och Codex som specialister i team | [körning V2, V3T] |
| Claude Code som Builder i delegerat direktläge | [körning V8] |
| Codex som Builder i delegerat direktläge | [test] |
| Gemini, Copilot och API-anslutningar som strikt Manager | [kod]: Gemini avslutar redan varje verktygssteg, Copilots verktyg är avstängda, anslutningarnas chatt skickar inga verktyg. [återstår] i körning |
| Kimi som Manager | Spärrat [test] |
| Builder på API-anslutning i direktläge (Tool Engine) | [kod] [återstår] |

## Tokenmätning (Manager separat)

Samma mätning som i fas 1: `completed.usage` från adaptern, `started.model`, ett försök per fall.
*In* omfattar cachade token. Jämförelsen gäller bara fall med samma text, samma team och samma modell.

| Fall | Fas 1 | Fas 2 | Manager in (cache) fas 1 → fas 2 | Manager ut fas 1 → fas 2 | Kommentar |
|---|---|---|---|---|---|
| Statusfråga (A/V1) | Haiku, 1 anrop | Haiku, 1 anrop | 5 280 (4 565) → 5 367 (2 438) | 303 → 314 | Promptens storlek ökade med 300 tecken (5 672 → 5 972). Cacheträffen varierar mellan körningar |
| Liten kodändring (B/V2) | Sonnet, 1 | Sonnet, 1 | 6 789 (649) → 6 938 (1 635) | 859 → 900 | Planläget plus `STRICT_PLANNING`: 12 760 → 13 265 tecken |
| Granska auth.js (D/V5) | Haiku, 1, lätt läge | Haiku, 1, planläge | 4 533 (2 438) → 7 283 (2 438) | 680 → 2 234 | **Ökning**: granskningen delegeras nu med en plan i stället för att avböjas eller göras i chatten |
| Sololäge (E1/V10) | Sonnet, 1 | Sonnet, 1 | 3 510 (1 635) → 3 508 (2 815) | 480 → 519 | Oförändrad väg |
| Direktläge med team (E2/V8) | Managerns mål (Opus) gjorde arbetet: 19 778 / 713 | **0 Manager-anrop**; Builder (Sonnet): 19 529 (16 488) / 549 | – | – | Arbetet flyttades från Managern till specialisten |

Nya fall utan baslinje: djup kodanalys V3 7 750 (2 438) / 1 471; research V4 7 758 (2 438) / 2 094; kod
som text V6 7 747 (2 438) / 1 793; Codex som Manager, statusväg V7 20 362 (0) / 87; Ask Anything allmän
fråga V12 4 180 (2 438) / 159; blockerare V9 och V11: 0 / 0.

Specialister i V2 (jämför B): Builder Opus 3 732 (1 711) / 551 (B: 3 787 / 761); granskare Codex
20 006 (0) / 125 (B: 20 097 / 128). Analysuppgiften V3T: Security Reviewer Opus 3 765 (1 711) / 3 847.

**Nya AI-anrop:** inga nya typer av anrop. Rollkontrollen görs helt i kod. Blockerarna tar bort anrop (V9, V11).
Direktläget gör lika många anrop som förut (ett), men på specialistens modell. Klassningen skickar fler
meddelanden till planläge; det ökar Managerns prompt och utdata för just de meddelandena (V5), utan fler anrop.
Omtaget med planeringsregler fanns redan.

**Det här är inte visat:** att tokenförbrukningen har minskat. Varje fall kördes en gång, och skillnaderna i
statusfrågan och den lilla kodändringen ligger inom vad cachevariationen kan förklara. Saknade värden
(okända): cacheskrivning, kostnad i kronor, spridning mellan körningar, Gemini, Copilot och API-anslutningar
som Manager, samt omtag med `PLAN_NEEDED` mot riktiga verktyg.

## Kända begränsningar

- **Specialistarbete som ren text (research, analys) utan kod** stoppas deterministiskt bara när klassningen
  känner igen orden. Annars är det prompten som håller. Kodfiltret tar bort kod, men inte prosa.
  **[kod]**
- **Planer för granskning och analys ges ofta en granskarroll**, och då granskas uppgiften inte (Tester- och
  granskarroller saknar egen granskare, fas 1 lucka 10). **[körning V3T]**
- **Valet av Builder i direktläge är det befintliga (roll, sedan trädets ordning).** Det finns ingen kö när
  Buildern är upptagen av en teamkörning; arbetet körs då parallellt. Regler för detta hör till fas 3.
- **Gränssnittet är inte drivet i ett riktigt fönster.** Det finns inget e2e-verktyg för Electron-fönstret, och
  en körning skulle använda användarens profil eller kräva kontoinloggning i en ny. Fönstrets ändringar (en
  flagga, en hjälptext) täcks av renderertesterna. Backendvägen som fönstret anropar är verifierad.
  **[återstår]**

## Tester som återstår

1. Manuell kontroll i appen: Manager-noden med Haiku och Sonnet, en statusfråga, en plan som startas, direktläge
   med team, Ask Anything med och utan team, samt blockerarens hjälptext.
2. Gemini, Copilot och en API-anslutning som Manager med team, mot riktiga verktyg.
3. Spärren i körningen mot riktig Codex och Claude, med ett fall där modellen faktiskt försöker använda ett verktyg.
4. Omförsök, återupptagning efter omstart och reservbyte i en riktig körning (i dag bara med falska verktyg).
5. Upprepade mätningar per fall för att se spridningen innan någon förändring i tokenförbrukningen påstås.

> Fas 3 är klar ([rapport](manager-fas3-rollbaserad-delegering.md)). Den uppdaterade färdplanen och listan över
> återstående verifieringar finns där.

## Färdplan efter fas 2

| Fas | Innehåll, uppdaterat efter verifierade resultat |
|---|---|
| 1 Granskning och baslinje | Klar ([rapport](manager-fas1-granskning.md)) |
| 2 Strikt Manager-roll | Klar, se ovan. Återstående verifiering enligt listan |
| 3 Rollbaserat agentval | Roller för research och analys (i dag får Builder eller Security Reviewer dem); granskning av uppgifter med granskarroll (Tester- och granskaruppgifter blir *unverified*); granskare väljs efter roll före verktyg; kö eller väntan när en specialist är upptagen; reservagenter per roll; Builder-valet i direktläge |
| 4 Kontextoptimering | Historik på 20 turer och 24 000 tecken per Manager-anrop; låg och varierande cacheträff i planläget (1 635–2 438 av cirka 7 000) |
| 5 Planoptimering | Planen är Managerns största post: 900–2 234 utdatatoken per plan (V2–V6). Delegerad analys, research och granskning har gjort planläget vanligare |
| 6 Leverantörsoptimering | Codex har cirka 15 000–20 000 token fast overhead per anrop, både som granskare och som Manager (V7: 20 362 in för en statusfråga) |
