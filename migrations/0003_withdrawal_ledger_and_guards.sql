-- EVERREACH COMPANY WITHDRAWAL LEDGER AND SAFEGUARDS

CREATE TABLE IF NOT EXISTS company_withdrawal_ledger (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    withdrawal_id INTEGER NOT NULL,
    company_id INTEGER NOT NULL,
    wallet_id INTEGER NOT NULL,
    event_type TEXT NOT NULL CHECK (
        event_type IN (
            'requested',
            'approved',
            'rejected',
            'processing',
            'paid',
            'failed'
        )
    ),
    amount_minor INTEGER NOT NULL CHECK (amount_minor > 0),
    currency TEXT NOT NULL CHECK (length(currency) = 3),
    actor_email TEXT,
    details TEXT,
    created_at TEXT NOT NULL,
    FOREIGN KEY (withdrawal_id) REFERENCES company_withdrawals(id),
    FOREIGN KEY (company_id) REFERENCES companies(id),
    FOREIGN KEY (wallet_id) REFERENCES company_wallets(id)
);

CREATE INDEX IF NOT EXISTS idx_withdrawal_ledger_withdrawal
ON company_withdrawal_ledger(withdrawal_id, created_at);

CREATE INDEX IF NOT EXISTS idx_withdrawal_ledger_company
ON company_withdrawal_ledger(company_id, created_at);

-- A withdrawal can only be requested against the company's
-- existing approved account and matching wallet.

CREATE TRIGGER IF NOT EXISTS withdrawal_validate_insert
BEFORE INSERT ON company_withdrawals
BEGIN
    SELECT CASE WHEN NOT EXISTS (
        SELECT 1
        FROM company_wallets w
        JOIN companies c ON c.id = NEW.company_id
        WHERE w.id = NEW.wallet_id
          AND w.company_id = NEW.company_id
          AND w.currency = NEW.currency
          AND c.verification_status = 'approved'
          AND w.available_balance_minor >= NEW.amount_minor
    )
    THEN RAISE(ABORT, 'Company is not approved or wallet funds are insufficient')
    END;
END;

-- Reserve the funds and record the request atomically.

CREATE TRIGGER IF NOT EXISTS withdrawal_after_insert
AFTER INSERT ON company_withdrawals
BEGIN
    UPDATE company_wallets
    SET available_balance_minor = available_balance_minor - NEW.amount_minor,
        reserved_balance_minor = reserved_balance_minor + NEW.amount_minor,
        updated_at = NEW.requested_at
    WHERE id = NEW.wallet_id;

    INSERT INTO company_withdrawal_ledger (
        withdrawal_id, company_id, wallet_id, event_type,
        amount_minor, currency, actor_email, details, created_at
    )
    SELECT
        NEW.id, NEW.company_id, NEW.wallet_id, 'requested',
        NEW.amount_minor, NEW.currency, c.owner_email,
        NEW.request_note, NEW.requested_at
    FROM companies c
    WHERE c.id = NEW.company_id;
END;

-- Original financial request details must never be changed.

CREATE TRIGGER IF NOT EXISTS withdrawal_prevent_financial_edits
BEFORE UPDATE OF
    company_id, wallet_id, amount_minor, currency, idempotency_key
ON company_withdrawals
WHEN NEW.company_id <> OLD.company_id
  OR NEW.wallet_id <> OLD.wallet_id
  OR NEW.amount_minor <> OLD.amount_minor
  OR NEW.currency <> OLD.currency
  OR NEW.idempotency_key <> OLD.idempotency_key
BEGIN
    SELECT RAISE(ABORT, 'Original withdrawal details cannot be changed');
END;

-- Only valid withdrawal status transitions are allowed.

CREATE TRIGGER IF NOT EXISTS withdrawal_validate_status
BEFORE UPDATE OF status ON company_withdrawals
WHEN NEW.status <> OLD.status
BEGIN
    SELECT CASE WHEN NOT (
        (OLD.status = 'pending' AND NEW.status IN ('approved', 'rejected'))
    )
    THEN RAISE(ABORT, 'Only pending withdrawals can be approved or rejected')
    END;

    SELECT CASE WHEN NEW.status = 'rejected'
    AND NOT EXISTS (
        SELECT 1
        FROM company_wallets
        WHERE id = OLD.wallet_id
        AND reserved_balance_minor >= OLD.amount_minor
    )
    THEN RAISE(ABORT, 'Insufficient reserved withdrawal funds')
    END;
END;

-- Release reserved funds after rejection or failure.
-- Consume reserved funds only after confirmed payout.

CREATE TRIGGER IF NOT EXISTS withdrawal_after_status_change
AFTER UPDATE OF status ON company_withdrawals
WHEN NEW.status <> OLD.status
BEGIN
    UPDATE company_wallets
    SET reserved_balance_minor = reserved_balance_minor - NEW.amount_minor,
        available_balance_minor = available_balance_minor
            + CASE
                WHEN NEW.status IN ('rejected', 'failed')
                THEN NEW.amount_minor
                ELSE 0
              END,
        updated_at = COALESCE(NEW.processed_at, NEW.reviewed_at, NEW.requested_at)
    WHERE id = NEW.wallet_id
      AND NEW.status IN ('rejected', 'failed', 'paid');

    INSERT INTO company_withdrawal_ledger (
        withdrawal_id, company_id, wallet_id, event_type,
        amount_minor, currency, actor_email, details, created_at
    )
    VALUES (
        NEW.id,
        NEW.company_id,
        NEW.wallet_id,
        NEW.status,
        NEW.amount_minor,
        NEW.currency,
        CASE
            WHEN NEW.status IN ('approved', 'rejected')
            THEN NEW.reviewed_by
            ELSE NEW.payout_provider
        END,
        CASE
            WHEN NEW.status = 'rejected' THEN NEW.rejection_reason
            WHEN NEW.status = 'failed' THEN NEW.failure_reason
            ELSE NEW.provider_payout_reference
        END,
        COALESCE(NEW.processed_at, NEW.reviewed_at, NEW.requested_at)
    );
END;

-- The withdrawal ledger is append-only.

CREATE TRIGGER IF NOT EXISTS withdrawal_ledger_prevent_update
BEFORE UPDATE ON company_withdrawal_ledger
BEGIN
    SELECT RAISE(ABORT, 'Withdrawal ledger entries cannot be changed');
END;

CREATE TRIGGER IF NOT EXISTS withdrawal_ledger_prevent_delete
BEFORE DELETE ON company_withdrawal_ledger
BEGIN
    SELECT RAISE(ABORT, 'Withdrawal ledger entries cannot be deleted');
END;
