# Enhetlig molndrift och multiplayer: inventering och plan

Status: **inventering och förslag** (2026-12-24, Edwin). Inget här är driftsatt, och inget i databasen är ändrat.
"Läst" betyder läst i koden på `main` (`f487490`). "Kontrollerat" betyder en läsande kontroll mot riktiga Dev eller
DigitalOcean samma dag.

## 1. Kontrollerat i infrastrukturen

| Vad | Resultat |
|---|---|
| Droplets | Två, båda `active`, 2 vCPU och 4 GB: `ubuntu-s-2vcpu-4gb-120gb-intel-fra1` (32 USD/mån + backup) och `orqestra-worker-1` (24 USD/mån). Inget nytt behövs. |
| Dev-databasen | 44 migrationer registrerade, 15 arbetsrum, 1 registrerad hostingworker, 3 hostade projekt. |
| **Hostingbrytaren i Dev** | **På.** `docs/hosting-dev-realtest.md` säger att den ska slås av efter testet. Jag har inte ändrat den. |
| Edge Functions i Dev | Inga. `hosting-open` är alltså inte driftsatt. |
| Grundlinjen lokalt | `npm run check` på Node 24: 379 testfiler gröna, 33 överhoppade, 3909 tester gröna. |

## 2. Inventering

| Område | Läge | Var |
|---|---|---|
| Skapa projekt | Finns: namn, lagring, GitHub, vänner, team. **Saknar** projekttyp, plattformar och hostingläge. | `ui/NewProject.jsx`, `ui/new-project.mjs` |
| Projektkonfiguration | **Saknas.** Bara `orqestra.json` för hostingens kommandon och port. | `apps/cloud/src/hosting/detect.ts` |
| Molnarbetsrum och synk | Finns: versioner, konflikter utan överskrivning, ignoreringsregler, återanslutning, utan GitHub. | `main/workspace/`, `20261203220000_workspace_sync.sql` |
| Inbjudan och anslutning | Finns: inbjudan, automatisk anslutning till delat projekt med arbetsrum. | `main/teams/teams-service.ts` |
| Närvaro, Manager Bridge, reservationer | Finns. | `main/teams/`, `apps/live-server` |
| Hosting | Finns: controller, gateway, relä, fönster i appen, loggar, hemligheter, rollback. Deploy är **manuell**. | `apps/cloud/src/hosting/`, `main/hosting/` |
| Vila (pausa och väcka) | **Delvis:** stopp efter tomgång finns (`ORQ_HOSTING_IDLE_MINUTES`, av). Väckning vid besök saknas. | `controller.ts` |
| Automatisk förhandsvisning vid filändring | **Saknas.** | |
| Tester-roll | **Saknas.** `viewer` läser alla filer och chattar, så den duger inte. | `20261129120000_project_roles.sql` |
| Projektdatabas | **Saknas.** Projekten har ingen beständig databas. | |
| Multiplayermoduler (lobby, topplista, identiteter) | **Saknas.** Egna WebSocket-servrar fungerar genom gatewayen. | |
| Testläge med flera spelare | **Saknas:** ett fönster per person och projekt. | `main/hosting/hosted-windows.ts` |
| Molnsida med mätvärden | **Delvis:** status och loggar. Inga CPU-, minnes- eller diskvärden. | `ui/HostingBar.jsx` |
| Radering och lämna projekt | Finns, med tre bekräftelser. | `20261223110000_project_deletion.sql` |

## 3. Ägarskap

| Del | Ägare | Klass |
|---|---|---|
| Inbjudningar, Tester-medlemskap, testläge, multiplayermoduler | Edwin | GREEN |
| Projektkonfiguration, guiden | Edwin, men den styr agenter och drift | YELLOW |
| Databasmigrationer, RLS, gateway, workern, isolering, resursgränser | Philip | RED |
| Agent- och Managerintegration | Kevin | RED |

RED byggs här bara som kod och förslag på en gren. Inget tillämpas eller driftsätts.

## 4. Vad som kan och inte kan bevisas i det här arbetet

- **Går:** kod, enhetstester, databasregler mot lokal PostgreSQL 16, riktiga lokala processer och sockets.
- **Går inte:** ändra Dev-databasen (kräver Philips godkännande), driftsätta workern eller Live (sker bara från `main`
  genom arbetsflödena), två riktiga utvecklarkonton på olika datorer och nätverk.
- Acceptanskriterierna 1–16 kan därför **inte** markeras som godkända på riktig infrastruktur av det här arbetet ensamt.

## 5. Ordning (förslag)

Varje steg går att granska och slå ihop för sig.

| Steg | Innehåll | Klass |
|---|---|---|
| P1 | Versionerad projektkonfiguration i `packages/contracts`, med standardvärden för gamla projekt | YELLOW |
| P2 | Tester-åtkomst i databasen: egen tabell som **bara** `hosting_check` läser, återkallning, återställning | RED (Philip) |
| P3 | Testläge: flera spelarfönster med egna kakor och egen lagring | GREEN |
| P4 | Guiden: projekttyp, plattformar, hostingläge, sammanfattning | YELLOW |
| P5 | Tester i appen: bjud in, lista, öppna, ta bort | GREEN |
| P6 | Lobby- och topplistemodul som körs i projektets egen server, plus ett spelbart testprojekt | GREEN |
| P7 | Automatisk deploy när godkända ändringar kommit in, sista fungerande version behålls | RED (Philip) |
| P8 | Pausa efter 15 minuter och väck vid besök | RED (Philip) |
| P9 | Molnsida med riktiga mätvärden från workern | RED (Philip) |
| P10 | Agenternas kompakta projektkontext ur P1 | RED (Kevin) |

## 6. Beslut som behövs

1. **Projektdatabas (avsnitt 12 i uppdraget).** Att dela Supabase Dev med genererade appar går inte att göra säkert
   enbart med scheman: en app behöver egna roller, gränser för anslutningar och diskanvändning, och får aldrig
   service-nyckeln. **Förslag:** ingen delad databas för genererade appar. I stället en beständig datavolym per projekt
   på workern (till exempel SQLite), med kvot. Det är Philips beslut och är inte byggt.
2. **Ska Tester-migrationen tillämpas på Dev?** Philip godkänner.
3. **Ska hostingbrytaren i Dev stå på?** Edwin eller Philip.
