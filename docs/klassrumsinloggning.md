# Inloggning när en hel klass registrerar sig samtidigt

Senast uppdaterad 19 december 2026. Ägare: Philip. Gäller Commercial (`pcvfhmoedimxzpvsybkh`) och webbservern. Inget i den här
filen har ändrats i Supabase, hos någon e-posttjänst eller på servern. Claude har inte köpt, skapat konto eller lagt in någon nyckel.

**Beslut eller förslag?** Koden i PR-grenen `claude/klassrum-inloggning` är ett förslag tills den är granskad. Valet av e-posttjänst
nedan är ett **förslag**. Philip hade redan valt Resend i `docs/epost.md`, och den planen gäller tills Philip säger annat.

## Kort svar

30 personer som registrerar sig tillsammans stoppas av tre saker, i den här ordningen:

1. **Webbservern**, om de sitter på samma nätverk. Den släpper bara in **5 nya konton i timmen** och **20 inloggningsanrop i minuten per
   nätverksadress**. En klass delar en adress. Detta är sannolikt den första väggen och har inget med e-post att göra.
2. **E-postgränsen i Supabase.** Utan egen SMTP räcker den inbyggda e-posten till några få brev i timmen. Då får alla utom de första
   felet "over_email_send_rate_limit".
3. **Gränsen för kodkontroller per adress** i Supabase (360 i timmen, med skur på 30). 30 elever som anger sin kod nästan samtidigt går
   precis in; varje extra försök efter ett fel kan tippa över.

Appen förklarar nu det på vanlig engelska och försöker själv igen, men den kan inte skicka fler brev än tjänsten tillåter. Det
löser bara en egen e-posttjänst och höjda gränser (checklistan sist).

## Vad appen gör nu (kod i denna gren)

| Situation | Vad personen ser | Vad som händer |
|---|---|---|
| Supabase eller webbservern avvisar för volym (429) | "Many people are signing in right now. We will retry in 30 seconds." (eller "…signing up right now, so email is slow…") | Nedräkning och automatiskt nytt försök, högst 3 gånger. Väntan växer (30, 60, 120 s plus 1–10 s slumpspridning så att en klass inte kommer tillbaka samtidigt). |
| Supabase säger "försök igen om N sekunder" (samma adress, en gång i minuten) | "Email for one address is limited to one every minute. We will retry in N seconds." | Samma nedräkning, ett nytt försök efter N+1 sekunder. |
| Tredje försöket misslyckas också | Samma text och "The service is still busy. Your details are kept: wait a few minutes, then press the button again." | Inget fler automatiskt försök. |
| Nya konton från samma nätverk, gräns en timme | "Too many accounts were made from this network in the last hour. Try again in an hour, or from another network." | Försöks **inte** om automatiskt (en timme är för länge). Förut visade webben här texten om 100 väntande vänförfrågningar, ett fel som är rättat. |
| Fel eller gammal kod | "That code is wrong or has expired. Type it again from the newest email, or press "Send a new code"." | Inget automatiskt försök. Fältet för e-post och koden finns kvar. |

Det som inte ändrats: e-postadressen ligger kvar i alla formulär efter fel, och texterna för volym är **exakt desamma** oavsett om adressen har ett
konto. "There is no Orqestra account for …" vid inloggning med kod är oförändrad, så ingen ny uppgift om konton avslöjas
(`docs/auth-sakerhet.md` ändras inte).

Det automatiska försöket görs bara efter ett avslag för volym. Då har inget brev skickats och ingen kod kontrollerats, så ett nytt försök
kan inte ge dubbla brev.

## Gränser, och hur säkra uppgifterna är

