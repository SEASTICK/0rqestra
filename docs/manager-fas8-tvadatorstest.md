# Fas 8: tvådatorstest (Edwin och SEASTICK)

Körbok för att verifiera fas 8 med två riktiga datorer, två testkonton och den befintliga infrastrukturen.
**Ingen extra kostnad:** ingen Supabase-branch, ingen ny droplet, inga nya tjänster. Alla data är syntetiska.

Förberett 2026-12-05. Inget av stegen under "Kräver godkännande" är utfört.

## 1. Varför produktion berörs, och hur det hålls isolerat

- Appen har **ett** Supabase-projekt (`0rqestra`, `wlwspolislzdkdqukdfd`). Ett isolerat databasprojekt kostar pengar
  (branch) eller kräver Docker lokalt (finns inte på den här datorn). Testet sker därför i produktionsdatabasen, men
  isolerat: två **nya testkonton**, ett **nytt testteam** och ett **nytt delat testprojekt**. Radnivåsäkerheten gör att
  ingen annan användare ser eller påverkas av testprojektets data, och testkontona ser inget annat.
- Produktionsdatabasen saknar i dag fyra migrationer som fas 8 behöver (kontrollerat 2026-12-05 med `list_migrations`
  och en läsfråga). Tre av dem kommer från fas 4–7 och har aldrig applicerats i produktion:

  | Migration | Innehåll | Påverkar befintliga användare |
  |---|---|---|
  | `20261203220000_workspace_sync` | Händelselogg för filsynk (fas 4) | Nej för användare utan hanterad arbetsyta. Med hanterad arbetsyta loggas ändringar också (krävs av nyare appversioner) |
  | `20261204090000_shared_tasks` | Delade uppgifter (fas 5) | Nej, bara ny tabell och nya funktioner |
  | `20261204120000_workspace_admins` | Admins för arbetsyteservrar (fas 6) | Nej |
  | `20261205120000_multiplayer_coordination` | Fas 8 | Skrivningar till en fil som **någon annan** har reserverat nekas (`path_reserved`). Det gäller bara delade projekt med hanterad arbetsyta |

  De tre AI-gateway-migrationerna (`ai_gateway_credits`, `…_followup_budgets`, `…_run_cap`) behövs **inte** för fas 8 och
  ska inte appliceras här.
- **Lokalt verifierat:** på ett PostgreSQL 18 med exakt produktionens 23 migrationer applicerades de fyra i ordning
  utan fel, och utan AI-gateway-migrationerna. `workspace_sync`, `workspace_admins` och fas 8-migrationen gick också att
  köra en gång till utan fel (ett omtaget försök är ofarligt). `shared_tasks` går inte att köra två gånger. Det betyder
  att ett andra försök stoppas med fel, inte att data skadas. Produktionens tabeller och kolumner har exakt samma
  fingeravtryck som migrationsfilerna. Fyra funktioner (`acquire_reservation`, `resume_reservation`,
  `begin_workspace_upload`, `commit_workspace_file`) har olika fingeravtryck, men de två som jämfördes rad för rad hade
  samma innehåll. Inga av de nya migrationerna är beroende av skillnaden: `workspace_sync` skriver om
  `commit_workspace_file` ändå.
- **Återställning av fas 8-delen:** kör `20261203220000_workspace_sync.sql` igen (återställer `commit_file`, `delete_file`
  och `sync_rename_file` utan reservationskontrollen, verifierat omkörbar), sedan
  `drop table public.shared_decisions` och `alter table public.shared_tasks drop column …` för de sex nya kolumnerna.

## 2. Kräver ditt godkännande (i den här ordningen)

| | Åtgärd | Vem | Kostnad | Påverkan |
|---|---|---|---|---|
| G1 | Applicera de fyra migrationerna ovan i produktions-Supabase | Jag via Supabase-verktyget, efter ditt ja | 0 | Se tabellen ovan. Efteråt kontrolleras säkerhetsrådgivaren (`get_advisors`) |
| G2 | Starta en **testinstans** av live-servern på samma droplet: `apps/live-server/deploy/test-instance.sh up <tag>` med `TEST_HOST=test.201-79-3-175.sslip.io` | Du (SSH som root på dropleten) | 0 | Egen container (127.0.0.1:8797, högst 256 MB), egen systemd-enhet, ett extra Caddy-block. Produktionscontainern (8787) rörs inte. Caddy-konfigurationen valideras före omladdning och återställs om den är ogiltig. Skriptet vägrar starta om mindre än 400 MB minne är ledigt. `test-instance.sh down` tar bort allt |

**Uppdatering 2026-12-05:** G1 är utfört (se rapportens avsnitt 20c). Du har sedan valt att driftsätta fas 8 i
produktion i stället för i en testinstans, så testinstansen behövs inte. `live-server-deploy.yml` kan inte driftsätta
automatiskt eftersom hemligheterna för driftsättningsnyckeln saknas, så servern uppdateras för hand med `deploy.sh`.

Så kommer källpaketet till dropleten (från repots rot på din dator):

```powershell
sh apps/live-server/deploy/bundle.sh > live-server-src.tar.gz
```

```powershell
scp live-server-src.tar.gz root@201.79.3.175:/opt/orqestra-live/
```

