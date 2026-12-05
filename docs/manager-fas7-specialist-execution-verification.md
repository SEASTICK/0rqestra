# Lightweight Manager & Specialized Agent Architecture: fas 7, specialistkörning och verifiering

Datum: 2026-12-05. Gren: `universal-workspace-fas-4-6`. Bygger på fas [1](manager-fas1-granskning.md),
[2](manager-fas2-strikt-roll.md), [3](manager-fas3-rollbaserad-delegering.md), [4](manager-fas4-kompakt-kontext.md),
[5](manager-fas5-deterministisk-orkestrering.md) och [6](manager-fas6-strukturerad-kommunikation.md).

Märkning: **[test]** = permanent regressionstest; **[körning]** = mätt mot riktiga Claude Code 2.1.327 och Codex CLI
0.170.0 den 2026-12-05; **[UI]** = verifierat i det riktiga appfönstret (utvecklingsbygge med separat, tillfällig
användarkatalog, styrt med skärmverktyg); **[kod]** = finns i koden men har inte körts; **[ej verifierat]**.

Inget är committat. Dina ocommittade ändringar från fas 1–6 finns kvar; fas 7 ligger ovanpå dem.

## Sammanfattning

- **Parallellkörning fanns redan** (fas 3–5: kö, en uppgift per agent, `maxParallel` 4, reserv bara efter kvotgräns).
  Fas 7 lägger till det som saknades för att flera Developers ska kunna arbeta samtidigt utan att krocka:
  filanspråk per uppgift, spärr för *funktionella* beroenden mellan olika filer (importer och referenser), en
  deterministisk integrationskontroll av körningens samlade resultat, rebase av kompatibla redigeringar i kod,
  leverantörsgränser för samtidiga anrop och säker återanvändning av kontext när en uppgift startar igen.
- **Arkitekturbeslut: inga Git worktrees i teamkörningar.** Specialisterna har inga skrivverktyg i en teamkörning
  (Claude Code: `--tools ""`; Codex: skrivskyddad, tillfällig tråd). De lämnar filer som text, och huvudprocessen
  skriver allt, atomärt och med versionskontroll. Integrationspunkten finns alltså redan på ett ställe i en process.
  Egna arbetskopior skulle bara behövas för *Work directly* (en agent som själv redigerar), och det är inte en
  teamkörning.
- **Kvalitet:** fas 7 fångade en felaktig integration i 5 av 5 körningar (G), som fas 6 godkände i samtliga fall.
  0 felaktigt godkända verifieringar i fas 7. Det kostar fler anrop (G: +100 % token).
- **Token:** ingen generell besparing. Den enda påvisade besparingen är återanvänd kontext vid omstart av en uppgift
  (H: 5 → 4 anrop i alla 5 körningar, −24 % med Claude-team och −31 % med blandat team). Övriga skillnader ligger
  inom spridningen.
- **Mätningen visar var specialisternas token går:** Codex bär cirka 18 000 token fast kontext per anrop (96 % av
  indata), Claude Code Haiku cirka 4 100–4 400 (cirka 70 %). Granskaren får alla specialistens verktygsresultat en gång
  till; i en kodbasanalys (J) är det cirka 19 000 token per granskning. Det är identifierat men inte optimerat
  (se Rekommendationer).
- **I det riktiga fönstret** hittades och rättades tre fel: en beslutsfråga som gick åtta rundor och eskalerades,
  frågekort som inte slogs ihop när bara en agent angav alternativen, och ett kort som inte uppdaterades med nya
  frågare. Den nya detaljloggen fungerar i fönstret.
- **Codex var extremt långsamt under mätdagen** (första token efter 545 s för "Reply with OK"). Det ligger utanför
  0rqestra. Därför gjordes de upprepade jämförelserna med ett Claude-team, och det blandade teamet (Codex + Claude)
  redovisas separat.

## Befintlig funktionalitet före fas 7

| Område | Fanns före fas 7 |
|---|---|
| Flera agenter med samma roll | Ja (fas 3): kvalificering på förmåga och behörighet, prioritet, en uppgift per agent (`AgentLocks`), kö |
| Parallellkörning | Ja: schemaläggaren startar upp till `maxParallel` (4, upp till 8 med AI-pool) oberoende uppgifter |
| Reserv bara efter kvotgräns | Ja (fas 5), med test |
| Dubbla starter | Spärrade (fas 5, `inTask`) |
| Filversioner före skrivning | Ja (Universal Workspace fas 5): ett svar skrivs aldrig över en nyare version, uppgiften görs om |
| Unika leverabler per plan | Ja (`parsePlan`): två uppgifter i samma plan levererar aldrig samma fil |
| Teams-reservationer | Ja (fas 5): kontrolleras före agentanropet och före skrivning |
| Patchredigeringar | Ja: `<orqestra-edit>` med SEARCH/REPLACE, tillämpas i kod (`edits.ts`) |
| Granskarunderlag | Ja (fas 6): diff, appens kontroller, tidigare fynd |
| Delning av kontrakt | Ja (fas 6): `<orqestra-share>` till de uppgifter som behöver det, utan AI-anrop |
| Detaljlogg | Bara IPC (`access:run-details`), ingen vy |
| Sessioner | Varje anrop är en ny session (Claude `--no-session-persistence`, Codex `ephemeral: true`) |

