# Automatiska uppdateringar av webbappen

Hemsidan, webbappen och adminpanelen uppdateras med GitHub Actions ([web-deploy.yml](../.github/workflows/web-deploy.yml)).
Arbetsflödet går via staging, kör acceptanstester och rullar tillbaka av sig självt. Den första installationen görs
fortfarande för hand med `apps/web/deploy/install.sh` och `domain.sh` (se [driftsattning-chrome.md](https://github.com/SEASTICK/0rqestra-ops/blob/main/docs/driftsattning-chrome.md), del G).

## Flödet

```
push till main ─► test och bygge (en gång) ─► staging (automatiskt) ─► produktion (efter godkännande)
```

1. **Test och bygge.** Typkontroll och testerna för `apps/web`, inklusive driftsättningsverktyget mot den riktiga
   servern i en sandlåda. Bygget ger ett paket, och samma paket går till både staging och produktion.
2. **På dropleten** gör verktyget `orqestra-web-deploy` följande för varje miljö:
   - Kontrollerar paketet: storlek, bara vanliga filer och mappar, bara kända sökvägar, inga länkar och inga `..`.
   - Startar den nya versionen på en egen kontrollport med miljöns inställningar och kör acceptanstesterna.
   - Byter till den nya versionen och kör testerna igen på den riktiga porten.
   - Lägger automatiskt tillbaka den förra versionen om testerna inte går igenom efter bytet.
3. **Produktion** kontrollerar dessutom den publika adressen (`WEB_PUBLIC_URL`). Svarar den inte med Orqestras sida
   rullas produktionen tillbaka.

**Acceptanstester** (`accept_checks` i verktyget):
- Hemsidan svarar och är Orqestras sida, med säkerhetshuvudena på plats.
- `/app/` och dess inställningar svarar. Inställningarna pekar på Commercial och har en publik nyckel, aldrig en hemlig.
- Det är den nya versionen som svarar (`version`).
- Adminpanelen är avstängd på de publika portarna men svarar på sin egen port i produktion.
- `/supabase/` vägrar okända sökvägar.

**Rollback för hand:** Actions → Deploy web app → Run workflow, välj miljö och `rollback`. Att köra `rollback` en gång
till går framåt igen. `status` visar versionen, den förra versionen och resultatet av acceptanstesterna.

## Portar på dropleten

| | Tjänst | Port | Kontrollport |
|---|---|---|---|
| Hemsidan och webbappen | `orqestra-web` | 8810 | 8814 |
| Adminpanelen | `orqestra-web-admin` | 8811 | (samma filer som ovan) |
| Staging | `orqestra-web-staging` | 8812 | 8813 |

Webbens portar var tidigare 8790–8792. Port 8790 är kontrollporten för den kommersiella Live Sync-servern, så en
driftsättning av Live-servern och webbappen hade krockat. Live-servern använder 8787–8790 och dess testinstans 8797.

## Engångsinställning (Philip, efter första installationen)

1. Skapa två nyckelpar på din egen dator, ett per miljö:
   ```bash
   ssh-keygen -t ed25519 -N "" -C web-deploy-staging -f web-deploy-staging
   ```
   ```bash
   ssh-keygen -t ed25519 -N "" -C web-deploy-production -f web-deploy-production
   ```
2. Kör på dropleten som root, från en granskad kopia av main. Lägg bara in de publika nycklarna (`.pub`):
   ```bash
   STAGING_DEPLOY_PUBKEY="$(cat web-deploy-staging.pub)" PRODUCTION_DEPLOY_PUBKEY="$(cat web-deploy-production.pub)" bash apps/web/deploy/setup-ci.sh
   ```
   Skriptet skriver ut raden för `WEB_KNOWN_HOSTS`.
3. Skapa miljöerna i GitHub och lägg in hemligheterna direkt från filerna. De ska aldrig klistras in i chatten:
   ```bash
   gh secret set WEB_DEPLOY_KEY --env web-staging --repo 0rqestra/0rqestra < web-deploy-staging
   ```
   ```bash
   gh secret set WEB_DEPLOY_KEY --env web-production --repo 0rqestra/0rqestra < web-deploy-production
   ```
   Sätt `WEB_KNOWN_HOSTS` i båda miljöerna med raden från steg 2. Radera sedan de privata nyckelfilerna.
4. I GitHub under Settings → Environments → `web-production`:
   - begränsa till branch `main`;
   - kräv en granskare (du eller Edwin);
   - sätt variabeln `WEB_PUBLIC_URL` (`https://orqestra.se`).
5. Först när steg 4 är klart: sätt repovariabeln `WEB_PRODUCTION_ON_PUSH=true`. Då väntar varje push till main på
   godkännande innan produktionen uppdateras. Utan variabeln uppdateras produktionen bara för hand.

Fram till dess skriver jobben bara en notis och skickar ingenting till dropleten.

## Vad en nyckel kan göra

Varje nyckel kan bara köra `/usr/local/bin/orqestra-web-ssh <miljö>`. sshd tvingar fram kommandot, och det tillåter
bara `deploy gh-<commit>`, `rollback` och `status` för nyckelns egen miljö. Ingenting i paketet körs på värddatorn.
Servern körs i samma låsta container som tidigare: skrivskyddad, utan capabilities, som användaren nobody och med
högst 192 MB minne. Miljöfilerna skrivs bara av en administratör, och verktyget vägrar en miljöfil som inte pekar på
Commercial, som har en hemlig nyckel, eller som slår på adminpanelen i staging.
