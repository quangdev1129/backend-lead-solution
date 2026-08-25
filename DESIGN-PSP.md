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
  currency: string; // canonical ISO currency code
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
changes are rejected and logged. A late `pending` after `completed` is an acknowledged stale no-op,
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

## Provider unit-conversion safeguards

Unit conversion is a trust-boundary concern, not ordinary business logic. A valid-looking value can
still be wrong by `10ⁿ` when a provider sends cents, satoshis, or another currency-specific minor unit.
Only the adapter may convert that value, using an explicit exponent for each supported provider and
currency; the core accepts only the canonical decimal string and never performs provider-specific
scaling.

The deposit amount stored at creation remains authoritative. The normalized callback amount is a
cross-check: if the two differ after exact decimal conversion, processing stops without changing the
deposit, wallet, or ledger. Contract tests pin each exponent to documented provider fixtures and
boundary cases, asserting exact raw → canonical values without floating-point arithmetic. This makes
an otherwise plausible 100× or 1000× conversion error fail in CI rather than move money incorrectly.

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

## Sketch

```mermaid
flowchart TD
    A["POST /psp/:provider/callbacks<br/>(raw bytes)"] --> B["Adapter registry + config"]
    B --> S[("Secrets manager")]
    B --> C["verify + normalize"]
    C --> D["NormalizedEvent<br/>{ providerCode, externalRef, eventId?,<br/>status, currency, amount }"]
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
