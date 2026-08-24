# PLAN.md — Implementation Plan (99Tech Backend Lead Take-Home)

> This is a personal working plan, not a graded deliverable — the actual deliverables are
> `DECISIONS.md` and `DESIGN-PSP.md` (see section 9). Original spec:
> `backend-lead/readme.md` in the template repo
> https://github.com/99techteam/leadership-code-challenges.

## 1. Overview

Build a **wallet ledger service** for a casino-style platform: a member deposits money → a PSP
confirms it via callback → the member places wagers (accruing turnover) → withdrawals are only
allowed once enough turnover has been accrued. Grading focus: **money correctness** under
concurrency and duplicate delivery — not feature breadth.

**Not prioritized** (per the spec): authentication, deployment, exhaustive trivial-case test coverage.

## 2. Technical stack

| Component | Technology |
|---|---|
| Language | TypeScript |
| HTTP framework | Express |
| ORM | Sequelize (schema managed via migrations, never `sync()`) |
| Database | PostgreSQL (via docker-compose, `localhost:5439`) |
| Money | `DECIMAL(36,18)` in the DB, strings in JS/JSON, arithmetic via `bignumber.js` (`src/lib/money.ts::dec()`) |
| Input validation | `zod` at the route layer |
| Tests | Jest + Supertest, run sequentially against a real test DB (no DB mocking) |

Mandatory conventions from the starter:
- Never do money math with plain JS `number` — always go through `dec()`.
- Any operation touching more than one row runs inside a single `sequelize.transaction(...)`.
- Routes stay thin: validate (zod), then call the service; business logic lives in services.
- Schema changes go through migrations only — never edit the DB by hand.

## 3. Time budget (~4h)

