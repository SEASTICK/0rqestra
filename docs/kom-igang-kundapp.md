# Kom igång med kundappen (Orqestra) – steg för steg

Den här guiden är för Philip. Den beskriver allt som en person måste göra för att kundappen **Orqestra** ska få en egen
backend, egen AI och en ny release. Claude och andra agenter gör inget av detta: de skapar inga konton, köper inget och
skriver aldrig till produktionsprojektet utan att du har sagt till.

**Orqestra Dev och all befintlig data rörs inte.** Dev-projektet i Supabase (`wlwspolislzdkdqukdfd`) behålls som det
är, och Dev-appen fortsätter att använda det.

## Läget (4 december 2026)

Claude har gjort detta, med Philips godkännande:

- Kundversion 0.1.46 är borttagen: releasen (av Philip) och `commercial/`-filerna på nedladdningssidan.
- Supabase-projektet **orqestra-commercial** (`pcvfhmoedimxzpvsybkh`, eu-north-1, Micro, i Pro-organisationen) är
  skapat. Alla 26 migreringar är inlagda. E-postinloggning med sexsiffrig kod (giltig en timme) är inställd. Orqestras
  tak är 5 USD i månaden, varav 1 USD för gratiskonton.
- Gatewayen är **påslagen** (`GATEWAY_ENABLED=true`) med Philips nycklar för Anthropic och OpenAI. Den erbjuder
  fem modeller: Claude Sonnet 5.5, Claude Haiku 5.5, GPT-5.6 Terra, GPT-6.2 Sol och GPT-6 Luna. GPT-6-modellerna går via
  OpenAIs Responses API, de andra via Chat Completions respektive Anthropic Messages. Appen väljer modell och
  reasoning-nivå automatiskt (billigaste som väntas räcka, se [routing.md](routing.md)); man kan också välja själv.
- Philips konto och testanvändaren har testplanen Pro.
- Kundappens backend står i `tools/releasing/commercial-backend.json` (publika värden), så repo-variablerna behövs inte.
- Dropleten används inte av kundappen (den kör bara Live-servern, som kundappen inte har).
- Dev-projektet är inte ändrat.

Riktiga tester (4 december 2026, som testanvändare via gatewayen):

| Test | Resultat |
|---|---|
| Korta frågor | Haiku 1,2–1,9 s, Sonnet cirka 1,4 s, Terra cirka 2 s. Svaren var rätta. |
| Strömning | Fungerar med båda leverantörerna. |
| Verktygsanrop och verktygssvar | Fungerar med båda leverantörerna. |
| Bilder | Båda svarade rätt färg. |
| Okänd modell | Gatewayen vägrar (`model_not_offered`). |
| Avbruten strömning | Debiteras för de tokens som faktiskt användes. Ingen reservation blir hängande. |
| Kostnadsberäkning | Stämmer med pristabellen när den räknas för hand. |
| Helhetstest 1 (flera agenter bygger en att-göra-app) | Klart på 1,4 min för 0,32 USD. 1 av 7 dolda acceptanstester föll: tom text kastade ett fel i stället för att ignoreras. |
| Helhetstest 2, med prompt-cache för Anthropic | Klart på 2,1 min för 0,30 USD. 7 av 7 acceptanstester gick igenom. Utan cache hade samma arbete kostat cirka 0,58 USD. |

Modellerna i båda helhetstesterna, enligt gatewayens logg (`ai_usage`):

| Agent | Modell | Anrop, test 1 | Anrop, test 2 |
|---|---|---|---|
| Lead (planerar, delar ut och sammanställer) | GPT-5.6 Terra (OpenAI) | 12 | 13 |
| Builder 1 | Claude Sonnet 5.5 (Anthropic) | 6 | 5 |
| Builder 2 | Claude Sonnet 5.5 | 6 | 15 |
| Reviewer | Claude Sonnet 5.5 | 3 | 6 |

