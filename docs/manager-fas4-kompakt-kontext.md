# Lightweight Manager & Specialized Agent Architecture: fas 4, kompakt Manager-kontext

Datum: 2026-12-04. Gren: `universal-workspace-fas-4-6`. Bygger på [fas 1](manager-fas1-granskning.md),
[fas 2](manager-fas2-strikt-roll.md) och [fas 3](manager-fas3-rollbaserad-delegering.md).

När ett agentteam är konfigurerat får Managern nu en liten och aktuell bild av projektet i stället för hela
konversationen och specialisternas regler. I bilden ingår:

- dess roll och gränser, och hur den delegerar;
- teamet, med en rad per agent;
- projektminnet;
- de senaste turerna;
- projektets status just nu, byggd i kod från körningarnas strukturerade resultat;
- detaljer om en uppgift, men bara när Managern ber om dem.

Allt byggs deterministiskt: inga AI-anrop sammanfattar eller hämtar kontext. Rollspärren från fas 2 och
delegeringen från fas 3 gäller oförändrat. Reservregler, prioriteringar och kvalitetskontroller är inte ändrade.

Märkning: **[test]** = permanent regressionstest; **[körning]** = mätt mot riktiga Claude Code 2.1.327 och
Codex CLI 0.170.0 den 2026-12-04, genom appens egen `ChatService` och `TeamRun`; **[uppskattning]** =
beräknat, inte rapporterat av leverantören.

## Ändrade filer

| Fil | Ändring |
|---|---|
| `apps/desktop/src/main/manager-context.ts` (ny) | Körningarnas strukturerade resultat (`Coordination`, `parseCoordination`); projektstatus (`statusSection`); detaljer på begäran (`detailFor`, `detailRequest`); teamet på en rad per agent (`teamLines`); modeller och skill-id bara vid planering (`planningTeamExtras`); begränsad historik (`compactHistory`) |
| `apps/desktop/src/main/providers/history.ts` | Kompakt strikt Manager-prompt i namngivna delar (`managerPromptParts`): `STRICT_CORE`, `STRICT_QUESTIONS`, `STRICT_DETAIL`, `COMPACT_PLAN_FORMAT`, `COMPACT_PLAN_RULES`. `buildPrompt` använder den när ett team finns; sololäget är oförändrat |
| `apps/desktop/src/main/chat-service.ts` | `coordination` i begäran (bara i strikt läge); detaljbegäran (`<orqestra-detail>`) besvaras från resultaten, och Managern får en ny fråga med samma modell; markören visas aldrig |
| `apps/desktop/src/main/providers/types.ts` | `ChatRequest.coordination`, `ChatRequest.detail`, `TeamMember.busy` |
| `claude-code.ts`, `codex.ts`, `gemini.ts`, `text-cli.ts`, `openai-compatible.ts` | Skickar begäran vidare till `buildPrompt` (för status och detaljer) |
| `apps/desktop/src/main/team/team-service.ts` | `busy` i `parseTeamMembers` |
| `apps/desktop/src/ui/live-chat.mjs`, `App.jsx` | `coordinationFor` (bara korta strukturerade fält från körningarna: aldrig agenternas svar, filinnehåll eller loggar); `busyAgents`; teamet och resultaten skickas med varje projektmeddelande |
| `apps/desktop/src/main/manager-context.test.ts` (ny) | 10 regressionstester |

Testsviten har 1 335 godkända och 19 överhoppade tester. De 12 som faller gör det på grund av samma
Windows-fel för symlänk- och temp-behörighet (`EPERM`) som i tidigare faser. Ett Live Sync-test föll en gång
under last men går igenom när det körs ensamt. `typecheck` och `eslint` är rena. Inga befintliga tester ändrades.

## Vad Managern nu får (med team)

Delarna kommer i en ordning där det oföränderliga ligger först, så att leverantörens prefixcache kan
återanvändas:

1. **system** – roll och gränser (`STRICT_RULE` från fas 2), när en blockerare ska lyftas till användaren,
   frågeformatet, och antingen samtalsläget (med detaljbegäran) eller det kompakta planformatet och
   planreglerna. Specialistregler är borttagna. Det gäller webb-, app- och dokumentformat, handoff-detaljer och
   verktygens styrkor, som specialisterna fortsatt får i sina egna prompter (`workerPrompt`: `WEB_RULES`,
   `APP_RULES`, `DOCUMENT_RULES`).
2. **agents** – en rad per agent: namn, roll, verktyg, deklarerade extra förmågor och begränsade behörigheter,
   och tillgänglighet (`free`, `busy`, `unavailable`). Modeller och skill-id visas bara i planläget, och aldrig
   skill-beskrivningar eller instruktioner.
3. **skills** – Managerns egna skills, bara om några är på.
4. **memory** – projektminnet, oförändrat.
5. **history** – högst 6 senaste turer (högst 4 000 tecken, högst 700 tecken per tur). Tidigare planer har
   ersatts med "[a plan for the team with N tasks]" och kod med "[code left out]". Körningsrapporter är
   borttagna, eftersom statusen bär dem. Äldre förfrågningar från användaren finns kvar som en rad var, så att
   kraven inte går förlorade.
6. **status** – "Project status now (current; it overrides anything older in the conversation)". Varje uppgift
   i de två senaste körningarna har en rad med nummer, titel, roll, agent, status, om den granskats,
   blockerare, beroenden, en kort sammanfattning och hur många beslut, fynd och öppna frågor som finns.
   Statusen ligger *efter* historiken och säger uttryckligen att den gäller före äldre meddelanden.
7. **results** – detaljerna Managern bad om, bara efter en detaljbegäran (högst 3 uppgifter, högst 1 500 tecken
   var).
8. **user** – meddelandet.

Exempel på allt utom systemdelen, återupptagning efter ändrad status (fall B4, uppmätt):

```
### agents
Your team:
- Utvecklare: Developer, Codex — free
- Databas: Database, Codex — free
- Säkerhet: Security Reviewer, Claude Code — free
(...)
### history
Recent conversation:
User: Bra. Lägg till en tabell för prenumeranter i databasen och granska säkerheten i auth.js.
Manager: Jag delar upp det: databasagenten gör tabellen och en säkerhetsgranskare läser auth.js.
[a plan for the team with 2 tasks]
User: Vad betyder det att säkerhetsgranskningen är blockerad?
Manager: Teamet har ingen agent som kan göra säkerhetsgranskningar, så den uppgiften väntar. (...)
### status
Project status now (current; it overrides anything older in the conversation):
Run 2: done
- 2.t1 Prenumeranttabell — Database, a5: done (reviewed); Tabellen subscribers med unik email och created_at.; details: 3 decisions, 1 open questions
- 2.t2 Säkerhetsgranskning — Security Reviewer, a6: done (reviewed); Tre fynd: (...); details: 3 findings
### user
User: Är säkerhetsgranskningen fortfarande blockerad, och vad hittade den i så fall?
```

(I mätskriptet saknas trädet, så agenter visas med id. I appen skickar fönstret namnen.)

**Det som aldrig når Managern:** kodbasens innehåll, filinnehåll, specialisternas fullständiga svar
(`run.outputs`), rå terminalutdata och testloggar, specialisternas instruktioner, skill-instruktioner och
verktygsdefinitioner. Claude Code som Manager har fortfarande `--tools ""` och `--strict-mcp-config`, så inga
plugins eller connectors laddas. **[test] [körning]**

## Sessioner

Managern startar en ny session med kompakt kontext vid varje meddelande. Leverantörernas sessioner återupptas
inte, och det är ett medvetet val:

- Claude Code körs med `--no-session-persistence` och Codex med `ephemeral`. En återupptagen session skickar om
  hela den sparade konversationen till modellen (API:et är tillståndslöst), så den växer med varje tur. Den kan
  heller inte garantera att aktuell status väger tyngre än det som står tidigare i sessionen.
