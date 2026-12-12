# Säkerhetsgranskning av webbappen (11 dec 2026)

Granskad: `apps/web` (byggd sida, `server.mjs`, shims) mot Commercial. Ändringar från granskningen ingår i
samma PR.

| Punkt | Resultat |
|---|---|
| **Nycklar och hemligheter i webbläsarens JS** | Inga. `dist/` söktes efter mönster för Supabase-hemliga nycklar, `service_role`, Anthropic, OpenAI, Stripe (`sk_`, `whsec_`), Google och GitHub. Enda träffen är spärren som *vägrar* en hemlig nyckel. Sidan får bara projektets URL och den publika nyckeln via `/config.js`. |
| **Kostnadskontroll, behörigheter, abonnemang** | Görs på servern. Gatewayen (`functions/v1/ai-gateway`) svarar 401 `not_signed_in` utan inloggning (provat). Saldo, tak, planer och budgetar kontrolleras i gatewayen och i databasen, inte i klienten. Projektroller kontrolleras i RLS och RPC:er, och synken läser bara `auth.uid()`. |
| **Missbruk av proxyn** | Proxyn går bara till det konfigurerade projektet och lägger inte till egna nycklar. **Nytt:** bara de sökvägar appen använder vidarebefordras (`auth/v1` för inloggning, `rest/v1`, `functions/v1`, `storage/v1/object`). `auth/v1/admin`, `pg`, `graphql`, `..` och kodade snedstreck nekas. **Nytt:** högst 20 inloggnings-, registrerings- och e-postanrop per minut och besökare. Bakom en proxy ser Supabase alla som samma adress, så annars kan en besökare förbruka gränsen för alla. Felsvar visar inte längre interna felmeddelanden. |
| **XSS** | CSP: `script-src 'self'`, inga inline-skript, `object-src 'none'`, `frame-ancestors 'none'`, `base-uri 'none'`. Markdown och diagram renderas genom DOMPurify, samma som i skrivbordsappen. **Nytt:** HSTS, `Permissions-Policy` och `nosniff` även på proxysvar. |
| **Sessionsstöld** | **Nytt (beta):** refresh-token ligger i en `HttpOnly`-cookie som skript på sidan inte kan läsa (`SameSite=Strict`, `Secure` bakom HTTPS, bara till `/supabase/auth/v1/`). Sidan får bara åtkomsttoken, som gäller en timme, och inget token sparas i webbläsarens lagring. CSP:n och att inga tredjepartsskript laddas skyddar resten. Om cookien hör till ett annat konto avslutas sessionen. Se `docs/beta-skydd.md`. |
| **Isolering mellan konton på samma dator** | **Nytt** (`account-workspace.mjs`): projekten tillhör ett konto. Ett annat konto får sina egna, och i webbläsaren läggs projekten åt sidan vid utloggning. Synkens lokala läge sparas per konto. Kvar: profilnamn, bild, tema och agentbibliotek är per enhet. Projekten som läggs åt sidan finns kvar i webbläsarens lagring, så på en delad dator bör man rensa webbplatsdata. |
| **Registrering och e-postverifiering** | Commercial: registrering öppen, `mailer_autoconfirm: false` (e-post måste bekräftas), endast e-post som inloggningssätt (läst från `/auth/v1/settings`). **Inte provat med riktig e-post.** Supabases inbyggda e-post skickar bara till medlemmar i Supabase-organisationen och har en låg gräns per timme. För riktiga användare behövs en egen SMTP-tjänst (till exempel Resend eller Postmark, gratisnivå finns), vilket kräver Philips beslut. |

Inte granskat: Supabase-projektets egna inställningar i instrumentpanelen (lösenordsregler, CAPTCHA,
gränser för e-post). De kan bara läsas där.
