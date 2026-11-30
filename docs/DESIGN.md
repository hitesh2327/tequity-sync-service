# Technical Design Document: Two-Way Sync of Customer & Contact Records

**Project**: Tequity Round 1 — Bi-Directional CRM & Portal Synchronization  
**Authors**:  
* **Vision** — Business Analyst (10+ yrs)  
* **Tony Stark** & **Steve Rogers** — Tech Leads (15+ yrs)  
* **Peter Parker** — Developer (7–8 yrs)  
* **Natasha Romanoff** — QA Lead (Full-Spectrum)  
**Target Platform**: Node.js 26 LTS (Lithium), PostgreSQL 17.5, TypeScript 5.7+  
**Target Repository**: `git@github.com:hitesh2327/tequity-sync-service.git`

---

## 1. Assumptions & The Questions We Ask Before Locking the Design

Before freezing our production implementation, the following foundational assumptions and open questions govern the architecture. Per our engineering protocol, each assumption includes a direct statement of what would change if the reality went the other way.

| # | Assumption | Questions Asked | Impact if Inverted (The "Other Way") |
|---|---|---|---|
| **A1** | **Edit Rate**: Average baseline edit rate is **5 edits/second**; peak burst edit rate is **20 edits/second**. Total record volume is **5,000,000**. | What are the exact 99th-percentile peak and off-peak edits/second observed across both sales and portal users? | If peak edit rate exceeds 100 edits/second, single-worker draining cannot clear backlogs post-outage without exceeding Salesforce's 100 req/s cap, necessitating micro-batch REST Composite APIs. |
| **A2** | **Payload Granularity**: Salesforce webhooks carry **sparse deltas** (`changedFields` only), matching the brief's sample. | Can Salesforce webhook triggers guarantee sending only modified fields, or do certain workflows fire full record dumps? | If webhooks always transmit full records, our ingress handler must perform a field-by-field diff against current PostgreSQL state to avoid clobbering unmentioned fields. |
| **A3** | **Outage Loss Recovery**: Webhooks dropped by Salesforce during a 6-hour outage can be backfilled using Salesforce Replication APIs (`getUpdated()`) or SOQL polling. | Does Salesforce guarantee persistent webhook retry buffering for 6 hours, or is a polling delta API required? | If Salesforce drops dropped webhooks permanently with no replay API, portal and Salesforce data will permanently diverge unless a full scheduled reconciliation scan is performed. |
| **A4** | **Portal Concurrency & Ordering**: Portal edits are authoritatively stamped at the backend server commit time (`clock_timestamp()` UTC) with Optimistic Concurrency Control (`version`). | Do portal users edit concurrently via multiple tab sessions, and should conflicting saves yield a UI warning? | If client timestamps were trusted, system clocks on user laptops would manipulate conflict resolution; server-authoritative timestamps prevent all client clock skew. |
| **A5** | **Field Conflict Resolution**: Deterministic Last-Write-Wins (LWW) at the individual field level based on `occurredAt`, with an immutable append-only audit trail (`field_history`). | Should any field edits require manual human review/approval rather than automatic LWW? | If manual merging is required, colliding field updates must enter an `escalated_conflicts` queue rather than immediately updating `current_value`. |

---

## 2. Systems, Network Boundaries, and Interfaces

