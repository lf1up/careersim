# Subscription operations

The active billing implementation is in `api/`, with account and pricing UI in `web/`, voice accounting in `api/` and `agent/`, and creator inventory enforcement in the `careersim-studio` source plugin. Do not configure the deprecated Stripe integration in `backend/`.

This is a launch runbook, not evidence that sandbox or production billing has passed. No product creation, payment, invitation, provider contact or deployment is authorized by implementing this feature. Use synthetic accounts and sandbox payment methods for verification. Never include access tokens, webhook secrets, checkout URLs, customer data or card details in evidence.

All tiers include this shared benefit on pricing and account pages:

- Creator plugin access for custom personas and simulations

## Release status and gates

`BILLING_ENABLED` defaults to false and controls new purchases for both paid tiers. Freemius starts enabled as the default provider; Creem and Polar start disabled on fresh installations. Existing deployments must keep each provider enabled until its obligations are resolved. Provider enablement does not open checkout by itself. Pro checkout also requires a configured Freemius Pro plan/pricing or both Pro products for the selected legacy provider, plus a configured private channel.

Keep the purchase gate closed until the release checks pass. Verify Freemius merchant approval, production credentials, catalog setup, and payment acceptance. The legacy first-purchase flow also requires elevated customer-creation permissions. The merchant reports completing Creem KYC, with complete store approval, live product configuration, and payment acceptance still to be verified.

Pro provides its published usage limits, shared Creator plugin access, and these additional benefits:

- Guidance and support from the development team
- Chat directly with the developers
- Help decide the project's future together
- Early access to upcoming features, including MCP and API access

Configure and test the private channel and manual membership procedure. Do not silently change the published benefits.

| External launch check | Current evidence | Release consequence |
| --- | --- | --- |
| Four sandbox tier/interval mappings and read-only catalog audit | Not observed; sandbox credentials/mappings not supplied to this implementation | Block paid checkout until validated |
| Four sandbox purchases and paid lifecycle transitions | Not observed | Block each unverified product/flow |
| Freemius merchant approval and first-purchase activation | Hosted checkout supports signed return and receipt-key recovery | Verify both paths against the product in sandbox |
| Freemius recovery after a lost customer response or abandoned link | Local retry and 30-minute attempt expiry are tested; provider concurrency protection is not verified | Keep `FREEMIUS_SINGLE_SUBSCRIPTION_VERIFIED=false` until the product's single-subscription restriction passes sandbox verification |
| Freemius checkout tax presentation and automatic discounts | Not observed; catalog API does not establish these facts | Block paid checkout until separately verified |
| Signed public webhook delivery, replay and catch-up | Not observed against Freemius, Creem or Polar | Block paid checkout |
| Portal next-period changes for every tier/interval pair | Not observed; self-service switching stays disabled | Keep contact fallback; do not enable switching |
| Provider dispute signal or tested dashboard-to-local suspension | Not observed against Freemius, Creem or Polar | Block paid checkout until a working suspension path is tested |
| Pro private channel and membership controls | No channel/membership evidence recorded | Block Pro purchase |
| Configured self-hosted LiveKit end-to-end checks | Not observed in this task | Block paid voice claims until verified |
| Deployment destination, secret configuration, release artifacts | Not deployed by this task | Perform only in an authorized release |

Local tests demonstrate implementation behavior using deterministic provider fixtures. They cannot replace these provider and deployment checks. Record actual command outcomes in the release evidence described below, including failures and blocked checks.

## Catalog and tax contract

Configure one server-only allowlisted Freemius product, a distinct Plus and Pro plan, and a pricing ID for each tier. Monthly and annual selections share that tier's pricing ID and differ by `billing_cycle` 1 or 12. Configure four distinct server-only allowlisted products per enabled Creem or Polar provider. Creem IDs start with `prod_`; Polar IDs are UUIDs. Arbitrary URLs are not product IDs. Free has no product. Keep sandbox and production deployment configuration separate. Freemius can reuse the same product, plan, and pricing IDs and product keys in both modes. Its checkout sandbox token selects test transactions; a name or price never identifies a user's tier.

| Creem product setting | Retained Polar product setting | Tier | Price setting | Default USD cents | Interval | Count |
| --- | --- | --- | --- | ---: | --- | ---: |
| `CREEM_PLUS_MONTHLY_PRODUCT_ID` | `POLAR_PLUS_MONTHLY_PRODUCT_ID` | Plus | `PLUS_MONTHLY_PRICE_CENTS` | 900 | `month` | 1 |
| `CREEM_PLUS_YEARLY_PRODUCT_ID` | `POLAR_PLUS_YEARLY_PRODUCT_ID` | Plus | `PLUS_YEARLY_PRICE_CENTS` | 9000 | `year` | 1 |
| `CREEM_PRO_MONTHLY_PRODUCT_ID` | `POLAR_PRO_MONTHLY_PRODUCT_ID` | Pro | `PRO_MONTHLY_PRICE_CENTS` | 4900 | `month` | 1 |
| `CREEM_PRO_YEARLY_PRODUCT_ID` | `POLAR_PRO_YEARLY_PRODUCT_ID` | Pro | `PRO_YEARLY_PRICE_CENTS` | 49000 | `year` | 1 |

| Freemius setting | Meaning |
| --- | --- |
| `FREEMIUS_PRODUCT_ID` | One SaaS product, numeric ID |
| `FREEMIUS_PLUS_PLAN_ID`, `FREEMIUS_PLUS_PRICING_ID` | Plus monthly and annual, USD 9 and 90 by default |
| `FREEMIUS_PRO_PLAN_ID`, `FREEMIUS_PRO_PRICING_ID` | Pro monthly and annual, USD 49 and 490 by default |

