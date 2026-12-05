# Lightweight Manager & Specialized Agent Architecture: fas 5, deterministisk orkestrering

Datum: 2026-12-04. Gren: `universal-workspace-fas-4-6`. Bygger på [fas 1](manager-fas1-granskning.md),
[fas 2](manager-fas2-strikt-roll.md), [fas 3](manager-fas3-rollbaserad-delegering.md) och
[fas 4](manager-fas4-kompakt-kontext.md).

Appen sköter nu rutinbesluten i kod, utifrån aktuell projektstatus och de regler som är konfigurerade. Managern
anropas bara vid en beslutspunkt, alltså en blockerare som reglerna inte kan lösa (omplanering, omprioritering eller
samordning). Ett anrop görs högst en gång per olöst blockerare. Rutinflödet styrs av händelser och Managern pollas
aldrig.

Märkning: **[test]** = permanent regressionstest; **[körning]** = mätt mot riktiga Claude Code 2.1.327 och Codex CLI
0.170.0 den 2026-12-04, genom appens egen `ChatService` och `TeamRun`; **[kod]** = stöds av koden men inte kört;
**[fanns]** = fanns redan före fas 5, nu verifierat och dokumenterat.

## Ändrade filer

| Fil | Ändring |
|---|---|
| `apps/desktop/src/main/team/orchestration.ts` (ny) | Reglerna på ett ställe: vem som löser en blockerare (`blockerDisposition`: rutin, användaren eller Managern), fingeravtryck per blockerare (`blockerKey`, `teamSignature`), beslutspunkt (`decisionFor`), beslutsloggen (`DecisionLog`), vad ett fel får leda till (`failureAction`) och kontrollen före varje nytt försök (`mayAttempt`) |
| `apps/desktop/src/main/team/runner.ts` | En saknad agent blockerar bara uppgiften och de som väntar på den. Teamändringar öppnar blockerade uppgifter igen (`agentsChanged`, `reopenForTeam`). Filreservationen bekräftas innan agenten anropas. Behörighet, budget och status kontrolleras före varje nytt försök. En fil som ändrats under arbetet görs om automatiskt. Reservagenter tar inte den ordinarie agentens arbete utanför kvotgräns. Beslutspunkter (`decision`-händelse), skydd mot dubbel start och räknare (`starts`) |
| `apps/desktop/src/main/team/checkpoint.ts` | `RunState` sparar orsak per blockerad uppgift, orsakens typ och de beslutspunkter som redan har ställts |
| `apps/desktop/src/main/team/team-service.ts` | `updateAgents` (IPC `team:agents`) meddelar den pågående körningen |
| `apps/desktop/src/ui/live-chat.mjs` | `decision`-händelsen och beslutspunkterna i `run-finished`; `pendingDecisions`, `decisionMessage`, `markDecisionsAsked`, `autoDecisionAllowed` |
| `apps/desktop/src/ui/App.jsx` | Frågar Managern en gång när en körning slutar med nya beslutspunkter. *Re-plan* markerar dem som ställda |
| `apps/desktop/src/main/team/orchestration.test.ts` (ny) | 18 regressionstester |
| `apps/desktop/src/main/team/team.test.ts` | Två förväntningar har ändrats avsiktligt. Reservationen kontrolleras nu före agentanropet (ett anrop mindre), och en fil som ändrats under arbetet görs om automatiskt i stället för att blockeras |

Testsviten har 1 353 godkända och 19 överhoppade tester. De 12 som faller är samma Windows-fel för symlänk-
och temp-behörighet (`EPERM`) som i fas 1–4, i filer som inte har rörts (två av dem, `team.test.ts` och
`history.test.ts`, gäller symlänkar i tester som inte har ändrats). `typecheck` och `eslint` är rena.

## En uppgift från tilldelning till resultat

1. **Plan.** Managern planerar en gång (oförändrat). Planen valideras (`parsePlan`) och agenterna matchas
   (`assignAgents`). Ett Manager-anrop. **[fanns]**
2. **Start.** `TeamRun.start` startar en gång (ett andra `start()` nekas). Uppgifter som ingen agent får göra
   blockeras med vad som saknas. Övriga uppgifter blir `waiting`. **[test]**
