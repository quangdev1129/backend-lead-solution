# DESIGN-PSP.md — Integrating the 50th PSP

## Boundary and core

Provider-specific code belongs at the HTTP boundary; money movement stays in one provider-agnostic
service. Each callback route captures the **raw bytes before `express.json()`**, resolves an adapter,
and asks it to authenticate and normalize the request:

```ts
interface PspAdapter {
  readonly code: string;
  verifyAndNormalize(rawBody: Buffer, headers: IncomingHttpHeaders): Promise<NormalizedEvent>;
}

interface NormalizedEvent {
  providerCode: string;
  externalRef: string;
  eventId?: string;
  status: 'pending' | 'completed' | 'failed';
  amount: string; // canonical major-unit decimal; minor units are converted in the adapter
}
```

An adapter owns only its provider's trust and translation rules: signature/certificate verification,
timestamp and replay-window checks, payload parsing, status mapping, and minor-to-major-unit conversion.
It must reject an unverifiable or unrepresentable event before core code sees it. The normalized event
then enters the shared transactional processor built in Part A: lock, validate the transition and
amount, update the wallet, append the ledger entry, and commit atomically.

## Identity, ordering, and idempotency

External references are unique only within a provider. Deposits therefore gain `provider_code`, with
a unique key on `(provider_code, external_ref)`; lookups never use `external_ref` alone. When a PSP
supplies stable callback IDs, a `psp_events` inbox also has a unique key on
`(provider_code, event_id)`, stores the normalized payload/result, and provides auditability. Deposit
row locking remains the money-movement idempotency guarantee even when no event ID exists.

The core owns one explicit state machine. Exact repeats are acknowledged; impossible terminal
changes are rejected and alerted. A late `pending` after `completed` is an acknowledged stale no-op,
not a regression. If a provider can legitimately reverse a completed payment, the adapter maps that
to a separate reversal command outside this deposit-confirmation event; reversal would create a new
compensating ledger entry, never edit or delete the original credit.

## Registry and configuration

Adapters are registered by a small explicit composition module and selected by the route
`POST /psp/:provider/callbacks`. Adding a provider means adding one adapter and one registry entry;
the route and core processor do not change. A startup assertion rejects duplicate adapter codes or
missing configuration.

Configuration is keyed by provider and environment. Non-secret behavior—enabled currencies,
endpoint/account IDs, timeout and timestamp tolerance—lives in validated application configuration.
Secrets and private keys live in a secrets manager, referenced by versioned identifiers so rotation
does not require source changes. Cryptographic algorithms are implemented and reviewed in adapter
code rather than selected through arbitrary database strings.

## Safe one-day integration and testing

A provider template includes the interface, fixture layout, contract-test suite, config schema,
runbook, dashboards, and pull-request checklist. The junior engineer supplies mapping and fixtures;
a second engineer reviews signature verification, amount conversion, and status semantics.

- Golden raw payload/header fixtures (from provider documentation or sandbox captures) exercise successful,
  failed, pending, malformed, bad-signature, stale-timestamp, duplicate, and out-of-order events in
  every CI run—without network access.
- Shared adapter contract tests ensure canonical amounts, provider identity, and normalized statuses.
- A local fake PSP exercises raw route → adapter → core → wallet/ledger behavior.
- Non-blocking scheduled smoke tests use real sandbox credentials; production starts in shadow mode,
  then a small allowlist, with metrics for verification failures, unknown references, mismatches,
  invalid transitions, processing latency, and retry volume.

## Anomaly detection and alerting

