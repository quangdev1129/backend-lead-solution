# DECISIONS.md

Trade-offs and reasoning behind Part A (A1–A4). Written to be read alongside the git history — each
of A1–A4 landed as its own commit with its own test coverage, so the diff for any decision below is
easy to isolate.

## Data model

Beyond the given `members`/`wallets`:

- **`deposits`** — `status` (`pending`/`completed`/`failed`, DB `CHECK`-constrained), unique
  `psp_reference`. A deposit never touches `wallets.balance` on its own; only a confirmed PSP
  callback does (A2).
- **`wallet_txs`** — an append-only ledger. Every balance-affecting write inserts exactly one row
  here, in the same transaction as the balance update, with a **signed** amount (credits positive,
  debits negative) so `SUM(amount)` per wallet always reconciles to `wallets.balance`. This is
  primarily an audit trail, but it doubles as the idempotency backstop described below.
- **`wagers`** — no status/state machine. A wager either succeeds atomically (balance checked and
  debited in one transaction) or is rejected before any row is written; there's nothing pending
  about it.
- **`withdrawals`** — `status` field included for symmetry with `deposits` and as a hook for a
  future payout-confirmation flow, but nothing in this exercise's scope drives it past `pending`
  (see "Withdrawal debit timing" below).
- **`wallets.turnover_required` / `turnover_accrued`** — see "Turnover model."

## Turnover model: cumulative gate, not per-deposit waterfall

The spec ("withdrawal amount requires accrued turnover ≥ deposit amount × multiplier") is
ambiguous between two designs: tracking a turnover requirement *per deposit* (with wagers consumed
against whichever deposit is still locked, waterfall-style — the realistic design for a production
system) versus a single *cumulative* requirement across the whole wallet.

I chose cumulative: `turnover_required` (sum of `amount × multiplier` over completed deposits) and
`turnover_accrued` (sum of wager amounts) each only ever increase, and a withdrawal is gated on
`turnover_accrued >= turnover_required`. This was a deliberate scope cut to fit the time budget —
per-deposit waterfall tracking (which wagers count against which deposit, partial unlocks, etc.) is
meaningfully more state and edge cases than three hours allows to do correctly. Nothing is
decremented after a withdrawal, so there's no double-spend-of-turnover risk from this
simplification: a new deposit simply raises `turnover_required` again.

**Known limitation this exposes:** because A3 wagers are debit-only — there's no win/payout
mechanism in this scope to credit money back — the total turnover a member can ever accrue is
capped by how much they've deposited. A `turnover_multiplier > 1` (e.g. the realistic `3x`) can
therefore never actually be satisfied; the member runs out of balance to wager before reaching the
requirement. This isn't a bug so much as an honest seam in a 4-endpoint slice of a system that would,
in reality, need a wager-settlement step to let the same funds be wagered repeatedly. Flagging this
explicitly rather than leaving it to be discovered: a production version needs that settlement
endpoint before multiplier-based turnover is meaningful.

## Concurrency strategy: pessimistic row locks

Every write that touches a wallet balance (A2 credit, A3 debit, A4 debit) follows the same shape:
open a `sequelize.transaction`, `SELECT ... FOR UPDATE` the row(s) it needs, re-check state against
what the lock just guaranteed is current, then write. A second transaction touching the same row
blocks until the first commits or rolls back, which is what turns "two concurrent requests both read
stale state and both act on it" into "the second one waits, then sees the first one's result and
reacts accordingly."

I chose this over two alternatives:
- **Optimistic locking** (a `version` column, retry on conflict) — would work, but under real
  contention it pushes retry logic into every route handler and complicates the "insufficient
  balance" case (is a `409` a real rejection or a retry signal?). Pessimistic locking keeps the
  business logic (`if balance < amount, reject`) and the concurrency control (the lock) cleanly
  separated.
- **Postgres advisory locks** — would also work and avoids locking a row that other read queries
  might want, but ties correctness to remembering to take/release a lock key by convention, with no
  schema-level enforcement. Row locks are scoped to the data itself.

**Lock ordering:** A2 always locks `deposits` before `wallets` (never the reverse anywhere in the
codebase), so two transactions can never deadlock by acquiring the same two rows in opposite order.

## Idempotency for PSP callbacks (A2)

Two layers, doing two different jobs:

1. **The row lock is the actual mechanism.** `SELECT ... FOR UPDATE` on the `deposits` row by
   `psp_reference`, then check `status !== 'pending'` and no-op if so. This alone handles both
   sequential duplicates (second call sees the already-flipped status) and concurrent duplicates
   (second transaction is blocked from even reading the row until the first commits, so it never
   sees the stale `pending` state).
2. **The partial unique index on `wallet_txs (ref_type, ref_id)` is a backstop, not the mechanism.**
   If the locking logic above ever has a gap — a future refactor drops the lock, a code path forgets
   it — a second insert for the same deposit collides on this index and throws, instead of silently
   double-crediting. It's defense in depth, deliberately redundant with (1).

Unknown `psp_reference` → `404`, not a crash and not a `200`. I considered `200` (some real PSPs
expect a `2xx` for anything they shouldn't retry, including references they can't map), but chose
`404` since this system has no relationship with an unrecognized reference to acknowledge — the
Part B design doc's per-provider adapter is where that PSP-specific "what should I return so they
stop retrying" behavior belongs, not the core callback handler.

## Withdrawal debit timing (A4)

The spec says a valid withdrawal creates a `Pending` funding transaction but doesn't say whether the
wallet is debited immediately or only once some later confirmation lands — and no
withdrawal-confirmation endpoint exists anywhere in this exercise's scope (only `/psp/callbacks` for
*deposits* is required).

I debit immediately, in the same transaction that creates the `Pending` withdrawal record. The
alternative — leave the balance untouched until some hypothetical future confirmation — would mean
nothing actually reserves the funds at creation time, so two withdrawal requests submitted close
together could both pass the turnover/balance checks and both debit, overdrawing the wallet. Since
there's no confirmation step in scope to eventually catch that, deferring the debit isn't just
incomplete, it's a real correctness gap. `Pending` in this schema describes the external payout's
status, not the wallet's.

## What was cut for time

Per the spec's own priorities (money correctness, idempotency/concurrency, data modeling, test
quality — not auth, deployment, or exhaustive trivial coverage):

- No authentication/authorization on any endpoint.
- No real PSP integration — `psp_reference` is generated locally to simulate what a PSP would
  assign back from a real "create payment" call.
- No withdrawal-confirmation/payout callback (see above) — withdrawals stop at `Pending`.
- Per-deposit turnover waterfall (see "Turnover model").
- Input validation covers shape and sign (positive decimal strings, UUIDs) via `zod` + `money.ts`'s
  `dec()`, not exhaustive business-rule validation (e.g. deposit amount ceilings, currency codes).
- No rate limiting, structured logging/observability, or pagination on any list-shaped resource
  (none of A1–A4 needed one).

## AI usage disclosure

This solution was built with **Claude Code** (Anthropic) as a pair-programming assistant across the
full implementation — schema design, service logic, route handlers, and tests were AI-generated
against an implementation plan (`plan.md`) that was reviewed step-by-step rather than accepted as one
batch: each of A1–A4 was implemented, migrated, tested against a real Postgres instance, and
committed individually. The design decisions with real trade-offs — the cumulative vs. per-deposit
turnover model, debiting withdrawals immediately vs. deferring to a confirmation step, the unknown
`psp_reference` response code, `FOR UPDATE` over optimistic/advisory locking — were surfaced
explicitly with reasoning before being implemented, and are recorded above so they can be defended
in an interview independent of who typed the code.
