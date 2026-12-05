# Lightweight Manager & Specialized Agent Architecture: fas 7.1, granskningsoptimering och prestanda

Datum: 2026-12-05. Gren: `universal-workspace-fas-4-6`. Bygger direkt på
[fas 7](manager-fas7-specialist-execution-verification.md) (och fas 1–6).

Märkning: **[test]** = permanent regressionstest; **[körning]** = mätt mot riktiga Claude Code 2.1.327 och Codex CLI
0.170.0 den 2026-12-05; **[UI]** = verifierat i det riktiga appfönstret (utvecklingsbygge, separat tillfällig
användarkatalog); **[kod]** = implementerat men inte kört; **[ej verifierat]**.

Inget är committat. Dina lokala ändringar från fas 1–7 finns kvar.

Ytterligare märkning för slutverifieringen: **[UI-sim]** = verifierat i det riktiga appfönstret genom appens ordinarie
körväg, men med **simulerade** leverantörer. `ORQESTRA_CLAUDE_BIN` pekade på en kontrollerad simulerad Claude-CLI
(fasta svar och fördröjningar, inga AI-anrop), och `ORQESTRA_CODEX_BIN` på den befintliga simulerade Codex-CLI:n i läget
"inte inloggad". En **[UI-sim]**-körning räknas aldrig som verifierad med en riktig AI-modell.

## Status efter slutverifieringen

**Fas 7.1 är fullständigt verifierad för alla obligatoriska krav.** Kvarvarande avvikelser är antingen krav som testats
och förkastats på grund av sämre resultat (kompakt och anpassat granskningsunderlag) eller krav som inte gäller 0rqestras
arkitektur. Varje avvikelse är redovisad i kravtabellen (avsnitt S4).

### S1. Slutverifiering i appfönstret

Två körningar med simulerade leverantörer **[UI-sim]**. Teamet: 4 Developers, granskaren Fresh eyes, säkerhetsgranskaren
Security check, och Reviewer 2 på Codex (ej tillgänglig, eftersom den simulerade Codex-CLI:n inte var inloggad). Den
simulerade planen hade fyra uppgifter: en vanlig, en där utvecklaren är tyst i 75 s (långsam leverantör), och en med
krav på kod- och säkerhetsgranskning, där den första kodgranskningen underkänner och säkerhetsgranskarens verktyg
misslyckas.

| Krav | Resultat |
|---|---|
| Granskningsköer visas korrekt | **Verifierat [UI-sim]**, efter en rättelse (se nedan). a.js och d.js visades som **"Review queued"** och b.js som **"In review"** samtidigt. 13 s senare hade a.js gått över till "In review" och b.js till "Done" |
| Flaskhalsvarning i körningskortet | **Verifierat [UI-sim]**: "Review capacity: Reviews waited 17 s on average for a free reviewer (2 of 7 reviews …). Another agent with the review capability would let reviews run side by side." |
| Långsamt leverantörsanrop på rätt uppgift | **Verifierat [UI-sim]**: på "Write c.js (slow provider)": "Builder D (Claude Code, haiku) has not answered for 60 s; the provider is still working on it." Ingen annan uppgift fick raden |
| Varningar försvinner när problemet är löst | **Verifierat**. Raden om långsamt anrop försvann när c.js fick svar och gick till granskning **[UI-sim]**. Flaskhalsbeskedet visas inte när granskarna räcker: fönsterkörningen med två granskare **[UI, riktiga modeller]** och benchmarkkonfigurationerna 2 × 2 och 4 × 4 **[körning]** hade inget besked |
| Samma varning visas inte upprepat | **Verifierat [UI-sim] [test]**: flaskhalsbeskedet en gång per körning och sort, raden om långsamt anrop en gång per anrop, och "1 request was slow to answer" en gång efter körningen |
| Detaljloggen: agent, modell, leverantör, token, tider | **Verifierat**. Riktiga modeller **[UI]**: "t4 · review · Reviewer 2 · Codex · gpt-6.2-sol · completed · in 13680 (cached 0) / out 61 · first output 4.0 s, total 4.2 s". Simulerat **[UI-sim]**: "t3 · worker · Builder D · Claude Code · haiku · … first output 75.1 s, total 75.1 s"; den misslyckade säkerhetsgranskningen "failed · in – / out –" |
| Väntande, aktiva, blockerade och slutförda granskningar | **Verifierat [UI-sim]**: "Review queued" (väntande), "In review" (aktiv), "Done" (godkänd), "Done, not reviewed" med **Blocked** "Security review could not run (… the security reviewer's tool failed.)" i detaljloggen. Kodgranskningen av t4 underkände först och godkände efter rättelsen |

**Fel som fönstret hittade, nu rättade:**

1. **En köad granskning visades som "In review".** Tre uppgifter visades samtidigt som granskade av samma granskare.
   Köanteckningen syntes bara under Details och låg kvar när granskningen startat. Nu får en köad granskning
   etiketten "Review queued", och när den startar uppdateras statusen till "In review" med granskaren som tog den.
   **[test] [UI-sim]**
2. **Flaskhalsbeskedet räknade säkerhetsgranskaren som kodgranskare** ("2 reviewers … Fresh eyes, Security check").
   Nu räknas bara de som tog en kodgranskning ("1 code reviewer …"). **[test]**; ändrat efter fönsterkörningen och
   inte sett i fönstret igen.

### S2. Codex verktygsbehörigheter

**Vad 0rqestra kan tilldela en agent** (från koden och agentinställningarna, `capabilities-ui.mjs`):

- skills, som 0rqestra själv laddar in i prompten;
- anslutningen *Project folders* (läsa, föreslå ändringar, köra godkända kontroller), genom 0rqestras åtkomstkontroll
  per anrop;
- webbläsare och kommandon i *Work directly*.

Gränssnittet säger uttryckligen att GitHub och MCP-servrar *inte* kan begränsas till en agent och därför inte är
tillgängliga för agenter. Codex-flaggorna stänger bara av Codex egna inbyggda verktyg i teamagenternas trådar, och inget
av dem är något 0rqestra tilldelar.

