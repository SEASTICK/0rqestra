# Betalning med Stripe (testläge)

Status: byggd och provad lokalt (PostgreSQL 16, enhetstester, och Stripes officiella `stripe-mock`). **Inte driftsatt,
och bara i testläge.** Riktiga betalningar går inte att slå på av misstag: funktionen vägrar nycklar som inte är
testnycklar, och den vägrar händelser från live-läge.

## Kedjan

| Steg | Vad som händer | Var |
|---|---|---|
| Registrering | Ett nytt konto får Free och Free-krediter (kalendermånad). | `gateway_account` |
| Uppgradering | Kunden väljer plan och period (månad eller år) i AI & Billing och klickar Upgrade. Appen skickar bara plan-id och period. | `AddAI.jsx`, `orqestra-ai:checkout` |
| Stripe Checkout | Servern skapar kunden (en per konto) och Checkout med **sitt eget** pris-id. Returadressen ställs in på servern. | `supabase/functions/billing` |
| Verifierad betalning | Stripes webhook har signaturen kontrollerad. Händelsen hämtas igen från Stripe, och abonnemang, faktura och debitering läses från Stripe, inte ur händelsen. Varje händelse hanteras en gång. | `core.ts` `webhook`, `handleEvent` |
| Krediter | Fakturan för en ny period sätter saldot till planens månadskrediter, en gång per faktura (`credit_ledger.source_id`). En uppgradering mitt i en period ger skillnaden direkt. Returnsidan efter betalning ger aldrig krediter. | `billing_invoice_paid`, `billing_sync_subscription` |
| Användning | Gatewayen drar från samma saldo i webben och i skrivbordsappen. Kostnadsspärrarna är oförändrade. | `gateway_reserve` |
| Förnyelse | Nästa faktura (`subscription_cycle`) sätter saldot till månadskrediterna igen. Oanvända krediter följer inte med. Årsplaner får månadskrediter varje månad. | `billing_invoice_paid`, `private.billing_renew_yearly` |
| Misslyckad betalning | Planen behålls medan Stripe försöker igen (`past_due`). Kunden ser en varning. | `subscriptionNote` |
| Uppsägning | Görs i Stripes kundportal (Manage subscription) och gäller vid periodens slut. Därefter Free. | `billing_sync_subscription` |
| Återbetalning | Görs **bara** av admin i Stripes Dashboard. Webhooken drar då av motsvarande andel av krediterna, aldrig under noll. | `charge.refunded`, `billing_refund` |

En nedgradering gäller från nästa faktura, och krediter som redan getts står kvar till dess.

## Nycklar: minsta behörighet, admin skilt från betalflödet

Den publika funktionen kan inte återbetala, ändra produkter eller priser, eller säga upp abonnemang.

**Nyckel för funktionen** (`STRIPE_SECRET_KEY`, en begränsad `rk_test_…`):

| Resurs | Behörighet |
|---|---|
| Customers | Write (skapa kunden vid första köpet) |
| Checkout Sessions | Write |
| Customer portal | Write (skapa portalsessioner) |
| Subscriptions, Invoices, Charges, Events, Prices | Read |
| Allt annat | None |

**Adminnyckel** (`STRIPE_ADMIN_KEY`, en annan `rk_test_…`), bara för `tools/billing/stripe-setup.mjs` på Philips dator:
Products Write och Prices Write, samt Customer portal Write om portalen ska ställas in med skriptet. Återbetalningar
görs i Stripes Dashboard och behöver ingen nyckel.

Inget av detta hamnar i Git, i klienten eller i chatten.

## Priser och krediter går att ändra utan kod

1. Ändra `tools/billing/plans.json` (testvärden i dag: Free 0 och 1 USD i krediter, Pro 20 USD och 20 USD, Max
   100 USD och 100 USD, Business 300 USD och 300 USD; årspris tio gånger månadspriset).
2. Kör `node tools/billing/stripe-setup.mjs` med adminnyckeln. Skriptet skapar det som saknas i Stripe och skriver ut
   SQL (`billing_set_plan_config`) att klistra in i Supabase. Ett nytt belopp blir ett nytt pris i Stripe; befintliga
   abonnenter behåller sitt pris tills de byter plan.

## Prövat

- `supabase/functions/billing/billing.pg.test.ts` mot PostgreSQL 16 (10 tester): Free → Pro en gång, förnyelse,
  uppgradering och nedgradering, misslyckad betalning och slut, återbetalning en gång och aldrig under noll, årsplan
  månadsvis, ingen kalenderförnyelse för betalande, en kund per konto, händelser en gång, åtkomst (bara servern
  ändrar; var och en läser bara sin egen liggare), konfigurerbara priser.
- `core.test.ts` (10 tester): bara testnycklar; serverns pris oavsett vad klienten skickar; signatur och ålder;
  händelsen läses från Stripe; hela kedjan Free → Pro även när fakturan kommer först; ingen månadskredit för en
  faktura vid planbyte; förnyelse, uppsägning, misslyckad betalning, återbetalning; okända priser och live-händelser
  vägras.
- `stripe-mock.test.ts` och `tools/billing/stripe-setup.test.mjs` mot `stripe-mock`: alla anrop har parametrar som
  Stripe godtar (kund, Checkout, portal, produkter, priser, portalinställning).
- Gatewayens PG-tester (24) efter ändringen av `gateway_account`.
- SQL-blocket `supabase/deploy/commercial-20261212100000_billing_stripe.sql` kört två gånger mot en databas med alla
  tidigare migreringar och ett befintligt konto: kontot behålls oförändrat.
- **Inte prövat:** mot Stripes riktiga testläge (ingen nyckel ännu), webhooken på en publik adress, och kunddialogen
  i en riktig webbläsare med Checkout.

Lokalt utan publik adress: `BILLING_ACCEPT_EVENT_IDS=true` tar emot `{"id": "evt_…"}` utan signatur, eftersom händelsen
ändå hämtas från Stripe. Den inställningen används aldrig i Commercial.

## Driftsättning i testläge (Philip)

1. Kör `supabase/deploy/commercial-20261212100000_billing_stripe.sql` i SQL-redigeraren för Commercial.
2. Skapa de två begränsade testnycklarna enligt tabellerna ovan.
3. Kör `tools/billing/stripe-setup.mjs --portal` med adminnyckeln och klistra in SQL:en det skriver ut.
4. Sätt funktionens hemligheter och driftsätt den (se huvudet i `supabase/functions/billing/index.ts`).
5. Skapa webhooken i Stripe mot `https://pcvfhmoedimxzpvsybkh.supabase.co/functions/v1/billing/webhook` med händelserna
   `checkout.session.completed`, `customer.subscription.created`, `customer.subscription.updated`,
   `customer.subscription.deleted`, `invoice.paid`, `invoice.payment_failed` och `charge.refunded`. Sätt sedan
   `STRIPE_WEBHOOK_SECRET`.

Före den privata betan: bara **testare** (`billing_testers`) kan betala i testläge och få krediter av det. Varje
betalning och återbetalning sparas i `billing_payments` för adminpanelen. Dubbla och samtidiga händelser hanteras
en gång. Detaljerna står i `docs/beta-skydd.md`, och acceptanstestet i `docs/beta-acceptans.md`.

Kunden måste ha bekräftat sin e-postadress för att kunna betala. Det kräver att e-postutskick fungerar i Commercial
(egen SMTP). Det förbereds med Resend enligt `docs/epost.md`.

Moms, ångerrätt och EU:s regler för uppsägning utreds före live, enligt `docs/webb-0-plan.md` avsnitt 4.