- Vinsten med återupptagning, att samma prefix inte betalas fullt två gånger, fås redan genom leverantörens
  prefixcache. Delarna ligger därför i en stabil ordning. Upprepade anrop med samma prefix läste 4 011–4 148
  token ur cachen i stället för 2 438 (**[körning]** B1–B6, upprepning 2 och 3).
- Vid varje meddelande används aktuell uppgiftsstatus och aktuella behörigheter: teamet och körningarnas resultat
  skickas från fönstret varje gång, och statusen byggs om. **[test] [körning B4, B5]**

## Detaljer vid behov

I samtalsläget kan Managern svara med enbart `<orqestra-detail>2.t1</orqestra-detail>` (högst 3 uppgifter).
`ChatService` besvarar det från körningarnas resultat: beslut, fynd, öppna frågor, blockerare, filnamn och om
appen granskat uppgiften. Därefter får Managern en ny fråga med samma modell och detaljerna, och kan då inte be
om fler. Det sker utan filåtkomst och utan nya agenter, och rollspärren gäller (`coordinatorOnly`). **[test]
[körning B6]**

**Kostnad:** detaljbegäran ger ett extra Manager-anrop. I B6, en fråga som bara gick att besvara med
detaljerna, blev det 2 anrop och 9 665 in i stället för 1 anrop och 6 596 in före fas 4, eftersom
detaljerna tidigare alltid låg i historiken. Vägen lönar sig bara när detaljer sällan behövs; i de övriga fem
fallen behövdes de inte.

## Kontextens delar (tecken, fas 3 → fas 4)

Mätt med samma indata: fas 3:s `buildPrompt` och fas 4:s `managerPromptParts`. Token är **[uppskattning]**,
med 0,36 token per tecken (uppmätt som (in − leverantörens inbyggda kontext) / prompttecken i B1 och B2).

| Del | Statusfråga (B1) | Liten koduppgift, planläge (B2) |
|---|---:|---:|
| Manager-systemprompt | 3 450 → 2 067 | 11 933 → 4 487 |
| Agentkonfiguration | 1 198 → 205 | 1 198 → 205 |
| Projektstatus (ny, i kod) | 0 → 507 | 0 → 507 |
| Konversationshistorik | 2 293 → 695 | 2 293 → 695 |
| Specialistresultat (körningsrapporter i historiken → i statusraden) | 825 → (ingår i status) | 825 → (ingår i status) |
| Skills, plugins och connectors | 64 → 0 (Managern har inga egna skills på; inga verktygsdefinitioner) | 64 → 0 |
| Projektminne | 266 → 266 | 266 → 266 |
| Meddelandet | 71 → 71 | 127 → 127 |
| **Totalt** | **8 167 → 3 821 (≈ 2 940 → 1 375 token)** | **16 706 → 6 297 (≈ 6 010 → 2 265 token)** |
| Leverantörens inbyggda kontext (uppmätt, "Svara bara: OK") | Haiku 5.5: 3 350 in (2 438 cachade) | Sonnet 5.5: 2 525 in (1 635 cachade) |

Codex inbyggda kontext är 19 115 in (15 232 cachade); den gäller när Codex är Manager eller specialist.

## Benchmark: fas 3 (direkt baslinje) mot fas 4

Samma fall, samma modeller (Manager: Claude Code *Auto*; Haiku 5.5 i samtalsläge och Sonnet 5.5 i planläge),
samma team, samma historik (8 meddelanden, två tidigare körningar med planer) och tre upprepningar per
Manager-fall. Medelvärden, med intervall inom parentes. Källa: `completed.usage` och `UsageLedger`. "Ocachad"
är in minus cachade, som leverantören rapporterar dem.

