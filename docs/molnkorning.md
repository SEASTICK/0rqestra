# Molnkörning (C0, lokal prototyp)

Status december 2026: **lokal prototyp med automatiska tester.** Inget är driftsatt, inga molnresurser är skapade och
migreringen `20261214100000_cloud_runs.sql` är inte körd mot någon databas. Planen finns i
[plan-ai-arbetsmiljo.md](plan-ai-arbetsmiljo.md) (C0, §3.4).

Målet är att webbappen på sikt ska kunna arbeta som desktopappen utan att användaren har installerat något. Personen ger
en uppgift, stänger datorn och ser resultatet senare.

## Vad prototypen gör

Koden ligger i `apps/cloud` (`@0rqestra/cloud`). En worker hämtar körningar från en kö i Supabase och kör dem med
**samma Tool Engine som desktopappen** (`apps/desktop/src/main/tool-engine`). Det innefattar samma verktyg,
behörighetskontroller, Manager och agentteam, kostnadsgränser (`limits.maxMicros`), körjournal och projektminne. Allt
som modellerna kör hamnar i en egen container per körning.

| Förmåga | Hur |
|---|---|
| Skapa och redigera filer | Motorns filverktyg arbetar i körningens mapp, som är monterad som `/work` i containern |
| Terminalkommandon, Python, Node.js | Varje kommando körs med `docker exec` i körningens container (`node:22-bookworm`: Node 22, Python 3.11, git, gcc) |
| Bygga och testa | Som ovan. `npm install`/`pip` når bara paketregistren, och bara efter godkännande |
| GitHub | Workern klonar `repo_url` (bara github.com, bara offentliga repon i prototypen). Git körs i containern. `push` och `gh` är alltid nej |
| Flera agenter | Motorns team: Manager och arbetsagenter delar samma mapp och container, med samma regler som på desktop |
| Spara till projektet | Trevägssammanslagning mot läget vid start. Har personen ändrat en fil under tiden behålls deras version, och körningens version sparas som `<fil>.from-cloud` |
| Förhandsvisningar | `findProducts` hittar webbprodukter. `PreviewServer` visar dem via slumpade länkar med kort livstid och desktopappens CSP. Den kan också vidarebefordra till en appserver i containern |
| Återuppta | Journalen sparas i kön efter varje steg, tillsammans med en kontrollpunkt av mappen per försök. Tappar en worker körningen (lånet går ut) tar en annan över från journalen |
| Frågor till personen | Det som personen har godkänt i förväg är ja. Push och GitHub är alltid nej. Resten frågas via kön, och utan svar inom 15 minuter blir svaret nej |

## Isolering och gränser

Varje körning får en egen container och ett eget nätverk:

| Skydd | Hur |
|---|---|
| Andra körningar | Ett eget `--internal`-nätverk per körning. Provat: en körning når inte en annan körnings server |
| Internet | Inget, utom via workerns egress-proxy: bara port 443, bara godkända värdar, ett engångspass per kommando som dras in när kommandot slutar, privata adresser, loopback och metadataadresser vägras, och en byte-gräns per körning |
| Värden | `--read-only`, `--cap-drop ALL`, `no-new-privileges`, icke-root-användare, `--init`. Inga nycklar eller variabler från workern i containern |
| CPU, minne, processer | `--cpus`, `--memory` (lika med `--memory-swap`), `--pids-limit` |
| Disk | tmpfs med storleksgräns för `/tmp` och hemmappen. Projektmappen kontrolleras varannan sekund, och körningen stoppas när den går över gränsen |
| Tid | Gräns per kommando (hela processgruppen dödas) och per körning |
| Kostnad | Motorns budget (`maxMicros`). I databasen får körningens budget inte vara större än personens saldo |
| Antal | En körning åt gången per person och ett tak per dygn (`private.cloud_settings`) |

Standardvärden och tak (`limits.ts`). Ber en körning om mer än taket får den taket:

