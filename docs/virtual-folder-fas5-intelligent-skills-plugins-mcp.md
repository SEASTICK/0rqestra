# Fas 5 – Intelligent Skills, Plugins & MCP

## Implementerat

Lokalt på `universal-workspace-fas-4-6` vid `acde333ea646c9e9b07c98fb1742e74f135b0608`. Folder Management och befintliga agentvyer är ingångarna. Ingen separat katalog, behörighetsdatabas eller tilldelningsmotor behövs.

- **SkillStore** äger installation och tilldelning med befintligt agent-ID och projektval. `/skills` och `/index/skills:<term>` visar avgränsad metadata. `/skills/<id>` kan visa stabila referenser till de importerade textbilagorna. Instruktioner och bilagor laddas separat. Samma ID behålls vid ominstallation, och SHA-256, filmetadata och kontroll av filens existens gör att ändrade eller borttagna skills inte återanvänds. Avstängning på agentnivå utesluter skillen även när projektet listar den.
- **Task scope.** Handoff kan välja `skills`, kräva `requiredSkills`, ange oberoende `reviewSkills` och kräva kända `tools`- eller connectorreferenser. Explicit urval dedupliceras. Utan skillval kan en specialist få högst en redan tilldelad skill när dess ID uttryckligen matchar uppdraget. Valfria skills i äldre handoffs behåller sin betydelse.
- **Verktyg och resurser.** `/tools`, `/resources/connectors` och motsvarande `/index`-sökningar visar behörig metadata. `/tools/<id>/schema` hämtar schema först vid begäran. En redan godkänd lokal kontroll körs med ett stabilt `/tools/<id>` och ett fast schema utan parametrar. AccessService äger godkännande, körning, avbrott vid återkallelse och loggning. Den här vägen kräver både agentens May run och den befintliga projektbehörigheten för kontroller. Kommandosträngar läggs inte i upptäcktskatalogen.
- **Avgränsad integration.** `ProviderAdapter.specialistIntegration` kan ge projekt-, uppgifts-, agent- och providerbundna plugin- eller MCP-referenser. Före användning kontrolleras aktuell roll, May, tillgänglighet och explicit uppdragsscope. Verktygs- och resource-resultat hålls för rätt mottagare, och befintlig verifiering får godkänt/underkänt där relevant. Ingen katalogpost ger rätt att ändra behörigheter eller kommandots argument.
- **Tilldelning och Manager.** Role and Capability Index återanvänder runnerns kvalificering och reservregler och filtrerar även på uttryckligen krävda skills och verktyg. En otillgänglig obligatorisk förmåga kan ge en blockerare. Teamets Manager får endast små skill- och samordningsreferenser. Solo Mode behåller uttrycklig skillanvändning. Reviewer behåller sitt verifieringsunderlag och får endast egna tillåtna capability-svar.

## Faktisk leverantörstäckning

| Väg | Verifiering |
|---|---|
| Computer access, godkänd lokal kontroll | Kördes på riktigt genom AccessService i test. Metadata, schema och körning hämtades var för sig. |
| Pluginverktyg och läsbar MCP-resurs | Scope, lazy schema, anrop, resultat och återkallelse provades med skriptade adapters. |
| Claude Code och Codex i teamläge | Befintliga adapters och begränsningar är kvar. Ingen global plugin- eller MCP-konfiguration aktiverades. Inga nya verkliga MCP-servrar, autentiseringsflöden eller dynamiskt monterade providerscheman finns i denna prototyp. |

Appens lokala kontroller är knutna till befintligt agent-ID och respektive projektgrant. Ett verkligt framtida connectorsystem måste tillhandahålla sin godkända tilldelning och behörighetskontroll via integrationsgränsen. Prototypen använder fasta anrop utan modellgenererade argument.

## Verifiering och mätning

