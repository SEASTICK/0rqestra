# Lightweight Manager & Specialized Agent Architecture: fas 1, granskning och baslinje

Datum: 2026-12-04. Gren: `universal-workspace-fas-4-6` (`f72cbb4`). Fas 1 omfattar bara granskning och mätning.
Inget Manager-beteende, inga behörigheter och inget gränssnitt har ändrats. Mätskriptet ligger utanför repot
(se [Reproducera mätningen](#reproducera-mätningen)).

Märkning av slutsatser:

- **[kod]** stöds av koden (fil och funktion anges).
- **[test]** verifierad av ett befintligt test i repot (`npx vitest run …`, 359 godkända; de två som faller,
  `team.test.ts` och `snapshot`-testet, faller på Windows symlänkbehörighet `EPERM`, inte på logiken).
- **[körning]** verifierad i en verklig körning mot Claude Code 2.1.327 och Codex CLI 0.170.0 den 2026-12-04.
- **[obekräftad]** slutsats som återstår att bekräfta.

## 1. Hur Manager fungerar i dag

En användaruppgift går denna väg (projekt med agentteam):

1. **Gränssnitt.** `sendLive` i `apps/desktop/src/ui/App.jsx` skickar `chat.send` med Managerns mål
   (`target` = Manager-nodens verktyg, modell och effort, `agentTarget(managerNode)`), historiken
   (`historyFor`, `ui/live-chat.mjs:66`), teamet (`teamMembers(graph)`), Managerns skills och projektminnet. Om
   projektet har *Work directly* på och texten inte ber om teamet (`wantsTeam`, `live-chat.mjs:1184`) sätts
   `direct: true`. **[kod]**
2. **Val av verktyg och modell.** `ChatService.start` (`main/chat-service.ts:229`). Verktyget väljs av
   användaren eller av `pickTool` (`:165`, nyckelord och kvarvarande kvot). Modellen *Auto* väljs av
   `autoModel` (`:103`): `isQuick` (`:97`) ger Haiku (Claude) eller en "mini"-modell (Codex) för korta frågor
   utan arbetsord, annars Sonnet respektive verktygets standardmodell. **[kod] [test]
   `chat-service.test.ts` "uses a light model for quick questions…"**
3. **Manager-anropet.** Adaptern bygger prompten med `buildPrompt` (`main/providers/history.ts:274`).
   `wantsTeamWork` (`:211`, ett regex över arbetsord som *bygg, fixa, skriv, ändra*) avgör om planeringsdelen
   (`PLANNING` eller `HANDOFF` till en Planner) skickas med eller bara `LIGHT`. Om det lätta läget visar sig fel
   svarar Managern `<orqestra-plan-needed/>`, och `relayUntilPlanNeeded` (`chat-service.ts:451`) gör ett
   **andra** Manager-anrop med `planMode: true` (`:293`). **[kod] [test] "asks again with the planning
   instructions…"**
4. **Managern kan inte använda verktyg.** Claude Code startas med `--tools ""`, `--max-turns 1`,
   `--disallowedTools Agent mcp__*` (`claudeArgs`, `providers/claude-code.ts:79`, chattgrenen rad 105–122).
   Codex körs med `sandbox: "read-only"` och `approvalPolicy: "never"` (`providers/codex.ts:307`). Managern ser
   alltså inga projektfiler, bara texten i prompten. **[kod] [körning]**
5. **Planering.** Managern skriver planen själv som `<orqestra-plan>` JSON (en hel plan med team, uppgifter,
   handoffs och acceptanskriterier). Om teamet har en Planner som kan arbeta (`hasWorkingPlanner`) skriver
   Managern i stället en brief (`<orqestra-plan-request>`) och fönstret kedjar automatiskt ett Planner-anrop
   (`TeamService.plan`, `main/team/team-service.ts:348`, `plannerPrompt`, `team/planner.ts`). **[kod]**
6. **Användaren startar planen.** Planen valideras (`parsePlan`, `team/plan.ts:236`), agenter matchas
   (`assignAgents`, `team-service.ts:86`) och fönstret skapar saknade agenter (`teamForPlan`). **[kod]**
7. **Körning.** `TeamRun` (`team/runner.ts`) är deterministisk kod: `schedule` (`:930`) startar uppgifter vars
   beroenden är klara (högst 4 parallellt), `runTask` (`:336`) väljer agent, bygger `workerPrompt` och gör
   granskning med `reviewPrompt` (`team/prompts.ts:45`, `:147`). **Under körningen görs inga Manager-anrop.**
   **[kod] [test] [körning]**
8. **Resultat.** `run-finished` med `UsageTotals` från `UsageLedger` (`team/usage-ledger.ts`). Nästa
   Manager-meddelande får körningen som en kort text (`teamRunText`, `live-chat.mjs:80`) i historiken. **[kod]**

**Sololäge** finns i tre former, och alla låter Manager-modellen göra arbetet själv:

| Läge | Hur det uppstår | Vem gör arbetet | Referens |
|---|---|---|---|
| Ask anything | Inget projekt, `team` saknas | Manager-modellen svarar direkt, med `GENERAL_RULE` (kod får vara kort) | `history.ts:237`, `buildPrompt` |
| Projekt utan agenter | `team: []` | Managern planerar och namnger teamet i `plan.team`; fönstret skapar agenterna | `teamSection` (`history.ts:167`), `TEAM_RULES` |
| Work directly | `project.direct` och texten nämner inte teamet | Claude Code eller Codex läser och ändrar mappen själv med verktyg (`WORK_TOOLS`, eventuellt `Bash`). Samma mål som Managern har; med *Auto* används verktygets standardmodell | `startDirect` (`chat-service.ts:361`), `workPrompt` (`claude-code.ts:157`) |
| Work directly utan prenumerationsverktyg | API-anslutning eller Orqestra AI | Tool Engine: en lead-agent som gör smått själv och delegerar större arbete | `startEngine` (`:322`), `tool-engine/engine.ts` |

## 2. Observerade körvägar

Tabellen anger per väg vem som faktiskt utför arbetet: **M** = Managern själv, **S** = specialist,
**U** = användaren beslutar.

| # | Väg | Utförs av | Beslutas i | Belägg |
|---|---|---|---|---|
| 1 | Fråga om projektstatus | **M**, utan verktyg, ur `teamRunText` i historiken | `wantsTeamWork` → `LIGHT`; `isQuick` → Haiku | [kod] [körning A] |
| 2 | Liten koduppgift med arbetsord (*fixa, ändra*) | **S** (Builder + granskare) efter Manager-plan | `wantsTeamWork` → `PLANNING`; `runTask` | [kod] [test] [körning B] |
| 3 | Större specialistuppgift | **S**, flera Builders + Tester/granskare; Managern skriver hela planen inklusive handoffs | `PLAN_RULES`, `TEAM_RULES`; `schedule` | [kod] [körning C] |
| 4 | Kodgranskning på svenska (*granska*) | **M** i lätt läge: *granska* finns inte i arbetsordsregexen `WORK`, så ingen plan skickas. I körning D avböjde Managern och bad **U** slå på Work directly eller klistra in koden. Med inklistrad kod granskar Managern själv. Rådet var delvis fel: det sade att *Sidbyggaren* då läser filen, men direktläget kör Managerns eget verktyg | `history.ts:208` `WORK`, `DIRECT_HELP` | [kod] [körning D] |
| 5 | Djup kodanalys / "förklara koden" | **M** utan filåtkomst (analysord saknas i `WORK`). En Builder-uppgift kan läsa filer bara via handoff-referenser | `wantsTeamWork` | [kod] [obekräftad i körning] |
| 6 | Research / webbhämtning | **U**: Managern hänvisar till *Work directly + Use Chrome* (`DIRECT_HELP`). Varken Manager eller team kan surfa | `history.ts:265` | [kod] |
| 7 | Databasarbete (SQL, migreringar) | **S** som Builder skriver filer; inget agentkörning mot databasen. `PLAN_RULES` förbjuder uppgifter som kräver körning | `PLAN_RULES` | [kod] |
| 8 | Work directly på (utan teamord) | **M-modellens verktyg** gör allt själv, även om ett team finns | `App.jsx sendLive`, `startDirect` | [kod] [test] "works directly…" [körning E2] |
| 9 | Ask anything, samma koduppgift | **M** skriver koden i chatten | `GENERAL_RULE` | [kod] [körning E1] |
| 10 | Uppgift klassad som enkel men är arbete | **M** svarar `PLAN_NEEDED`, då två Manager-anrop | `relayUntilPlanNeeded` | [kod] [test] |
| 11 | Specialist upptagen | Uppgiften flyttas till en ledig agent med samma roll (`freeFirst`); finns ingen körs den **parallellt på samma upptagna agent**. Ingen kö per agent | `runner.ts:1003` | [kod] [test] `team.test.ts:425` |
| 12 | Specialist saknas (rollen finns inte) | **U**: uppgiften blockeras (`agent_missing`), hela körningen stoppas | `missingRoles`, `start` (`runner.ts:866`) | [kod] [test] `recovery.test.ts:102` |
| 13 | Specialist saknar verktyg (`ready: false`) | Managern ser agenten som "cannot work yet" i `teamSection`; planen får inte ge den uppgifter men Managern kan namnge en ny i `plan.team` | `teamSection` | [kod] [körning D] |
| 14 | Specialist misslyckas (fel, granskning nekad) | **S**: nytt försök (högst 3) hos nästa agent med samma roll, gärna på annat AI (`seat`, `pickAI`); sedan **U** via kortet (Retry) | `runTask`, `retry` (`runner.ts:887`) | [kod] [test] |
| 15 | Specialist når kvotgräns | **S** reservagent (`backups`, `auto`/`ask`) eller AI-poolen; annars **U** | `onUsageLimit` (`runner.ts:626`) | [kod] [test] `backup.test.ts` |
| 16 | Specialist behöver kontext | Runnern svarar deterministiskt (filutdrag, högst 2 rundor); annars blockerad, "Needs the Manager or you" visas för **U**. Managern anropas inte | `answerNeeds`, `escalate` (`runner.ts:861`) | [kod] [test] |
| 17 | Granskning | **S**: granskare på annat verktyg än författaren (`reviewerFor`, `runner.ts:137`). Annat verktyg väger tyngre än roll: i C granskade *Security Reviewer* en vanlig logikuppgift eftersom Code Reviewer låg på samma verktyg (Codex) som författaren | `reviewersFor` | [kod] [test] [körning C] |
| 18 | Ingen granskare i teamet, eller uppgiften har en granskarroll | Uppgiften blir `unverified`. `Tester` finns i `REVIEW_ROLES`, så en Tester-uppgift granskas aldrig, även när granskare finns | `runTask` (`panel` tom när `REVIEW_ROLES.includes(task.role)`) | [kod] [körning C] |

**Slutsats:** Managern gör specialistarbete i vägarna 1, 4, 5, 8 och 9. Vägarna 4, 5 och 8 är de som
krockar med målet för fas 2: där svarar eller arbetar Managerns egen modell, och en lätt Manager-modell skulle
då själv granska kod, analysera eller programmera.

## 3. Roller, val av agent och behörigheter

**Roller och förmågor.** Roller är fria strängar i trädet, men planer accepterar bara `TEAM_ROLES`
(`Builder, Tester, Debugger, Code Reviewer, Security Reviewer`, `plan.ts:90`) plus de roller trädet redan har.
Förmågor uttrycks som *skills* (id + beskrivning; full text laddas bara när handoffen nämner dem,
`runner.ts` `skills`) och som "modeller agentens verktyg erbjuder" (`TeamMember.models`). Det finns ingen
maskinläsbar förmågedeklaration per roll (till exempel "kan köra tester", "kan läsa databas"). **[kod]**

**Val av agent.** `assignAgents` (Managerns namnval om rollen stämmer) → `agentsFor` (roll, prioritet) →
`balanceWorkers` (byt om verktyget har < 25 % kvar) → `freeFirst` (ledig agent först) → `seat`/`pickAI`
(AI-pool: minst belastat). Modell per anrop: Managerns `task.model` om agentens verktyg har den, annars
agentens egen, annars `routeModel` enligt routingläge (`team/routing.ts`). **[kod] [test] `pool.test.ts`**

**Köer, prioritet och fel.** Det finns ingen kö per agent, bara schemaläggarens beroendeordning och
`maxParallel: 4`. Gränser: `DEFAULT_LIMITS` `maxCalls 25, maxAttempts 3, contextChars 60 000`
(`runner.ts:88`). Retry nollställer anropsbudgeten (`retry`). **[kod]**

**Vad som faktiskt kan anropas vid körning:**

| Vem | Verktyg vid körning | Var det tvingas | Bara i prompten |
|---|---|---|---|
| Manager (chatt) | Inga. Claude: `--tools ""`, `--max-turns 1`, Agent och MCP nekade. Codex: read-only-sandlåda, inga godkännanden | `claudeArgs`, `codex.ts:307` | "Never write a whole program…" (`BUILD_RULE`), "never give a task to the Manager" (`PLAN_RULES`), "Do not claim to have run tools" |
| Specialister i team | Inga (samma chattflaggor via `raw: true`). Filer lämnas som text och skrivs av runnern; bara `deliverables`/`extra` får skrivas | `deliveryProblems` (`prompts.ts`), `writeGuard`, `seen`-versionskontroll | "You have no tools", "do not redo research" |
| Specialister med datoråtkomst | Läsa beviljade mappar, söka, godkända kontroller, via runnern | `computerNeed` → `main/access` | |
| Work directly (Claude) | `Read, Edit, Write, Glob, Grep` (+ `Bash` med nekade farliga kommandon, + Chrome) | `claudeArgs` arbetsgren | "Never publish a release…" |
| Work directly (Codex) | Skal i `workspace-write`-sandlåda, nätverk på | `codex.ts:307–317` | |
| Tool Engine | `list/read/search/write/edit/delete_file`, `run_command`, `git`, `github`, `browse`, `delegate`, `request_review` per agent-behörighet | `tool-engine/tools.ts`, `permissions.ts`, `areas.ts` | |

Begränsningar som **bara** finns i prompten: att Managern inte ska bygga i chatten, att den inte ska ge sig själv
uppgifter, att den ska fråga 2–4 frågor före nya byggen, att specialister inte ska göra om research, och
vilken roll som ska användas för vad (`TEAM_RULES`). Ingen kod hindrar Managern från att skriva ett helt program
i chattsvaret. **[kod]**

## 4. Tokenförbrukning

### 4.1 Vad som skickas till Managern

`buildPrompt` bygger hela prompten från början vid varje anrop (ingen sessionsåteranvändning,
`--no-session-persistence`, Codex `ephemeral`). Uppmätta storlekar i tecken (`buildPrompt` med två agenter,
tom historik, 2026-12-04):

| Del | Tecken | När |
|---|---:|---|
| `PREAMBLE` + regler, lätt läge totalt | 4 838 | Varje projektmeddelande utan arbetsord |
| Planläge totalt | 12 516 | Meddelande med arbetsord, eller andra anropet efter `PLAN_NEEDED` |
| varav `PLAN_RULES` | 6 605 | Planläge |
| varav `PLAN_FORMAT` | 942 | Planläge |
| varav `teamSection` (2 agenter) | 1 342 | Varje projektmeddelande, växer med agenter, modeller och skills |
| `DIRECT_HELP` | 682 | Varje projektmeddelande |
| Ask anything totalt | 2 425 | Utan projekt |
| Historik | upp till 24 000 | Varje meddelande: 20 senaste turerna, inklusive `teamRunText` per körning |

### 4.2 Uppmätta och misstänkta kostnadsdrivare

Uppmätta **[körning]**:

- Planläget är 12 760–12 840 tecken prompt mot 3 676–5 672 i lätt läge, och planen Managern skriver är den
  största delen av dess utdata (859 token i B, 3 178 i C).
- Managerns cacheträff är låg i planläget (649 respektive 1 635 av cirka 6 800) men hög i lätt läge (4 565 av
  5 280 i A). Reglerna byggs om vid varje anrop och ligger efter teamets och historikens delar i olika ordning,
  så prefixet varierar. **[obekräftad orsak]**
- Codex-specialister bär cirka 15 200 cachade token fast overhead per anrop (B, C).

Möjligheter som behöver testas **[obekräftad]**:

- `PLAN_NEEDED`-omvägen: en felgissning i `wantsTeamWork` kostar ett helt extra Manager-anrop.
- `teamRunText` och fulla assistentsvar ligger kvar i historiken i 20 turer; en lätt Manager behöver troligen
  bara den senaste körningens status.
- `TOOL_STRENGTHS` och teamets modellistor skickas i varje meddelande, även i lätt läge.
- Planner-vägen ger två planeringsanrop (Manager-brief + Planner) i stället för ett.
- Status, köer, filreservationer och återförsök kostar **inga** Manager-anrop i dag: de hanteras i kod
  (`runner.ts`, `teams/reservations.ts`, `teams/shared-tasks.ts`: "No model calls"). Det är en styrka att
  behålla. **[kod]**

### 4.3 Baslinje

Uppmätt 2026-12-04 genom appens egen kod (`ChatService`, `TeamRun`) mot riktiga verktyg. Manager-mål:
Claude Code, modell *Auto*. Teamet: Sidbyggare (Builder, Claude), Logikbyggare (Builder, Codex), Testare
(Tester, Codex), Granskare (Code Reviewer, Codex), Säkerhet (Security Reviewer, Claude), alla på verktygets
standardmodell. **Källa** för alla tokenvärden: `completed.usage` som adaptern rapporterar (`claudeUsage`/
`codexUsage`, `providers/usage.ts`), och för specialister även runnerns `UsageLedger`
(`run-finished.totals`), som stämde exakt. Modell: `started.model` som verktyget rapporterade. Antal anrop:
inspelade `chat()`-anrop. *In* omfattar cachade token; *cache* = cacheläsning (Claude) respektive cachad del
(Codex). Cacheskrivning rapporteras inte separat (se mätpunkter).

| Fall | Läge | Manager-modell | Manager-anrop | Manager in (cache) | Manager ut | Specialister: anrop, in (cache) / ut | Utförde arbetet |
|---|---|---|---:|---:|---:|---|---|
| A. Projektstatus | Team, lätt läge | `claude-haiku-5-5` (Auto: snabb fråga) | 1 | 5 280 (4 565) | 303 | 0 | **Manager**, ur historiken |
| B. Liten koduppgift | Team, planläge | `claude-sonnet-5-5` | 1 | 6 789 (649) | 859 | 2: Builder `claude-opus-5-5` 3 787 (649) / 761; Code Reviewer `gpt-6.2-sol` 20 097 (15 232) / 128. Summa 23 884 (15 881) / 889 | **Specialister**; godkänt första försöket |
| C. Större specialistuppgift | Team, planläge, 3 uppgifter | `claude-sonnet-5-5` | 1 | 6 824 (1 635) | 3 178 | 5: 3 worker + 2 review. Sidbyggare Opus 3 945 (1 711) / 4 160; Logikbyggare Codex 20 217 (15 232) / 2 188; Testare Codex 22 090 (15 232) / 1 758; Granskare Codex 22 567 (15 232) / 263; Säkerhet Opus 7 112 (1 711) / 1 253. Summa 75 931 (49 118) / 9 622 | **Specialister**; testuppgiften blev *unverified* |
| D. Ingen lämplig specialist | Team: Builder redo, Code Reviewer utan verktyg | `claude-haiku-5-5` (lätt läge, *granska* är inget arbetsord) | 1 | 4 533 (2 438) | 680 | 0 | **Användaren** ombads slå på Work directly eller klistra in koden |
| E1. Sololäge (Ask anything), samma uppgift som B | Inget team | `claude-sonnet-5-5` | 1 | 3 510 (1 635) | 480 | 0 | **Manager** skrev koden i chatten |
| E2. Work directly, samma uppgift som B, team konfigurerat | Direktläge | `claude-opus-5-5` (Auto → verktygets standard) | 1 app-anrop, flera interna verktygsturer | 19 778 (18 426) | 713 | 0 | **Manager-målets verktyg** läste och ändrade filen själv |

Slutsatser ur baslinjen **[körning]**:

- **Manageranropet är litet jämfört med specialisterna i input, men stort i output vid planering.** B:
  Managern stod för 22 % av all input och 49 % av all output (859 av 1 748). C: 8 % av input, 25 % av output
  (3 178 av 12 800). Planen (5 513 tecken JSON i C) är Managerns största post.
- **Codex har en fast kostnad på cirka 15 200 cachade token per anrop**, Claude Code utan verktyg cirka
  650–1 700. En granskning på Codex av en liten ändring kostade 20 097 in för 128 ut. Valet av verktyg för
  granskare väger tyngre än Managerns prompt.
- **Lätt läge med Haiku fungerar redan** för statusfrågor (A) och för att avböja (D). Auto-valet gjorde här
  redan det fas 2 vill: lätt modell för samordning. Planläget valde Sonnet.
- **Direktläget gör samma uppgift utan team** på ett anrop, men med starkaste modellen (Opus) och nästan fyra
  gånger Managerns input i B. Väljer användaren uttryckligen en lätt Manager-modell används den här för själva
  arbetet (`startDirect`: `model = payload.model` när verktyget är det valda).
- Inga statusfrågor, köer, reservationer eller återförsök gav Manager-anrop i någon körning.

Saknade värden: kostnad i kronor (prenumerationer rapporterar inte pris), cacheskrivning, Planner-vägen (inget
fall hade en Planner), längre historik, Codex som Manager och ett `PLAN_NEEDED`-omtag (inträffade inte; bara
testat med falska verktyg i `chat-service.test.ts`). Varje fall kördes en gång: variationen mellan körningar är
inte mätt. **[obekräftad]**

## 5. Vad som kan återanvändas inför fas 2

| Komponent | Var | Räcker | Behöver anpassas | Lucka |
|---|---|---|---|---|
| Deterministisk körning (schemaläggning, retry, granskning, checkpoints) | `team/runner.ts` | Ja: Managern behövs inte under körningen | | |
| Agentroller och prioritet | `TeamAgent`, `agentsFor`, `assignAgents` | Delvis | Roller som fria strängar; `TEAM_ROLES` hårdkodade i två filer (`plan.ts`, `history.ts`) | Ingen roll för Research eller Database; ingen förmågedeklaration |
| Modellval per uppgift | `routing.ts`, `task.model`, `autoModel` | Delvis | `autoModel` gäller bara chatten och väljer på textlängd | Inget separat val av Manager-modell skilt från arbetsmodell i direktläge |
| Strukturerat specialistresultat | `return-brief.ts` (`ReturnBrief`), `teamRunText` | Ja | | |
| Kontextförfrågningar | `context-request.ts`, `answerNeeds` | Ja | | Eskalering går till användaren, inte till Managern |
| Reservagenter och AI-pool | `backups`, `onUsageLimit`, `pickAI` | Ja | | |
| Filreservationer | `teams/reservations.ts`, `tool-engine/areas.ts` | Ja (Teams och Tool Engine) | Två implementationer | |
| Delad uppgiftskö | `teams/shared-tasks.ts` | För Teams | Kö mellan Managers, inte per agent | Ingen kö per agent för upptagna specialister |
| Användningsstatistik | `UsageLedger`, `runUsage`, `usageLine` | För teamkörningar | Ledgern saknar Manager-anrop; chattens användning visas bara per meddelande | Ingen summering av Manager vs specialister per uppgift |
| Delegering med behörigheter | Tool Engine (`delegate`, `request_review`, `areas`, `budget.ts`) | Som förlaga | Bara för API-modeller | |
| Behörighetsgränser | `claudeArgs`, Codex-sandlåda, `main/access` | Ja för Managern (inga verktyg) | | Inga tvingade gränser för vad Managern skriver i chattsvar |

## 6. Prioriterade luckor inför fas 2

> Status efter fas 2 (2026-12-04, [rapport](manager-fas2-strikt-roll.md)): luckorna 1, 2, 3 och 11 är åtgärdade
> (direktläget delegeras, specialistarbete klassas och planeras, kod tas bort ur Managerns svar, prompten beskriver
> vem som arbetar). Luckorna 7–10 är flyttade till fas 3, lucka 6 till fas 4 och lucka 5 till fas 5. Lucka 4
> (Manager-anrop i `UsageLedger`) återstår.

1. **Direktläget låter Manager-modellen göra arbetet.** `sendLive` sätter `direct` när projektet har *Work
   directly* på, även om ett team finns, och `startDirect` kör då Managerns egen modell med skrivverktyg
   (`chat-service.ts:361–380`). Väljer användaren en lätt Manager-modell blir den också programmeraren. Fas 2
   behöver skilja Manager-modell från arbetsmodell, eller delegera direktarbete till en specialist (Builder)
   när ett team är konfigurerat. **[kod] [körning E2]**
2. **Klassningen av "enkla" meddelanden släpper igenom specialistarbete.** `WORK` (`history.ts:208`) saknar
   granskning, analys, research, felsökning och databasord (till exempel *granska, analysera, förklara koden,
   undersök, review, debug, SQL*). Sådana frågor besvaras av Managern själv, utan filåtkomst. Fas 2 behöver en
   uttrycklig väg "detta är specialistarbete → delegera eller fråga användaren". **[kod] [körning D]**
3. **Ingen kodad gräns mot att Managern bygger i chatten.** `BUILD_RULE` och "never give a task to the
   Manager" finns bara i prompten. En lätt modell följer sådana regler sämre **[obekräftad]**; en kontroll i
   `ChatService` (till exempel att flagga långa kodblock i Manager-svar) saknas. **[kod]**
4. **Manager-anrop syns inte i användningsstatistiken per uppgift.** `UsageLedger` räknar bara worker-,
   review- och follow-up-anrop. Managerns användning finns per chattmeddelande (`usageLine`) och planeringens
   via `planningUsage`, men ingen summering Manager vs specialister per arbete. Behövs för att mäta effekten av
   fas 2. Lägg till `kind: "manager" | "manager-plan" | "planner"` och modell. **[kod]**
5. **Planläget är tungt och skrivs av Managern.** Planläget skickar ~12,5 k tecken regler och Managern skriver
   hela planen med handoffs (största utdatan i fall B och C). För en lätt Manager: kortare planformat, eller
   flytta handoff-detaljer till Planner/specialist. **[körning B, C]**
6. **Historiken skickas om i sin helhet.** 20 turer / 24 000 tecken per anrop, inklusive gamla körningar.
   Ingen sammanfattning eller sessionsåteranvändning. **[kod]** Effekten med längre historik är inte mätt.
   **[obekräftad]**
7. **Saknade specialistroller.** Inga roller för research, databas eller djup kodanalys; `TEAM_ROLES` är
   hårdkodade i `plan.ts` och `history.ts`. Det finns heller ingen förmågedeklaration som runnern kan matcha
   mot. **[kod]**
8. **Upptagen specialist köas inte.** `freeFirst` lägger uppgiften på samma upptagna agent när ingen annan med
   rollen är ledig (parallella anrop på samma agent). Ingen kö eller väntan per agent. **[kod] [test]**
9. **Saknad specialist stoppar hela körningen och eskalerar till användaren**, inte till Managern
   (`missingRoles`, `escalate`). För fas 2 bör det finnas en definierad väg: Managern föreslår en reserv eller
   frågar användaren. **[kod] [test]**
10. **Granskningsluckor i runnern.** Tester-uppgifter granskas aldrig (`Tester` ingår i `REVIEW_ROLES`), och
    granskare väljs efter verktyg före roll, så en säkerhetsgranskare kan få en vanlig kodgranskning.
    **[kod] [körning C]**
11. **Managerns hänvisningar stämmer inte med körvägen.** I D sade Managern att Sidbyggaren läser filen i
    direktläge, men direktläget kör Managerns eget verktyg. `DIRECT_HELP` beskriver inte vem som arbetar.
    **[körning D]**
12. **Planner-vägen dubblerar planeringen** (Manager-brief + Planner). Inte uppmätt här. **[obekräftad]**

## Reproducera mätningen

Mätskriptet låg under fas 1 i sessionens scratchpad och checkades inte in. Gör så här för att köra det igen:

1. Logga in Claude Code (prenumeration) och Codex. Skriptet använder appens egna klasser, inga förfalskningar:
   `ChatService` (med `ClaudeCodeAdapter` och `CodexAdapter`) för Manager-anropen och `TeamRun` för teamet,
   samma som `chat-ipc.ts` och `team-service.ts` bygger.
2. Varje adapter lindas in så att varje `chat()`-anrop sparar: verktyg, begärd och rapporterad modell
   (`started.model`), promptstorlek (`buildPrompt(...)` eller den råa texten), `completed.usage` och utfall.
3. Fallen: A statusfråga med en tidigare körning i historiken; B "Fixa så att formuläret i index.html visar
   texten …" med ett team på 5 agenter; C "Bygg en liten webbapp för en träningslogg … Börja direkt utan
   frågor."; D "Granska koden i auth.js …" med en granskare utan verktyg; E1 samma som B i Ask anything; E2
   samma som B med `direct: true` mot en tillfällig mapp. Manager-målet är `provider: "claude", model: "auto"`.
   Teamets agenter har `model: null` (verktygets standardmodell). B och C körs vidare med Managerns plan genom
   `parsePlan` → `assignAgents` → `TeamRun` med `maxCalls` 10 respektive 16.
4. Kör med en egen vitest-konfiguration vars `root` är skriptets mapp.
5. Ge direktläget en mapp med fullständig sökväg (`fs.realpathSync.native`). Första körningen av E2 använde
   `os.tmpdir()` med det förkortade Windows-namnet `MINDAT~1`, och Claude Code nekade då filläsning eftersom
   ingen kunde godkänna den. Det var ett fel i mätskriptet. Om användares beviljade mappar kan ha sådana
   sökvägar är inte undersökt. **[obekräftad]**

Mätpunkter att lägga till i appen så att mätningen kan göras ur sparade körningar i stället:

- Manager-anrop i `UsageLedger` (se lucka 4), med `planMode` och om anropet var ett `PLAN_NEEDED`-omtag.
- Rapporterad modell (`started.model`) på varje ledger-post; i dag sparas den begärda.
- Promptstorlek i tecken per anrop (bara siffror, ingen text), för att skilja regler, historik och filer åt.
- Cache-skrivning separat från cache-läsning: `claudeUsage` slår ihop `cacheCreationInputTokens` med vanliga
  inputtoken, så cacheskrivningar syns inte.
