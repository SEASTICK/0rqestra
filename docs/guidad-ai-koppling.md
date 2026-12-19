# Guidad AI-koppling (del A)

Senast uppdaterad 19 december 2026. Gäller utvecklingsappen (Dev), sidan **AI accounts**. Förslag tills PR:en är granskad.

Målet: någon som aldrig använt Claude Code eller Codex ska se vad som är nästa steg, och bara ett steg i taget.

## Vad användaren såg före ändringen

"Provat" betyder körd med testerna och låtsasadaptern (`FakeAdapter` i `accounts-service.test.ts`, samma mönster som `packages/provider-fake`). "Läst" betyder bara läst i koden.

| Läge | Vad som visades | Status |
|---|---|---|
| Inget installerat | Fyra numrerade steg (konto, installera, logga in, testa) och en stor huvudknapp "Install". Raden under: "…installs it with Anthropic's official installer". Länken "Install it yourself" visade ett kommando. | Provat (tillstånd `missing`, huvudåtgärd), läst (utseendet) |
| Installerat, inte inloggat | Huvudknapp "Sign in". Undertiteln visade "Claude Code · version … · on PATH". Misslyckad installation: "Choose Open in terminal…", "exit code", "execution policy". | Provat (tillstånd), läst (texterna) |
| Inloggad | Plakat "Connected" först efter ett lyckat test, annars "Press Test to check that it answers". | Provat |
| Inloggad men slut på användning | Testet misslyckas, kortet blev "Not working" med den **råa** texten från verktyget ("The test did not work: 5-hour limit reached"). Ingen förklaring och ingen tid. | Provat (tillstånd `failed`, orsak `usage_limit`) |
| Inloggningen har gått ut | Testet såg att inloggningen var borta och **raderade** felet: kortet sa bara "Not signed in" utan att säga att den gått ut. Om verktyget fortfarande sa "inloggad" men företaget vägrade (utgången session, texten "OAuth session expired") räknades det som ett vanligt leverantörsfel. | Provat (båda) |
| Plan/avgift | Ingen mening om att användningen räknas mot personens egen plan. | Läst |

I chatten gällde redan "Connect an AI to start" och, vid avslag i ett svar, `asSignInProblem` (`auth-failure.ts`). Inget av det ändrades.

## Vad som ändrats

- **Tre steg** i stället för fyra: **Install, Sign in, Test connection** (`ai-plans.mjs`, `setupSteps`). Varje steg har ett läge (klart, nu, problem, kommer), en enkel mening och, bara för steget som gäller nu, en knapp. Kontot och planen som behövs ligger i en egen ruta ovanför (`planInfo`), med länkar.
- **"Test connection"** skickar ett litet meddelande (`TEST_PROMPT`) och visar svaret vid lyckat test.
- **Fel på vanlig engelska** (`explainFailure`): utgången inloggning ("Sign in again"), slut på användning ("resets after a while"), tidsgräns, fel prenumerationstyp, saknat verktyg, annat. Verktygets egen text finns kvar, men bara under "Technical details".
- **Utgången inloggning känns igen** även när verktyget kallar det ett leverantörsfel, och felet ligger kvar på kortet (`accounts-service.ts`).
- **Plan:** "Orqestra uses your own … account. What it does counts against your … plan and its usage limits … Orqestra adds no charge." (`planNotice`).
- **Ord som CLI och PATH** är borta ur det som visas ("found on this computer", "Antigravity", "Install in a window").

## Provat och inte provat

- Provat: enhetstester för stegen i varje läge (`ai-plans.test.mjs`), felförklaringarna och att de saknar tekniska ord (`account-setup.test.mjs`), och tjänsten med låtsasadapter för inget installerat, installerat, inloggat, testat, slut på användning, utgången inloggning och ett vanligt fel (`accounts-service.test.ts`).
- **Inte provat:** hur sidan ser ut i appen (React-delen är läst, inte körd i ett fönster), riktiga Claude Code och Codex, och vilka exakta texter de skriver vid utgången inloggning eller slut på användning. Igenkänningen av utgången inloggning bygger på samma mönster som redan användes i chatten (`auth-failure.ts`).