| | Standard | Tak |
|---|---|---|
| CPU | 1 | 2 |
| Minne | 1 GB | 4 GB |
| Processer | 256 | 512 |
| Projektdisk | 1 GB | 4 GB |
| tmp och hem | 256 MB | 1 GB |
| Körtid | 30 min | 2 h |
| Per kommando | 10 min | 15 min |
| Kostnad | 1 USD | 5 USD |
| Nätverk | 300 MB | 1 GB |

`RunBox` och `CloudWorker` kan också få `runtime: "runsc"` för gVisor (en egen kärna per container). Detta är **inte
provat**, eftersom gVisor inte gick att hämta i testmiljön.

## Databasen

`supabase/migrations/20261214100000_cloud_runs.sql` gäller bara Commercial och är **inte körd**.

Tabeller:
- `cloud_runs`, `cloud_run_events`, `cloud_approvals`;
- `private.cloud_settings`. Molnkörning är avstängd tills `enabled` sätts.

Behörigheter:
- RLS: man ser bara sina egna körningar.
- Journalen och workerns id är inte läsbara för användare.
- Ingen kan skriva direkt i tabellerna.

Personens funktioner:
- `cloud_run_start`, som kräver att personen är testare och att projektet är synkat;
- `cloud_run_stop`;
- `cloud_approval_answer`.

Workerns funktioner (service role):
- `cloud_run_claim`, med `SKIP LOCKED` och lån;
- `cloud_run_heartbeat`, `cloud_run_save`, `cloud_run_event`, `cloud_run_ask`, `cloud_run_answer`, `cloud_run_finish`.

## Tester

| Test | Vad | Kör |
|---|---|---|
| `egress-proxy.test.ts` | Pass, värdar, portar, privata adresser, byte-gräns, gränser | `npx vitest run apps/cloud/src` (även i CI) |
| `project-files.test.ts` | Sammanslagning, konflikter, länkar, kontrollpunkter, frågor | som ovan, utom på Windows |
| `worker.test.ts` | Hela workern med skriptad AI: tre agenter bygger och testar en sida, en fråga till personen, förhandsvisning, sparande. Sedan en tappad worker och återupptagning | som ovan på Linux (med en ersättare för Docker), eller med riktig Docker (se nedan) |
| `run-box.docker.test.ts` | Gränser, inget nätverk, isolering mellan körningar, tidsgräns, diskgräns, git i containern, bara registret via proxyn | `ORQ_CLOUD_DOCKER=1 ORQ_CLOUD_NETWORK=1 npx vitest run apps/cloud/src` |
| `cloud-runs.pg.test.ts` | Hela migreringen mot riktig Postgres: vem får starta, en åt gången, dygnstak, saldo, claim, lån, stopp, frågor, att ingen ser någon annans körning | `PG_BIN=/usr/lib/postgresql/16/bin PG_PORT=<port> npx vitest run apps/cloud/src/cloud-runs.pg.test.ts` |

Arbetsflödet `.github/workflows/cloud.yml` kör Docker-testerna på en Linux-runner när `apps/cloud` eller Tool Engine
ändras. Postgres-testerna körs bara lokalt. Bakom en TLS-avlyssnande proxy behövs `ORQ_CLOUD_TEST_CA=<ca-fil>` för
nätverkstestet.

Inget test använder en riktig modell.

## Kvar innan riktiga användare

1. **AI-anrop utan nycklar i workern.** Workern får en `ModelClient` per körning. I drift ska den gå till gatewayen med
   en kortlivad token som gäller bara för den personen och den körningen, och debiteras som vanligt. Workern ska aldrig ha
   personens JWT eller leverantörsnycklar.
2. **Projektlagring.** `LocalProjectFiles` är en mapp på workern. I drift ska den läsa från och skriva till synkade
   projekt (Supabase Storage eller managed workspace).
3. **Brandvägg på värden.** Containern får bara nå proxyns port på workern, inga andra portar. Det kräver en regel i
   värdens brandvägg, som prototypen inte sätter.
4. **Diskkvot.** Projektdisken bevakas men har ingen hård kvot. I drift behövs en kvot, till exempel en egen volym per
   körning eller XFS-projektkvoter.