3. **Schemaläggning.** `schedule` startar en uppgift när alla dess beroenden är klara. Tilldelningen (`assign`) gör ett
   av tre: startar på en ledig behörig agent, ställer uppgiften i kö (`queued`) eller blockerar den (`agent_missing`
   eller `signed_out`). Schemaläggaren väcks av händelser: en uppgift slutar, en agent lämnas tillbaka eller teamet
   ändras. Den pollar inte. **[fanns] [test]**
4. **Reservation.** Med Teams-samordning bekräftas uppgiftens filer (teamets reservation och uppgiftens
   delade anspråk, `writeGuard.authorize`) innan agenten anropas, och igen precis före skrivning. **[test] [körning
   M1, M2]**
5. **Arbete och granskning.** Specialisten levererar. Appens egna kontroller körs och sedan granskar en behörig
   granskare. **[fanns]**
6. **Fel och omförsök.** Koden avgör vad som händer (`failureAction`):
   - kvotgräns: en godkänd reservagent tar över;
   - utloggat verktyg: nästa agent tar uppgiften;
   - körningen stoppad eller budgeten slut: körningen stannar;
   - övriga fel: nytt försök.

   Före varje nytt försök kontrolleras status, budget och att agenten fortfarande är behörig i teamet som det ser ut
   nu (`mayAttempt`). **[test]**
7. **Status.** Varje övergång skickas som en `task`-händelse och sparas i checkpointen. **[fanns]**
8. **Slut.** `run-finished` har med de öppna beslutspunkterna och räknarna `starts` (uppgiftsstarter, försök,
   dubbletter och upprepade beslut). Fönstret frågar Managern bara om det finns nya beslutspunkter. **[test]**

## Vad som redan sköttes i kod och vad som var nytt

| Område | Före fas 5 | Efter fas 5 |
|---|---|---|
| Kö och tillgänglighet | Kö per agent (FIFO-lås), väckning när en agent blir ledig | Oförändrat. Teamändringar väcker nu också kön (`agentsChanged`), och samma team skickat igen gör ingenting **[test]** |
| Status | Från körningens faktiska utfall | Oförändrat **[fanns]** |
| Dubbla händelser och samtidiga tilldelningar | Schemaläggaren var ensam om att starta; omförsök nekades medan körningen arbetade | Dessutom: en körning startar en gång, en uppgift kan inte starta medan den redan körs (räknas som dubblett, startar aldrig), och fönstret frågar en gång per beslutspunkt **[test]** |
| Beroenden | Starta först när beroenden är klara | Oförändrat **[fanns]** |
| Saknad specialist vid start | **Hela körningen stoppades** (fas 3:s kvarvarande problem) | Bara uppgiften och de som väntar på den blockeras, oberoende uppgifter körs **[test] [körning M3]** |
| Blockerad uppgift när teamet ändras | Väntade tills användaren tryckte Retry | Under körningen: öppnas igen så snart en behörig agent kan arbeta, tillsammans med de uppgifter som väntade på den **[test]** |
| Filreservation | Kontrollerades först vid skrivning, efter agentens arbete | Bekräftas före agentanropet och igen vid skrivning. En blockerad uppgift går vidare med Retry när reservationen är fri **[test]** |
| Fil ändrad under arbetet | Blockerad, väntade på användaren | Görs om automatiskt på den aktuella versionen inom försöksgränsen **[test]** |
| Omförsök | Högst 3 försök, budget 25 anrop, utloggat verktyg hoppades över | Samma gränser. Behörighet, budget och status kontrolleras före varje nytt försök, och en agent som förlorat behörigheten startar aldrig om uppgiften **[test]** |
| Reservagent | Bara vid kvotgräns, ska uppfylla kraven och vara ledig | Samma regel. Nytt: en reservagent med samma roll tog tidigare en köad uppgift när den ordinarie var upptagen (vanlig tilldelning). Det är nu spärrat, så uppgiften köas tills kvotgränsen nås (beslut 2026-12-04) **[test] [körning]** |
| Managerns spärr | Managern är aldrig arbetare, granskare eller reserv | Gäller även när både ordinarie och reserv saknas **[test]** |
| Manager-anrop vid blockerare | Användaren tryckte *Re-plan* (ett anrop per tryck, hela körningen beskriven) | Ett automatiskt anrop per ny beslutspunkt med fas 4:s kompakta kontext. *Re-plan* finns kvar som användarens egen begäran **[test] [körning M3]** |

