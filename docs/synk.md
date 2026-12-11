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
- **Konflikter:** varje ändring bär postens revision som enheten senast såg (`base`). Bygger ändringen på den
  senaste revisionen gäller den, oavsett vad enhetens klocka säger. Bara när två enheter har ändrat samma post
  utan att ha sett varandras ändring avgör tiden, och en tid längre fram än serverns tid plus 60 sekunder räknas
  som serverns tid. Meddelanden är egna poster med unika id, så två enheter som skriver samtidigt behåller båda
  meddelandena, en gång var.
- **Radering:** raderas ett projekt eller en chatt tas allt därunder bort, och kvar blir en gravsten (en rad utan
  innehåll), så att andra enheter får veta om raderingen och en äldre ändring inte kan väcka det till liv. En
  radering vägras om enheten inte har sett den senaste versionen av posten och allt därunder (`p_seen`); då
  skickas allt där ut igen och enheten får tillbaka det.
- **Gränser:** varje rad räknas, gravstenar också: 200 000 poster och 500 MB per konto, 500 ändringar per
  anrop. Gravstenar äldre än 90 dagar tas bort (högst 500 per anrop). En enhet som har varit borta längre än så
  får besked om att börja om (`reset`) och hämtar då allt från början.
- **Klienten** (`apps/desktop/src/main/sync/`): motorn hämtar först, skickar sedan, och frågar igen var 20:e
  sekund. Det den har kommit överens med servern sparas per konto i `userData/sync/<konto-id>.json` (bara
  hashar, inget innehåll, filrättighet 0600). Fönstret får ändringar numrerade och svarar med vilket nummer
  det har tagit in; inget skickas förrän fönstret har tagit in allt, så inget som ännu inte kommit fram kan
  räknas som raderat.
- **Befintliga lokala data:** första gången ett konto loggar in på en enhet skickas enhetens projekt till
  kontot (inget raderas). Finns samma post redan på kontot vinner kontots version den första gången, men
  projektminnet från båda behålls (gäller i praktiken "Chats", som finns på varje installation).
- **Flera konton på samma dator** (`apps/desktop/src/ui/account-workspace.mjs`): projekten i fönstret tillhör
  ett konto. Loggar ett annat konto in läggs de första åt sidan och det nya kontots egna kommer tillbaka. I
  webbläsaren läggs projekten åt sidan vid utloggning, så nästa person i samma webbläsare börjar tomt.
  Profilnamn, profilbild och tema är per enhet, inte per konto.

## Sista kontrollen före driftsättning

| Fråga | Svar | Prövat i |
|---|---|---|
| Enheter med fel klocka | En ändring som bygger på den senaste revisionen gäller oavsett klocka. Bara samtidiga ändringar av samma post avgörs av tiden, och en klocka som går före räknas som serverns tid plus 60 s, så den kan inte vinna varje senare konflikt. | PG: "applies a change made on top of the latest one…", "does not let a clock in the future win…"; motorn: "applies an edit made on top of the latest version even with a clock far behind" |
| Raderingar från enheter som varit offline | En radering vägras om enheten inte har sett den senaste versionen av posten eller av något därunder. Allt där skickas då ut igen, och enheten får tillbaka chatten med de nya meddelandena. En enhet som varit borta mer än 90 dagar börjar om; det den hade och som raderats under tiden tas bort hos den, det den skapat under tiden skickas upp. | PG: "refuses a delete from a device that has not seen the latest…", "refuses a delete of an item another device changed since"; motorn: "gives back a conversation that a device deleted while offline…", "starts over after old tombstones were removed…" |
| Databasförbrukning och gravstenar | Gravstenar räknas i postkvoten. Raderas ett projekt tas raderna under det bort på riktigt, så det blir en gravsten i stället för en per meddelande. Gravstenar äldre än 90 dagar rensas. Storlek per post och per konto är begränsad. | PG: "counts tombstones against the item limit", "removes tombstones after 90 days…", "deletes a project with its conversations…" |
| Befintliga projekt utan dataförlust | Första synken skickar upp allt lokalt, raderar inget lokalt. Samma post på båda: kontots version vinner, men projektminnet slås ihop och meddelanden från båda behålls. Inget skickas förrän fönstret har tagit emot allt som hämtats. | motorn: "sends existing local projects…", "keeps the project memory of both devices…", "does not delete on the server what the window has not received yet" |
| Privata och gemensamma projekt | Synkposterna är per konto (`user_id = auth.uid()` i båda funktionerna, RLS utan direkt åtkomst). Ett gemensamt projekt synkas som kontots egen kopia av sin lokala del (ens egna chattar och länken till det delade projektet); det delade innehållet finns kvar i teamtabellerna med deras regler. En medlem kan aldrig läsa en annan medlems synkposter. | PG: "shows each account only its own items" (annat konto, direktåtkomst, anon, utan inloggning) |