5. **Kända restrisker:**
   - Ett godkänt kommandos proxypass syns för andra kommandon som körs samtidigt i samma container (via `/proc`).
   - Paketregistren kan användas för att föra ut data (till exempel `npm publish`). Lösningen är en skrivskyddad
     spegel av registret.
6. **Förhandsvisningar** ska i drift ligga på en egen domän per förhandsvisning (eget origin), inte på samma värd som
   appen.
7. **Inte kopplat än:**
   - privata repon och push (via GitHub-förmedlaren);
   - ett agentverktyg som startar en appserver för förhandsvisning medan körningen pågår;
   - startknapp och vy i webbappen och desktopappen.

## Driftsättning: jämförelse

Priserna är listpriser enligt leverantörernas sidor och sammanställningar, hämtade 11 december 2026. De ändras ofta:
Hetzner höjde två gånger under 2026 och Fly aviserade nya priser från 1 oktober 2026. **Kontrollera priserna innan något
beslutas.** Inget konto och ingen resurs har skapats.

Räkneexempel: en körning på 30 minuter med 1 vCPU och 1 GB minne.

| Alternativ | Pris (ungefär) | Per körning | Passar arkitekturen |
|---|---|---|---|
| Egen VM med Docker (+ gVisor), till exempel en droplet hos DigitalOcean | Fast månadskostnad. Kontrollera priset för en VM med 2 vCPU och 4 GB (två körningar samtidigt) | 0 kr extra | **Ja, som den är.** Sämre isolering än microVM utan gVisor. Betalar även när inget körs |
| Google Cloud Run Jobs | 0,000018 USD/vCPU-s + 0,000002 USD/GiB-s. 240 000 vCPU-s och 450 000 GiB-s gratis per månad | ca 0,036 USD (cirka 130 körningar/månad ryms i gratisnivån) | **Dåligt.** Ingen `exec` in i ett jobb, så motorn och kommandona skulle hamna i samma sandlåda, med modellåtkomsten bredvid agentens kod |
| Fly.io Machines | Per sekund. Delad CPU är billig men strypt till cirka 6 % i grunden, och 2026 års prisändring är inte läst | varierar | Ja: en Machine per körning, `exec` via API:t |
| E2B | 0,000014 USD/vCPU-s, 0,0000045 USD/GiB-s, bara medan den kör | ca 0,033 USD | Ja: microVM, `exec`- och fil-API, betalning per sekund |
| Daytona | Uppgivet ca 0,05 USD/vCPU-h + 0,016 USD/GiB-h (tredjepartskällor) | ca 0,033 USD | Ja, som E2B |
| Hetzner | Kraftiga höjningar 2026 (CCX +113–169 %) | – | Ja, som egen VM. Inte längre det billiga alternativet för dedikerad CPU |

**Rekommendation:**
- **Privat beta:** en liten VM med Docker och gVisor, på samma leverantör som webbhostingen. Den kör workern som den är,
  med en körning åt gången. Kostnaden blir fast och känd, utan överförbrukning.
- **Senare, när volymen växer:** gör `RunBox` till ett gränssnitt med en andra implementation mot E2B eller Daytona.
  Båda kostar cirka 0,03 USD per halvtimmeskörning, med microVM-isolering och skalning till noll. Workern, kön, journalen
  och proxyidén följer med oförändrade.
- **Cloud Run Jobs:** avstå, trots gratisnivån, av säkerhetsskälet i tabellen.

Allt detta kräver Philips godkännande, eftersom det är nya betaltjänster.

Källor:
- [Fly.io pricing](https://fly.io/docs/about/pricing/), [Fly.io 2026 Pricing Update](https://fly.io/pricing-update/)
- [Cloud Run pricing](https://cloud.google.com/run/pricing)
- [E2B pricing](https://e2b.dev/pricing), [Daytona pricing](https://www.daytona.io/pricing)
- [Hetzner price adjustment](https://docs.hetzner.com/general/infrastructure-and-availability/price-adjustment/)