Det som saknades: skydd mot att två *samtidiga* uppgifter rör filer som hänger ihop utan att vara samma fil, en
kontroll av det samlade resultatet, skydd när en uppgift får fler filer under körningen, leverantörsgränser,
tillståndet `blocked` i verifieringen, en vy för detaljloggen och mätning av var tokenen går.

## Implementerade förbättringar

### 7.1 Parallellkörning med flera Developers

- **Filanspråk per uppgift** (`FileClaims`): en uppgift håller sina filer från start till slut. Två samtidiga
  uppgifter skriver aldrig samma fil. **[test]**
- **Funktionella beroenden** (`readSet`, `clashWith`): en uppgift startar inte bredvid en uppgift som skriver en fil
  den bygger på: en fil i handoffens referenser, eller en fil som dess befintliga leverabler importerar. Det gäller
  även omvänt. Den väntar i kön med orsaken ("Queued: waiting for task t1, which changes or uses api.js"). Oberoende
  uppgifter fortsätter. **[test] [körning F]**
- **Arbetsområde som ändras under körningen**: får en uppgift fler filer (godkänd research namnger dem) som en annan
  uppgift håller, väntar den på den uppgiften innan den skriver (`whenFree`). Väntan i cirkel upptäcks och undviks, och
  då gäller versionskontrollen. **[test]**
- **Leverantörsgränser** (`ProviderGate`): högst 4 samtidiga anrop per körning till Claude och Codex (2 till Gemini,
  Copilot och Kimi; inställbart med `providerLimits`). Säger leverantören "too many requests", sänks gränsen med ett
  för resten av körningen, och samma försök görs igen utan att räknas som misslyckat (högst två gånger per uppgift).
  **[test]**
- Varje agent kör med sin egen leverantör och modell (oförändrat, nu med test för fyra Developers på två leverantörer
  och fyra modeller). Managern anropas aldrig för fördelning eller samordning. **[test] [körning]**

### 7.2 Säker arbetsyta och integration

- **Versionen av det uppgiften bygger på**: förutom de egna filerna kontrolleras nu även de filer uppgiften läste
  (referenser och bilagor) precis före skrivning. Har en parallell uppgift, en synk eller användaren ändrat ett
  API-kontrakt under arbetet görs uppgiften om på den nya versionen, i stället för att skriva kod mot det gamla.
  **[test]**
- **Kompatibla ändringar integreras i kod**: har en fil ändrats under arbetet och specialisten lämnade redigeringar
  (SEARCH/REPLACE) tillämpas de på den nya versionen. Passar alla redigeringar fortfarande skrivs resultatet utan ett
  nytt anrop, och verifieringen visar "Integrated on the newer version of …". Annars gör specialisten om uppgiften
  (konflikten går till en behörig specialist, aldrig till Managern). **[test]**
- **Integrationskontroll** (`integrationCheck`), utan AI: när körningen inte har något igång kontrolleras de skrivna
  kodfilerna tillsammans med projektets övriga filer som importerar dem. Varje relativ import måste peka på en fil, och
  varje namn som hämtas ur en projektmodul måste exporteras där (när det går att avgöra). Ett problem går tillbaka till
  den uppgift som ska rätta det: den importerande filens uppgift om körningen skrev den, annars uppgiften som ändrade
  den importerade filen. Det sker en gång, inom budgeten, med ny granskning. Utan rättelse misslyckas bara den
  uppgiften. Tidigare godkända filer lämnas orörda. **[test] [körning E, F, G]**
- **Användarens lokala ändringar**: ett svar som bygger på en äldre version skrivs aldrig över användarens ändring
  (fanns sedan tidigare, nu med test för både omgjord uppgift och blockerad uppgift). **[test]**

### 7.3–7.4 Kartläggning av token per leverantör

Varje anrop har nu promptens storlek och fördelning per sektion i användningsloggen (`promptChars`, `sections`;
bara storlekar, aldrig text): uppdrag, kodbas, verktygsresultat, skills, omförsök, återupptagning, ändringar, fynd,
kontroller och instruktioner. Fast leverantörskostnad uppskattas som rapporterade in-token minus promptens tecken / 4.

| Leverantör | Anrop | In-token per anrop | Varav prompt | Fast kontext (uppskattad) | Cachat |
|---|---|---|---|---|---|
| Codex (standardmodell) | 40 | 18 815 | ≈ 719 | ≈ 18 096 (96 %) | 75 % |
| Claude Code Haiku | 210 | 5 708 | ≈ 1 601 | ≈ 4 107 (72 %) | 50 % |

Vad 0rqestra kan och inte kan påverka:

- **Kan:** promptens egen storlek (instruktioner, uppdrag, bilagor, skills, verktygsresultat). Claude Code körs redan
  utan verktyg, MCP och plugins i teamkörningar (`--tools ""`, `--strict-mcp-config`, `--disallowedTools mcp__*`), så
  inga verktygsdefinitioner skickas.