Körloggen nämner inte Lead vid namn, därför stod det först att alla agenter körde Sonnet. Granskaren körde samma
modell som byggarna, eftersom regeln jämförde med Lead och inte med dem som skrev koden. Det är rättat: granskaren
väljer nu en annan modell än byggarnas. Det är inte provat i en ny riktig körning än.

Alla AI-anrop hittills har tillsammans kostat cirka 0,63 USD av taket på 5 USD. Test 2 gjorde mer arbete än test 1
(39 anrop mot 27). Därför blev den verkliga skillnaden mellan körningarna bara 6 %. Utan cache hade test 2 kostat
cirka 0,58 USD.

Fel som hittades och rättades under testerna:

- OpenAI-cacheskrivningar debiterades för lågt.
- GPT-6 kunde inte använda verktyg via gatewayen. Terra används i stället.
- Anthropic-anrop använde ingen prompt-cache.

Kvar för Philip: egen e-posttjänst (SMTP) innan riktiga kunder. Resten av
guiden beskriver alla steg, även de som redan är gjorda.

Gör stegen i den här ordningen. Varje steg slutar med en kontroll, så att du vet att det blev rätt innan du går vidare.

> Om menyerna: namnen på knappar och sidor nedan stämde när guiden skrevs (december 2026). AI-företagen och Supabase
> ändrar sina sidor ibland. Om en knapp heter något annat är det samma sak du letar efter.

Innehåll:

