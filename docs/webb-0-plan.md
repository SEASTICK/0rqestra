# WEB-0: samordnad plan för webben, kontona och den kommersiella lanseringen

Status: plan, 2026-12-11. Ingen kod i denna PR. Den bygger vidare på [plan-ai-arbetsmiljo.md](plan-ai-arbetsmiljo.md)
(avsnitt 3.4 och 3.7) och [langa-uppgifter.md](langa-uppgifter.md). Den ersätter inget av dem, utan anger ordningen för
fyra beställningar från Philip som rör samma delar:

- **Persistent Intelligence (PI-1 till PI-6):** körjournal, budgetar, kontext och projektminne.
- **Web Platform & Commercial Launch (WEB-1 till WEB-8).**
- **Intelligence Analytics & Product Quality (QA).**
- **Accounts, Onboarding & Customer Experience.** Detta är inget eget system. Det fördelas på WEB-stegen nedan.

Philips ramar gäller hela planen:

- ingen riktig betalning, ingen ny betald tjänst och ingen produktionsändring utan hans godkännande;
- ingen officiell release;
- Dev-databasen rörs aldrig;
- prioritetsordningen är Fable, mätbänken, körjournalen, projektminnet och sedan webben.

## 1. Inventering: vad som finns och kan återanvändas

| Del | Finns i dag | Återanvänds till |
|---|---|---|
| Gränssnitt | React i `apps/desktop/src/ui` (cirka 60 komponenter), stilar enligt `app-design`. Allt mot huvudprocessen går via `window.orqestra` (preload, cirka 400 rader): `teams`, `chat`, `team`, `access`, `workspace` med flera. | Webbappen: samma komponenter. En webbversion av `window.orqestra` ersätter preloaden (avsnitt 2). |
| Chattlogik | `chat-service.ts`, `intelligent-routing.ts`, `orqestra-ai/orqestra-ai.ts` och `chat-ensemble.ts` är TypeScript utan Electron-beroenden, utom IPC-lagret. | Webbchatten kör samma kod i webbläsaren mot gatewayen. |
| Konton | Supabase Auth i Commercial: e-post och lösenord, kod via e-post (`/auth/v1/otp`, `/auth/v1/verify`), återställning (`recovery`). Profiler, vänner, avatarer. | Samma konto på webben, desktop och mobil. |
| AI-gateway | `supabase/functions/ai-gateway`: modellista, priser, reservation, avräkning, tak per person, projekt, körning och tjänst, webbsökning (`search.ts`). | Oförändrad för webben. Webbläsaren anropar den med användarens inloggning, precis som appen. |
| Fakturering | `billing_plans` (free, pro, team, testvärden), `billing_accounts` (saldo, egen budget, `payments_mode` test/live), `gateway_set_plan`, `ai_usage`, `gateway_spend`, `gateway_limits`. | Stripe-kopplingen skriver hit. Ingen ny saldomodell. |
| Projekt och delning | `teams_*`, `project_*`, `workspace_*`, `shared_*` (RLS på allt). Live-servern (`apps/live-server`, DigitalOcean) för realtid. | Synkade projekt på webben. |
| Chattar | Ligger lokalt i `ORQESTRA_HOME`. Delade projektchattar finns i Supabase (`team_chat`). | Saknas: synkade privata chattar (WEB-5). |
| Agenter och verktyg | Tool Engine i huvudprocessen (filer, terminal, sandlåda, GitHub). Behöver datorn. | Stannar på desktop i första webbversionen. På webben förklaras de i sammanhanget ("finns i desktopappen"). |
| Mätning | Mätbänken (`docs/matbank.md`), routingstatistik, `ai_usage`. | QA och adminpanelens nyckeltal. |
| Repon | `SEASTICK/0rqestra` (allt ovan), `0rqestra-realeases` (släpp), `SEASTICK/Orqestra` (privat, troligen hemsidan, **ej inventerat ännu**), `Trader_go` (designreferens). | Hemsidan: först inventering av `Orqestra`. |

Det som saknas helt:

