# FIGLO — Train. Then glow. ✦

FIGLO is India's fitness-first, glamour-always marketplace (figlo.in). This repository is the complete commercial stack:

- **Storefront.** Mobile login with a WhatsApp code, Google sign-in and email sign-in.
- **Checkout.** Stock is reserved while the shopper pays, and Razorpay takes the payment.
- **Fulfilment.** Shiprocket books couriers and sends tracking updates; there is a public tracking page.
- **After-sales.** Cancellations, returns and refunds.
- **Customer messages.** WhatsApp and email at every step.
- **Back office.** Separate access for admin, ops and brand partners.
- **Reliability.** Queues with retries, a dead letter queue, payment reconciliation, SLA checks, an audit log and alerts.

© 2026 Khushboo Kumari. All rights reserved.

---

## Architecture

```mermaid
flowchart LR
  subgraph Clients
    W[Website figlo.in]:::c
    A[Back office /admin]:::c
    M[Expo app]:::c
  end
  subgraph Render["Render — Singapore"]
    S[Node server<br/>API · static site · admin]
    Q[(Job queue<br/>outbox in Postgres)]
    K[Scheduler<br/>holds · reconcile · SLA · tracking]
    DB[(PostgreSQL)]
  end
  RZ[Razorpay]:::x
  SR[Shiprocket<br/>Delhivery · Bluedart · …]:::x
  WA[WhatsApp Cloud API]:::x
  RS[Resend email]:::x
  G[Google Sign-In]:::x
  OPS[Slack / Google Chat<br/>Sentry]:::x
  W & A & M --> S
  S <--> DB
  S --> Q --> S
  K --> DB
  S <-- payments + webhooks --> RZ
  S <-- bookings + tracking webhooks --> SR
  S -- templates / receipts --> WA
  S --> RS
  S --> G
  S -. alerts .-> OPS
  classDef c fill:#111010,color:#fff,stroke:#111010
  classDef x fill:#f7e9ec,stroke:#c45a7c
```

The app is a **modular monolith**: one Node process and one PostgreSQL database. There is no Redis to pay for or babysit.

- **Queue.** Jobs live in a Postgres table (`jobs`) and are written in the *same transaction* as the business change. A confirmed order and its "send WhatsApp" job therefore exist together or not at all. Workers claim jobs with `FOR UPDATE SKIP LOCKED`.
- **Locking.** Scheduled tasks use advisory locks, so you can run several web instances safely.
- **Dependencies.** The only npm dependency is `pg`.

### Order lifecycle

```mermaid
stateDiagram-v2
  [*] --> PENDING_PAYMENT: checkout (stock held 15 min)
  PENDING_PAYMENT --> CONFIRMED: payment captured
  PENDING_PAYMENT --> EXPIRED: hold ran out
  PENDING_PAYMENT --> CANCELLED: customer cancels
  EXPIRED --> CONFIRMED: late payment & stock free
  EXPIRED --> CANCELLED: late payment & sold out → auto refund
  CONFIRMED --> PROCESSING: courier booked / AWB entered
  PROCESSING --> PARTIALLY_SHIPPED: one brand's parcel picked up
  PROCESSING --> SHIPPED
  PARTIALLY_SHIPPED --> SHIPPED
  SHIPPED --> DELIVERED
  SHIPPED --> RTO: undeliverable
  RTO --> CANCELLED: back in warehouse → restock + refund
  CONFIRMED --> CANCELLED: cancel before pickup → restock + refund
  PROCESSING --> CANCELLED
  DELIVERED --> [*]: returns run separately (request → pickup → QC → refund)
```