```
 ┌────────────────────────────────────────────────────────────────────────┐
 │                              SALESFORCE CRM                            │
 │                       (Client's CRM, Foreign Database)                 │
 └─────────────────┬──────────────────────────────────▲───────────────────┘
                   │                                  │
    (A) Inbound    │ HTTPS Webhook                    │ (B) Outbound
        Webhook    │ (Event Payload)                  │     REST Record API
        Traffic    │                                  │     (Capped <= 100 rps)
                   ▼                                  │
 ┌────────────────────────────────────────────────────┴───────────────────┐
 │ PUBLIC INTERNET (HTTPS / TLS 1.3)                                      │
 └─────────────────┬──────────────────────────────────▲───────────────────┘
                   │                                  │
                   ▼                                  │
 ┌─────────────────┴──────────────────────────────────┴───────────────────┐
 │                      TEQUITY OPERATIONS PORTAL                         │
 │                                                                        │
 │  ┌───────────────────────────┐      ┌───────────────────────────────┐  │
 │  │ Inbound Webhook Endpoint  │      │ Outbound Sync Worker Engine   │  │
 │  │ (Express Ingress, port 3000)│      │ (Token Bucket Rate Limiter)   │  │
 │  └─────────────┬─────────────┘      └──────────────▲────────────────┘  │
 │                │                                   │                   │
 │                │ Fast ACID Writes                  │ Polling / NOTIFY  │
 │                ▼                                   │                   │
 │  ┌─────────────────────────────────────────────────┴────────────────┐ │
 │  │                   POSTGRESQL 17.5 DATABASE                       │ │
 │  │                                                                  │ │
 │  │  • inbound_events (Deduplication Log)                            │ │
 │  │  • customers & contacts (Materialized State, 5M records)         │ │
 │  │  • field_history (Append-Only Audit Trail)                       │ │
 │  │  • outbox (ACID Transactional Outbound Backlog)                  │ │
 │  └──────────────────────────────────────────────────────────────────┘ │
 └────────────────────────────────────────────────────────────────────────┘
```

### Architectural Topology: One Service vs. Two Services
* **Topology Choice**: **One Modular Monolith Service** containing two decoupled asynchronous execution loops (Webhook Receiver and Outbox Worker).
* **Network Boundary**: Public Internet over HTTPS with TLS 1.3 encryption.
* **Component Boundary**: The Webhook Receiver and Outbound Sync Worker communicate **exclusively through PostgreSQL tables** (`outbox` and Postgres `LISTEN/NOTIFY`). Neither component directly calls the other in memory.
* **Interfaces**:
  * **Inbound Interface**: `POST /webhooks/salesforce`  
    Payload: `{ eventId, recordId, objectType, occurredAt, changedBy, changedFields }`  
    Response: `200 OK` (idempotent, returned in $< 10\text{ms}$).
  * **Outbound Interface**: `PATCH /services/data/v60.0/sobjects/{objectType}/{recordId}` or `POST /services/data/v60.0/sobjects/{objectType}`  
    Headers: `Authorization: Bearer <token>`, `X-Sync-Source: Tequity-Portal`, `Content-Type: application/json`  
    Rate Limit: Token bucket strictly enforcing $\le 100\text{ req/s}$ across all threads.

---

## 3. Subproblems & Build Order (Risk-First Hierarchy)

Following Spec-Driven Development, we break the challenge into 5 subproblems ordered by architectural and business risk:

1. **Subproblem 1: Outage Durability & Rate-Limited Drain (Highest Risk)**  
   *Why First*: A 6-hour Salesforce outage or process crash must not drop a single customer edit. Building the ACID transactional outbox and token-bucket rate limiter first proves that data cannot be lost regardless of network conditions.
2. **Subproblem 2: Inbound Idempotency & Duplicate Elimination (High Risk)**  
   *Why Second*: Salesforce webhooks are at-least-once. Ensuring zero duplicate writes guarantees that replayed webhooks cause zero side effects.
3. **Subproblem 3: Field-Level Merging & Out-of-Order Reconciliation (Core Logic)**  
   *Why Third*: Concurrently editing different fields on the same record must allow both changes to survive without mutual clobbering. Stale webhooks arriving after newer updates must be rejected cleanly.
4. **Subproblem 4: Echo Suppression & Loop Breaking (System Integrity)**  
   *Why Fourth*: Preventing infinite ping-pong between Portal and Salesforce API calls ensures stability under active two-way synchronization.
5. **Subproblem 5: Telemetry, SLA Verification & Outage Backfill (Operational Verification)**  
   *Why Fifth*: Exposes operational metrics (outbox lag, error rates) and provides the replay harness to verify 30-second SLAs and drain arithmetic.

---

## 4. The Data We Store (PostgreSQL Schema)

