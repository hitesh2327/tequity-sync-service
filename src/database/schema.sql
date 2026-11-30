-- PostgreSQL Schema for Tequity Two-Way Sync

CREATE TABLE IF NOT EXISTS sync_events (
    event_id TEXT PRIMARY KEY,
    received_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

CREATE TABLE IF NOT EXISTS customers (
    sf_id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    status TEXT NOT NULL,
    owner TEXT NOT NULL,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    sf_occurred_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    sync_version BIGINT NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_customers_owner ON customers(owner);

CREATE TABLE IF NOT EXISTS contacts (
    sf_id TEXT PRIMARY KEY,
    full_name TEXT NOT NULL,
    phone TEXT,
    email TEXT,
    city TEXT,
    owner TEXT NOT NULL,
    customer_sf_id TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    sf_occurred_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    sync_version BIGINT NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS idx_contacts_customer ON contacts(customer_sf_id);

CREATE TABLE IF NOT EXISTS field_history (
    id BIGSERIAL PRIMARY KEY,
    record_id TEXT NOT NULL,
    record_type TEXT NOT NULL,
    field_name TEXT NOT NULL,
    old_value TEXT,
    new_value TEXT,
    changed_by TEXT NOT NULL,
    source TEXT NOT NULL, -- 'salesforce' | 'portal'
    occurred_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX IF NOT EXISTS idx_field_history_lookup 
ON field_history(record_id, field_name, occurred_at DESC);

CREATE TABLE IF NOT EXISTS outbox (
    id BIGSERIAL PRIMARY KEY,
    sf_id TEXT NOT NULL,
    object_type TEXT NOT NULL,
    payload JSONB NOT NULL,
    status TEXT NOT NULL DEFAULT 'PENDING', -- 'PENDING', 'PROCESSING', 'COMPLETED', 'DEAD'
    retry_count INT NOT NULL DEFAULT 0,
    next_retry_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    sent_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_outbox_queue 
ON outbox(next_retry_at) 
WHERE status = 'PENDING';
