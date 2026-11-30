# Freemius billing implementation plan

> **For agentic workers:** Use superpowers:executing-plans to implement this plan task by task. Steps use checkbox syntax for tracking.

**Goal:** Add Freemius as the third billing provider and the default for new purchases, retaining Creem and Polar.

**Architecture:** Reuse shared checkout admission, synchronization, entitlements, and reconciliation. Keep Freemius wire models inside its adapter. Represent generated hosted links explicitly rather than inventing remote checkout sessions.

**Tech stack:** Fastify, TypeScript, Drizzle/PostgreSQL, Zod, Vitest/PGlite, official Freemius SDK for checkout generation, validated REST for financial reads.

**Spec:** `docs/superpowers/specs/2026-12-01-freemius-billing-design.md`, approved for implementation on 2026-12-01.

## Global constraints

- Work on `codex/freemius-billing` as requested. Do not merge, push, deploy, or enable live purchases.
- Defaults: Freemius enabled and selected, Creem and Polar disabled, `BILLING_ENABLED=false`.
- Preserve all current prices, limits, grace, refund, dispute, cancellation, and duplicate-subscription rules.
- Never bind an existing remote account by email alone or treat a browser redirect as payment proof.
- Store minimal normalized evidence. Keep credentials and license secrets out of logs and Git.
- Sandbox and production references must be distinct and remote financial records must match the configured environment.

## Review focus

- A generated link has no remote session ID or known expiry. Repeated requests must reuse the account's intent, not create a second intent.
- A lost customer-creation response must block automatic reassignment or blind retry.
- A deleted license must remain revoked after webhook acknowledgement and failed remote reads.
- Partial refunds and dispute wins must not erase a verified full refund or later suspension.
- Explicit legacy provider configuration must continue working after the defaults change.

### Task 1: Provider selection, catalog, and persistence

**Files:** `api/src/modules/billing/routing.ts`, `catalog.ts`, `api/src/config/env.ts`, `api/src/db/schema.ts`, new migration `0015_freemius.sql`, migration journal, and affected fixtures.

**Interfaces:** Extend `BillingProviderId` with `freemius`. Add Freemius product, plan, pricing, credential, and environment settings. `productForChoice` emits an unambiguous Freemius identity containing environment, product, plan, pricing, and interval. `choiceForProduct` reverses only allowlisted identities. Persist subscription license references and normalized license-deletion evidence.

- [x] Add tests that default routing selects Freemius, explicit legacy routes work, disabled providers need no credentials, and shared monthly/annual pricing IDs resolve distinct choices.
- [x] Run the new tests and observe missing-provider/configuration failures.
- [x] Implement the configuration, catalog, and additive migration. Replace two-provider fallthroughs with explicit mappings. Preserve legacy IDs and rows.
- [x] Run routing, environment, catalog, and populated migration tests. Expected: all pass.
- [x] Commit with `feat(billing): add Freemius configuration and storage`.

### Task 2: Explicit generated links and customer binding

**Files:** `api/src/modules/billing/provider.ts`, `billing.service.ts`, `billing.schema.ts`, `sync.ts`, new `freemius.ts`, and `api/tests/billing.freemius.test.ts`.

**Interfaces:** `createFreemiusProvider(config, db, request = fetch): BillingProvider`. Extend checkout results to distinguish generated links with `id: null` from remote sessions. Pass the persisted customer and choice to link recovery. Add normalized local-attempt correlation to paid orders without fabricating a remote checkout ID.

- [x] Add transport-backed tests for hosted link generation, verified customer creation and persisted binding, missing or unverified local email, unknown customer-creation outcome, repeated link generation, and environment isolation.
- [x] Run the new tests and observe missing-adapter or missing-contract failures.
- [x] Use the pinned official SDK for hosted link/sandbox generation. Create a customer only from the authenticated account, persist the returned remote ID before exposing checkout, and use customer-specific checkout tokens. Existing conflicting remote email ownership requires support.
- [x] Recover generated links only from a persisted customer binding and the existing attempt. Keep unknown customer creation unresolved. Keep account-wide duplicate admission and choice conflicts.
- [x] Run adapter tests and shared provider concurrency tests. Expected: all pass.
- [x] Commit with `feat(billing): add Freemius hosted checkout`.

### Task 3: Financial normalization and management

**Files:** `freemius.ts`, `sync.ts`, `billing.schema.ts`, and Freemius adapter tests.

