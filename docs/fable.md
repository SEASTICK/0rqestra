# Claude Fable 5.2 i Orqestra AI

Claude Fable 5.2 (`claude-fable-5-2`) är Anthropics mest kapabla modell. Gatewayen erbjuder den bara när operatören slår på
`GATEWAY_FABLE_ENABLED=true`. Den använder den befintliga `ANTHROPIC_API_KEY` och Messages API, på samma sätt som Opus. Den
ersätter aldrig en post i `GATEWAY_RATES`.

## Specifikation (Anthropics dokumentation)

| | |
|---|---|
| Modell-id | `claude-fable-5-2` |
| In | 8 USD per miljon token |
| Ut | 40 USD per miljon token |
| Läsa cache | 0,20 USD per miljon token |
| Skriva cache (5 min) | 10 USD per miljon token |
| Kontextfönster | 1 000 000 token |
| Största svar | 128 000 token (gatewayens eget tak är lägre, standard 32 000 för resonerande modeller) |
| Tänkande | Alltid adaptivt. Ingen tankebudget och inga samplingsparametrar |
| Nivåer (`effort`) | low, medium, high (standard), xhigh, max |
| Datalagring | 30 dagar krävs (Covered Model). Fungerar inte under nolllagring (ZDR) |

## Hur gatewayen anropar den

- **Tänkande.** Gatewayen skickar `thinking: {type: "adaptive"}` och nivån som `output_config.effort`. Den skickar ingen
  `budget_tokens`, `temperature`, `top_p` eller `top_k`, som Fable avvisar med 400.
- **Tankeblocken skickas tillbaka oförändrade.** Ett Fable-svar kan innehålla thinking-block mellan text och
  verktygsanrop. Gatewayen sparar hela svarets innehåll i ordning och skickar det till appen som `orqestra_reasoning`.
  Appen lämnar tillbaka det med samma modell (Tool Engine gör det redan för GPT-6). Gatewayen bygger sedan svaret
  exakt som Anthropic skickade det.
  - Gatewayen godtar bara de fyra blocktyper den själv skapar (thinking, redacted thinking, text och tool use), och bara
    när verktygsanropen stämmer med meddelandets. Bilder, länkar och andra block släpps aldrig igenom.
  - Andra modeller får aldrig tillbaka blocken, eftersom de inte kan läsa dem.
- **Ändrad historik.** Ett thinking-block gäller bara för den historik det skapades i. Om appen har kortat ett äldre
  verktygsresultat skulle Anthropic svara 400. Gatewayen skickar därför `block_binding.prefix_mismatch_behavior:
  "drop_block"` med beta-huvudet `thinking-binding-controls-2026-08-01`. Då tas bara de block bort som inte längre
  stämmer, och modellen tänker om.
- **Framtvingade verktygsanrop** (`tool_choice` "required" eller ett namngivet verktyg) avvisas i gatewayen med
  `model_cannot_force_tool` innan något betalas. Appen använder alltid `auto`.
- **Tokenredovisning.** `output_tokens` räknar tänkandet och debiteras som ut-token. Cacheläsning och cacheskrivning
  räknas med Fables egna priser.
- **Reservationen före anropet** täcker både in och ut:
  - all indata räknas till det dyraste inpriset, cacheskrivning (10 USD per miljon, högre än 8);
  - övre gränsen för indata räknas i byte, som aldrig är färre än token, och omfattar systemprompten, verktygen,
    bilder, PDF:er och de thinking-block som lämnas tillbaka;
  - till det läggs hela svaret till utpris (32 000 × 40 USD per miljon = 1,28 USD med standardtaket).

  Därför stoppar alla befintliga spärrar (saldo, egen budget, projektbudget, körningens tak, tjänstens tak) anropet
  innan det skickas. Efter svaret debiteras bara det Anthropic räknade, aldrig mer än reservationen.
- **Vägran** (`stop_reason: refusal`) blir `content_filter`. Ett tomt svar får Auto att byta modell, på samma sätt som
  andra tomma svar.

## Var den används

- **Modellväljaren:** under Claude, som "Claude Fable 5.2", med fem nivåer. Den kan alltid väljas för hand.
- **Auto, teamet och reservmodeller** erbjuder den bara för exceptionellt komplexa uppgifter
  (`FRONTIER_ONLY` i `intelligent-routing.ts`):
  - En uppgift räknas som exceptionell när reglerna ger komplexitet 5 (dit når även upprepade misslyckanden), eller när
    snabbkontrollen med en billig modell bedömer den som mycket svår (5 av 5).
  - När Fable finns och reglerna ser ett tydligt svårt arbete, frågar Auto snabbkontrollen just om det. Bara en femma
    används. Annars är reglernas nivå oförändrad.
  - Exceptionellt arbete kräver kvalitet 4,9. En billigare modell som väntas nå det vinner ändå.
  - Kostnaden uppskattas och måste rymmas i budgeten. Annars väljs Fable inte.
- **Roller:** Lead, specialist och granskare får Fable när rollens egen uppgift är så svår.
- **Vanliga frågor och enkla uppgifter** får den aldrig (tester i `auto-routing.test.ts` och `chat-service.test.ts`).

## Kundens datakrav

