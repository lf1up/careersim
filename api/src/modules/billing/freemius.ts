import { timingSafeEqual } from "node:crypto";
import { Freemius } from "@freemius/sdk";
import { and, eq, isNull, or } from "drizzle-orm";
import { z } from "zod";
import type { AppDatabase } from "../../db/client.js";
import {
  billingCheckoutAttempts,
  billingProviderCustomers,
  users,
} from "../../db/schema.js";
import { HttpError } from "../../plugins/errors.js";
import { productForChoice, type BillingConfig } from "./catalog.js";
import type {
  BillingChoice,
  BillingSnapshot,
  PaidOrder,
} from "./billing.schema.js";
import type {
  BillingProvider,
  ProviderCheckout,
  ProviderReferences,
} from "./provider.js";
import { billingCountrySchema } from "./routing.js";
import { subscriptionObligation } from "./entitlements.js";
import { lockBillingCustomer, type BillingTransaction } from "./sync.js";
import { compareDisputeEvidence } from "./dispute-evidence.js";

const id = z
  .union([
    z.string().regex(/^[1-9]\d*$/),
    z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  ])
  .transform(String);
export const freemiusTimestampSchema = z.string().transform((value, ctx) => {
  const normalized = /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(value)
    ? value.replace(" ", "T") + "Z"
    : value;
  const parsed = z.iso.datetime({ offset: true }).safeParse(normalized);
  if (!parsed.success) {
    ctx.addIssue({ code: "custom", message: "Invalid provider timestamp" });
    return z.NEVER;
  }
  return new Date(parsed.data);
});
const owned = z.object({
  id,
  user_id: id,
  plugin_id: id,
  environment: z.union([z.literal(0), z.literal(1)]),
});
const subscriptionSchema = owned.extend({
  license_id: id,
  plan_id: id,
  pricing_id: id,
  currency: z.string(),
  billing_cycle: z.union([z.literal(1), z.literal(12)]),
  created: freemiusTimestampSchema,
  next_payment: freemiusTimestampSchema.nullable(),
  canceled_at: freemiusTimestampSchema.nullable(),
  failed_payments: z.number().int().nonnegative(),
  outstanding_balance: z.number().finite().nonnegative().default(0),
  trial_ends: freemiusTimestampSchema.nullish(),
  country_code: z.string().nullish(),
});
const licenseSchema = owned.extend({
  plan_id: id,
  pricing_id: id,
  expiration: freemiusTimestampSchema.nullable(),
  is_cancelled: z.boolean(),
  quota: z.literal(1),
});
const paymentSchema = owned.extend({
  license_id: id,
  subscription_id: id,
  plan_id: id,
  pricing_id: id,
  currency: z.string(),
  created: freemiusTimestampSchema,
  gross: z.number().finite(),
  vat: z.number().finite(),
  type: z.enum([
    "payment",
    "refund",
    "disputed",
    "won_dispute",
    "lost_dispute",
    "chargeback",
  ]),
  bound_payment_id: id.nullish(),
  is_renewal: z.boolean().default(false),
});

function cycleEnd(
  start: Date,
  months: 1 | 12,
  anchorDay = start.getUTCDate(),
): Date {
  const end = new Date(start);
  end.setUTCDate(1);
  end.setUTCMonth(end.getUTCMonth() + months);
  const monthEnd = new Date(end);
  monthEnd.setUTCMonth(monthEnd.getUTCMonth() + 1, 0);
  end.setUTCDate(Math.min(anchorDay, monthEnd.getUTCDate()));
  return end;
}

export function freemiusReference(
  config: Pick<BillingConfig, "FREEMIUS_ENVIRONMENT">,
  value: string,
): string {
  return `${config.FREEMIUS_ENVIRONMENT}:${value}`;
}

