# Fas 6 – Intelligent kontext, projektminne, Manager Playbook och assessments

Lokalt i `SEASTICK/0rqestra` på `universal-workspace-fas-4-6` vid `acde333`. Under **Computer access → Project playbook and memory** går det att ändra projektregler, godkänna tidigare svar för återbruk, göra dem privata igen och återkalla verifierade minnesposter.

## Orkestrering och regelordning

`orchestration-context.ts` härleder uppgiftens resurser från aktuell roster, befintlig plan, RoleIndex och MissionResult. `ProjectDecisions` sparar playbookens revision tillsammans med projektets befintliga beslut. Redigering kräver aktuell version. TeamService och den ordinarie TeamRun lägger ihop tillämpliga krav före kandidatval. Regler kan kräva förmågor, befintliga behörigheter och oberoende granskning. De kan också ge korta specialistinstruktioner. Nödvändiga krav gäller tillsammans. Saknas en kvalificerad agent blir uppgiften blockerad i befintlig status, och oberoende uppgifter kan fortsätta.

Appens åtkomst, reservationskontroll och oberoende Reviewer har företräde. Standardflödet använder befintlig prioritet, kö, beroenden, reservregler, användarfrågor och omarbete vid underkänd granskning. Befintliga uppdragsregler och acceptanskriterier ligger kvar. Manager får ett relevant, kompakt urval av projektgodkända beslut och kvalificeringsmetadata. Solo Mode behåller sin befintliga väg.

| Logisk resurs | Vad den visar |
|---|---|
| `/orchestration/index` | Länkar till playbook, fördelningsregler, arbetsflöden, tillämplig mall, uppgift och beroenden. Agent- och förmågemetadata återanvänds från RoleIndex. |
| `/orchestration/playbook`, `/orchestration/distribution`, `/orchestration/workflows` | Versionerade regler för uppgiften och befintligt ansvar för tilldelning, beroenden, reserv, granskning och eskalering. |
| `/context`, `/tasks/<id>/assessment`, `/orchestration/assessments/<mall>` | Uppdragets mål, egna kriterier, resurser, verifieringskrav, mallversion, evidens och status från MissionResult. |
| `/tasks/<id>/handoff`, `/tasks/<beroende>`, `/shared` | Uppdragsbundna länkar till tidigare uppgifter och deras resultatstatus. Befintliga strukturerade API-, schema- och implementeringshandoffs behåller sina mottagare. |
| `/shared/decisions/<id>`, `/memory/<mission>:<version>` | Aktuella projektgodkända beslut och verifierade källbundna uppdragsresultat. |
| `/project`, `/index`, `/skills`, `/tools`, `/resources` | Befintlig discovery och behörighetskontroll via VirtualResources, Resource Index, AccessService och specialistens capability-katalog. |

## Specialistkontext och verifierat minne

Mall väljs efter uppgift, roll och förmågor. Det finns mallar för utveckling, granskning, databas, UI, research och egna roller. Mallens korta tillägg kompletterar de faktiska acceptanskriterierna. Uppgiftens assessment visar `passed`, `failed`, `blocked` eller `not_run` utifrån runnerns befintliga resultat. Agentens egna påståenden har fortsatt markeringen `not_run`. Reviewer får sitt befintliga källunderlag och kan begära ytterligare bevis.

TeamRun använder befintliga färska scope- och behörighetskontroller. Standardgränsen är fyra automatiska filreferenser. Uppdrag med minst sex leverabler eller relevanta uppdragsreferenser kan få upp till åtta när kontextbudgeten räcker. Indexet lämnar metadata i förväg och innehåll vid begäran. Uppdragsfält, tilldelade skills, godkända verktyg, tidigare handoffs, projektbeslut och upp till två relevanta minnesposter kombineras utan extra obligatoriska modellförfrågningar.

Projektminnet är en vy över färdiga uppdragsresultat i ChangeLedger. En post behöver oberoende godkänd granskning och matchande filversioner. Den använder uppdragets titel, granskade kriterier, källreferenser, versionsfingeravtryck, kategori, projektscope och tidpunkt. Aktuell behörighet, projekt, källornas filmetadata och använda beslut kontrolleras före återbruk. Ändrade, återkallade och utgångna poster lämnas utanför specialistkontexten. Projektgodkända användarbeslut kan representera arkitektur, konventioner, API- och databaskontrakt, fynd, kända begränsningar, lösta fel och mönster. Privata svar och underlag från externa källor har snävare synlighet. Projektgodkännande här gäller det lokala projektet.

