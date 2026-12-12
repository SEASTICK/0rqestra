# Skydd inför privat beta

Migreringen `supabase/migrations/20261213100000_beta_guard.sql` gäller bara Commercial. SQL-blocket ligger i
`supabase/deploy/commercial-20261213100000_beta_guard.sql`, och billing-blocket ska vara kört först.

Webbservern finns i `apps/web/server.mjs` och `apps/web/src/server/`. Adminsidan finns i `apps/web/admin/`.

## Gratiskrediter och massregistrering

| Skydd | Hur | Var |
|---|---|---|
| Bekräftad adress | Free-krediter ges först när e-postadressen är bekräftad. | `private.free_claim` |
| En brevlåda, en tilldelning | `a+1@gmail.com`, `a.b@gmail.com` och `a@googlemail.com` räknas som `ab@gmail.com` (`private.email_key`). Ett nytt konto för en adress som redan fått krediter får 0, och det gäller även om det gamla kontot är raderat. | `free_credit_claims` |
| Slängadresser | 24 vanliga domäner är spärrade. Admin kan spärra fler. Den valfria auth-hooken `hook_before_user_created` vägrar registreringen redan innan kontot skapas. | `private.blocked_email_domains` |
| Dagstak | Högst `gateway_limits.free_claims_per_day` nya tilldelningar per dygn för alla tillsammans. Testvärdet är 200. Konton över taket får krediter dagen efter. | `private.free_claim` |
| Admin kan hålla inne | Admin kan ta bort Free-krediterna från ett konto som missbrukar dem. Betalda planer påverkas inte. | `admin_hold_free` |
| Kostnadstak | Oförändrat: `gateway_limits.free_cap_micros` begränsar vad alla Free-konton tillsammans får kosta per månad. Testvärdet är 2 USD. | gatewayen |
| Nya konton per besökare | Webbservern tillåter 5 nya konton i timmen per besökare, och en kod som skapar ett konto räknas också. Inloggning har en egen gräns på 20 per minut. | `server.mjs`, `proxy-rules.mjs` |

Befintliga konton behåller sina saldon när migreringen körs. Deras adresser tilldelas i den ordning kontona skapades.
Ett befintligt konto som är en dubblett av ett annat behåller det saldo det har, men får inga nya Free-krediter vid
nästa månadsskifte. Det provades genom att köra blocket två gånger på en databas med befintliga konton.

Appen får skälet i `my_ai_billing.free_hold`: `unconfirmed`, `blocked_domain`, `duplicate`, `daily_limit` eller `admin`.

**Kvar före en öppen beta:**
- CAPTCHA (Cloudflare Turnstile eller hCaptcha, båda har gratisnivå) i Supabase Auth → Attack Protection. Det
  kräver ett konto hos tjänsten och Philips beslut, och appen måste skicka med token.
- Gränser per IP-adress för skrivbordsappen. Den går direkt till Supabase, så där gäller bara Supabases egna gränser.

## Testbetalningar på Commercial

Stripe i testläge betalar med testkort (4242 …). Utan skydd kunde vem som helst köpa Pro med ett testkort och få
riktig AI-användning.

- Checkout i testläge öppnas bara för testare, det vill säga konton i `billing_testers`. Andra får svaret
  `testers_only`, och Stripe anropas inte.
- Databasen ger plan och krediter från en testbetalning bara till testare (`private.billing_allowed`). Det gäller
  även om något skulle gå förbi funktionen. Abonnemanget sparas ändå och syns i adminpanelen.
- Vanliga konton kan inte göra sig själva till testare eller admin. De kan inte heller ändra saldon, anropa
  `billing_*` eller `gateway_account`, eller ändra gränser. Allt det provas i `beta-guard.pg.test.ts`.

Testare läggs till i adminpanelen (Make tester) eller med SQL:

```sql
insert into public.billing_testers (user_id) select id from auth.users where email = '<e-post>';
```

## Betalningsflödet: dubbla och samtidiga händelser

- **Samma händelse två gånger samtidigt:** den första leveransen tar händelsen i två minuter
  (`stripe_events.claimed_at`). Andra leveranser får svaret "already handled". Om den första misslyckas får nästa
  försök från Stripe hantera händelsen.
- **Samma faktura flera gånger samtidigt:** den ger krediter en gång (`credit_ledger.source_id` är unik).
- **Dubbelklick på Upgrade, eller webb och skrivbord samtidigt:** båda får samma Checkout-sida i tio minuter, via
  en idempotensnyckel per konto, plan och intervall.
