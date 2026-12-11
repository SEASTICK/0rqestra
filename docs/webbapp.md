# Webbappen

Webbappen är Orqestra i webbläsaren. Den använder samma gränssnitt och samma logik som skrivbordsappen, inte en
förenklad kopia. När skrivbordsappen får en ny funktion får webbappen den också, utan att någon kod skrivs två gånger.

## Så fungerar det

Skrivbordsappen består av två delar som pratar över IPC:

- huvudprocessen (Node): konton, chatten, routing, Orqestra AI, Teams och projekt;
- fönstret (gränssnittet) med `window.orqestra` från preload-skriptet.

Webbappen kör båda delarna i samma sida:

| Del | Fil |
|---|---|
| Gränssnittet, samma `app.js` som skrivbordsappen | byggs av `apps/desktop/scripts/build-ui.mjs` |
| Huvudprocessen, samma tjänster och IPC-kanaler som `main.ts` | `apps/web/src/web-main.ts` |
| IPC mellan delarna och Electrons tjänster i webbläsaren | `apps/web/src/shims/electron.ts` |
| Node i webbläsaren: filer, sökvägar, Buffer, hashning | `apps/web/src/shims/` |
| Servern: sidan och vidarebefordran till Supabase | `apps/web/server.mjs` |

Filer som huvudprocessen sparar (inställningar, chattar, routingutfall) hamnar i ett virtuellt filsystem i webbläsarens
`localStorage`. Inget når besökarens riktiga disk.

Supabase Edge Functions svarar inte på webbläsarens kontroller för anrop mellan domäner (CORS). Därför anropar sidan
sin egen server under `/supabase/`, och servern skickar vidare till det enda Supabase-projekt som den är inställd på.
Servern lägger inte till några egna nycklar och sparar ingenting. Den skickar bara vidare de rubriker som ett anrop till
Supabase behöver.

## Köra lokalt

```bash
npm run build:web -w @0rqestra/web
```

```bash
ORQESTRA_SUPABASE_URL=https://pcvfhmoedimxzpvsybkh.supabase.co ORQESTRA_SUPABASE_PUBLISHABLE_KEY=sb_publishable_... npm run serve -w @0rqestra/web
```

Öppna sedan `http://localhost:8787` (hemsidan) eller `http://localhost:8787/app/` (appen). Webbappen vägrar Dev-projektet, precis som kundappen.

För felsökning loggar `ORQESTRA_WEB_LOG=1` varje vidarebefordrat anrop (metod, sökväg, status och tid, aldrig innehåll).
`localStorage.setItem("orqestra.debug-ipc", "1")` i sidan loggar IPC-kanalerna.

## Vad som fungerar och vad som inte gör det

Provat i Chromium mot Commercial med testkontot:

- Inloggningssidan visas som i kundappen.
- Ett inloggat konto ser projekten, chattlistan, trädet med AI-bolagen och sitt konto.
- En fråga i Auto gick till Orqestra AI. Routern valde Llama 3.3 70B, och svaret strömmade in och visades med KaTeX.

Bara på skrivbordet. Kanalerna finns inte i webbappen, och gränssnittet får beskedet att funktionen kräver
skrivbordsappen:

- att köra kommandon (Tool Engine kräver en sandlåda, och webben har ingen);
- lokala mappar och åtkomst till datorn;
- förhandsvisning av produkter;
- prenumerationsverktyg som körs lokalt (Claude Code, Codex);
- uppdateringar.

Inte klart ännu:

- **Synk.** Chattar och projekt sparas i webbläsaren, inte på kontot. Synk mellan webben och skrivbordet kräver nya
  tabeller i Supabase och därmed en migrering som Philip ska godkänna (WEB-0, avsnitt 3).
- **Inloggningskoden.** Inloggning kräver lösenord och sedan en kod via e-post, som i appen. Testet ovan lade in en
  session direkt, som e2e-testerna gör, eftersom koden går till en e-postadress som testet inte kan läsa.
- **Sessionen.** Sessionen sparas i webbläsarens lagring för sidan, som i de flesta webbappar. Skrivbordsappen krypterar
  den med operativsystemets nyckelring. Det finns ingen sådan nyckelring i en webbläsare.
- **Bedömningen av osäkra meddelanden.** Bedömningen av osäkra meddelanden (den billiga modellen) tog över sex sekunder och
  avbröts vid testet. Chatten gick vidare utan den. Det är inte utrett om felet är specifikt för webben.
- **Driftsättning.** Det finns ingen publik adress. Var webbappen ska ligga är ett beslut för Philip.
- `rpc/shared_orchestration_view` svarar 404 på Commercial. Funktionen verkar saknas där. Det är inte kontrollerat om
  skrivbordsappen får samma svar.