Typkontroll och lint passerade. **123 riktade tester i elva sviter** täckte bland annat agent- och projektval, task loading, versioner, frånkopplad connector, återkallelse, lokal körning, Manager-isolering och Solo Mode. Kända plattformsfall från tidigare faser kördes inte som en del av denna riktade verifiering.

| Befintlig fixture, fas 4 → fas 5 | Formulärfix | Träningslogg |
|---|---:|---:|
| Filläsningar | 14 → 14 | 48 → 48 |
| Developer / Reviewer, skriptade anrop | 1 / 1 → 1 / 1 | 3 / 3 → 3 / 3 |
| Prompttecken, båda rollerna | 4 147 → 4 147 | 20 368 → 20 368 |
| Extern verifiering | 1/1 → 1/1 | 3/3 → 3/3 |

Fyrarollsdemon hade **6 installerade och 4 tilldelade skills**. Developer, Database och Researcher laddade en relevant skill var. Reviewer laddade sin egen skill för den första uppgiften. De fyra valda instruktionerna var tillsammans **48 tecken** i den syntetiska fixturen. Den dubbelt angivna databasskillen förekom en gång per prompt. Ej valda skilltexter och de tio övriga databasverktygens schemas skickades aldrig.

Demon hade **11 tillgängliga databasverktyg**, **1 laddat schema på 62 tecken**, **1 skriptad verktygskörning** och **1 skriptad MCP-resursläsning**. Utsända prompttecken summerades till 2 562 för Developer, 9 557 för Database, 6 713 för Researcher och 3 817 för Reviewer. Körningen gjorde 10 skriptade adapteranrop, varav fyra kontextrundor som agenten bad om. Katalogval och schemahantering utlöste inga egna modellanrop. Benchmark visar ingen faktisk tokenförbrukning.

## Inför fas 6

Bygg Shared Manager Playbook och assessments ovanpå de här stabila skill-, verktygs- och rollreferenserna. Låt delade regler ange krav, medan varje Manager behåller sin egen agentlista och varje exekvering kontrolleras mot aktuell lokal behörighet. Börja med kända metadatareferenser och behåll oberoende Reviewer-verifiering. Fas 6 inväntar godkännande.

## Riktad funktionell förbättring av fas 4 och 5

`TeamRun.capabilityHint` skickar upp till fyra kompakta referenser för tillgängliga verktyg och connectorresurser som uppdraget kräver. Även manuell upptäckt filtreras på uppdrag och behörighet. En redan godkänd lokal kontroll kan köras med fasta argument direkt via AccessService. Externa schemas hämtas vid begäran. Krävda skills och tools ingår i kandidatvalet. Vid automatisk skillmatchning prioriteras det mest specifika tilldelade ID:t. När instruktionerna redan finns i prompten upprepas de inte i ett capability-svar. Återkallade grants och ändrade rapporterade resursversioner spärrar tidigare svar. För externa poster som saknar version kontrolleras aktuell tillgänglighet och behörighet, medan ändrad schemaversion inte kan upptäckas från metadata.

### Praktisk hantering

Installerade skills hör till `SkillStore`. Tilldelningen kan följa ett sparat agent-ID eller anges som projektval. `assign`, `unassign`, `setEnabled` och `skillsFor` styr vad en agent kan se och ladda. Befintliga saved-agent- och skilltester verifierar tilldelning, borttagning och sparat agent-ID. Ett verkligt lokalt kommando går genom projektets `AccessStore`-grant och `AccessService`. Det finns ingen färdig UI-väg för att tilldela externa connectors till en agent. Extern tilldelning, tillgänglighet och återkallelse verifierades vid adaptergränsen. Ett otillgängligt verktyg får inget schema och ett nödvändigt verktyg eller en nödvändig skill kan stoppa uppgiften medan övriga jobb fortsätter.

### Skriptad jämförelse