- **Kan inte:** Codex fasta kontext (systemprompt och inbyggda verktygsdefinitioner, cirka 18 000 token) och Claude
  Codes systemprompt (cirka 4 000 token). Båda cachas av leverantören (75 % respektive 50 % cachade indata).
- Prompterna börjar redan med den stabila delen (roll och instruktioner), så leverantörens prefixcache fungerar.
  Ingen instruktion upprepar något som leverantören redan tillhandahåller.
- **Modellval ändras inte automatiskt** (krav). Mätningen visar ändå att val av leverantör per roll påverkar mest:
  samma uppgift kostar cirka 4 gånger fler in-token på Codex än på Claude Haiku. Valet är användarens.

### 7.5 Återanvändning av specialistsessioner

**Beslut: ingen återanvändning av leverantörssessioner.** Varje anrop är fortfarande en ny session. Skälen:

1. Analys: en återupptagen session skickar ändå hela historiken som indata (cachad). Ett omförsök med ny session
   skickar samma innehåll (handoff, senaste versionen, fynden), också till största delen cachat. Vinsten vore marginell.
2. Säkerhet: Claude Codes `--resume` och Codex icke-tillfälliga trådar sparar samtal på disk utanför 0rqestra. Det
   skapar risk för kontextläckage mellan projekt och agenter, och kräver att gamla behörigheter aldrig följer med.

**I stället: återanvändning av kontext i 0rqestra** (`ContextMemo`). När en uppgift startar igen (Retry, svar på en
fråga, omgjord efter integration eller ändrat gränssnitt) återanvänds projektfiler som specialisten fick på begäran,
om:

- filen är oförändrad (versionskontroll),
- agentens åtkomst är densamma (fingeravtryck av behörigheter och datoråtkomst; en återkallad behörighet gör all
  tidigare kontext oanvändbar),
- det är samma uppgift i samma körning (aldrig mellan uppgifter, körningar eller projekt).

Läsningar i beviljade mappar återanvänds aldrig, eftersom åtkomstkontrollen ska göras vid varje användning. Efter en
omstart av appen återanvänds ingenting, eftersom minnet bara finns i RAM. Ett fel rättades samtidigt: efter en omgjord
uppgift (ändrad fil) svarade körningen "it was answered above" på en ny förfrågan om innehåll som inte längre fanns i
handoffen. **[test] [körning H]**

### 7.6 Kodbasupptäckt

Befintliga vägar granskades: handoffens referenser, filnamn i uppdragstexten (fas 6), discovery-läge med sökning och
radutdrag i beviljade mappar, och Graphify när agenten har den skillen och en graf finns. Inget nytt indexeringssystem
infördes. Fas 7 använder importer och referenser (`readSet`) för att hitta funktionella beroenden. Det sker i kod,
utan att något skickas till modellen. Mätning (J, kodbasanalys i 26 filer): discovery kostar cirka 80 000–95 000 token
per uppgift, varav verktygsresultat cirka 76 000 tecken per anrop. Graphify jämfördes inte i fas 7 (ingen graf i
testprojektet). Jämförelsen från fas 5 gäller fortfarande.

### 7.7 Skills, plugins och connectors

- Skills laddas redan selektivt: bara de som handoffen namnger och som agenten har. Mätning (I, tre skills på cirka
  6 000 tecken vardera): 17 200 tecken skillinstruktioner (cirka 4 300 token) i arbetsanropet, ingenting i
  granskningen. **[körning I]**
- Plugins och connectors: i teamkörningar får specialisterna inga MCP-verktyg (Claude) och Codex sina egna inbyggda.
  Inga verktygsdefinitioner skickas från 0rqestra. Kostnaden kan därför inte variera mellan verktygskonfigurationer i
  en teamkörning, och den mättes inte.
- Behörigheter kontrolleras vid själva anropet (åtkomstkontrollen per läsning; ny test: en behörighet som återkallas
  under körningen nekas vid nästa läsning). Överlämningar kan inte utöka behörigheter (fas 6, oförändrat). **[test]**

### 7.8 Effektiva kodändringar

Patchredigeringar fanns redan. Fas 7 lägger till att de tillämpas på en nyare filversion när det går (rebase), och
att de kontrolleras mot rätt version. Jämförelsen patch mot hel fil från fas 5 (item 5, task D) gäller fortfarande.
I B (redigering av befintlig fil) använde modellerna redigeringsblock: 2 anrop, cirka 9 400 token med Claude-team och
cirka 24 300 med blandat team, i båda faserna.

### 7.9 Granskning och verifiering

- **Fyra tillstånd:** `passed`, `failed`, `blocked` (en kontroll som skulle ha körts men inte kunde: en granskare som
  inte svarade, eller ett samlat resultat som inte kan verifieras eftersom en uppgift inte gick igenom) och `not_run`.
  `isVerified` kräver ett godkännande och ingen misslyckad eller blockerad kontroll. **[test]**
- **Fel rättat (felaktigt godkänd):** en uppgift som krävde både kodgranskning och säkerhetsgranskning blev `done` när
  säkerhetsgranskaren inte svarade men kodgranskaren godkände. Nu blir den `unverified` med "Security review could not
  run". **[test]**