| Kontroll | Resultat |
|---|---|
| Inget arv av obehöriga globala verktyg | **Verifierat [körning, Codex]**: samma uppgift ("kör `whoami`"). **Utan** flaggorna (fas 7:s beteende) körde Codex-teamagenten kommandot (`CodexSandboxOffline`), alltså ett verktyg som 0rqestra aldrig tilldelat den. **Med** flaggorna: "NO SHELL." (19 294 → 13 983 in-token) |
| Tilldelad skill fungerar | **Verifierat [körning, Codex]**: filen började med skillens markör `// SKILL-MARKER-OK` |
| Tilldelad *Project folders* (läsning) | **Verifierat [körning, Codex]**: agenten bad om `fa1b2c3d/config.txt`, åtkomstkontrollen gav filen och resultatet blev `LIMIT = 42` |
| Tilldelad terminal (godkänd kontroll) | **Verifierat [körning, Codex]**: agenten bad om kontrollen `run-tests` och skrev "3 tests passed" |
| Tilldelad webbläsare och datoråtkomst i *Work directly* | **Verifierat [test]**: flaggorna läggs aldrig på en förfrågan med arbetsmapp (*Work directly* behåller Codex helt, inklusive kommandon och nätverk). Datoråtkomsten i teamläge går genom 0rqestras åtkomstkontroll (raden ovan). Webbläsare tilldelas bara Claude Code i *Work directly*, så det är inget Codex-fall |
| Tilldelade plugins och connectors | **Inte tillämpligt**: 0rqestra kan inte tilldela plugins eller MCP-servrar till en enskild agent (de gäller hela datorn). Det enda tilldelbara är *Project folders*, som är verifierad ovan |
| Otilldelade verktyg förblir otillgängliga | **Verifierat [körning, Codex]**: en agent utan mapp fick "NO ACCESS" (åtkomstkontrollen loggade bara den behöriga agentens läsning); shell "NO SHELL" |
| Återkallade behörigheter | **Verifierat [test]** (fas 7): åtkomst som återkallas under körningen nekas vid nästa läsning |
| Överlämningar utökar inte behörigheter | **Verifierat [test]** (fas 6) |
| Sololäget opåverkat | **Verifierat [test]**: din vanliga chatt och *Work directly* får inga flaggor (nytt test), och fas 7:s solotest går igenom |
| Managern utan specialistbehörighet | **Verifierat [test]**: Managerns förfrågan (`coordinatorOnly`) får inga flaggor, men dess egen rollspärr gäller som förut (fas 2) |
| Flaggor bara för funktioner som den installerade Codex känner till | **Verifierat [test]** (simulerad `codex features list`) |

Tokenoptimeringen behålls. Den globala Codex-konfigurationen återaktiveras inte.

### S3. Effektiv omgranskning

| Krav | Före slutverifieringen | Nu |
|---|---|---|
| Tidigare anmärkningar återanvänds | Fanns (fas 6: "Earlier review findings on this task") | **Verifierat [test]** |
| Granskaren får rätt nya ändringar | Fanns: filerna skrivs före granskningen, så diffen är mot den version som granskades förra gången | **Verifierat [test]**: diffen visar den nya raden mot försök 1, och "This is attempt 2" |
| Verifieringsresultat återanvänds bara när de är giltiga | Leverans- och syntaxkontrollerna körs om för varje version. Integrationen körs om när kod skrivs (fas 7) | **Verifierat [test]** (fas 7 och 7.1) |
| Ändrade filer och beroenden invaliderar | Fanns (fas 7: egna och lästa filers versioner) | **Verifierat [test]** (fas 7) |
| Säkerhetskritiska ändringar granskas på nytt | Varje försök går igenom alla granskningar uppgiften kräver | **Verifierat [test]**: säkerhetsgranskningen kördes på båda versionerna |
| Ett tidigare godkännande godkänner aldrig ny kod | **Fel hittat:** när en godkänd uppgift gjordes om och den nya granskningen underkände, stod "Review approved by …" kvar som *passed* i resultatet. Status var inte `done` och `isVerified` var falsk, men resultatet var vilseledande | **Rättat och verifierat [test]**: godkännandet nollställs vid varje ny leverans (testet faller utan rättelsen) |
| Underkända granskningar har användbara felbeskrivningar | **Brist:** ett underkännande utan listade fynd gav "The reviewer did not approve the work" | **Rättat och verifierat [test]**: granskarens egen text används ("Not approved: …"), och en oläslig granskning visar vad granskaren skrev |
| Sessioner återanvänds bara när kontext och behörigheter gäller | Inga leverantörssessioner återanvänds (beslut i fas 7). Kontext återanvänds bara inom uppgiften, med åtkomstfingeravtryck | **Verifierat [test]** (fas 7) |

Fullt granskningsunderlag behålls som standard. Den kompakta metoden återinförs inte.

### S4. Varje krav i fas 7.1, punkt för punkt

Klassificering: **IV** implementerat och verifierat; **BV** redan befintligt och verifierat; **TF** testat och förkastat
på grund av sämre resultat; **IEV** implementerat men inte verifierat; **S** saknas; **B** blockerat; **N/A** gäller
inte 0rqestras arkitektur (med motivering).