The core processor's job is to move money correctly, not to judge whether it should. Risk evaluation
therefore hooks in *after* a transition is decided — never gating the transactional core — so a flaky
rule or notification channel can't affect money movement, the same principle the operational logger
already follows (DECISIONS.md: losing observability "must never turn a committed money operation into
an HTTP 500"). Two tiers, because "large" and "impossible" call for different responses:

- **Hard reject (inline, pre-commit).** A non-finite, negative, or absurd-beyond-any-plausible-payment
  amount is rejected before it reaches the processor, the same way a malformed amount already is. This
  is input validation, not risk scoring, and needs nothing more than the existing rejection log.
- **Soft alert (post-decision, non-blocking).** A large-but-plausible amount, an unusual pattern, or an
  already-flagged state-machine violation should not silently block or reverse money that may well be
  legitimate. Instead the event is scored, recorded, and routed to a human — the transaction's outcome
  doesn't change.

### Rules

A small explicit rule registry, the same shape as the adapter registry: each rule inspects one
normalized event plus enough recent history to judge it, and returns a signal or nothing.

```ts
interface RiskSignal {
  ruleCode: string;
  severity: 'warn' | 'critical';
  message: string;
  context: Record<string, unknown>; // amounts, thresholds, member/provider ids — never secrets
}

interface RiskRule {
  code: string;
  // ctx carries just enough recent history (last N transactions for this member/wallet, member
  // creation date) for velocity/new-member rules to judge without each rule re-querying independently.
  evaluate(event: NormalizedEvent, ctx: RiskContext): Promise<RiskSignal | null>;
}
```

Initial set:

1. **Large amount** — `amount` at or above a threshold configured per currency/provider, in the same
   config module as adapter behavior. Severity scales with magnitude (`warn` at 1×, `critical` at, say,
   5×) rather than one flat cutoff.
2. **Velocity / structuring** — N deposits or withdrawals from the same member inside a rolling window,
   especially several amounts clustered just under the large-amount threshold — the classic sign of
   splitting one payment to dodge a single-transaction alert.
3. **New-member large first transaction** — a member's first deposit or withdrawal exceeds a lower
   threshold than an established member's would; there's no history yet to weigh it against.
4. **Invalid transition / amount mismatch** — `pspCallbackService`'s existing `invalid_transition` and
   `amount_mismatch` outcomes (DECISIONS.md) already reject the callback; this rule is what turns
   "rejected and alerted" (above, "Identity, ordering, and idempotency") from a log line into an actual
   alert a human sees.

### Persistence and dispatch: transactional outbox

A signal is written to one row in `risk_alerts` (`rule_code`, `severity`, `ref_type`/`ref_id`,
`message`, `context` JSON, `dispatched_at`) **inside the same transaction** as the event that raised
it — the P4 commit for a large deposit, or the transaction that records an invalid transition. Either
the money movement and its alert both land, or neither does; there's no window where a large deposit is
credited but never flagged. A unique key on `(rule_code, ref_type, ref_id)` makes alerting idempotent
the same way `psp_events` and the `wallet_txs` partial index already do: a retried callback re-evaluates
rules without writing a duplicate alert.

Delivery to Slack/webhook/PagerDuty/email is a separate, best-effort step: a poller reads undispatched
rows, sends, and marks `dispatched_at` on success; on failure the row simply stays undispatched and is
retried with backoff. The alert already exists durably the moment the triggering transaction commits,
so a notification-channel outage costs timeliness, never the alert itself — and, as with the logger, it
can never turn a valid transaction into a failed request.

### Routing and the existing approval flow

`critical` severity pages on-call directly; `warn` lands in a compliance review queue. For withdrawals
this composes with, rather than replaces, the manual-approval step the system already has: every
withdrawal is created `Pending` for a human to approve (DECISIONS.md, A4), so a large-withdrawal alert
just surfaces alongside that existing review instead of needing a new hold state. Deposits have no
equivalent pending gate — a completed deposit is already credited — so the deposit-side alert is
explicitly retrospective: it drives post-hoc AML/compliance review and, if warranted, a manual
compensating reversal ledger entry (see "Identity, ordering, and idempotency" above), never a silent
rewrite of the credit that already happened.

```mermaid
flowchart LR
    P4["Processor commit<br/>(deposit credit / withdrawal debit /<br/>invalid transition, mismatch)"] --> R["Risk rules<br/>large amount · velocity ·<br/>new member · invalid transition"]
    R -- "no signal" --> N(["no alert"])
    R -- "signal" --> AL[("risk_alerts row<br/>(same transaction, dedup'd)")]
    AL -.-> POLL["Dispatcher polls<br/>undispatched rows"]
    POLL -- "sent" --> DONE["dispatched_at set"]
    POLL -- "failed" --> RETRY["retry with backoff"]
    POLL --> SLACK["on-call (critical)"]
    POLL --> QUEUE["compliance queue (warn)"]
```

Detection stays deterministic and transactional; delivery stays best-effort and async. Neither can
compromise money-movement correctness — the same separation the rest of this design relies on.

## Sketch

```mermaid
flowchart TD
    A["POST /psp/:provider/callbacks<br/>(raw bytes)"] --> B["Adapter registry + config"]
    B --> S[("Secrets manager")]
    B --> C["verify + normalize"]
    C --> D["NormalizedEvent<br/>{ providerCode, externalRef, eventId?, status, amount }"]
    D --> E["Provider-agnostic processor"]

    subgraph Processor [" "]
        direction TB
        P1["1 . dedupe event ID (when supplied)"]
        P2["2 . lock deposit by (provider, externalRef)"]
        P3["3 . validate amount + state transition"]
        P4["4 . wallet update + append-only ledger<br/>(one DB transaction)"]
        P1 --> P2 --> P3 --> P4
    end

    E --> P1
```

The flow separates provider-specific trust concerns from the shared money-movement path. The adapter
first verifies the callback against provider configuration and secrets, then emits one canonical
event. The core processor deduplicates and locks before checking amount and state, so retries and
concurrent deliveries cannot move money twice. Finally, the wallet update and append-only ledger
entry commit in one database transaction: either both succeed, or neither does.