- Stripe;
- en webbklient och hosting för den;
- synkade privata chattar;
- Google- och Microsoft-inloggning, tvåfaktor, kontoradering och export;
- adminroller och adminlogg;
- en startkreditpolicy;
- ett skydd mot massregistrering som är mer än Supabase standard;
- en datapolicy som lagras på servern.

## 2. Arkitektur: en produkt, två (sedan tre) klienter

```
            ┌───────────── React-UI (samma komponenter) ─────────────┐
            │                                                         │
   desktop: window.orqestra = preload → huvudprocessen (lokalt: filer, terminal, CLI:er, Tool Engine)
   webb:    window.orqestra = web-bridge → Supabase (Auth, RLS-tabeller, Realtime) + Edge Functions
            │                                                         │
            └──────── gemensam kärna: packages/core (TS, ingen Electron, ingen DOM) ────────┘
                         chat-service, routing, orqestra-ai-klient, PI-journal (gränssnitt), kontrakt
```

- **En kärna.** Routern, chattjänsten, Orqestra AI-klienten och kontrakten flyttas stegvis från
  `apps/desktop/src/main` till `packages/core`. Skälet är att den kod de består av redan är fri från Electron.
  Desktop importerar dem därifrån, så ingen logik dupliceras. Flytten sker en modul i taget, med testerna kvar.
- **En brygga per plattform.** Webben får en egen `window.orqestra` med samma form, `apps/web/src/bridge.ts`.
  - Funktioner som bara finns lokalt ger svaret `{ unavailable: "desktop" }`. Gränssnittet visar då en rad om att
    funktionen finns i desktopappen.
  - Komponenterna vet aldrig vilken plattform de körs på, utom genom den förmågan.
- **Servern bestämmer.** Saldo, plan, krediter, roller, datapolicy och flaggor finns bara i databasen och i Edge
  Functions. Klienten kan läsa dem men aldrig ändra dem (RLS och `security definer`-funktioner, som för saldot i dag).
- **Molnberedd PI.** Körjournalen och projektminnet byggs bakom ett lagringsgränssnitt: lokala filer på desktop först,
  sedan Supabase-tabeller med samma schema. Agentkörningar i molnet (fas 4 i den stora planen) byggs inte nu.
- **Mobil:** webbappen som PWA först. Den kräver inget eget system.

## 3. Konton, inloggning och onboarding

Allt bygger på Supabase Auth i Commercial.

| Funktion | Hur | Behöver Philip |
|---|---|---|
| E-post och lösenord | Finns. | – |
| Verifiering av e-post | Supabase "Confirm email" med kod (finns för nya konton). Startkrediter först efter verifiering. | Slå på i Commercial vid lansering. |
| Återställning av lösenord | Finns (`recovery`-kod). Webben får samma flöde. | – |
| Google-inloggning | Supabase OAuth. Desktop använder PKCE med en loopback- eller djuplänk-redirect. | Ett OAuth-klient-id i Google Cloud (gratis) och redirect-URL:er i Supabase. |
| Microsoft-inloggning | Supabase `azure`-leverantören (Entra ID, "common"). | En appregistrering i Azure (gratis). |
| Aktiva sessioner | Lista och logga ut andra sessioner. Supabase saknar en sessionslista för klienten, så en Edge Function `account` läser `auth.sessions` med servicerollen, bara för den egna användaren. | – |
| Tvåfaktor | Supabase MFA (TOTP). Krävs för adminroller. | – |
| Export av data | `account`-funktionen samlar användarens egna rader (profil, projekt hen äger, chattar, användning, fakturor) i en JSON-fil. Inga andras data. | – |
| Radering | Säg upp i Stripe först, sedan `auth.admin.deleteUser`. `on delete cascade` finns redan på `billing_accounts`. Delade projekt lämnas över eller tas bort enligt befintlig ägaröverlåtelse. Fakturaunderlag sparas enligt bokföringslagen (7 år) utan personinnehåll utöver det lagen kräver. | Juridisk bekräftelse av lagringstiden. |