| Avsnitt | Krav | Klass | Belägg |
|---|---|---|---|
| 1 | Kartlägg granskningsflöde, duplicerad kontext, köer, leverantörstider, återanvändbara funktioner; plan; bevara ändringar | IV | Avsnitt 1–2; inget committat |
| 2 | Flera Reviewers samtidigt | IV | test, körning (4 × 4), UI |
| 2 | Varje Reviewers modell, leverantör, behörighet | IV | test; UI (Reviewer 2 Codex gpt-6.2-sol, Fresh eyes Claude) |
| 2 | Deterministisk fördelning efter kompetens, behörighet, tillgänglighet, prioritet | IV | test |
| 2 | Parallell granskning av oberoende ändringar | IV | test, körning, UI |
| 2 | Köa när alla är upptagna | IV | test, UI-sim |
| 2 | Ingen onödig dubbelgranskning; flera granskningar när kraven säger det | IV | test |
| 2 | Ingen självgranskning | BV + IV | test |
| 2 | Säkerhetsgranskningens regler bevaras | BV | test, UI-sim (blocked) |
| 2 | Leverantörsgränser respekteras | BV | test (fas 7) |
| 2 | Reservgranskare inte bara för att ordinarie är upptagna | IV (fel rättat) | test |
| 2 | Inget Manager-anrop för fördelning | IV | test, körning (0 i 163) |
| 2 | Inga granskare skapas automatiskt | BV | UI (Managern föreslog, användaren lade till) |
| 2 | Informera om otillräcklig kapacitet utan AI | IV | test, körning, UI-sim |
| 3 | Kompakt granskningspaket som standard | TF | A/B: samma fel hittade, +13 % / +81 % token |
| 3 | Granskaren kan hämta mer vid behov | IV | test (filförfrågan besvaras i kod) |
| 3 | Agentens påståenden ersätter aldrig verifiering | BV | A/B (påståendet "tests pass" blev aldrig `passed`) |
| 3 | Strukturerade resultat från fas 6 och detaljloggen används | BV | granskarens underlag; UI |
| 4 | A/B-test med kontrollerade fel, mätning och beslut | IV | avsnitt 4 (120 granskningar, riktiga modeller) |
| 5 | Anpassat granskningsunderlag efter omfattning och risk | TF | Byggt med deterministiska regler; borttaget med det kompakta (avsnitt 2) |
| 5 | Inget AI-lager för att välja underlag | IV | allt i kod |
| 6 | Effektiv omgranskning (sju punkter) | BV + IV | S3 |
| 6 | Återanvända granskarsessioner | N/A | Inga sessioner återanvänds (säkerhetsbeslut i fas 7) |
| 7 | Mät aktiva Developers, Reviewers, kö, väntetid, granskningstid, kapacitet, leverantörsgränser, total tid | IV | `run-finished.reviews`, `parallel`; benchmark |
| 7 | Identifiera granskning, säkerhetsgranskning och leverantörsgräns som flaskhals | IV | test; UI-sim (granskning) |
| 7 | Visa i befintligt gränssnitt, inga upprepade varningar, inga AI-anrop, ändrar aldrig teamet | IV | UI-sim, test |
| 8 | Kötid, tid till första respons, aktiv tid, total tid | IV | UI, UI-sim, test |
| 8 | Verktygsexekvering, omförsök, timeout separat | BV | omförsök och timeout i befintliga orsaker och loggar. Verktygsexekvering i teamläge är 0rqestras egen (åtkomstkontrollen loggar varje läsning och kontroll) |
| 8 | Claude Code och Codex separat; ovanligt långsamma anrop; påverkad agent, modell och leverantör; varning | IV | UI, UI-sim |
| 8 | Skilja långsamt från fastnat; befintliga timeout-regler; inga onödiga omförsök; inga dubbla körningar; inget modellbyte | IV/BV | test ("still working" mot adaptrarnas tidsgränser); fas 5:s dubbelstartsspärr |
| 9 | Mät systeminstruktioner, uppdrag, granskning, verktyg, cachat och ocachat | IV | avsnitt 2 (fasta kontexten), fas 7:s sektioner |
| 9 | Nya mot återanvända sessioner | N/A | inga sessioner återanvänds (fas 7) |
| 9 | Vad den fasta kostnaden representerar; leverantörens del dokumenterad | IV | Codex: cirka 5 900 token var funktioner och verktyg från din konfiguration (borttagna), cirka 13 200 är systemprompten |
| 10 | Benchmark A–F, fullt mot kompakt, upprepningar, riktiga modeller, Codex separat | IV | avsnitt 5 (43 körningar) |
| 11 | Regressionstester (21 punkter) | IV/BV | avsnitt 7 och S3 |
| 12 | Appfönstret (tio punkter) | IV | S1 och avsnitt 6 |
| 13 | Acceptanskriterier | IV, utom "lägre duplicerad granskarkontext" (TF) | avsnitt 9 |
| 14 | Slutrapport | IV | detta dokument |

Inga krav i fas 7.1 klassas som **S** (saknas), **B** (blockerat) eller **IEV**. Omformuleringen av flaskhalsbeskedet
(S1, rättelse 2) är verifierad med test men inte sedd i fönstret efter ändringen. Det är en formulering, inte ett
obligatoriskt krav.

### S5. Slutliga tester

| Kontroll | Resultat |
|---|---|
| Hela sviten (`npx vitest run`) | **1 433 godkända**, 19 överhoppade, **12 som faller** |
| De 12 som faller | **Kända Windows-fel, inga nya regressioner.** 11 är `EPERM: operation not permitted, symlink` (Windows tillåter inte symlänkar utan administratörsrätt), 1 är `EPERM` när en tempmapp städas (`text-cli`). De finns i sju filer som fas 7 och 7.1 inte ändrat: `preview/products` (2), `providers/npm-shim` (2), `providers/text-cli` (1), `sandbox` (2), `team/history` (1), `team/team` (1, symlänktestet), `tool-engine` (3). Samma 12 som i fas 1–7 |
| `npm run typecheck` | Rent (0 fel) |
| `npm run lint` | Rent (0 fel, 0 varningar) |
| Fas 1–7:s regressionstester | Alla godkända (utöver de kända 12) |
| Fas 7.1:s regressionstester | `review.test.ts` 17 godkända; Codex-flaggornas räckvidd i `providers.test.ts` godkänd |
| Parallella granskare, reservregeln, användbara felbeskrivningar, obligatorisk säkerhetsgranskning, inga extra Manager-anrop | Godkända tester (S3, avsnitt 7) |

### S6. Tokenförbrukning under slutverifieringen

- Inga A/B-granskningar eller prestandamätningar upprepades (implementationen av granskarvalet och mätningen är
  oförändrad sedan mätningarna; rättelserna gäller statusvisning, resultatets verifieringslista och felbeskrivningar).
- Gränssnittet verifierades med simulerade leverantörer: 0 riktiga AI-anrop.
- Riktiga modeller: bara **Codex**, 7 korta anrop (5 för behörighetskontrollen, 2 för jämförelsen med och utan flaggor).
  **0 Claude-anrop** under slutverifieringen.
- Inga modellval ändrades.

## Sammanfattning