## Vilka händelser som leder till Manager-anrop

| Händelse | Vem löser den | Manager-anrop |
|---|---|---|
| Uppgift i kö, agent ledig, beroende klart, status ändrad | Koden | Nej |
| Beroende misslyckades (`dependency`) | Koden: väntar och prövas med Retry | Nej |
| Fil ändrad under arbetet (`stale_version`) | Koden: görs om | Nej |
| Kvotgräns med godkänd reserv | Koden: reserven tar över | Nej |
| Utloggat verktyg, kvotgräns utan reserv, budget slut, modell nekad, okänt fel | Användaren (logga in, vänta, ge mer budget) | Nej |
| Samordning tappad (ingen teamkamrat namngiven) | Användaren (kontrollera anslutningen) | Nej |
| **Ingen agent får göra uppgiften** (`agent_missing`) | **Managern**: planera om eller fråga användaren | Ja, en gång |
| **Specialisten behöver något som ingen kan svara på** (`needs_context`) | **Managern** | Ja, en gång |
| **Granskarna godkände inte efter alla försök** (`review_rejected`) | **Managern**: ändra uppgift, krav eller specialist | Ja, en gång |
| **En annan användares team håller filerna** (`reservation` med konflikt) | **Managern**: planera runt teamkamraten | Ja, en gång |
| Användaren trycker *Re-plan* | Användarens begäran | Ja, alltid |

Gränserna för eskalering (`DecisionLog`, `pendingDecisions`, `autoDecisionAllowed`):

- **Ett fingeravtryck per blockerare.** Det byggs av uppgiften, typen och de fakta som spelar roll: fynden, det som
  saknas, teamkamraten och filerna. För `agent_missing` ingår även teamets behörigheter. Försöksnummer och
  formuleringar ingår inte, så upprepade statusuppdateringar ger samma nyckel.
- **Samma nyckel frågar aldrig igen,** varken efter Retry, återanslutning eller omstart (nycklarna sparas i
  checkpointen och i körningskortet) eller i en senare körning i samma projekt.
- **Ny information ger en ny nyckel,** till exempel andra fynd, ett ändrat team eller en annan teamkamrat.
- **Högst ett automatiskt anrop per användarmeddelande.** Om användarens senaste meddelande var en automatisk
  beslutsfråga visar kortet blockeraren och *Re-plan* i stället. Kedjan plan → blockerare → beslut → plan kan alltså
  inte gå runt av sig själv, inte heller med *Starta planer automatiskt*.
- Managern anropas när körningen inte har något mer att göra. Alla nya beslutspunkter i körningen samlas i ett anrop.

**Vad Managern får** (exempel från körning M3): uppgift, roll, blockerare, vad som väntar på uppgiften och vilket
beslut som behövs, plus fas 4:s projektstatus, som skickas med varje projektmeddelande. Meddelandet är 929 tecken:

```
The team needs your decision on “Prenumeranter”. Tasks that did not depend on this continued; the project status below is current.
- Task t1 “Prenumeranttabell” (Database): No agent in the team may do this task (Prenumeranttabell). No agent in the team can do database work (…).
  Waiting for it: “API för prenumeration”.
  Decision needed: Re-plan this task for an agent the team has, or ask the user to add or change an agent. The files a task delivers decide the work it needs (.sql files and migrations/ are database work, code files are code work), so another role alone does not help; never do the work yourself.
Keep the existing plan: change only what this decision needs (…), or ask me one short question if only I can decide. Never do the work of a specialist yourself. (…)
```

## Befintliga planer återanvänds

Ingen ny plan görs vid omförsök, agentbyte, reservbyte, återanslutning, omstart eller statusändringar. Runnern
arbetar vidare med den sparade planen och checkpointen, och Managern anropas inte i något av de fallen. **[fanns]
[test]** Omplanering begärs bara vid en beslutspunkt, och frågan säger då uttryckligen "Keep the existing plan: change
only what this decision needs". **[test] [körning M3]**

## Säker återställning

- Efter en omstart startar ingen uppgift av sig själv. En uppgift som arbetade när appen stängdes (okänt utfall) blir
  `stopped` och fortsätter först när användaren trycker Retry, från sin checkpoint. **[fanns] [test]**
