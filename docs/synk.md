# Kontosynk: samma projekt och chattar på webben och i skrivbordsappen

Status: byggd och provad lokalt (PostgreSQL 16 och enhetstester). **Inte driftsatt.** Migreringen ska bara till
Commercial (`pcvfhmoedimxzpvsybkh`) och körs av Philip. Dev ändras inte.

## Vad som synkas

Allt som fönstret sparar om ett projekt, uppdelat i tre slags poster per konto:

| Post | Id | Innehåll |
|---|---|---|
| projekt | `<projekt>` | namn, träd (agenter), minne, inställningar – allt utom chattarna |
| chatt | `<projekt>/<chatt>` | rubrik |
| meddelande | `<projekt>/<chatt>/<meddelande>` | ett meddelande och dess plats i chatten |

Inte med: det orörda startprojektet "My first project", tomma chattar, meddelanden som skrivs just nu (de
skickas när de är klara), samt poster över gränsen (projekt 1 MB, chatt 16 kB, meddelande 512 kB). De stannar på
enheten. Mappar, kodkopior, nycklar och inloggningar för AI-tjänster synkas aldrig; de finns inte i projektposten.

## Hur det fungerar

- **Servern** (`supabase/migrations/20261211120000_account_sync.sql`): en tabell `sync_items` per konto och
  två funktioner, `sync_push` och `sync_pull`. Tabellerna har RLS och ingen direkt åtkomst; funktionerna läser
  bara `auth.uid()`. Ett konto kan aldrig läsa eller skriva ett annat kontos poster, och projektmedlemmar ser
  aldrig någons privata chattar (delade projekt använder sina egna tabeller som förut).
- **Ordning:** varje konto har ett eget revisionsnummer som låses per skrivning, så en hämtning "allt efter
  revision N" missar aldrig något, inte ens när två enheter skriver samtidigt.
- **Konflikter:** senaste ändringen vinner per post (enhetens tid). Meddelanden är egna poster med unika id,
  så två enheter som skriver samtidigt behåller båda meddelandena, en gång var.
- **Radering:** en raderad post blir en gravsten. Raderas ett projekt eller en chatt försvinner allt under det,
  och en äldre ändring från en annan enhet kan inte väcka det till liv.
- **Klienten** (`apps/desktop/src/main/sync/`): motorn hämtar först, skickar sedan, och frågar igen var 20:e
  sekund. Det den har kommit överens med servern sparas per konto i `userData/sync/<konto-id>.json` (bara
  hashar, inget innehåll, filrättighet 0600). Fönstret får ändringar numrerade och svarar med vilket nummer
  det har tagit in; inget skickas förrän fönstret har tagit in allt, så inget som ännu inte kommit fram kan
  räknas som raderat.
- **Befintliga lokala data:** första gången ett konto loggar in på en enhet skickas enhetens projekt till
  kontot (inget raderas). Finns samma post redan på kontot vinner kontots version den första gången.
- **Flera konton på samma dator** (`apps/desktop/src/ui/account-workspace.mjs`): projekten i fönstret tillhör
  ett konto. Loggar ett annat konto in läggs de första åt sidan och det nya kontots egna kommer tillbaka. I
  webbläsaren läggs projekten åt sidan vid utloggning, så nästa person i samma webbläsare börjar tomt.
  Profilnamn, profilbild och tema är per enhet, inte per konto.

## Prövat

- `apps/desktop/src/main/sync/account-sync.pg.test.ts` mot riktig PostgreSQL 16 (10 tester): tur och retur,
  samma och samtidiga meddelanden, hämtning under pågående skrivningar, radering av projekt och chatt,
  senaste vinner, integritet (annat konto, direktåtkomst, anon, utan inloggning), validering, sidindelning,
  kontoradering. Migreringen körd två gånger utan fel.
- `account-sync.test.ts` (motorn, två enheter mot en server i minnet), `sync-items.test.ts`,
  `account-workspace.test.mjs`.
- **Inte prövat:** mot Commercial, och med två riktiga enheter. Det görs efter driftsättningen.

## Driftsättning till Commercial (Philip)

Migreringen är bara för Commercial (`supabase/migration-environments.json`). Kör **inte** `supabase db push`
mot Commercial från en vanlig checkout: repot har Dev-migreringar (till exempel
`20261206171811_shared_orchestration_resources.sql`) som inte ska dit.

1. Kontrollera att Commercial har en färsk automatisk säkerhetskopia (Database → Backups).
2. Öppna SQL-redigeraren: https://supabase.com/dashboard/project/pcvfhmoedimxzpvsybkh/sql/new
3. Klistra in hela `supabase/migrations/20261211120000_account_sync.sql`, omslutet av `begin;` och `commit;`, och kör.
4. Registrera historiken (en ny körning):
   ```sql
   insert into supabase_migrations.schema_migrations (version, name) values ('20261211120000', 'account_sync') on conflict do nothing;
   ```
5. Kontrollera (läser bara):
   ```sql
   select relname, relrowsecurity from pg_class where relname in ('sync_items', 'sync_state');
   select proname from pg_proc where proname in ('sync_push', 'sync_pull', 'sync_limit');
   ```
   Båda tabellerna ska ha `relrowsecurity = true`, och alla tre funktionerna ska finnas.

Återställning: `supabase/rollback/20261211_account_sync_rollback.sql` (en transaktion; tar bara bort synkens
egna tabeller och funktioner).

## 404 på `rpc/shared_orchestration_view` i Commercial

Ingen bugg i Commercial: `20261206171811_shared_orchestration_resources.sql` (delade beslut och spelbok för
Managern, fas 7.2) är godkänd för **Dev endast**. Kundappen tolkade redan 404 som "finns inte här" och fortsatte
utan funktionen, men frågade igen vid varje ändring. Nu frågar den högst en gång per halvtimme efter ett sådant
svar. Ska funktionen till Commercial krävs ett separat beslut av Philip.