**Onboarding.** Användaren registrerar sig, verifierar e-posten och hamnar direkt i en tom chatt med Auto valt:

- inget betalkort, inga modell- eller nyckelval och ingen guide;
- en rad visar de återstående startkrediterna;
- behörigheter (filer, GitHub, webbsökning) frågas i sammanhanget med de kort som redan finns.

**Startkrediter.** Policyn ligger i en ny rad i `gateway_limits` eller i en egen `signup_policy`, så att den kan ändras
utan kod:

- belopp, giltighetstid och ett dagstak för alla nya konton tillsammans;
- en tilldelning per verifierat konto, i en kreditliggare (avsnitt 4) med en unik nyckel `starter:<user_id>`.

**Skydd mot missbruk:**

1. CAPTCHA vid registrering. Supabase stöder Cloudflare Turnstile, som är gratis men kräver ett konto.
2. Supabase hastighetsgränser för registrering och e-post.
3. En spärrlista för engångsdomäner.
4. Normaliserad e-post (punkter och `+` i Gmail) för en tilldelning per person.
5. Inga startkrediter före verifiering.
6. Befintliga tak: `free_cap_micros` för alla gratiskonton tillsammans, samt anrop per minut och samtidiga anrop per plan.
7. Inbjudningskoder under den privata betan.

Fingeravtryck av enheter används inte, av integritetsskäl.

## 4. Abonnemang, krediter och Stripe (testläge)

**Planer.** Free, Pro, Max och Business:

- priserna sätts i Stripe och speglas i `billing_plans`, vars kontroll i dag bara tillåter free, pro och team, så en
  migrering behövs;
- varje plan har månadskrediter, anrop per minut och samtidiga anrop;
- priser och krediter går att ändra utan kod.

**Kreditliggare.** En ny tabell `credit_ledger` med kolumnerna `id`, `user_id`, `kind`, `micros`, `source`,
`source_id unique` och `created_at`.

- Varje påfyllning ger en rad: månadens plankrediter, startkrediter, köpta krediter, återbetalning från admin och
  korrigering.
- `source_id` är Stripe-händelsens eller fakturans id, så samma händelse kan aldrig ge krediter två gånger.
- `billing_accounts.balance_micros` förblir det som gatewayen reserverar mot och uppdateras i samma transaktion.

**Flöden:**

- Checkout för abonnemang och för extra krediter (engångsköp).
- Customer Portal för byte av plan, kort, uppsägning och fakturor.
- Månads- och årspris.

**Stripe-händelser:**

| Händelse | Åtgärd |
|---|---|
| `checkout.session.completed` | Kunden kopplas till kontot via `client_reference_id`, som servern satte. |
| `customer.subscription.created`, `.updated` och `.deleted` | `gateway_set_plan`. Uppgradering ger skillnaden direkt. Nedgradering gäller från nästa period. |
| `invoice.paid` | Månadens krediter, en gång per faktura. |
| `invoice.payment_failed` | Pro behålls under Stripes omförsöksperiod, sedan Free. Användaren meddelas. |
| `charge.refunded` | Kreditavdrag, aldrig under noll. |

**Säkerhet:**

- Webhooken verifierar signaturen. Händelser som kommer sent eller i fel ordning hanteras genom att aktuell
  status alltid läses från Stripe-objektet, aldrig bara från händelsen.
- Idempotens med `source_id`.
- Bekräftelsesidan ger aldrig krediter.
- Klienten skickar bara "vill köpa X". Servern skapar Checkout med pris-id från sin egen lista.
- Kopplingen mellan kund och konto finns bara på servern (`billing_customers`, utan klientskrivning).
- Test och produktion hålls isär med `payments_mode` per konto och separata nycklar. Live-nycklar finns inte förrän
  Philip godkänner.
- Kostnadsspärrarna i gatewayen är oförändrade. Ett abonnemang ger aldrig obegränsad AI-användning, bara ett större
  månadssaldo plus användarens egen budget.

**Moms och konsumentköp.** Detta ska utredas före live och inte byggas nu:

- Stripe Tax (0,5 % per transaktion i live, gratis i testläge) eller egen momshantering;
- EU:s OSS-regler för digitala tjänster;
- ångerrätten (14 dagar) och undantaget för digitala tjänster som har påbörjats med samtycke;
- tydlig uppsägning, enligt EU:s regler för uppsägning med ett klick.

Resultatet blir ett eget dokument som Philip eller en jurist granskar.

**Så verifieras Stripe utan riktiga pengar:**

- i CI med `stripe-mock` (Stripes officiella mock, ingen nyckel);
- manuellt med Philips testnyckel mot Stripes testläge, med testkort och Test Clocks för förnyelse, misslyckad
  betalning och uppsägning.

Webhooken kan provas lokalt utan publik adress. Handläggaren tar emot händelse-id:t och hämtar händelsen från Stripes
Events API med testnyckeln. Det är lika säkert som signaturen, och samma kod används av den riktiga webhooken.

### Vad jag behöver från Philip för Stripe (testläge)

1. **Ett Stripe-konto** med testläge (Sandbox). Inga riktiga betalningar aktiveras.
2. **En begränsad nyckel** (`rk_test_…`), inte den hemliga huvudnyckeln. Behörigheter:
   - Write: Customers, Checkout Sessions, Customer portal, Subscriptions, Products, Prices, Refunds (bara för
     adminåterbetalning i test) och Test clocks.
   - Read: Invoices, Charges, PaymentIntents och Events.
   - Allt annat: None.
3. **Så lagras nyckeln:**
   - För mitt arbete i denna miljö: jag ber om den via det säkra nyckelformuläret för `api.stripe.com`. Den skickas
     aldrig i chatten, och proxyn lägger på den i anropen utan att jag ser värdet.
   - För Commercial i testläge, när Philip godkänner det, kör Philip själv:
     `supabase secrets set STRIPE_SECRET_KEY=<rk_test_…> --project-ref <verifierad-commercial-ref>`.
   - Inget av detta hamnar i Git eller i klienten.
4. **Senare, när webhooken driftsätts i testläge:**
   - Philip skapar en endpoint i Stripe som pekar på `https://<commercial-ref>.supabase.co/functions/v1/billing`,
     med de sex händelserna i tabellen ovan;
   - han sätter `STRIPE_WEBHOOK_SECRET` på samma sätt.
5. **Produkter och priser** skapar jag med ett skript och testnyckeln. Testpriserna kommer från en
   konfigurationsfil i repot, så att Philip kan granska dem.

## 5. Inställningar (samma på webben och desktop)

Inställningarna bygger vidare på dagens Settings (`Shell.jsx` och `ai-settings.mjs`) och samma komponenter. Inga nya
mönster införs.

| Sektion | Innehåll | Lagras |
|---|---|---|
| Account | namn, e-post, lösenord, Google och Microsoft, tvåfaktor, sessioner, export, radering | Supabase Auth och `account`-funktionen |
| Subscription | plan, nästa betalning, byt eller säg upp (Customer Portal), fakturor | Stripe och `billing_*` |
| Usage | saldo, förbrukning per dag, modell och projekt (finns som AI & Billing) | `ai_usage` |
| AI | Auto eller manuellt, modellval, egen budget (finns) | lokalt plus `billing_accounts.budget_micros` |
| Integrations | GitHub, kopplingar | lokalt (desktop) och senare i molnet |
| Permissions | behörighetskort som har sparats (finns centralt) | lokalt |
| Memory | projektminnet: granska, ändra och radera (PI-4) | PI-lagret |
| Privacy | datapolicy (se nedan), export och radering | servern |
| Notifications | e-post om betalning, saldo och delning | servern |
| Appearance | tema och textstorlek | lokalt |

**Datapolicy på servern.** Kravet "inga modeller med obligatorisk lagring" (Fable) skickas i dag av appen och gäller
per installation. Planen ser ut så här:

1. En kolumn `data_policy` (`standard` eller `no_retention`) på kontot och på organisationen (Business), som bara kan
   ändras av ägaren via en `security definer`-funktion.
