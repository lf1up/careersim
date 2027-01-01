import { randomUUID } from "node:crypto";
import { and, desc, eq, inArray, isNotNull, isNull, or } from "drizzle-orm";

import type { AppDatabase } from "../../db/client.js";
import {
  billingCheckoutAttempts,
  billingCustomers,
  billingProviderCustomers,
  users,
} from "../../db/schema.js";
import { HttpError } from "../../plugins/errors.js";
import {
  billingSnapshotSchema,
  billingChoiceSchema,
  type BillingAccount,
  type BillingChoice,
  type CheckoutChoice,
  type BillingUsage,
  type Entitlement,
  type PlanCatalog,
  type PlanLimits,
} from "./billing.schema.js";
import {
  productForChoice,
  providerPurchasesEnabled,
  type BillingConfig,
} from "./catalog.js";
import {
  requireProvider,
  type BillingProviders,
  type HostedPurchaseProof,
  type ProviderCheckout,
} from "./provider.js";
import {
  selectBillingProvider,
  providerEnabled,
  type BillingProviderId,
} from "./routing.js";
import { lockBillingCustomer, type SyncCustomer } from "./sync.js";
import {
  FAILED_RENEWAL_GRACE_MS,
  subscriptionObligation,
} from "./entitlements.js";
import { activateFreemiusPurchase, hostedCheckoutEmail } from "./freemius-activation.js";

const openStatuses = ["creating", "pending", "ambiguous"];
const FREEMIUS_CHECKOUT_TTL_MS = 30 * 60 * 1000;
const CUSTOMER_CREATE_RETRY_MS = 30_000;
function checkoutDeadline(
  attempt: Pick<
    typeof billingCheckoutAttempts.$inferSelect,
    "provider" | "createdAt" | "expiresAt"
  >,
): Date | null {
  return attempt.provider === "freemius"
    ? new Date(
        Math.min(
          attempt.createdAt.getTime() + FREEMIUS_CHECKOUT_TTL_MS,
          attempt.expiresAt?.getTime() ?? Infinity,
        ),
      )
    : attempt.expiresAt;
}
const emptyUsage: BillingUsage = {
  sessions: null,
  chatMessages: null,
  customSimulations: null,
  customPersonas: null,
  voice: null,
};