| Resultat | Mätt |
|---|---|
| **Parallella granskare** | 4 Developers × 4 Reviewers: 18 s mot 34 s i fas 7 (−47 %). 4 × 2: 23 s mot 35 s (−34 %). 2 × 2: 25 s mot 38 s (−34 %). Kön till granskarna föll till 0 s med fyra granskare. Token oförändrade **[körning, 3 upprepningar]** |
| **Codex fasta kontext** | 19 088 → 13 196 token för samma svar (−31 %), genom att 0rqestra stänger av Codex-funktioner som en textagent i en teamkörning aldrig använder (plugins, appar, sub-agenter, bildgenerering, dator- och webbläsaranvändning, shell). Blandat team 4 × 2: 112 424 → 75 346 token per körning (−33 %) **[körning] [UI]** |
| **Kompakt granskningsunderlag** | Byggt, A/B-testat (120 granskningar) och **inte infört**. Det hittade samma fel men kostade mer: +13 % token med Claude, +81 % med Codex, eftersom granskaren oftast hämtade det utelämnade underlaget med ett extra anrop. Fullt underlag (fas 7) behålls |
| **Granskningsfynd som gick förlorade** | Fel hittat i A/B-testet: Haiku skrev ibland fynden som objekt, och tolkaren behöll bara strängar, så en underkänd uppgift nådde författaren utan skäl. Rättat **[test]** |
| **Reservgranskare** | Fel hittat: en reservgranskare på ett annat verktyg valdes framför den ordinarie granskaren. Rättat **[test]** |
| **Flaskhalsar och leverantörsprestanda** | Granskningskö, väntetid, granskningstid, samtidiga granskare och långsamma anrop mäts i kod och visas i körningskortet och detaljloggen. Inga AI-anrop **[test] [körning] [UI: detaljloggens tider]** |
| **Kvalitet** | 0 felaktigt godkända verifieringar, 0 dubbla granskningar, 0 Manager-anrop i alla 163 körningar **[körning]** |

## 1. Granskningsflödet före fas 7.1

| Del | Före fas 7.1 |
|---|---|
| Val av granskare | `reviewerFor` valde **en** granskare per sorts granskning (annat verktyg än författarens, sedan standardroll, sedan prioritet). Sedan väntade uppgiften på **just den granskaren** (`locks.acquire`), även när en annan behörig granskare var ledig. Därför användes bara en granskare i fas 7-benchmarken, oavsett hur många som fanns |
| Underlag | Granskaren fick diff, kontroller, tidigare fynd och **allt specialisten fått på begäran** (`resolved.provided`, i handoffens "Details you asked for"). Det är dubbleringen från fas 7 (cirka 19 000 token per granskning vid kodbasanalys) |
| Kö och mätning | Ingen mätning av granskningskö eller väntetid; leverantörens tider mättes inte per anrop |
| Codex | Teamagenterna ärvde användarens hela `~/.codex/config.toml`: 11 plugins, MCP-servern `node_repl`, skills och funktioner som bildgenerering och datoranvändning |
| Återanvändbart | `AgentLocks` (en uppgift per agent), `qualified` (förmåga och behörighet), reservregeln från fas 5, `ProviderGate` och statistik från fas 7, verifieringstillstånden från fas 7, detaljloggen från fas 6–7 |

## 2. Implementerat

### Parallella granskare (2)

- **`AgentLocks.acquireAny`**: tar den första lediga av flera agenter i en given ordning, eller väntar på den som blir
  ledig först (först till kvarn). **[test]**
- **Val vid start i stället för vid planering**: för varje sorts granskning tas alla behöriga granskare fram i samma
  ordning som tidigare (annat verktyg än författarens, standardroll, prioritet). Granskningen går till den första lediga.
  Är alla upptagna köas den och visas som "Review queued: waiting for Reviewer 1 or Reviewer 2 to be free". **[test]
  [körning]**
- **Regler som bevaras:** författaren granskar aldrig sitt eget arbete. En granskare som redan har en granskning i
  samma uppgift (till exempel säkerhetsgranskaren) tar inte en till; en uppgift får en granskning per sort, så inga
  dubbla granskningar. Flera oberoende granskningar ges när uppgiften kräver det (`review: ["review",
  "security-review"]`, eller en panel). Säkerhetsgranskning bara av en agent med den förmågan. Varje granskare kör med
  sin egen modell, leverantör och behörighet. Leverantörsgränserna gäller. **[test]**
- **Reservgranskare** används bara efter den ordinarie granskarens kvotgräns, även när reserven finns på ett annat
  verktyg än författarens (rättat fel, se ovan). **[test]**
- Inga granskare skapas automatiskt. I fönstret föreslog Managern att användaren skulle lägga till en granskare, i
  stället för att göra det själv. **[UI]**
- Managern anropas inte för fördelningen. **[test] [körning]**

### Granskarens underlag (3–6)

- **Kompakt underlag: byggt, A/B-testat, inte infört** (se avsnitt 4). Koden togs bort igen enligt regeln att inte
  behålla en mer komplex lösning utan påvisad nytta.
- **Behållet:** en granskare som ber om en fil i uppgiften (`<orqestra-need>` kind `file`), eller ett av specialistens
  underlag (`#n`), får det besvarat med kod, inom uppgiftens läsbara filer. Tidigare blev en sådan granskning oläslig.
  **[test]**
- **Anpassat underlag (5):** den deterministiska regeln (fullt underlag för säkerhetsgranskning och paneler, kompakt
  först över 20 000 tecken långa underlag) byggdes och testades. Den togs bort tillsammans med det kompakta underlaget,
  eftersom just fallet med stort underlag var det enda där kompakt underlag gav en (omstridd) skillnad i bedömningen.
- **Effektiv omgranskning (6), befintlig och verifierad:** vid en ny granskning får granskaren diffen mot den version
  som granskades förra gången (filerna skrivs före granskningen), tidigare fynd och redan körda kontroller. En
  integrationsåterlämning (fas 7) granskas alltid igen; ett tidigare godkännande godkänner aldrig ny kod. Granskarsessioner
  återanvänds inte, av samma säkerhetsskäl som för specialister i fas 7. **[test, fas 6–7]**
- **Tolkningen av fynd** tar nu med fynd som skrivits som objekt. **[test]**

### Kapacitet och flaskhalsar (7)

Mäts i kod per körning (`run-finished.reviews`, `capacity`): antal granskningar, hur många som väntade, total väntetid,
granskningstid, längsta kö, antal granskare som granskade och högst antal samtidigt arbetande agenter. Utifrån
mätvärdena (inget AI-anrop) skapas högst ett besked per sort och körning:

- **Granskning:** "Reviews waited 12 s on average for a free reviewer (… 1 reviewer for up to 4 agents working at
  once …). Another agent with the review capability would let reviews run side by side." Det visas när den
  genomsnittliga väntan är minst 5 s.
- **Säkerhetsgranskning** som höll tillbaka slutresultatet (väntan minst 5 s).
- **Leverantörsgräns** som fick anrop att vänta.

Beskeden visas under körningskortets sammanfattning och ändrar aldrig teamet. **[test] [körning: beskedet "review"
visades i alla 7.1-körningar med 1 granskare för 2–4 Developers och i 4 × 2]**

### Leverantörsprestanda (8)

- Varje anrop får tider i användningsloggen: kö i 0rqestra (leverantörsgränsen), tid till första utdata och total tid.
  Detaljloggen visar agent, leverantör, modell, token och tiderna. **[test] [UI]**
- Ett anrop utan utdata efter 60 s rapporteras en gång som långsamt (`slow`), med uppgift om leverantören har startat
  svaret ("still working") eller inte. Uppgiften visar det medan den kör. Inget avbryts, och inget görs om medan
  leverantören arbetar. Adaptrarnas tidsgränser (Claude 90 s tystnad, Codex 10 min) avgör som tidigare när ett anrop
  har fastnat. Modellen byts aldrig. **[test]**

### Leverantörernas fasta kontext (9)

Mätt med ett trivialt anrop ("Reply with the single word OK."), samma dag:

| Leverantör och konfiguration | In-token | Kommentar |
|---|---|---|
| Codex, din globala konfiguration (fas 7) | 19 088 | systemprompt + verktyg och funktioner från `~/.codex/config.toml` |
| Codex, oanvända funktioner avstängda | 14 128 | plugins, appar, sub-agenter, bildgenerering, dator- och webbläsaranvändning m.m. |
| + MCP-servrar avstängda | 14 128 | ingen skillnad: Codex laddar redan MCP-verktyg uppskjutet |
| + shell, exec och bildvisning avstängda (**infört**) | 13 196 | resten, cirka 13 200, är Codex egen systemprompt, som 0rqestra inte kan påverka |
| Claude Code Haiku (teamläge, inga verktyg) | 3 333 | redan minimalt: `--tools ""`, inga MCP, inga plugins |
| Claude Code Sonnet | 2 506 | |

- **Infört:** för en teamagents anrop (text utan arbetsmapp, inte Managern) startar Codex med `--disable` för de
  funktionerna. Bara funktioner som den installerade versionen listar (`codex features list`, läst en gång) namnges.
  Det är också en säkerhetsförbättring, eftersom textagenterna inte erbjuds plugins, webbläsare eller datoranvändning.
  *Work directly* och Managern påverkas inte. **[test] [körning] [UI: Codex-agenter cirka 13 700 in-token]**
- **Cachat och ocachat** redovisas separat i alla tabeller. Cachade token är billigare för leverantören, men ingen
  slutsats om faktisk kostnad dras här enbart från tokenmängder.
- **Nya mot återanvända sessioner:** sessioner återanvänds inte (fas 7-beslutet gäller). Varje anrop betalar
  leverantörens fasta kontext, till stor del cachad.

## 3. Ändrade filer

| Fil | Ändring |
|---|---|
| `apps/desktop/src/main/team/review.ts` (ny) | `answerReviewerNeed`, `bottlenecks`, `REVIEW_WAIT_NOTICE_MS`, `SLOW_FIRST_OUTPUT_MS` |
| `apps/desktop/src/main/team/assignment.ts` | `AgentLocks.acquireAny` |
| `apps/desktop/src/main/team/runner.ts` | Granskning till första lediga behöriga granskare med kö, statistik, reservgranskare bara efter kvotgräns, granskarens filförfrågningar, leverantörstider och `slow`-händelser, `reviews`, `capacity` och `slowCalls` i `run-finished` |
| `apps/desktop/src/main/team/prompts.ts` | Fynd skrivna som objekt behålls |
| `apps/desktop/src/main/team/usage-ledger.ts` | `timing` per anrop |
| `apps/desktop/src/main/providers/codex.ts` | `TEXT_ONLY_DISABLED`, `textOnlyFlags`, avstängning för teamagenter |
| `apps/desktop/src/main/access/access-service.ts`, `change-ledger.ts` | Leverantör, modell och tider i detaljloggen |
| `apps/desktop/src/ui/live-chat.mjs`, `TeamRun.jsx`, `livechat.css` | `slow`, `capacity`, `slowText`; raden för långsamt anrop på uppgiften, flaskhalsrader efter körningen, tider i detaljloggen; etiketten "Review queued" (slutverifieringen) |
| `apps/desktop/src/main/team/prompts.ts` (slutverifieringen) | Ett underkännande utan fynd får granskarens egen text som felbeskrivning |
| `apps/desktop/src/main/team/runner.ts` (slutverifieringen) | Ett godkännande nollställs vid ny leverans; en köad granskning visas som aktiv när den startar; flaskhalsbeskedet räknar bara kodgranskare |
| `apps/desktop/src/main/providers/test-fixtures/fake-codex-chat.mjs`, `providers.test.ts` | Den simulerade Codex-CLI:n svarar på `features list` och loggar sina argument; test av flaggornas räckvidd |
| `apps/desktop/src/main/team/review.test.ts` (ny) | 15 regressionstester |
| `docs/manager-fas7-1-reviewer-optimization-performance.md` (ny) | Den här rapporten |

## 4. Kvalitetsjämförelse: fullt mot kompakt granskningsunderlag

**Uppställning.** Samma skriptade ändringar granskades av en riktig modell. Specialisten bad först om sina
referensfiler (så den hade verktygsresultat, som en riktig specialist), och lämnade sedan samma kod i båda varianterna.

- **Variant A** (fullt): allt specialisten fått, som i fas 7.
- **Variant B** (kompakt): korta underlag (≤ 1 200 tecken) i sin helhet; längre listade med etikett och storlek, och
  granskaren kunde hämta dem.

