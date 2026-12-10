# Freemius as the default billing provider

Status: approved for implementation on 2026-12-01. Implementation is on `codex/freemius-billing`. External payment verification remains a release requirement.

## Intent and confirmed requirements

Add Freemius as the third provider in CareerSIM's shared billing system. Make it the default for new purchases. Retain Creem and Polar for future use.

The user reports no paying customers on Creem or Polar. No subscription transfer or customer migration is needed. Preserve stored history and pending checkout records rather than assuming those tables are empty.

Keep Free, Plus, and Pro, configured prices, limits, quota counters, and access policies. The current default prices are USD 9 monthly or 90 annually for Plus, and USD 49 monthly or 490 annually for Pro. Configuration remains authoritative.

## Approaches

Replacing Creem or Polar removes integrations the user wants to retain. A separate Freemius billing system duplicates access rules and duplicate-purchase controls.

The user selected a third adapter in the existing shared system. Freemius handles new purchases by default, while the other adapters remain available through configuration. Hosted checkout and the hosted customer portal are implementation recommendations to keep the first version small.

## Scope and exclusions

Extend provider configuration, catalog mappings, persistence, checkout orchestration, webhooks, reconciliation, portal access, catalog checks, documentation, and regression tests.

Do not add credits, usage-based billing, trials, lifetime purchases, automatic provider fallback, or self-service plan changes. Do not replace the existing pricing or account UI with a Freemius starter kit. No Paddle code was found to remove.

This design does not enable live payments. Freemius account approval, product setup, credentials, sandbox validation, deployment, and live payment acceptance remain unverified.

## Provider defaults and catalog

Use `freemius | creem | polar` as the closed provider identifier. New defaults are `BILLING_DEFAULT_PROVIDER=freemius`, `FREEMIUS_ENABLED=true`, `CREEM_ENABLED=false`, and `POLAR_ENABLED=false`. Keep `BILLING_ENABLED=false` until release verification passes. Existing explicit configuration overrides defaults.

Keep the existing country-routing policy. Empty overrides route all new purchases to Freemius. Stored billing operations continue to use their recorded provider. Disabled providers require no credentials and make no remote calls.

