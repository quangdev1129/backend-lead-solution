# DECISIONS.md

Trade-offs and reasoning behind Part A (A1–A4). Written to be read alongside the git history — each
of A1–A4 landed as its own commit with its own test coverage, so the diff for any decision below is
easy to isolate. A later commit ("fix: align with spec's literal contract") corrects three real gaps
found on a deliberate re-read against the exercise's literal example payloads rather than a paraphrase
of them — see "Corrections from a spec re-read" below; I'm calling them out explicitly rather than
folding them in invisibly, since catching your own gaps is as relevant to evaluate as not having any.

## Data model

Beyond the given `members`/`wallets`:

- **`deposits`** — `status` (`pending`/`completed`/`failed`, DB `CHECK`-constrained), unique
  `psp_reference` (JSON wire name `pspRef`, matching the spec's example payload). A deposit never
  touches `wallets.balance` on its own; only a confirmed PSP callback does (A2).
  `turnover_multiplier` is `INTEGER NOT NULL DEFAULT 1` with a `CHECK (>= 0)`, matching the spec
  ("an integer ≥ 0, default 1") — not `DECIMAL`, which is what it started as (see corrections below).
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

The spec is actually explicit here, not ambiguous (on a careful re-read): "each completed deposit
adds a turnover requirement of `amount × turnoverMultiplier`... a member may only withdraw when
their accrued turnover ≥ **total required turnover**." That's a cumulative gate across the whole
wallet, not a per-deposit waterfall (where wagers would be consumed against whichever specific
deposit is still locked, with partial unlocks) — so this one turned out to be spec-mandated rather
than a scope cut I had to choose. Implementation: `turnover_required` (sum of `amount × multiplier`
over completed deposits) and `turnover_accrued` (sum of wager amounts) each only ever increase, and
a withdrawal is gated on `turnover_accrued >= turnover_required`. Nothing is decremented after a
withdrawal, so there's no double-spend-of-turnover risk: a new deposit simply raises
`turnover_required` again, and previously-satisfied turnover stays satisfied.

**Known limitation this exposes:** because A3 wagers are debit-only — there's no win/payout
mechanism in this scope to credit money back — the total turnover a member can ever accrue from a
*single* deposit is capped by that deposit's own amount. A deposit with `turnoverMultiplier >= 1`
therefore can't be fully unlocked *and* leave any of its own balance withdrawable — satisfying its
requirement means wagering it down to zero. This isn't a bug so much as an honest seam in a
4-endpoint slice of a system that would, in reality, need a wager-settlement step to let the same
funds be wagered (and partially returned) repeatedly. The tests that need "turnover satisfied, funds
still available to withdraw" (`withdrawals.test.ts`, `e2e.test.ts`) work around it the only way the
integer-multiplier model allows: a second deposit at `turnoverMultiplier: 0` adds spare balance
without raising the requirement. Flagging this explicitly rather than leaving it to be discovered: a
production version needs that settlement endpoint before multiplier-based turnover is meaningful on
a single deposit.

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
   `psp_reference`, then acknowledge only an exact repeat of its terminal status. This handles both
   sequential duplicates (the second call sees the already-flipped status) and concurrent duplicates
   (the second transaction waits, then sees the committed status). An opposite terminal status is an
   invalid state-machine transition and returns `409`; it is never silently treated as a duplicate.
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

The spec is explicit: "a valid withdrawal debits the wallet immediately and creates a funding
transaction in `Pending` state (assume a human approves it later)." So this one was given, not
inferred — but it's worth recording *why* it's the only correct choice, since an interviewer could
reasonably ask what breaks if you deferred it: without debiting at creation, nothing reserves the
funds up front, so two withdrawal requests submitted close together could both pass the
turnover/balance checks and both debit, overdrawing the wallet. Implementation locks the wallet row,
checks turnover and balance, then debits — all in the same transaction that creates the `Pending`
withdrawal record. `Pending` describes the external payout's status (a human approves it later, per
spec — no approval flow built), not the wallet's.

## PSP callback amount mismatch (A2)

The spec requires deciding what happens when the callback's `amount` disagrees with the deposit's
stored `amount`, and documenting it. Policy: **the deposit's own amount (fixed at creation in A1) is
the only amount ever credited; the callback's `amount` is a cross-check, never a source of truth.**
The callback amount is required. If it disagrees, the callback is rejected with `409` and a body
naming both (`expectedAmount`, `callbackAmount`). State is never changed by a mismatched delivery: a
pending deposit stays pending, and a terminal deposit stays in its existing terminal state. Reasoning:

- Crediting whatever amount the callback claims would let a compromised or buggy PSP credit an
  arbitrary amount — the deposit amount quoted at A1 is the only number we've committed to before
  any external system touches this record.