2. `gateway_reserve` returnerar den gällande policyn, alltså den strängaste av användarens och organisationens. Gatewayen
   vägrar modeller med `retention_days` innan något reserveras eller skickas, oavsett vad klienten skickar.
3. Klientens fält finns kvar men kan bara göra regeln strängare, aldrig mildare.

Detta kräver en migrering i Commercial, så den väntar på Philips godkännande. Koden och testerna kan skrivas före.

## 6. Administration

- **Roller.** En tabell `admin_roles` med rollerna `support`, `billing` och `admin`. Tvåfaktor krävs. Rollerna tilldelas
  bara av `admin` och aldrig av klienten.
- **Adminlogg.** `admin_audit_log` sparar vem, vad, mål, varför och tid. Loggen går bara att lägga till i: inga
  ändringar och inga raderingar, och den skrivs i samma transaktion som åtgärden.
- **Funktion.** En Edge Function `admin` som kontrollerar rollen per åtgärd:
  - användarkonton: sök på e-post eller id, visa plan, saldo och status;
  - betatestare och inbjudningskoder;
  - abonnemang, med läsning från Stripe och länk till Stripe;
  - krediter: tilldela eller korrigera via liggaren;
  - supportärenden: en enkel tabell kopplad till kontot;
  - missbruk: flaggor från gatewayen, som många nekade anrop eller ovanlig takt;
  - spärrar: ett konto kan spärras, och då vägrar gatewayen;
  - feature flags: en tabell med regler per konto, plan och procent;
  - återbetalning: via Stripe, med kreditavdrag i liggaren.
- **Nyckeltal:**
  - användare, DAU och MAU, betalande, konvertering, MRR och ARR, churn;
  - AI-kostnad per användare, marginal per plan och modellmix (ur `ai_usage` och Stripe);
  - agenternas utfall, ur QA.

  Bara aggregat visas. Adminpanelen läser aldrig privata chattar eller dokument.

## 7. Persistent Intelligence och QA i samma plan

| Steg | Vad | Beroenden | Molnberett genom |
|---|---|---|---|
| PI-1 | Körjournal och återupptagning i Tool Engine: steg, verktygsanrop med idempotensnyckel, delresultat, avgiftsreferenser | – | `JournalStore`-gränssnitt, JSON-schema i `packages/contracts` |
| PI-2 | Budget per körning: uppskattning, fördelning, reserv för slutkontroll, begäran om höjning, "Fortsätt" | PI-1, gatewayens `run`-tak (finns) | Taket ligger på servern |
| PI-3 | Kontext per modell, strukturerade överlämningar, ny instans tar över | PI-1 | Överlämningen är data i journalen |
| PI-4 | Projektminne: sökbart, versionerat, granskas av användaren, ogiltigförklaras när en fil ändras | PI-1 | `MemoryStore`, lokalt först, sedan Supabase med RLS per projekt och medlem |
| PI-5/6 | Integration och 8 acceptansscenarier | PI-1 till PI-4 | – |
| QA | Utfall per kategori ur mätbänken och journalen, feedback (bra/dåligt), referenssvit | mätbänken, PI-1 | Aggregat till adminpanelen, inget innehåll utan samtycke |

## 8. Ordning och parallellisering

Den inbördes ordningen gäller enligt Philip: Fable, mätbänken, PI-1, PI-4 och sedan webben. Inom webben:

| Steg | Innehåll | Kan göras parallellt med |
|---|---|---|
| WEB-1 | `packages/core`: flytta routern, chattjänsten och Orqestra AI-klienten utan beteendeändring | PI-1 |
| WEB-2 | Stripe i testläge: `billing`-funktionen, kreditliggare, planer, tester med `stripe-mock` | PI-1, WEB-1 |
| WEB-3 | Webbchatt: `apps/web` (Vite och samma komponenter), web-bridge, inloggning, Auto och manuellt val, webbsökning, uppladdning, responsiv | WEB-2 |
| WEB-4 | Konton: Google, Microsoft, tvåfaktor, sessioner, export, radering, startkrediter och skydd | WEB-3 |
| WEB-5 | Synkade chattar och projekt, abonnemang och användning på båda klienterna | PI-4 (samma lagringsmönster) |
| WEB-6 | Hemsidan (efter inventering av `SEASTICK/Orqestra`): landning, priser, dokumentation, villkor, nedladdning | WEB-3 och framåt |
| WEB-7 | Admin, adminlogg, nyckeltal och privat beta (väntelista, koder, flaggor, felrapporter) | WEB-5 |
| WEB-8 | Avancerade agenter på webben (kräver molnkörning, fas 4 i den stora planen) | – |