| Time | Task |
|---|---|
| 15 min | Pull `backend-lead/starter/` into this repo, `db:up`, `db:migrate`, re-read the scaffold |
| 40 min | **A1** — `deposits` table + `POST /deposits` |
| 70 min | **A2** — PSP callback idempotency (hardest part, protect this time) + concurrency tests |
| 40 min | **A3** — wagers, row locking against overdraft + concurrency tests |
| 40 min | **A4** — withdrawal, turnover gate + tests |
| 15 min | `DECISIONS.md` (write incrementally per step, don't batch at the end) |
| 45 min | **Part B** — `DESIGN-PSP.md` |

If time runs short: cut test breadth on A1/A3/A4 first, **keep A2 intact** — it's the most heavily
graded piece.

## 4. Step-by-step plan

### Step 0 — Setup
1. Copy the contents of `backend-lead/starter/` from the template repo into this repo's root, commit
   as the initial commit.
2. `cp .env.example .env`, `npm install`.
3. `npm run db:up` (Postgres on port 5439), `npm run db:migrate`.
4. Re-read `src/lib/money.ts`, `src/services/memberService.ts`, `src/db/models/wallet.ts` to lock in
   the conventions before writing new code.

### Step 1 — A1: `POST /deposits`
- Input: `member_id`, `amount` (string), `turnover_multiplier`.
- Create a `deposits` record with status `Pending`, generate a `psp_reference` (simulated — e.g. a
  UUID standing in for what a real PSP would assign).
- **Do not** touch `wallets.balance` at this step — funds only move once a callback confirms them
  (Step 2).
- Return `transaction_id` + `psp_reference`.

### Step 2 — A2: `POST /psp/callbacks`
- Input: `psp_reference`, `status` (`completed`/`failed`).
- Inside one transaction: `SELECT ... FOR UPDATE` on the `deposits` row by `psp_reference`.
  - Not found → 404, no crash.
  - Status already not `pending` → treat as already handled, return current state (no-op) — this is
    what handles **sequential duplicates**.
  - Still `pending` and callback says `completed` → also lock the `wallets` row, credit `balance`,
    increase `turnover_required` (= `amount × multiplier`), insert one `wallet_txs` row, flip
    `deposits.status = completed`.
  - Still `pending` and callback says `failed` → flip `deposits.status = failed`, don't touch the wallet.
- Locking the `deposits` row with `FOR UPDATE` is what blocks **concurrent duplicates**: the second
  request has to wait for the first to commit before it can even read the row, and by then it sees
  the status already changed, so it takes the no-op branch.
- The `(ref_type, ref_id)` unique index on `wallet_txs` is a second line of defense (blocks a
  double-insert if the logic above ever has a gap).

### Step 3 — A3: `POST /wallets/:walletId/wagers`
- Input: `amount`.
- Inside one transaction: lock the `wallets` row with `FOR UPDATE`, check `balance >= amount` (via
  BigNumber); if sufficient, debit `balance`, increase `turnover_accrued`, insert a `wallet_txs` row
  (type `wager`, negative amount).
- Insufficient balance → return an error (400/422), no debit.
- The lock ensures concurrent wagers can't all read the same stale `balance` and all debit against it
  → prevents overdraft.

### Step 4 — A4: `POST /withdrawals`
- Input: `amount`.
- Inside one transaction: lock the `wallets` row, check `turnover_accrued >= turnover_required`; if
  not enough → **422**.
- If turnover is sufficient **and** balance is sufficient (an added condition — the spec doesn't state
  it explicitly, but it's necessary for correctness): **debit the balance immediately when the record
  is created** (there's no confirmation callback for withdrawals in scope), insert a `wallet_txs` row
  (type `withdrawal`, negative), create the `withdrawals` record with status `Pending`.
- Debiting immediately is what prevents two concurrent withdrawal requests from both passing the
  check and both debiting (double withdrawal) — note this reasoning in `DECISIONS.md`.

### Step 5 — A5: Required tests
See section 8 (Test plan).

### Step 6 — Part B: `DESIGN-PSP.md`
See section 10.

## 5. Data model / schema

Tables already in the starter: `members`, `wallets` (`id`, `member_id`, `balance`).

New tables (via migration):

- **`deposits`**: `id`, `member_id`, `wallet_id`, `amount`, `turnover_multiplier`, `psp_reference`
  (**UNIQUE**), `status` (`pending`/`completed`/`failed`), `created_at`, `updated_at`.
- **`wallet_txs`** (append-only ledger): `id`, `wallet_id`, `type` (`deposit`/`wager`/`withdrawal`),
  `amount` (**signed**, so `SUM(amount)` reconciles to `balance`), `ref_type`, `ref_id`, `created_at`.
  Partial unique index: `(ref_type, ref_id) WHERE ref_type IS NOT NULL`.
- **`wagers`**: `id`, `member_id`, `wallet_id`, `amount`, `created_at`.
- **`withdrawals`**: `id`, `member_id`, `wallet_id`, `amount`, `status` (`pending`), `created_at`, `updated_at`.
- **`wallets`** gains: `turnover_required`, `turnover_accrued` (DECIMAL(36,18), default 0).

## 6. Concurrency & idempotency (shared across A2/A3/A4)

Core mechanism: Postgres **pessimistic row locking** — `SELECT ... FOR UPDATE` inside a single
`sequelize.transaction`. A second transaction touching the same row has to **wait** for the first to
commit before it can read the data (by which point it's already updated) — this is what eliminates
the "two requests both read the old state, both write" race.

Fixed lock order: **always lock `deposits` before `wallets`** (in A2) to avoid deadlocks between
transactions that would otherwise lock in opposite orders.

Second line of defense (not a substitute for locking, just a backstop): the `(ref_type, ref_id)`
unique index on `wallet_txs`.

## 7. Turnover model (design decision — record in DECISIONS.md)

The spec is ambiguous between two approaches: tracking turnover per-deposit (waterfall) vs. a
cumulative total. Going with a **cumulative gate** to fit the time budget:

- `turnover_required` = sum of (`amount × multiplier`) over all `completed` deposits — only increases.
- `turnover_accrued` = sum of `amount` over all wagers — only increases.
- A withdrawal is allowed once `turnover_accrued >= turnover_required`.
- Nothing is consumed/decremented after a withdrawal, so there's no turnover double-spend risk (a
  new deposit simply raises `turnover_required` again).

## 8. Test plan (A5)

Write these alongside each endpoint, not all at the end:

1. Sequential duplicate callback (two calls back to back) → exactly one `wallet_txs` row, balance
   credited once.
2. Concurrent duplicate callback (`Promise.all` of two identical requests) → still exactly one
   `wallet_txs` row — assert against the DB directly, not just the HTTP responses.
3. Callback with an unknown `psp_reference` → handled gracefully (404), no crash.
4. Concurrent wagers whose total exceeds the balance → final balance never negative, only the
   wagers that actually fit succeed.
5. Withdrawal blocked while turnover is insufficient (422) → then allowed once enough wagers have
   been placed.

## 9. Deliverables

- Code in this repo, with git history committed incrementally (not one giant commit).
- **`DECISIONS.md`**: schema rationale, why the cumulative gate over a per-deposit waterfall, locking
  strategy (`FOR UPDATE` — not optimistic locking, and why), idempotency approach, the decision to
  debit the wallet immediately on withdrawal creation, what got cut for time, and **AI usage
  disclosure** (Claude Code) — what it was used for.
- **`DESIGN-PSP.md`**: see section 10.

## 10. Part B — `DESIGN-PSP.md` (≤1 page + sketch)

Answers: how do you integrate dozens of PSPs, each with different callback formats and verification
schemes?

- A **`PspAdapter`** interface per provider: `verify(rawPayload, headers)` → normalizes into a
  common event shape `{ pspCode, pspReference, status, amount }`.
- A **registry** mapping `provider_code → adapter instance`, resolved from the route
  (`/psp/:provider/callbacks`) or a header.
- **Config-driven**: each provider's secret, endpoint, and signing scheme (HMAC, which header, etc.)
  lives in config/DB, not hardcoded — adding a PSP means adding one adapter + one config row, no
  changes to the core flow.
- The normalized event then feeds **the same idempotent pipeline built for A2** (lock by
  `psp_reference`, check status, write the ledger) — callback processing logic is shared across all PSPs.
- **Testing against real PSPs in CI**: recorded fixture payloads per provider (golden files) for
  contract tests; a local mock PSP server for integration tests; real sandbox credentials (if
  available) run separately behind a flag, not blocking the main CI pipeline.
- Include a sketch (box diagram): `Router → Adapter Registry → specific Adapter → Normalizer →
  Idempotent Processor (A2) → Ledger`.