### Entity Scope (Strictly Scoped Fields Only)
* **Customers**: `id`, `salesforce_id`, `name`, `status`, `owner`, `version`, `updated_at`
* **Contacts**: `id`, `salesforce_id`, `customer_id`, `full_name`, `phone`, `email`, `city`, `owner`, `version`, `updated_at`

### Complete Schema DDL
```sql
-- 1. Inbound Deduplication Table (Rule 1)
CREATE TABLE inbound_events (
    event_id VARCHAR(128) PRIMARY KEY,
    record_id VARCHAR(64) NOT NULL,
    object_type VARCHAR(32) NOT NULL,
    occurred_at TIMESTAMPTZ NOT NULL,
    received_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);

-- 2. Customer Entity (5M Record Target)
CREATE TABLE customers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    salesforce_id VARCHAR(64) UNIQUE,
    name TEXT NOT NULL,
    status TEXT NOT NULL,
    owner TEXT NOT NULL,
    version INT NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX idx_customers_sfid ON customers(salesforce_id);

-- 3. Contact Entity
CREATE TABLE contacts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    salesforce_id VARCHAR(64) UNIQUE,
    customer_id UUID REFERENCES customers(id),
    full_name TEXT NOT NULL,
    phone TEXT,
    email TEXT,
    city TEXT,
    owner TEXT NOT NULL,
    version INT NOT NULL DEFAULT 1,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX idx_contacts_sfid ON contacts(salesforce_id);
CREATE INDEX idx_contacts_customer ON contacts(customer_id);

-- 4. Immutable Field History (Append-Only Audit Trail)
CREATE TABLE field_history (
    id BIGSERIAL PRIMARY KEY,
    record_id VARCHAR(64) NOT NULL,
    object_type VARCHAR(32) NOT NULL,
    field_name VARCHAR(64) NOT NULL,
    old_value TEXT,
    new_value TEXT,
    changed_by TEXT NOT NULL,
    occurred_at TIMESTAMPTZ NOT NULL,
    is_current BOOLEAN NOT NULL DEFAULT true,
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX idx_field_history_lookup 
ON field_history(record_id, field_name, occurred_at DESC);

-- 5. ACID Transactional Outbox (Rule 4)
CREATE TYPE outbox_status AS ENUM ('PENDING', 'PROCESSING', 'COMPLETED', 'DEAD');

CREATE TABLE outbox (
    id BIGSERIAL PRIMARY KEY,
    record_id VARCHAR(64) NOT NULL,
    object_type VARCHAR(32) NOT NULL,
    operation VARCHAR(16) NOT NULL, -- 'CREATE' | 'UPDATE'
    payload JSONB NOT NULL,
    status outbox_status NOT NULL DEFAULT 'PENDING',
    retry_count INT NOT NULL DEFAULT 0,
    last_error TEXT,
    next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    created_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT clock_timestamp()
);
-- Partial index ensures queue scanning does not touch completed historical items
CREATE INDEX idx_outbox_queue 
ON outbox(next_attempt_at) 
WHERE status = 'PENDING';
```

---

## 5. Inbound Path: Webhook to Database

1. **Ingress**: Salesforce sends `POST /webhooks/salesforce`.
2. **Schema Validation**: Verify presence of `eventId`, `recordId`, `objectType`, `occurredAt`, `changedBy`, and `changedFields`.
3. **Idempotency Gate (Rule 1)**:
   ```sql
   INSERT INTO inbound_events (event_id, record_id, object_type, occurred_at)
   VALUES ($1, $2, $3, $4)
   ON CONFLICT (event_id) DO NOTHING;
   ```
   If row count is 0, the event is a duplicate. Immediately return `200 OK` (no-op).
4. **Echo Suppression Check (Rule 3)**:
   If `changedBy == 'sync-worker@tequity.internal'`, the change originated from our portal. Write to `field_history` for auditing, return `200 OK`, and do **not** queue to outbox.
5. **Field-Level Conflict Evaluation (Rule 2)**:
   For each field in `changedFields`:
   * Fetch the most recent `occurred_at` from `field_history` for `(record_id, field_name)`.
   * If `incoming.occurredAt >= latest.occurred_at`:
     * Update active value in `customers` or `contacts`.
     * Mark prior `field_history.is_current = false`.
     * Insert new `field_history` row with `is_current = true`.
   * If `incoming.occurredAt < latest.occurred_at`:
     * Discard change for active entity value (out-of-order stale update).
     * Insert new `field_history` row with `is_current = false` (audit preserved).