| Gräns | Värde | Källa | Status |
|---|---|---|---|
| Brev per timme i hela projektet, egen SMTP | 30 (kan höjas under Authentication → Rate Limits) | [Supabase, Production checklist](https://supabase.com/docs/guides/deployment/going-into-prod) | Rapporterat i Supabases dokumentation 19 dec. Inte läst i Commercial. |
| Brev per timme, inbyggd e-post | "några få"; siffran står som en variabel i dokumentationen | samma | **Okänd siffra.** Simuleringen använder 2 som antagande. |
| Samma adress får ett nytt brev efter | 60 s | samma | Rapporterat. |
| Kodkontroller (`/verify`) per IP | 360 i timmen, skur 30 | samma | Rapporterat. |
| Brev med kod (`/otp`) per timme | 360 | samma | Rapporterat. |
| Webbserverns gräns, inloggning/registrering/kod | 20 i minuten per adress, nu inställbar med `ORQESTRA_WEB_AUTH_PER_MINUTE` | `apps/web/server.mjs` | Läst i koden. |
| Webbserverns gräns, nya konton | 5 i timmen per adress, `ORQESTRA_WEB_SIGNUPS_PER_HOUR` | `apps/web/server.mjs` | Läst i koden. |

Skrivbordsappen går direkt mot Supabase och berörs inte av webbserverns gränser, bara av Supabases.

## Vad som är provat

**Provat (lokalt i denna session, Node 24.22.3):** `tools/classroom-sim` kör den riktiga `TeamsService` för 30 elever mot den lokala
låtsasservern (`FakeSupabase`) med gränserna ovan framför. Den har ingen nätverkskod och rör inte dev eller Commercial.

```bash
CLASSROOM_REPORT=1 npx vitest run tools/classroom-sim --silent=false   # CLASSROOM_STUDENTS=60 ändrar antalet
```

Körning av commit `d4f50f4` (virtuell tid, ungefär en sekund):

| Läge | Inloggade | Resultat |
|---|---|---|
| Egen SMTP, Supabases standard (30 brev i timmen) | 30 av 30 | Inga försök om. Det är **exakt** gränsen: ett extra brev, till exempel "Send a new code", tippar över. |
| Inbyggd e-post (2 i timmen, antagande) | 2 av 30 | 84 automatiska försök, sedan får 28 "still busy". Texterna är begripliga, men ingen kommer in. |
| Webbserverns gränser som de är (20/min, 5 konton/timme) | 5 av 30 | 25 stoppas med "another network", och förstås inte försöks om. |
| Webbservern höjd (300/min, 100 konton/timme) och 100 brev/timme | 30 av 30 | Inga försök om. |

Testerna är `tools/classroom-sim/classroom-sim.test.mjs` och `apps/desktop/src/main/teams/account-busy.test.ts`; de körs av `npm test`.
**Ingen CI-körning att länka ännu:** grenen pushades efter provet och ingen pull request är öppnad, så CI har inte körts på den. `npm run check` på Node 24 gav grönt för lint och typkontroll
och för alla tester utom ett, `access/access.test.ts › stops a running check when access is revoked` (tidsgräns). Det testet
misslyckas likadant på `main` utan mina ändringar i denna sandlåda, så det beror inte på detta arbete, men det är inte undersökt.

**Inte provat:** formuläret i en riktig webbläsare eller i skrivbordsappen (bara logiken, `retryPlan`, är enhetstestad; React-delen är läst, inte körd).
Ingen riktig Supabase, ingen riktig e-post, inget riktigt nätverk med 30 personer. Hur Supabase beter sig när en registrering avvisas
mitt i (är kontot skapat?) är **antaget**: appen försöker om samma registrering, vilket ska fungera i båda fallen, men det är inte verifierat.

## Checklista för Philip

Inget av detta är gjort. Allt som kostar pengar eller ändrar ett projekt kräver ditt beslut.

Dagar före:

- [ ] Besluta e-posttjänst (jämförelsen nedan). Rekommendation: behåll Resend, med betalplan under eventet om gratisgränsen 100 brev om dagen inte räcker.
- [ ] Köp eller bekräfta domänen och lägg in DNS-posterna (SPF, DKIM, DMARC) enligt nedan. Vänta tills tjänsten visar **Verified**.
- [ ] Lägg in SMTP i Supabase Commercial enligt `docs/epost.md` steg 5–6. Nyckeln klistras in direkt i Supabase, aldrig i chatten, git eller en fil.
- [ ] Authentication → Rate Limits: *Rate limit for sending emails* till minst dubbla klassen (till exempel 100 i timmen under eventet). Standard med egen SMTP är 30, och 30 elever
      använder alla 30 på första försöket.
- [ ] Låt "Minimum interval per user" stå på 60 s och "Email OTP expiration" på 3600.
- [ ] Webbservern: sätt `ORQESTRA_WEB_AUTH_PER_MINUTE=300` och `ORQESTRA_WEB_SIGNUPS_PER_HOUR=100` för eventet och starta om. Sätt tillbaka dem efteråt (standard 20 och 5).
      Skydden mot massregistrering finns annars bara kvar som Supabases egna gränser, och dagstaket i `docs/beta-skydd.md`.
- [ ] Kontrollera `private.blocked_email_domains`: skolans domän får inte vara spärrad, och dagstaket `free_claims_per_day` (testvärde 200) räcker.
- [ ] Godkänn att grenen går till PR, granskas och driftsätts via arbetsflödena (inte för hand).

Dagen före, med 3–5 riktiga adresser från skolans domän och några från Gmail:

- [ ] Registrera, ta emot koden (kommer den inom en minut, inte i skräpposten?), logga in.
- [ ] Kontrollera Resend → Emails och Supabase → Authentication → Logs.

Under eventet:

- [ ] Be eleverna registrera sig med några sekunders mellanrum, inte allihop på en gång, och inte trycka "Send a new code" i onödan (varje brev räknas).
- [ ] Ha Google-inloggning som reserv om den är på: den skickar inget brev.
- [ ] Titta på Authentication → Logs efter `over_email_send_rate_limit` och `over_request_rate_limit`.

Efteråt: sätt tillbaka gränserna, ta bort eventuella testkonton, och skriv in här vad som faktiskt hände.

## E-posttjänst: förslag på kortlista (inget köpt, inga konton skapade)

Priser och gränser nedan kommer från sökningar 19 dec 2026 i tjänsternas egna sidor och sammanställningar från tredje part, som delvis
motsäger varandra. **Kontrollera varje pris på leverantörens prissida innan något köps.** Alla belopp är i USD, exklusive moms.

| | Resend | Brevo | Postmark |
|---|---|---|---|
| Gratis | 0 USD, 3 000 brev/månad men högst 100 om dagen | 0 USD, 300 brev/dag | 100 brev/månad (ingen överskridning) |
| Första betalnivå | Pro 20 USD/månad för 50 000 brev, inget dagstak; överskott cirka 0,90 USD per 1 000 | Starter från cirka 9 USD/månad (omfattning oklar i källorna) | cirka 15 USD/månad för 10 000 brev |
| Vad som återkommer | Månadsavgiften tills du säger upp | Månadsavgiften | Månadsavgiften; ingen nivå mellan 100 och 10 000 |
| 30 elever på en dag (cirka 30–60 brev) | Ryms i gratisnivån om inget annat skickas samma dag | Ryms | **Ryms inte** i gratisnivån över en månad |
| Passar | Redan vald (`docs/epost.md`), EU-region (Irland) | Billigast om gratisnivån räcker, SMTP-relä (uppgift om vilken nivå som ingår är inte verifierad) | Bäst rykte för leverans, dyrast för vårt behov |

**Min rekommendation (förslag):** stanna på Resend. Gratisnivån räcker för en klass om inget annat skickas samma dag. Pro (20 USD) är en försäkring
för dagar då fler registrerar sig. Det är samma tjänst, så inget byts i appen.

### Inställningar i Supabase (Authentication → Emails → SMTP Settings → Enable custom SMTP)

| Fält | Resend (från `docs/epost.md`) | Brevo (ej verifierat, kontrollera leverantörens dokumentation) | Postmark (ej verifierat) |
|---|---|---|---|
| Sender email | `no-reply@mail.orqestra.se` | samma | samma |
| Host | `smtp.resend.com` | `smtp-relay.brevo.com` | `smtp.postmarkapp.com` |
| Port | 465 | 587 | 587 |
| Username | `resend` | kontots SMTP-inloggning | Server-token |
| Password | API-nyckel, behörighet *Sending access*, bara domänen | SMTP-nyckel | samma Server-token |

Mallarna (`supabase/templates/`) måste visa `{{ .Token }}`, eftersom appen loggar in med en kod.

### DNS-poster (underdomän `mail.orqestra.se`)

Exakta värden skapas av tjänsten när du lägger till domänen och ska kopieras därifrån. Det här är vilka *typer* som behövs:

| Post | Typ och namn (form) | Varför |
|---|---|---|
| SPF | `TXT` på avsändardomänen (eller på tjänstens `send`-underdomän), värde som börjar `v=spf1 include:<tjänstens värd> ~all` | Säger vilka servrar som får skicka. Resend lägger den på `send.mail.orqestra.se` tillsammans med en `MX`-post. |
| DKIM | `TXT` (Resend: `resend._domainkey.mail…`) eller `CNAME` (Brevo, Postmark) med en publik nyckel | Signerar breven. Utan den hamnar koderna i skräpposten. |
| DMARC | `TXT` på `_dmarc.mail.orqestra.se`, till exempel `v=DMARC1; p=none; rua=mailto:<adress du läser>` | Börja med `p=none` och läs rapporterna; skärp till `quarantine` när allt är rent. Adressen väljer Philip. |

## Öppet

- Vilken siffra Commercial har för inbyggd e-post och om någon redan ändrat Rate Limits är inte läst (Claude rör inte projektet).
- Om fler än en elev får samma felmeddelande bör man se i Authentication → Logs om det är brevgränsen eller kodgränsen som slår först.
