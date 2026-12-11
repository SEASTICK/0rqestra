# Webbhosting: utredning och privat testmiljö

Status: förslag. Inga resurser är skapade och ingenting är ändrat på dropleten.

## Vad webbappen behöver

`apps/web/server.mjs` är en liten Node-server utan beroenden:
- den levererar den byggda sidan (`apps/web/dist`, cirka 15 MB statiska filer);
- den vidarebefordrar `/supabase/*` till Commercial. Edge Functions svarar inte på webbläsarens CORS-kontroll, därför behövs proxyn.

Den sparar inget, behöver ingen databas och klarar sig med under 100 MB minne. All data och all AI-kostnad
ligger i Supabase.

## Alternativ (priser i USD per månad, enligt DigitalOceans prissidor dec 2026)

| Alternativ | Kostnad | För | Emot |
|---|---|---|---|
| **A. Befintliga dropleten** (Edwins, 201.79.3.175) | 0 | Caddy och HTTPS via sslip.io finns redan. Samma driftsmönster som Live-servern. | Edwins maskin. Kapaciteten är okänd för mig (jag har ingen åtkomst). Delar fel och omstarter med Live-servrarna. |
| **B. Egen liten droplet** (Basic 1 GB) | 6 + 1,20 för veckobackup (20 %) = **7,20** | Isolerad. Enkel att flytta till egen domän. | Ny betald resurs. Egen drift (uppdateringar, Caddy). |
| **C. App Platform**, minsta container (512 MiB) | **5** | Bygger och driftsätter direkt från GitHub. HTTPS, loggar och omstart ingår. | Lite mindre kontroll. 50 GiB trafik ingår. |

Egen domän tillkommer (ofta 10–15 USD per år). Den behövs inte för den privata testen.

**Rekommendation:**
1. Kör den privata testen på **A**, om Edwins droplet har plats. Kontrollera först med `free -m`, `df -h /` och
   `uptime` på dropleten. Det räcker med cirka 200 MB ledigt minne och 1 GB disk.
2. Inför en öppen beta: **C**, för automatisk driftsättning från GitHub utan egen serverdrift. Välj **B** om ni
   hellre vill ha allt på egna maskiner.

Båda kräver Philips godkännande innan något skapas.

## Säkerhet, loggar, övervakning och återställning

- **HTTPS:** Caddy hämtar och förnyar Let's Encrypt-certifikat automatiskt (även för sslip.io-namn).
  App Platform gör det själv.
- **Loggar:**
  - Caddy skriver åtkomstloggar till `/var/log/caddy/orqestra-web.log` (roteras, 5 × 10 MB).
  - Servern loggar till journald (`journalctl -u orqestra-web`).
  - Med `ORQESTRA_WEB_LOG=1` loggas metod, sökväg (utan frågesträng), status och tid; aldrig innehåll eller huvuden.
- **Övervakning:** DigitalOceans gratis Monitoring (CPU, minne, disk) och en gratis Uptime-kontroll mot `/`.
  Aviseringar går till e-post.
- **Återställning:** servern har ingen egen data. Återställning betyder att lägga tillbaka föregående paket och
  starta om tjänsten. Dropletens backup (alternativ B) skyddar resten. Supabase har sina egna säkerhetskopior.
- **Automatisk driftsättning:**
  - Alternativ C: inbyggt, bygger vid push till `main`.
  - Alternativ A/B: samma mönster som Live-servern (`apps/live-server/deploy`) – en GitHub-miljö låst till
    `main`, en egen deploy-nyckel och ett begränsat SSH-kommando. Det kräver nya nycklar och
    miljöinställningar som Philip gör, och är inte byggt ännu.

## Privat testmiljö för Philip och Edwin (alternativ A)

Filerna finns i `apps/web/deploy/`:
- `orqestra-web.service`: Docker, skrivskyddad, utan rättigheter, 192 MB.
- `orqestra-web.caddy`: lösenord för Philip och Edwin. `/supabase/*` undantas, eftersom appen skickar sin egen inloggning där.
- `bundle.sh`

Ingen av dem är provad på dropleten ännu, och Caddy-filen är inte kontrollerad med `caddy validate`.

**Enklast:** på en dator med repot (main) bygger man paketet. Sedan kör man ett skript på dropleten. Skriptet
kontrollerar först att det finns plats, frågar efter den publika nyckeln och de två lösenorden första gången,
behåller föregående version och kontrollerar att servern svarar.

```bash
apps/web/deploy/bundle.sh
```

Kopiera `orqestra-web.tar.gz` till dropleten, till exempel med `scp orqestra-web.tar.gz root@201.79.3.175:`. Kör sedan som root:

```bash
mkdir -p orqestra-web && tar -xzf orqestra-web.tar.gz -C orqestra-web && bash orqestra-web/deploy/install.sh --check
```

```bash
bash orqestra-web/deploy/install.sh
```

- Vid en uppdatering kör man samma två kommandon med ett nytt paket. Inställningarna och lösenorden behålls.
- Om något går fel: `bash orqestra-web/deploy/install.sh --rollback`.
- Skriptet är provat i en container där Docker, Caddy och systemd var utbytta mot stubbar: installation,
  uppdatering, återställning och hälsokontroll. **Det är inte provat på dropleten.** Det gäller också
  `caddy hash-password` från standard in.

Öppna sedan `https://web.201-79-3-175.sslip.io`. Webbläsaren frågar efter lösenordet. Hemsidan visas på `/`, och
**Start Orqestra** öppnar appen på `/app/`, där Orqestras inloggning visas. Adminsidan finns på `/admin/` bara om
`ORQESTRA_WEB_ADMIN=1` står i `/etc/orqestra-web/env`. Den bör hellre köras lokalt, se `docs/beta-skydd.md`.
