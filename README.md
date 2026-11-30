# Tequity Round 1 — Two-Way Sync

## Overview
Two-way sync between Salesforce CRM and the Tequity Portal, managing customer and contact records across both systems.

## Prerequisites
- **Node.js 20+**
- **PostgreSQL** running locally (or set `DATABASE_URL`)

## Setup

```bash
# 1. Install dependencies
npm install

# 2. Start PostgreSQL and create the database
createdb tequity_sync

# 3. Run the demo (starts server + fake Salesforce + exercises all 4 rules)
npm run demo
```

The demo will:
1. **Rule 1 — Duplicate webhook**: Send the same event twice. Second call is a no-op.
2. **Rule 2 — Out-of-order**: Send a newer event, then an older one. Older event's field update is skipped.
3. **Rule 3 — Sync loop**: Portal edit → Sync worker calls fake SF → SF echoes webhook → loop detected and dropped.
4. **Rule 4 — Outage**: Take fake SF down, send 3 edits (queued in outbox), bring SF back up, watch outbox drain.

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `DATABASE_URL` | `postgresql://localhost:5432/tequity_sync` | PostgreSQL connection string |
| `PORTAL_PORT` | `3000` | Portal HTTP server port |
| `FAKE_SF_PORT` | `3001` | Fake Salesforce port |
| `OUTBOUND_RPS` | `5` | Rate limit for SF API calls (5 for demo; 80 for production) |
| `MAX_RETRIES` | `5` | Max retries before marking an outbox row DEAD |
| `PORTAL_SERVICE_ACCOUNT_EMAIL` | `sync-worker@tequity.internal` | Email for loop detection Signal 2 |
| `STRIP_SYNC_HEADER` | `true` | Set to `false` to test Signal 1 (header-based loop detection) |

## Architecture

See [DESIGN.md](./DESIGN.md) for the full 12-section design document.

```
Salesforce CRM ←──── PATCH /sobjects/{type}/{id} ────── Outbound Sync Worker
      │                   (X-Sync-Source header)                    │
      │                                                         ┌───┘
      └──── POST /webhooks/salesforce (webhook) ────▶ Webhook Handler
                                                           │
                                                     PostgreSQL
                                                   ┌─────┴──────┐
                                            field_history    outbox
```

## Project Structure

```
src/
  config.ts         — Central configuration
  db.ts             — PostgreSQL client + schema migrations  (DEV-001)
  types.ts          — Shared TypeScript interfaces
  webhookHandler.ts — Inbound: SF webhook → Postgres         (DEV-002, DEV-003)
  portalApi.ts      — Portal edit → field history + outbox   (DEV-004)
  syncWorker.ts     — Outbound: outbox drain → SF API        (DEV-005, DEV-006)
  fakeSalesforce.ts — Fake CRM for demo                      (DEV-007)
  server.ts         — Express server entry point
  demo.ts           — Demo runner exercising all 4 rules     (DEV-008)
```