**Interfaces:** `fetchSnapshot(userId, references)` consumes persisted customer, subscription, license, order, and inbox evidence. It returns the existing `BillingSnapshot`. Remote references are environment-scoped. `createPortal(userId)` uses the stored binding. `revokeSubscription(subscriptionId)` stops renewal through the documented endpoint.

- [x] Add tests for actual paid access, cancellation, failed renewal, expired/revoked/deleted license, full/partial/historical refunds, dispute open/lost/won, pagination, customer mismatch, wrong environment/currency/product, and provider errors.
- [x] Observe the new behavioral failures before implementing normalization.
- [x] Validate REST responses and paginate complete customer collections. Join payments, subscriptions, and licenses by verified ownership. Preserve known payment periods and use provider period evidence rather than local timeout or arbitrary access extension.
- [x] Keep portal plan changes disabled by configuration or use the existing contact fallback until portal restrictions are verified. Do not expose unrestricted upgrades.
- [x] Run adapter, sync, entitlement, and cancellation tests. Expected: all pass.
- [x] Commit with `feat(billing): synchronize Freemius payment lifecycle`.

### Task 4: Signed webhooks and runtime registration

**Files:** `api/src/modules/billing/webhook.route.ts`, `reconcile.ts`, `sync.ts`, `api/src/server.ts`, new `api/tests/billing.freemius-webhook.test.ts`, shared provider tests.

**Interfaces:** `freemiusBillingWebhookRoutes` uses the existing webhook options plus configured product/environment validation. It persists event, customer, payment, license, and suspension evidence before acknowledgement. All provider registration and reconciler lists include Freemius.

- [x] Add route tests for raw-byte HMAC validation, malformed payload, wrong product/environment, disabled adapter, replay, missing binding, deletion after remote removal, and payment-dispute resolution.
- [x] Observe failures, then implement the route and minimal inbox/reference changes.
- [x] Verify webhook and reconciliation processing across all three providers, including a disabled legacy adapter and a lost event. Expected: all pass.
- [x] Commit with `feat(billing): process Freemius webhooks`.

### Task 5: Catalog audit, operations, and final verification

**Files:** `api/scripts/check-billing-catalog.ts`, its tests, `api/.env.example`, deployment examples where present, `docs/BILLING.md`, the design, and this plan.

**Interfaces:** `runBillingCatalogCheck(source, request)` audits only enabled providers. Freemius uses read-only plan/pricing requests and validates four configured choices without logging secrets or response bodies.

- [x] Add audit tests for enabled-provider selection, shared pricing IDs, price/currency/quantity/trial mismatches, and failed reads. Observe failures, then implement the audit.
- [x] Document Freemius setup, exact webhook events, identity recovery, environment isolation, portal restrictions, sandbox exercises, and rollback. Update defaults and mark external checks unperformed.
- [x] Run the full API suite, typecheck, lint, and the web contract suite. Run web typecheck/lint if shared UI contracts change. Expected: all applicable local checks pass.
- [x] Have a fresh reviewer inspect the whole branch against the approved design. Fix important findings with focused regression tests, then rerun affected checks.
- [x] Commit with `docs(billing): document Freemius setup and release checks`. Leave the branch available for user review.

## Execution record

The user authorized implementation directly, so execution continues in this chat without another plan-approval question. Baseline setup initially found missing installed `ms` and Polar SDK dependencies. Restore the committed dependency installation before interpreting tests. Sandbox credentials and merchant approval have not been supplied; external checks remain release requirements.

Implementation completed on `codex/freemius-billing`. Tasks 2 through 4 share commit `156aa7e` because the provider contract, adapter, evidence storage, and runtime must ship together. Task 1 is commit `128d28b`.

Final verification: 765 API tests passed, with five existing Redis-dependent tests skipped because `QUOTA_TEST_REDIS_URL` is unset. All 206 web tests passed. API and web typechecks passed, API lint passed, and generated Drizzle metadata matches the schema. Independent review findings were reproduced and fixed, including missed-renewal catch-up, manual license date changes, and suspension during provider outages. The documented portal `link` response was verified against the pinned SDK and official API documentation.

No real Freemius account, product, webhook delivery, payment, deployment, or live checkout was exercised. New purchases and the unrestricted customer portal remain disabled by default. Tax presentation, checkout discounts, and real period boundaries still require the runbook's manual sandbox evidence.