6. **Acknowledge**: Commit transaction and return `200 OK` within $< 10\text{ms}$.

---

## 6. Outbound Path: Portal Edit to Salesforce API

1. **Portal User Action**: A finance or customer success user edits a record in the portal.
2. **Authoritative Timestamp & Actor**:
   * `editedBy` is pulled from the verified session identity (`req.user.email`).
   * `occurredAt` is generated on the database server via `clock_timestamp()`.
3. **Optimistic Concurrency Check**:
   ```sql
   UPDATE contacts 
   SET city = $1, version = version + 1, updated_at = clock_timestamp()
   WHERE id = $2 AND version = $3;
   ```
   If 0 rows updated, return `409 Conflict` showing current DB value to user.
4. **Atomic Outbox Enqueue**: In the *exact same ACID database transaction*:
   * Insert record into `field_history`.
   * Insert mutation into `outbox` table with status `'PENDING'`.
   * Emit Postgres notification `pg_notify('outbox_channel', id::text)`.
5. **Sync Worker Dispatch**:
   * Token-bucket rate limiter throttles outbound calls to $\le 100\text{ req/s}$ (target: 80 req/s).
   * Worker calls Salesforce REST API with custom header:
     `X-Sync-Source: Tequity-Portal`
   * On HTTP 200/204: Mark outbox row `COMPLETED`.
   * On HTTP 429 / 5xx: Calculate exponential backoff, update `next_attempt_at`, leave as `PENDING`.

---

## 7. Rule When Both Sides Change the Same Record

* **Different Fields Concurrent Edit**:
  * *Scenario*: Sales user modifies `phone` in Salesforce at 10:00:01. Finance user modifies `city` in Portal at 10:00:02.
  * *Resolution*: Independent field updates do not collide. The inbound webhook updates `phone`. The portal save updates `city`. Both fields reflect their new values in both systems.
* **Same Field Concurrent Edit**:
  * *Scenario*: Sales user sets `phone = '+123'` at 10:00:01.000Z. Portal user sets `phone = '+456'` at 10:00:01.500Z.
  * *Resolution*: Last-Write-Wins (LWW) based on `occurredAt`. Because 10:00:01.500Z > 10:00:01.000Z, the Portal value `+456` becomes the current value.
  * *Tie-Breaker*: If timestamps are identical to the millisecond, Portal edit wins deterministically.
  * *Zero History Loss*: Both values, their actors (`sales.user@...`, `finance.user@...`), and their timestamps remain permanently recorded in `field_history`.

---

## 8. Rule for Duplicate Webhook & Stale Out-of-Order Webhook

### Rule 1 — Duplicate Webhook
* Guaranteed by the primary key constraint on `inbound_events(event_id)`.
* When Salesforce retries delivery of `evt_1001`, the duplicate insert fails the conflict check.
* The endpoint exits immediately with `200 OK`. No state is modified, and no outbound outbox item is created.

### Rule 2 — Out-of-Order Webhook
* Event A (`occurredAt = 10:00:10Z`, `city = 'Delhi'`) arrives **after** Event B (`occurredAt = 10:00:20Z`, `city = 'Noida'`).
* When Event A arrives, the resolver queries `field_history` for the latest `occurred_at` of `city`.
* Because `10:00:10Z < 10:00:20Z`, Event A's value `'Delhi'` is deemed stale and rejected from `contacts.city`.
* To satisfy the audit requirement that earlier edits stay on record, Event A is inserted into `field_history` with `is_current = false`.

---

## 9. Rule That Stops a Loop (Echo Suppression)