- Integrationskontrollen körs efter parallella kodändringar och körs om när en uppgift skriver igen. Misslyckade
  kontroller går till rätt specialist. Granskaren får redan diff, kontroller och tidigare fynd (fas 6). **[test]**
- Managern utför aldrig korrigeringar, granskning eller kodarbete. **[test]**

### 7.10 Kvarstående verifiering från fas 6

| Punkt | Resultat |
|---|---|
| Samma användarfråga från flera agenter i fönstret | **Verifierad [UI]**, efter tre rättelser (nedan): två agenter frågade "Which VAT rate should VAT be?" (den ena med alternativen i texten, den andra utan). Det blev ett kort, "File builder A (task t2), File builder A (task t1) asks you", med knapparna 12 och 25. Ett svar ("25") återupptog båda: `vat-a.js` = `export const VAT = 25;`, `vat-b.js` = `module.exports = { VAT }` med 25. "Finished, 2 of 2", inget Manager-anrop |
| *Forget this decision* från fönstret | **Verifierad [UI]**: kortet visar "You took this decision back; the next task that needs it asks again", beslutet är `revoked` på disk och finns kvar så efter omstart |
| Fyra Developers med olika leverantörer och riktiga verktyg | **Verifierad [körning]**: C med Developer 1 Codex, 2 Claude Haiku, 3 Codex, 4 Claude Haiku. Fyra arbetade samtidigt, 4 av 4 klara, i båda faserna och båda upprepningarna |
| Gränssnitt för detaljloggen | **Implementerad och verifierad [UI]**: *Detailed log* i körningskortet. Den visar resultat per uppgift med verifieringens fyra tillstånd, integrationskontrollen, varje agentsvar och varje anrop med token. Den läses med befintliga `access:run-details` (bara projektets eget fönster) och skickas aldrig till Managern |

**Fel som det riktiga fönstret hittade, nu rättade** (med regressionstest):

1. **Beslutsfrågan gick åtta rundor och eskalerades.** Planens text ("ask the user …") gavs som svar på agentens
   beslutsförfrågan, och nästa förfrågan fick "it was answered above". Nu går en beslutsfråga som ställs igen direkt
   till användaren som ett kort.
2. **Alternativ i frågetexten** ("Which currency should CURRENCY be? Options: EUR, SEK") lästes inte ut. Nu läses de
   ut med kod (`optionsFromText`), så kortet får knappar och frågetexten blir densamma. En väntande fråga med samma
   normaliserade text slås ihop även när bara den ena agenten angav alternativen.
3. **Kortet uppdaterades inte med en ny frågare.** Fönstrets effekt lyssnade bara på antalet frågor, inte på antalet
   frågare. Nu uppdateras kortet.

Dessutom visar kortet "Saved. No task was waiting for this answer; Retry the task to use it." när ett svar inte
återupptog något. Tidigare markerades kortet tyst som besvarat.

## Ändrade filer

| Fil | Ändring |
|---|---|
| `apps/desktop/src/main/team/execution.ts` (ny) | `writeSet`, `readSet`, `importSpecifiers`, `resolveImport`, `clashWith`, `FileClaims`, `exportsOf`, `importedNames`, `integrationCheck`, `ProviderGate`, `CONCURRENCY_ERROR`, `ContextMemo`, `accessFingerprint`, `sectionSizes` |
| `apps/desktop/src/main/team/runner.ts` | Spärr för samtidiga uppgifter med samma eller beroende filer, filanspråk, leverantörsgräns i `ask`, versionskontroll av lästa filer, rebase av redigeringar, integrationssteg (`integrate`), granskningstäckning (`blocked`), återanvänd kontext, promptsektioner, `integration`-händelse och `parallel`-statistik i `run-finished`, rättelser av beslutsfrågor |
| `apps/desktop/src/main/team/mission.ts` | `blocked` i `VerificationState`, `blockedChecks`, `isVerified`, `blocked` i statusraden |
| `apps/desktop/src/main/team/communication.ts` | `optionsFromText`, `withoutOptions`, sammanslagning av samma fråga med och utan alternativ |
| `apps/desktop/src/main/team/usage-ledger.ts` | `promptChars`, `sections`, `byTool` |
| `apps/desktop/src/main/access/access-service.ts` | Integrationsresultatet sparas med körningens resultat |
| `apps/desktop/src/ui/TeamRun.jsx`, `App.jsx`, `live-chat.mjs`, `livechat.css` | *Detailed log* (`RunDetails`), raden för integrationskontrollen, `integrationOf`, `blocked` i fönstrets resultat, rättad uppdatering av frågekort, besked när ett svar inte återupptog något |
| `apps/desktop/src/main/team/execution.test.ts` (ny) | 29 regressionstester |
| `apps/desktop/src/main/team/communication.test.ts` | 2 tester: två svar efter varandra, och ett svar under ett pågående omförsök |
| `docs/manager-fas7-specialist-execution-verification.md` (ny) | Den här rapporten |

## Regressionstester (7.11)

