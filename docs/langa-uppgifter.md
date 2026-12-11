# Större och längre uppgifter än en enskild modell klarar

Målet är att Orqestra som system ska prestera bättre än den bästa enskilda modellen på stora och långa uppgifter,
och samtidigt kosta mindre. Fler tokens eller fler modeller är inget mål i sig.

Det här dokumentet går igenom vad som redan finns, vad som saknas och i vilken ordning vi bygger resten.
Inventeringen gjordes mot `main` 2026-12-10.

## Två motorer i dag

Orqestra kör arbete på två sätt. Mycket av det vi behöver finns redan i den ena men inte i den andra.

| | Teamkörning (`apps/desktop/src/main/team/`) | Tool Engine (`apps/desktop/src/main/tool-engine/`) |
|---|---|---|
| Vem gör jobbet | Claude Code, Codex och andra verktyg med egna konton | API-modeller via Orqestra AI eller egen nyckel |
| Plan | Manager och planerare, plan i kod (`plan.ts`, `graph.ts`) | Lead-agenten delegerar själv (`delegate`) |
| Återupptagning | Kontrollpunkter per uppgift, fortsätter efter omstart (`checkpoint.ts`) | Allt i minnet; en avbruten körning är förlorad |
| Byte vid gräns | Reservagent tar över från kontrollpunkten | Auto byter modell vid upptagen eller saknat saldo |
| Filindex | `ResourceIndex` (`workspace/resource-index.ts`) | Saknas; agenter söker och läser själva |
| Överlämning | Strukturerad (`handoff.ts`, `return-brief.ts`, `context-request.ts`) | Fri text i `delegate` och sammanfattning i `wait_for_agents` |
| Granskning | Granskare och projektets tester i låst behållare (`review.ts`, `test-check.ts`) | Granskare på annan modellfamilj, om lead ber om det |
| Förbrukning | Logg per anrop (`usage-ledger.ts`) | Budget per agent och uppgift (`budget.ts`) |

**Slutsats:** återanvänd teamkörningens byggstenar i Tool Engine i stället för att bygga dem en gång till.

## Krav för krav

Status: **Finns**, **Delvis** eller **Saknas**.

### 1. Dynamisk fördelning av uppgifter och tokenbudget: Delvis

**Finns:**
- En gemensam router för chatten, teamet och Tool Engine (`intelligent-routing.ts`). Den bedömer uppgiften och väljer billigaste modell och nivå som väntas räcka.
- Lead anger svårighetsgrad (`need`) per deluppgift. Antalet agenter följer uppgiftens storlek (2, 5 eller upp till 12).
- Körningens återstående budget skickas till routern.

**Saknas:**
- Deluppgifterna får ingen egen budget. Alla tar ur samma pott tills den är slut, så en agent kan förbruka det som de andra behövde.
- Ingen uppskattning av kostnaden före start.

### 2. Gemensamt beständigt projektminne: Delvis

**Finns:**
- Manager sparar upp till 40 korta fakta och beslut (`providers/history.ts`, `MAX_MEMORY`). Tool Engine-agenterna får dem som text.
- Teamkörningen sparar kontrollpunkter och strukturerade resultat.
- I delade projekt delas privata Manager-körningar inte utan tillstånd.

**Saknas:**
- Strukturerad kunskap som överlever en körning: vad en fil innehåller, vad som är undersökt, slutsatser med källor och testresultat.
- Sätt för en agent att fråga minnet ("vad vet vi om X?") i stället för att få allt i prompten.
- Regler för vilken agent som får läsa och skriva vad.

### 3. Automatisk kontextkomprimering och informationsinhämtning: Delvis

**Finns:**
- Tool Engine komprimerar sällan och långt under gränsen, så att cachen håller (`compact` i `engine.ts`).
- Manager får en kompakt kontext (`manager-context.ts`).
- Central webbsökning före svaret, och verktyget `web_search` för agenter (`web-research.ts`).
- Filindexet i teamkörningen.

**Saknas:**
- **Komprimeringen sammanfattar inte.** Den tar bort gamla verktygssvar och ber agenten köra verktyget igen.
- **Gränsen är fast** (200 000 tecken), oavsett om modellen har 128K eller 1M tokens fönster.
- **Tool Engine använder inte filindexet.**

### 4. Fortsätta när kontextfönster eller anropsgräns nås: Delvis

**Finns:**
- **Anropsgräns och slut saldo:** Auto byter till ett annat företags modell, i chatten och i Tool Engine. De nya felklasserna skiljer mellan upptagen, slut saldo och fel konfiguration.
- **Teamkörningen:** en reservagent tar över från kontrollpunkten.

**Saknas:**
- **Fullt kontextfönster:** gatewayen svarar `too_long` och körningen misslyckas. Ingen ny agent tar över med en sammanfattning.
- **Tool Engine kan inte återupptas.** Gäller efter Stopp, budgetgräns, tidsgräns och omstart av appen.

