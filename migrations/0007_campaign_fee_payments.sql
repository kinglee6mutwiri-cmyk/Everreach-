CREATE TABLE IF NOT EXISTS campaign_fee_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id INTEGER NOT NULL UNIQUE,
  company_id INTEGER NOT NULL,
  provider TEXT NOT NULL DEFAULT 'paypal'
    CHECK (provider = 'paypal'),
  currency TEXT NOT NULL DEFAULT 'USD'
    CHECK (currency = 'USD'),
  amount_usd_minor INTEGER NOT NULL
    CHECK (amount_usd_minor > 0),
  status TEXT NOT NULL DEFAULT 'order_created'
    CHECK (
      status IN (
        'order_created',
        'payer_approved',
        'captured',
        'failed',
        'refunded',
        'reversed'
      )
    ),
  paypal_order_id TEXT UNIQUE,
  paypal_capture_id TEXT UNIQUE,
  idempotency_key TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  captured_at TEXT,
  FOREIGN KEY (campaign_id) REFERENCES campaigns(id),
  FOREIGN KEY (company_id) REFERENCES companies(id)
);

CREATE INDEX IF NOT EXISTS idx_campaign_fee_payments_company
ON campaign_fee_payments(company_id, created_at);

CREATE INDEX IF NOT EXISTS idx_campaign_fee_payments_status
ON campaign_fee_payments(status, created_at);
