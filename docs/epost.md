# E-post med Resend för Commercial

Status: förberett, inte inkopplat. Philip har valt Resend. Inget konto, ingen domän och ingen nyckel är skapad av Claude.

## Varför

Supabases inbyggda e-post skickar bara till medlemmar i Supabase-organisationen och bara några brev i timmen.
Kunder måste få koder för att:
- bekräfta sin adress (Free-krediter och betalning kräver det);
- logga in med kod;
- byta lösenord.

Med Resend skickar Supabase Auth sina brev via SMTP. Appen ändras inte, eftersom den redan använder koderna.

## Det här behöver du (Philip)

1. **En egen domän.** Resend skickar bara till andra än dig själv från en domän du har verifierat. sslip.io-adresser
   går inte, eftersom DNS inte kan ändras där.
   - En domän kostar ofta 10–15 USD per år, så den är en ny betald resurs som kräver ditt beslut.
   - Samma domän kan sedan användas för webbplatsen.
   - Rekommendation: skicka från en underdomän, till exempel `mail.<domän>`. Då påverkar e-posten inte resten av domänen.
2. **Ett Resend-konto.** Gratisnivån räcker för en privat beta. **Kontrollera aktuella gränser och villkor på Resends
   prissida.** När den här planen skrevs var gränserna ungefär 3 000 brev per månad och 100 per dag.
3. **Domänen i Resend:** Domains → Add Domain → `mail.<domän>`, region **EU (Ireland)**.
   - Resend visar DNS-poster: en DKIM-post (`TXT`), SPF (`MX` och `TXT` på en `send`-underdomän) och rekommenderar DMARC.
   - Lägg in dem exakt som Resend visar hos domänens registrar och vänta tills Resend visar **Verified**.
4. **En nyckel med minsta behörighet:** API Keys → Create API Key.
   - Permission: **Sending access**.
   - Domain: bara `mail.<domän>`.
   - Name: `supabase-commercial-smtp`.

   Nyckeln visas en gång. Klistra in den direkt i Supabase enligt steg 5, inte i chatten, git eller en fil.
5. **Supabase, Commercial** (`pcvfhmoedimxzpvsybkh`): Authentication → Emails → **SMTP Settings** → Enable custom SMTP.

   | Fält | Värde |
   |---|---|
   | Sender email | `no-reply@mail.<domän>` |
   | Sender name | `Orqestra` |
   | Host | `smtp.resend.com` |
   | Port | `465` |
   | Username | `resend` |
   | Password | Resend-nyckeln från steg 4 |
   | Minimum interval per user | `60` sekunder |

6. **Mallar:** Authentication → Emails → Templates. Klistra in mallarna från `supabase/templates/` och sätt ämnesraden som står
   överst i varje fil. Alla tre måste visa `{{ .Token }}`, eftersom appen loggar in med en kod och inte med en länk.

   | Mall | Fil |
   |---|---|
   | Confirm signup | `confirm-signup.html` |
   | Magic Link | `magic-link.html` |
   | Reset Password | `reset-password.html` |

7. **Gränser:** Authentication → Rate Limits.
   - *Rate limit for sending emails*: 30 i timmen. Det håller sig under Resends dagsgräns.
   - Sign-ups and sign-ins: låt standardvärdet stå kvar. Webbservern har dessutom en egen gräns per besökare, se
     `docs/beta-skydd.md`.
8. **Inloggningsinställningar:** Authentication → Sign In / Providers → Email.
   - Confirm email: **på**. Det är redan så enligt `/auth/v1/settings`.
   - Secure email change: på.
   - Email OTP expiration: `3600` eller lägre.
   - Minimum password length: `8`, samma som appen.

   Under Authentication → URL Configuration sätter du **Site URL** till `https://web.201-79-3-175.sslip.io/app/` tills
   domänen finns. Breven innehåller koder, så adressen syns bara om någon klickar på en gammal länk.

## Prova

1. Registrera ett nytt konto i webbappen med en adress som inte är din Supabase-adress, till exempel en Gmail-adress.
2. Koden kommer inom någon minut från `no-reply@mail.<domän>`, och inte i skräpposten.
   - Kolla Resend → Emails om något går fel.
   - Kolla också Supabase → Authentication → Logs.
3. Ange koden. Kontot loggas in, och AI & Billing visar Free-krediterna. Om adressen inte är bekräftad visar
   AI & Billing i stället "Confirm your email address to get the free monthly credits."
4. Glömt lösenord: koden kommer med mallen Reset Password.

Det här kan jag inte prova själv. Det kräver domänen, Resend-kontot och en riktig inkorg.

## Nycklar och säkerhet

- Resend-nyckeln finns bara i Supabase SMTP-inställningar. Den finns inte i git, i Edge Functions eller i appen.
- Nyckeln kan bara skicka e-post från den egna domänen. Den kan inte läsa e-post eller ändra domäner.
- Om nyckeln läcker: ta bort den i Resend, skapa en ny och klistra in den i Supabase igen.
