# Acceptanstest inför privat beta

Det här testet körs innan de första externa testarna bjuds in. Det körs mot **Commercial**, med Stripe i
**testläge**, på den privata webbmiljön och med skrivbordsappen.

Varje rad har ett förväntat resultat. Fyll i Ja eller Nej och en kommentar. Ett "Nej" är ett bra besked och
stoppar inbjudningarna tills det är rättat.

**Roller:**
- **P:** Philip, admin och testare.
- **E:** Edwin, testare.
- **N:** ett nytt konto som inte är testare, med en egen Gmail-adress.
- **W:** webbläsare.
- **D:** skrivbordsappen.

## 0. Förutsättningar

| # | Kontroll | Förväntat |
|---|---|---|
| 0.1 | SQL-blocken för sync, billing och beta_guard är körda i Commercial | `select version from supabase_migrations.schema_migrations order by version desc limit 3` visar 20261213100000, 20261212100000 och 20261211120000 |
| 0.2 | `billing` är driftsatt med begränsad testnyckel, retur-URL och webhook-hemlighet | `POST …/functions/v1/billing/checkout` utan inloggning ger 401, inte 503 |
| 0.3 | Webhooken i Stripe (testläge) har de 7 händelserna | Stripe → Webhooks visar endpointen som aktiv |
| 0.4 | Resend och SMTP enligt `docs/epost.md` | Brev skickas från `no-reply@mail.<domän>` |
| 0.5 | Webbmiljön är installerad (`apps/web/deploy/install.sh`) | `https://web.201-79-3-175.sslip.io` frågar efter lösenord och visar hemsidan |
| 0.6 | P finns i `private.admins`, och P och E finns i `billing_testers` | Adminpanelen öppnas för P, och E visas som *tester* |
| 0.7 | Gränserna är satta | Adminpanelen visar månadstaket, Free-taket och nya Free-konton per dag |

## 1. Registrering och e-post

| # | Steg | Förväntat |
|---|---|---|
| 1.1 | N registrerar sig i W | En kod kommer inom 2 minuter och hamnar inte i skräpposten |
| 1.2 | N anger fel kod, sedan rätt | Fel kod vägras med ett tydligt meddelande. Rätt kod loggar in |
| 1.3 | N öppnar AI & Billing | Free, 1 USD i krediter. Det står att priserna är testpriser |
| 1.4 | N registrerar `<namn>+2@gmail.com` | Kontot skapas, men AI & Billing visar 0 krediter med förklaring (dubblett) |
| 1.5 | Registrering med `@mailinator.com` | Vägras om hooken är på. Annars skapas kontot, men det får inga krediter |
| 1.6 | 6 registreringar i rad från samma nätverk i W | Den sjätte stoppas: "Too many new accounts from this network." |
| 1.7 | N väljer Glömt lösenord | Koden kommer med mallen Reset Password, och det nya lösenordet fungerar |

## 2. Sessioner

| # | Steg | Förväntat |
|---|---|---|
| 2.1 | P loggar in i W och öppnar utvecklarverktygen → Application | Ingen refresh-token finns i Local Storage. Cookien `orq_rt` är HttpOnly, Secure och SameSite=Strict |
| 2.2 | P laddar om sidan | P är fortfarande inloggad |
| 2.3 | P loggar ut | Cookien är borta. Efter en omladdning syns inloggningsrutan |
| 2.4 | P i flik 1, och E loggar in i flik 2 | Flik 1 byter inte till E:s konto. Sessionen i flik 1 avslutas och ber P logga in |
| 2.5 | Adminsidan och appen i samma webbläsare | Inloggning på `/admin/` påverkar inte appens inloggning |

## 3. Samma konto i webben och skrivbordsappen

| # | Steg | Förväntat |
|---|---|---|
| 3.1 | P skapar projekt och chatt i W | Samma projekt och chatt syns i D inom en minut |
| 3.2 | P skriver i D | Meddelandet syns i W |
| 3.3 | P tar bort en chatt i D medan W är offline, och ändrar samma chatt i W | Efter återanslutningen gäller regeln i `docs/synk.md`. Inget försvinner i det tysta |
| 3.4 | E (D) och P (W) blir vänner och delar ett projekt | Båda ser projektet och teamchatten. N ser ingenting |
| 3.5 | P:s privata projekt | Syns aldrig hos E |

## 4. Betalning (testläge)

Testkort enligt Stripes dokumentation: `4242 4242 4242 4242` lyckas och `4000 0000 0000 0341` misslyckas
vid förnyelse. Utgångsdatum ska ligga i framtiden, och CVC kan vara vilken som helst.

