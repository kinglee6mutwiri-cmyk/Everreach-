CREATE TABLE IF NOT EXISTS advertisements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company_id INTEGER NOT NULL,
  title TEXT CHECK(title IS NULL OR length(title) BETWEEN 1 AND 60),
  category TEXT,
  target_location TEXT DEFAULT 'All Locations',
  description TEXT CHECK(description IS NULL OR length(description) BETWEEN 1 AND 150),
  image_url TEXT,
  image_public_id TEXT,
  destination_url TEXT,
  cta_label TEXT CHECK(
    cta_label IS NULL OR cta_label IN (
      'Shop Now',
      'Learn More',
      'Chat on WhatsApp',
      'Contact Us',
      'Book Now'
    )
  ),
  compliance_confirmed INTEGER NOT NULL DEFAULT 0
    CHECK(compliance_confirmed IN (0, 1)),
  status TEXT NOT NULL DEFAULT 'draft'
    CHECK(status IN (
      'draft',
      'pending_payment',
      'pending_review',
      'approved',
      'rejected',
      'paused',
      'completed'
    )),
  package_id INTEGER,
  rejection_reason TEXT,
  submitted_at TEXT,
  approved_at TEXT,
  starts_at TEXT,
  ends_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  FOREIGN KEY (company_id) REFERENCES companies(id)
);

CREATE INDEX IF NOT EXISTS idx_advertisements_company
ON advertisements(company_id, updated_at);

CREATE INDEX IF NOT EXISTS idx_advertisements_status
ON advertisements(status, created_at);