| Krav | Test |
|---|---|
| Separata modeller för Manager och specialister | `execution.test.ts`: fyra Developers med fyra modeller; granskaren behåller sin; Managern anropas aldrig |
| Flera specialister med samma roll / fyra samtidiga oberoende uppdrag | samma test, start inom 25 ms; 1, 2 och 4 Developers (samtidiga arbetsanrop = antal Developers) |
| Filkonflikter mellan agenter | `FileClaims`; samma fil (`clashWith` "file") |
| Funktionella beroenden mellan olika filer | importerande fil och referens (`clashWith` "dependency"); TeamRun-test där t2 väntar på t1 och t3 kör bredvid |
| Ändrade API-kontrakt under arbetet | referensfil ändras under arbetet: uppgiften görs om på den nya versionen |
| Otillgängliga modeller och behöriga reservagenter | fas 5: `backup.test.ts`, `orchestration.test.ts`; fas 7: upptagen Developer tar inte reservens arbete |
| Leverantörernas samtidighetsgränser | `ProviderGate`; TeamRun med gräns 2 och en "too many concurrent requests"-vägran |
| Återkallade verktygsbehörigheter | datoråtkomst återkallad under körningen nekas vid läsningen |
| Säker återanvändning av specialistsessioner | återanvänd vid oförändrad fil; ej vid ändrad fil; ej vid ändrad åtkomst; ej mellan uppgifter |
| Föråldrad projektkontext | ändrad fil gör tidigare kontext ogiltig; ändrad referens ger omgjord uppgift |
| Kontextisolering mellan projekt | två arbetsytor: projekt 2 ser inget av projekt 1 |
| Misslyckad integration | rättad efter en återlämning (godkänd igen); ej rättad: bara den uppgiften misslyckas, tidigare filer orörda |
| Godkänd, misslyckad, blockerad, utebliven verifiering | `isVerified`; säkerhetsgranskning som inte kunde köras blir `blocked` och `unverified` |
| Korrigering efter misslyckad granskning | fynden når författaren; granskaren får tidigare fynd |
| Appomstart under parallellkörning | stopp efter två klara av fyra; återställd körning gör bara de övriga |
| Bevarande av användarens lokala ändringar | svar på gammal version skrivs inte över; utan försök kvar blir uppgiften blockerad med användarens version kvar |
| Manager utför aldrig specialistarbete | fas 2 (`manager-role`) och fas 7 (inga anrop till Managern i någon teamkörning) |
| Sololäget fungerar som tidigare | direkt förfrågan utan plan: ett anrop, inget integrationssteg |
| Fönstrets fel | samma beslutsfråga från två agenter ger ett kort med båda och alternativen; svaret når båda |

## Benchmark (7.12)

**Uppställning.** Appens `TeamRun` kördes med de riktiga adaptrarna. Fas 6 är en kopia av källkoden före fas 7
(ocommittad, tagen innan arbetet började) och fas 7 den nya koden, båda kompilerade separat. Planerna var fasta
(ingen Manager-planering), och modeller, behörigheter, acceptanskriterier och kvalitetskontroller var desamma.
Integrationskontrollen kördes i efterhand på båda faserna, så att samma kvalitetsmått gäller. Mätskriptet låg i
scratchpad, inte i repot.

- **Claude-team** (huvudjämförelsen): Developers och granskare Claude Code Haiku, forskare Claude Haiku.
  3 upprepningar per konfiguration och fas.
- **Blandat team**: Developer 1 och 3 Codex, 2 och 4 Claude Haiku, granskare Claude Haiku. 1–2 upprepningar.
  Tiderna är störda: Codex hade cirka 9 minuters kö per anrop under delar av dagen (mätt: första token efter 545 s
  för "Reply with OK"), och en del körningar gick samtidigt med Claude-teamets. Tokenräkningen påverkas inte.

Scenarier: **A** enkel ändring (1 Developer, ingen granskare); **B** redigering av befintlig fil med granskare;
**C** fyra oberoende moduler med 1, 2 och 4 Developers; **E** två uppgifter med ett gemensamt beroende; **F** två
uppgifter där den enas fil importerar den andras (ingen planerad ordning); **G** planen ger motstridiga namn
(`formatAmount` mot `formatPrice`), så integrationen måste misslyckas; **H** en uppgift som avbryts av en kvotgräns
(framkallad av mätskriptet på ett riktigt svar) efter att ha begärt en fil, och sedan körs om; **I** tre skills;
**J** kodbasanalys i 26 källfiler.

### Claude-team, 3 upprepningar (medel, ± = halva spridningen)