### 5. Parallell bearbetning: Finns för skrivuppgifter, saknas för stora underlag

**Finns:**
- **Tool Engine:** upp till 4 agenter samtidigt och 12 totalt. Egna områden och versionskontroll per fil gör att ingen skriver över en annan.
- **Teamkörningen:** kör oberoende uppgifter sida vid sida och integrerar ändringarna (`execution.ts`).

**Saknas:**
- **Parallell läsning ("map-reduce").** Exempel: 300 filer, en 400-sidig rapport eller tio källor som läses av flera billiga modeller samtidigt, och sedan sammanställs av en stark modell.
- **Inget sätt att dela upp underlaget.** I dag delas arbetet bara upp efter filer att skriva.

### 6. Gratis, billiga och avancerade modeller efter krav: Delvis

**Finns:**
- Billigaste tillräckliga modell, med verifierad statistik från riktiga körningar.
- En billig bedömare för osäkra uppgifter.
- Eskalering efter misslyckade tester.
- Opus och hela GPT-familjen som tillval.

**Saknas:**
- **Gratismodeller används bara i chatten.** Det gäller Groq, Cloudflare och OpenRouter Free. Tool Engine väljer bara modeller som kan anropa verktyg, men mycket arbete behöver inga verktyg: sammanfatta, klassificera, extrahera, granska en text.
- **Ingen kaskad.** Kaskad betyder att en billig modell gör ett utkast, en kontroll avgör och arbetet eskalerar bara när kontrollen underkänner.

### 7. Oberoende granskning och verifiering: Delvis

**Finns:**
- **Tool Engine:** granskning på en annan modellfamilj.
- **Chatten:** kollegial granskning av komplexa svar i Auto.
- **Teamkörningen:** granskare plus projektets tester i en låst behållare.
- **Säkerhet:** kod som modeller skrivit körs utan nycklar.

**Saknas:**
- **Granskningen är frivillig i Tool Engine.** Lead bestämmer själv om den ska göras, och en lead som har bråttom kan hoppa över den.
- **Inga regler i kod för vad som är viktigt.** Ändrad kod, beräknade siffror och påståenden från källor borde kontrolleras varje gång.
- **Ingen kontroll av källor i research-svar.** Det gäller till exempel om ett citerat påstående faktiskt finns på sidan.

### 8. Undvik upprepad filläsning, dubbel analys och onödiga tokens: Delvis

**Finns:**
- En fil som är oförändrad sedan agenten läste den läses inte igen (från 0.2.9).
- Agenter delar korta anteckningar (`share_note`).
- Prompt-cache hos Anthropic och OpenAI (`prompt_cache_key` per körning).
- Komprimeringen bevarar cachen.

**Saknas:**
- **Dedupliceringen gäller bara inom en agent.** Underagenter läser om det som lead redan har läst.
- **Ingen sammanfattning per fil som delas mellan agenter och körningar.** Den skulle nycklas på filens hash.
- **Ingen kontroll av dubbelarbete.** Två agenter kan få samma analysuppgift utan att det upptäcks.

### 9. Användarstyrda budgetar och återupptagning: Delvis

**Finns:**
- **Budgetar:** månadsbudget per person, projektbudget och ett tak per körning. Taket kontrolleras exakt i gatewayen, även när agenter arbetar samtidigt.
- **Teamkörningen:** paus, fortsätt och omförsök.

**Saknas:**
- **Tool Engine-körningens tak är fast** (2 USD). Det går inte att ställa in i gränssnittet.
- **En körning som når taket kan inte fortsättas** med en höjd budget.

## Plan

Stegen bygger på varandra. Varje steg ska vara mätbart och provat innan nästa börjar.

### Steg 0. En mätbänk: bättre än den bästa enskilda modellen?

Utan mätning vet vi inte om Orqestra är bättre. Vi kör samma stora uppgifter på två sätt:
- med den starkaste enskilda modellen ensam (Opus 5.5 eller GPT-6.2 Astra, med samma verktyg);
- med Orqestra.

Vi mäter tre saker: andel godkända dolda acceptanstester, kostnad och tid. Mönstret finns redan i `scripts/e2e-orqestra-ai.mjs`, där agenterna aldrig ser acceptanstesterna.

Förslag på 4–6 uppgifter:
- en refaktorering över många filer;
- en ny funktion med databas och tester;
- analys av ett långt dokument;
- research med flera källor;
- en uppgift som är större än ett kontextfönster.

Mätbänken kostar riktiga pengar. Varje körning kräver Philips godkännande och ett tak.

### Steg 1. Körjournal och återupptagning i Tool Engine

Krav 4 och 9.

