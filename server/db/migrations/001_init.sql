-- FIGLO commerce schema v1. Money is stored in paise (BIGINT). Times are TIMESTAMPTZ (UTC).
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- ───────────── identity ─────────────
CREATE TABLE brands (
  id                 SERIAL PRIMARY KEY,
  name               TEXT NOT NULL UNIQUE,
  slug               TEXT NOT NULL UNIQUE,
  world              TEXT NOT NULL CHECK (world IN ('fit','glow','figlo')),
  sla_dispatch_hours INT  NOT NULL DEFAULT 48 CHECK (sla_dispatch_hours BETWEEN 1 AND 720),
  pickup_location    TEXT,                         -- Shiprocket pickup nickname for this brand's warehouse
  contact_email      TEXT,
  is_active          BOOLEAN NOT NULL DEFAULT TRUE,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name              TEXT NOT NULL DEFAULT '',
  email             TEXT,
  email_verified_at TIMESTAMPTZ,
  phone             TEXT,                          -- E.164, e.g. +919876543210
  phone_verified_at TIMESTAMPTZ,
  google_sub        TEXT UNIQUE,
  password_hash     TEXT,
  role              TEXT NOT NULL DEFAULT 'CUSTOMER' CHECK (role IN ('CUSTOMER','BRAND_PARTNER','OPS','ADMIN')),
  brand_id          INT REFERENCES brands(id),
  whatsapp_opt_in   BOOLEAN NOT NULL DEFAULT TRUE,
  is_active         BOOLEAN NOT NULL DEFAULT TRUE,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT users_has_identity CHECK (email IS NOT NULL OR phone IS NOT NULL OR google_sub IS NOT NULL),
  CONSTRAINT users_brand_role CHECK (role <> 'BRAND_PARTNER' OR brand_id IS NOT NULL)
);
CREATE UNIQUE INDEX users_email_uq ON users (lower(email)) WHERE email IS NOT NULL;
CREATE UNIQUE INDEX users_phone_uq ON users (phone) WHERE phone IS NOT NULL;

-- Opaque session tokens (only the SHA-256 is stored) → instant revocation, works for web cookies and app bearer tokens.
CREATE TABLE sessions (
  id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id      UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash   TEXT NOT NULL UNIQUE,
  client       TEXT NOT NULL DEFAULT 'web',
  user_agent   TEXT,
  ip           TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at   TIMESTAMPTZ NOT NULL,
  revoked_at   TIMESTAMPTZ
);
CREATE INDEX sessions_user ON sessions (user_id) WHERE revoked_at IS NULL;

CREATE TABLE otp_challenges (
  phone        TEXT PRIMARY KEY,
  code_hash    TEXT NOT NULL,
  attempts     INT  NOT NULL DEFAULT 0,
  expires_at   TIMESTAMPTZ NOT NULL,
  last_sent_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  window_start TIMESTAMPTZ NOT NULL DEFAULT now(),
  sends_in_window INT NOT NULL DEFAULT 1
);