| Scenario | Devs | Fas | In (cache · ocachat) / ut | Totalt | AI-anrop (arbete/granskning) | Manager | Tid (median) | Kö-väntan | Max samtidigt | Konflikter | Omförsök | Kontextförfr. | Dubbletter | Integration | Status |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| A | 1 | fas 6 | 3 957 (2 977 · 980) / 306 | 4 263 | 1 (1/0) | 0 | 4 s | 0 | 1 | 0 | 0 | 0 | 0 | not_run | unverified (ingen granskare) |
| A | 1 | fas 7 | 3 961 (3 246 · 715) / 247 | 4 208 | 1 (1/0) | 0 | 5 s | 0 | 1 | 0 | 0 | 0 | 0 | not_run | unverified (ingen granskare) |
| B | 1 | fas 6 | 9 691 (6 324 · 3 367) / 1 343 | 11 034 (en körning 14 477 med underkänd granskning) | 2,3 | 0 | 13 s | 0 | 1 | 0 | 0,3 | 0 | 0 | not_run | done |
| B | 1 | fas 7 | 8 311 (5 829 · 2 482) / 1 050 | 9 361 | 2 | 0 | 12 s | 0 | 1 | 0 | 0 | 0 | 0 | not_run | done |
| C | 1 | fas 6 | 32 860 (21 996 · 10 864) / 7 846 | 40 706 | 8 (4/4) | 0 | 37 s | 50 s | 1 | 0 | 0 | 0 | 0 | not_run | 4/4 done |
| C | 1 | fas 7 | 32 895 (23 242 · 9 653) / 7 527 | 40 422 | 8 (4/4) | 0 | 39 s | 51 s | 1 | 0 | 0 | 0 | 0 | not_run | 4/4 done |
| C | 2 | fas 6 | 32 843 (23 242 · 9 601) / 7 180 | 40 024 | 8 (4/4) | 0 | 35 s | 16 s | 2 | 0 | 0 | 0 | 0 | not_run | 4/4 done |
| C | 2 | fas 7 | 32 795 (23 242 · 9 553) / 6 914 | 39 709 | 8 (4/4) | 0 | 34 s | 15 s | 2 | 0 | 0 | 0 | 0 | not_run | 4/4 done |
| C | 4 | fas 6 | 32 894 (22 934 · 9 961) / 7 199 | 40 093 | 8 (4/4) | 0 | 33 s | 0 | 4 | 0 | 0 | 0 | 0 | not_run | 4/4 done |
| C | 4 | fas 7 | 32 877 (23 242 · 9 635) / 7 410 | 40 287 | 8 (4/4) | 0 | 33 s | 0 | 4 | 0 | 0 | 0 | 0 | not_run | 4/4 done |
| E | 2 | fas 6 | 24 990 (15 457 · 9 533) / 3 709 | 28 700 | 6 (3/3) | 0 | 29 s | 0 | 2 | 0 | 0 | 0 | 0 | passed | 3/3 done |
| E | 2 | fas 7 | 24 902 (15 518 · 9 384) / 3 435 | 28 337 | 6 (3/3) | 0 | 26 s | 0 | 2 | 0 | 0 | 0 | 0 | passed | 3/3 done |
| F | 2 | fas 6 | 16 533 (10 357 · 6 176) / 1 602 | 18 136 | 4 (2/2) | 0 | 20 s | 0 | 1 | 0 | 0 | 0 | 0 | passed | 2/2 done |
| F | 2 | fas 7 | 16 432 (10 926 · 5 506) / 1 527 | 17 959 | 4 (2/2) | 0 | 20 s | 0 | 1 | 0 | 0 | 0 | 0 | passed | 2/2 done |
| G | 2 | fas 6 | 16 086 (11 758 · 4 329) / 2 679 | 18 765 | 4 (2/2) | 0 | 19 s | 0 | 2 | 0 | 0 | 0 | 0 | **failed** | 2/2 **done (felaktigt)** |
| G | 2 | fas 7 | 33 095 (22 300 · 10 795) / 4 822 | 37 917 | 8 (4/4) | 0 | 41 s | 0 | 2 | 0 | 1 | 0 | 0 | **failed** | t1 done, **t2 failed (korrekt)** |
| H | 1 | fas 6 | 16 456 (11 135 · 5 321) / 2 003 | 18 459 | 5 (4/1) | 0 | 28 s | 0 | 1 | 0 | 0 | 2 | 0 | not_run | done |
| H | 1 | fas 7 | 12 419 (8 144 · 4 275) / 1 669 | 14 088 | 4 (3/1) | 0 | 23 s | 0 | 1 | 0 | 0 | 1 | 0 | not_run | done |
| I | 1 | fas 6 | 13 457 (8 986 · 4 471) / 1 557 | 15 014 | 2 (1/1) | 0 | 12 s | 0 | 1 | 0 | 0 | 0 | 0 | not_run | done |
| I | 1 | fas 7 | 13 397 (11 041 · 2 356) / 1 514 | 14 911 | 2 (1/1) | 0 | 13 s | 0 | 1 | 0 | 0 | 0 | 0 | not_run | done |
| J | 1 | fas 6 | 172 026 (11 884 · 160 143) / 11 117 | 183 143 (en körning 358 910, failed) | 4,3 | 0 | 50 s | 0 | 1 | 0 | 0,7 | 7 | 0 | not_run | 2 done, 1 failed |
| J | 1 | fas 7 | 73 779 (8 633 · 65 146) / 6 726 | 80 505 | 3 (2/1) | 0 | 44 s | 0 | 1 | 0 | 0 | 6 | 0 | not_run | 3/3 done |

Fullständig tabell med cachade och ocachade token per körning finns i mätningens råfil (scratchpad,
`res-claude.jsonl`). Kolumnen "Konflikter" räknar köade krockar och omgjorda uppgifter på grund av ändrade filer.
I F blev den 0 i båda faserna eftersom uppgifterna redan körde efter varandra (en Developer var ledig i taget, och
granskaren blev flaskhalsen). Spärren är verifierad med tester.