På dropleten, i en ny mapp under `/opt/orqestra-live`: packa upp, sedan
`TEST_HOST=test.201-79-3-175.sslip.io sh apps/live-server/deploy/test-instance.sh up fas8-1`.
Kontroll utifrån: `https://test.201-79-3-175.sslip.io/healthz` ska svara.

## 3. Förberedelser på båda datorerna

1. Hämta grenen `universal-workspace-fas-4-6` med fas 8. Dela via Git **först när du godkänt en commit**, eller kopiera
   arbetskatalogen. `npm ci`, sedan `npm run build -w @0rqestra/desktop`.
2. Starta appen med en **separat profil** (dina vanliga projekt rörs inte) och testservern:

   ```powershell
   $env:ORQESTRA_LIVE_URL="wss://test.201-79-3-175.sslip.io"; npx electron apps/desktop --user-data-dir="$env:TEMP\orq-fas8-test"
   ```

3. Varje person skapar ett **nytt testkonto** i appen med e-postkod (förslag på användarnamn: `edwin-fas8`,
   `seastick-fas8`). Jag skapar inga konton och skriver inga lösenord eller koder.
4. Edwin skapar teamet "Fas 8 test" och ett delat projekt **utan GitHub-repo**, `fas8-test`, med hanterad arbetsyta
   och liten kvot (t.ex. 10 MB). Han bjuder in `seastick-fas8` som medlem.
5. Syntetiska data: Edwin lägger i arbetsytan `contracts/users.yaml` (`GET /users` returnerar `{id, name}`),
   `src/api/users.ts` (`export function getUsers() { return []; }`), `src/ui/form.tsx` (tom) och
   `src/shared/types.ts` (`export interface User { id: string }`).
6. För H behövs ett tredje testkonto (`outsider-fas8`) som inte är med i teamet. Det kan vara en tredje profil på
   någon av datorerna.

**AI:** bara A, C, K och L behöver riktiga modeller. Använd en lätt modell (t.ex. Claude Haiku) för specialisterna och
korta uppgifter. De övriga scenarierna görs med handredigering i arbetsytan, utan AI.

## 4. Scenarier

Anteckna för varje scenario: tid, vad som syntes på båda datorerna, och avvikelser. Skärmbilder räcker.

| | Scenario | Edwin | SEASTICK | Förväntat |
|---|---|---|---|---|
| A | Oberoende delar | Teamkörning: "Skriv getUsers i src/api/users.ts" | Teamkörning samtidigt: "Lägg till en rubrik i src/ui/form.tsx" | Båda körs parallellt. Team Bridge visar "2 working", sedan "2 done". Ingen väntar |
| B | Samma fil samtidigt | Starta en körning som ändrar `src/shared/types.ts` | Starta samtidigt en körning på samma fil | Exakt en startar. Den andra visar vem som har reservationen och väntar eller planerar om. Ingen dubbelstart |
| C | Frontend beroende av API | Plan med uppgiften "api-users" (publiceras som delad uppgift) | Plan med "needs": ["<Edwins nyckel>"] för formuläret | SEASTICKS uppgift visas som blockerad med Edwins namn och startar automatiskt när Edwins uppgift är klar, utan att någon Manager tillfrågas |
| D | Ändring utan Git | Ändra `src/api/users.ts` för hand och spara | Titta i arbetsytan | Ändringen syns inom några sekunder. Ingen commit, push eller pull |
| E | Tappad anslutning | — | Stäng av nätverket i 30 s under en egen körning och ändra en fil | Team Bridge visar "last known, not live" och ändringen hålls kvar ("cannot confirm"). Efter återanslutning skickas ändringen och Edwin ser den. Inget förloras |
| F | Reservation går ut | Starta en körning, döda appen (Aktivitetshanteraren), vänta 2,5 min | Starta sedan en körning på samma fil | SEASTICK får reservationen. När Edwins app startas igen återtar den den inte |
| G | Föråldrad patch | Efter F: ändra filen för hand i Edwins kopia | — | Ändringen nekas av servern (`path_reserved`) och hålls kvar lokalt. SEASTICKS version skrivs inte över |
| H | Utomstående | — | — | `outsider-fas8` ser inte projektet och kan inte ansluta till kanalen |
| I | Återkallat medlemskap | Ta bort `seastick-fas8` ur teamet under en pågående anslutning | Titta på Team Bridge | Projektet försvinner för SEASTICK inom cirka 15 s. Inga fler händelser kommer fram |
| J | Serveromstart | På dropleten: `systemctl restart orqestra-live-test` (bara testinstansen) | Pågående körningar | Båda apparna ansluter igen själva och hämtar aktuellt läge. Reservationer och anspråk finns kvar |
| K | Integrationsfel | Byt namn på `getUsers` till `fetchUsers` | Formuläret importerar `getUsers` | Var för sig fungerar de, men fas 7:s integrationskontroll i nästa körning underkänner och pekar ut filen |
| L | Granskning mellan team | — | — | **Kan inte köras i fönstret ännu:** det finns inget gränssnitt för att begära eller godkänna granskning mellan team. Reglerna är testade automatiskt |

## 5. Efter testet

- `test-instance.sh down` på dropleten.
- Testkontona och testprojektet kan tas bort av er i appen (lämna teamet och ta bort projektet).
- Skicka anteckningarna till mig, så uppdaterar jag avsnitt 17 i
  [fas 8-rapporten](manager-fas8-multiplayer-manager-coordination.md).