- Färdiga uppgifter körs aldrig om. **[fanns] [test]**
- Nytt: varför en uppgift var blockerad sparas. En uppgift som väntade på en annan följer nu med vid Retry även efter
  en omstart. Tidigare blev den "egen blockerare" och följde inte med. Redan ställda beslutspunkter ställs inte igen.
  **[test]**
- Två omförsök samtidigt: det ena körs och det andra nekas (`retry` i runnern, `retrying` i tjänsten). **[fanns]
  [test]**
- Filreservationer: en körning som tappar sin reservation skriver ingenting (`authorize` före varje skrivning, nu även
  före agentanropet). Teamkamraternas reservationer och delade anspråk förnyas och släpps av den befintliga
  `RunClaims`/`Lease`. Det som inte släpps vid ett krasch löper ut av sig självt (TTL 120 s). **[fanns]**
- **Inte verifierat:** att en agentprocess som fortsätter efter ett oväntat avslut av appen inte skriver något. Runnern
  skriver alla filer själv, så en kvarlämnad CLI-process kan inte publicera något. Men processen avslutas inte
  uttryckligen vid krasch, bara vid `before-quit`. **[kod]**

## Multiplayer

Ingen ny synkronisering har lagts till. Den befintliga Manager Bridge, `SharedTaskCoordinator` (delade anspråk per
uppgift) och `Coordinator` (reservation av sökvägar med lease) används. Två användares agentteam kan inte få
motstridiga reservationer, eftersom servern reserverar atomiskt vid start (befintliga tester: `reservations.test.ts`,
`shared-tasks.test.ts`, `two-managers.pg.test.ts`). Fas 5 lägger bara till att uppgiftens anspråk och lease bekräftas
innan agenten anropas. **[fanns] [test]**

## Verifiering

| Krav | Resultat | Belägg |
|---|---|---|
| Specialistflöde med kö, status, beroenden och reservationer | Tre uppgifter, en Developer: t2 köades och t3 väntade på t1 och t2. Alla godkändes, 6 reservationskontroller och 0 Manager-anrop | [körning M2] [test] |
| Noll extra Manager-anrop för rutinövergångar efter planering | 0 i M1, M2 och M3 (utom beslutspunkten i M3) | [körning] [test] |
| Samtidiga tilldelningar, dubbla händelser, återanslutning | 20 identiska teamändringar under körningen och ett andra `start()`: varje uppgift startade en gång, `duplicates: 0` | [test] [körning M2: 10 ändringar] |
| Blockerad uppgift går vidare när beroendet eller reservationen löses | Teamet ändras under körningen och uppgiften med dess beroende kör. Reservationen släpps, Retry, och uppgiften kör | [test] |
| Tillåtet omförsök | Granskningen nekade en gång och godkände i försök 2, med fynden i prompten | [test] |
| Uppnådd körbudget | `maxCalls 3`: `failed` med `limit` och exakt 3 anrop, ingen beslutspunkt (användaren beslutar) | [test] |
| Behörig reservagent | Reserven utan skrivbehörighet hoppades över (0 anrop) och den behöriga tog över | [test] |
| Reservagent vid upptagen ordinarie | Köades och reserven fick 0 anrop. Vid kvotgräns tog samma reserv över | [test] |
| Återkallad behörighet före nytt försök | Uppgiften blockerades och inget andra arbetsanrop gjordes | [test] |
| Isolerad blockerare | Databasuppgiften blockerades och API-uppgiften väntade, medan sidfoten gjordes och godkändes | [körning M3] [test] |
| Blockerare som kräver Manager-beslut | Managern fick uppgift, blockerare, väntande uppgift och beslut, och frågade användaren med två alternativ i stället för att göra arbetet | [körning M3] |
| Upprepade statusuppdateringar | Samma blockerare efter Retry gav inget nytt anrop (`fresh: false`). Nya fynd gav ett nytt anrop | [test] [körning M3: Retry nekad före anrop] |

## Mätning

Källa: `completed.usage` som adaptern rapporterar. Varje körning gjordes en gång. *In* omfattar cachade token.
Mätskriptet låg i sessionens scratchpad och checkades inte in, samma upplägg som i fas 1 och 4.