/** Freemius generates links, not remote checkout sessions. Financial reads fail closed. */
export function createFreemiusProvider(
  config: BillingConfig,
  db: AppDatabase,
  request: typeof fetch = fetch,
): BillingProvider {
  const environment = config.FREEMIUS_ENVIRONMENT === "sandbox" ? 1 : 0;
  const sdk = new Freemius({
    productId: config.FREEMIUS_PRODUCT_ID,
    apiKey: config.FREEMIUS_API_KEY,
    secretKey: config.FREEMIUS_SECRET_KEY,
    publicKey: config.FREEMIUS_PUBLIC_KEY,
  });
  const reference = (value: string) => freemiusReference(config, value);
  function providerError(): HttpError {
    return new HttpError(
      502,
      "Billing provider request failed. Try again or contact support.",
      "billing_provider_error",
    );
  }
  function mismatch(): never {
    throw new HttpError(
      409,
      "Billing identity requires reconciliation. Contact support.",
      "billing_identity_mismatch",
    );
  }
  function remote(value: string): string {
    const prefix = `${config.FREEMIUS_ENVIRONMENT}:`;
    const parsed = id.safeParse(
      value.startsWith(prefix) ? value.slice(prefix.length) : null,
    );
    if (!parsed.success) return mismatch();
    return parsed.data;
  }
  async function call<T>(
    path: string,
    schema: z.ZodType<T>,
    method = "GET",
    body?: object,
    missing = false,
  ): Promise<T | null> {
    try {
      const response = await request(
        `https://api.freemius.com/v1/products/${config.FREEMIUS_PRODUCT_ID}/${path}`,
        {
          method,
          headers: {
            Authorization: `Bearer ${config.FREEMIUS_API_KEY}`,
            "Content-Type": "application/json",
          },
          redirect: "error",
          signal: AbortSignal.timeout(15_000),
          ...(body ? { body: JSON.stringify(body) } : {}),
        },
      );
      if (missing && response.status === 404) return null;
      if (!response.ok) throw providerError();
      return schema.parse(await response.json());
    } catch {
      throw providerError();
    }
  }
  async function collection<T>(
    path: string,
    key: string,
    schema: z.ZodType<T>,
  ): Promise<T[]> {
    const result: T[] = [];
    const pageSize = 50;
    for (let offset = 0; offset < 10_000; offset += pageSize) {
      const separator = path.includes("?") ? "&" : "?";
      const page = await call(
        `${path}${separator}count=${pageSize}&offset=${offset}`,
        z.record(z.string(), z.unknown()),
      );
      const values = z.array(schema).safeParse(page?.[key]);
      if (!values.success) throw providerError();
      result.push(...values.data);
      if (values.data.length < pageSize) return result;
    }
    throw providerError();
  }
  function validateOwner(value: z.infer<typeof owned>, customerId: string) {
    if (
      value.user_id !== customerId ||
      value.plugin_id !== config.FREEMIUS_PRODUCT_ID ||
      value.environment !== environment
    )
      mismatch();
  }
  function choiceFor(
    plan: string,
    pricing: string,
    cycle: number,
  ): BillingChoice | null {
    const tier =
      plan === config.FREEMIUS_PLUS_PLAN_ID &&
      pricing === config.FREEMIUS_PLUS_PRICING_ID
        ? "plus"
        : plan === config.FREEMIUS_PRO_PLAN_ID &&
            pricing === config.FREEMIUS_PRO_PRICING_ID
          ? "pro"
          : null;
    return tier && (cycle === 1 || cycle === 12)
      ? { tier, interval: cycle === 1 ? "month" : "year" }
      : null;
  }
  function cents(amount: number): number {
    const value = Math.round(amount * 100);
    if (
      !Number.isSafeInteger(value) ||
      value < 0 ||
      value > 2_147_483_647 ||
      Math.abs(amount * 100 - value) > 0.00001
    )
      throw providerError();
    return value;
  }
  async function link(
    choice: BillingChoice,
    buyer: { customerId: string } | { email: string },
  ): Promise<ProviderCheckout> {
    const token = "customerId" in buyer
      ? await call(
          `users/${remote(buyer.customerId)}/tokens/checkout.json`,
          z.object({ token: z.string().min(1) }),
          "POST",
        )
      : null;
    if ("customerId" in buyer && !token) throw providerError();
    const tier = choice.tier === "plus" ? "PLUS" : "PRO";
    const checkout = await sdk.checkout.create({
      isSandbox: environment === 1,
      withRecommendation: false,
      planId: config[`FREEMIUS_${tier}_PLAN_ID`],
      quota: 1,
    });
    checkout
      .setPricing(config[`FREEMIUS_${tier}_PRICING_ID`])
      .setBillingCycle(choice.interval === "month" ? "monthly" : "annual")
      .setCurrency("usd", "usd", false)
      .setTrial(false)
      .setCancelButton(new URL("/profile", config.WEB_APP_URL).toString());
    if ("email" in buyer) checkout.setUser({ email: buyer.email }, true);
    const url = new URL(checkout.getLink());
    if (url.origin !== "https://checkout.freemius.com") throw providerError();
    if (token) url.searchParams.set("user_token", token.token);
    url.searchParams.set("readonly_user", "true");
    url.searchParams.set("disable_licenses_selector", "true");
    url.searchParams.set("hide_coupon", "true");
    return {
      kind: "link",
      id: null,
      url: url.toString(),
      expiresAt: null,
      state: "open",
    };
  }
  async function requireCreateClaim(
    tx: BillingTransaction,
    input: Parameters<BillingProvider["createCheckout"]>[0],
  ): Promise<void> {
    await lockBillingCustomer(tx, input.userId);
    const [attempt] = await tx
      .select()
      .from(billingCheckoutAttempts)
      .where(eq(billingCheckoutAttempts.attemptId, input.attemptId));
    if (
      !input.claimExpiresAt ||
      attempt?.userId !== input.userId ||
      attempt.provider !== "freemius" ||
      attempt.status !== "creating" ||
      attempt.createClaimExpiresAt?.getTime() !==
        input.claimExpiresAt.getTime() ||
      input.claimExpiresAt <= new Date()
    )
      mismatch();
  }
  async function createCheckout(
    input: Parameters<BillingProvider["createCheckout"]>[0],
  ): Promise<ProviderCheckout> {
    let customerId = input.customerId;
    if (!customerId) {
      const [user] = await db
        .select({ email: users.email, verifiedAt: users.emailVerifiedAt })
        .from(users)
        .where(eq(users.id, input.userId));
      if (!user?.email || !user.verifiedAt) mismatch();
      await db.transaction((tx) => requireCreateClaim(tx, input));
      if (!input.claimExpiresAt || input.claimExpiresAt <= new Date())
        mismatch();
      if (config.FREEMIUS_CHECKOUT_RETURN_URL)
        return link(input.choice, { email: user.email });
      const verifiedAt = user.verifiedAt.getTime();
      const customer = await call(
        "users.json",
        z.object({ id, email: z.email() }),
        "POST",
        {
          email: user.email,
          name: "CareerSIM customer",
          is_verified: true,
          send_verification_email: false,
          is_marketing_allowed: false,
        },
      );
      if (
        !customer ||
        customer.email.toLowerCase() !== user.email.toLowerCase()
      )
        mismatch();
      const createdCustomerId = reference(customer.id);
      customerId = createdCustomerId;
      await db.transaction(async (tx) => {
        await requireCreateClaim(tx, input);
        const [current] = await tx
          .select()
          .from(users)
          .where(eq(users.id, input.userId))
          .for("update");
        if (
          current?.email !== user.email ||
          current.emailVerifiedAt?.getTime() !== verifiedAt
        )
          mismatch();
        const [binding] = await tx
          .insert(billingProviderCustomers)
          .values({
            userId: input.userId,
            provider: "freemius",
            customerId: createdCustomerId,
          })
          .onConflictDoUpdate({
            target: [
              billingProviderCustomers.userId,
              billingProviderCustomers.provider,
            ],
            set: { customerId: createdCustomerId },
            setWhere: or(
              isNull(billingProviderCustomers.customerId),
              eq(billingProviderCustomers.customerId, createdCustomerId),
            ),
          })
          .returning();
        if (binding?.customerId !== createdCustomerId) mismatch();
      });
    }
    return link(input.choice, { customerId });
  }
  async function fetchSnapshot(
    _userId: string,
    references?: ProviderReferences,
  ): Promise<BillingSnapshot> {
    if (!references?.customerId) return { kind: "none" };
    const customerId = remote(references.customerId);
    const allSubscriptions = await collection(
      `users/${customerId}/subscriptions.json?filter=all`,
      "subscriptions",
      subscriptionSchema,
    );
    const subscriptions = allSubscriptions.filter(
      (sub) => sub.environment === environment,
    );
    const allPayments = await collection(
      `users/${customerId}/payments.json?filter=all&extended=true`,
      "payments",
      paymentSchema,
    );
    const payments = allPayments.filter(
      (payment) => payment.environment === environment,
    );
    for (const sub of subscriptions) validateOwner(sub, customerId);
    for (const payment of payments) validateOwner(payment, customerId);
    const snapshots: Array<Extract<BillingSnapshot, { kind: "subscription" }>> =
      [];
    for (const sub of subscriptions) {
      const choice = choiceFor(sub.plan_id, sub.pricing_id, sub.billing_cycle);
      const canceled = Boolean(sub.canceled_at) || sub.next_payment === null;
      if (!choice || sub.currency.toLowerCase() !== "usd" || sub.trial_ends)
        throw providerError();
      const licenseId = reference(sub.license_id);
      const deleted =
        references.deletedLicenseIds?.includes(licenseId) ?? false;
      const license = deleted
        ? null
        : await call(
            `licenses/${sub.license_id}.json`,
            licenseSchema,
            "GET",
            undefined,
            true,
          );
      if (!license && !deleted) throw providerError();
      if (license) {
        validateOwner(license, customerId);
        if (
          license.id !== sub.license_id ||
          license.plan_id !== sub.plan_id ||
          license.pricing_id !== sub.pricing_id ||
          !license.expiration
        )
          mismatch();
      }
      const originals = payments
        .filter(
          (p) =>
            p.subscription_id === sub.id &&
            !p.bound_payment_id &&
            p.type !== "refund",
        )
        .sort(
          (a, b) =>
            a.created.getTime() - b.created.getTime() ||
            Number(a.id) - Number(b.id),
        );
      const orders: PaidOrder[] = [];
      let revoked = deleted || Boolean(license?.is_cancelled);
      for (const payment of originals) {
        if (
          payment.license_id !== sub.license_id ||
          payment.currency.toLowerCase() !== "usd"
        )
          mismatch();
        const paymentChoice = choiceFor(
          payment.plan_id,
          payment.pricing_id,
          sub.billing_cycle,
        );
        if (!paymentChoice) throw providerError();
        if (cents(payment.gross) === 0) throw providerError();
        const known = references.orders?.find(
          (order) => order.orderId === reference(payment.id),
        );
        const latest = originals.at(-1)?.id === payment.id;
        const expiration = license?.expiration;
        const previousEnd = payment.is_renewal
          ? [
              ...orders
                .filter((order) => order.start < payment.created)
                .map((order) => order.end),
              ...(references.orders ?? [])
                .filter(
                  (order) =>
                    order.subscriptionId === reference(sub.id) &&
                    order.orderId !== reference(payment.id) &&
                    order.start < payment.created,
                )
                .map((order) => order.end),
            ].sort((a, b) => b.getTime() - a.getTime())[0]
          : undefined;
        const start = known?.start ?? previousEnd ?? payment.created;
        const contractEnd = cycleEnd(
          start,
          sub.billing_cycle,
          previousEnd ? sub.created.getUTCDate() : start.getUTCDate(),
        );
        const periodEnd =
          known?.end ??
          (sub.next_payment && expiration
            ? new Date(
                Math.min(
                  sub.next_payment.getTime(),
                  expiration.getTime(),
                  contractEnd.getTime(),
                ),
              )
            : expiration
              ? new Date(Math.min(expiration.getTime(), contractEnd.getTime()))
              : undefined);
        if (!periodEnd) continue;
        // A shortened license is authoritative revocation, not a provider outage.
        if (expiration && expiration <= start) {
          revoked = true;
          if (!known) continue;
        }
        const end =
          latest && expiration && expiration > start
            ? new Date(Math.min(periodEnd.getTime(), expiration.getTime()))
            : periodEnd;
        if (
          end <= start ||
          end.getTime() - start.getTime() >
            (sub.billing_cycle === 1 ? 32 : 367) * 86_400_000
        )
          throw providerError();
        const effects = payments.filter(
          (p) => p.bound_payment_id === payment.id,
        );
        for (const effect of effects) {
          if (
            effect.subscription_id !== sub.id ||
            effect.license_id !== sub.license_id ||
            effect.currency.toLowerCase() !== "usd"
          )
            mismatch();
        }
        const refunds = effects.filter(
          (p) => p.type === "refund" || p.type === "chargeback",
        );
        const disputeEvents = [payment, ...effects]
          .filter((p) =>
            ["disputed", "lost_dispute", "won_dispute", "chargeback"].includes(
              p.type,
            ),
          )
          .sort(
            (a, b) =>
              b.created.getTime() - a.created.getTime() ||
              Number(BigInt(b.id) - BigInt(a.id)),
          );
        const state = disputeEvents[0]?.type;
        let dispute: PaidOrder["dispute"] =
          state === "won_dispute"
            ? "won"
            : state === "lost_dispute" || state === "chargeback"
              ? "lost"
              : state === "disputed"
                ? "open"
                : "none";
        let disputeAt = disputeEvents[0]?.created;
        let disputePaymentId = disputeEvents[0]?.id;
        const pending = references.disputes
          ?.filter((p) => p.orderId === reference(payment.id))
          .sort((a, b) =>
            compareDisputeEvidence(
              { disputeAt: b.occurredAt, disputePaymentId: b.paymentId },
              { disputeAt: a.occurredAt, disputePaymentId: a.paymentId },
            ),
          )[0];
        if (
          pending &&
          (!disputeAt ||
            !pending.occurredAt ||
            compareDisputeEvidence(
              {
                disputeAt: pending.occurredAt,
                disputePaymentId: pending.paymentId,
              },
              { disputeAt, disputePaymentId },
            ) > 0)
        ) {
          dispute = pending.dispute;
          disputeAt = pending.occurredAt ?? disputeAt;
          disputePaymentId = pending.paymentId;
        }
        const candidates = references.checkouts.filter(
          (a) =>
            a.createdAt &&
            payment.created.getTime() >=
              Math.floor(a.createdAt.getTime() / 1000) * 1000 &&
            a.choice.tier === paymentChoice.tier &&
            a.choice.interval === paymentChoice.interval,
        );
        const attempt = candidates.length === 1 ? candidates[0] : undefined;
        orders.push({
          orderId: reference(payment.id),
          productId: productForChoice(config, paymentChoice, "freemius"),
          start,
          end,
          totalAmount: cents(payment.gross + payment.vat),
          refundedAmount: Math.min(
            cents(payment.gross + payment.vat),
            refunds.reduce(
              (sum, refund) =>
                sum + cents(Math.abs(refund.gross) + Math.abs(refund.vat)),
              0,
            ),
          ),
          dispute,
          ...(disputeAt ? { disputeAt } : {}),
          ...(disputePaymentId ? { disputePaymentId } : {}),
          ...(attempt ? { attemptId: attempt.attemptId } : {}),
        });
      }
      const paidPeriod = orders.at(-1) ?? null;
      const failedRenewal = Boolean(
        paidPeriod &&
        !canceled &&
        (references.failedRenewals?.some(
          (failure) =>
            failure.licenseId === licenseId &&
            failure.occurredAt >= paidPeriod.end,
        ) ||
          (sub.failed_payments > 0 && sub.outstanding_balance > 0)),
      );
      const country = billingCountrySchema.safeParse(
        sub.country_code?.toUpperCase(),
      );
      snapshots.push({
        kind: "subscription",
        customerId: references.customerId,
        subscriptionId: reference(sub.id),
        licenseId,
        productId: productForChoice(config, choice, "freemius"),
        choice,
        status: canceled ? "canceled" : failedRenewal ? "past_due" : "active",
        paidPeriod,
        orders,
        cancelAtPeriodEnd: canceled,
        failedRenewal,
        revoked,
        pendingChange: null,
        ...(country.success ? { billingCountry: country.data } : {}),
      });
    }
    const billable = snapshots.filter((s) =>
      subscriptionObligation(s, new Date()),
    );
    if (billable.length > 1)
      throw new HttpError(
        409,
        "Multiple subscriptions require reconciliation. Contact support.",
        "billing_duplicate_subscriptions",
      );
    return (
      billable[0] ??
      snapshots.sort(
        (a, b) =>
          (b.paidPeriod?.end.getTime() ?? 0) -
          (a.paidPeriod?.end.getTime() ?? 0),
      )[0] ?? { kind: "none" }
    );
  }
  const activationLicense = owned.extend({ secret_key: z.string().min(1) });
  async function readHostedPurchase(
    proof: Parameters<NonNullable<BillingProvider["readHostedPurchase"]>>[0],
  ) {
    let identity: { userId: string; licenseId: string; subscriptionId?: string; paymentId?: string; email?: string };
    if ("redirectQuery" in proof) {
      const { redirectQuery } = proof;
      if (!redirectQuery.startsWith("?") || redirectQuery.includes("#") ||
          !/[?&]signature=[a-f0-9]{64}$/.test(redirectQuery)) return null;
      const keys = [...new URLSearchParams(redirectQuery).keys()];
      if (new Set(keys).size !== keys.length) return null;
      const info = await sdk.checkout.processRedirect(config.FREEMIUS_CHECKOUT_RETURN_URL + redirectQuery);
      if (!info || info.action !== "purchase" || info.trial) return null;
      const parsed = z.object({
        user_id: id,
        license_id: id,
        subscription_id: id.nullable(),
        payment_id: id.nullable(),
        email: z.email(),
      }).safeParse(info);
      if (!parsed.success) return null;
      identity = {
        userId: parsed.data.user_id,
        licenseId: parsed.data.license_id,
        subscriptionId: parsed.data.subscription_id ?? undefined,
        paymentId: parsed.data.payment_id ?? undefined,
        email: parsed.data.email,
      };
    } else {
      const query = new URLSearchParams({
        search: proof.licenseKey, count: "5",
        fields: "id,user_id,plugin_id,environment,secret_key",
      });
      const response = await call(`licenses.json?${query}`, z.object({ licenses: z.array(activationLicense) }));
      const key = Buffer.from(proof.licenseKey);
      const matches = response?.licenses.filter((license) => {
        const candidate = Buffer.from(license.secret_key);
        return license.plugin_id === config.FREEMIUS_PRODUCT_ID &&
          license.environment === environment && candidate.length === key.length &&
          timingSafeEqual(candidate, key);
      });
      if (matches?.length !== 1) return null;
      identity = { userId: matches[0]!.user_id, licenseId: matches[0]!.id };
    }
    const customer = await call(
      `users/${identity.userId}.json?fields=id,email`,
      z.object({ id, email: z.email() }), "GET", undefined, true,
    );
    if (!customer || customer.id !== identity.userId ||
        (identity.email && identity.email.toLowerCase() !== customer.email.toLowerCase())) return null;
    return {
      customerId: reference(customer.id),
      email: customer.email,
      licenseId: reference(identity.licenseId),
      subscriptionId: identity.subscriptionId ? reference(identity.subscriptionId) : undefined,
      paymentId: identity.paymentId ? reference(identity.paymentId) : undefined,
    };
  }
  return {
    readHostedPurchase,
    createCheckout,
    async findCheckout(_attemptId, _checkoutId, context) {
      return context?.customerId
        ? link(context.choice, { customerId: context.customerId })
        : null;
    },
    fetchSnapshot,
    async createPortal(userId) {
      if (!config.FREEMIUS_PORTAL_ENABLED)
        throw new HttpError(
          409,
          "Contact support to manage billing until portal settings are verified.",
          "billing_management_unavailable",
        );
      const [binding] = await db
        .select()
        .from(billingProviderCustomers)
        .where(
          and(
            eq(billingProviderCustomers.userId, userId),
            eq(billingProviderCustomers.provider, "freemius"),
          ),
        );
      if (!binding?.customerId) mismatch();
      const result = await call(
        "portal/login.json",
        z.object({
          link: z
            .url()
            .refine(
              (value) =>
                new URL(value).origin === "https://customers.freemius.com",
            ),
        }),
        "POST",
        { id: remote(binding.customerId) },
      );
      if (!result) throw providerError();
      return { url: result.link };
    },
    async scheduleChange() {
      throw new HttpError(
        409,
        "Plan changes are not available yet. Contact support.",
        "billing_change_unavailable",
      );
    },
    async revokeSubscription(subscriptionId) {
      await call(
        `subscriptions/${remote(subscriptionId)}.json`,
        z.object({ id }),
        "DELETE",
      );
    },
  };
}