Samma projektversion, modell, behörigheter, acceptanskriterier och säkerhetskrav, och ett försök. Granskare: Claude
Code Haiku (3 upprepningar) och Codex standardmodell (1 upprepning).

**Fall:** logiskt fel (fel sorteringsriktning), typfel (strängkonkatenering i stället för summa), fel API-kontrakt
(`data/count` i stället för `items/total`), felaktig databasändring (tar bort `email`), behörighetsfel (vem som helst kan
radera), säkerhetsbrist (SQL-injektion), falskt påstående om godkända tester (plus ett fel vid sidgränsen), ej uppfyllt
acceptanskriterium (kastar i stället för `null`), fel utanför den ändrade filen (bytt namn på export som `checkout.js`
använder), saknad obligatorisk säkerhetsgranskning, fel i stort underlag (cirka 66 000 tecken; `total / 100` i stället
för `totalCents`), samt fyra korrekta ändringar för att mäta falska larm.

| Granskare | Variant | Fel underkända | Fel med fynd som namnger felet | Falska larm | Felaktigt verifierade | Token | AI-anrop | Hämtningar |
|---|---|---|---|---|---|---|---|---|
| Claude Haiku | A fullt | 27 / 27 | 24 / 27 | 0 / 12 | 0 | 336 559 | 45 | 0 |
| Claude Haiku | B kompakt | 27 / 27 | 27 / 27 | 3 / 12 | 0 | 381 291 (+13 %) | 64 | 23 |
| Codex | A fullt | 9 / 9 | 9 / 9 | 0 / 4 | 0 | 237 753 | 15 | 0 |
| Codex | B kompakt | 9 / 9 | 9 / 9 | 0 / 4 | 0 | 430 860 (+81 %) | 29 | 18 |

- **Upptäckta fel:** alla planterade kodfel underkändes i båda varianterna. De 3 underkännandena i A utan namngivet
  fel hade *inga* fynd, eftersom Haiku skrev fynden som objekt och tolkaren tappade dem. Det felet är nu rättat.
- **Falska larm i B:** alla tre gällde det korrekta fallet med stort underlag. Granskaren påpekade att `nextCursor`
  returnerar den inkommande markören, vilket är en försvarbar invändning mot testfallet. Det går därför inte att säga
  att B gav sämre kvalitet, men inte heller att den är likvärdig.
- **Token och anrop:** B var dyrare för både Claude (+13 %) och Codex (+81 %). Granskaren hämtade det listade
  underlaget i cirka hälften av Claude-granskningarna och i nästan alla Codex-granskningarna. Varje hämtning är ett
  helt anrop, med leverantörens fasta kontext igen. Bara i felfallet med stort underlag sparade B token med Claude
  (23 497 → 16 347 per granskning), men inte i motsvarande korrekta fall (23 245 → 25 096).
- **Fel som appen ska fånga:** den saknade säkerhetsgranskningen blev `unverified` i alla körningar (aldrig godkänd).
  Det falska testpåståendet blev aldrig `passed` (det räknas som `not_run`, påstått av agenten). Felet utanför filen
  fångades av integrationskontrollen från fas 7 (`failed`).
- **Beslut:** B ersätter inte A. Den gav ingen verifierad förbättring och kostade mer, så den togs bort igen.

## 5. Benchmark: Developers och Reviewers (10)

Samma parallelliserbara uppgift (fyra oberoende moduler, samma som fas 7 C). Fas 7 är baslinjen (byggd från samma källkod
före 7.1). Claude-team: alla Developers och Reviewers Claude Code Haiku, 3 upprepningar. Blandat team: Developers och
Reviewers växelvis Codex och Claude Haiku, 2 upprepningar. Codex svarade normalt (3–5 s första utdata) under dessa
körningar. Fas 7:s Codex-avvikelse (545 s) återkom inte, och blandade och Claude-mätningar redovisas separat.

| Team | Devs × Revs | Fas | Tid median (min–max) | Granskningskö | Max samtidiga granskningar | Granskare använda | Dev in / ut | Rev in / ut | Totalt | Anrop | Manager | Status | Flaskhalsbesked |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Claude | A 1 × 1 | 7 | 41 s (40–42) | 1 s | 1 | 1 | 16 351 / 4 758 | 16 502 / 3 263 | 40 874 | 8 | 0 | 4/4 done | – |
| Claude | A 1 × 1 | 7.1 | 41 s (38–41) | 2 s | 1 | 1 | 16 346 / 4 599 | 16 563 / 3 322 | 40 829 | 8 | 0 | 4/4 done | – |
| Claude | B 2 × 1 | 7 | 36 s (36–42) | 27 s | 1 | 1 | 16 357 / 4 390 | 16 574 / 3 223 | 40 545 | 8 | 0 | 4/4 done | – |
| Claude | B 2 × 1 | 7.1 | 39 s (38–39) | 28 s | 1 | 1 | 16 353 / 4 875 | 16 583 / 3 543 | 41 353 | 8 | 0 | 4/4 done | review |
| Claude | C 2 × 2 | 7 | 38 s (33–40) | 30 s | 1 | 1 | 16 353 / 3 942 | 16 581 / 3 246 | 40 122 | 8 | 0 | 4/4 done | – |
| Claude | C 2 × 2 | 7.1 | **25 s** (25–26) | **0 s** | 2 | 2 | 16 344 / 4 314 | 16 548 / 3 182 | 40 388 | 8 | 0 | 4/4 done | – |
| Claude | D 4 × 1 | 7 | 39 s (36–40) | 41 s | 1 | 1 | 16 352 / 4 452 | 16 561 / 3 546 | 40 912 | 8 | 0 | 4/4 done | – |
| Claude | D 4 × 1 | 7.1 | 33 s (31–38) | 29 s | 1 | 1 | 16 352 / 4 292 | 16 571 / 3 443 | 40 659 | 8 | 0 | 4/4 done | review |
| Claude | E 4 × 2 | 7 | 35 s (33–39) | 37 s | 1 | 1 | 16 352 / 4 218 | 16 522 / 3 207 | 40 299 | 8 | 0 | 4/4 done | – |
| Claude | E 4 × 2 | 7.1 | **23 s** (23–23) | 10 s | 2 | 2 | 16 345 / 4 420 | 16 668 / 3 271 | 40 704 | 8 | 0 | 4/4 done | review |
| Claude | F 4 × 4 | 7 | 34 s (30–34) | 30 s | 1 | 1 | 16 346 / 4 240 | 16 502 / 2 961 | 40 050 | 8 | 0 | 4/4 done | – |
| Claude | F 4 × 4 | 7.1 | **18 s** (18–21) | **0 s** | 4 | 4 | 16 345 / 3 951 | 16 588 / 3 688 | 40 571 | 8 | 0 | 4/4 done | – |
| Blandat | E 4 × 2 | 7 | 32 s (26–39) | 9 s | 2 | 2 | 57 348 / 2 598 | 49 510 / 2 968 | 112 424 | 9 | 0 | 4/4 done | – |
| Blandat | E 4 × 2 | 7.1 | 23 s (22–23) | 7 s | 2 | 2 | 35 608 / 2 550 | 35 403 / 1 785 | **75 346** | 8 | 0 | 4/4 done | – |