| Fall | Manager in (fas 3 → fas 4) | varav ocachade, första anropet | Manager ut | Manager-anrop | Tid |
|---|---|---|---|---|---|
| B1 statusfråga | 6 429 (6 427–6 431) → **4 726** (4 725–4 727) | 3 992 → 2 288 | 867 (566–1 081) → 571 (448–676) | 1 → 1 | 10,3 s → 9,1 s |
| B2 liten koduppgift (plan) | 8 464 → **4 771** | 6 826 → 3 134 | 675 (621–757) → 632 (569–675) | 1 → 1 | 10,0 s → 10,1 s |
| B3 blockerad delegering | 9 260 → **5 569** | 6 823 → 3 132 | 1 299 (1 166–1 467) → 1 452 (1 065–2 082) | 1 → 1 | 11,5 s → 12,4 s |
| B4 återupptagning, ändrad status | 6 589 → **4 794** | 4 149 → 2 356 | 681 → 618 | 1 → 1 | 7,7 s → 6,7 s |
| B5 ändrad behörighet (agent otillgänglig) | 6 591 → **4 797** | 4 152 → 2 357 | 568 → 661 | 1 → 1 | 8,8 s → 8,3 s |
| B6 uppgiftsspecifik detalj | 6 596 → **9 665** | 4 156 → 4 790 | 364 → 479 | 1 → **2** | 7,7 s → 11,2 s |
| Sololäge (Ask anything, oförändrad väg) | 3 513 → 3 510 | – | 457 → 480 | 1 → 1 | 9,4 s → 7,8 s |

**Hel uppgift, B2 med teamkörning (Manager plus specialister, ett försök):**

| | Manager in / ut | Specialister in (cachade) / ut | AI-anrop | Totalt token | Tid | Verifiering |
|---|---|---|---|---|---|---|
| Fas 3 | 8 461 / 621 | 64 282 (50 479) / 1 863 | 1 + 4 | 75 227 | 41,6 s teamkörning | Godkänd av Granskare |
| Fas 4 | 4 769 / 652 | 63 871 (50 479) / 1 838 | 1 + 4 | 71 130 | 45,1 s teamkörning | Godkänd av Granskare |

Specialisternas förbrukning är oförändrad inom variationen. Fas 4 rör inte deras prompter, så besparingen har
inte flyttats till dem. I båda körningarna bad Developer två gånger om `index.html`, eftersom planen inte
refererade filen. Det är samma beteende som tidigare och en fråga för planoptimeringen i fas 5.

**Historisk referens (fas 1, kortare historik):** statusfråga 5 280 in / 303 ut; liten koduppgift 6 789 / 859.
Fas 1-fallen hade bara en tidigare körning i historiken och är därför inte direkt jämförbara.

### Slutsatser som stöds av mätningarna

- **Managerns indata minskade med 26–44 %** i fem av sex fall (B1–B5). Den ocachade indatan i första anropet
  minskade med 43–54 %. Det håller över tre upprepningar med nästan ingen spridning i indata. Besparingen är
  inte flyttad: antalet anrop är oförändrat, och specialisternas förbrukning är densamma.
- **Utdatan påverkas inte tydligt.** Spridningen mellan upprepningar är större än skillnaden: B1 minskade, B3
  och B5 ökade.
- **Detaljvägen kostar mer** när en fråga faktiskt kräver detaljer (B6: +47 % indata, ett extra anrop). Det är
  avvägningen mot att inte alltid skicka alla detaljer.
- **Beteendet håller:**
  - Statusfrågorna besvarades korrekt (B1).
  - Vid återupptagning användes den aktuella statusen ("inte blockerad längre") och inte den gamla historiken,
    som sa "blockerad" (B4).
  - Ändrad tillgänglighet följdes (B5).
  - Kodvägen delegerades till Developer och godkändes (B2).
  - Säkerhetsgranskningen utan Security Reviewer: fas 3 planerade den tre gånger av tre, och planen blockerades
    sedan vid start. I fas 4 lyfte Managern blockeraren direkt till användaren i två av tre fall, med en fråga
    i stället för en plan. I inget fall gjorde Managern arbetet själv (B3).
