# FIGLO operations runbook

This is the day-to-day guide for whoever runs FIGLO's orders: the founder, ops staff and brand partners.

## Roles
| Role | Can do |
|---|---|
| **ADMIN** | Everything: refunds of any amount, coupons, users and roles, brands, audit log, override courier statuses |
| **OPS** | Orders, dispatch, cancellations, returns, stock, messages, jobs, webhooks |
| **BRAND_PARTNER** | Their brand only: their order lines, booking or entering AWBs for their parcels, their stock and products |
| **CUSTOMER** | The store |

To give someone a role, open **Admin → Users & roles**. They must have signed up on the site first.
The very first admin is created in one of two ways:
- Put your email in `ADMIN_EMAILS` and sign in with Google, or confirm your email address.
- Or run `npm run make-admin -- you@figlo.in` in Render's **Shell** tab.

## Daily routine (10 minutes)
1. **Dashboard.** Anything red needs action today.
2. **Orders → Needs dispatch.** Book the courier for each brand's parcel:
   - With Shiprocket: press *Book courier*.
   - Without it: press *Enter AWB manually*.
3. **Orders → SLA breached.** The customer has already received an automatic "delayed" message. Chase the brand.
4. **Returns.** Approve or reject requests. When a parcel arrives, mark it *Received*, then *QC pass* (this refunds and restocks automatically) or *QC fail*.
5. **Messages** and **Jobs.** Retry anything that failed once the cause is fixed, such as a template being approved or a provider being back up.

## What happens automatically
| When | FIGLO does |
|---|---|
| Shopper checks out | Holds the stock for 15 minutes. Nobody else can buy those units. |
| Payment is captured | Confirms the order, deducts stock, sends WhatsApp + email, and books the courier (if `SHIPROCKET_AUTO_SHIP=1`). |
| Payment fails | Sends a WhatsApp + email with a "complete payment" link while the hold lasts. |
| Hold runs out unpaid | Expires the order and releases the stock (checked every minute). |
| Paid after expiry | Confirms the order if stock is still free. Otherwise cancels and refunds in full automatically. |
| Browser closed / webhook lost | Every 5 minutes, asks Razorpay about unpaid orders and confirms any that were actually paid. |
| Courier scans | Shiprocket webhook updates the parcel and order status, and messages the customer at: shipped, out for delivery, delivered. |
| No courier scan for 48h, or past the expected date | Flags the parcel, alerts ops and messages the customer. |
| Brand misses its dispatch SLA | Flags the order, alerts ops and messages the customer. |
| Silent webhooks | Every hour, pulls tracking from Shiprocket for parcels with no update in 12h. |
| Message or refund fails | Retries with backoff: 15s → 30s → 1m → 2m → 4m… After the last attempt it goes to the dead letter queue and alerts ops. |

## Alerts (Slack / Google Chat)
Set `OPS_ALERT_WEBHOOK_URL` to an incoming-webhook URL. You will be alerted about:
- payment amount mismatches and unknown payments
- auto-refunds
- refunds that failed, or that are stuck for more than 7 days
- dead jobs and messages
- dispatch SLA breaches
- stalled parcels, NDR (failed delivery attempts), RTO and lost parcels
- returns with no pickup after 72 hours
- failing webhooks
- a daily low-stock list
- API error spikes (≥10 server errors in 5 minutes) and slow responses (p95 above 1.5 s)
- failing scheduled tasks

The same alert repeats at most once per 10 minutes, or once per day for SLA-type alerts.

## Errors and logs
- Every response carries an `X-Request-Id`. Customers see it in error messages as `traceId`. Search Render logs for that id to see the whole request.
- Logs are JSON lines, one per request plus events: `payment_reconciled`, `job_dead`, `ops_alert`…
- Set `SENTRY_DSN` to send both server and browser errors to Sentry with stack traces.
- **Admin → Audit log** is an append-only record. The database refuses to edit or delete its rows. It records every:
  - login (including failed attempts)
  - status change
  - refund
  - stock adjustment
  - role change

## Common situations
- **"I paid but the site says failed."** Check the order in Admin. Reconciliation confirms it within 5 minutes. If the stock was gone, it is refunded automatically. Either way the customer gets a message.
- **Customer wants to cancel.** Customers can cancel from their order page until the parcel is picked up. Ops can do it from the order page in Admin.
- **Courier returned the parcel (RTO).** When the parcel is back, open the order and press *Close RTO*. This restocks the items and refunds the customer.
- **Goodwill refund.** An ADMIN opens the order and uses *Issue refund*. Partial amounts are allowed.
- **Stock count.** Go to **Inventory** and set the counted number. You can't go below the units currently held in open checkouts. Every change is written to the history.

## Backups and restore
Render Postgres on a paid plan takes daily backups (Render → Database → Backups). Before big changes, run
`pg_dump $DATABASE_URL > figlo-$(date +%F).sql` from your Mac.