| # | Steg | Förväntat |
|---|---|---|
| 4.1 | N väljer Upgrade to Pro | "Payments are in test mode. Only invited testers can subscribe for now." Ingen Stripe-sida öppnas |
| 4.2 | E väljer Upgrade to Pro (månad) i W och betalar med 4242 | Efter återkomsten visar AI & Billing Pro och 20 USD inom 30 sekunder. Adminpanelen visar betalningen |
| 4.3 | E klickar Upgrade två gånger snabbt | Samma Checkout-sida. Bara ett abonnemang |
| 4.4 | Stripe → Webhooks → händelsen invoice.paid → Resend | Svaret är "already handled". Saldot är oförändrat |
| 4.5 | E använder AI i D | Saldot sjunker lika i W och D |
| 4.6 | E byter till Max i Manage subscription | Max med skillnaden (+80 USD) direkt. Intäkten för uppgraderingen visas i adminpanelen |
| 4.7 | E går tillbaka till Pro | Planen ändras, och krediterna står kvar till nästa faktura |
| 4.8 | Förnyelse: Stripe → Billing → Test clocks, eller ett nytt abonnemang med testklocka, flyttas fram en månad | Ny faktura. Saldot blir månadskrediterna igen |
| 4.9 | Misslyckad förnyelse med kort 0341 | Status past_due, och planen behålls. Adminpanelen varnar. När Stripe ger upp blir kontot Free |
| 4.10 | E säger upp i portalen (vid periodens slut) | Det står att abonnemanget avslutas vid periodens slut. Efter periodens slut blir kontot Free med 1 USD |
| 4.11 | P återbetalar hela fakturan i Stripes Dashboard | Krediterna tas tillbaka, aldrig under 0. Adminpanelen visar återbetalningen som negativ intäkt |
| 4.12 | Två händelser samtidigt: Resend av samma händelse två gånger snabbt | En tilldelning. Ingen dubbel rad i kreditliggaren |

## 5. Adminpanelen

| # | Steg | Förväntat |
|---|---|---|
| 5.1 | N öppnar `/admin/` (om den är på) och loggar in | "This account is not an Orqestra admin." Ingen data visas |
| 5.2 | P: Översikt, 30 dagar | Användare, abonnemang, MRR, intäkter, AI-kostnad och marginal stämmer med Stripe och med `ai_usage` |
| 5.3 | P: Personer → N → Hold free credits | N har 0 krediter. Åtgärden står i `private.admin_log` |
| 5.4 | P: Make tester på N | N kan nu öppna Checkout |

## 6. Webbplats och webbapp

| # | Steg | Förväntat |
|---|---|---|
| 6.1 | Hemsidan → Pricing | Planerna och priserna är samma som i appen, och det står att priserna är testpriser |
| 6.2 | Om Commercial inte nås (Supabase-adressen ändras tillfälligt i W) | "Prices could not be loaded" visas, och inga siffror |
| 6.3 | Telefon (390 px bred) | Ingen sidledsrullning. Knapparna går att trycka på |
| 6.4 | Start Orqestra → `/app/` | Appen öppnas och visar inloggningen |

## 7. Missbruk och isolering

| # | Steg | Förväntat |
|---|---|---|
| 7.1 | N anropar `billing_invoice_paid`, `admin_overview` och `update billing_accounts` direkt via REST med sin token | `permission denied` eller `not_admin` |
| 7.2 | N läser `billing_customers`, `billing_payments` och `credit_ledger` för andra | Tomt eller `permission denied` |
| 7.3 | Månadstaket för Free nås | Free-konton får ett tydligt nej. Betalande konton fungerar |

## Automatiska tester som täcker samma regler

- `supabase/functions/billing/beta-guard.pg.test.ts`: PostgreSQL. Gratiskrediter, testare, samtidighet,
  betalningar och adminfunktioner.
- `supabase/functions/billing/billing.pg.test.ts`, `core.test.ts` och `stripe-mock.test.ts`: betalningskedjan.
- `apps/web/src/server/session-cookie.test.mjs`: cookie och gräns för nya konton mot den riktiga `server.mjs`.
- `apps/web/src/admin-view.test.mjs` och `site-pricing.test.mjs`: adminpanelens och prissidans siffror.

**Inte prövat automatiskt:** riktig e-post, Stripes riktiga testläge med webhook, och HTTPS på dropleten. Det
täcks av steg 0–4 ovan.