export function createBillingService({
  productName,
  db,
  config,
  catalog,
  providers,
  syncCustomer,
  resolveEntitlements,
  now = () => new Date(),
  readUsage,
}: {
  productName: string;
  db: AppDatabase;
  config: BillingConfig;
  catalog: PlanCatalog;
  providers: BillingProviders;
  syncCustomer: SyncCustomer;
  resolveEntitlements: (userId: string) => Promise<Entitlement>;
  now?: () => Date;
  readUsage?: (userId: string, limits: PlanLimits) => Promise<BillingUsage>;
}) {
  function conflict(code: string, message: string): HttpError {
    return new HttpError(409, message, code, {
      contactUrl: config.BILLING_CONTACT_URL,
    });
  }
  function requireChoice(
    choice: BillingChoice,
    provider: BillingProviderId = config.BILLING_DEFAULT_PROVIDER,
  ): void {
    if (!config.BILLING_ENABLED)
      throw conflict(
        "billing_disabled",
        "New purchases are currently unavailable.",
      );
    if (choice.tier === "pro" && !config.PRO_CHANNEL_URL) {
      throw conflict("pro_unavailable", "Pro is not available for purchase.");
    }
    if (!providerPurchasesEnabled(config, provider))
      throw conflict(
        "billing_checkout_unavailable",
        "New purchases are currently unavailable. Contact support.",
      );
    if (!productForChoice(config, choice, provider))
      throw conflict(
        "billing_product_unavailable",
        "This billing choice is unavailable.",
      );
  }
  async function getAccount(userId: string): Promise<BillingAccount> {
    const [row] = await db
      .select()
      .from(billingCustomers)
      .where(eq(billingCustomers.userId, userId));
    const snapshot = billingSnapshotSchema.parse(
      row?.snapshot ?? { kind: "none" },
    );
    const entitlement = await resolveEntitlements(userId);
    const attempts = await db
      .select()
      .from(billingCheckoutAttempts)
      .where(
        and(
          eq(billingCheckoutAttempts.userId, userId),
          or(
            inArray(billingCheckoutAttempts.status, openStatuses),
            config.FREEMIUS_CHECKOUT_RETURN_URL
              ? and(eq(billingCheckoutAttempts.provider, "freemius"),
                  eq(billingCheckoutAttempts.status, "expired"),
                  isNotNull(billingCheckoutAttempts.url))
              : undefined,
          ),
        ),
      );
    const pendingCheckout = attempts.some((attempt) => {
      const deadline = checkoutDeadline(attempt);
      return openStatuses.includes(attempt.status) && (!deadline || deadline > now());
    });
    return {
      ...entitlement,
      billingConflict: Boolean(row?.billingConflict),
      interval:
        snapshot.kind === "subscription"
          ? (snapshot.choice?.interval ?? null)
          : null,
      accessThrough:
        entitlement.tier !== "free" &&
        snapshot.kind === "subscription" &&
        snapshot.paidPeriod
          ? new Date(
              snapshot.paidPeriod.end.getTime() +
                (snapshot.failedRenewal && !snapshot.cancelAtPeriodEnd
                  ? FAILED_RENEWAL_GRACE_MS
                  : 0),
            ).toISOString()
          : null,
      paidThrough:
        snapshot.kind === "subscription"
          ? (snapshot.paidPeriod?.end.toISOString() ?? null)
          : null,
      status: snapshot.kind === "subscription" ? snapshot.status : "free",
      cancelAtPeriodEnd:
        snapshot.kind === "subscription" && snapshot.cancelAtPeriodEnd,
      renews:
        snapshot.kind === "subscription" &&
        !snapshot.cancelAtPeriodEnd &&
        !snapshot.revoked,
      pendingChange:
        snapshot.kind === "subscription" && snapshot.pendingChange
          ? {
              choice: snapshot.pendingChange.choice,
              effectiveAt: snapshot.pendingChange.effectiveAt.toISOString(),
            }
          : null,
      pendingCheckout,
      freemiusActivationAvailable: Boolean(config.FREEMIUS_CHECKOUT_RETURN_URL &&
        attempts.some((attempt) => attempt.provider === "freemius" && hostedCheckoutEmail(attempt.url))),
      confirmationPending: pendingCheckout && entitlement.tier === "free",
      usage: readUsage
        ? await readUsage(userId, entitlement.limits)
        : { ...emptyUsage },
      planChangesAvailable: catalog.planChangesAvailable,
      contactUrl: config.BILLING_CONTACT_URL,
    };
  }
  async function portal(userId: string): Promise<{ url: string }> {
    const [row] = await db
      .select()
      .from(billingCustomers)
      .where(eq(billingCustomers.userId, userId));
    if (!row?.provider || row.snapshot?.kind !== "subscription")
      throw conflict(
        "billing_customer_missing",
        "No verified billing customer is available.",
      );
    try {
      if (!providerEnabled(config, row.provider))
        throw new Error("Provider disabled");
      await syncCustomer({ userId, reason: "portal", provider: row.provider });
      return await requireProvider(providers, row.provider).createPortal(
        userId,
      );
    } catch {
      throw new HttpError(
        503,
        "Billing management is temporarily unavailable.",
        "billing_unavailable",
        { contactUrl: config.BILLING_CONTACT_URL },
      );
    }
  }
  async function startCheckout({
    userId,
    choice: selected,
  }: {
    userId: string;
    choice: CheckoutChoice;
  }): Promise<{ url: string }> {
    const { billingCountry, ...choice } = selected;
    if (billingCountry) {
      const [existing] = await db
        .select()
        .from(billingCustomers)
        .where(eq(billingCustomers.userId, userId));
      const confirmedCountry =
        existing?.snapshot?.kind === "subscription"
          ? existing.snapshot.billingCountry
          : null;
      if (confirmedCountry && confirmedCountry !== billingCountry)
        throw conflict(
          "billing_country_mismatch",
          "Update your verified billing country through billing management or contact support before starting checkout.",
        );
    }
    const selectedProvider = selectBillingProvider(config, billingCountry);
    requireChoice(choice, selectedProvider);
    // A fresh authoritative read is mandatory before any new subscription intent.
    await syncCustomer({
      userId,
      reason: "checkout",
      provider: selectedProvider,
    });
    type Action =
      | {
          kind: "create";
          attemptId: string;
          customerId: string | null;
          expiresAt: Date | null;
          claimExpiresAt: Date | null;
        }
      | { kind: "reuse"; url: string; expiresAt: Date | null }
      | { kind: "manage" }
      | { kind: "conflict"; error: HttpError };
    const action: Action = await db.transaction(async (tx) => {
      await lockBillingCustomer(tx, userId);
      const [customer] = await tx
        .select()
        .from(billingCustomers)
        .where(eq(billingCustomers.userId, userId));
      if (customer?.billingConflict)
        throw conflict(
          "billing_duplicate_subscriptions",
          "Multiple subscriptions require reconciliation. Contact support.",
        );
      const snapshot = billingSnapshotSchema.parse(
        customer?.snapshot ?? { kind: "none" },
      );
      if (
        billingCountry &&
        snapshot.kind === "subscription" &&
        snapshot.billingCountry &&
        snapshot.billingCountry !== billingCountry
      )
        throw conflict(
          "billing_country_mismatch",
          "Update your verified billing country through billing management or contact support before starting checkout.",
        );
      if (subscriptionObligation(snapshot, now())) return { kind: "manage" };
      const attempts = await tx
        .select()
        .from(billingCheckoutAttempts)
        .where(
          and(
            eq(billingCheckoutAttempts.userId, userId),
            or(
              inArray(billingCheckoutAttempts.status, openStatuses),
              // Delivered Freemius links can remain payable after local expiry.
              and(
                eq(billingCheckoutAttempts.provider, "freemius"),
                isNull(billingCheckoutAttempts.checkoutId),
                isNotNull(billingCheckoutAttempts.url),
              ),
            ),
          ),
        )
        .orderBy(desc(billingCheckoutAttempts.createdAt));
      for (const attempt of attempts) {
        if (attempt.provider === "freemius") {
          if (attempt.url && selectedProvider !== "freemius")
            throw conflict(
              "billing_checkout_conflict",
              "An earlier checkout must be resolved before changing billing providers. Contact support.",
            );
          if (!openStatuses.includes(attempt.status)) continue;
        }
        const expiresAt = checkoutDeadline(attempt);
        if (
          (attempt.checkoutId || attempt.provider === "freemius") &&
          expiresAt &&
          expiresAt <= now()
        ) {
          await tx
            .update(billingCheckoutAttempts)
            .set({ status: "expired" })
            .where(eq(billingCheckoutAttempts.attemptId, attempt.attemptId));
          continue;
        }
        if (!providerEnabled(config, attempt.provider))
          throw conflict(
            "billing_checkout_pending",
            "An existing checkout requires confirmation from its billing provider. Contact support.",
          );
        if (!providerPurchasesEnabled(config, attempt.provider))
          throw conflict(
            "billing_checkout_unavailable",
            "New purchases are currently unavailable. Contact support.",
          );
        if (
          attempt.provider === "freemius" &&
          attempt.status === "creating" &&
          attempt.createClaimExpiresAt &&
          attempt.createClaimExpiresAt > now()
        )
          throw conflict(
            "billing_checkout_pending",
            "Checkout creation is in progress. Refresh before retrying.",
          );
        const provider = requireProvider(providers, attempt.provider);
        let checkout: ProviderCheckout | null = null;
        const hostedEmail = attempt.provider === "freemius" && hostedCheckoutEmail(attempt.url);
        if (hostedEmail && attempt.url) {
          const [buyer] = await tx.select({
            email: users.email, verifiedAt: users.emailVerifiedAt,
          }).from(users).where(eq(users.id, userId));
          if (!buyer?.verifiedAt || buyer.email.toLowerCase() !== hostedEmail)
            throw conflict("billing_identity_mismatch", "Your billing email changed. Contact support before retrying.");
          checkout = { kind: "link", id: null, url: attempt.url, expiresAt, state: "open" };
        }
        if (!checkout) {
          // A committed intent survives network failure or process death. Never
          // repeat create blindly when the provider's outcome is unknown.
          try {
            const [binding] = await tx
              .select()
              .from(billingProviderCustomers)
              .where(
                and(
                  eq(billingProviderCustomers.userId, userId),
                  eq(billingProviderCustomers.provider, attempt.provider),
                ),
              );
            if (
              attempt.provider === "freemius" &&
              selectedProvider === "freemius" &&
              !binding?.customerId &&
              ((!attempt.createClaimExpiresAt &&
                attempt.status === "ambiguous") ||
                (attempt.createClaimExpiresAt?.getTime() ??
                  attempt.createdAt.getTime() + CUSTOMER_CREATE_RETRY_MS) <=
                  now().getTime())
            ) {
              if (
                attempt.tier !== choice.tier ||
                attempt.interval !== choice.interval ||
                (billingCountry &&
                  attempt.billingCountry &&
                  billingCountry !== attempt.billingCountry)
              )
                throw conflict(
                  "billing_checkout_conflict",
                  "Retry the existing checkout before choosing another plan or billing country.",
                );
              // Freemius create-user links an existing user. Retry the same
              // verified identity and intent rather than adopting an email lookup.
              const claimExpiresAt = new Date(
                now().getTime() + CUSTOMER_CREATE_RETRY_MS,
              );
              await tx
                .update(billingCheckoutAttempts)
                .set({
                  status: "creating",
                  createClaimExpiresAt: claimExpiresAt,
                })
                .where(
                  eq(billingCheckoutAttempts.attemptId, attempt.attemptId),
                );
              return {
                kind: "create",
                attemptId: attempt.attemptId,
                customerId: null,
                expiresAt,
                claimExpiresAt,
              };
            }
            checkout = await provider.findCheckout(
              attempt.attemptId,
              attempt.checkoutId,
              {
                userId,
                choice: billingChoiceSchema.parse({
                  tier: attempt.tier,
                  interval: attempt.interval,
                }),
                customerId: binding?.customerId ?? null,
              },
            );
          } catch (error) {
            if (error instanceof HttpError) throw error;
            throw new HttpError(
              503,
              "Checkout confirmation is temporarily unavailable.",
              "billing_unavailable",
            );
          }
          if (!checkout)
            return {
              kind: "conflict",
              error: conflict(
                "billing_checkout_pending",
                "A checkout is awaiting confirmation. Refresh or contact support before retrying.",
              ),
            };
          if (
            attempt.provider === "freemius" &&
            expiresAt &&
            expiresAt <= now()
          ) {
            await tx
              .update(billingCheckoutAttempts)
              .set({ status: "expired" })
              .where(eq(billingCheckoutAttempts.attemptId, attempt.attemptId));
            return {
              kind: "conflict",
              error: conflict(
                "billing_checkout_pending",
                "Checkout expired. Refresh billing before retrying.",
              ),
            };
          }
          const [recovered] = await tx
            .update(billingCheckoutAttempts)
            .set({
              checkoutId: checkout.id,
              url: checkout.url,
              expiresAt: checkout.expiresAt ?? expiresAt,
              status: "pending",
              createClaimExpiresAt: null,
            })
            .where(
              and(
                eq(billingCheckoutAttempts.attemptId, attempt.attemptId),
                eq(billingCheckoutAttempts.status, attempt.status),
                attempt.createClaimExpiresAt
                  ? eq(
                      billingCheckoutAttempts.createClaimExpiresAt,
                      attempt.createClaimExpiresAt,
                    )
                  : isNull(billingCheckoutAttempts.createClaimExpiresAt),
              ),
            )
            .returning();
          if (!recovered)
            return {
              kind: "conflict",
              error: conflict(
                "billing_checkout_pending",
                "Checkout state changed. Refresh billing before retrying.",
              ),
            };
        }
        if (
          checkout.state === "closed" ||
          (checkout.expiresAt && checkout.expiresAt <= now())
        ) {
          await tx
            .update(billingCheckoutAttempts)
            .set({ status: "expired" })
            .where(eq(billingCheckoutAttempts.attemptId, attempt.attemptId));
          continue;
        }
        if (checkout.state === "completed")
          throw conflict(
            "billing_checkout_pending",
            "A payment is awaiting confirmation. Refresh billing before retrying.",
          );
        if (
          billingCountry &&
          attempt.billingCountry &&
          attempt.billingCountry !== billingCountry
        )
          throw conflict(
            "billing_checkout_conflict",
            "Your existing checkout must be completed or closed before choosing another billing country. Contact support if needed.",
          );
        if (!provider.updateCheckout || checkout.id === null) {
          if (
            attempt.tier !== choice.tier ||
            attempt.interval !== choice.interval
          )
            throw conflict(
              "billing_checkout_conflict",
              "Your existing checkout must be completed or closed before choosing another plan. Contact support if needed.",
            );
          return {
            kind: "reuse",
            url: checkout.url,
            expiresAt: checkoutDeadline({
              ...attempt,
              expiresAt: checkout.expiresAt ?? expiresAt,
            }),
          };
        }
        // Reapply even the same choice: a prior provider update may have succeeded
        // before its response or our transaction was lost.
        try {
          checkout = await provider.updateCheckout({
            checkoutId: checkout.id,
            choice,
          });
        } catch (error) {
          if (error instanceof HttpError) throw error;
          throw new HttpError(
            503,
            "Checkout update is temporarily unavailable. Please retry.",
            "billing_unavailable",
          );
        }
        await tx
          .update(billingCheckoutAttempts)
          .set({
            tier: choice.tier,
            interval: choice.interval,
            url: checkout.url,
            expiresAt: checkout.expiresAt,
          })
          .where(eq(billingCheckoutAttempts.attemptId, attempt.attemptId));
        return {
          kind: "reuse",
          url: checkout.url,
          expiresAt: checkoutDeadline({
            ...attempt,
            expiresAt: checkout.expiresAt ?? expiresAt,
          }),
        };
      }
      const [knownCustomer] = await tx
        .select()
        .from(billingProviderCustomers)
        .where(
          and(
            eq(billingProviderCustomers.userId, userId),
            eq(billingProviderCustomers.provider, selectedProvider),
          ),
        );
      requireProvider(providers, selectedProvider);
      const attemptId = randomUUID();
      const createdAt = now();
      const expiresAt = checkoutDeadline({
        provider: selectedProvider,
        createdAt,
        expiresAt: null,
      });
      const claimExpiresAt =
        selectedProvider === "freemius"
          ? new Date(createdAt.getTime() + CUSTOMER_CREATE_RETRY_MS)
          : null;
      await tx.insert(billingCheckoutAttempts).values({
        attemptId,
        provider: selectedProvider,
        billingCountry,
        userId,
        tier: choice.tier,
        interval: choice.interval,
        status: "creating",
        createdAt,
        expiresAt,
        createClaimExpiresAt: claimExpiresAt,
      });
      return {
        kind: "create",
        attemptId,
        customerId: knownCustomer?.customerId ?? null,
        expiresAt,
        claimExpiresAt,
      };
    });
    if (action.kind === "manage") return portal(userId);
    if (action.kind === "reuse") {
      if (action.expiresAt && action.expiresAt <= now())
        throw conflict(
          "billing_checkout_pending",
          "Checkout expired. Refresh billing before retrying.",
        );
      return { url: action.url };
    }
    if (action.kind === "conflict") throw action.error;
    let checkout: ProviderCheckout;
    try {
      const provider = requireProvider(providers, selectedProvider);
      checkout = await provider.createCheckout({
        ...(action.customerId ? { customerId: action.customerId } : {}),
        userId,
        choice,
        attemptId: action.attemptId,
        ...(action.claimExpiresAt
          ? { claimExpiresAt: action.claimExpiresAt }
          : {}),
      });
    } catch {
      await db
        .update(billingCheckoutAttempts)
        .set({ status: "ambiguous", createClaimExpiresAt: null })
        .where(
          and(
            eq(billingCheckoutAttempts.attemptId, action.attemptId),
            eq(billingCheckoutAttempts.status, "creating"),
            action.claimExpiresAt
              ? eq(
                  billingCheckoutAttempts.createClaimExpiresAt,
                  action.claimExpiresAt,
                )
              : undefined,
          ),
        );
      throw new HttpError(
        503,
        "Checkout confirmation is pending. Refresh before retrying.",
        "billing_checkout_pending",
      );
    }
    if (action.expiresAt && action.expiresAt <= now())
      throw conflict(
        "billing_checkout_pending",
        "Checkout expired. Refresh billing before retrying.",
      );
    const [saved] = await db.transaction(async (tx) => {
      await lockBillingCustomer(tx, userId);
      return tx
        .update(billingCheckoutAttempts)
        .set({
          status: "pending",
          checkoutId: checkout.id,
          url: checkout.url,
          expiresAt: checkout.expiresAt ?? action.expiresAt,
          createClaimExpiresAt: null,
        })
        .where(
          and(
            eq(billingCheckoutAttempts.attemptId, action.attemptId),
            inArray(billingCheckoutAttempts.status, openStatuses),
            action.claimExpiresAt
              ? eq(
                  billingCheckoutAttempts.createClaimExpiresAt,
                  action.claimExpiresAt,
                )
              : undefined,
          ),
        )
        .returning();
    });
    if (!saved)
      throw conflict(
        "billing_checkout_pending",
        "Checkout state changed. Refresh billing before retrying.",
      );
    const savedDeadline = checkoutDeadline(saved);
    if (savedDeadline && savedDeadline <= now())
      throw conflict(
        "billing_checkout_pending",
        "Checkout expired. Refresh billing before retrying.",
      );
    return { url: checkout.url };
  }
  async function refresh(userId: string): Promise<BillingAccount> {
    let confirmationFailed = false;
    try {
      await syncCustomer({ userId, reason: "refresh" });
    } catch (error) {
      if (!(error instanceof HttpError) || error.statusCode !== 503)
        throw error;
      confirmationFailed = true;
    }
    const account = await getAccount(userId);
    return {
      ...account,
      confirmationPending: account.confirmationPending || confirmationFailed,
    };
  }
  async function scheduleChange({
    choice,
  }: {
    userId: string;
    choice: BillingChoice;
  }): Promise<{ choice: BillingChoice; effectiveAt: string }> {
    requireChoice(choice);
    // No combination is enabled before actual sandbox evidence. The portal
    // organization settings must independently prohibit unverified switches.
    throw conflict(
      "billing_change_unavailable",
      "Plan changes are not available yet. Contact us to discuss a next-period change.",
    );
  }
  async function proAccess(
    userId: string,
  ): Promise<{ channelUrl: string; instructions: string }> {
    const entitlement = await resolveEntitlements(userId);
    if (!entitlement.proAccess || !config.PRO_CHANNEL_URL)
      throw new HttpError(
        403,
        "Verified Pro access is required.",
        "pro_access_required",
      );
    return {
      channelUrl: config.PRO_CHANNEL_URL,
      instructions: `Contact the development team through the private channel to verify your membership. Membership is checked against your current ${productName} Pro access.`,
    };
  }
  return {
    getAccount,
    startCheckout,
    activateFreemiusPurchase: (userId: string, proof: HostedPurchaseProof) =>
      activateFreemiusPurchase({ db, config, catalog, providers, syncCustomer, now }, userId, proof),
    refresh,
    portal,
    scheduleChange,
    proAccess,
  };
}