### How "zero overselling, zero lost orders" is enforced
| Risk | Guard |
|---|---|
| Two people buy the last unit | Stock rows are locked in a fixed order (`FOR UPDATE`) and `CHECK (reserved <= on_hand)` in the database. Tested with 25 shoppers racing for 5 units. |
| Double click / network retry at checkout | Idempotency key per checkout, plus `UNIQUE (user_id, idempotency_key)` |
| Paid but the browser closed / webhook lost | Signed webhook, browser verification, **and** a 5-minute reconciliation against Razorpay |
| Paid after the hold expired | Re-takes the stock if it is free; otherwise cancels and refunds in full automatically |
| Paid twice | The second payment is recorded and auto-refunded |
| Refund retried twice | Razorpay `X-Refund-Idempotency` key, and `CHECK (refunded <= amount)` in the database |
| WhatsApp / email provider down | Durable queue: exponential backoff, then the dead letter queue, an ops alert and a one-click retry in admin |
| Courier webhooks stop | Hourly tracking pull, plus 48-hour "no scan" alerts with an automatic customer update |
| Brand doesn't ship | Per-brand dispatch SLA: an alert to ops and a "delayed" message to the customer |
| Someone tampers with history | `audit_logs` is append-only, enforced by a database trigger |

---

## Run it on your Mac