- **Totalt per slutförd uppgift (B2):** 75 227 → 71 130 token (−5 %). Specialisterna står för cirka 90 % av
  totalen, så Managerns besparing syns mindre i helheten.

## Regressionstester (`manager-context.test.ts`)

- Kod, agenternas svar, rå utdata, loggar och plan-JSON når aldrig Managern, inte heller vid återupptagning.
- Aktuell status ligger efter konversationen, säger att den gäller, och gamla körningsrapporter tas bort.
- Teamet visas på en rad per agent med tillgänglighet. Ett upptaget eller otillgängligt team är fortfarande ett
  team, och den strikta rollen gäller.
- Specialistregler och skill-beskrivningar skickas inte. Skill-id visas bara vid planering.
- Historiken är begränsad, och äldre krav finns kvar som en rad var.
- Prompten är mindre än fas 3:s för samma fråga.
- Detaljer besvaras från strukturerad data utan filinnehåll. Den nya frågan använder samma modell och samma
  `coordinatorOnly`, användningen summeras och markören visas inte.
- Sololäge och Ask anything får ingen projektstatus.
- Fas 2:s och fas 3:s 40 tester går fortfarande igenom.

## Återstående verifiering

Från fas 2 och 3, oförändrat:

1. Manuell kontroll i appen: Manager-noden med Haiku och Sonnet, en statusfråga, en plan som startas, direktläge
   med team, Ask Anything med och utan team, samt blockerarens hjälptext.
2. Gemini, Copilot och en API-anslutning som Manager med team, mot riktiga verktyg.
3. Spärren i körningen mot riktig Codex och Claude, med ett fall där modellen faktiskt försöker använda ett
   verktyg.
4. Återupptagning efter omstart och reservbyte vid kvotgräns i en riktig körning (i dag bara testat).
5. Upprepade mätningar av hela teamkörningar (fas 4 upprepade Manager-fallen tre gånger, men teamkörningen bara
   en gång).
6. Fälten i agenteditorn ("Can do", "May") och `team:agents` från ett riktigt fönster.
7. Kö med AI-pool mot riktiga verktyg.
8. Granskning med säkerhetskrav mot riktiga verktyg med både Code Reviewer och Security Reviewer.

Nytt i fas 4:

9. Att fönstret skickar `coordination` och `busy` från en riktig projektchatt; i mätningarna byggdes de med
   fönstrets egna funktioner (`coordinationFor`, `historyFor`) från syntetiska meddelanden.
10. Codex och Gemini som Manager med den kompakta prompten (bara Claude Code mättes).
11. Långa projekt med många körningar: statusen tar med de två senaste körningarna i detalj och högst fyra totalt.

> Fas 5 är klar ([rapport](manager-fas5-deterministisk-orkestrering.md)). Den uppdaterade färdplanen och listan över
> återstående verifieringar finns där.

## Färdplan efter fas 4

| Fas | Innehåll, uppdaterat efter verifierade resultat |
|---|---|
| 1–3 | Klara |
| 4 Kompakt Manager-kontext | Klar. Managerns indata −26 till −44 % (B1–B5); detaljvägen kostar ett extra anrop när den behövs |
| 5 Planoptimering och bredare orkestrering | Planen är fortfarande Managerns största utdata (632–1 452 token i medel). Planer saknar ibland filreferenser, vilket ger extra kontextrundor hos specialisten (B2: 2 rundor). Uppgifter som saknar en agent redan vid start stoppar hela körningen. Kanske: lyft kända blockerare direkt (som B3 i fas 4) i stället för att planera dem |
| 6 Leverantörsoptimering | Codex har cirka 15 000–19 000 token fast kontext per anrop och specialisterna står för cirka 90 % av en hel uppgift. Specialisternas verktyg och modeller är den största återstående kostnaden |