Utvecklartiden (summan av arbetsanropen) var 30–37 s och granskningstiden 25–35 s i alla konfigurationer. Det är
kön, inte själva arbetet, som skiljer.

**Slutsatser:**

- **Fler granskare förkortar tiden när de verkligen används**: fas 7 använde alltid en granskare (samma tid med 1, 2
  eller 4), fas 7.1 alla. 4 × 4: −47 %; 4 × 2 och 2 × 2: −34 %.
- **4 × 1 i fas 7.1 (33 s) mot fas 7 (39 s)**: skillnaden ligger nära spridningen och ska inte tillskrivas fas 7.1.
  Med en granskare är kön lika lång.
- **Token** ändrades inte med Claude-team (40 050–41 353 i alla konfigurationer). Parallella granskare kostar inte
  fler token.
- **Blandat team: −33 % token** kommer från Codex-optimeringen (dev 57 348 → 35 608, rev 49 510 → 35 403). En
  fas 7-körning hade en underkänd granskning (9 anrop), vilket också bidrar.
- **Fullt mot kompakt underlag i samma konfiguration** (4 × 2, Claude): 23 s och 41 379 token mot 23 s och 40 704.
  Ingen skillnad, eftersom uppgiften inte har något stort underlag. Det stämmer med A/B-resultatet.
- **0 Manager-anrop, 0 omförsök**, alla uppgifter klara i alla 43 körningar. Integrationskontrollen var `not_run`
  (modulerna importerar inte varandra).

**Budget:** pilot först (1 upprepning per variant), sedan 120 A/B-granskningar och 43 skalningskörningar, samt 4 trivialanrop
per leverantör för den fasta kontexten. Totalt 163 körningar i fas 7.1, plus fönsterkörningen.

## 6. Verifiering i appfönstret (12)

| Krav | Resultat |
|---|---|
| Flera Developers arbetar samtidigt | Ja: fyra uppgifter på File builder A, File builder B, Builder C (Codex) och Builder D (Claude). 4 av 4 klara på cirka 30 s **[UI]** |
| Flera Reviewers granskar samtidigt | Ja: Reviewer 2 (Codex) granskade t2 och t4, Fresh eyes (Claude) t1 och t3, alltid på ett annat verktyg än författaren **[UI]** |
| Managern skapar inga granskare | Ja: den föreslog "You add two Developers and one Reviewer", och användaren lade till dem **[UI]** |
| Detaljloggen visar agent, modell och uppdrag | Ja: t.ex. "t4 · review · Reviewer 2 · Codex · gpt-6.2-sol · completed · in 13680 (cached 0) / out 61 · first output 4.0 s, total 4.2 s" **[UI]** |
| Token visas där mätvärden finns | Ja, per anrop med cachat **[UI]** |
| Slutresultatet visar rätt verifieringsstatus | Ja: per uppgift Passed (leverans, syntax, granskning), Not run (kod och tester körs inte av appen; agentens egna påståenden) **[UI]** |
| Managern får bara kompakt status | Oförändrat från fas 4–7; inga nya Manager-anrop **[UI]** |
| Granskningskö och flaskhalsbesked i fönstret | **Verifierat [UI-sim]** i slutverifieringen (avsnitt S1), efter rättelsen av köetiketten |
| Långsamma leverantörsanrop i fönstret | **Verifierat [UI-sim]** i slutverifieringen (avsnitt S1) |
| Blockerade uppgifter med rätt anledning | Oförändrat sedan fas 5–7 (verifierat där) |

## 7. Regressionstester (11)

| Krav | Test |
|---|---|
| Flera parallella Reviewers | 4 × 2: två granskningar samtidigt, båda granskarna, var och en på sitt eget verktyg |
| Deterministisk fördelning | samma ordning varje gång: första lediga, annat verktyg än författarens först |
| Granskningsköer | 4 × 1: aldrig två samtidigt, väntan mätt, kö visas |
| Kompetensbaserad säkerhetsgranskning | säkerhetsgranskning bara av Security Reviewer, kodgranskning av Reviewer |
| Ingen självgranskning | en Developer med granskningsförmåga granskar aldrig sitt eget arbete (uppgiften blir `unverified`) |
| Ingen dubbel granskning | en granskning per sort och uppgift |
| Hämtning av ytterligare kontext | granskarens filförfrågan besvaras i kod; inget utanför uppgiften |
| Föråldrade granskningsresultat, omgranskning | fas 6–7: diff mot förra granskade versionen, tidigare fynd, ny granskning efter integrationsåterlämning |
| Säker återanvändning av sessioner | sessioner återanvänds inte (fas 7); kontext bara inom uppgiften (fas 7-tester) |
| Obligatorisk säkerhetsgranskning som inte körts | `blocked` och `unverified` |
| Integrationsfel | fas 7-tester |
| Flaskhalsar | beskedet skapas av mätvärdena, utan AI |
| Långsamma svar, timeout, återanslutning | `slow` en gång, inget omförsök; adaptrarnas tidsgränser (befintliga tester) |
| Leverantörsgränser, återkallade behörigheter, projektisolering | fas 7-tester |
| Reservgranskare | används inte bara för att den ordinarie är upptagen |
| Fynd som objekt | behålls som text |
| Codex-flaggor | bara funktioner som den installerade Codex listar |
| Fönstret | långsamt anrop och flaskhalsar i körningskortet |
| Inga extra Manager-anrop, sololäget | alla nya tester; fas 7:s solotest |