You need **Node 20+** and **PostgreSQL**. The easiest way to get Postgres is
[Postgres.app](https://postgresapp.com), or `brew install postgresql@16 && brew services start postgresql@16`.

```bash
cd ~/Downloads/figlo
createdb figlo
cp .env.example .env            # then edit DATABASE_URL if your Postgres user differs
npm install
npm start                       # → http://localhost:3000   (tables + catalogue are created automatically)
```

Without Razorpay keys, local checkout runs in **demo mode**. Without WhatsApp keys, the login code is shown on screen
(local only) and messages are written to the terminal.

To make yourself admin: sign up on the site, then run `npm run make-admin -- you@example.com` and open **/admin**.

### Tests
```bash
createdb figlo_test
TEST_DATABASE_URL=postgres://localhost/figlo_test npm test
```

The suite has 18 end-to-end tests. They run against a real server and real Postgres, with mocked Razorpay, Shiprocket,
WhatsApp, Resend and Google. They cover:
- checkout, idempotent retries and payment webhooks
- the 25-shopper race for 5 units
- late payments, failed payments and reconciliation
- courier booking and tracking
- returns with QC and refunds, and cancellations
- OTP login, WhatsApp receipts, the dead letter queue and email retries
- the SLA watchdog
- brand scoping, CSRF protection, session revocation and the immutable audit log
- the admin back office

---

## Put it online (Render)

1. **Push to GitHub.** The `.env` file is ignored and never uploaded.
   ```bash
   cd ~/Downloads/figlo
   git init && git add . && git commit -m "FIGLO v2: commerce platform"
   git branch -M main
   git remote add origin https://github.com/<you>/figlo.git
   git push -u origin main
   ```
   If the repo already exists from v1, replace the files instead, then run:
   ```bash
   git add -A && git commit -m "FIGLO v2" && git push
   ```
2. **Create the services.** On Render, go to **New → Blueprint** and pick the repo. `render.yaml` creates both:
   - the **Postgres database** (basic-256mb, about $6/month)
   - the **web service** (starter, about $7/month)

   Delete the old v1 service and its disk after the switch.
3. **Fill in the environment variables** that the blueprint asks for (see `.env.example`). The minimum to sell:
   - `RAZORPAY_*` (live keys after KYC)
   - `ADMIN_EMAILS`
   - `RESEND_API_KEY`
   - your business details
4. **Connect the domain.** Under **Settings → Custom domains**, add `figlo.in` and `www.figlo.in`, then copy the DNS records into GoDaddy.
5. **Make yourself admin.** Sign up on figlo.in, then in **Render → Shell** run `npm run make-admin -- you@figlo.in`.

### Go-live checklist
| # | Task | Where |
|---|---|---|
| 1 | Razorpay KYC → live keys. Add webhook `https://figlo.in/api/hooks/razorpay` with events `payment.captured`, `payment.failed`, `order.paid`, `refund.processed`, `refund.failed`, and put its secret in `RAZORPAY_WEBHOOK_SECRET` | Razorpay Dashboard |
| 2 | Resend: add domain `figlo.in`, add its DNS records in GoDaddy, set `RESEND_API_KEY` | resend.com |
| 3 | Shiprocket: create an API user. Add a pickup location per brand (Admin → Brands → pickup nickname). Add webhook `https://figlo.in/api/hooks/logistics` with `x-api-key` = `SHIPROCKET_WEBHOOK_TOKEN`. Set `RETURN_WAREHOUSE_*` | Shiprocket → Settings → API |
| 4 | WhatsApp: verify the business, register the number, create the 10 templates in `docs/WHATSAPP_TEMPLATES.md`, connect the webhook | Meta Business Manager |
| 5 | Google Sign-In: create an OAuth **Web** client with authorised origin `https://figlo.in`, then set `GOOGLE_CLIENT_IDS` | Google Cloud Console |
| 6 | Alerts: Slack or Google Chat incoming webhook → `OPS_ALERT_WEBHOOK_URL`. Optional: `SENTRY_DSN` | Slack / Google Chat |
| 7 | Business details for receipts and GST: `BUSINESS_LEGAL_NAME`, `BUSINESS_GSTIN`, `BUSINESS_ADDRESS`, `BUSINESS_STATE`, plus HSN codes and GST % per product in Admin → Products | Render env |
| 8 | Real stock counts: Admin → Inventory (the seed gives every size 25 units) | /admin |
| 9 | Legal pages are live at `/terms-and-conditions`, `/privacy-policy`, `/return-refund-policy`, `/shipping-policy`, `/grievance-redressal`, `/contact`. Fill `BUSINESS_CIN`, `BUSINESS_ADDRESS`, `SUPPORT_PHONE`, `BUSINESS_GSTIN` so the footer disclosure is complete; have a lawyer/CA review the text. Register as a National Consumer Helpline convergence partner (mandatory from 1 Jan 2027). Grievances & DPDP data requests arrive in Admin → Grievances & data. | Render env + /admin |
| 10 | **Rotate the API keys** that were shared in chat earlier (Razorpay test secret, Google Maps, Unsplash) | Each dashboard |

Each integration is optional at boot. **Admin → Dashboard** shows a yellow banner for anything not yet configured. In
production the server refuses to start without `DATABASE_URL` and a strong `APP_SECRET`. It also refuses demo
payments, and refuses Razorpay test keys unless `ALLOW_TEST_PAYMENTS=1` is set (use that for a staging site).

---

## Project layout
```
server/
  server.js            HTTP server, security headers, CSRF/origin checks, error handling, boot
  routes.js            every endpoint (store, auth, orders, webhooks, admin)
  config.js            env loading + validation
  db/                  pool, transactions, migrations (001_init.sql), seed from data.js
  lib/                 queue (outbox), audit, alerts (Slack/Sentry), http utils, JSON logging
  providers/           razorpay, shiprocket, whatsapp, email (Resend), google
  services/            orders (cart, checkout, payments), shipping, returns, refunds, notify,
                       auth, catalog, views, admin, watchdog (scheduler)
  scripts/make-admin.js
public/                storefront (index.html, js/app.js, css) + back office (admin.html, js/admin.js)
test/                  end-to-end tests + provider mocks
docs/                  BUSINESS_MODEL.md, OPERATIONS.md, WHATSAPP_TEMPLATES.md
```

## API for the mobile app
The Expo app can use the same API. Send `X-Figlo-Client: app`: sign-in responses then return a `token`, which the app
sends as `Authorization: Bearer <token>`. Sessions are revocable from the website ("Log out of all devices").
Main endpoints:

| Area | Endpoints |
|---|---|
| Sign-in | `POST /api/auth/otp/send`, `POST /api/auth/otp/verify`, `POST /api/auth/google` |
| Catalogue | `GET /api/products` |
| Bag | `GET/POST /api/cart` |
| Checkout | `POST /api/checkout` (+ `idempotencyKey`), `POST /api/checkout/verify` |
| Orders | `GET /api/orders`, `GET /api/orders/:number`, `POST /api/orders/:number/cancel`, `POST /api/orders/:number/returns` |
| Tracking | `GET /api/track/:awb` |