| | M1 liten koduppgift (= fas 4 B2) | M2 kö + beroenden + reservationer | M3 isolerad blockerare + beslut |
|---|---|---|---|
| Plan | Managern | Fast plan | Fast plan |
| Team | Utvecklare (Codex), Granskare (Claude) | Utvecklare och Granskare (Claude Haiku) | Utvecklare och Granskare (Claude Haiku), ingen Database |
| Manager-anrop, initial planering | 1 | 0 | 0 |
| Manager-anrop under specialistarbete | 0 | 0 | 0 |
| Manager-anrop för rutinövergångar | 0 | 0 | 0 |
| Manager-anrop vid beslutspunkter | 0 | 0 | 1 |
| Specialistanrop | 2 (1 arbete, 1 granskning) | 6 (3 + 3) | 2 (1 + 1) |
| Manager in / ut | 4 182 (1 635) / 661 | – | 4 750 (1 635) / 509 |
| Specialister in / ut | 23 297 (15 881) / 971 | 25 088 (14 628) / 2 715 | 7 939 (6 502) / 637 |
| Totalt per slutförd uppgift | 29 111 (1 uppgift) | 9 268 (27 803 / 3) | 13 835 (1 slutförd; beslutet ingår) |
| Dubbla eller onödiga starter | 0 | 0 | 0 (Retry av den blockerade nekades före anrop) |
| Tid | 38,9 s (Manager 8,9 s) | 26,9 s | 11,7 s körning, 23,7 s med beslut |
| Verifiering | Godkänd av Granskare | 3 av 3 godkända | Sidfoten godkänd. Managern frågade användaren |

M3 kördes två gånger. Första gången planerade Managern om databasuppgiften till Developer med en `.sql`-fil (4 740 /
616 token). Koden kräver databasförmåga för `.sql`, så uppgiften hade blockerats igen. Beslutsfrågan säger nu att
filerna avgör vilken förmåga som krävs, och i andra körningen frågade Managern användaren i stället (tabellen ovan).
Den nya gränsen på ett automatiskt anrop per användarmeddelande hade stoppat en sådan kedja efter första varvet.

**Jämförelse med fas 4 (direkt baslinje):**

- **B2, hel uppgift:** fas 4 hade Manager 4 769 / 652, 1 + 4 anrop och totalt 71 130 token. Fas 5 (M1) hade
  Manager 4 182 / 661, 1 + 2 anrop och totalt 29 111 token. Skillnaden kommer från specialisterna: i fas 4 bad
  Developer två gånger om `index.html` (två extra Codex-anrop med cirka 20 000 token var), i M1 inte alls. Fas 5
  ändrar varken planformatet eller specialistprompten, så skillnaden **kan inte tillskrivas fas 5**. Det är spridning
  mellan Managerns planer (en plan med filreferens eller utan). Managerns egna siffror ligger inom variationen.
- **B3, blockerad delegering:** i fas 4 blockerades hela körningen och inget arbete gjordes. Managern (5 569 / 1 452
  token per anrop) planerade eller lyfte blockeraren först när användaren frågade. I fas 5 (M3) gjordes det
  oberoende arbetet (2 specialistanrop), och Managern fick ett kortare beslutsanrop (4 740–4 750 / 509–616 token)
  automatiskt, en gång.
- **Rutinövergångar:** 0 Manager-anrop i fas 4 och fas 5. Fas 1 konstaterade redan att köer, reservationer och
  omförsök inte gav några Manager-anrop. Fas 5 behåller det och lägger till fler övergångar i kod (teamändring,
  reservation före start, ändrad fil, återkallad behörighet) utan att lägga till några anrop.

**Historisk referens, fas 1:** B2 hade Manager 6 789 / 859 och specialister 23 884 / 889 (2 anrop). M1 ligger nära
fas 1 för specialisterna och lägre för Managerns indata (fas 4:s kompakta kontext).

**Okända värden:** spridning mellan körningar (en körning per fall), cacheskrivning, kostnad i kronor och Codex som
Manager.

## Regressionstester (`orchestration.test.ts`, 18 st)

- Rutinflöde med kö, beroenden, reservationer och status: ett arbets- och ett granskningsanrop per uppgift och 0
  Manager-anrop.
- Samtidiga händelser och dubbel start: varje uppgift startar en gång per försök.
- Omstart: en uppgift med okänd status startar inte av sig själv. Två omförsök samtidigt ger ett. Orsaker och
  beslutspunkter sparas.