- **Vad som sparas:** varje agents meddelanden, områden, filversioner, delade anteckningar och budget, efter varje steg och på den här datorn. Teamkörningens kontrollpunkter är förebilden.
- **Återupptagning:** en körning som stoppas av Stopp, budget, tid, anropsgräns eller omstart kan fortsätta där den var.
- **Budget i gränssnittet:** användaren väljer budget före start och kan höja den när taket nås ("Fortsätt med 2 USD till").

**Status 2026-12-11 (PI-1, första delen):** journalen och återupptagningen finns i Tool Engine
(`tool-engine/journal.ts`). Det som finns:

- **Vad som sparas:** journalen skrivs efter varje steg. Den innehåller varje agents samtal (med leverantörens
  resonemang oförändrat), filer, anteckningar, kostnad, tokens och tur.
- **Verktygsanrop som ändrar något** skrivs ner innan de körs. Ett anrop som pågick när appen stannade körs aldrig om
  av sig självt: agenten får veta att det avbröts och kontrollerar läget först.
- **Återupptagning efter stopp, tak, leverantörsfel eller omstart:**
  - körningen behåller sitt id, så gatewayens tak för körningen räknar med det som redan har betalats;
  - agenter som arbetade fortsätter, och huvudagenten hämtar deras resultat;
  - en avslutad körning körs inte om;
  - ett högre tak låter en körning som stoppades av taket fortsätta.
- **Lagringen är ett gränssnitt:** filer på datorn nu, en databastabell när körningarna flyttar till molnet.

Detta är inte gjort ännu:

- appens knapp "Fortsätt" och var journalerna sparas i `ORQESTRA_HOME` (PI-1, andra delen);
- att en tur som pågick vid en krasch frågas igen och betalas igen för den del som leverantören hann debitera.

### Steg 2. Kontextfönster per modell och överlämning i stället för radering

Krav 3 och 4.

- **Fönster per modell:** gatewayen anger fönstret per modell i `GET /models`, och komprimeringen räknar mot det.
- **Överlämning nära gränsen:** när en agent närmar sig gränsen skriver en billig modell en strukturerad överlämning: mål, gjort, filer, öppna frågor och nästa steg (formatet i `handoff.ts`).
- **Ny instans tar över:** samma roll och samma område, på samma eller en modell med större fönster. `too_long` blir då ett byte, inte ett fel.

### Steg 3. Projektkunskap: delat, beständigt och sökbart minne

Krav 2, 3 och 8.

- **Var:** en kunskapsbas per projekt, som motorn skriver.
- **Innehåll:**
  - filsammanfattningar nycklade på filens hash;
  - beslut;
  - fynd med källa;
  - testresultat;
  - vad som är undersökt och av vem.
- **Verktyg:** `recall` (sök) och `remember` (spara, med källa). `read_file` kan svara med sammanfattningen när filen är oförändrad och agenten bara behöver en överblick.
- **Behörighet:** följer projektets regler. I delade projekt ser bara behöriga agenter privat innehåll.
- **Filindex:** Tool Engine får `ResourceIndex` från teamkörningen.

### Steg 4. Budget per deluppgift

Krav 1.

- **Uppskattning före start:** lead uppskattar kostnaden per deluppgift.
- **Reservation:** motorn reserverar en delbudget per deluppgift, och det som blir över går tillbaka till potten.
- **Fråga i stället för att ta mer:** en deluppgift som når sin del frågar lead om mer i stället för att ta från andra.
- **Uppföljning:** uppskattning och utfall sparas, så att routern lär sig vad uppgifter kostar.

### Steg 5. Parallell läsning med billiga och gratis modeller

Krav 5 och 6.

- **Nytt verktyg för lead:** "läs och sammanfatta".
- **Uppdelning:** underlaget delas i bitar, filer eller avsnitt.
- **Läsning:** billiga eller gratis modeller sammanfattar bitarna samtidigt, utan verktyg och med ett fast format. Svaren sparas i projektkunskapen.
- **Sammanställning:** en stark modell sammanställer.
- **Gratismodeller:** tillåts för deluppgifter utan verktyg.

### Steg 6. Verifiering som regel i kod

Krav 6 och 7.

- **Ändrad kod:** tester och granskning på en annan modellfamilj, alltid.
- **Siffror:** räknas om.
- **Research:** varje citerat påstående kontrolleras mot källan.
- **Kaskad:** en billig modell gör ett utkast, verifieringen avgör och arbetet eskalerar bara vid underkänt. Det är här kostnaden hålls nere.

## Vad som inte är provat

- **Tool Engine i stor skala:** har körts i Commercial med riktiga modeller på mindre uppgifter, men inte på ett stort projekt.
- **Bättre än en enskild modell:** att Orqestra slår den bästa enskilda modellen är ännu inte mätt. Steg 0 finns för det.
- **Statusen ovan** bygger på läsning av koden och dokumentationen, inte på nya körningar.