Freemius plan, pricing, and product IDs are positive decimal strings. The server fixes the checkout billing cycle, USD currency, and quantity to one. Configure pricing `licenses=1`, explicit monthly/annual prices, no lifetime price, plan `trial_period=null`, and no product annual renewal discount. The two tiers must use distinct plan and pricing IDs. No four-product rule applies to Freemius.

Price settings are positive integer USD cents, up to 2,147,483,647. Omitted settings use the defaults above. The API catalog and read-only catalog audit share these settings. Configure the same amounts on the corresponding products at every enabled provider before enabling purchases; changing an environment value does not change a provider product's charge. The `PLUS_*` price names map to the Plus tier, matching its existing paid-limit settings.

Freemius synchronization records the provider-reported payment and refund amounts after validating ownership, USD currency, allowlisted plan and pricing IDs, and positive payment amounts in whole cents. Historical payments and renewals can differ from today's catalog price. Changing a price setting must not prevent those records from synchronizing.

For Creem and Polar, configure active, unarchived products with a fixed USD amount, recurring billing at count 1, no trial, and explicit `exclusive` tax behavior. Creem uses `price`, `currency`, `billing_type`, `billing_period`, `recurring_interval`, `recurring_interval_count`, and `tax_mode`. Polar requires exactly one active fixed price; archived historical prices do not count. Listed prices are before applicable checkout taxes. `location` and `inclusive` do not satisfy that contract; the catalog check rejects both. See Creem's [product reference](https://docs.creem.io/api-reference/endpoint/get-product), Polar's [product configuration](https://polar.sh/docs/api-reference/products/create) and [checkout tax behavior](https://polar.sh/docs/api-reference/checkouts/get-session). Verify actual buyer-country checkout presentation before launch. Do not infer tax handling from a product display name or an organization default.

Yearly means a recurring full upfront yearly payment with yearly auto-renewal. Show the full annual total prominently. The "2 months free" badge appears only when the configured yearly price equals ten monthly payments, a 16.67% saving relative to twelve monthly payments. Other yearly prices omit that badge. There is no coupon, installment plan, lifetime product, usage charge or automatic overage. Both intervals grant identical caps. Annual purchase and interval changes never reset counters or grant a year of voice minutes upfront.

Run the read-only check in a shell with an injected sandbox-only secret environment:

```sh
pnpm -C api billing:check
```

The command audits every enabled provider independently using the shared four price settings. It defaults to `FREEMIUS_ENABLED=true`, `CREEM_ENABLED=false`, `POLAR_ENABLED=false`, and sandbox environments. Flags accept `true`, `false`, `1`, or `0`. Disabled providers need no credentials and make no requests, even if stale credentials or mappings remain configured.

For Freemius, supply `FREEMIUS_API_KEY`, `FREEMIUS_ENVIRONMENT`, and the five product/plan/pricing IDs above. The read-only audit does not need Freemius secret/public keys or portal enablement. For Creem, supply `CREEM_API_KEY`, `CREEM_ENVIRONMENT`, and four `CREEM_*_PRODUCT_ID` values. For enabled Polar, supply `POLAR_ACCESS_TOKEN`, `POLAR_ENVIRONMENT`, and four `POLAR_*_PRODUCT_ID` values. Environments accept only `sandbox` or `production`. Webhook secrets are not needed for this read-only audit.

The Freemius audit sends only GET requests to `api.freemius.com` for both environments. It reads `/v1/products/{product_id}.json`, `/v1/products/{product_id}/plans/{plan_id}.json`, and `/v1/products/{product_id}/plans/{plan_id}/pricing/{pricing_id}.json`. It validates product identity, renewal discount, plan ownership, explicit absence of trials/lifetime pricing, quantity, currency, and both configured prices. Amounts in Freemius responses are USD decimal amounts; application settings remain cents. Missing required catalog facts fail the audit. Product `environment` metadata does not select checkout mode and the audit does not compare it with `FREEMIUS_ENVIRONMENT`. The [official sandbox guide](https://freemius.com/help/documentation/checkout/integration/testing/) creates sandbox links for an existing product and plan. The [SDK checkout guide](https://freemius.com/help/documentation/saas-sdk/js-sdk/checkout/#generating-sandbox-links-or-options) uses `isSandbox=true` to add sandbox authorization to that same product. Customer, license, subscription, and payment environment checks remain mandatory during synchronization. The [official plan API](https://freemius.com/help/api/plans/retrieve/) and [pricing API](https://freemius.com/help/api/plans/retrieve-pricing/) define these fields and the `{ pricing: ... }` response wrapper.

The legacy audits send only product GET requests to fixed hosts: `test-api.creem.io` or `api.creem.io`, and `sandbox-api.polar.sh` or `api.polar.sh`. It refuses redirects, uses a 15-second request timeout, and exits nonzero for missing configuration, invalid prices, unreadable products, malformed responses, or catalog mismatches. The audit needs no database or unrelated application environment and does not load `.env` automatically. It never creates or updates products.

Load secrets through the release environment's secret manager. Do not put tokens in command arguments or chat. Reports contain provider and tier/interval labels and known mismatch fields, never product IDs, provider bodies, credentials, or raw exception messages.

A passing audit confirms the documented catalog facts only. Freemius catalog responses do not establish tax presentation or the absence of checkout coupons. The command always prints `MANUAL tax presentation and checkout discounts not verified; required before release` for Freemius. This manual warning does not change a correct catalog result to a failure. Implementation decision: keep machine-verifiable catalog correctness separate from mandatory manual release evidence, rather than inventing a tax field or an operator override. Before release, record actual sandbox checkout evidence for applicable buyer countries, pre-tax price, tax amount, final total, no automatic discount, and subsequent renewal charge. Do not infer these from the catalog passing or Freemius's merchant-of-record role. No such evidence has been collected. Run it again against the explicitly selected production environment during the authorized release, with the production catalog configuration, before purchases are enabled.

## Breaking configuration and API rename

The tiers are `free`, `plus`, and `pro`. Plus remains the middle tier. The former Supporter tier becomes Pro. This is a breaking configuration and API rename, with no compatibility aliases. An old `PRO_*` value means Plus in the previous release and Pro in this release.

| Previous name | Current name | Meaning |
| --- | --- | --- |
| `PRO_*` usage limits and prices | `PLUS_*` usage limits and prices | Preserve the existing Plus values |
| `SUPPORTER_*` usage limits and prices | `PRO_*` usage limits and prices | Preserve the former Supporter values for Pro |
| `POLAR_SUPPORTER_MONTHLY_PRODUCT_ID` | `POLAR_PRO_MONTHLY_PRODUCT_ID` | Keep the same monthly product UUID |
| `POLAR_SUPPORTER_YEARLY_PRODUCT_ID` | `POLAR_PRO_YEARLY_PRODUCT_ID` | Keep the same yearly product UUID |
| `SUPPORTER_CHANNEL_URL` | `PRO_CHANNEL_URL` | Keep the same private channel |
| Tier ID `supporter` | Tier ID `pro` | Rename stored and API tier values |
| API field `supporterAccess` | API field `proAccess` | Verified access to Pro benefits |
| `GET /billing/supporter` | `GET /billing/pro` | Authenticated private-channel instructions |
| Contact reason `supporter` | Contact reason `pro` | Personal Pro support requests |

The API and read-only catalog audit reject legacy `SUPPORTER_*` and `POLAR_SUPPORTER_*` settings, including blank entries, rather than silently applying old Plus settings to the new Pro tier. Remove those old keys after remapping their values.

The usage-limit suffixes are `SESSIONS_CREATE_MAX`, `CHAT_MESSAGES_MAX`, `CUSTOM_SIMULATIONS_MAX`, `CUSTOM_PERSONAS_MAX`, and `VOICE_DAILY_MINUTES_PER_USER`. The price suffixes are `MONTHLY_PRICE_CENTS` and `YEARLY_PRICE_CENTS`. `POLAR_PLUS_MONTHLY_PRODUCT_ID`, `POLAR_PLUS_YEARLY_PRODUCT_ID`, and the `plus` tier ID stay unchanged. API paths above use the deployment's configured version prefix.

1. Keep `BILLING_ENABLED=false` and `NEXT_PUBLIC_PRICING_ENABLED=false` during the transition. Back up the production database and deployed configuration.
2. Move every old `PRO_*` limit and price to its matching `PLUS_*` name first. Remove the old entries before assigning the new Pro values.
3. Move the former `SUPPORTER_*` limits, prices, and channel setting to `PRO_*`. Rename the two `POLAR_SUPPORTER_*_PRODUCT_ID` keys to `POLAR_PRO_*_PRODUCT_ID`, retaining their exact UUID values.
4. Select provider flags explicitly while `BILLING_ENABLED=false`. This release defaults to `BILLING_DEFAULT_PROVIDER=freemius`, `FREEMIUS_ENABLED=true`, and `CREEM_ENABLED=false`. To keep Creem, set `CREEM_ENABLED=true`, `FREEMIUS_ENABLED=false`, and `BILLING_DEFAULT_PROVIDER=creem`, retaining its credentials and product IDs. Review `BILLING_COUNTRY_PROVIDERS` so every route references an enabled provider.
5. To move new purchases to Freemius, configure `FREEMIUS_API_KEY`, `FREEMIUS_SECRET_KEY`, `FREEMIUS_PUBLIC_KEY`, `FREEMIUS_PRODUCT_ID`, `FREEMIUS_PLUS_PLAN_ID`, and `FREEMIUS_PLUS_PRICING_ID` before enabling billing. Enable the product's **Restrict Single Subscription Per User** setting and verify concurrent checkout protection before setting `FREEMIUS_SINGLE_SUBSCRIPTION_VERIFIED=true`. Configure both Pro IDs and `PRO_CHANNEL_URL` before offering Pro. Keep Creem or Polar enabled and configured if existing records still need their remote reads or management.
6. Save the remapped production environment as one atomic configuration update before deployment, preserving every configured value.
7. Stop old API writers before applying migration `0012`. The migration changes `supporter` to `pro` in `billing_customers.snapshot` at `choice.tier` and `pendingChange.choice.tier`, and in `checkout_attempts.tier`.
8. Deploy the compatible API, web, worker, and plugin release together. Update API consumers to `proAccess` and `/billing/pro` in the same release. Old clients and servers do not understand this contract. Do not restart old writers against migrated data.
9. Verify existing Plus and Pro accounts, pending checkouts, current subscriptions, and private-channel access before setting `BILLING_ENABLED=true` and reopening purchases.

Keep existing Polar product UUIDs, customer mappings, and live subscriptions. Do not recreate products or subscriptions to rename tiers. Rename merchant product display names separately in Polar, preserving prices, intervals, and subscriptions. A display-name change alone does not change entitlement mapping. Rollback requires code, configuration, and stored tier values that agree on the same contract.

## Migrate provider ownership

Migration `0013` adds provider-scoped customer mappings, subscription and order keys, webhook identities, and checkout references. It labels all existing billing records `polar` and copies existing customer bindings and snapshots into `billing_provider_customers`. The account-wide verified snapshot remains the source of access. Routing new purchases to Freemius never relabels old subscriptions or moves them between providers.

1. Keep `BILLING_ENABLED=false`. Back up the database and deployed configuration.
2. Stop all old API writers before applying `0013`, after any required `0012` tier rename.
3. Apply the migration with the compatible API release. Verify populated records, foreign keys, existing paid deadlines, and pending checkouts before starting writers.
4. Keep historical Polar mappings. Enable and configure Polar explicitly if those records need remote management or fresh provider reads.
5. Verify rollback against the saved schema and compatible code. Never restart old writers against `0013` or relabel records to make rollback appear compatible.

Remote customer, subscription, order, checkout, and event identities are scoped by provider. The account lock still prevents simultaneous purchases across providers. Multiple renewable subscriptions or conflicting paid grants require reconciliation and block new purchases. Do not sum paid allowances. Preserve the last unambiguous verified access only through its existing deadline.

## Configuration and active deployment path

`docker-compose.local.yml` is the current local Fastify deployment path. Its `api` service loads `api/.env` and overrides database/Redis/agent hostnames and `API_VERSION_PREFIX=v1`. The current bare-container API default has no version prefix. Register the webhook with the actual externally routed prefix, rather than assuming `/v1` everywhere. The web API base URL and voice worker prefix must match.

The old `infrastructure/k8s/base/backend-deployment.yaml` and legacy AWS infrastructure target the deprecated stack. They are not a source of Fastify billing configuration. Before an authorized cloud release, inspect the actual target's service settings, image revision, API prefix, ingress body handling, secret store and job scheduling. This task does not establish a production destination by editing an old manifest.

| Setting | Operator use |
| --- | --- |
| `BILLING_ENABLED` | Opens new paid purchases. Start false; disabling does not revoke paid access or stop enabled-provider webhooks and reconciliation. |
| `BILLING_DEFAULT_PROVIDER` | `freemius` initially. Must name an enabled provider. |
| `BILLING_COUNTRY_PROVIDERS` | Empty initially. Optional comma-separated ISO 3166-1 alpha-2 routes, such as `GE=freemius,US=polar`. Every referenced provider must be enabled. Unknown providers, invalid or duplicate countries, and routes to disabled providers fail startup. |
| `FREEMIUS_ENABLED`, `CREEM_ENABLED`, `POLAR_ENABLED` | Independent provider availability, initially `true`, `false`, and `false`. Disabled providers make no remote reads, accept no new purchases, and perform no remote management. |
| `FREEMIUS_SINGLE_SUBSCRIPTION_VERIFIED` | Defaults false and blocks new Freemius checkout. Set true only after enabling **Restrict Single Subscription Per User** in the product settings and verifying that concurrent old and new links cannot create overlapping subscriptions. It does not disable existing-customer synchronization or portal management. |
| `FREEMIUS_ENVIRONMENT`, `CREEM_ENVIRONMENT`, `POLAR_ENVIRONMENT` | `sandbox` initially; `production` only for an authorized release. Keep each provider's environments separate. |
| `FREEMIUS_API_KEY` | Product-scoped server-only API bearer token for catalog, customers, payments, licenses, and subscriptions. |
| `FREEMIUS_SECRET_KEY`, `FREEMIUS_PUBLIC_KEY` | Server-only product keys for signed webhooks, generated checkout links, and customer-specific authorization. |
| Five Freemius product, plan, and pricing IDs | Server-selected numeric allowlist above. Monthly and annual share pricing per tier. |
| `FREEMIUS_PORTAL_ENABLED` | Defaults false. Enable only after proving hosted management prevents tier and interval switching. Independent of the purchase kill switch. |
| `FREEMIUS_CHECKOUT_RETURN_URL` | HTTPS API URL ending in `{API_VERSION_PREFIX}/billing/freemius/return`. Set it to the same success URL configured in Freemius to enable hosted checkout for first purchases without elevated user-creation permission. |
| `CREEM_API_KEY` | Server-only Creem API key for the selected environment. Never expose through `NEXT_PUBLIC_*`. |
| `CREEM_WEBHOOK_SECRET` | Signing secret for that environment's `/billing/webhook/creem` registration. |
| Four `CREEM_*_PRODUCT_ID` values | Exact server-selected mappings above. |
| `POLAR_ACCESS_TOKEN` | Server-only token for enabled Polar's checkout, customer, subscription, order, and dispute operations. Use least privilege supported by Polar. |
| `POLAR_WEBHOOK_SECRET` | Signing secret for that environment's retained `/billing/webhook` registration. |
| Four `POLAR_*_PRODUCT_ID` values | Retained exact Polar mappings. Disabled Polar needs no credentials or products. |
| `PRO_CHANNEL_URL` | Private channel URL, exposed only to verified Pro subscribers. A hidden URL alone does not enforce membership. |
| `BILLING_CONTACT_URL` | Higher-limit and unavailable-plan contact destination, normally `/contact`. |
| `REDIS_URL` | Shared quota counters required for multiple API instances. Use persistent Redis and retain keys through their quota window. |
| Free limit and window settings | Preserve deployed unprefixed overrides. Default session/message windows are six hours. |
| Five `PLUS_*` limit settings | Plus usage caps, shown below. |
| Five `PRO_*` limit settings | Independent Pro usage caps, shown below. |

With the initial Freemius default and no country overrides, all new purchases use Freemius and pricing shows no country selector. When overrides exist, checkout requires an explicit billing country and the UI submits its uppercase ISO code. Country means the customer's billing address, not merchant residency or an inferred IP, language, or timezone. Selection uses the exact country override or the default provider and never falls back after a timeout or rejected payment. Existing subscriptions and pending checkouts keep their stored provider regardless of routing changes.

Mixed-provider Pro setup is supported. An enabled provider can offer Pro while another offers only Plus. Freemius requires both Pro plan and pricing IDs. Creem and Polar each require both Pro product IDs when either is configured. Pro requires `PRO_CHANNEL_URL` and at least one enabled provider with complete Pro mappings. A route to a provider without Pro mappings cannot sell Pro.

Disabling a provider is different from closing purchases with `BILLING_ENABLED=false`. Its webhook returns a retryable 503 without acknowledgement, its jobs make no calls, and its customers use the contact path for unavailable management. Stored paid access expires at its verified deadline. To keep existing Polar subscriptions synchronized while Freemius handles new purchases, enable Polar with its own credentials and mappings while leaving Freemius as the default.

Do not disable Polar while existing Polar obligations remain. Route new purchases to Freemius while retaining `POLAR_ENABLED=true`, its credentials, product mappings, webhook, and reconciliation. Polar can be disabled after renewal has stopped, verified paid access and grace have expired, and pending checkout, refund, dispute, and cancellation work is resolved. Routing new purchases away from Polar does not stop its existing renewals.

Defaults for each tier are:

| Limit | Plus (`PLUS_`) | Pro (`PRO_`) |
| --- | ---: | ---: |
| `SESSIONS_CREATE_MAX` | 100 | 200 |
| `CHAT_MESSAGES_MAX` | 3000 | 6000 |
| `CUSTOM_SIMULATIONS_MAX` | 250 | 500 |
| `CUSTOM_PERSONAS_MAX` | 250 | 500 |
| `VOICE_DAILY_MINUTES_PER_USER` | 360 | 720 |

Each setting combines its tier prefix with the limit name, for example `PRO_CHAT_MESSAGES_MAX=6000`. Values must be positive safe integers within storage bounds and at least the effective Free caps. Tier overrides are independent. Monthly and yearly billing use the same limits within each tier. A zero unlimited Free voice cap is incompatible with finite paid quotas. Voice resets at midnight UTC. Custom simulation/persona caps count owned, non-deleted inventory including drafts, rather than monthly creation credits.

Quota-storage failures must block new expensive work with a retryable error. Burst limiter fallback is not permission to bypass subscription quotas. Catastrophic Redis data loss can reset a window; these counters are application limits, not a financial ledger. Retain saved records through downgrade, and block only new inventory until the owner is below the effective cap.

## Provider identity and signed events

Bind each provider customer to the immutable CareerSIM user UUID through the persisted checkout attempt and verified provider evidence. Polar uses that UUID as its external customer ID. Creem checkout metadata contains the server-written user and attempt UUIDs; `request_id` correlates the attempt. Email changes do not change ownership. Never attach a customer by email alone or grant access from product names, return URLs, amounts alone, or browser-written metadata. Account, refresh, and portal requests use the authenticated user. Do not log hosted checkout or portal URLs.

Freemius stores customer, subscription, license, and payment references with an environment prefix, for example `sandbox:123` or `production:123`. Both environments use `https://api.freemius.com`. Remote financial evidence must match the configured environment. Use the stored reference for existing customers. The legacy first-purchase flow creates a remote customer under a persisted claim before opening checkout. With hosted checkout configured, Freemius creates the customer during purchase. CareerSIM requires a signed purchase return or the buyer's receipt license key, an authenticated account with the original verified email, a matching saved checkout attempt, and current payment evidence before recording the customer binding. Conflicting customer identities, ownership mismatches, and provider changes require operator reconciliation.

### Hosted checkout setup

1. In Freemius, open **Plans → Customization** and set **Redirect Checkout to a custom URL** to the API endpoint, for example `https://api.careersim.ai/v1/billing/freemius/return`. Set `FREEMIUS_CHECKOUT_RETURN_URL` on the API to that exact URL. Use the same public API host that issues the browser's CareerSIM session cookie. [Freemius hosted checkout](https://freemius.com/help/documentation/checkout/integration/hosted-checkout/)
2. In the Freemius product's **Settings → License Keys**, enable customer-facing keys. Buyers who miss the return can open **Profile → Billing → Resume activation** and enter the key from their Freemius receipt. [Freemius license key settings](https://freemius.com/help/documentation/saas/integrating-license-key-activation/)
3. In sandbox, verify first purchase with the signed return and receipt recovery with the return skipped. Verify both webhook delivery orders and a refund after the customer is linked. Keep the return URL configured while any hosted checkout can still be paid or claimed, including when new purchases are disabled.

Freemius dispute decisions retain the provider payment-effect ID alongside their timestamp. When both IDs are known, compare them to resolve equal timestamps; otherwise retain the previously verified decision. Older or omitted evidence must not replace a later decision.

Register Freemius at `{API_VERSION_PREFIX}/billing/webhook/freemius`. Set the product secret key through `FREEMIUS_SECRET_KEY`; verify `x-signature` HMAC SHA-256 against original request bytes before accepting events. Subscribe to license creation, extension, shortening, update, cancellation, expiration, plan change and deletion, payment creation/refund/dispute events, and `subscription.renewal.failed` plus `subscription.renewal.failed.last`. Verify the exact configured event names and delivery in sandbox against the [Freemius webhook reference](https://freemius.com/help/documentation/saas/events-webhooks/). Keep deletion evidence after a license disappears from remote reads. `payment.dispute.closed` indicates refund-related closure and cannot establish a seller win. A paid renewal failure needs timestamped signed failure evidence newer than the verified paid period, or ended-period subscription evidence with both `failed_payments` and positive `outstanding_balance`. A historical failure count alone does not grant grace.

Register Creem at `{API_VERSION_PREFIX}/billing/webhook/creem`. Preserve the raw request bytes and validate the `creem-signature` HMAC before processing. The retained Polar endpoint is `{API_VERSION_PREFIX}/billing/webhook`; it validates Standard Webhooks headers with `POLAR_WEBHOOK_SECRET`. Use the actual deployed prefix. A disabled provider returns 503 without acknowledging or processing its events.

Following the [Creem webhook contract](https://docs.creem.io/skills/creem-api/WEBHOOKS), acknowledge a verified Creem delivery with HTTP 200 after its inbox write succeeds, including unbound deliveries and failed immediate syncs. The durable inbox retries unresolved processing; a failed inbox write is not acknowledged.

Persist normalized events with provider-scoped identity and synchronize under the account lock. Events trigger authoritative provider reads; reordered payloads cannot overwrite newer facts. A signed event, `subscription.active`, `subscription.created`, or checkout return alone does not prove a paid period. Creem requires verified paid transactions with recognized product, ownership, amount, USD currency, and real period boundaries. Polar requires the corresponding successful paid order. Refund evidence stays attached to its transaction and period, so historical refunds cannot erase newer access.

The [Creem transaction reference](https://docs.creem.io/skills/creem-api/REFERENCE) defines `refunded` as fully refunded; when its refund amount is omitted, retain the verified paid amount as refunded. A chargeback with a null refund amount remains stored with an open dispute and an unknown refund amount. Do not discard the invoice or manufacture zero.

The Polar adapter retains `@polar-sh/sdk` 1.0.2 and API version 2026-10, including order period timestamps and dispute reads. Verify configured event names, signature replay, payment evidence, and dispute-read permissions for each enabled provider before launch. No real provider event has been observed in this implementation task.

Creem manual resends may carry new event IDs. Deduplicate payment, refund, and dispute effects by their provider transaction as well as event identity. An open or lost current-period dispute removes access. Missing dispute evidence never establishes a merchant win. Creem's documented reads do not establish a complete dispute-resolution feed, so restoration needs provider-confirmed evidence and an operator recovery procedure tested before launch. Do not automate restoration from an absent event or build an unaudited override endpoint. Cancellation alone does not suspend an already paid disputed period.

## Lifecycle and recovery

Persist the chosen provider, plan, interval, selected country, and attempt before creating a hosted checkout. Reuse a known open checkout for the same choice. One account-wide lock prevents competing tabs from creating subscriptions at different providers. A checkout return remains pending until authoritative reads verify payment.

Freemius uses generated hosted links with no remote checkout session ID or known remote expiry. An unpaid local attempt lasts 30 minutes from its original creation time, including records without `checkoutId` or `expiresAt`. Same-choice retries do not extend that deadline. With a saved customer binding, a fresh authoritative read must rule out an existing obligation before an expired attempt permits another choice at Freemius. An unbound hosted attempt relies on Freemius's single-subscription restriction until CareerSIM can verify and link the purchase. The account API stops reporting the expired attempt as pending. A create that finishes after its deadline does not return its link. A verified payment can grant access without completing a particular local attempt when multiple delivered links could have produced it. Expired delivered links remain part of that comparison. Plan and payment time alone do not identify which link was paid.

In legacy mode, retry a lost customer response using the original intent and verified identity. The [Freemius create-user operation](https://v3.freemius.com/help/api/users/create/) links an existing user to the product. Each create or retry acquires a 30-second claim under the account lock. An `ambiguous` attempt can be retried immediately. A crashed worker's claim must expire first, and an expired claim cannot overwrite a newer one. The claim never extends the checkout deadline. In hosted mode, the same-choice retry reuses the saved link for the original verified email. The signed return and receipt claim can activate a paid purchase after its local attempt expires.

Local expiry does not revoke an old hosted link. Enable and verify Freemius's [single-subscription restriction](https://freemius.com/changelog/new-saas-feature-restrict-one-subscription-per-user/) before setting `FREEMIUS_SINGLE_SUBSCRIPTION_VERIFIED=true`; new Freemius checkout stays closed otherwise. Exercise simultaneous payments from old and new links across tiers and intervals. Historical Freemius links continue to block replacement at another provider because Freemius cannot enforce another provider's obligations. Changing providers requires verified remote closure and operator reconciliation. The [checkout-token endpoint](https://freemius.com/help/api/users/create-checkout-token/) documents a one-minute user-context token, which does not establish the lifetime of an already-open checkout.

Polar checkouts include the available paid products and retain the tested same-session product-update path. Polar can select only products included when the checkout was created. Older single-product sessions must expire before another plan can be chosen. An update failure never permits a replacement while the original remains payable.

Creem has no supported checkout replacement capability in this adapter. Open Creem checkouts can have unknown expiry. A different choice stays blocked while the old checkout could still be paid. A local timeout is not remote closure.

Treat an ambiguous create response as unresolved. Creem `request_id` is correlation, not assumed idempotency or a documented lookup by attempt. Do not issue a fresh create merely because a response was lost. A verified signed event may bind the attempt to its remote checkout; binding identifies that checkout and does not establish closure. Retrieve the bound checkout and reuse it only for the same choice and country while it is open. Keep a different checkout blocked until an authoritative read or documented operator evidence confirms closure, then check for an existing subscription before admitting another purchase. A signed reference still needs a fresh read to establish payment. Document the evidence and recovery procedure before opening purchases; this release adds no automatic operator override.

| Situation | Required access behavior | Operator check |
| --- | --- | --- |
| New account / unpaid initial checkout | Free, no grace | Checkout return remains pending until verified payment |
| Verified paid order | Paid through its actual period end | All five paid caps; same existing counters |
| Failed renewal after a paid period | 72-hour grace after paid-through, then Free | No indefinite extension during provider outage |
| Voluntary cancellation | Retain paid access through paid-through, then Free | No failed-payment grace for cancellation |
| Explicit immediate revocation | Remove paid access immediately | Synchronize authoritative state |
| Full refund of current period | End corresponding access immediately | Ensure subscription is ended using authorized provider operations |
| Partial or historical refund | No revocation of newer paid access by refund alone | Replay both event orders |
| Open current-period dispute | Suspend paid access | Restore only after confirmed merchant win while period remains valid |
| Lost dispute | Revoke disputed access | Keep unrelated newer-period facts intact |
| Provider outage | Use stored verified access only until paid-through/grace deadline | Keep retrying synchronization; no new fabricated grant |
| Database outage | Service error | Never silently downgrade or grant access |

Periodically reconcile each enabled provider independently even when no webhook arrives, and offer authenticated refresh after checkout. The runtime reconciliation job and cadence must be enabled on every released API deployment according to its configuration; use the per-account lock to serialize updates. Monitor reconciliation errors, last successful sync time, queued webhook failures and duplicate subscriptions. A stale webhook payload must trigger a fresh provider read rather than overwrite newer state.

For stale state, first verify the configured environment and the user's immutable UUID. Inspect the private provider dashboard for the current subscription and paid orders, then run the authenticated refresh or the reconciliation job. Compare paid period, recognized product, cancellation, refund and pending-change facts. Retry failed event processing only after fixing the cause. Do not edit paid-through timestamps to manufacture access, clear counters, or attach another customer's subscription. Unexpected multiple active subscriptions across providers require operator review and block new checkout; never sum their caps.

Refunds, cancellations, revocations and dispute handling are payment operations requiring the corresponding release/operator authorization. After an authorized provider action, refresh authoritative local state, verify the affected order/period and confirm quota access. Preserve an audit record without payment credentials. Cancellation is not a substitute for an immediate dispute suspension.

A fully refunded paid period stops granting access. Once the provider confirms that its subscription cannot renew, the account can start a new purchase. A pending cancellation still blocks a second payable subscription.

Self-service tier and interval changes stay unavailable until sandbox proves each applicable adapter can schedule one combined replacement with `next_period` and no proration or overlapping subscription. Test monthly-to-yearly, yearly-to-monthly and every tier transition. Confirm the next full charge and effective date before confirmation, preserve current benefits through the paid period, and retain the contact fallback for unsupported combinations. Configure the Polar organization portal policy for `next_period`; customer session creation cannot force that policy. Disable portal product switching while sandbox validation is missing or Pro products and channel are not configured. For enabled providers with a verified management portal, invoice, payment-method and cancellation access remains available when `BILLING_ENABLED=false`. Freemius portal generation uses the stored environment-scoped customer binding. Keep `FREEMIUS_PORTAL_ENABLED=false` until sandbox proves hosted management cannot change tier or interval. While it remains false, Freemius uses the contact fallback even when its provider is enabled. Do not expose unrestricted plan switching to make management available. A disabled provider instead shows the contact path. Verify that Creem cancellation stops renewal while preserving the actual paid period; a generic `canceled` status alone is not immediate revocation.

## Manual Pro membership

Do not send invitations during implementation. Before enabling Pro, choose a private channel with actual membership controls and an operator responsible for the initial cohort.

1. Check the authenticated user's verified Pro entitlement and current paid/grace deadline in CareerSIM. A forwarded link, checkout screenshot or email address is insufficient.
2. Match the channel identity to the immutable user UUID using an authenticated support exchange. Record only the minimum identity mapping in the operator's restricted log.
3. Grant membership manually, record the verified period and provide the configured channel instructions. Honor the four benefit lines above without promising equity, a veto, guaranteed delivery or a fixed response-time SLA.
4. Review membership on entitlement changes and on a regular operator schedule. Remove access promptly after expiry, revocation, full current-period refund or open/lost dispute. Cancellation alone retains membership through paid-through.
5. Recheck current entitlement before restoring membership after a dispute or renewal. Confirm that a removed account cannot rejoin using an old URL. Keep support guidance available through the standard contact route while billing is resolved.

## Rollout and rollback

1. Back up Postgres and the deployed configuration. Stop old API writers before migration `0013`. Keep `BILLING_ENABLED=false`.
2. Apply billing/voice schema migrations, including the tier-data rename, provider-ownership migration `0013`, billing-evidence migration `0014`, additive Freemius migration `0015`, checkout-claim migration `0016`, and dispute-provenance migration `0017`, before starting the compatible API release. Follow the [breaking rename procedure](#breaking-configuration-and-api-rename) when upgrading existing configuration. Do not remove existing tables or saved records.
3. Build the compatible host extension contract and creator source revision together. Record both repository SHAs. Never patch `extensions/installed` generated copies as the source change. Test production builds with plugins enabled and disabled.
4. Release the compatible API, agent voice worker and web artifacts. Verify shared Redis and runtime reconciliation, signed raw-body webhooks and immutable UUID mapping. Keep checkout disabled while existing paid-state processing operates.
5. Complete the sandbox matrix, local verification and privacy-safe browser evidence below. Verify LiveKit against its configured self-hosted endpoint, not only a mocked client.
6. During the authorized release, audit the explicitly selected production catalog configuration and enable purchases with `BILLING_ENABLED=true` after verifying the configured paid tiers.
7. Verify Pro private membership controls and checkout for both intervals. No separate Pro launch flag is required.

During an incident, disable new purchases with `BILLING_ENABLED=false`. Keep entitlement resolution, signed event processing, reconciliation and existing-customer portal access running. This kill switch must not downgrade existing subscribers. Roll back only to a build that understands stored Freemius records, billing entitlements and the compatible plugin contract. Preserve billing and voice history. Migration `0013` changes keys and removes the old customer-ID column, so a pre-migration API needs a compatible schema rollback as well as compatible configuration. Do not restore code that collects payments but ignores access. If compatible rollback is unavailable, hold checkout closed and forward-fix.

## Evidence to collect before launch

For each row, record date, sandbox environment, host/plugin revisions, command or precise action, expected outcome, actual outcome, and a redacted artifact reference. Use `blocked` when credentials or a required provider signal are missing. Never turn an unperformed step into `passed`.

| Sandbox exercise | Expected observation | Observed outcome |
| --- | --- | --- |
| Read-only four-choice audit per enabled provider | All documented catalog facts match; separately verify Freemius tax presentation and checkout discounts | Blocked; no supplied sandbox credentials/mappings |
| Initial purchase for all four mappings | Only verified payment activates the correct tier and its configured limits; both intervals share that tier's caps | Not run |
| Unpaid initial checkout | Free, no grace | Not run against Freemius, Creem or Polar |
| Failed paid renewal | Three-day grace then Free using injected clocks where needed | Not run against Freemius, Creem or Polar |
| Monthly and yearly cancellation | Access ends at real paid-through; no grace | Not run against Freemius, Creem or Polar |
| Every tier/interval scheduled replacement | One `next_period` change, no immediate charge or overlap | Not run; self-service switching disabled |
| Paid yearly renewal | Actual provider boundaries extend access; counters unchanged | Not run against Freemius, Creem or Polar |
| Valid signed event, duplicate and reversed replay | Idempotent fresh synchronization; forged signature rejected | Not run against Freemius, Creem or Polar |
| Missing event and provider outage | Reconciliation catches up; stored access expires within bounds | Not run against Freemius, Creem or Polar |
| Full current-period, partial and historical refunds | Only current fully refunded access revoked | Not run against Freemius, Creem or Polar |
| Open, won and lost dispute | Suspend or revoke the correct period; restore only from provider-confirmed resolution | Blocked until real signal or local suspension path tested |
| Two tabs across providers and duplicate subscriptions | Pending checkout reused or blocked; conflict blocks another purchase; no summed entitlement | Not run against Freemius, Creem or Polar |
| Lost Freemius customer response or generated link with unknown expiry | Recover the same identity and attempt; same-choice retries preserve the original 30-minute deadline; an expired unpaid attempt permits another Freemius choice; old links cannot create duplicate subscriptions or allow cross-provider replacement | Local fixtures pass; provider concurrency verification not run |
| Freemius hosted portal switching restrictions | Invoice/payment/cancellation access cannot change tier or interval | Not run; `FREEMIUS_PORTAL_ENABLED=false` |
| Freemius merchant approval and production configuration | Approval and production configuration/catalog verified | Not observed |
| Lost Creem create response and unknown expiry | No second payable checkout; signed-event recovery or verified operator evidence | Not run |
| Country override and default selection | Explicit ISO selection only when required; correct enabled provider, no silent fallback | Not run |
| Disabled provider | No credentials or remote calls required; webhook returns retryable 503 | Local fixture tests only |
| Portal after purchase kill switch | Enabled providers with a verified portal retain invoice, payment-method, and cancellation access. For Freemius this requires `FREEMIUS_PORTAL_ENABLED=true`; with its default `false`, verify that management stays closed and the configured billing contact fallback is available. Gated Pro remains unreachable. | Not run against Freemius, Creem or Polar |

Run the full API suite, typecheck and lint; web suite, typecheck and lint; creator source suite/typecheck; the planned Python voice suites; and enabled/disabled plugin production builds. The task coordinator records exact local outputs and limitations. Deterministic integration tests should use a real isolated DB/Redis and test-only credentials, not a live charge.

Inspect pricing/account/contact at desktop/mobile widths in light/dark mode, keyboard navigation, both intervals and all three tiers, explicit country selection when required, and conflict/unavailable-provider messages. Capture all five visible limits, four Pro benefit lines, clear annual total and renewal terms, unavailable-action explanation and personal contact without company. Intercept the contact destination rather than emailing a real recipient. Never include card/customer data in screenshots.

The configured LiveKit check must cover a call surviving initial token expiry, reconnect, one-active-call enforcement, worker/API failure cutoff within documented bounds, delayed deduplicated checkpoints and injected UTC rollover. See [VOICE_MODE.md](../VOICE_MODE.md) for token, checkpoint and cutoff settings. A Python unit test alone does not establish the deployed reconnect path.

Monitor active users by tier, usage cap encounters, provider costs, voice minutes, webhook verification/processing failures, billing staleness and reconciliation errors. High allowances do not guarantee that subscription revenue covers every user's model costs. Investigate cost drift without silently reducing the approved caps.

### Freemius paid-period boundaries

For a previously unknown payment, synchronization caps access at one calendar billing cycle and the provider deadline. A manual license extension cannot extend a recorded paid period. Renewals reconstruct intervening payments in order, preserving the original subscription day across February and month-end boundaries. A license shortened before payment start revokes access rather than preserving an old snapshot as an outage.

Before release, verify early renewal, late recovery, month-end and leap-day renewal, and first synchronization after multiple missed renewal events. Compare the resulting deadline with Freemius's actual paid period. Keep purchases disabled if provider behavior needs a different verified boundary.