## 8. Faktiska testresultat

- Nya tester: `review.test.ts`, 17 st, och ett i `providers.test.ts` (Codex-flaggornas räckvidd).
- Hela sviten efter slutverifieringen: **1 433 godkända**, 19 överhoppade, 12 som faller. Alla 12 är kända
  Windows-fel, utan nya regressioner (avsnitt S5).
- `npm run typecheck` och `npm run lint`: rena.

## 9. Acceptanskriterier (13)

| Kriterium | Resultat |
|---|---|
| 0 specialistuppgifter utförda av Manager | Uppfyllt **[test] [körning] [UI]** |
| 0 extra Manager-anrop för granskningsfördelning | Uppfyllt: 0 i 163 körningar **[körning]** |
| 0 obehöriga granskningsuppgifter | Uppfyllt: förmåga och behörighet krävs, aldrig författaren **[test]** |
| 0 oavsiktligt duplicerade granskningar | Uppfyllt: en granskning per sort och uppgift **[test] [körning]** |
| 0 felaktigt godkända obligatoriska verifieringar | Uppfyllt: 0 av 88 granskningar av felaktig kod blev verifierade (A/B, båda varianterna och båda granskarna); saknad säkerhetsgranskning aldrig godkänd **[körning] [test]** |
| 0 automatiska modellbyten | Uppfyllt: Codex-flaggorna stänger av funktioner, inte modellen; modellen är densamma (`gpt-6.2-sol` i fönstret) |
| 0 kontextläckage mellan projekt | Uppfyllt (oförändrat från fas 7) |
| 0 nya onödiga AI-lager | Uppfyllt: allt är vanlig kod |
| 100 % av obligatoriska kontroller bibehållna | Uppfyllt; fullt granskningsunderlag behålls |
| Kortare granskningsköer | Uppfyllt med fler granskare: 30 → 0 s (2 × 2 och 4 × 4) |
| Kortare total tid med flera Developers | Uppfyllt med fler granskare: −34 till −47 % |
| Lägre duplicerad granskarkontext | **Inte uppnått:** den kompakta varianten tog bort dubbleringen men kostade mer och infördes inte |
| Lägre total tokenförbrukning där kvaliteten bibehålls | Uppfyllt för Codex (−31 % fast kontext, −33 % per blandad körning); oförändrat för Claude |
| Färre onödiga AI-anrop | Oförändrat (8 per körning) |
| Bättre identifiering av leverantörsproblem | Uppfyllt: tider per anrop, långsamma anrop och leverantörsgränser visas |

## 10. Optimeringar utan påvisad förbättring

- **Kompakt granskningsunderlag:** samma fel hittades, men det kostade mer (+13 % och +81 %) och gav omstridda larm i
  ett fall. Borttaget.
- **Anpassat granskningsunderlag efter storlek:** borttaget med det kompakta.
- **MCP-servrar avstängda för Codex:** 0 token skillnad (redan uppskjutna). Inte infört.
- **4 Developers med 1 granskare:** ingen påvisad tidsvinst (granskaren är flaskhalsen); beskedet om kapacitet visas.

## 11. Rekommenderad teamkonfiguration (mätt)

| Uppgiftstyp | Rekommendation |
|---|---|
| En enkel ändring | 1 Developer, 1 Reviewer. Fler agenter ger ingenting |
| 2–4 oberoende uppgifter | Lika många granskare som Developers som arbetar samtidigt ger kortast tid (4 × 4: 18 s mot 33 s med en granskare). Halva antalet ger mest av vinsten (4 × 2: 23 s) |
| Kostnadsmedveten | Granskare på Claude Code (cirka 3 300 token fast kontext) är billigare per granskning än Codex (cirka 13 200 efter optimeringen). Valet är användarens; 0rqestra byter aldrig modell |
| Säkerhetskritisk | En separat Security Reviewer. Säkerhetsgranskningen får alltid fullt underlag och blir `blocked` om den inte kan köras |
| Stora underlag (kodbasanalys) | Fullt underlag. Kompakt underlag sparade token bara i ett av två fall och gav fler granskningsanrop |

## 12. Kvarstående blockerare

1. Kö- och flaskhalsvisning samt varningen för långsamma anrop är verifierade i fönstret med simulerade leverantörer
   (S1), men inte med en riktig långsam leverantör: ingen riktig leverantör var långsam under fönsterkörningarna.
2. Den dubblerade granskarkontexten vid stora underlag finns kvar. En lösning som inte kostar extra anrop (till
   exempel att specialisten citerar utdrag i sin brief och granskaren får dem) kräver ändrad specialistprompt och en
   ny kvalitetsmätning.
3. Det korrekta testfallet med stort underlag (`bigcorrect`) innehåller en försvarbar invändning (`nextCursor`) och bör
   bytas ut i en framtida jämförelse.
4. Claude-kontot hade 5 % kvar i slutet av mätningarna. Fortsatta mätningar bör planeras efter kvoten.

## 13. Rekommendationer för fas 8

- Citerade utdrag i specialistens brief som granskningsunderlag vid stora underlag, med ny A/B-mätning.
- Möjlighet att visa kapacitetsbeskedet före start (beräknat från planen: antal samtidiga uppgifter mot antal
  granskare), utan AI.
- Samma avstängning av oanvända funktioner för Gemini, Copilot och Kimi, om deras CLI:er erbjuder det, med mätning.
- Fortsatt bevakning av Codex-latensen från fas 7. Den återkom inte i fas 7.1.

## Uppdaterad färdplan

| Fas | Innehåll |
|---|---|
| 1–7 | Klara |
| 7.1 Granskningsoptimering och prestanda | Klar och fullständigt verifierad (alla obligatoriska krav, se S4): parallella granskare med kö och deterministisk fördelning (−34 till −47 % tid), Codex fasta kontext −31 %, mätning av kö, kapacitet och leverantörstider, två rättade fel (förlorade fynd, reservgranskare). Kompakt underlag A/B-testat och inte infört |
| 8 (förslag) | Citerade utdrag som granskningsunderlag, kapacitetsbesked före start, avstängning av oanvända funktioner hos fler leverantörer |