## 9. Acceptanstest för hela kundresan

Ett automatiserat end-to-end-test byggs stegvis. Varje WEB-steg lägger till sina delar och testet körs i CI.

| # | Steg | Hur det provas utan kostnad |
|---|---|---|
| 1 | Registrera ett konto | Lokal Supabase (`supabase start` i CI). Webbklienten med Playwright. |
| 2 | Verifiera kontot | Koden hämtas ur den lokala Supabase-instansens e-postfångare (Mailpit). |
| 3 | Startkrediter | Liggaren har exakt en `starter`-rad. Ett andra försök ger ingen ny. |
| 4 | Ett AI-anrop | Gatewayen lokalt med `MockProvider` (enligt regel 2: inga riktiga modeller i CI). Saldot minskar med exakt kostnaden. |
| 5 | Skapa ett projekt | Via webben. Raden finns med RLS för ägaren. |
| 6 | Logga in från en annan klient och fortsätta | Desktop-UI:t (Electron i testläge) eller en andra webbsession. Samma projekt och chatt syns. |
| 7 | Uppgradera via Stripe i testläge | `stripe-mock` i CI. Manuellt med testnyckeln och testkortet `4242…`. |
| 8 | Abonnemang och krediter på båda klienterna | Båda klienterna visar samma plan och saldo, utan omstart (Realtime eller omläsning). |
| 9 | Säg upp abonnemanget | Händelsen `customer.subscription.deleted` ger Free från periodens slut. |
| 10 | Exportera och radera kontot | Exportfilen innehåller kontots egna rader och inga andras. Efter radering finns inga rader kvar, utom fakturaunderlag. |

Testet kör också säkerhetsfallen:

- dubbla webhooks ger inga dubbla krediter;
- en klient som försöker ändra plan eller saldo nekas;
- data läcker inte mellan två konton.

## 10. Kostnader och beslut som väntar på Philip

| Vad | Kostnad | När |
|---|---|---|
| Stripe-konto i testläge och begränsad nyckel | gratis | före WEB-2 (avsnitt 4) |
| Google OAuth-klient och Azure-appregistrering | gratis | före WEB-4 |
| Cloudflare Turnstile (CAPTCHA) | gratis | före WEB-4 |
| Hosting av webbappen och hemsidan: statisk hosting, till exempel DigitalOcean App Platform (statiska sajter är gratis i dag), Cloudflare Pages eller Vercel | gratis till låg | före WEB-3 i en publik miljö |
| Migreringar i Commercial: planer, liggare, kunder, datapolicy, adminroller, logg | ingen avgift, men en produktionsändring | efter granskning, per steg |
| Stripe Tax eller annan momslösning | 0,5 % per transaktion i live | före live |
| Juridik: villkor, integritetspolicy, ångerrätt, bokföringskrav | extern | före live |
| Live-betalningar | Stripes avgifter | bara efter Philips uttryckliga godkännande |

Det som inte kostar något och inte rör produktionen gör jag utan att fråga: kod, tester, lokal Supabase och
`stripe-mock`.

## 11. Vad som inte är provat

Planen är inte provad. Följande är antaganden som ska kontrolleras i respektive steg:

- att Supabase MFA, OAuth och sessionsläsning fungerar som beskrivet med desktopappens inloggning (PKCE och djuplänk);
- att `supabase start` och `stripe-mock` går att köra i GitHub Actions inom gratisminuterna;
- innehållet i `SEASTICK/Orqestra`.
