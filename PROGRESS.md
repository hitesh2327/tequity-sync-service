# Progress Tracker: Tequity Round 1 Two-Way Sync

## Milestone Status Overview

- [x] **Milestone 0: Requirements, Scoping & Gap Analysis** (Vision - Business Analyst)
  - Reviewed HTML problem statement in its entirety.
  - Closed 5 structural gaps (service topology, portal-to-portal OCC, outage replay, assumption inversion matrix, 3 alert metrics).
  - Defined 5M record scale considerations & exact field scope.

- [x] **Milestone 1: Spec Freeze & 12-Section Architecture Document** (Tony Stark, Steve Rogers, Vision)
  - Authored `docs/DESIGN.md` covering all 12 mandatory sections.
  - Formulated the 6-hour outage arithmetic ($108,000 \div 75 = 24\text{ minutes}$).
  - Documented the 4 core edge-case rules.

- [ ] **Milestone 2: Database Schema & Core Domain Layer** (Peter Parker)
  - Implement PostgreSQL schema DDL (`src/database/schema.sql`).
  - Implement database client and connection pool (`src/database/db.ts`).
  - Define shared TypeScript interfaces (`src/core/types.ts`).

- [ ] **Milestone 3: Inbound Pipeline & Conflict Engine** (Peter Parker)
  - Implement `inbound_events` idempotency gate (Rule 1: Duplicate no-op).
  - Implement field-level merging & out-of-order rejection (Rule 2).
  - Implement echo suppression & loop breaking (Rule 3).

- [ ] **Milestone 4: Outbound Engine & Outbox Worker** (Peter Parker)
  - Implement transactional outbox queue repository.
  - Implement token-bucket rate limiter ($\le 100\text{ req/s}$).
  - Implement outage recovery worker with crash resilience (Rule 4).

- [ ] **Milestone 5: Verification Suite & Git Commit Pipeline** (Natasha Romanoff, Peter Parker)
  - Build automated 4-rule test suite (`test/` / `src/demo.ts`).
  - Validate against mock Salesforce CRM with artificial outage simulation.
  - Commit atomically to `git@github.com:hitesh2327/tequity-sync-service.git`.