Use one Freemius SaaS product with Plus and Pro plans and the four tier and interval combinations. Freemius's checkout represents the selection through plan, pricing, and billing cycle fields. Do not impose Creem's four-distinct-product-ID rule on Freemius. [Checkout configuration](https://freemius.com/help/documentation/checkout/integration/freemius-checkout-buy-button/)

Add server-only settings for enablement, sandbox mode, product ID, API key, secret key, public key, and allowlisted plan and pricing selections. Final setting names follow the pinned SDK contract. Separate sandbox data from production data, including webhook processing and remote identity bindings. Do not assume Freemius has separate API hosts. [SDK setup](https://freemius.com/help/documentation/saas-sdk/js-sdk/installation/)

Adapt catalog resolution so every paid choice has an unambiguous provider-scoped identity. For Freemius, include the billing cycle when pricing IDs cover multiple intervals. Preserve Creem and Polar mappings and historical stored identifiers. Validate actual price, USD currency, recurrence, quantity, tax presentation, and absence of trials or automatic discounts before launch.

## First implementation checkpoint

Before building the complete flow, inspect the pinned official SDK and run a focused sandbox exercise when credentials are available. Establish the following contracts:

- How an authenticated CareerSIM UUID binds to a Freemius customer before a purchase, without claiming a customer by email alone.
- How generated hosted links relate to the persisted attempt, and whether the provider exposes a checkout ID, expiry, recovery lookup, or idempotent operation.
- How repeated clicks, stale links, changed plan selections, and lost responses avoid a second billable subscription.
- Which authoritative payment records establish paid period boundaries, refunds, disputes, renewal failure, and license revocation.
- Whether the hosted portal can preserve the current restriction on self-service tier and interval changes.

Use Freemius's single-active-subscription setting as an additional control. Prove its behavior during concurrent checkouts rather than assuming it replaces the account lock. [SaaS integration](https://freemius.com/help/documentation/saas/saas-integration/)

Public documentation describes generated links but does not establish compatibility with our recoverable checkout contract. Record the verified result before choosing an implementation. An unsupported operation requires a small, explicit change to the shared contract and its callers. Never fabricate a remote checkout ID or expiry. If safe recovery cannot be established, keep new purchases closed and document the operator recovery procedure.

This checkpoint may refine implementation details. A change to account security, access policy, or purchase behavior needs a design update before implementation continues.

## Persistence and ownership

### Checkout recovery decision, 2026-12-09

The documented create-user operation links an existing Freemius user, so a lost response can retry the same verified identity on the same local attempt. No email-based ownership lookup is added. Unpaid Freemius attempts now have a 30-minute local deadline anchored to their original creation time. This permits another choice at the same provider after an authoritative subscription read, while retaining the customer binding. Fresh creation gets a 30-second retry window; ambiguous responses recover immediately.

Local expiry cannot revoke an already-open link. The implementation therefore requires `FREEMIUS_SINGLE_SUBSCRIPTION_VERIFIED=true` for new checkout, after operators enable and test the provider's documented single-subscription restriction. Old delivered Freemius links continue to block cross-provider replacement. Creem and Polar retain their existing closure rules. Alternatives were an indefinite support block, which leaves the reported retry failures unresolved, and unconditional expiry, which permits overlapping payable links without verified provider protection. Live concurrency verification remains a release requirement.

Add `freemius` to the PostgreSQL provider enum through an additive migration. Keep provider-scoped uniqueness and foreign keys, existing rows, and the account-wide billing lock.

Persist the Freemius customer, subscription, and license references required for direct reconciliation. Associate licenses with subscription records, preserving historical associations when a license survives a subscription replacement. Keep a unique provider-scoped ownership binding so a license cannot grant access to two local accounts.

Add minimal normalized evidence for license deletion or revocation and payment dispute resolution where current inbox fields are insufficient. A deleted license may no longer be retrievable, so a signed deletion event must survive retries. Avoid storing full webhook bodies or license secrets.

Do not create parallel Freemius quota or entitlement tables. The existing aggregate snapshot and entitlement service remain responsible for user access.

## Checkout and customer portal

Keep authenticated API checkout admission and the account-wide lock. Persist the attempt before remote work and recheck existing obligations across providers. Reuse a safely recoverable matching attempt; block unresolved attempts that might still accept payment.

Resolve the selected plan and cycle on the server. Establish an immutable remote-customer binding and verify remote ownership on subsequent reads. Read-only checkout email is a convenience, not proof of account ownership. Freemius supports customer-specific checkout tokens, but their suitability for first-purchase binding must be verified. [Checkout user tokens](https://freemius.com/help/documentation/checkout/features/pre-populate-user-info/)

Return a hosted checkout URL through the existing API shape. Keep secrets in `api/`. Prefer the official backend SDK and its required checkout package if they support the verified contracts. Use validated REST calls for documented gaps. [Backend SDK](https://freemius.com/help/documentation/saas-sdk/js-sdk/)

The browser return triggers synchronization and confirmation UI. It never grants paid access. If consuming Freemius return parameters, verify the signature and then fetch authoritative records. A closed browser must not prevent purchase completion. [Hosted checkout redirects](https://freemius.com/help/documentation/checkout/integration/hosted-checkout/)

Generate portal links on the backend for the stored remote customer. Keep invoice, payment-method, and cancellation management available when `BILLING_ENABLED=false`. Verify portal settings before exposing the link. If plan switching cannot be disabled, use supported management-specific links and the existing contact path instead of exposing an unrestricted portal.

## Webhooks, synchronization, and access

Add a Freemius-specific webhook route alongside the existing routes. Verify `x-signature` with HMAC SHA-256 over the original request bytes using the product secret key. Persist provider-scoped event identity before acknowledgement. Reuse inbox retries, backoff, account locking, and reconciliation. [Webhook signatures](https://freemius.com/help/documentation/saas/events-webhooks/)

Subscribe to license lifecycle events for access synchronization, including creation, extension, shortening, update, cancellation, expiry, plan change, and deletion. Use payment and subscription evidence for the existing financial and renewal rules. [License synchronization](https://freemius.com/help/documentation/saas/saas-integration/)

Refresh authoritative records instead of applying stale webhook snapshots. Retain verified deletion and financial evidence when remote reads omit it. Resolve missing identity bindings through stored customer or license references and retry. Do not attach purchases by webhook email.

Preserve the existing policies:

- Verified payment grants access through the actual paid period. An active license or subscription alone does not establish payment.
- Voluntary cancellation stops renewal while retaining paid access. Distinguish this from license revocation.
- A failed paid renewal permits the existing 72-hour grace. No grace follows an unpaid initial checkout or voluntary cancellation.
- A full current-period refund or open or lost current-period dispute removes access. Partial or historical refunds follow the current policy.
- Restore disputed access only with verified resolution. Handle `payment.dispute.closed` according to its documented refund meaning rather than treating it as a seller win. [Payment events](https://freemius.com/help/documentation/saas/events-webhooks/)
- Provider outages cannot extend verified access. Multiple billable subscriptions block new purchases without combining allowances.

## Code boundaries

The affected owners are `api/src/modules/billing/`, `api/src/config/env.ts`, `api/src/server.ts`, `api/src/db/schema.ts`, migrations, and `api/scripts/check-billing-catalog.ts`. Add `freemius.ts` for provider-specific requests and normalization.

Replace two-provider fallthroughs and hardcoded provider lists where adding Freemius would otherwise select Polar accidentally. Make only the contract changes needed for Freemius and migrate all affected callers together.

Update `api/tests/`, billing fixtures, environment examples, deployment configuration, and `docs/BILLING.md`. Change `web/` only where checkout confirmation, management availability, or shared contracts require it. Preserve current country selection behavior and quota consumers.

## Verification and rollout

Local checks cover additive migrations with existing rows, three-provider routing, disabled-provider isolation, catalog resolution, ownership mismatch, concurrent attempts, lost responses, webhook forgery and replay, deleted licenses, renewal boundaries, refunds, disputes, outages, and unchanged quotas. Retain Creem and Polar regression coverage.

Run API tests, typecheck, and lint. Run web tests, typecheck, and lint when shared contracts or UI change. Extend `billing:check` with read-only Freemius catalog verification.

Before enabling production checkout, exercise all four paid combinations, signed public webhook delivery, missed-event recovery, renewal, cancellation, refund and dispute handling, and the purchase kill switch in sandbox. Freemius sandbox generates test licenses, subscriptions, payments, and webhooks. [Sandbox testing](https://freemius.com/help/documentation/checkout/integration/testing/)

Record actual evidence and unresolved limits. Confirm Freemius approval and the separate production configuration before an authorized release. Keep the existing Pro channel requirement. Rollback closes purchases while preserving payment processing and uses code that understands Freemius records.

## Decisions left to implementation

The builder chooses exact setting names, the compatible SDK version, and the smallest provider-reference schema supported by the verified contracts. The identity, recovery, and portal checkpoint must be resolved before presenting the integration as ready for release.

After approval, write the implementation plan in dependency order: provider contract verification, configuration and persistence, adapter and catalog, checkout and management, webhook synchronization, regression checks, and release evidence.

## Implementation decisions

Freemius checkout links have no remote session ID or established expiry. The shared contract now represents generated links explicitly, with local intent recovery through a persisted, environment-scoped customer binding. Unknown customer creation stays unresolved.

Newly discovered payment periods are capped at one calendar billing cycle and the provider's deadline. Renewals reconstruct intervening verified payments in order, retaining the original subscription day for month-end and leap-year boundaries. Known payment periods cannot grow from manual license extensions. Expiry shortened before a paid period starts is revocation rather than a failed read. Sandbox verification must cover first synchronization, early and late renewals, and missed-event catch-up.

The public product catalog is shared between sandbox and production checkout modes. Financial records and persisted remote references remain environment-scoped. The automatic audit verifies documented catalog facts; tax presentation and checkout discounts require separate manual release evidence because the documented catalog exposes no corresponding tax-presentation field. A green catalog audit does not complete those checks.

`FREEMIUS_PORTAL_ENABLED` defaults to false until the operator verifies that self-service plan changes remain restricted. This setting is independent of the purchase kill switch.