- **Två aktiva abonnemang ändå:** kunden får krediter för en plan. Adminpanelen flaggar kontot, och ett av
  abonnemangen återbetalas i Stripes Dashboard.
- **Misslyckad betalning:** planen behålls medan Stripe försöker igen (`past_due`). När Stripe ger upp (`unpaid`
  eller `canceled`) går kontot till Free.
- **Återbetalning:** ett belopp dras av från intäkten och samma andel av periodens krediter tas tillbaka, en gång
  per återbetalning.

Varje betald faktura och varje återbetalning sparas en gång i `billing_payments`. Det gäller även fakturor för
uppgraderingar. Därifrån kommer adminpanelens intäkter.

## Sessioner i webbappen

- Refresh-token, som kan hålla någon inloggad i veckor, ligger i en `HttpOnly`-cookie som skript på sidan inte kan
  läsa (`apps/web/src/server/session-cookie.mjs`).
  - Cookien är `SameSite=Strict` och `Secure` bakom HTTPS.
  - Den skickas bara till `/supabase/auth/v1/`.
- Sidan får bara åtkomsttoken, som gäller en timme, och har ordet `httponly` där refresh-token annars skulle stå.
- Inget token sparas i webbläsarens lagring. Efter en omladdning förnyas sessionen via cookien.
- Om cookien plötsligt hör till ett annat konto, till exempel efter en inloggning i en annan flik, avslutas
  sessionen. Appen byter aldrig konto i det tysta.
- Utloggning tar bort cookien. Supabase vägrar en återkallad token, och då tas cookien också bort.
- Skrivbordsappen påverkas inte. Den sparar sessionen krypterad av operativsystemet, som tidigare.

**Kvar:** tidsgräns för inaktiva sessioner och en längsta sessionstid. Supabase kan göra det (Auth → Sessions),
men det kräver Pro-planen i Supabase.

## Adminpanelen

- Adress: `/admin/` på webbservern, bara när `ORQESTRA_WEB_ADMIN=1` är satt. Bäst är att köra den lokalt hos Philip:
  ```bash
  ORQESTRA_WEB_ADMIN=1 ORQESTRA_SUPABASE_URL=https://pcvfhmoedimxzpvsybkh.supabase.co ORQESTRA_SUPABASE_PUBLISHABLE_KEY=<publik nyckel> node apps/web/server.mjs
  ```
  Öppna sedan `http://localhost:8787/admin/`.
- All data kommer från `admin_*`-funktionerna. De vägrar alla som inte finns i `private.admins`. Lägg till Philip:
  ```sql
  insert into private.admins (user_id) select id from auth.users where email = '<Philips e-post>';
  ```
- **Översikt:**
  - användare: totalt, nya och aktiva;
  - aktiva abonnemang och månatliga intäkter (MRR);
  - intäkter: betalt, återbetalt och netto;
  - AI-kostnad, även den del som gäller Free-konton;
  - marginal i USD och procent;
  - siffror per plan och per dag;
  - varningar: dubbla abonnemang, misslyckade betalningar och Stripe-händelser, testabonnemang utan testare,
    AI-kostnad nära månadstaket.
- **Personer:** sök på e-post, användarnamn eller id. Varje person visas med abonnemang, betalningar,
  kreditliggaren och AI-användning per modell. Två åtgärder finns: *Make tester* och *Hold free credits*.
  Båda loggas i `private.admin_log`.
- Återbetalningar och ändringar av produkter eller priser görs bara i Stripes Dashboard.
- Adminsidan sparar sin inloggning bara i fliken och rör inte appens cookie.

## Priser

`public_plans()` är öppen även för den som inte är inloggad. Den visar bara det som är publikt: planer, priser,
månadskrediter och gränser, men inga Stripe-id:n.
- Hemsidans prissektion (`apps/web/site/pricing.mjs`) och appens planväljare läser samma tabell.
- Texterna för varje plan är desamma på båda ställena, och ett test kontrollerar det.
- Om priserna inte kan läsas visas inga priser.
- Tills `gateway_limits.prices_final` är `true` står det att priserna är testpriser.
- Nuvarande värden är testvärden och ändras med `billing_set_plan_config` eller `tools/billing/stripe-setup.mjs`.