Anthropic kräver 30 dagars datalagring för Fable. Gatewayen redovisar det i modellistan som
`orqestra.terms: {retention_days: 30, zero_retention: false}`. Det är början på villkorstabellen G6 i
[plan-ai-arbetsmiljo.md](plan-ai-arbetsmiljo.md).

- Under Settings → AI finns "No mandatory data retention" när någon modell kräver lagring.
- När den är på visas inte Fable, routern väljer den inte, och ett manuellt val avvisas.
- Varje anrop skickar `metadata.data_policy: "no_retention"`. Gatewayen avvisar då modellen själv
  (`model_not_allowed_by_data_policy`) innan något reserveras.
- Inställningen sparas i dag per app. När organisationer får egna dataregler (fas 1, G6) ska samma fält sättas av
  organisationen.

## Driftsättning (Commercial, efter granskning)

Ingen databasmigrering behövs (leverantören `anthropic` finns redan). Från en ren checkout av `main`, länkad till
**orqestra-commercial** (aldrig Dev):

```bash
supabase functions deploy ai-gateway --project-ref <verifierad-commercial-ref>
```

```bash
supabase secrets set GATEWAY_FABLE_ENABLED=true --project-ref <verifierad-commercial-ref>
```

Kontrollera sedan att modellen finns, utan att skriva ut några värden:

```bash
supabase secrets list --project-ref <verifierad-commercial-ref>
```

Stäng av den igen vid problem:

```bash
supabase secrets set GATEWAY_FABLE_ENABLED=false --project-ref <verifierad-commercial-ref>
```

Anthropic-organisationen bakom `ANTHROPIC_API_KEY` får inte ha nolllagring (ZDR). Då svarar Anthropic 400 på varje
Fable-anrop.

## Opus, Sonnet och Haiku 5.5 tänker också alltid

Claude Opus 5.5, Sonnet 5.5 och Haiku 5.5 kan inte stänga av tänkandet. Opus och Sonnet 5.5 skriver dessutom sina
korta anteckningar mellan verktygsanrop som thinking-block. Tidigare byggde gatewayen om deras svar av bara text och
verktygsanrop, så resonemanget föll bort mellan verktygsanropen i längre agentkörningar.

Gatewayen känner nu igen dessa modeller på deras id (`ALWAYS_THINKING` i `core.ts`), även när priset kommer från
`GATEWAY_RATES`, och behandlar dem som Fable:

- thinking-blocken och anteckningarna förs vidare och lämnas tillbaka oförändrade och i ordning;
- `drop_block` och beta-huvudet skickas;
- framtvingade verktygsanrop avvisas innan något betalas;
- ingen nivå skickas när priset inte listar nivåer, så Anthropics standard gäller (`medium` för Opus 5.5).

Äldre Claude-modeller (till exempel Sonnet 4.6) skickas som förut. Appen lämnar bara tillbaka blocken till samma modell.
Byter Auto modell mitt i en körning börjar den nya modellen utan den förra modellens resonemang, vilket är samma
begränsning som Anthropic har.

Detta kräver samma driftsättning av `ai-gateway` som ovan, men ingen ny flagga.

## Verifiering efter driftsättningen

Skriptet `verify-fable.mjs` i Claudes arbetsmapp (inte i repot, eftersom det läser testkontots inloggning) gör tre små
anrop: ett textsvar, ett verktygsanrop och svaret efter att verktygsresultatet har lämnats tillbaka tillsammans med
modellens tänkande. Varje anrop har taket 2 000 ut-token och nivån `low`, alltså högst cirka 0,08 USD per anrop. För
varje anrop jämför skriptet debiteringen med användningen till de listade priserna. Samma skript provar Sonnet 5.5
med `node verify-fable.mjs claude-sonnet-5-5`.

## Verifierat och inte verifierat

- **Verifierat med tester:**
  - gatewayens priser och flagga;
  - anropets form (adaptivt tänkande, nivå, inga samplingsparametrar, beta-huvudet);
  - att framtvingade verktygsanrop och datakrav avvisas innan något reserveras;
  - att thinking-block förs vidare i ordning och lämnas tillbaka oförändrade;
  - att manipulerade block avvisas;
  - kostnaden för cache och tänkande;
  - att reservationen stoppas av saldot;
  - routerns regler för exceptionella uppgifter, budget och datakrav;
  - modellväljarens grupp och namn.
- **Inte verifierat:** inget riktigt anrop till Fable har gjorts, eftersom gatewayen med flaggan inte är driftsatt.
  - Efter driftsättningen ska ett litet textanrop, ett anrop med verktyg i två turer och ett avbrutet anrop provas.
    Debitering och reservation jämförs mot Anthropics konsol.
  - Beta-fältet `block_binding` är provat bara mot Anthropics dokumentation, inte mot API:t.
- **Opus, Sonnet och Haiku 5.5:** gatewayens beteende är verifierat med tester, men det är inte provat mot API:t förrän
  gatewayen har driftsatts.
- **Kundens datakrav** gäller i dag per installation. Appen skickar dem med varje anrop och gatewayen vägrar då Fable.
  En klient som låter bli att skicka dem kan alltså fortfarande nå Fable. Kraven ska på sikt sparas per organisation
  i databasen och kontrolleras i gatewayen, se WEB-0-planen.