-- ───────────── catalogue & stock ─────────────
CREATE TABLE products (
  id           INT PRIMARY KEY,                   -- stable numeric ids used by the site and app
  slug         TEXT NOT NULL UNIQUE,
  kind         TEXT NOT NULL DEFAULT 'product' CHECK (kind IN ('product','service','event')),
  world        TEXT NOT NULL CHECK (world IN ('fit','glow')),
  brand_id     INT NOT NULL REFERENCES brands(id),
  name         TEXT NOT NULL,
  category     TEXT NOT NULL DEFAULT '',
  color        TEXT,
  hex          TEXT,
  price_paise  BIGINT NOT NULL CHECK (price_paise >= 0),
  mrp_paise    BIGINT CHECK (mrp_paise IS NULL OR mrp_paise >= price_paise),
  hsn          TEXT,
  gst_rate     NUMERIC(4,2) NOT NULL DEFAULT 18,
  tag          TEXT,
  fabric       TEXT,
  imgs         JSONB NOT NULL DEFAULT '[]',
  description  TEXT NOT NULL DEFAULT '',
  feel         JSONB NOT NULL DEFAULT '[]',
  fit          TEXT,
  meta         JSONB NOT NULL DEFAULT '{}',
  returnable   BOOLEAN NOT NULL DEFAULT TRUE,
  is_active    BOOLEAN NOT NULL DEFAULT TRUE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX products_world_cat ON products (world, category) WHERE is_active;
CREATE INDEX products_brand ON products (brand_id);

CREATE TABLE variants (
  id              BIGSERIAL PRIMARY KEY,
  product_id      INT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  sku             TEXT NOT NULL UNIQUE,
  size            TEXT,                            -- NULL for one-size items
  weight_grams    INT NOT NULL DEFAULT 400 CHECK (weight_grams > 0),
  track_inventory BOOLEAN NOT NULL DEFAULT TRUE,   -- services/events: false (unlimited)
  is_active       BOOLEAN NOT NULL DEFAULT TRUE,
  sort            INT NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX variants_product_size ON variants (product_id, coalesce(size, ''));

-- available = on_hand - reserved. Constraints make overselling impossible even if application code is wrong.
CREATE TABLE inventory (
  variant_id          BIGINT PRIMARY KEY REFERENCES variants(id) ON DELETE CASCADE,
  on_hand             INT NOT NULL DEFAULT 0 CHECK (on_hand >= 0),
  reserved            INT NOT NULL DEFAULT 0 CHECK (reserved >= 0),
  low_stock_threshold INT NOT NULL DEFAULT 3,
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT inventory_not_oversold CHECK (reserved <= on_hand)
);

CREATE TABLE inventory_movements (
  id             BIGSERIAL PRIMARY KEY,
  variant_id     BIGINT NOT NULL REFERENCES variants(id),
  delta_on_hand  INT NOT NULL DEFAULT 0,
  delta_reserved INT NOT NULL DEFAULT 0,
  reason         TEXT NOT NULL,                  -- HOLD, RELEASE, SALE, CANCEL_RESTOCK, RETURN_RESTOCK, ADJUST, SEED
  ref            TEXT,
  actor          TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX inventory_movements_variant ON inventory_movements (variant_id, created_at DESC);

-- ───────────── cart & coupons ─────────────
CREATE TABLE carts (
  owner      TEXT PRIMARY KEY,                   -- 'u:<user uuid>' or 'g:<guest id>'
  coupon     TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE cart_items (
  owner      TEXT NOT NULL REFERENCES carts(owner) ON DELETE CASCADE ON UPDATE CASCADE,
  variant_id BIGINT NOT NULL REFERENCES variants(id),
  qty        INT NOT NULL CHECK (qty BETWEEN 1 AND 10),
  added_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (owner, variant_id)
);

CREATE TABLE coupons (
  code           TEXT PRIMARY KEY,
  type           TEXT NOT NULL CHECK (type IN ('pct','flat','ship')),
  value          INT  NOT NULL DEFAULT 0 CHECK (value >= 0),
  min_paise      BIGINT NOT NULL DEFAULT 0,
  world          TEXT CHECK (world IN ('fit','glow')),
  student        BOOLEAN NOT NULL DEFAULT FALSE,
  label          TEXT NOT NULL,
  max_uses       INT,
  per_user_limit INT,
  used_count     INT NOT NULL DEFAULT 0,
  starts_at      TIMESTAMPTZ,
  ends_at        TIMESTAMPTZ,
  is_active      BOOLEAN NOT NULL DEFAULT TRUE,
  is_public      BOOLEAN NOT NULL DEFAULT TRUE,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- ───────────── orders & payments ─────────────
CREATE SEQUENCE order_seq START 10001;
CREATE TABLE orders (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  number            TEXT NOT NULL UNIQUE,         -- FG-10001
  user_id           UUID NOT NULL REFERENCES users(id),
  idempotency_key   TEXT NOT NULL,
  status            TEXT NOT NULL CHECK (status IN ('PENDING_PAYMENT','EXPIRED','CONFIRMED','PROCESSING','PARTIALLY_SHIPPED','SHIPPED','DELIVERED','RTO','CANCELLED')),
  payment_mode      TEXT NOT NULL CHECK (payment_mode IN ('RAZORPAY','FREE','DEMO')),
  subtotal_paise    BIGINT NOT NULL CHECK (subtotal_paise >= 0),
  discount_paise    BIGINT NOT NULL DEFAULT 0 CHECK (discount_paise >= 0),
  shipping_paise    BIGINT NOT NULL DEFAULT 0 CHECK (shipping_paise >= 0),
  total_paise       BIGINT NOT NULL CHECK (total_paise >= 0),
  coupon            TEXT REFERENCES coupons(code),
  address           JSONB NOT NULL DEFAULT '{}',
  email             TEXT,
  phone             TEXT,
  whatsapp_opt_in   BOOLEAN NOT NULL DEFAULT TRUE,
  razorpay_order_id TEXT UNIQUE,
  hold_expires_at   TIMESTAMPTZ,
  placed_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  confirmed_at      TIMESTAMPTZ,
  cancelled_at      TIMESTAMPTZ,
  cancel_reason     TEXT,
  delivered_at      TIMESTAMPTZ,
  sla_breached_at   TIMESTAMPTZ,
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT orders_idem UNIQUE (user_id, idempotency_key),
  CONSTRAINT orders_total CHECK (total_paise = subtotal_paise - discount_paise + shipping_paise)
);
CREATE INDEX orders_user ON orders (user_id, placed_at DESC);
CREATE INDEX orders_status ON orders (status, placed_at);
CREATE INDEX orders_pending ON orders (hold_expires_at) WHERE status = 'PENDING_PAYMENT';

CREATE TABLE order_items (
  id             BIGSERIAL PRIMARY KEY,
  order_id       UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  product_id     INT NOT NULL REFERENCES products(id),
  variant_id     BIGINT NOT NULL REFERENCES variants(id),
  brand_id       INT NOT NULL REFERENCES brands(id),
  kind           TEXT NOT NULL,
  name           TEXT NOT NULL,
  size           TEXT,
  sku            TEXT NOT NULL,
  img            TEXT,
  unit_paise     BIGINT NOT NULL CHECK (unit_paise >= 0),
  qty            INT NOT NULL CHECK (qty > 0),
  line_paise     BIGINT NOT NULL CHECK (line_paise >= 0),
  discount_paise BIGINT NOT NULL DEFAULT 0 CHECK (discount_paise >= 0),  -- this line's share of the order discount (for exact refunds)
  returnable     BOOLEAN NOT NULL DEFAULT TRUE,
  shippable      BOOLEAN NOT NULL DEFAULT TRUE,
  returned_qty   INT NOT NULL DEFAULT 0 CHECK (returned_qty >= 0),
  CONSTRAINT order_items_returned CHECK (returned_qty <= qty)
);
CREATE INDEX order_items_order ON order_items (order_id);
CREATE INDEX order_items_brand ON order_items (brand_id);

-- Stock holds belong to an order (never "the user's latest hold").
CREATE TABLE stock_holds (
  id         BIGSERIAL PRIMARY KEY,
  order_id   UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  variant_id BIGINT NOT NULL REFERENCES variants(id),
  qty        INT NOT NULL CHECK (qty > 0),
  status     TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','COMMITTED','RELEASED')),
  expires_at TIMESTAMPTZ NOT NULL,
  UNIQUE (order_id, variant_id)
);
CREATE INDEX stock_holds_active ON stock_holds (expires_at) WHERE status = 'ACTIVE';

CREATE TABLE order_events (
  id          BIGSERIAL PRIMARY KEY,
  order_id    UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  from_status TEXT,
  to_status   TEXT,
  kind        TEXT NOT NULL DEFAULT 'STATUS',   -- STATUS, NOTE, PAYMENT, SHIPMENT, RETURN, REFUND
  note        TEXT,
  actor       TEXT,
  public      BOOLEAN NOT NULL DEFAULT TRUE,   -- shown on the customer's timeline
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX order_events_order ON order_events (order_id, created_at);

CREATE TABLE payments (
  id                 UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id           UUID NOT NULL REFERENCES orders(id),
  gateway            TEXT NOT NULL CHECK (gateway IN ('RAZORPAY','FREE','DEMO')),
  gateway_order_id   TEXT,
  gateway_payment_id TEXT UNIQUE,
  amount_paise       BIGINT NOT NULL CHECK (amount_paise >= 0),
  currency           TEXT NOT NULL DEFAULT 'INR',
  status             TEXT NOT NULL CHECK (status IN ('AUTHORIZED','CAPTURED','FAILED','REFUNDED','PARTIALLY_REFUNDED')),
  method             TEXT,
  error              TEXT,
  refunded_paise     BIGINT NOT NULL DEFAULT 0 CHECK (refunded_paise >= 0),
  raw                JSONB,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT payments_refund_cap CHECK (refunded_paise <= amount_paise)
);
CREATE INDEX payments_order ON payments (order_id);

-- ───────────── logistics & returns ─────────────
CREATE TABLE shipments (
  id                   UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id             UUID NOT NULL REFERENCES orders(id),
  brand_id             INT NOT NULL REFERENCES brands(id),
  direction            TEXT NOT NULL DEFAULT 'FORWARD' CHECK (direction IN ('FORWARD','RETURN')),
  return_id            UUID,
  provider             TEXT NOT NULL CHECK (provider IN ('SHIPROCKET','MANUAL')),
  provider_order_id    TEXT,
  provider_shipment_id TEXT,
  awb                  TEXT UNIQUE,
  courier              TEXT,
  tracking_url         TEXT,
  label_url            TEXT,
  status               TEXT NOT NULL DEFAULT 'CREATED' CHECK (status IN ('CREATED','AWB_ASSIGNED','PICKUP_SCHEDULED','PICKED_UP','IN_TRANSIT','OUT_FOR_DELIVERY','DELIVERED','UNDELIVERED','RTO_INITIATED','RTO_DELIVERED','CANCELLED','LOST')),
  last_event_at        TIMESTAMPTZ,
  edd                  TIMESTAMPTZ,
  delivered_at         TIMESTAMPTZ,
  delay_flagged_at     TIMESTAMPTZ,
  error                TEXT,
  created_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX shipments_order ON shipments (order_id);
CREATE INDEX shipments_active ON shipments (status, last_event_at) WHERE status IN ('AWB_ASSIGNED','PICKUP_SCHEDULED','PICKED_UP','IN_TRANSIT','OUT_FOR_DELIVERY','UNDELIVERED');
CREATE UNIQUE INDEX shipments_one_forward_per_brand ON shipments (order_id, brand_id) WHERE direction = 'FORWARD' AND status <> 'CANCELLED';

CREATE TABLE shipment_items (
  shipment_id   UUID NOT NULL REFERENCES shipments(id) ON DELETE CASCADE,
  order_item_id BIGINT NOT NULL REFERENCES order_items(id),
  qty           INT NOT NULL CHECK (qty > 0),
  PRIMARY KEY (shipment_id, order_item_id)
);

CREATE TABLE shipment_events (
  id          BIGSERIAL PRIMARY KEY,
  shipment_id UUID NOT NULL REFERENCES shipments(id) ON DELETE CASCADE,
  status      TEXT NOT NULL,
  raw_status  TEXT,
  location    TEXT,
  remarks     TEXT,
  event_at    TIMESTAMPTZ NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (shipment_id, raw_status, event_at)
);
CREATE INDEX shipment_events_ship ON shipment_events (shipment_id, event_at DESC);

CREATE SEQUENCE return_seq START 5001;
CREATE TABLE returns (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  number        TEXT NOT NULL UNIQUE,            -- RT-5001
  order_id      UUID NOT NULL REFERENCES orders(id),
  user_id       UUID NOT NULL REFERENCES users(id),
  status        TEXT NOT NULL DEFAULT 'REQUESTED' CHECK (status IN ('REQUESTED','APPROVED','REJECTED','PICKUP_SCHEDULED','PICKED_UP','RECEIVED','QC_PASSED','QC_FAILED','REFUND_INITIATED','REFUNDED','CANCELLED')),
  reason        TEXT NOT NULL,
  notes         TEXT,
  refund_paise  BIGINT NOT NULL DEFAULT 0 CHECK (refund_paise >= 0),
  restock       BOOLEAN NOT NULL DEFAULT TRUE,
  decided_by    TEXT,
  decision_note TEXT,
  pickup_flagged_at TIMESTAMPTZ,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX returns_order ON returns (order_id);
CREATE INDEX returns_status ON returns (status, updated_at);
ALTER TABLE shipments ADD CONSTRAINT shipments_return_fk FOREIGN KEY (return_id) REFERENCES returns(id);

CREATE TABLE return_items (
  return_id     UUID NOT NULL REFERENCES returns(id) ON DELETE CASCADE,
  order_item_id BIGINT NOT NULL REFERENCES order_items(id),
  qty           INT NOT NULL CHECK (qty > 0),
  refund_paise  BIGINT NOT NULL CHECK (refund_paise >= 0),
  PRIMARY KEY (return_id, order_item_id)
);

CREATE TABLE refunds (
  id                UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id          UUID NOT NULL REFERENCES orders(id),
  payment_id        UUID NOT NULL REFERENCES payments(id),
  return_id         UUID REFERENCES returns(id),
  amount_paise      BIGINT NOT NULL CHECK (amount_paise > 0),
  reason            TEXT NOT NULL,
  status            TEXT NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','INITIATED','PROCESSED','FAILED')),
  gateway_refund_id TEXT UNIQUE,
  error             TEXT,
  created_by        TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX refunds_order ON refunds (order_id);
CREATE INDEX refunds_open ON refunds (status, created_at) WHERE status IN ('PENDING','INITIATED');

-- ───────────── reliability: outbox queue, notifications, webhooks, audit ─────────────
-- Durable job queue (transactional outbox). Workers claim with FOR UPDATE SKIP LOCKED.
CREATE TABLE jobs (
  id           BIGSERIAL PRIMARY KEY,
  type         TEXT NOT NULL,
  payload      JSONB NOT NULL DEFAULT '{}',
  dedup_key    TEXT UNIQUE,
  status       TEXT NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED','RUNNING','DONE','DEAD')),
  attempts     INT NOT NULL DEFAULT 0,
  max_attempts INT NOT NULL DEFAULT 6,
  run_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  locked_at    TIMESTAMPTZ,
  locked_by    TEXT,
  last_error   TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX jobs_ready ON jobs (run_at) WHERE status = 'QUEUED';
CREATE INDEX jobs_running ON jobs (locked_at) WHERE status = 'RUNNING';
CREATE INDEX jobs_dead ON jobs (updated_at DESC) WHERE status = 'DEAD';

CREATE TABLE notifications (
  id                  UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  dedup_key           TEXT NOT NULL UNIQUE,
  event               TEXT NOT NULL,
  channel             TEXT NOT NULL CHECK (channel IN ('WHATSAPP','EMAIL')),
  recipient           TEXT NOT NULL,
  user_id             UUID REFERENCES users(id),
  order_id            UUID REFERENCES orders(id),
  template            TEXT NOT NULL,
  params              JSONB NOT NULL DEFAULT '{}',
  status              TEXT NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED','SENT','DELIVERED','READ','FAILED','DEAD','SKIPPED')),
  provider            TEXT,
  provider_message_id TEXT UNIQUE,
  attempts            INT NOT NULL DEFAULT 0,
  last_error          TEXT,
  sent_at             TIMESTAMPTZ,
  delivered_at        TIMESTAMPTZ,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX notifications_order ON notifications (order_id, created_at);
CREATE INDEX notifications_problem ON notifications (updated_at DESC) WHERE status IN ('FAILED','DEAD');

CREATE TABLE webhook_events (
  id          BIGSERIAL PRIMARY KEY,
  source      TEXT NOT NULL,                    -- RAZORPAY, SHIPROCKET, WHATSAPP
  event_id    TEXT NOT NULL,
  event_type  TEXT,
  signature_ok BOOLEAN NOT NULL,
  payload     JSONB NOT NULL,
  status      TEXT NOT NULL DEFAULT 'RECEIVED' CHECK (status IN ('RECEIVED','PROCESSED','IGNORED','FAILED','REJECTED')),
  error       TEXT,
  received_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  processed_at TIMESTAMPTZ,
  UNIQUE (source, event_id)
);
CREATE INDEX webhook_events_problem ON webhook_events (received_at DESC) WHERE status IN ('FAILED','REJECTED');

CREATE TABLE audit_logs (
  id          BIGSERIAL PRIMARY KEY,
  trace_id    TEXT,
  actor_type  TEXT NOT NULL CHECK (actor_type IN ('USER','STAFF','SYSTEM','WEBHOOK','CRON')),
  actor_id    TEXT,
  action      TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id   TEXT NOT NULL,
  before      JSONB,
  after       JSONB,
  ip          TEXT,
  user_agent  TEXT,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX audit_entity ON audit_logs (entity_type, entity_id, created_at DESC);
CREATE INDEX audit_action ON audit_logs (action, created_at DESC);
CREATE INDEX audit_actor ON audit_logs (actor_id, created_at DESC);
-- Audit rows are append-only.
CREATE FUNCTION audit_logs_immutable() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'audit_logs is append-only'; END $$;
CREATE TRIGGER audit_logs_no_update BEFORE UPDATE OR DELETE ON audit_logs FOR EACH ROW EXECUTE FUNCTION audit_logs_immutable();

-- ───────────── community & content ─────────────
CREATE TABLE reviews (
  id         TEXT PRIMARY KEY,
  product_id INT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  user_id    UUID REFERENCES users(id) ON DELETE SET NULL,
  name       TEXT NOT NULL,
  rating     INT NOT NULL CHECK (rating BETWEEN 1 AND 5),
  title      TEXT NOT NULL,
  body       TEXT NOT NULL,
  tags       JSONB NOT NULL DEFAULT '[]',
  fit        NUMERIC(3,2) NOT NULL DEFAULT 0.5,
  verified   BOOLEAN NOT NULL DEFAULT FALSE,
  sample     BOOLEAN NOT NULL DEFAULT FALSE,
  up         INT NOT NULL DEFAULT 0,
  down       INT NOT NULL DEFAULT 0,
  is_visible BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX reviews_product ON reviews (product_id) WHERE is_visible;
CREATE UNIQUE INDEX reviews_one_per_user ON reviews (product_id, user_id) WHERE user_id IS NOT NULL;
CREATE TABLE review_votes (
  review_id TEXT NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
  voter     TEXT NOT NULL,
  dir       TEXT NOT NULL CHECK (dir IN ('up','down')),
  PRIMARY KEY (review_id, voter)
);
CREATE TABLE wishlist (
  user_id    UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  product_id INT NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, product_id)
);
CREATE TABLE follows (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name    TEXT NOT NULL,
  PRIMARY KEY (user_id, name)
);
CREATE TABLE form_submissions (
  id         BIGSERIAL PRIMARY KEY,
  type       TEXT NOT NULL,
  email      TEXT NOT NULL,
  ref        TEXT NOT NULL DEFAULT '',
  name       TEXT, org TEXT, city TEXT, msg TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (type, email, ref)
);