1. [Ta bort den gamla kundversionen 0.1.46](#1-ta-bort-den-gamla-kundversionen-0146)
2. [Supabase: ett nytt projekt för kundappen](#2-supabase-ett-nytt-projekt-för-kundappen)
3. [Anthropic: ett API-konto med eget tak](#3-anthropic-ett-api-konto-med-eget-tak)
4. [OpenAI: ett API-projekt med eget tak](#4-openai-ett-api-projekt-med-eget-tak)
5. [Koppla ihop: gatewayen i Supabase](#5-koppla-ihop-gatewayen-i-supabase)
6. [En ny kundrelease](#6-en-ny-kundrelease)
7. [Riktiga tester innan någon kund får appen](#7-riktiga-tester-innan-någon-kund-får-appen)
8. [Mätplan: Claude Code, Codex och Orqestra](#8-mätplan-claude-code-codex-och-orqestra)

---

## 1. Ta bort den gamla kundversionen 0.1.46

**Varför:** `commercial-v0.1.46` byggdes innan kundappen hade en egen backend, så den loggar in mot Dev-projektet. Den
ska inte gå att ladda ner längre. Enligt GitHub har den laddats ner mycket få gånger (exe 3, dmg 1, zip 2), så det
handlar om högst några få datorer.

Claude kunde inte göra detta (GitHub nekade ändringar av releasen och av nedladdningssidan från agentens miljö), så
det är dina steg.

### 1a. Ta bort releasen från GitHub

1. Öppna `https://github.com/SEASTICK/0rqestra/releases/tag/commercial-v0.1.46`.
2. Klicka på pennan (**Edit**).
3. Längst ner: kryssa i **Set as a pre-release** är inte nog. Välj i stället **Save as draft** (då syns den inte för
   någon utom dig), eller **Delete** (då är den borta för gott).
   Rekommendation: **Save as draft**. Den går att ta fram igen om du behöver filerna.
4. Kontroll: öppna länken ovan i ett privat webbläsarfönster. Du ska få 404.

### 1b. Ta bort uppdateringsfilen och länken på nedladdningssidan

Appen letar efter uppdateringar i `commercial/latest.json` på gh-pages-grenen i `SEASTICK/0rqestra-realeases`.

1. Öppna `https://github.com/SEASTICK/0rqestra-realeases/tree/gh-pages`.
2. Gå in i mappen `commercial`, öppna `latest.json`, klicka på de tre prickarna och välj **Delete file**. Committa
   direkt till `gh-pages` med meddelandet `Ta bort kundversion 0.1.46`.
3. Öppna `downloads.html` på samma gren och klicka på pennan. Ta bort raden eller blocket som länkar till
   kundversionen (sök efter `commercial` eller `0.1.46`). Låt Dev-länkarna vara kvar. Committa på samma sätt.
4. Kontroll, efter någon minut:
   - `https://seastick.github.io/0rqestra-realeases/commercial/latest.json` ger 404;
   - nedladdningssidan visar bara Orqestra Dev.

### 1c. Datorer där 0.1.46 redan är installerad

Det finns två vägar. Välj en:

- **Låt dem uppdatera (enklast).** När du gör en ny kundrelease (steg 6) läggs en ny `commercial/latest.json` upp, och
  0.1.46 uppdaterar sig själv till den. Den nya versionen loggar in mot den nya backenden. Den gamla inloggningen
  (mot Dev) används inte: appen sparar vilken server en inloggning hör till, och en inloggning för en annan server
  läses aldrig in (det är testat i `session-store.test.ts`). Personen får logga in på nytt.
  Tills dess fungerar 0.1.46 som förut mot Dev, med de konton som redan finns där.
- **Be dem avinstallera.** Om du vet vilka det är (troligen du själv och någon testare): be dem avinstallera
  Orqestra (Windows: Inställningar → Appar → Orqestra → Avinstallera; macOS: dra Orqestra från Program till
  papperskorgen). Orqestra Dev påverkas inte, den är en egen app med eget id.

Om du vill stänga ute 0.1.46 från Dev-backenden direkt kan du ta bort de konton i Dev-projektet som bara skapades för
kundappen. Det behövs troligen inte, och det tar bort data, så gör det bara om du vet vilka konton det gäller.

---

## 2. Supabase: ett nytt projekt för kundappen

**Kostnad:** ett nytt projekt i en befintlig organisation kan kosta pengar beroende på din plan (gratisplanen tillåter
två aktiva projekt). Supabase visar priset innan du skapar det. Läs det och bestäm själv.

### 2a. Skapa projektet

1. Gå till `https://supabase.com/dashboard` och välj din organisation.
2. **New project**.
3. Fyll i:
   - **Name:** `orqestra-commercial` (eller annat namn utan "dev" i, så att de inte blandas ihop);
   - **Database password:** klicka **Generate a password** och spara det i din lösenordshanterare. Skriv det aldrig i
     chatten, i en fil i repot eller i ett mejl;
   - **Region:** `West EU (Ireland)` eller `Central EU (Frankfurt)`. Välj EU, eftersom kunderna och du är i Europa;
   - **Compute size:** minsta.
4. **Create new project**. Vänta tills det står att projektet är klart (någon minut).
5. Skriv upp **project ref**: det är bokstäverna i adressen, `https://supabase.com/dashboard/project/<ref>`. Den är
   inte hemlig.
6. Kontroll: ref:en är **inte** `wlwspolislzdkdqukdfd` (det är Dev).

### 2b. Lägg in databasen (migreringarna)

På din egen dator, i repot, med Supabase CLI installerad (`brew install supabase/tap/supabase` på macOS, eller
`npm i -g supabase`):

```bash
supabase login
```

```bash
supabase link --project-ref <ref för kundprojektet>
```

Den frågar efter databaslösenordet från 2a. Kontrollera sedan att du är kopplad till rätt projekt:

```bash
cat supabase/.temp/project-ref
```

Den ska visa kundprojektets ref, **inte** `wlwspolislzdkdqukdfd`. Först då:

```bash
supabase db push
```

Den listar migreringarna den ska köra och frågar om du vill fortsätta. Alla filer i `supabase/migrations` ska med i
kundprojektet. Vilka filer som gäller vilket projekt står i `supabase/migration-environments.json`. Gateway-filerna gäller
bara kundprojektet:

- `20261203230000_ai_gateway_credits.sql` (krediter och användning);
- `20261204100000_ai_gateway_followup_budgets.sql` (uppföljning och projektbudgetar);
- `20261205090000_ai_gateway_run_cap.sql` (en körnings eget tak, även när flera agenter arbetar samtidigt).

Kontroll: `supabase migration list` visar samma migreringar under **Local** och **Remote**.

**Viktigt för Dev:** gateway-migreringarna ska aldrig in i Dev-projektet. Kör aldrig `supabase db push` medan
`supabase link` pekar på Dev, om du inte vet exakt vad som kommer att köras. När du är klar med kundprojektet kan du
köra `supabase unlink` så att nästa kommando inte råkar gå till fel projekt.

### 2c. Inloggning med e-post

Kundappen loggar in med en sexsiffrig kod via e-post.

1. **Authentication → Sign In / Providers → Email**:
   - **Enable Email provider:** på;
   - **Confirm email:** på (gatewayen kräver en bekräftad e-postadress);
   - **Email OTP Length:** 6;
   - **Email OTP Expiration:** 3600 sekunder eller mindre;
   - **Save**.
2. **Authentication → Sign In / Providers**, överst: **Allow new users to sign up:** på.
3. **Authentication → Emails → Templates**. Ändra både **Confirm signup** och **Magic Link** så att mejlet visar koden.
   Byt ut innehållet mot till exempel:

   ```html
   <h2>Din kod till Orqestra</h2>
   <p>Skriv in den här koden i appen:</p>
   <p style="font-size:28px;font-weight:bold;letter-spacing:4px">{{ .Token }}</p>
   <p>Koden gäller i en timme. Om du inte bad om den kan du strunta i det här mejlet.</p>
   ```

   Ämnesrad: `Din kod till Orqestra`. **Save** på båda.
4. **Authentication → URL Configuration:** låt **Site URL** vara som den är. Appen använder koden, inte länken.
5. **E-postutskick:** Supabases inbyggda e-post skickar bara ett fåtal mejl i timmen och är till för test. Innan riktiga
   kunder: **Authentication → Emails → SMTP Settings → Enable Custom SMTP**, med en e-posttjänst (till exempel Resend,
   Postmark eller Amazon SES). Det är en ny tjänst, kanske betald, så det är ditt beslut. För testerna i steg 7 räcker
   den inbyggda.
6. Kontroll: **Authentication → Users → Add user → Send invitation** till din egen adress, eller logga in från
   kundappen senare (steg 6). Mejlet ska visa en sexsiffrig kod.

### 2d. Nycklarna till appen (inte hemliga)

**Project Settings → API Keys** (eller **Data API**):

- **Project URL:** `https://<ref>.supabase.co`;
- **Publishable key:** börjar med `sb_publishable_`. Den är gjord för att ligga i appen.

Använd **aldrig** `secret`- eller `service_role`-nyckeln i appen, i GitHub eller någon annanstans utanför Supabase.

### 2e. Ett lågt tak för Orqestras totala AI-kostnad

**SQL Editor → New query**, och kör:

```sql
select public.gateway_set_limits(5000000, 1000000);
```

Det betyder: Orqestra AI får kosta högst 5 USD i månaden totalt, varav högst 1 USD för alla gratiskonton tillsammans.
När taket nås vägrar gatewayen nya anrop till nästa månad. Höj det först när du har mätt (steg 7 och 8).

Kontroll: `select * from public.gateway_limits;` visar 5000000 och 1000000.

---

## 3. Anthropic: ett API-konto med eget tak

Det här är Claude-API:t (betala per anrop). Det är **inte** samma sak som ett Claude.ai-abonnemang.

### 3a. Konto och organisation

1. Gå till `https://console.anthropic.com` (kallas ibland Claude Console) och logga in eller skapa ett konto.
2. Om du får frågan, skapa en organisation, till exempel `Seastick`. Fyll i företagsuppgifter om du har ett företag.

### 3b. En egen arbetsyta (workspace) för Orqestra

En arbetsyta håller isär nycklar, kostnader och tak.

1. **Settings → Workspaces → Create workspace**.
2. **Name:** `Orqestra`.
3. Öppna arbetsytan och sätt **Limits → Spend limit** (månadstak) till ett lågt belopp, till exempel **10 USD**.
   Anthropic stoppar anrop från arbetsytan när taket nås.
4. Om sidan har **Rate limits** för arbetsytan: låt dem vara som de är.

### 3c. Krediter (du betalar)

1. **Settings → Billing**.
2. Lägg till ett kort och köp en liten summa krediter, till exempel **10 USD**.
3. **Auto-reload: av.** Då kan kostnaden aldrig bli större än det du har köpt.

Detta är ett köp. Gör det bara när du har bestämt dig.

### 3d. En API-nyckel

1. **Settings → API Keys → Create Key**.
2. **Workspace:** `Orqestra` (inte Default).
3. **Name:** `orqestra-gateway`.
4. Nyckeln (börjar med `sk-ant-`) visas en gång. Klistra **inte** in den i chatten, i en fil eller i repot. Du skriver
   in den direkt i terminalen i steg 5. Om du behöver spara den: bara i lösenordshanteraren.

### 3e. Vilka modeller och vad de kostar

Priserna nedan är Anthropics listpriser, i USD per miljon token, enligt Anthropics dokumentation (november 2026). Kontrollera
dem på `https://claude.com/pricing` innan du skriver in dem, eftersom det är de som styr vad Orqestra tar betalt.

| Modell | Id | In | Ut | Läsa cache | Skriva cache (5 min) |
|---|---|---|---|---|---|
| Claude Opus 5.5 | `claude-opus-5-5` | 4 | 20 | 0,20 | 5 |
| Claude Fable 5.2 | `claude-fable-5-2` | 8 | 40 | 0,20 | 10 |
| Claude Sonnet 5.5 | `claude-sonnet-5-5` | 2 | 10 | 0,10 | 2,50 |
| Claude Haiku 5.5 | `claude-haiku-5-5` | 0,10 | 0,50 | se prislistan | se prislistan |

Haikus pris gäller frågor upp till 100 000 token. Över det är det 0,50 / 2,50. Gatewayen räknar med ett pris per modell, så
om du lägger in Haiku: skriv det högre priset (0,50 och 2,50), så att Orqestra aldrig tar betalt för lite.

Läsa-priset för Opus 5.5 och Sonnet 5.5 är 0,05 gånger in-priset. Gatewayen räknar annars med Anthropics vanliga
0,1 gånger, så skriv in `cache_read` själv i steg 5. Skriva-priset (1,25 gånger in-priset) är räknat, inte avläst:
kontrollera det på prislistan. För Haiku 5.5 kan du låta bli att ange cache-priser; då räknar gatewayen med 0,1 och
1,25 gånger, vilket aldrig blir för lite om prislistan inte säger något annat.

---

## 4. OpenAI: ett API-projekt med eget tak

Det här är OpenAI:s API (betala per anrop). Det är **inte** samma sak som ett ChatGPT-abonnemang.

### 4a. Konto och organisation

1. Gå till `https://platform.openai.com` och logga in eller skapa ett konto.
2. **Settings → Organization → General:** ge organisationen ett namn, till exempel `Seastick`.

### 4b. Ett eget projekt för Orqestra

1. Klicka på projektväljaren högst upp till vänster → **Create project**.
2. **Name:** `Orqestra`.
3. Öppna projektets inställningar (**Settings → Project → General** med `Orqestra` valt).
4. **Limits** (under projektet):
   - **Budget / Monthly budget:** ett lågt belopp, till exempel **10 USD**. Om det finns både ett larm (*alert*) och
     ett tak (*limit*): sätt båda. Larmet på hälften, taket på hela beloppet;
   - **Model usage / Allowed models:** välj **Allow only selected models** och kryssa bara i de modeller du lägger in i
     gatewayens pristabell (steg 5). Då kan nyckeln inte användas till något dyrare.

### 4c. Krediter (du betalar)

1. **Settings → Organization → Billing**.
2. Lägg till ett kort och köp en liten summa krediter, till exempel **10 USD**.
3. **Auto recharge: av.**

Detta är ett köp. Gör det bara när du har bestämt dig.

### 4d. En API-nyckel för projektet

1. Med projektet `Orqestra` valt: **API keys → Create new secret key**.
2. **Owned by:** `Service account` om det finns, annars `You`.
3. **Name:** `orqestra-gateway`. **Project:** `Orqestra`.
4. **Permissions:** `Restricted`, och ge bara:
   - **Model capabilities** (eller **Chat completions** / **Responses**): `Write`;
   - **Models** (lista modeller): `Read`;
   - allt annat: `None`.
5. Nyckeln (börjar med `sk-`) visas en gång. Samma regler som för Anthropic-nyckeln: aldrig i chatten, i en fil eller i
   repot.

### 4e. Vilka modeller och vad de kostar

Välj en eller två modeller som klarar verktygsanrop (*function calling*) och bilder, och skriv upp deras pris i USD per
miljon token från `https://openai.com/api/pricing`: **Input**, **Cached input** och **Output**. Använd exakt det
modell-id som står i dokumentationen (till exempel det som står i listan under 4b). Den här guiden anger inga
OpenAI-priser, eftersom de inte gick att kontrollera härifrån.

---

## 5. Koppla ihop: gatewayen i Supabase

Gatewayen är en funktion i kundprojektet. Den har AI-nycklarna, och kunderna ser dem aldrig.

### 5a. Pristabellen

Skriv tabellen i en textredigerare (inte i repot). En rad per modell, med priserna från steg 3e och 4e:

```json
{
  "claude-sonnet-5-5": { "provider": "anthropic", "input": 2, "output": 10, "cache_read": 0.1, "cache_write": 2.5 },
  "claude-haiku-5-5":  { "provider": "anthropic", "input": 0.5, "output": 2.5 },
  "<openai-modell-id>": { "provider": "openai", "input": <input>, "output": <output>, "cache_read": <cached input> }
}
```

Rekommendation för början: **Sonnet 5.5 och Haiku 5.5**, och en OpenAI-modell. Vänta med Opus 5.5 tills du har mätt,
eftersom den kostar dubbelt så mycket som Sonnet.

Pristabellen innehåller inga hemligheter, men den hör hemma i Supabase, inte i repot.

### 5b. Hemligheterna

I terminalen, i repot. Byt ut `<ref>`. Skriv nycklarna direkt i kommandot (eller låt kommandot läsa dem från
lösenordshanteraren), aldrig i en fil i repot:

```bash
supabase secrets set --project-ref <ref> GATEWAY_RATES='<tabellen från 5a, på en rad>'
```

```bash
supabase secrets set --project-ref <ref> ANTHROPIC_API_KEY=<nyckeln från 3d> OPENAI_API_KEY=<nyckeln från 4d>
```

Tips: börja kommandot med ett mellanslag så att det inte sparas i terminalens historik (fungerar i de flesta skal).

Låt bli att sätta `GATEWAY_MARKUP`. Utan den tar Orqestra exakt vad AI-företaget tar, inget påslag, tills du har
bestämt priser. `GATEWAY_MAX_OUTPUT_TOKENS` behöver inte heller sättas (standard 8000), inte heller `GATEWAY_MAX_REASONING_OUTPUT_TOKENS` (standard 32000, taket för modeller som resonerar, eftersom deras dolda resonemang räknas mot utdata).

Kontroll: `supabase secrets list --project-ref <ref>` visar namnen (inte värdena) `GATEWAY_RATES`,
`ANTHROPIC_API_KEY` och `OPENAI_API_KEY`.

### 5c. Lägg upp funktionen och slå på den

```bash
supabase functions deploy ai-gateway --project-ref <ref>
```

Den svarar `not_enabled` till alla tills du slår på den:

```bash
supabase secrets set --project-ref <ref> GATEWAY_ENABLED=true
```

Att slå av den igen: `supabase secrets unset --project-ref <ref> GATEWAY_ENABLED`.

Kontroll: **Edge Functions → ai-gateway** i Supabase visar funktionen. Ett anrop utan inloggning ska ge 401:

```bash
curl -s -o /dev/null -w "%{http_code}\n" https://<ref>.supabase.co/functions/v1/ai-gateway/v1/models
```

---

## 6. En ny kundrelease

### 6a. Berätta för bygget vilken backend kundappen ska ha

På GitHub: `https://github.com/SEASTICK/0rqestra/settings/variables/actions` → fliken **Variables** (inte Secrets) →
**New repository variable**, två gånger:

| Name | Value |
|---|---|
| `COMMERCIAL_SUPABASE_URL` | `https://<ref>.supabase.co` |
| `COMMERCIAL_SUPABASE_PUBLISHABLE_KEY` | `sb_publishable_…` från 2d |

Bygget vägrar om någon av dem saknas, och vägrar om adressen är Dev-projektets. Då kan kundappen aldrig byggas mot Dev.

### 6b. Bygg och släpp

1. `https://github.com/SEASTICK/0rqestra/actions` → **Publish 0rqestra release** → **Run workflow**.
2. **Branch:** `main`. **channel:** `commercial`. Låt **approved_by_starter** vara av.
3. **Run workflow**, och vänta tills bygget är grönt (Windows och macOS).
4. Kundappen publiceras som pre-release under `/commercial`, enligt [release.md](release.md).

### 6c. Kontroll

1. Ladda ner den nya kundappen från releasen och installera den.
2. Logga in med en e-postadress. Du ska få en sexsiffrig kod i mejlet, från kundprojektet.
3. I Supabase, kundprojektet: **Authentication → Users** visar din adress. I Dev-projektet ska den **inte** ha dykt upp
   som ny.
4. Om 0.1.46 fortfarande är installerad någonstans: den ska erbjuda en uppdatering, och efter den be om ny inloggning.

---

## 7. Riktiga tester innan någon kund får appen

Gör dessa i ordning. Skriv upp resultatet för varje, även när något inte fungerar.

1. **En vanlig chatt med varje AI-företag.** I kundappen: välj Orqestra AI, ställ en kort fråga med en Claude-modell och
   en med OpenAI-modellen. Kontroll: **AI & Billing** visar en kostnad för båda, och i Supabase (SQL Editor):

   ```sql
   select model, input_tokens, output_tokens, provider_cost_micros, charged_micros, created_at
   from public.ai_usage order by created_at desc limit 10;
   ```

2. **En bild och en PDF** i chatten. Kontroll: svaret handlar om innehållet.
3. **Tak:** sätt ditt eget månadstak lågt i **AI & Billing** (till exempel 0,05 USD) och chatta tills det tar stopp.
   Kontroll: appen säger att taket är nått, och inga fler anrop syns i `ai_usage`.
4. **Helhetstestet** (bygger en liten app med flera agenter, kostar under 1 USD). Skapa en testanvändare:
   **Authentication → Users → Add user → Create new user**, med e-post och lösenord och **Auto Confirm User** ikryssat.
   Kör sedan på din dator, i repot:

   ```bash
   npm ci && npm run build -w @0rqestra/desktop
   ```

   ```bash
   ORQESTRA_E2E_URL=https://<ref>.supabase.co ORQESTRA_E2E_PUBLISHABLE_KEY=sb_publishable_… ORQESTRA_E2E_EMAIL=<test-e-post> ORQESTRA_E2E_PASSWORD=<testlösenord> ORQESTRA_E2E_MAX_USD=1 ORQESTRA_E2E_CONFIRM=yes node apps/desktop/scripts/e2e-orqestra-ai.mjs
   ```

   Testet kontrollerar resultatet självt, utan att lita på vad agenterna säger: agenternas egna tester, och Orqestras
   acceptanstester som agenterna aldrig ser. Kommandon körs i macOS sandlåda. Skicka utskriften (inte lösenordet) till
   Claude om något blir FAIL.
5. **Jämför med AI-företagen.** Efter ett dygn: summan i `ai_usage` för dagen ska stämma med användningssidorna i
   Anthropic Console (**Usage**) och OpenAI Platform (**Usage**), för respektive arbetsyta och projekt. En skillnad på
   mer än några procent är ett fel som ska hittas innan någon betalar.

   ```sql
   select date(created_at), sum(provider_cost_micros)/1e6 as usd
   from public.ai_usage group by 1 order by 1 desc;
   ```

---

## 8. Mätplan: Claude Code, Codex och Orqestra

Syftet är att veta om Orqestra är bättre, billigare eller snabbare än att använda Claude Code eller Codex direkt, och
var den inte är det. Mät med riktiga uppgifter, inte påhittade siffror.

### Uppgifterna

Fem uppgifter, var och en med acceptanstester som skrivs **innan** och som agenterna inte ser (som i helhetstestet):

1. att-göra-appen från helhetstestet (litet, nytt projekt);
2. en buggfix i ett befintligt repo, med ett test som fallerar före;
3. en ny funktion i ett medelstort repo (till exempel en ny flik i Orqestra Dev);
4. en omskrivning över flera filer (byta namn på ett begrepp genom hela koden);
5. ett större projekt med flera delar (gränssnitt, logik, tester).

Varje uppgift körs tre gånger per verktyg, i en ren kopia av repot, med samma text.

### Tabellen

| Mått | Hur det mäts | Claude Code | Codex | Orqestra |
|---|---|---|---|---|
| Kvalitet | andel acceptanstester som går igenom | | | |
| Tid | minuter från start tills verktyget säger att det är klart | | | |
| Kostnad | USD: Orqestra från `ai_usage`; Claude Code och Codex från API-användning, eller ”abonnemang” | | | |
| Fel | antal saker som var fel i resultatet (acceptanstest, bygget, granskning) | | | |
| Mänskliga ingrepp | antal gånger en människa måste svara, godkänna eller rätta | | | |

Skriv medianen av de tre körningarna, och den sämsta. En körning som inte blev klar räknas som 0 % kvalitet, inte bort.

Claude Code och Codex körs med sina vanliga inställningar. Om de körs på abonnemang går kostnaden inte att jämföra
direkt; skriv det i stället för en siffra.

---

## Väg till första fungerande kundversion

1. Ta bort 0.1.46 (steg 1).
2. Kundprojektet i Supabase, med migreringar och e-postinloggning (steg 2).
3. Anthropic och OpenAI med låga tak (steg 3 och 4).
4. Gatewayen påslagen, med låga tak i Supabase (steg 2e och 5).
5. Ny kundrelease (steg 6).
6. Riktiga tester, inklusive helhetstestet (steg 7).
7. Jämförelse med AI-företagens användningssidor (steg 7.5).
8. Mätningen mot Claude Code och Codex (steg 8).
9. Först därefter: priser, planer och betalning. Höj taken i takt med att siffrorna visar att det håller.

## Inte provat än

- Kundappen på Philips egen dator med Orqestra AI. Gatewayen och agenterna är provade härifrån, inte i den installerade appen.
- PDF via OpenAI (avstängt i pristabellen) och Claude Opus (erbjuds inte).
- Sandlådan på Windows: där finns ingen inbyggd, så kommandon kräver Docker Desktop i kundappen.