## Replayer och läsprofil

Samma fixturegenerator och TeamRun som i fas 4/5 användes med standardplaybook och en tom minneskälla. Provideranropen var skriptade.

| Mått | Formulärfix, fas 4/5 → fas 6 | Träningslogg, fas 4/5 → fas 6 |
|---|---:|---:|
| Filläsningar | 14 → 12 | 48 → 44 |
| Samma-version-omläsningar | 11 → 9 | 41 → 37 |
| Developer, prompttecken | 2 052 → 2 211 | 10 219 → 10 696 |
| Reviewer, prompttecken | 1 927 → 2 085 | 9 645 → 10 119 |
| Prompttecken totalt | 3 979 → 4 296 | 19 864 → 20 815 |
| Kontextförfrågningar | 0 → 0 | 0 → 0 |
| Extra exakta helfilsförekomster inom en prompt | 1 → 1 | 1 → 1 |
| Distinkta helfilversioner i båda rollernas prompter | 2 → 2 | 5 → 5 |
| Skriptade adapteranrop | 2 → 2 | 6 → 6 |
| Assessmentmallar, regelposter och minnesposter i prompterna | 2 / 0 / 0 | 6 / 0 / 0 |
| Extern testverifiering | 1/1 | 3/3 |
| Observerad runner-/totaltid inklusive verifiering | 63 / 269 ms | 108 / 326 ms |

| Faktiska läsningar i fas 6 | Formulärfix | Träningslogg |
|---|---:|---:|
| `resolveHandoff` → `readResource` för källor och befintliga leverabler | 2 | 8 |
| Före-bild för diff och leveransens SHA efter skrivning | 2 | 6 |
| `fileVersions` före publicering, leverabler och lästa källor | 2 | 8 |
| Versionskontroll före och efter oberoende Reviewer | 4 | 16 |
| `integrationCheck`, inklusive oförändrad importör | 2 | 4 |
| Beroendeanalys före parallell start | 0 | 2 |

Hela minskningen av filläsningar kom från `integrationCheck`, där samma filversion lästes om för importanalys och exportkontroll. Filinnehållet återanvänds nu enbart inom en synkron integrationskontroll. Befintliga versioner från virtuell läsning återanvänds också vid registrering av svar i ContextMemo, och en publiceringskontroll kan använda samma digest när exakt samma sökväg samtidigt är leverabel och läst källa. De två sista vägarna utlöstes inte i replayerna. Reviewerns SHA-kontroller före och efter granskning kvarstår. Nya minneskontroller lade till fyra respektive sexton AccessService-metadataobservationer efter granskning, utan ytterligare innehållsläsning.

I den separata upprepningen laddades en fortfarande giltig minnespost redan i första specialistprompten. Första körningen gjorde tre skriptade anrop och en kontextförfrågan, upprepningen två respektive noll. Worker/Reviewer gick från 4 153/1 702 till 2 388/1 771 prompttecken, och väggtiden var 90 respektive 60 ms. Båda fick godkänd oberoende granskning. Efter ändrad källa eller återkallelse användes posten inte. Andra körningen hade en befintlig leverans att granska, så jämförelsen visar det skriptade flödet och en undviken fråga. Faktisk modell- och cacheförbrukning mättes inte.

## Lokal verifiering och fas 7

Den representativa körningen valde fyra av fyra körbara uppdrag till avsedd agent. Två Developers med olika förmågor var tillgängliga och Builder-regeln valde den som kunde testa. Databasuppdraget gick till en behörig reserv. Researcher, egen roll, beroendehandoff, en blockerad uppgift och en underkänd review följd av lyckad omgranskning ingick. Körningen gjorde elva skriptade anrop och tog 334 ms.

**170 riktade tester passerade i 13 testfiler.** Det tidigare externa MCP-provet var valt som opt-in och överhoppades. Typkontroll och lint passerade i repot, och desktopgränssnittet byggdes offline. De tidigare blockerade symlink- och plattformstesterna kvarstår. Det lokala gränssnittet verifierades genom bygge och automatiserade tester av körvägarna. Manuell Electron- och tvåkontoverifiering återstår.

Inför fas 7 rekommenderas att synka uttryckligen projektgodkända regler och beslut med stabila referenser och konfliktkontroll via befintlig Manager Bridge. Kör tvåkontotestet för initial snapshot, agentträd, båda livetriktningarna och reconnect före delad exponering. Respektive Manager och agentgrants ligger fortsatt under respektive användares kontroll. Fas 7 inväntar godkännande.