- Flipping to `failed` on a mismatch would be a stronger, harder-to-reverse reaction than the
  situation warrants — a mismatch is often just a transient PSP bug or a legitimate partial payment,
  not proof the payment failed. Leaving it `pending` means a corrected retry (or manual
  reconciliation) can still land normally later, and the state machine's "invalid transitions are
  rejected, not silently applied" rule is satisfied without over-committing to `failed`.
- The comparison also runs for duplicate deliveries, so an inconsistent retry is not acknowledged
  as a valid duplicate.

## Operational logging

The service emits newline-delimited JSON to stdout so container infrastructure can collect it without
a logging dependency. Each request receives an `x-request-id` (a valid supplied ID is propagated;
otherwise one is generated), plus a completion event with method, path, status, and duration. Domain
events record deposit creation, every PSP callback outcome, accepted/rejected wagers, and
accepted/rejected withdrawals. Unexpected errors include a serialized stack; expected validation and
domain failures are warnings.

Logs deliberately exclude raw request/PSP payloads, secrets, signatures, and usernames. Transaction,
member, wallet, reference, and amount fields remain financially sensitive audit data, so production
access and retention must be restricted accordingly. Logging happens outside successful transaction
callbacks where possible, and the logger swallows serialization/sink failures: losing observability is
an alertable operational failure, but it must never turn a committed money operation into an HTTP 500.

## Corrections from a spec re-read

A deliberate re-read against the spec's literal example payloads (rather than a paraphrased summary
of it, which is what the first implementation pass was working from) caught three real gaps, fixed
in a follow-up commit rather than silently:

1. **Wire field naming.** Every request/response body now uses the spec's literal camelCase
   (`memberId`, `turnoverMultiplier`, `pspRef`, `walletId`) instead of the snake_case I'd used
   throughout. Internal DB columns stay `snake_case` (via Sequelize's `underscored: true`) — this
   was purely the JSON contract at the route boundary.
2. **`turnoverMultiplier` type.** Was `DECIMAL` and required; is now `INTEGER >= 0`, defaulting to
   `1` when omitted, matching the spec exactly (migration `20260701000008`, applied as a new
   migration rather than hand-editing the original once it had already run).
3. **A2's missing `amount` field** and the amount-mismatch policy — see "PSP callback amount
   mismatch" above. This one wasn't a naming slip, it was a requirement I'd missed outright.

Also fixed in the same pass, found independently while re-reading the route code rather than the
spec: `:walletId`/`:memberId` path params weren't validated, so a malformed UUID hit the DB driver
directly and surfaced as a `500` instead of a clean `400`. `src/lib/validation.ts::parseUuidParam`
closes that.

## What was cut for time

Per the spec's own priorities (money correctness, idempotency/concurrency, data modeling, test
quality — not auth, deployment, or exhaustive trivial coverage):

- No authentication/authorization on any endpoint.
- No real PSP integration — `psp_reference` is generated locally to simulate what a PSP would
  assign back from a real "create payment" call.
- No withdrawal-confirmation/payout callback (see above) — withdrawals stop at `Pending`.
- Per-deposit turnover waterfall (see "Turnover model").
- Input validation enforces canonical positive decimal strings that fit `DECIMAL(36,18)` exactly,
  plus UUID and PostgreSQL integer bounds. Product-level policies such as per-transaction limits and
  currency support remain out of scope.
- No rate limiting, metrics, distributed tracing, or pagination on any list-shaped resource. The
  structured logs provide the correlation and audit baseline; production metrics/traces remain next.

## AI usage disclosure

This solution was built with **Claude Code** (Anthropic) as a pair-programming assistant across the
full implementation — schema design, service logic, route handlers, and tests were AI-generated
against an implementation plan (retained in the initial commit) that was reviewed step-by-step rather
than accepted as one batch: each of A1–A4 was implemented, migrated, tested against a real Postgres instance, and
committed individually. The design decisions with real trade-offs — the cumulative turnover model,
debiting withdrawals immediately, the unknown-`pspRef` response code, the amount-mismatch policy,
`FOR UPDATE` over optimistic/advisory locking — were surfaced explicitly with reasoning before being
implemented, and are recorded above so they can be defended in an interview independent of who typed
the code. The gaps in "Corrections from a spec re-read" were also caught by AI, on an explicit
instruction to re-read the literal spec against the implementation rather than trust the earlier
summary — a discipline worth naming since it's the kind of check a careless pass would have skipped.

**OpenAI Codex** was then used for a final independent requirements audit and implementation pass. It
identified and helped fix decimal precision/range validation, conflicting terminal PSP transitions,
the required callback amount, missing ledger/rollback/cross-operation concurrency tests, provider
reference namespacing in the Part B design, and stale submission documentation. I reviewed the final
diff and own the resulting behavior and decisions.
