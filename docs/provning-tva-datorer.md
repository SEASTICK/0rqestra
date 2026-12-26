# Provning: två datorer på olika nät

**Status: inte körd.** Uppdraget räknar inte flödet som fungerande förrän den här har gått igenom. Två fönster på samma
dator, localhost, Docker eller två datorer på samma wifi räknas inte.

## Före provningen

| # | Vad | Vem |
|---|---|---|
| 1 | PR #473 granskad. Provningen kräver ingen sammanslagning: workern och apparna byggs av PR:ens egna CI-körningar | Edwin, Philip |
| 2 | Migrationerna `20261224100000_hosting_testers`, `20261224120000_hosting_auto_deploy` och `20261225100000_project_configs` på **Dev** | Klart |
| 3 | Dev-workern uppsatt (nedan) | Klart |
| 4 | Testare påslagna på Dev (`private.hosting_settings.testers`) | Klart |
| 5 | Appen från PR:ens senaste körning `Desktop app downloads` (byggd mot Dev; tidigast commit med rättningen för en medlems filer, 2026-12-26), installerad på båda datorerna | Edwin |
| 6 | Två konton (A och B) och ett tredje (C) som aldrig bjuds in | Edwin |

## Sätt upp Dev-workern (en gång)

Ett kommando både installerar den nuvarande Dev-workern och sätter upp automatisk driftsättning. Kräver administratör i
GitHub. Skriptet går tillbaka av sig självt om hostingen inte startar. Backa i efterhand: åtgärden `rollback`. Slå **först**
av testare (`update private.hosting_settings set testers = false;`): den tidigare workern visar en statisk apps hela mapp.

**1. GitHub först.** *Settings → Environments → New environment*, namn `worker-dev`. Slå på **Required reviewers**
(Edwin och Philip; lämna *Prevent self-review* av). **Kryssa ur** *Allow administrators to bypass configured protection rules* (påslagen från start; arbetsflödet stannar annars). Under *Deployment branches and tags*, välj `main` och
`claude/cool-rubin-opoum1`.

Granskaren är skyddet: Dev-workern kör som root med Docker på samma maskin som Commercial-workern. Nyckeln nedan kan bara
köra fyra kommandon, men den build som installeras kommer åt hela maskinen. Godkänn bara det du har sett diffen till.

**2. Maskinen.** DigitalOcean, *Droplets → orqestra-worker-1 → Access → Launch Droplet Console*, som root:

```bash
rm -rf /root/orq-dev && mkdir /root/orq-dev && curl -fsSL https://codeload.github.com/0rqestra/0rqestra/tar.gz/aeb469496552fba1d66d4338b628c8a2f48ffd85 | tar xz -C /root/orq-dev --strip-components=1 && bash /root/orq-dev/apps/cloud/deploy/setup-dev-ci.sh
```

Det installerar och startar den nuvarande Dev-workern, sätter upp den begränsade användaren och skriver ut två värden.

**Om bygget på maskinen hänger** (2026-12-25 stod `npm ci` i cirka tre timmar; orsaken är inte känd, och samma bygge tar
15 s i en sandlåda): skriptet avbryter nu efter 10 minuter och tar bort byggcontainern. Nyckeln kan sättas upp utan bygge
med `setup-dev-ci.sh --ssh-only`, och workern driftsätts sedan från GitHub, där CI bygger den. Så gjordes det 2026-12-25.

**3. GitHub igen.** Lägg de två värdena som hemligheter **i miljön** `worker-dev` (inte som repohemligheter):
`DEV_WORKER_DEPLOY_KEY` och `DEV_WORKER_KNOWN_HOSTS`. Klistra aldrig in nyckeln någon annanstans. Rensa konsolen efteråt.

**Sedan:** en ändring av första raden i `apps/cloud/deploy/dev-release` (`deploy`, `rollback`, `status` eller `verify`)
startar `Deploy Dev hosting worker`, som väntar på godkännande i GitHub. Arbetsflödet `Deploy cloud worker` rör Commercial
och används inte för Dev.