Att veta: en kopia av det delade innehåll som syns i ens egen chatt (till exempel en sammanfattning från
teamet) ligger kvar i ens egna synkposter även om man lämnar teamet, precis som på enheten i dag.

## Prövat

- `apps/desktop/src/main/sync/account-sync.pg.test.ts` mot riktig PostgreSQL 16 (16 tester), se tabellen ovan
  och dessutom tur och retur, samma och samtidiga meddelanden, hämtning under pågående skrivningar,
  validering, sidindelning och kontoradering.
- Det färdiga SQL-blocket (`supabase/deploy/…`) kört två gånger i rad mot en databas med alla migreringar,
  både med och utan tabellen för migreringshistorik; återställningen och en ny körning efter den.
- `account-sync.test.ts` (motorn, två enheter mot en server i minnet med samma regler, 10 tester),
  `sync-items.test.ts`, `account-workspace.test.mjs`.
- **Inte prövat:** mot Commercial, och med två riktiga enheter. Det görs direkt efter driftsättningen.

## Driftsättning till Commercial (Philip)

Migreringen är bara för Commercial (`supabase/migration-environments.json`). Kör **inte** `supabase db push`
mot Commercial från en vanlig checkout: repot har Dev-migreringar (till exempel
`20261206171811_shared_orchestration_resources.sql`) som inte ska dit.

1. Kontrollera att Commercial har en färsk automatisk säkerhetskopia (Database → Backups).
2. Öppna SQL-redigeraren: https://supabase.com/dashboard/project/pcvfhmoedimxzpvsybkh/sql/new
3. Klistra in **hela** `supabase/deploy/commercial-20261211120000_account_sync.sql` och kör. Det är en enda
   transaktion: migreringen och raden i migreringshistoriken (om projektet har en sådan tabell) görs tillsammans
   eller inte alls. Blocket kan köras igen utan skada.
4. Kontrollera (läser bara):
   ```sql
   select relname, relrowsecurity from pg_class where relname in ('sync_items', 'sync_state');
   select proname, pg_get_function_identity_arguments(oid) from pg_proc where proname in ('sync_push', 'sync_pull', 'sync_limit');
   ```
   Båda tabellerna ska ha `relrowsecurity = true`, och `sync_push` ska ta `p_changes jsonb, p_seen bigint`.

Blocket skapas från migreringen med `node tools/deploy-blocks/build.mjs`, och ett test ser till att de är lika.

Återställning: `supabase/rollback/20261211_account_sync_rollback.sql` (en transaktion; tar bara bort synkens
egna tabeller och funktioner).

## 404 på `rpc/shared_orchestration_view` i Commercial

Ingen bugg i Commercial: `20261206171811_shared_orchestration_resources.sql` (delade beslut och spelbok för
Managern, fas 7.2) är godkänd för **Dev endast**. Kundappen tolkade redan 404 som "finns inte här" och fortsatte
utan funktionen, men frågade igen vid varje ändring. Nu frågar den högst en gång per halvtimme efter ett sådant
svar. Ska funktionen till Commercial krävs ett separat beslut av Philip.