- Isolerad blockerare: den oberoende uppgiften körs och den beroende väntar. Managern frågas en gång med uppgift,
  blockerare, väntande uppgifter och beslut.
- Teamändring under körningen öppnar den blockerade uppgiften och dess beroende igen, utan Managern.
- Reservation före start (inget anrop förbrukas) och Retry när reservationen är fri.
- Omförsök inom gränsen, uppnådd budget, återkallad behörighet före nytt försök, utloggat verktyg mot
  leverantörsfel.
- Reservagenter: den utan behörighet hoppas över, en upptagen ordinarie aktiverar inte reserven, och Managern är
  aldrig reserv.
- Beslutspunkter: samma blockerare efter Retry ger inget nytt anrop och ny information ger ett. Nyckeln påverkas inte
  av försöksnummer, teamändring ger ny nyckel för `agent_missing`, och användarens begäran frågar igen.
- Eskaleringsgräns: högst ett automatiskt anrop per användarmeddelande, och samma blockerare i en senare körning
  frågar inte.
- Fönstret frågar inte medan körningen arbetar eller när körningen stoppats.

Fas 2:s, 3:s och 4:s tester går fortfarande igenom.

## Återstående verifiering

Från fas 2–4, oförändrat:

1. Manuell kontroll i appen: Manager-noden med Haiku och Sonnet, en statusfråga, en plan som startas, direktläge med
   team, Ask Anything med och utan team, samt blockerarens hjälptext.
2. Gemini, Copilot och en API-anslutning som Manager med team, mot riktiga verktyg.
3. Spärren i körningen mot riktig Codex och Claude, med ett fall där modellen faktiskt försöker använda ett verktyg.
4. Återupptagning efter omstart och reservbyte vid kvotgräns i en riktig körning (i dag bara testat).
5. Upprepade mätningar av hela teamkörningar (fas 5 körde varje fall en gång).
6. Fälten i agenteditorn ("Can do", "May") och `team:agents` från ett riktigt fönster.
7. Kö med AI-pool mot riktiga verktyg.
8. Granskning med säkerhetskrav mot riktiga verktyg med både Code Reviewer och Security Reviewer.
9. Att fönstret skickar `coordination` och `busy` från en riktig projektchatt.
10. Codex och Gemini som Manager med den kompakta prompten.
11. Långa projekt med många körningar.

Nytt i fas 5:

12. Det automatiska beslutsanropet från ett riktigt fönster (`App.jsx`). I mätningen byggdes det med fönstrets egna
    funktioner (`pendingDecisions`, `decisionMessage`, `coordinationFor`) och skickades genom `ChatService`.
13. Teams-körning med två användare där den ena får `reservation` med konflikt under körningen: beslutsfrågan, mot en
    riktig server.
14. Att en kvarlämnad CLI-process efter ett krasch avslutas (se Säker återställning).
15. En uppgift som blockerats för saknad agent öppnas bara medan körningen pågår. Efter körningens slut krävs Retry
    eller ett Manager-beslut, eftersom en körning annars aldrig skulle avslutas.

> Fas 6 är klar ([rapport](manager-fas6-strukturerad-kommunikation.md)). Den uppdaterade färdplanen och listan över
> återstående verifieringar finns där.

## Färdplan efter fas 5

| Fas | Innehåll, uppdaterat efter verifierade resultat |
|---|---|
| 1–4 | Klara |
| 5 Deterministisk orkestrering | Klar. 0 Manager-anrop för rutinövergångar i alla körningar. Ett anrop per verklig beslutspunkt, aldrig upprepat för samma blockerare. Oberoende uppgifter körs när en specialist saknas |
| 6 Format för specialistuppdrag, resultat och handoffs | Planer saknar ibland filreferenser, vilket ger extra kontextrundor och skillnaden mellan fas 4 B2 (4 specialistanrop) och fas 5 M1 (2). Managern känner inte till kodens regel att filerna avgör förmågan (M3, första körningen). Codex har cirka 15 000–20 000 token fast kontext per anrop |
| 7 Leverantörsoptimering | Specialisterna står för 80–90 % av en hel uppgift. Valet av verktyg och modell för specialister och granskare är den största återstående kostnaden |