### Blandat team (Codex + Claude), token

| Scenario | Fas 6 → fas 7 (totalt, medel) | Anrop | Integration |
|---|---|---|---|
| A | 19 614 → 19 616 | 1 → 1 | – |
| B | 24 415 → 24 345 | 2 → 2 | – |
| C 1 / 2 / 4 Devs | 98 544 → 99 136 / 62 822 → 69 170 / 69 922 → 69 353 | 8 → 8 | – |
| E | 58 996 → 58 793 | 6 → 6 | passed |
| F | 48 378 → 48 414 | 4 → 4 | passed |
| G | 33 070 → 90 367 | 4 → 9,5 | failed i båda; fas 6 godkände, fas 7 underkände t2 |
| H | 63 626 → 43 840 (−31 %) | 5 → 4 | – |
| I | 27 941 → 28 056 | 2 → 2 | – |
| J | 140 423 → 95 133 | 4 → 3 | – |

C med 2 Developers skiljer sig mellan faserna eftersom fördelningen mellan Codex och Claude avgörs av vilken agent som
är ledig. Fas 6-körningarna lade 1 av 4 uppgifter på Codex, fas 7-körningarna 2. Det är ingen effekt av fas 7.

### Slutsatser som mätningarna stöder

- **Kvalitet (G):** fas 7 hittade felet i alla 5 körningar (3 Claude, 2 blandade) och underkände uppgiften efter en
  misslyckad återlämning. Fas 6 godkände samma trasiga resultat i alla 5. Kostnad: +102 % token och 4 extra anrop,
  eftersom planen själv var motstridig och specialisten följde planen även i omförsöket. Rätt nästa steg är ett
  beslut (Managern eller användaren ändrar planen), inte fler försök.
- **Återanvänd kontext (H):** 5 → 4 anrop i alla 5 körningar (en kontextrunda mindre), −24 % (Claude) och −31 %
  (blandat). Mekanismen är tydlig: `contextReused` = 1 i varje fas 7-körning. Scenariot har en framkallad avbrytning,
  så effektens storlek i vanlig användning beror på hur ofta uppgifter startas om.
- **Ingen påvisad tokenförändring** i A, C, E, F och I (skillnader på 0,1–1,3 %, inom spridningen). Fas 7 lägger inte
  till någon prompttext i vanliga körningar.
- **B och J:** de lägre medelvärdena i fas 7 kommer från enstaka avvikande fas 6-körningar (B: en underkänd granskning
  i en av tre; J: en körning med 7 anrop som misslyckades och en med 5). Medianerna är nästan lika. Det är inte en
  påvisad effekt av fas 7.
- **Parallellism:** 1 → 2 → 4 Developers gav 37–39 s → 34–35 s → 33 s (C, Claude). Kö-väntan föll från cirka 50 s till
  0 s, men den totala tiden föll bara cirka 12 %, eftersom teamet har **en granskare** som tar en granskning i taget.
  Fyra parallella utvecklaruppgifter köar alltså vid granskningen. Med det blandade teamet var 2 och 4 Developers
  klara på 34–37 s när Codex svarade normalt.
- **Managern:** 0 anrop i alla 109 körningar. 0 dubbla starter, 0 dubbla arbetsmoment.
- **Optimeringar utan förbättring:** leverantörsgränsen och filanspråken ändrade varken token eller tid i scenarierna
  (de skyddar mot fel). Promptsektionerna lägger inte till något i prompten.

## Var specialisternas token går (7.3)

Promptsektioner, Claude-team, fas 7, summa över körningarna (tecken):

| Sektion | Andel | Kommentar |
|---|---|---|
| Verktygsresultat, arbete | 28,8 % | Nästan bara J (discovery): cirka 76 500 tecken per körning |
| Verktygsresultat, granskning | 28,7 % | **Dubblerad kontext:** granskaren får samma verktygsresultat som specialisten ("Details you asked for") |
| Instruktioner, arbete och granskning | 20,0 % | Fast text per anrop, cirka 1 400 tecken (arbete) och 750–1 450 (granskning) |
| Skills | 6,4 % | Bara I: cirka 17 200 tecken per arbetsanrop |
| Ändringar (diff) till granskaren | 5,6 % | |
| Uppdrag | 7,2 % | |
| Kontroller, fynd, omförsök, kodbas | < 3 % var | |

- **Identifierad duplicering:** i J får granskaren 76 515 tecken (cirka 19 000 token) verktygsresultat som
  specialisten redan fick. Granskaren behöver underlag för att kontrollera fakta, så att ta bort det utan en
  kvalitetsmätning vore fel. Rekommendation för fas 8: skicka granskaren bara de utdrag som specialisten citerar i sin
  brief, med möjlighet att begära mer, och mät kvaliteten A/B.
- **Onödigt stora verktygsresultat:** discovery-läsningar är redan begränsade till radutdrag. Inga andra stora resultat
  sågs.
- **Leverantörens fasta kontext dominerar ändå** för Codex: 96 % av indata per anrop.

## Acceptanskriterier (7.13)