Dev kör **ett** projekt åt gången (`ORQ_HOSTING_MAX_PROJECTS=1`). Stoppa de andra hostade projekten före provningen.

Dator A på hemmets wifi, dator B på mobilens internetdelning. Ingen VPN, portöppning eller lokal adress någonstans.
Anteckna klockslag vid varje steg, så får vi tiderna på köpet. Kontrollera precis före en spelrunda att datorerna
fortfarande är på olika nät: 2026-12-26 hamnade de på samma nät igen utan att det märktes.

## Före testare: källfilsskyddet på den körande workern

Skapa ett molnprojekt av typen ”Static website”, lägg in de tre filerna i `apps/cloud/examples/isolation-check/` och öppna
appen. Sidan ska visa **PASSED**. Först därefter slås testare på.

**Resultat 2026-12-26:** PASSED (alla fyra adresserna gav 404) på `gh-20261226-070755-70e1bf517aa6`.

Workern måste dessutom bryta strömmade svar när en testare tas bort (steg 14). Det gör `gh-20261226-090807-6b1236ef2e2a`,
som kör på Dev sedan 2026-12-26. Testare är påslagna där.

## Stegen

| # | Gör | Godkänt när | Resultat |
|---|---|---|---|
| 1 | A skapar ett projekt av typen ”Multiplayer lobby game” i 0rqestra Cloud | Projektet och arbetsytan finns | Godkänt 2026-12-26 |
| 2 | A lägger in `apps/cloud/examples/lobby-game/` och öppnar appen i förhandsvisningen | Den startar själv, utan Deploy, och visas som körande | **Underkänt** 2026-12-26: ingen ruta. Rättat i koden, prova igen med ny build |
| 3 | A bjuder in B (vän + medlem) | B ser inbjudan | Godkänt 2026-12-26 |
| 4 | B accepterar | B når projektet utan att välja mapp, klona eller ange adress; B:s Manager känner projektets typ | Filerna kom utan mappval (2026-12-26). Managern inte provad |
| 5 | Båda trycker Open App | Samma app | |
| 6 | A ändrar en rubrik i `public/index.html` och rör sedan ingenting. Ändrar Managern den väntar ändringen på **Review changes** → **Apply selected changes** | Ny version köas själv inom cirka en minut efter ändringen | |
| 7 | B laddar om | B ser rubriken utan GitHub och utan att någon tryckt Deploy | |
| 8 | Båda går in i samma lobby och spelar en omgång | Samma spelläge på båda, topplistan uppdateras | |
| 9 | B slår av nätet i 30 s och slår på det | B får tillbaka sin plats | |
| 10 | Stäng alla appfönster och välj **Local** (eller stäng förhandsvisningen) hos båda i 20 minuter | Status visar ”Paused to save resources” | |
| 11 | B trycker Open App | Appen startar själv och visas. Obs: lobbyer i minnet är borta | |
| 12 | A tar bort B som medlem och bjuder in B som Tester | B ser bara appen: inga filer, chattar, loggar, hemligheter eller knappar | |
| 13 | B som Tester spelar en omgång; B provar `/server.mjs`, `/package.json`, `/.env` | Spelet fungerar; adresserna ger inget privat | |
| 14 | A tar bort Testern medan spelet är öppet | B:s anslutning stängs; anteckna hur lång tid | |
| 15 | C provar att öppna projektet | Nekas | |

Mät dessutom: tid från inbjudan till öppet projekt, tid från filändring till ny version hos B, väckningstid efter paus.

## Om något går fel

Slå av det som är nytt utan att backa något:

```sql
update private.hosting_settings set testers = false;      -- alla testare stängs ute direkt
update private.hosting_settings set auto_deploy = false;  -- inget driftsätts av sig självt
```

Pausen stängs av med `ORQ_HOSTING_IDLE_MINUTES=0` i workerns miljö.
