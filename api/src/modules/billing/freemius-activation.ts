import { and, eq, isNull, or } from "drizzle-orm";
import type { AppDatabase } from "../../db/client.js";
import {
  billingCheckoutAttempts,
  billingProviderCustomers,
  billingSubscriptions,
  billingWebhookInbox,
  users,
} from "../../db/schema.js";
import { HttpError } from "../../plugins/errors.js";
import { billingChoiceSchema, type PlanCatalog } from "./billing.schema.js";
import { productForChoice, type BillingConfig } from "./catalog.js";
import { deriveEntitlement } from "./entitlements.js";
import type { BillingProviders, HostedPurchaseProof } from "./provider.js";
import { lockBillingCustomer, type SyncCustomer } from "./sync.js";

export function hostedCheckoutEmail(link: string | null): string | null {
  if (!link) return null;
  try {
    const url = new URL(link);
    return url.origin === "https://checkout.freemius.com" &&
      !url.searchParams.has("user_token") && url.searchParams.get("readonly_user") === "true"
      ? url.searchParams.get("user_email")?.toLowerCase() ?? null
      : null;
  } catch {
    return null;
  }
}

export async function activateFreemiusPurchase(
  { db, config, catalog, providers, syncCustomer, now }: {
    db: AppDatabase;
    config: BillingConfig;
    catalog: PlanCatalog;
    providers: BillingProviders;
    syncCustomer: SyncCustomer;
    now: () => Date;
  },
  userId: string,
  proof: HostedPurchaseProof,
): Promise<void> {
  const provider = providers.freemius;
  if (!config.FREEMIUS_CHECKOUT_RETURN_URL || !provider?.readHostedPurchase)
    throw new HttpError(404, "Checkout activation is unavailable.", "billing_activation_unavailable");
  const mismatch = () => new HttpError(
    409, "This purchase could not be matched to a checkout on your account.", "billing_activation_mismatch",
  );
  if ("redirectQuery" in proof) {
    const [binding] = await db.select({ customerId: billingProviderCustomers.customerId })
      .from(billingProviderCustomers).where(and(
        eq(billingProviderCustomers.userId, userId),
        eq(billingProviderCustomers.provider, "freemius"),
      ));
    if (binding?.customerId) {
      const purchase = await provider.readHostedPurchase(proof);
      if (purchase?.customerId !== binding.customerId) throw mismatch();
      await syncCustomer({ userId, reason: "refresh", provider: "freemius" });
      return;
    }
  }

  const attempts = await db.select().from(billingCheckoutAttempts).where(and(
    eq(billingCheckoutAttempts.userId, userId),
    eq(billingCheckoutAttempts.provider, "freemius"),
  ));
  if (!attempts.some((attempt) => hostedCheckoutEmail(attempt.url))) throw mismatch();

  const purchase = await provider.readHostedPurchase(proof);
  if (!purchase) throw mismatch();
  const email = purchase.email.toLowerCase();
  if (!attempts.some((attempt) => hostedCheckoutEmail(attempt.url) === email)) throw mismatch();
  const snapshot = await provider.fetchSnapshot(userId, {
    customerId: purchase.customerId, subscriptionIds: [], checkouts: [],
  });
  const firstPayment = snapshot.kind === "subscription" ? snapshot.orders[0] : undefined;
  if (snapshot.kind === "none" || !firstPayment)
    throw new HttpError(409, "Payment confirmation is pending. Try again shortly.", "billing_activation_pending");
  if (snapshot.customerId !== purchase.customerId || snapshot.licenseId !== purchase.licenseId ||
      (purchase.subscriptionId && snapshot.subscriptionId !== purchase.subscriptionId) ||
      (purchase.paymentId && firstPayment.orderId !== purchase.paymentId) ||
      deriveEntitlement(snapshot, catalog, now()).reason !== "paid") throw mismatch();

  await db.transaction(async (tx) => {
    await lockBillingCustomer(tx, userId);
    const [user] = await tx.select().from(users).where(eq(users.id, userId)).for("update");
    if (!user?.emailVerifiedAt || user.email.toLowerCase() !== email) throw mismatch();
    if (!attempts.some((attempt) => {
      const choice = billingChoiceSchema.safeParse({ tier: attempt.tier, interval: attempt.interval });
      return hostedCheckoutEmail(attempt.url) === email &&
        Math.floor(attempt.createdAt.getTime() / 1000) * 1000 <= firstPayment.start.getTime() &&
        choice.success && firstPayment.productId === productForChoice(config, choice.data, "freemius") &&
        (!attempt.billingCountry || attempt.billingCountry === snapshot.billingCountry);
    })) throw mismatch();

    const otherOwners = await tx.select({ userId: billingSubscriptions.userId })
      .from(billingSubscriptions).where(and(
        eq(billingSubscriptions.provider, "freemius"),
        or(eq(billingSubscriptions.licenseId, purchase.licenseId),
          eq(billingSubscriptions.subscriptionId, snapshot.subscriptionId)),
      ));
    if (otherOwners.some((owner) => owner.userId !== userId)) throw mismatch();

    // The unique provider/customer constraint also arbitrates simultaneous claims
    // on different CareerSIM accounts.
    const [binding] = await tx.insert(billingProviderCustomers)
      .values({ userId, provider: "freemius", customerId: purchase.customerId, nextSyncAt: now() })
      .onConflictDoUpdate({
        target: [billingProviderCustomers.userId, billingProviderCustomers.provider],
        set: { customerId: purchase.customerId, nextSyncAt: now() },
        setWhere: or(isNull(billingProviderCustomers.customerId),
          eq(billingProviderCustomers.customerId, purchase.customerId)),
      })
      .returning()
      .catch((error: unknown) => {
        if (error instanceof Error && (error.cause as { code?: string } | undefined)?.code === "23505")
          throw mismatch();
        throw error;
      });
    if (!binding) throw mismatch();

    // Make verified events that arrived before the return visible to the same
    // reconciliation pass that could first grant access.
    await tx.update(billingWebhookInbox).set({ userId }).where(and(
      eq(billingWebhookInbox.provider, "freemius"),
      isNull(billingWebhookInbox.userId),
      or(eq(billingWebhookInbox.customerId, purchase.customerId), and(
        isNull(billingWebhookInbox.customerId),
        eq(billingWebhookInbox.licenseId, purchase.licenseId),
      )),
    ));
  });
  await syncCustomer({ userId, reason: "refresh", provider: "freemius" });
}