| Kriterium | Resultat |
|---|---|
| 0 specialistuppgifter utförda av Manager | Uppfyllt **[test] [körning] [UI]** |
| 0 obehöriga verktygsanrop | Uppfyllt: behörighet kontrolleras vid varje läsning; återkallad åtkomst nekas **[test]** |
| 0 dubbla uppgiftsstarter | Uppfyllt: `duplicates` = 0 i alla 109 körningar **[test] [körning]** |
| 0 okontrollerade filkonflikter | Uppfyllt: filanspråk, beroendespärr, versionskontroll av egna och lästa filer **[test]** |
| 0 förlorade användarändringar | Uppfyllt **[test]** |
| 0 kontextläckage mellan projekt | Uppfyllt **[test]**; ingen leverantörssession återanvänds |
| 0 extra Manager-anrop för rutinmässig samordning | Uppfyllt: 0 Manager-anrop i körningarna; frågan i fönstret gick till kortet **[körning] [UI]** |
| 0 nya onödiga AI-lager | Uppfyllt: allt i fas 7 är vanlig kod |
| 0 felaktigt godkända verifieringar | Uppfyllt i fas 7 (G: 0 av 5); två fel som kunde ge felaktigt godkännande rättades (saknad säkerhetsgranskning, trasig integration) **[test] [körning]** |
| 100 % av obligatoriska kvalitetskontroller bibehållna | Uppfyllt; integrationskontrollen tillkommer |
| Lägre specialisttoken där det går utan kvalitetsförlust | Delvis: −24 till −31 % vid omstart (H); annars ingen påvisad förändring |
| Kortare tid för parallelliserbara uppgifter | Delvis: kö-väntan försvann med 4 Developers, men en enda granskare begränsar till cirka −12 % |
| Mindre duplicerad kodbasanalys | Delvis: omstartad uppgift läser inte om oförändrade filer; dubbleringen till granskaren är kvar |
| Färre onödiga AI-anrop | Delvis: H −1 anrop; beslutsfrågan i fönstret gick från upp till 9 anrop och ett Manager-ärende till 2 anrop och ett kort |

## Faktiska testresultat

- Nya tester: `execution.test.ts` 29, `communication.test.ts` +2. Felet med beslutsfrågan är bekräftat: testet faller
  utan rättelsen och går igenom med den.
- Hela sviten (`npx vitest run`): **1 415 godkända**, 19 överhoppade, 12 som faller. De 12 är samma Windows-`EPERM`
  för symlänkar och temp som i fas 1–6, i sju filer som fas 7 inte har rört (`products`, `npm-shim`, `text-cli`,
  `sandbox`, `history`, `team` (symlänktestet), `tool-engine`).
- `npm run typecheck`: rent. `npm run lint`: rent.
- Fas 1–6:s tester går fortfarande igenom. Inga befintliga förväntningar behövde ändras.

## Kvarstående blockerare

1. **Codex-latens utanför 0rqestra:** under mätdagen köade Codex cirka 9 minuter per anrop i perioder. 0rqestra har
   en tidsgräns på 10 minuter per Codex-anrop men ingen varning för en tyst kö (Claude har 90 s). En sådan varning bör
   läggas till, men inte i den här fasen.
2. **En granskare per team är flaskhalsen** för parallella uppgifter (se Benchmark).
3. **Dubblerade verktygsresultat till granskaren** (cirka 19 000 token per granskning vid kodbasanalys). Kräver en
   kvalitetsmätning innan det ändras.
4. **Benchmarkbygget av fas 7** gjordes före de tre rättelserna från fönstret. Rättelserna rör bara frågeflödet, som
   inget benchmarkscenario använder.
5. Integrationskontrollen förstår JavaScript- och TypeScript-importer. Andra språk (Python, SQL-scheman) får `not_run`
   från den.

## Rekommendationer för fas 8

- Flera granskare, eller en granskare per leverantör ur AI-poolen, så att parallella uppgifter inte köar vid
  granskningen.
- Kortare underlag till granskaren vid stora verktygsresultat (citerade utdrag, begär mer vid behov), med en
  A/B-mätning av kvaliteten.
- Varning för en tyst Codex-kö och möjlighet att flytta uppgiften till en ledig agent.
- När integrationen misslyckas på grund av en motstridig plan (G): beslutspunkt till Managern direkt, i stället för
  ett omförsök som inte kan lyckas.
- Integrationskontroll för fler språk (Python-importer, SQL-scheman mot kod), och att köra projektets godkända tester
  som en del av den.

## Uppdaterad färdplan

| Fas | Innehåll |
|---|---|
| 1–6 | Klara |
| 7 Specialistkörning och verifiering | Klar: parallellkörning med filanspråk och beroendespärr, integration i kod (rebase och kontroll), leverantörsgränser, återanvänd kontext, fyra verifieringstillstånd, detaljloggvy, tokenkartläggning per leverantör. Verifierad med riktiga modeller (109 körningar) och i appfönstret. Tokenbesparing bara vid omstart (H); kvalitet förbättrad (G) |
| 8 (förslag) | Granskningskapacitet för parallellt arbete, kortare granskarunderlag med kvalitetsmätning, hantering av leverantörslatens, integration för fler språk och projektets tester |
