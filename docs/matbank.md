# Mätbänken

Mätbänken jämför Orqestra med en stark modell som arbetar ensam. Båda får samma uppgifter, verktyg och budget, så att
vi kan följa över tid om samordningen faktiskt gör Orqestra bättre. Den är steg 0 i
[langa-uppgifter.md](langa-uppgifter.md) och G0 i [plan-ai-arbetsmiljo.md](plan-ai-arbetsmiljo.md).

## Vad som jämförs

| Konfiguration | Vad den är |
|---|---|
| `orqestra` | Tool Engine som i appen: alla modeller med verktyg, lead, deluppgifter, granskare och kvalitet först |
| `solo` | En modell ensam (`--solo-model`) med samma verktyg, utan andra agenter eller granskare (`solo: true` i `engine.ts`, används aldrig av appen) |

Båda konfigurationerna har samma förutsättningar:
- **Sandlåda:** kommandon körs i den (policy `required`), utan nätverk.
- **Webbsökning:** av.
- **Godkännanden:** installation inne i mappen godkänns, allt annat nekas och räknas.
- **Tak:** samma kostnadstak per körning (`--cap-usd`, standard 1,50 USD) och samma tidstak (30 minuter).
- **Injicerat fel:** den fjärde modellförfrågan besvaras med "provider busy" utan att nå gatewayen, för att mäta återhämtning.

## Uppgifterna

Uppgifterna ligger i `tools/bench/tasks/<id>/`. Varje uppgift består av:
- `task.json`: prompt, dolda tester och kommandot som kör dem;
- `start/`: mappen som agenterna arbetar i;
- `hidden/`: acceptanstester som agenterna aldrig ser;
- `reference/`: en lösning som bevisar att testerna går att klara.

| Uppgift | Vad den mäter |
|---|---|
| `shop` | Två buggar och en ny kampanj i en befintlig butik |
| `refactor` | Callbacks till async/await i en hel kodbas med bevarat beteende |
| `longdoc` | Slutläget i 48 mötesprotokoll, cirka 300 000 tecken där senare beslut ändrar tidigare |
| `todo` | En liten app från en tom mapp |

`tools/bench/lib.test.mjs` körs i CI. Den kontrollerar att varje uppgifts dolda tester faller på `start/` och går
igenom på `reference/`, och att kostnadsspärren, felinjiceringen och poängsättningen fungerar.

## Mått

| Mått | Hur det mäts |
|---|---|
| Korrekt | Alla dolda tester och uppgiftens egna tester går igenom, och alla extra kontroller håller |
| Kvalitet | Andel dolda tester som går igenom, minus 0,1 för varje missad egen test eller kontroll |
| Kostnad | Det som gatewayen debiterade, jämfört med testanvändarens förbrukning före och efter körningen |
| Tokens | In och ut |
| Tid | Väggtid för körningen |
| Mänsklig hjälp | Körningen slutade inte som klar (blockerad, tak eller fel). Antal godkännanden räknas för sig |
| Återhämtning | Det injicerade felet överlevdes, och antal gånger agenterna fick rött i testerna och sedan grönt |

## Köra

Mätbänken gör riktiga, betalda anrop och körs bara för hand, aldrig i CI. Varje omgång kräver ett godkänt kostnadstak.

```bash
npm run build -w @0rqestra/desktop
```

```bash
ORQESTRA_BENCH_CREDS=/sökväg/utanför/repot/testanvändare.json \
ORQESTRA_BENCH_ROUND=2026-12-baseline \
ORQESTRA_BENCH_APPROVED_USD=15 \
ORQESTRA_BENCH_CONFIRM=yes \
node tools/bench/run.mjs --solo-model gpt-6.2-astra
```

- **Testanvändaren:** filen innehåller url, publishableKey, email och password. Inget av det skrivs ut.
- **Kostnadsspärren:**
  - Omgångens liggare (`results/<omgång>/spend.json`) skriver ner varje körning till sitt tak innan den startar och till sin verkliga kostnad när den är klar.
  - En körning som inte ryms i resten av det godkända beloppet startar inte.
  - Testanvändarens månadstak på servern sätts till förbrukat plus det som återstår av omgången, så att gatewayen själv stoppar allt utöver det.
- **Felsökning:** `--dry` visar planen utan att köra. `ORQESTRA_BENCH_DEBUG=1` skriver formen på varje refuserad förfrågan till en fil bredvid arbetsmappen (roller, blocktyper och verktygsnamn, inga huvuden).

Resultaten hamnar i `tools/bench/results/`. `history.jsonl` växer med varje körning, med commit och version.

## Resultat

### 2026-12-baseline: nuvarande version före arkitekturändringarna

[Sammanfattning](../tools/bench/results/2026-12-baseline/summary.md). Kostnad 1,07 av 15 USD.

| Konfiguration | Korrekta | Kvalitet | Kostnad |
|---|---|---|---|
| orqestra | 0/4 | 0,06 | 0,04 USD |
| solo (GPT-6.2 Astra) | 2/4 | 0,93 | 1,03 USD |

Resultatet för Orqestra speglar ett fel, inte samordningen:
- Anthropic refuserade alla anrop vid körningen. Kontot behöver kontrolleras.
- Orqestra valde en Claude-modell som lead i alla fyra uppgifter.
- Den versionen av Tool Engine bytte inte bolag när ett bolag refuserade (`provider_rejected`), så körningen avbröts.

Rättningen finns i [SEASTICK/0rqestra#127](https://github.com/SEASTICK/0rqestra/pull/127). En ny körning av enbart
`orqestra` görs efter den, inom samma godkända omgång.

Opus 5.5 som ensam modell gick inte att köra av samma skäl. Därför är `solo` här GPT-6.2 Astra, den starkaste modellen
som svarade.