* **Dual-Signal Echo Defense**:
  1. **Primary Signal (Actor Identity)**: Our sync worker authenticates to Salesforce using a dedicated service user account: `sync-worker@tequity.internal`. When Salesforce executes the update, it fires a webhook with `changedBy = 'sync-worker@tequity.internal'`. When our webhook ingress sees this actor, it recognizes its own edit and drops it from the outbound queue.
  2. **Secondary Signal (Header & Correlation)**: Outbound requests carry `X-Sync-Source: Tequity-Portal`. If the CRM preserves custom request contexts in the webhook payload, ingress verifies the correlation ID.
* *Result*: Zero ping-pong loops. Portal edits sync to Salesforce exactly once.

---

## 10. The 6-Hour Outage: Storage, Drainage, and Arithmetic

### What is on Disk During the Outage?
* Portal operations continue normally. All finance and CS saves commit to PostgreSQL.
* Every edit is durably appended to `field_history` and `outbox(status = 'PENDING')`.
* If our Node.js process crashes or restarts during the outage, zero data is lost because `outbox` resides on persistent PostgreSQL storage.

### Arithmetic: Outage Backlog Drain Time
* **Given Parameters**:
  * Outage duration = $6\text{ hours} = 6 \times 3,600 = \mathbf{21,600\text{ seconds}}$.
  * Assumed average portal edit rate = $\mathbf{5\text{ edits/second}}$.
  * Maximum allowable Salesforce API rate limit = $\mathbf{100\text{ req/second}}$.
  * Safe operating target (20% headroom to prevent 429 throttling) = $\mathbf{80\text{ req/second}}$.

* **Total Accumulated Backlog**:
  $$\text{Backlog} = 21,600\text{ seconds} \times 5\text{ edits/second} = \mathbf{108,000\text{ pending requests}}$$

* **Net Drainage Rate**:
  While draining the backlog, live portal users continue editing at the baseline rate of $5\text{ edits/second}$.
  $$\text{Net Drain Rate} = 80\text{ req/s (Drain Processing)} - 5\text{ req/s (New Edits)} = \mathbf{75\text{ req/second}}$$

* **Total Time to Drain**:
  $$\text{Drain Time (seconds)} = \frac{108,000\text{ requests}}{75\text{ req/second}} = 1,440\text{ seconds}$$
  $$\text{Drain Time (minutes)} = \frac{1,440}{60} = \mathbf{24\text{ minutes}}$$

*(Note: If the system operates at the absolute maximum cap of $100\text{ req/second}$, net drain rate is $95\text{ req/s}$, completing in $\frac{108,000}{95} = 1,136.8\text{ seconds} \approx \mathbf{18.9\text{ minutes}}$).*

---

## 11. Three Numbers to Watch & Pager Thresholds

| Metric Name | Measurement Source | Target / Normal | Warning Threshold | Critical Alert (Page On-Call) | Remediation Action |
|---|---|---|---|---|---|
| **1. Outbox Oldest Unsent Age (SLA Lag)** | `MAX(clock_timestamp() - created_at) WHERE status = 'PENDING'` | $< 5\text{ seconds}$ | $> 15\text{ seconds}$ | **$> 30\text{ seconds}$** | Breaches normal 30s SLA. Worker has stalled or network link to Salesforce is impaired. |
| **2. Consecutive API 429 / 5xx Rate** | Sliding 1-minute window of outbound HTTP responses | 0 errors | $> 5\text{ errors/min}$ | **$> 20\text{ errors/min}$ or backoff $> 60\text{s}$** | Salesforce rate limit exceeded or CRM service outage detected. Circuit breaker opens. |
| **3. Pending Outbox Queue Depth** | `COUNT(*) WHERE status = 'PENDING'` | $< 100\text{ items}$ | $> 500\text{ items}$ | **$> 2,000\text{ items}$** | Ingestion velocity vastly outstripping drain throughput; backlog accumulating abnormally. |

---

## 12. Out of Scope for This Weekend's Work

Per the problem specification, the following are deliberately excluded from this weekend's deliverable:
1. Hard record deletion synchronization (`DELETE` cascades).
2. Salesforce visual login / OAuth web flow screens.
3. Portal graphical frontend UI (Angular / React views).
4. Multi-region active-active database clustering.
5. Live load testing against production Salesforce enterprise infrastructure.
