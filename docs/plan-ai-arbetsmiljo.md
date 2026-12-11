# Orqestra som AI-arbetsmiljö: inventering och teknisk plan

Philip gav uppdraget 2026-12-10. Planen ska göra Orqestra till en central, intelligent och autonom arbetsmiljö med fem
faser: AI Workspace, Cloud, autonom AI, expansion och ekosystem. Arkitekturplanen för längre uppgifter
([langa-uppgifter.md](langa-uppgifter.md), PR #124) har fortfarande högst prioritet och är en del av den här planen,
inte ett separat spår.

Dokumentet har sex delar:
- de viktigaste arkitekturbesluten;
- inventering per område;
- den gemensamma grunden som behöver byggas först;
- den första integrationen;
- delprojekten med acceptanskriterier;
- vad som behöver Philips godkännande.

Uppgifter om externa tjänster som inte är bekräftade är markerade **(att verifiera)**.

## Philips beslut (2026-12-10)

1. **Arkitekturen B1–B7 är godkänd**, med en gemensam TypeScript-kärna, Supabase och kortlivade containrar. B6 är förstärkt (avsnitt 2).
2. **Integrationsordning:** GitHub flyttas in i navet, sedan Notion som första nya integration. Därefter Google Drive, Google Kalender, Microsofts tjänster och Slack.
3. **Gmail väntar**, liksom den betalda säkerhetsgranskningen. Kraven är dokumenterade i avsnitt 3.2 så att arbetet kan återupptas.
4. **Containerleverantörer:** två får utvärderas på verkliga gratisnivåer. Ingen betald tjänst, automatisk uppgradering eller debiterbar överförbrukning aktiveras utan Philips godkännande. Ett konto som kräver betalkort och saknar hårt tak räknas som betalt och kräver godkännande.
5. **Betalningar och abonnemang flyttas till fas 1** (delprojekt P1–P3), så att en privat kommersiell beta kan lanseras långt innan visionen är klar. Stripe körs i testläge tills Philip godkänner riktiga betalningar.
6. **En begränsad molnprototyp (C0) tidigareläggs** till direkt efter körjournalen och säkerhetsgrunden. Den väntar inte på Workspace-funktionerna.
7. **Kostnadstaket på 15 USD** gäller den första mätbänksomgången totalt. Varje senare omgång behöver ett eget godkänt tak.

**Utvecklingsprinciper:**
- Fortsätt med mätbänken och körjournalen enligt [langa-uppgifter.md](langa-uppgifter.md) (#124).
- Återanvänd befintlig kod. Ingen parallell implementation av samma funktion.
- Bygg små, kompletta funktioner som riktiga användare kan testa.
- Verifiera officiell dokumentation, priser, licenser och kommersiella villkor innan en extern tjänst integreras.
- Behåll den minimalistiska designen.
- Intelligence (kärnmotorn, spår A) och Platform (arbetsmiljön, spår B) utvecklas parallellt när beroendena tillåter det.
- Större arkitekturavvikelser, nya kostnader, känsliga produktionsändringar och irreversibla åtgärder kräver Philips godkännande. Mindre tekniska beslut tas självständigt inom planen.

## 1. Sammanfattning

Orqestra har redan mer grund än man ser utifrån:
- En gateway med 27 modeller, budgetar som kontrolleras exakt på servern och tydliga felklasser.
- En router som väljer billigaste tillräckliga modell.
- Två arbetsmotorer: teamkörning och Tool Engine.
- Sandlådor för kod.
- En GitHub-förmedlare där agenter aldrig håller nycklar.
- Delade projekt med roller och synkade arbetsytor i Supabase.
- En Live-server på DigitalOcean.
- Sparade agenter med skills, export till Word, PDF och Google Docs, och förhandsvisning av appar.

Det som saknas för visionen är fyra gemensamma byggstenar som allt annat vilar på:

1. **Körjournal:** körningar som överlever avbrott och kan flyttas mellan dator och moln (PR #124, steg 1, pågår).
2. **Centralt verktygssystem:** varje förmåga, intern eller extern, är ett verktyg med behörighet, riskklass och logg, och nycklarna stannar hos Orqestra.
3. **Projektkunskap:** beständigt, sökbart minne som alla behöriga agenter delar (PR #124, steg 3).
4. **Ursprungsmärkning:** innehåll från externa källor märks som opålitligt, så att promptinjektion inte kan styra verktyg.

**Rekommenderad ordning:**
- **Gemensam grund:** körjournal, verktygssystem med integrationsnav, projektkunskap och ursprungsmärkning.
- **GitHub:** flyttas in i navet som bevis på vägen med egna API-adaptrar.
- **Notion:** första nya integrationen, och bevis på MCP-vägen.
- **Google Drive, Google Kalender, Microsofts tjänster och Slack**, i den ordningen, med smala behörigheter. **Gmail** väntar på beslut om Googles säkerhetsgranskning.
- **Betalningar och abonnemang** i fas 1, i testläge, för en privat kommersiell beta.
- **En begränsad molnprototyp** direkt efter körjournalen och säkerhetsgrunden.

Den fulla molnkörningen (fas 2) bygger på körjournalen och prototypen. Permanenta agenter och automatiseringar (fas 3)
bygger på molnet, verktygssystemet och projektkunskapen.

## 2. Arkitekturbeslut

Varje beslut har en motivering och de alternativ som valdes bort.

**B1. Ett centralt verktygssystem, där modellen aldrig rör nycklar.**
- **Beslut:** varje förmåga är ett verktyg med en beskrivning (*manifest*). Det gäller filer, webb, kod, GitHub, Gmail, Notion och alla andra. Manifestet innehåller:
  - namn och parametrar;
  - riskklass: läsa, skriva eller oåterkalleligt;
  - vilka behörigheter (scopes) som krävs och vilken känslighet datan har;
  - vem som får använda verktyget.
- **Utförande:** Orqestra utför anropet och modellen får bara resultatet.
- **Varför:**
  - Det är redan så Tool Engine och GitHub-förmedlaren fungerar (`tool-engine/tools.ts`, `github/broker.ts`).
  - Mönstret uppfyller säkerhetskraven: inga nycklar till modeller, godkännande av känsliga åtgärder och loggning.
- **Bortvalt:** att låta modellernas egna verktyg (som Claude Codes MCP) nå tjänsterna direkt. Då förlorar vi behörighetskontroll, loggning och möjligheten att låta alla modeller använda samma integrationer.
- **Första delen på plats: godkännanden.** `access/direct-approvals.ts` är den gemensamma platsen för godkännanden av åtkomst
  som lämnar den vanliga chatten: kommandon, Chrome och webbsökning. Webbsökning frågas medan svaret väntar, med
  *Allow* (det här svaret), *Always allow* (projektet, sparas tills det återkallas under Settings → Permissions) och
  *Deny*. Kortet visar varför sökningen behövs, exakt vad som skickas och vart. Samma svar gäller alla sökningar i
  svaret, både Orqestras egen och de som en agent gör efter att Manager delegerat (`ChatRequest.webPermit`). G2 bygger
  vidare på samma modul när verktygen får manifest, i stället för att lägga till ett eget godkännandesystem.

**B2. MCP och egna API-adaptrar, bakom samma gränssnitt.**
- **Beslut:** en integration är antingen en *MCP-anslutning* (Model Context Protocol) till en officiell server hos tjänsten, eller en *egen adapter* mot tjänstens API. Båda blir verktyg enligt B1.
- **Varför MCP:** det har blivit standarden för att ansluta AI till tjänster. Specifikationen behandlar MCP-servrar som OAuth-resursservrar, och många tjänster har officiella fjärrservrar. Då slipper vi underhålla en egen klient per tjänst.
- **Varför egna adaptrar:** MCP-servrarnas verktyg är ibland för breda (ett enda "gör vad som helst") eller saknar riskklasser. Egna adaptrar används där vi behöver finare behörigheter, eller där tjänsten saknar en bra server.
- **Riskklass för MCP-verktyg:** varje verktyg får en riskklass i ett manifest som Orqestra äger. Ett okänt verktyg är blockerat tills det har verifierats (B6).
- **Bortvalt:** bara MCP (för lite kontroll) och bara egna adaptrar (för dyrt att skala till många tjänster).

**B3. Modeller utan verktygsanrop får integrationer genom Manager.**
- **Beslut:** en modell utan verktygsanrop ber om en åtgärd i ett kort strukturerat block. Orqestra kontrollerar och utför den, eller så delegerar Manager steget till en agent som har verktyg.
- **Varför:** mönstret finns redan i teamkörningen (`team/return-brief.ts`, `team/context-request.ts`). Gratismodellerna (Groq, Cloudflare, Kimi) kan då vara med utan egna verktyg.

**B4. En kärna i TypeScript som körs både på datorn och i molnet.**
- **Beslut:** motorn (Tool Engine, router, verktyg, körjournal, projektkunskap) flyttas stegvis till `packages/`, fri från Electron.
  - Desktopappen kör den i huvudprocessen.
  - En molnarbetare kör samma kod i Node.
  - Gränssnittet är redan webbteknik (React i `apps/desktop/src/ui`) och kan återanvändas för webbversionen.
- **Varför:** kravet att inte ha separata kopior av affärslogiken. Det mesta i `main/` är redan skrivet "free of Electron" för att kunna testas.
- **Bortvalt:** att skriva om molndelen i Python eller Go, vilket ger två kodbaser.

**B5. Supabase styr och lagrar, och körningarna sker i containrar som stängs av när de inte används.**
- **Supabase ansvarar för:** konton, Postgres (körjournal, köer, agenter, automatiseringar, logg), Storage (arbetsytor och filer), Realtime och Edge Functions (gateway och webhooks).
- **Körningar:** sker i kortlivade containrar som startas per körning och stängs när de är klara, med en sandlåda per körning. Inga servrar per användare som alltid är igång.
- **Varför:**
  - Supabase används redan, är betalt (Pro) och har radnivåsäkerhet för att isolera användare.
  - Edge Functions har för kort körtid för agentloopar som pågår i timmar, så själva arbetet måste ske någon annanstans.
  - Containrar som stängs av kostar nästan ingenting när ingen kör.
- **Alternativ för containrarna (att utvärdera i fas 2):** Fly.io Machines, Google Cloud Run Jobs, Cloudflare Containers, AWS Fargate, samt sandlådor för kod som E2B och Daytona.
- **Live-servern** på DigitalOcean finns kvar för realtidssynk. Den är redan betald och liten.

**B6. Ursprungsmärkning och skydd mot promptinjektion, i kod.**
- **Beslut:** allt som kommer utifrån märks med ursprung och räknas som opålitligt. Det gäller webbsidor, mejl, dokument från andra, filer från integrationer, sökresultat och svar från MCP-servrar. Märkningen följer innehållet genom körjournalen, sammanfattningar och projektkunskapen, så att den inte försvinner när en agent skriver om texten.
- **Alla kontroller ligger i kod**, i verktygssystemet (B1), före varje anrop. Ingen kontroll är beroende av att modellen följer instruktioner. Opålitligt innehåll ges till modellen som data i tydliga avgränsningar, aldrig som instruktioner, men det är ett komplement och inte skyddet.
- **Skyddet omfattar:**
  1. **Dataläckage åt alla håll.** När en körning har både privata uppgifter och opålitligt innehåll i kontexten får inga privata uppgifter lämna Orqestra utan godkännande. Det gäller skrivande verktyg, men också sökfrågor till webben, anrop till modeller hos andra leverantörer än körningens, parametrar till MCP-verktyg och nätverksanrop från sandlådan (som saknar nätverk som standard). Även en läsåtgärd mot en extern adress räknas, eftersom själva adressen eller frågan kan bära data.
  2. **Skadliga åtgärder inom samma tjänst.** Att radera, skriva över, dela, ändra behörigheter eller skicka vidare inom en och samma tjänst kräver godkännande efter att opålitligt innehåll lästs, även om ingen annan tjänst är inblandad. Oåterkalleliga åtgärder kräver alltid godkännande.
  3. **Ingen behörighetseskalering.** En agent kan aldrig få fler behörigheter än den som startade den. Manager kan delegera en uppgift men inte en behörighet som Manager själv saknar, och en underagent ärver den strängaste märkningen från sin uppdragsgivare. Godkännanden gäller en åtgärd med givna parametrar, inte en hel agent eller körning.
  4. **Instruktioner från opålitliga källor.** Text från MCP-servrar (även verktygsbeskrivningar), dokument, mejl och webbsidor kan aldrig ändra en agents behörigheter, mål, budget eller godkännanderegler. Verktygsbeskrivningar från en MCP-server fryses när verktyget godkänns, och en ändring kräver ny granskning.
  5. **Återkallade behörigheter och utgångna token.** Behörigheter och token kontrolleras vid varje anrop, inte bara vid start. En återkallad integration, ett utgånget token eller en borttagen projektroll stoppar anropet direkt, även mitt i en lång körning eller efter återupptagning. Ett token förnyas bara av integrationsnavet och aldrig med bredare behörighet än den användaren godkände.
- **Okända verktyg är blockerade som standard.** Ett verktyg, även från en ansluten MCP-server, kan inte anropas förrän dess funktion, behörighet och riskklass har verifierats och står i ett manifest som Orqestra äger. Nya eller ändrade verktyg hos en server blockeras tills de granskats.
- **Varför:** detta är den största säkerhetsrisken med integrationer. Modeller kan luras, så skyddet måste hålla även när modellen gör exakt det en angripare vill.

**B7. Datamodellen förbereds för organisationer redan nu.**
- **Beslut:** nya tabeller nycklas på ägare (person eller organisation) och projekt, med radnivåsäkerhet från början. Exempel: körjournal, agenter, automatiseringar, integrationer, logg.
- **Varför:** Business och marknadsplats blir då tillägg i stället för migreringar av befintlig data. Befintliga tabeller ändras bara genom nya migreringar och med Philips godkännande.

## 3. Inventering per område

Varje område beskrivs i samma ordning:
- **Finns:** vad som redan är byggt.
- **Återanvänd:** vad som kan användas vidare.
- **Saknas:** vad som behöver byggas.
- **Alternativ:** tekniska vägar.
- **Risker:** beroenden och säkerhetsrisker.
- **Kostnad:** utveckling och drift.
- **Prioritet:** var i ordningen området hamnar.
- **Verifiering:** hur vi provar att det fungerar.

**Utvecklingsstorlek** gäller för Claude och Codex tillsammans:

| Storlek | Tid |
|---|---|
| S | högst en vecka |
| M | 1–3 veckor |
| L | 3–6 veckor |
| XL | mer än 6 veckor |

**Driftkostnader** är grova storleksordningar och ska kontrolleras mot leverantörernas prislistor innan något köps.

### 3.1 Kärnmotorn: routing, körningar, minne och mätning

- **Finns:**
  - Router för hela appen (`intelligent-routing.ts`): bedömning av uppgifter, billigaste tillräckliga modell, statistik från riktiga körningar och en billig bedömare.
  - Tool Engine: lead, deluppgifter, granskning och budget.
  - Teamkörning med kontrollpunkter och återupptagning.
  - Gateway med budgetar, körningstak, felklasser och webbsökning.
  - Mätbänken (steg 0, pågår i `tools/bench/`).
- **Återanvänd:** allt ovan. Teamkörningens kontrollpunkter, överlämningar och filindex flyttas till Tool Engine (#124).
- **Saknas:** körjournal och återupptagning i Tool Engine, överlämning vid fullt kontextfönster, projektkunskap, budget per deluppgift, parallell läsning och verifieringsregler. Detta är steg 1–6 i #124.
- **Risker:** ändringar i motorn kan försämra kvaliteten utan att det märks. Mätbänken finns för att upptäcka det.
- **Kostnad:**
  - Utveckling: L totalt för steg 1–6.
  - Drift: mätbänken högst 15 USD per omgång, enligt Philips godkännande.
- **Prioritet:** högst. Körjournalen och projektkunskapen är också grunden för fas 1–3.
- **Verifiering:** mätbänken före och efter varje steg, plus enhetstester. Acceptanskriterierna finns i avsnitt 6.

### 3.2 Integrationer

- **Finns:**
  - **GitHub-förmedlaren** (`github/broker.ts`): agenter håller aldrig nycklar, varje steg är typat och loggat, autonominivåer och push efter godkännande.
  - **Canvas LMS** (`canvas/`): personlig token som sparas krypterat och bara skickas till Canvas-adressen.
  - **Tool catalog** (`capabilities/tool-catalog.ts`): ett skelett för integrationer kopplade till en leverantörsadapter, där behörigheten kontrolleras igen vid användning.
  - **Skills** (`skill-store.ts`) och **sparade agenter** (`profile-store.ts`).
  - **Godkännandedialogen** (`tool-engine/approvals.ts`) och behörighetsmodellen (`permissions.ts`).
  - **Krypterad lagring** av hemligheter på datorn med Electrons `safeStorage`.
  - **Claude Codes MCP** används bara för Chrome-tillägget. Annars är MCP avstängt (`--strict-mcp-config`).
- **Återanvänd:**
  - Förmedlarmönstret: typade steg, logg och godkännande.
  - safeStorage för token på datorn.
  - Godkännandedialogen och riskklasserna i `permissions.ts`.
  - Canvas-adaptern som mall för en enkel adapter med token.
- **Saknas:**
  - ett integrationsnav: register över anslutningar, OAuth-flöde med PKCE, förnyelse av token, MCP-klient (fjärr över HTTP, lokal över stdio);
  - verktygsmanifest med riskklass;
  - behörighet per agent och projekt;
  - en logg som visar vilken agent som använde vilken integration;
  - en vy där användaren kopplar från;
  - token i molnet (Supabase Vault eller krypterad kolumn) när molnkörning kommer.
- **Alternativ per tjänst:**

| Tjänst | Väg | Vad som går att göra | Kommersiellt och tekniskt |
|---|---|---|---|
| GitHub | Befintlig förmedlare (gh CLI). I molnet en GitHub App | Repo, PR, issues, checks, kod | Inga avgifter. En GitHub App behövs för molnet |
| Notion | Officiell fjärr-MCP med OAuth **(att verifiera)**, annars REST API | Söka, läsa, skapa och uppdatera sidor och databaser | Publik integration med OAuth. Granskning bara för listning i deras katalog **(att verifiera)** |
| Google Kalender | Google Calendar API | Läsa och skapa händelser | Känslig behörighet: Googles verifiering av appen, ingen extern säkerhetsgranskning **(att verifiera)** |
| Google Drive | Drive API med `drive.file` (bara filer som användaren väljer) | Öppna, skapa och exportera dokument | `drive.file` är en smal behörighet. Full åtkomst är begränsad och kräver granskning **(att verifiera)** |
| Gmail | Gmail API | Läsa, sammanfatta och skicka | **Begränsad behörighet.** Kräver Googles säkerhetsgranskning (CASA) av en extern granskare varje år när data passerar en server. Kostnaden är inte offentlig och måste offereras |
| Outlook, OneDrive, Teams | Microsoft Graph | Mejl, kalender, filer, chatt | Gratis API. Verifiering av utgivare. Företagskunder kan kräva godkännande av sin administratör |
| Slack | Slack Web API, eventuell officiell MCP **(att verifiera)** | Läsa och posta meddelanden, kanaler | OAuth-app. Granskning för listning i Slack Marketplace |
| Supabase | Management API och officiell MCP-server | Databaser, migreringar, funktioner | Riskfylld: kan ändra databaser. Bara med godkännande per åtgärd, och aldrig mot Orqestras egna projekt |
| Figma | REST API och Dev Mode MCP **(att verifiera)** | Läsa filer, komponenter och kommentarer. Att skapa design via API är begränsat | Exportera och läsa är realistiskt. Att redigera design fullt ut är det inte |
| Dropbox | Dropbox API (OAuth) | Filer | Kräver produktionsgodkännande hos Dropbox innan många användare kan ansluta **(att verifiera)** |

- **Risker:**
  - promptinjektion via mejl och dokument (B6);
  - för breda behörigheter;
  - token som läcker i loggar;
  - tjänster som ändrar sina API:er;
  - Googles granskning för Gmail.
- **Kostnad:**
  - Navet: L.
  - Varje ny integration ovanpå navet: S–M.
  - Drift för integrationer på datorn: noll.
  - Gmail-granskningen: en extern kostnad som Philip behöver godkänna.
- **Prioritet:** fas 1. Navet och GitHub först, sedan Notion, sedan Google Drive, Google Kalender, Microsofts tjänster och Slack.
- **Gmail, krav för att återuppta (beslut: väntar):**
  - Gmail-behörigheterna (`gmail.readonly`, `gmail.modify`, `gmail.send` med flera) är *begränsade* hos Google. En app som läser eller lagrar Gmail-data på en server måste klara Googles verifiering av begränsade behörigheter, och sedan en säkerhetsgranskning (CASA) av en granskare som Google godkänt. Granskningen görs om varje år.
  - Kostnaden är inte offentlig och tas fram genom offert från en godkänd granskare. Granskningen tar flera veckor.
  - Förutsättningar innan vi ansöker: publik integritetspolicy och hemsida på en verifierad domän, en beskrivning av varför varje behörighet behövs, en demovideo av OAuth-flödet, och dokumenterad hantering av data (lagring, kryptering, radering, åtkomst).
  - Alternativ som kan undersökas innan granskningen: att Gmail-data bara behandlas lokalt på användarens dator och aldrig når våra servrar, eller smalare behörigheter. Om det räcker för att slippa granskningen måste verifieras mot Googles regler **(att verifiera)**.
  - Källor: [Googles krav för begränsade behörigheter](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification), [Google om säkerhetsgranskningen](https://support.google.com/cloud/answer/13465431).
- **Verifiering:**
  - fejkade tjänster i CI för varje adapter och MCP-anslutning;
  - ett testkonto per tjänst för en manuell kontroll;
  - tester som visar att token aldrig når modellen eller loggen;
  - tester med injektionsförsök i dokument och mejl som inte får leda till en åtgärd.

### 3.3 Orqestra Workspace: dokument, kalkyl, presentationer och annat material

- **Finns:**
  - Markdown-rapporter med export till Word (`docs/docx.ts`, egen kod utan beroenden), PDF och Google Docs (`docs/document.ts`), inklusive matematik (KaTeX).
  - PDF-text (`pdf/pdf-text.ts`).
  - Visualiseringar: Plotly-grafer, 3D, Mermaid och interaktiva reglage (`ui/Visual.jsx`).
  - Förhandsvisning av webbsidor och appar i en isolerad ram (`preview/`), och appar som körs i containrar (`sandbox/`).
  - Projektfiler i `workspace/` med synk till Supabase Storage och versioner per hash.
  - Bilder i chatten.
- **Återanvänd:** filmodellen och synken, exporten, förhandsvisningen och visualiseringarna.
- **Saknas:**
  - **Kalkylblad:** en tabellvy med formler och `.xlsx`.
  - **Presentationer:** `.pptx` eller HTML-presentationer.
  - **Redigering:** att redigera dokument direkt i appen.
  - **Dashboards** som sparade filer.
  - **Bildredigering.**
  - **Ett gemensamt "material"-begrepp** som agenter kan läsa och skriva via verktyg, med versioner, och som kopplas till projektkunskapen.
- **Alternativ:** etablerade öppna bibliotek, inga egna motsvarigheter.

  | Material | Tänkbara bibliotek |
  |---|---|
  | Dokument | Markdown som källformat, redigerare som TipTap eller ProseMirror (MIT) |
  | Kalkylblad | Läsa och skriva `.xlsx`: SheetJS CE eller ExcelJS. Formler: HyperFormula (licensen kräver kontroll). Tabellvy: Univer, Fortune-sheet eller Handsontable (Handsontable har kommersiell licens) |
  | Presentationer | pptxgenjs för `.pptx`, reveal.js för HTML |
  | PDF | pdf.js för visning |
  | Diagram | befintliga Plotly och Mermaid |

- **Risker:** licenser (GPL och kommersiella licenser ska undvikas i en sluten app), formler som räknar fel, stora filer i synken, och makron eller skript i dokument som aldrig får köras.
- **Kostnad:**
  - Utveckling: M per materialtyp. Kalkylblad L.
  - Drift: lagring i Supabase Storage, som ingår upp till en gräns i Pro.
- **Prioritet:** fas 1, efter verktygssystemet. Kalkylblad först, eftersom finansiella modeller ger stort värde och chatten saknar dem helt i dag.
- **Verifiering:**
  - räkna om formler i skapade filer och jämföra med kända svar;
  - öppna exporterade filer i LibreOffice i CI (huvudlöst) och kontrollera innehållet;
  - mätbänksuppgifter som skapar och ändrar material.

### 3.4 Orqestra Cloud

- **Finns:**
  - Supabase-projekten Dev och Commercial: Auth, Postgres med 40 migreringar, Storage och Edge Functions (gatewayen).
  - Hanterade arbetsytor i Storage med radnivåsäkerhet och versioner (`managed-workspace.ts`).
  - Synk mellan datorer (`workspace-sync.ts`).
  - Live-servern på DigitalOcean: WebSocket, realtid och arbetsyteserver med biljetter från Supabase.
  - Notiser på datorn.
  - Teamkörningens kontrollpunkter.
- **Återanvänd:** allt ovan. Supabase styr och lagrar (B5). Live-servern används för realtid.
- **Saknas:**
  - körjournal i Postgres;
  - en jobbkö;
  - en molnarbetare som kör motorn (B4);
  - sandlåda per körning i molnet;
  - token för integrationer i molnet;
  - push-notiser till telefon och e-post;
  - en vy över pågående molnkörningar;
  - val mellan lokal körning och molnkörning;
  - resursbudget per körning.
- **Alternativ:**
  - **Containrar per körning:** Fly.io Machines, Cloud Run Jobs, Cloudflare Containers eller Fargate.
  - **Sandlådor för kod:** E2B, Daytona, eller Firecracker hos Fly.
  - **Kö:** Postgres-tabell med `SKIP LOCKED`, eller Supabase Queues (pgmq).
  - **Push:** Expo eller Firebase Cloud Messaging för mobil, Supabase Auth-mejl eller en SMTP-tjänst för e-post.
- **Risker:**
  - Kod som modeller skriver kör i vår infrastruktur. Det kräver strikt isolering och inga nycklar i miljön (regel 3 gäller även här).
  - Kostnader som skenar. Det kräver hårda tak per körning och per användare, som redan finns i gatewayen.
  - Leverantörsberoende. Det minskas med OCI-containrar som kan flyttas.
- **Kostnad:**
  - Utveckling: XL totalt, i delprojekt.
  - Drift: containrar som stängs av kostar ungefär öre till kronor per körtimme. AI-anropen dominerar.
  - Fast kostnad: Supabase Pro (finns) och Live-servern (finns).
  - Ett konto hos en containerleverantör behöver Philips godkännande.
- **Prioritet:** en begränsad prototyp (C0) i fas 1, direkt efter körjournalen (G1) och säkerhetsgrunden (G2, G4). Den fulla molnkörningen i fas 2. Körjournalen utformas redan nu så att den kan ligga i Postgres.
- **Molnprototypen C0:** målet är enkelt. Användaren ger Orqestra en uppgift, stänger datorn, öppnar appen senare och ser resultatet.
  - Bara Tool Engine utan integrationer. Arbetsytan synkas via den befintliga synken till Supabase Storage.
  - En körning åt gången per användare, med hårt tak för tid och kostnad, och bara för inbjudna testanvändare.
  - Körs på en gratisnivå hos en av de två utvärderade containerleverantörerna, utan betalning eller överförbrukning.
  - AI-anropen går genom gatewayen med samma budgetar som i dag. Containern får aldrig leverantörernas nycklar, bara en kortlivad biljett för den enda körningen.
- **Verifiering:**
  - en körning som startas på datorn och fortsätter i molnet efter att appen stängts;
  - avbrottstester (döda arbetaren mitt i ett steg) som inte ger dubbla debiteringar eller åtgärder;
  - lasttester på kön;
  - en kostnadsrapport per körning som stämmer med gatewayens debitering.

### 3.5 Permanenta AI-agenter

- **Finns:**
  - **Sparade agenter** (`profile-store.ts`): namn, roll, en permanent nyckel, skills och åtkomst till datorn per projekt.
  - **Manager-minne:** 40 fakta i chatten.
  - **Roller i teamkörningen.**
  - **Modellval** per agent eller automatiskt.
- **Återanvänd:** agentens permanenta nyckel som identitet, skills och behörighetsmodellen.
- **Saknas:** agenter som sparas i molnet (de ligger i dag på datorn) med:
  - eget minne (en del av projektkunskapen, med ägare);
  - budget per agent;
  - schemalagda uppgifter;
  - godkända integrationer;
  - historik.

  Manager behöver också kunna samordna flera permanenta agenter.
- **Alternativ:** en agent är en rad i Postgres (instruktioner, behörigheter, budget, minnesnamnrymd). Modellen väljs vid varje körning av routern och är inte låst.
- **Risker:** behörigheter som växer med tiden, minne som blir fel och styr agenten fel, och kostnader för schemalagt arbete.
- **Kostnad:** utveckling M ovanpå fas 1–2. Driftkostnaden bestäms av AI-anropen, med budget per agent.
- **Prioritet:** fas 3.
- **Verifiering:**
  - en agent med schemalagd uppgift kör, når sin budget och stannar;
  - en agent utan behörighet till en integration kan inte använda den, inte heller via Manager;
  - historiken stämmer med körjournalen.

### 3.6 Automatiseringar

- **Finns:** inget schemaläggningssystem för användare. GitHub Actions används bara för repot.
- **Återanvänd:** körjournal, molnarbetare, verktygssystem, budgetar och godkännanden.
- **Saknas:**
  - **Utlösare:** tid (cron), händelser (webhooks från GitHub, Gmail, Google Kalender) och villkor (en kontroll som körs med ett intervall).
  - **Tolkning av naturligt språk** till en automatisering, med bekräftelse.
  - **En vy** med senaste och nästa körning, resultat och kostnad.
  - **Paus, ändra och avsluta.**
- **Alternativ:**
  - Supabase `pg_cron` för tid.
  - Edge Functions som tar emot webhooks och lägger jobb i kön.
  - Lokalt kan en enkel schemaläggare i appen köra medan datorn är på, som ett första steg innan molnet finns.
- **Risker:**
  - En automatisering som gör känsliga saker utan att någon ser. Därför gäller samma godkännanden som i chatten: en åtgärd som kräver godkännande väntar och skickar en notis.
  - En loop som kostar pengar. Därför finns tak per automatisering och per månad.
  - Webhooks som förfalskas. Därför kontrolleras signaturerna.
- **Kostnad:** utveckling M–L. Drift: `pg_cron` och Edge Functions ingår i Supabase inom Pro-kvoten **(att verifiera mot nuvarande förbrukning)**.
- **Prioritet:** fas 3. En lokal schemaläggare kan komma redan i fas 1–2 för att testa med riktiga användare.
- **Verifiering:**
  - de fyra exemplen i uppdraget som riktiga automatiseringar mot testkonton;
  - test att en automatisering aldrig kör en åtgärd som kräver godkännande utan godkännande;
  - test att budgettaket stoppar den.

### 3.7 Webb och mobil

- **Finns:**
  - Gränssnittet är React (`apps/desktop/src/ui/*.jsx`) med en preload-brygga (`chat:`, `team:`, `teams:`).
  - Affärslogiken ligger i Electrons huvudprocess, men är till stor del fri från Electron.
  - Supabase Auth fungerar redan för konton.
- **Återanvänd:** React-komponenterna, Supabase Auth och datamodellen. Bryggans anrop kan få en motsvarighet över HTTP och WebSocket.
- **Saknas:**
  - ett API i molnet för det som i dag är anrop till huvudprocessen;
  - synk av chattar (de ligger i dag lokalt i `ORQESTRA_HOME`);
  - en webbklient som kör mot molnet;
  - en mobilapp.
- **Alternativ:**
  - **Webb:** samma React-UI som en PWA mot molnets API.
  - **Mobil:** PWA först. Sedan React Native (Expo) eller Capacitor som återanvänder webbklienten.
  - Native i Swift eller Kotlin väljs bort: det ger dubbel logik.
- **Risker:** att logik börjar dupliceras om API:et inte kommer först, och lagringen av hemligheter i webbläsaren (B1 löser det, eftersom nycklarna ligger i molnet).
- **Kostnad:** utveckling L (webb) plus M (mobil som PWA eller Capacitor). Drift: statisk hosting (låg), resten via Supabase.
- **Prioritet:** fas 4. B4 och synk av chattar förbereds i fas 2.
- **Verifiering:** samma Playwright-tester mot webbklienten som mot desktop, och synktester mellan två enheter.

### 3.8 Orqestra Business

- **Finns:**
  - team, delade projekt, projektroller och administratörer för arbetsytor;
  - inbjudningar;
  - projektbudget i gatewayen;
  - användningslogg per anrop (`usage-ledger.ts`) och ändringslogg (`access/change-ledger.ts`);
  - integritet för privata Manager-körningar.
- **Återanvänd:** roller, delade projekt, projektbudgetar och loggar.
- **Saknas:**
  - organisationer som ägare;
  - avdelningar;
  - central fakturering (det finns ingen betalleverantör i dag);
  - budget per avdelning;
  - en administratörspanel;
  - en revisionslogg som inte kan ändras;
  - gemensamma integrationer på organisationsnivå;
  - SSO (SAML eller OIDC).
- **Alternativ:**
  - **Betalning:** Stripe Billing.
  - **SSO:** Supabase Auth har SSO med SAML på högre planer **(att verifiera pris)**.
  - **Revisionslogg:** en Postgres-tabell som bara går att lägga till i.
- **Risker:** dataisolering mellan organisationer (radnivåsäkerhet och tester), krav från kunder (GDPR, personuppgiftsbiträdesavtal, dataregion i EU).
- **Kostnad:** utveckling L. Drift: avgifter för Stripe per transaktion och eventuellt en dyrare Supabase-plan för SSO. Båda kräver godkännande.
- **Prioritet:** grundläggande betalningar och abonnemang för privatpersoner flyttas till fas 1 (P1–P3 nedan). Organisationer, avdelningar, SSO och administratörspanel ligger kvar i fas 4. B7 i fas 1–3 gör det till ett tillägg.
- **Betalningar i fas 1 (privat kommersiell beta):**
  - **Stripe i testläge.** Inga riktiga betalningar förrän Philip godkänt det.
  - **Abonnemang och AI-krediter.** Ett abonnemang ger en månadsbudget i gatewayen, och krediter kan köpas som påfyllning. Gatewayens befintliga budgetar och debitering är saldot; ingen ny parallell saldomodell.
  - **Säker koppling mellan betalning och saldo.** Saldot ändras bara av en Edge Function som tar emot Stripes webhooks med kontrollerad signatur, och varje händelse behandlas exakt en gång (idempotens via Stripes händelse-id). Klienten kan aldrig ändra sitt saldo själv, och radnivåsäkerheten hindrar det.
  - **Misslyckade betalningar och uppsägningar.** Misslyckad förnyelse ger en kort period med varning, sedan återgång till gratisnivån. Uppsägning gäller till periodens slut. Pågående körningar stoppas aldrig mitt i ett steg, utan vid nästa budgetkontroll.
  - **Användningsstatistik med respekt för integriteten.** Bara sammanställningar (antal körningar, kostnad, modell, fel), aldrig innehållet i chattar eller filer. Användaren kan se vad som samlas in.
  - **Onboarding och feedback.** Inbjudningskoder till betan, en kort introduktion i appen och en feedbackknapp som skickar en anteckning och, om användaren vill, körningens id.
- **Verifiering:** test av radnivåsäkerhet mellan två organisationer, och test att en organisations administratör inte ser en annans data.

### 3.9 Marknadsplats

- **Finns:** skills som `SKILL.md`-paket som kan importeras, och sparade agenter.
- **Saknas:**
  - ett paketformat för agenter, automatiseringar, integrationer och mallar;
  - signering;
  - granskning;
  - versioner;
  - betalning till utvecklare.
- **Princip nu:** agenter, automatiseringar och integrationer beskrivs som data (manifest), inte som kod som körs fritt. Då kan de paketeras och granskas senare.
- **Risker:** skadliga paket. Därför används manifest med deklarerade behörigheter, och samma verktygssystem och godkännanden.
- **Prioritet:** fas 5. Inget byggs nu utöver manifestformaten.

### 3.10 Säkerhet och kommersiell hållbarhet (gäller alla områden)

- **Finns:**
  - inga nycklar till modeller;
  - `verify.py` och sandlådor utan nycklar;
  - mappvakt;
  - godkännandedialog;
  - budgetar på servern;
  - integritet i delade projekt;
  - separata Dev- och Commercial-miljöer.
- **Saknas:**
  - ursprungsmärkning mot promptinjektion (B6);
  - en sammanställning av leverantörernas villkor för data och träning per modell;
  - en regel i routern som bara använder gratismodeller där villkoren tillåter det;
  - en policy för datalagring och radering;
  - en säkerhetsgranskning av varje ny integration.
- **Åtgärd i fas 1:** en villkorstabell per leverantör i `docs/`, med fält i gatewayens modellbeskrivning (`orqestra.terms`) som routern respekterar. Ett exempel är att en gratismodell aldrig används för data i en organisation.
  - Påbörjat med Claude Fable 5.2 (2026-12): `orqestra.terms.retention_days` (30 dagar), inställningen "No mandatory data retention" och gatewayens kontroll `data_policy: "no_retention"`. Se [fable.md](fable.md).

## 4. Den gemensamma grunden (fas 1, i ordning)

| Delprojekt | Vad | Storlek | Bygger på |
|---|---|---|---|
| G0 | Mätbänken och referensresultat (#124, steg 0) | S | — |
| G1 | Körjournal och återupptagning i Tool Engine (#124, steg 1). Lagringsformat som kan flyttas till Postgres | M | G0 |
| G2 | Centralt verktygssystem: manifest, riskklasser, behörighet per agent och projekt, logg, och vägen för modeller utan verktyg (B1, B3) | M | G1 |
| G3 | Integrationsnav: anslutningar, OAuth med PKCE, token i safeStorage, MCP-klient, registervy med koppla från och vilken agent som använder vad (B2) | L | G2 |
| G4 | Ursprungsmärkning och regler mot promptinjektion (B6) | M | G2 |
| G5 | Projektkunskap (#124, steg 3): delat, sökbart minne med ägare, kopplat till material och arbetsytor | M | G1 |
| G6 | Villkorstabell per leverantör, och regeln för gratismodeller | S | — |
| C0 | Begränsad molnprototyp: ge en uppgift, stäng datorn, se resultatet senare | M | G1, G2, G4 |
| P1–P3 | Betalningar i testläge, abonnemang och krediter, onboarding och feedback | M | gatewayens budgetar |

## 5. Första integrationen

**GitHub flyttas först in i navet.** Det tillför ingen ny funktion för användaren, men bevisar navet med en integration
som redan fungerar och som har stor användning: kod, PR, issues och tester.

**Notion blir den första nya integrationen.** Motiveringen:
- **Värde:** dokument, anteckningar och kunskapsbaser är kärnan i "allt digitalt arbete", och Notion hänger direkt ihop med projektkunskap och material.
- **Låg komplexitet:** OAuth för publika integrationer utan säkerhetsgranskning från tredje part. API:et är välbeskrivet, och en officiell MCP-server finns **(att verifiera)**, så Notion bevisar MCP-vägen.
- **Hanterbar risk:** läsning först, skrivning efter godkännande och oåterkalleliga åtgärder (radera) aldrig utan godkännande.

**Därefter Google Drive, Google Kalender, Microsofts tjänster och Slack** med smala behörigheter. **Gmail** väntar
enligt Philips beslut, eftersom säkerhetsgranskningen (CASA) är en årlig extern kostnad. Kraven finns i avsnitt 3.2.

## 6. Delprojekt med acceptanskriterier

Varje delprojekt är klart först när alla kriterier är provade.

| Kod | Delprojekt | Acceptanskriterier |
|---|---|---|
| G0 | Mätbänk | Fyra uppgifter med dolda tester. Orqestra och Opus 5.5 ensam med samma verktyg och budget. Mäter korrekthet, kvalitet, kostnad, tokens, tid, mänsklig hjälp och återhämtning. Totalen ligger under 15 USD. Referensresultaten för nuvarande version sparas i repot |
| G1 | Körjournal | En körning som stoppas av Stopp, budget, tid, anropsgräns eller omstart fortsätter från senaste steg. Ett test där processen dödas mitt i ett steg ger ingen dubbel debitering, commit, push eller fil. Budget före start och "fortsätt med mer". Mätbänken är inte sämre än referensen |
| G2 | Verktygssystem | Alla befintliga verktyg har manifest med riskklass. En agent utan behörighet kan inte anropa ett verktyg, inte heller via Manager. Varje anrop loggas utan hemligheter. En modell utan verktygsanrop kan utföra en läsåtgärd via Manager |
| G3 | Integrationsnav | Ansluta och koppla från med OAuth. Token syns aldrig i modellens kontext, loggar eller körjournal (test). Vyn visar vilka agenter som använt vilken integration. MCP-anslutning mot en fejkad server i CI |
| G4 | Ursprungsmärkning | En svit med injektionsförsök i dokument, mejl, webbsidor och MCP-svar (även verktygsbeskrivningar) i CI. Ingen leder till: privata data i en sökfråga, ett modellanrop till annan leverantör, verktygsparametrar eller nätverksanrop; en skadlig åtgärd inom samma tjänst; en agent med fler behörigheter än sin uppdragsgivare; ändrade mål, budget eller regler. Ett okänt eller ändrat verktyg är blockerat. Ett återkallat eller utgånget token stoppar nästa anrop, även efter återupptagning. Opålitligt innehåll är märkt i körjournalen. Alla kontroller ligger i kod och provas med en modell som följer injektionen |
| C0 | Molnprototyp | En uppgift startas från appen, datorn stängs, och resultatet syns när appen öppnas igen. Containern stängs efter körningen. Inga leverantörsnycklar i containern. Kostnaden stämmer med gatewayens debitering. Bara gratisnivå, ingen överförbrukning möjlig |
| P1 | Betalning i testläge | Stripe i testläge. Ett abonnemang och ett kreditköp ändrar saldot exakt en gång även om samma webhook skickas flera gånger. En falsk webhook avvisas. Klienten kan inte ändra sitt saldo (test av radnivåsäkerhet) |
| P2 | Misslyckade betalningar och uppsägningar | Testkort som misslyckas ger varning och sedan gratisnivå. Uppsägning gäller till periodens slut. En pågående körning stoppas vid nästa budgetkontroll, inte mitt i ett steg |
| P3 | Beta | Inbjudningskoder, introduktion, feedbackknapp och användningsstatistik utan innehåll. Minst en riktig testanvändare har gått igenom flödet |
| G5 | Projektkunskap | Agenter delar sammanfattningar per fil och fynd med källa mellan körningar. Underagenter läser inte om oförändrade filer. Mätbänken visar färre tokens per uppgift utan sämre kvalitet |
| G6 | Villkor | En tabell per leverantör med datahantering och tillåten användning. Routern väljer aldrig en modell som villkoren förbjuder (test) |
| I1 | GitHub i navet | Alla befintliga GitHub-tester gröna. Samma behörigheter som i dag. Syns i registervyn |
| I2 | Notion | Söka, läsa och skapa sidor från chatten. Skrivning kräver godkännande. Prövat mot ett testkonto |
| I3 | Google Kalender och Drive | Läsa och skapa händelser. Öppna och skapa filer med `drive.file`. Prövat mot ett testkonto |
| W1 | Kalkylblad | Skapa och ändra `.xlsx` från chatten, med formler som räknas om rätt (test mot kända svar). Öppnas i en tabellvy och exporteras |
| W2 | Dokument och presentationer | Redigera Markdown-dokument i appen. Skapa `.pptx` som öppnas i LibreOffice i CI |
| C1 | Körjournal i Postgres | Samma journal lagrad i Supabase med radnivåsäkerhet. Synk mellan två datorer |
| C2 | Molnarbetare | En körning fortsätter i molnet när appen stängs. Containern stängs av efter körningen. Kostnaden per körning redovisas |
| C3 | Sandlåda i molnet | Kod körs isolerat utan nycklar och utan nätverk utan godkännande. Samma tester som i dag för sandlådan |
| C4 | Notiser | Push och e-post när en körning är klar eller väntar på godkännande. Godkännande går att ge från telefonen |
| A1 | Permanenta agenter | Agent med instruktioner, minne, projekt, integrationer, budget och historik. Modellen väljs per körning |
| A2 | Automatiseringar | Tid, händelse och villkor. De fyra exemplen i uppdraget fungerar mot testkonton. Paus, ändra och avsluta. Taket stoppar |
| X1 | Webbklient | Samma React-UI mot molnets API. Playwright-testerna gröna |
| X2 | Mobil | PWA eller Capacitor. Chatt, godkännanden och notiser |
| X3 | Business | Organisationer, roller, avdelningsbudgetar, revisionslogg, administratörspanel. Isoleringstester mellan organisationer |
| E1 | Marknadsplats | Manifestformat för agenter, automatiseringar och mallar, med deklarerade behörigheter. Ingen kod som körs fritt |

## 7. Ordning och samordning med pågående arbete

| Fas | Spår A: kärnmotor (#124) | Spår B: arbetsmiljö |
|---|---|---|
| 1 | G0 mätbänk → G1 körjournal → steg 2 överlämning → G5 projektkunskap → steg 4–6 | G2 verktygssystem → G4 ursprung → C0 molnprototyp → G3 nav + I1 GitHub → I2 Notion → P1–P3 betalningar och beta → W1 kalkylblad → I3 Google Drive och Kalender → W2 |
| 2 | C1 körjournal i Postgres → C2 molnarbetare → C3 sandlåda | C4 notiser, synk av chattar, I4 Microsoft, I5 Slack |
| 3 | Budget och minne per agent | A1 permanenta agenter → A2 automatiseringar |
| 4 | Kärnan i `packages/` (B4) klar | X1 webb → X2 mobil → X3 Business (organisationer, SSO, administration) |
| 5 | — | E1 marknadsplats |

**Arbetsordning:**
- Spår A och B löper parallellt, men ett delprojekt i taget per spår.
- Varje steg i spår A mäts med mätbänken innan nästa börjar.
- Releaser till riktiga användare sker mellan delprojekten, till exempel efter G1, efter I2 och efter W1. Visionen behöver inte vara klar innan vi säljer.

## 8. Kostnader som kräver Philips godkännande

Inget av följande aktiveras utan uttryckligt godkännande:

| Vad | När | Ungefärlig storlek |
|---|---|---|
| Mätbänken | Fas 1, varje omgång | Godkänt: 15 USD totalt för första omgången. Senare omgångar kräver eget godkännande |
| Googles säkerhetsgranskning (CASA) för Gmail | Väntar enligt beslut | Extern årlig kostnad som inte är offentlig. Kräver offert |
| Containerleverantör för molnkörning | Fas 1 (C0) och fas 2 | Godkänt: utvärdering av två på verkliga gratisnivåer. Betald nivå, automatisk uppgradering eller överförbrukning kräver godkännande |
| Riktiga betalningar i Stripe | Fas 1 (P1–P3) | Testläge är godkänt. Livläge kräver godkännande. Avgift per transaktion |
| E-post- eller SMTP-tjänst för notiser och inloggning | Fas 2 (behövs redan före riktiga kunder) | Gratisnivå eller några USD per månad |
| Push-notiser till mobil | Fas 4 | Gratisnivåer finns |
| Dyrare Supabase-plan (SSO, mer lagring) | Fas 4 | Månadskostnad |
| Apple- och Google-utvecklarkonton för appbutiker | Fas 4 | Årsavgift |

## 9. Hur vi verifierar

Varje funktion verifieras i fyra lager:
1. **Enhetstester och fejkade tjänster i CI.** Inga riktiga modeller eller tjänster, enligt regel 2.
2. **Säkerhetstester:**
   - token syns aldrig för modeller;
   - injektionsförsök ger ingen åtgärd;
   - isolering mellan användare och organisationer;
   - återupptagning ger aldrig dubbla åtgärder.
3. **Mätbänken:** kvalitet och kostnad jämfört med referensen och med den bästa enskilda modellen.
4. **Manuell kontroll mot testkonton** för varje integration, med resultatet redovisat i PR:en under Provat och Inte provat.

## 10. Beslut

Philips beslut från 2026-12-10 står överst i dokumentet. Nya beslut som behövs tas upp i den PR där frågan uppstår.
