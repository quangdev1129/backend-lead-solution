# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Repository status

This repo is currently empty (just `.git`) — it was created from the 99Tech `leadership-code-challenges`
template for a Backend Lead take-home application, but the starter code has not been pulled in yet.

**Step 0, not yet done:** copy the contents of `backend-lead/starter/` from
https://github.com/99techteam/leadership-code-challenges into this repo root and commit it as the
initial commit. Everything below the "Stack & commands" section describes that starter once it lands,
plus the agreed target architecture — not code that exists here yet.

## What this repository is for

A 99Tech Backend Lead take-home challenge: build a regulated wallet ledger service — deposits, PSP
callback confirmation, wagers, and turnover-gated withdrawals — with strict money-correctness and
concurrency guarantees. Budget is ~4h (3h coding + 45min design doc).

Full task spec lives in `backend-lead/readme.md` of the template repo (not mirrored here). Shape:
- **Part A** (~3h): A1 `POST /deposits`, A2 `POST /psp/callbacks` (idempotent, must survive duplicate
  and concurrent duplicate delivery), A3 `POST /wallets/:walletId/wagers` (overdraft-safe), A4
  `POST /withdrawals` (turnover-gated), A5 concurrency/idempotency tests.
- **Part B** (~45min): `DESIGN-PSP.md`, a design note on integrating dozens of PSPs with different
  callback formats/verification schemes.

Submission constraints: no PRs against the template repo, no forking, real git history expected,
AI tool usage must be disclosed, deliverables are the code plus `DECISIONS.md` and `DESIGN-PSP.md`.
Evaluation weights money correctness, idempotency/concurrency handling, data modeling, test quality,
and code clarity over auth, deployment, or exhaustive trivial test coverage.

## Stack & commands (from the `starter/` template)

TypeScript + Express + Sequelize + PostgreSQL (via docker-compose, Postgres on `localhost:5439`) +
Jest/Supertest.

- `npm run db:up` — start Postgres via docker-compose
- `npm run db:migrate` — run Sequelize migrations (schema changes always go through migrations —
  never `sequelize.sync()`)
- `npm run dev` — ts-node-dev server with hot reload
- `npm test` — runs migrations against the test DB, then the Jest suite, sequentially (tests share
  one Postgres instance and clean up between runs, so they aren't safe to run in parallel)
- `npx jest test/<name>.test.ts` — run a single test file
- `npm run build` — compile to `dist/` via tsc

## Core conventions (set by the starter — follow for all new code)

- **Money**: stored as `DECIMAL(36,18)` in Postgres, travels as strings across every JS/JSON boundary,
  and all arithmetic goes through `bignumber.js` via `src/lib/money.ts::dec()`. Never do native JS
  number math on money.
- **Transactions**: any operation touching more than one row runs inside a single
  `sequelize.transaction(...)` — see `src/services/memberService.ts` for the reference pattern.
- **Layering**: route handlers validate input with `zod`, then delegate to the service layer; services
  hold the business logic and routes stay thin.
- **Schema**: changes only via files in `src/db/migrations/`; models in `src/db/models/` are hand-written
  to mirror them.

## Target architecture (agreed plan, not yet implemented)

New tables beyond the given `members`/`wallets`:

- `deposits` — status `pending → completed/failed`, unique `psp_reference`.
- `wallet_txs` — append-only ledger, **signed** amounts (so `SUM(amount)` reconciles to wallet balance),
  a `(ref_type, ref_id)` partial unique index as the idempotency backstop below the app-level checks.
- `wagers`, `withdrawals`.
- `wallets` gains `turnover_required` / `turnover_accrued` columns.

**Turnover model**: a cumulative gate, not a per-deposit waterfall. `turnover_required` (sum of
completed deposits × their multiplier) and `turnover_accrued` (sum of wager amounts) only ever
increase; a withdrawal is allowed once `turnover_accrued >= turnover_required`. Chosen over per-deposit
tracking to fit the time budget — record this simplification in `DECISIONS.md`.

**Concurrency/idempotency**: every write touching a wallet balance locks the relevant row with
`SELECT ... FOR UPDATE` inside a transaction before checking state and writing. PSP callback
idempotency = lock the `deposits` row by `psp_reference`, no-op if its status is already
non-pending; the `wallet_txs` unique index is the second line of defense if that logic has a gap.

**Multi-PSP design** (`DESIGN-PSP.md`, Part B): a `PspAdapter` interface per provider
(verify + normalize raw payload → a common event shape), a registry keyed by provider code, provider
config (secrets, verification scheme) stored data-driven rather than hardcoded, with normalized events
feeding the same idempotent processing pipeline built for A2.
