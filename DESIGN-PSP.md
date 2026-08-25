# DESIGN-PSP.md — Integrating dozens of PSPs

## Problem

`pspCallbackService.handlePspCallback` (A2) already has the part that's hard to get right: locking,
idempotency, ledger writes. What it shouldn't have to know about is that PSP #14 signs callbacks
with an HMAC in a custom header while PSP #22 uses mutual TLS and a totally different JSON shape.
The goal is to keep that core pipeline provider-agnostic and push everything provider-specific to
the edge.

## Design

**1. A `PspAdapter` interface per provider**, responsible only for turning a raw, provider-specific
callback into a common shape:

```ts
interface PspAdapter {
  code: string; // e.g. "stripe", "adyen", "local-bank-xyz"
  verify(rawBody: Buffer, headers: Record<string, string>): NormalizedEvent; // throws if invalid
}

interface NormalizedEvent {
  pspRef: string;
  status: 'completed' | 'failed';
  amount?: string; // cross-checked against the stored deposit; mismatch -> 409, deposit stays
                    // pending rather than being marked failed (see DECISIONS.md)
}
```

Verification (HMAC secret + header name, signature algorithm, replay-window checks, whatever a
given provider requires) lives entirely inside that provider's adapter. Nothing outside the adapter
parses a provider's raw payload format.

**2. A registry, keyed by provider code**, resolved from the route: `POST /psp/:provider/callbacks`.
The route layer's only job is `registry.get(req.params.provider).verify(rawBody, req.headers)` —
same shape as today's route, just with the provider resolved dynamically instead of hardcoded.

**3. Config-driven, not hardcoded.** Each provider's secrets and behavior (which header carries the
signature, HMAC vs. RSA, tolerance window) live in a `psp_configs` table or a secrets-manager entry
keyed by provider code — not in adapter source. Adding PSP #23 means adding one adapter class + one
config row; it never touches the registry, the route, or `pspCallbackService`.

**4. The normalized event feeds the exact same idempotent pipeline built for A2.** `handlePspCallback`
already only depends on `{ pspReference, status }` — that doesn't change. The lock-by-reference,
no-op-if-already-processed, unique-index-backstop logic is entirely reusable as-is; multi-PSP support
is purely an adapter-and-routing concern layered in front of it.

## Testing against real providers in CI

- **Contract tests via recorded fixtures.** For each provider, keep golden raw-payload files
  (captured from their docs/sandbox) and assert `adapter.verify(fixture)` produces the expected
  `NormalizedEvent`, including fixtures for known-bad signatures. Runs in every CI build, no network.
- **A local mock PSP server** for integration tests that exercise the full route → pipeline → ledger
  path without hitting a real provider — mirrors the *shape* of a real callback, not the trust
  boundary.
- **Sandbox-credential smoke tests, gated separately.** For providers with a real sandbox, a small
  suite that actually round-trips against it — behind a flag/separate CI job, not blocking the main
  pipeline, since third-party sandbox flakiness shouldn't block unrelated merges.

## Sketch

```
                     POST /psp/:provider/callbacks
                                 │
                                 ▼
                        ┌─────────────────┐
                        │   Adapter        │   registry.get(provider)
                        │   Registry       │──────────────┐
                        └─────────────────┘               │
                                                            ▼
                                                  ┌───────────────────┐
                                                  │  PspAdapter        │  verify() + normalize
                                                  │  (per provider)    │  — signature check lives here
                                                  └───────────────────┘
                                                            │
                                                            ▼  NormalizedEvent
                                                  ┌───────────────────┐
                                                  │ handlePspCallback  │  unchanged from A2:
                                                  │ (shared pipeline)  │  lock deposit row (FOR UPDATE)
                                                  └───────────────────┘  → status check (no-op if done)
                                                            │            → amount cross-check (409 if
                                                            │              mismatched, stays pending)
                                                            │            → credit wallet + ledger row
                                                            ▼
                                                  ┌───────────────────┐
                                                  │ wallets/wallet_txs │
                                                  └───────────────────┘

   psp_configs (DB/secrets manager) — per-provider secret, header name, algorithm
   → read by the matching adapter at verify() time, never hardcoded.
```