| Mått, fas 5 → efter förbättring | Före → efter |
|---|---:|
| Laddade skills | 4 av 6 → 4 av 6 |
| Laddade skillinstruktioner | 48 → 48 tecken |
| Laddade databasverktygsschemas | 1 av 11 → 1 av 11 |
| Laddat schema | 62 → 62 tecken |
| Verktygskörningar och connectorläsningar, skriptade | 1 + 1 → 1 + 1 |
| Skriptade adapteranrop | 10 → 9 |
| Kontextförfrågningar | 4 → 3 |
| Prompttecken, fyra roller tillsammans | 22 649 → 19 659 |

Katalogrundan före den första schemabegäran kunde hoppas över eftersom verktygets ID fanns i första prompten. Schemat och körresultatet behövde fortfarande varsin begäran. De fasta formulär- och träningsloggfixturerna behöll 14/48 filläsningar och två/sex skriptade anrop utan kontextförfrågningar. Ingen automatisk urvalslogik utlöste ett modellanrop. Modelltoken och providercache mättes inte.

### Verklig MCP och providerstatus

Det opt-in-baserade testet `public MCP transport via TeamRun` i `capabilities/tool-catalog.test.ts` använde OpenAI Docs MCP över Streamable HTTP. Servern annonserade fem verktyg. En Researcher i testprojektet fick metadata för `list_openai_docs`, hämtade dess verkliga schema på 168 tecken och tog emot resultatet från ett verkligt `tools/call` med en fast gräns på en dokumentpost. En orelaterad Developer nekades både schema och körning och Reviewer fick inget schema. TeamRun gjorde sju skriptade adapteranrop med fyra kontextbegäranden. En av dem var den nekade körningen. Den observerade specialistkörningen tog 250 ms från start av TeamRun, efter serverns initiering och katalogupptäckt.

Testet använder en skriptad specialistadapter för besluten och en verklig extern server för katalog, schema och verktygskörning. Produktionsadaptrarna är inte kopplade till testets connector. Kör testet med `ORQESTRA_VERIFY_PUBLIC_MCP=1` och `npm test -- tool-catalog.test`. Den publika endpointen är skrivskyddad och använder ingen modell. [OpenAI Docs MCP](https://developers.openai.com/learn/docs-mcp)

| Väg | Verifiering |
|---|---|
| Supabase | Hosted MCP svarade HTTP 401 för skrivskyddad initiering med endast docs. Codex-chatens anslutning är separat från 0rqestras process. Hosted MCP kräver separat OAuth och 0rqestra har ingen koppling från den anslutningen till sin specialistadapter. Ingen databasoperation kördes. |
| Codex | `providers/codex.ts` kräver ChatGPT-abonnemang och startar ett avgränsat teamanrop. Adaptern implementerar inget `specialistIntegration`-gränssnitt och `thread/start` får ingen agentunik MCP-konfiguration. Agentunik exponering, dynamisk katalog, lazy schema, körning och behörighetskontroll är verifierade genom TeamRun med testadapter. De är inte verifierade i Codex-modellen. |
| Claude Code | Teamvägen i `providers/claude-code.ts` kör med `--strict-mcp-config` och omfattas av befintliga teambegränsningar. Adaptern saknar agentunik MCP-bindning. Ingen modellkörning gjordes när den tidigare veckogränsen var nära. |

[Supabase MCP och OAuth](https://supabase.com/docs/guides/ai-tools/mcp)

Typkontroll och lint passerade. Slutkörningen gav 154 godkända riktade tester, inklusive det verkliga MCP-provet. Ett tidigare miljöblockerat Windows-symlänktest nådde fortfarande inte sina assertions.

### Rekommendation inför fas 6

Börja lokalt med stabila referenser för playbook, bedömningsmallar, kriterier och strukturerade överlämningar. Håll exekveringsgrants knutna till den egna agenten, uppgiften och projektet och behåll Reviewer som oberoende verifierare. Delade resurser och produktionsgodkännande väntar på de tidigare plattforms- och tvåkontotesterna. Providerbundna connectors och faktisk tokenmätning har kvarstående verifieringsarbete. Fas 6 inväntar godkännande.
