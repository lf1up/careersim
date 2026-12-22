import type { BillingChoice, BillingSnapshot } from "./billing.schema.js";
import type { BillingProviderId } from "./routing.js";
import { HttpError } from "../../plugins/errors.js";
export interface CheckoutContext {
  userId: string;
  choice: BillingChoice;
  customerId: string | null;
}
export type ProviderCheckout = {
  url: string;
  expiresAt: Date | null;
  state?: "open" | "completed" | "closed";
} & ({ kind?: "session"; id: string } | { kind: "link"; id: null });
export type HostedPurchaseProof = { redirectQuery: string } | { licenseKey: string };
export interface ProviderReferences {
  licenseIds?: string[];
  failedRenewals?: Array<{ licenseId: string; occurredAt: Date }>;
  deletedLicenseIds?: string[];
  disputes?: Array<{
    orderId: string;
    dispute: "open" | "lost";
    occurredAt?: Date;
    paymentId?: string;
  }>;
  orders?: Array<{
    orderId: string;
    checkoutId?: string | null;
    productId: string;
    subscriptionId: string;
    start: Date;
    end: Date;
  }>;
  customerId: string | null;
  subscriptionIds: string[];
  checkouts: Array<{
    attemptId: string;
    checkoutId: string | null;
    choice: BillingChoice;
    createdAt?: Date;
  }>;
}
export interface BillingProvider {
  readHostedPurchase?(proof: HostedPurchaseProof): Promise<{
    customerId: string;
    email: string;
    licenseId: string;
    subscriptionId?: string;
    paymentId?: string;
  } | null>;
  fetchSnapshot(
    userId: string,
    references?: ProviderReferences,
  ): Promise<BillingSnapshot>;
  createCheckout(input: {
    userId: string;
    choice: BillingChoice;
    attemptId: string;
    claimExpiresAt?: Date;
    customerId?: string | null;
  }): Promise<ProviderCheckout>;
  findCheckout(
    attemptId: string,
    checkoutId?: string | null,
    context?: CheckoutContext,
  ): Promise<ProviderCheckout | null>;
  updateCheckout?(input: {
    checkoutId: string;
    choice: BillingChoice;
  }): Promise<ProviderCheckout>;
  createPortal(userId: string): Promise<{ url: string }>;
  scheduleChange(input: {
    subscriptionId: string;
    choice: BillingChoice;
  }): Promise<void>;
  revokeSubscription(subscriptionId: string): Promise<void>;
}

export type BillingProviders = Partial<
  Record<BillingProviderId, BillingProvider>
>;
export function requireProvider(
  providers: BillingProviders,
  id: BillingProviderId,
): BillingProvider {
  const provider = providers[id];
  if (!provider)
    throw new HttpError(
      503,
      "This billing provider is unavailable. Contact support.",
      "billing_provider_disabled",
    );
  return provider;
}
