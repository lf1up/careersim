import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterEach, expect, it, vi } from "vitest";
import { createPgliteClient } from "./helpers/db.js";
import {
  freemiusConfig,
  fsLicense,
  fsPayment,
  fsSubscription,
} from "./helpers/freemius.js";
import {
  billingCheckoutAttempts,
  billingProviderCustomers,
  billingWebhookInbox,
  users,
} from "../src/db/schema.js";
import { createFreemiusProvider } from "../src/modules/billing/freemius.js";
import { createBillingService } from "../src/modules/billing/billing.service.js";
import { createBillingSync } from "../src/modules/billing/sync.js";
import { buildPlanCatalog } from "../src/modules/billing/catalog.js";
import { createEntitlementService } from "../src/modules/billing/entitlements.js";
import type { BillingProviders } from "../src/modules/billing/provider.js";
import { FakeBillingProvider } from "./helpers/fake-billing-provider.js";

const handles: ReturnType<typeof createPgliteClient>[] = [];
afterEach(async () => {
  vi.useRealTimers();
  for (const handle of handles.splice(0)) await handle.close();
});
async function setup() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-15T12:00:00.500Z"));
  const handle = createPgliteClient(new PGlite());
  handles.push(handle);
  await migrate(handle.db, { migrationsFolder: "src/db/migrations" });
  const userId = randomUUID();
  await handle.db.insert(users).values({
    id: userId,
    email: "integration@test.local",
    emailVerifiedAt: new Date(),
  });
  const state = {
    paid: false,
    canceled: false,
    customerResponseLost: false,
    customerCreated: false,
    shortened: false,
    deleted: false,
    outage: false,
    failed: false,
  };
  const request = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    if (state.outage) return new Response(null, { status: 503 });
    if (url.pathname.endsWith("/users.json") && init?.method === "POST") {
      state.customerCreated = true;
      if (state.customerResponseLost) {
        state.customerResponseLost = false;
        throw new Error("response lost");
      }
      return Response.json(
        { id: "10", email: "integration@test.local" },
        { status: 201 },
      );
    }
    if (url.pathname.endsWith("/tokens/checkout.json"))
      return Response.json({ token: "bound-user-token" }, { status: 201 });
    if (url.pathname.endsWith("/subscriptions.json"))
      return Response.json({
        subscriptions: state.paid
          ? [
              {
                ...fsSubscription,
                next_payment: state.canceled ? null : "2026-12-15 12:00:00",
                canceled_at: state.canceled ? "2026-11-16 00:00:00" : null,
                failed_payments: state.failed ? 1 : 0,
                outstanding_balance: state.failed ? 9 : 0,
              },
            ]
          : [],
      });
    if (url.pathname.endsWith("/payments.json"))
      return Response.json({
        payments: state.paid
          ? [{ ...fsPayment, created: "2026-11-15 12:00:00" }]
          : [],
      });
    if (url.pathname.endsWith("/licenses/20.json") && state.deleted)
      return new Response(null, { status: 404 });
    if (url.pathname.endsWith("/licenses/20.json"))
      return Response.json({
        ...fsLicense,
        expiration: state.shortened
          ? "2026-10-31 00:00:00"
          : "2026-12-15 12:00:00",
      });
    throw new Error(`Unexpected request ${url.pathname}`);
  });
  const config = freemiusConfig();
  const catalog = buildPlanCatalog(config);
  const freemius = createFreemiusProvider(config, handle.db, request);
  const providers: BillingProviders = { freemius };
  const billing = createBillingService({
    productName: "CareerSIM",
    db: handle.db,
    config,
    catalog,
    providers,
    ...createBillingSync({ db: handle.db, providers, config }),
    ...createEntitlementService({ db: handle.db, catalog }),
  });
  return {
    ...handle,
    billing,
    userId,
    state,
    request,
    config,
    providers,
    freemius,
  };
}
const choice = { tier: "plus", interval: "month" } as const;
it("completes a generated link attempt through verified payment and retains access after cancellation", async () => {
  const { db, billing, userId, state } = await setup();
  await billing.startCheckout({ userId, choice });
  expect(
    (await db.select().from(billingProviderCustomers))[0]?.customerId,
  ).toBe("sandbox:10");
  expect((await billing.getAccount(userId)).tier).toBe("free");
  state.paid = true;
  expect(await billing.refresh(userId)).toMatchObject({
    tier: "plus",
    pendingCheckout: false,
    confirmationPending: false,
  });
  expect((await db.select().from(billingCheckoutAttempts))[0]).toMatchObject({
    status: "completed",
    checkoutId: null,
  });
  state.canceled = true;
  expect(await billing.refresh(userId)).toMatchObject({
    tier: "plus",
    cancelAtPeriodEnd: true,
  });
  vi.setSystemTime(new Date("2026-12-16Z"));
  expect(await billing.refresh(userId)).toMatchObject({
    tier: "free",
    reason: "expired",
  });
});
it("provides the contact fallback when purchases and the Freemius portal are disabled", async () => {
  const { billing, userId, state, request, config } = await setup();
  await billing.startCheckout({ userId, choice });
  state.paid = true;
  await billing.refresh(userId);
  config.BILLING_ENABLED = false;
  config.BILLING_CONTACT_URL = "/billing-help";
  await expect(billing.portal(userId)).rejects.toMatchObject({
    code: "billing_unavailable",
    extra: { contactUrl: "/billing-help" },
  });
  expect(
    request.mock.calls.some(([url]) =>
      String(url).includes("/portal/login.json"),
    ),
  ).toBe(false);
});
it("reuses one persisted intent across repeated clicks without creating a second customer", async () => {
  const { db, billing, userId, request } = await setup();
  await Promise.allSettled([
    billing.startCheckout({ userId, choice }),
    billing.startCheckout({ userId, choice }),
  ]);
  await expect(
    billing.startCheckout({ userId, choice }),
  ).resolves.toHaveProperty("url");
  expect(await db.select().from(billingCheckoutAttempts)).toHaveLength(1);
  expect(
    request.mock.calls.filter(([url]) => String(url).endsWith("/users.json")),
  ).toHaveLength(1);
});
it("recovers a lost customer response on the same attempt and verified identity", async () => {
  const { db, billing, userId, state, request } = await setup();
  state.customerResponseLost = true;
  await expect(billing.startCheckout({ userId, choice })).rejects.toMatchObject(
    { code: "billing_checkout_pending" },
  );
  const [original] = await db.select().from(billingCheckoutAttempts);
  if (!original) throw new Error("Missing initial checkout attempt");
  expect(state.customerCreated).toBe(true);
  await expect(
    billing.startCheckout({ userId, choice }),
  ).resolves.toHaveProperty("url");
  expect(await db.select().from(billingCheckoutAttempts)).toMatchObject([
    { attemptId: original.attemptId, status: "pending" },
  ]);
  expect(await db.select().from(billingProviderCustomers)).toMatchObject([
    { userId, customerId: "sandbox:10" },
  ]);
  expect(
    request.mock.calls
      .filter(([url]) => String(url).endsWith("/users.json"))
      .map(([, init]) => init?.body),
  ).toEqual([expect.any(String), expect.any(String)]);
  const creates = request.mock.calls.filter(([url]) =>
    String(url).endsWith("/users.json"),
  );
  expect(creates[0]?.[1]?.body).toBe(creates[1]?.[1]?.body);
});
it("blocks a different choice while a generated link can still accept payment", async () => {
  const { billing, userId } = await setup();
  await billing.startCheckout({ userId, choice });
  await expect(
    billing.startCheckout({
      userId,
      choice: { tier: "plus", interval: "year" },
    }),
  ).rejects.toMatchObject({ code: "billing_checkout_conflict" });
});
it("preserves the selected billing country while recovering a lost customer response", async () => {
  const { billing, userId, state, request } = await setup();
  state.customerResponseLost = true;
  await expect(
    billing.startCheckout({
      userId,
      choice: { ...choice, billingCountry: "GE" },
    }),
  ).rejects.toMatchObject({ code: "billing_checkout_pending" });
  await expect(
    billing.startCheckout({
      userId,
      choice: { ...choice, billingCountry: "US" },
    }),
  ).rejects.toMatchObject({ code: "billing_checkout_conflict" });
  expect(
    request.mock.calls.filter(([url]) => String(url).endsWith("/users.json")),
  ).toHaveLength(1);
});
it("expires link attempts from their original start even after same-choice reuse", async () => {
  const { db, billing, userId, request } = await setup();
  await billing.startCheckout({ userId, choice });
  vi.setSystemTime(new Date("2026-11-15T12:29:59Z"));
  await billing.startCheckout({ userId, choice });
  await expect(
    billing.startCheckout({
      userId,
      choice: { tier: "plus", interval: "year" },
    }),
  ).rejects.toMatchObject({ code: "billing_checkout_conflict" });
  vi.setSystemTime(new Date("2026-11-15T12:30:00.500Z"));
  expect(await billing.getAccount(userId)).toMatchObject({
    pendingCheckout: false,
  });
  await expect(
    billing.startCheckout({
      userId,
      choice: { tier: "plus", interval: "year" },
    }),
  ).resolves.toHaveProperty("url");
  const attempts = await db.select().from(billingCheckoutAttempts);
  expect(attempts).toHaveLength(2);
  expect(attempts.find((a) => a.status === "expired")?.interval).toBe("month");
  expect(attempts.find((a) => a.status === "pending")?.interval).toBe("year");
  expect(
    request.mock.calls.filter(([url]) => String(url).endsWith("/users.json")),
  ).toHaveLength(1);
});
it("recovers a crashed create with no checkout ID, URL, customer binding or expiry", async () => {
  const { db, billing, userId } = await setup();
  const attemptId = randomUUID();
  await db.insert(billingCheckoutAttempts).values({
    attemptId,
    provider: "freemius",
    userId,
    ...choice,
    status: "creating",
    createdAt: new Date("2026-11-15T11:59:00Z"),
  });
  await expect(
    billing.startCheckout({ userId, choice }),
  ).resolves.toHaveProperty("url");
  expect(await db.select().from(billingCheckoutAttempts)).toMatchObject([
    { attemptId, status: "pending" },
  ]);
});
it("checks paid obligations before replacing an expired link", async () => {
  const { db, billing, userId, state } = await setup();
  await billing.startCheckout({ userId, choice });
  state.paid = true;
  vi.setSystemTime(new Date("2026-11-15T13:00:00Z"));
  await expect(
    billing.startCheckout({
      userId,
      choice: { tier: "plus", interval: "year" },
    }),
  ).rejects.toMatchObject({ code: "billing_unavailable" });
  expect(await db.select().from(billingCheckoutAttempts)).toHaveLength(1);
  expect(await billing.getAccount(userId)).toMatchObject({ tier: "plus" });
});
it("does not replace an expired Freemius link with another provider", async () => {
  const { db, billing, userId, config, providers } = await setup();
  await billing.startCheckout({ userId, choice });
  vi.setSystemTime(new Date("2026-11-15T13:00:00Z"));
  await billing.startCheckout({
    userId,
    choice: { tier: "plus", interval: "year" },
  });
  vi.setSystemTime(new Date("2026-11-15T14:00:00Z"));
  config.BILLING_DEFAULT_PROVIDER = "creem";
  config.CREEM_ENABLED = true;
  config.CREEM_PLUS_MONTHLY_PRODUCT_ID = "prod_plus_month";
  const creem = new FakeBillingProvider();
  providers.creem = creem;
  await expect(billing.startCheckout({ userId, choice })).rejects.toMatchObject(
    { code: "billing_checkout_conflict" },
  );
  expect(creem.created).toHaveLength(0);
  expect(await db.select().from(billingCheckoutAttempts)).toHaveLength(2);
});
it("keeps checkout closed until provider duplicate-subscription prevention is verified", async () => {
  const { db, billing, userId, request, config } = await setup();
  Object.assign(config, { FREEMIUS_SINGLE_SUBSCRIPTION_VERIFIED: false });
  await expect(billing.startCheckout({ userId, choice })).rejects.toMatchObject(
    { code: "billing_checkout_unavailable" },
  );
  expect(await db.select().from(billingCheckoutAttempts)).toHaveLength(0);
  expect(request).not.toHaveBeenCalled();
});
it("does not return a generated link when creation finishes after the attempt deadline", async () => {
  const { db, billing, userId, freemius } = await setup();
  const create = freemius.createCheckout.bind(freemius);
  vi.spyOn(freemius, "createCheckout").mockImplementation(async (input) => {
    const checkout = await create(input);
    vi.setSystemTime(new Date("2026-11-15T13:00:00Z"));
    return checkout;
  });
  await expect(billing.startCheckout({ userId, choice })).rejects.toMatchObject(
    { code: "billing_checkout_pending" },
  );
  expect(await db.select().from(billingCheckoutAttempts)).toMatchObject([
    { url: null },
  ]);
  expect(await billing.getAccount(userId)).toMatchObject({
    pendingCheckout: false,
  });
});
it("applies the existing 72-hour grace only to a failed paid renewal", async () => {
  const { billing, userId, state } = await setup();
  await billing.startCheckout({ userId, choice });
  state.paid = true;
  await billing.refresh(userId);
  state.failed = true;
  vi.setSystemTime(new Date("2026-12-16Z"));
  expect(await billing.refresh(userId)).toMatchObject({
    tier: "plus",
    reason: "grace",
  });
  vi.setSystemTime(new Date("2026-12-19Z"));
  expect(await billing.refresh(userId)).toMatchObject({
    tier: "free",
    reason: "expired",
  });
});

it("removes previously paid access when the provider shortens expiry before the payment start", async () => {
  const { billing, userId, state } = await setup();
  await billing.startCheckout({ userId, choice });
  state.paid = true;
  expect(await billing.refresh(userId)).toMatchObject({ tier: "plus" });
  state.shortened = true;
  expect(await billing.refresh(userId)).toMatchObject({
    tier: "free",
    reason: "revoked",
  });
});

it("recovers a deletion received before the first license binding without trusting an email", async () => {
  const { db, billing, userId, state } = await setup();
  await billing.startCheckout({ userId, choice });
  state.paid = true;
  state.deleted = true;
  await db.insert(billingWebhookInbox).values({
    provider: "freemius",
    eventId: "sandbox:99",
    eventType: "license.deleted",
    licenseId: "sandbox:20",
    licenseDeleted: 1,
  });
  expect(await billing.refresh(userId)).toMatchObject({ tier: "free" });
  expect((await db.select().from(billingWebhookInbox))[0]).toMatchObject({
    userId,
  });
});

it.each(["dispute", "deletion"])(
  "applies verified %s suspension even while the provider API is unavailable",
  async (kind) => {
    const { db, billing, userId, state } = await setup();
    await billing.startCheckout({ userId, choice });
    state.paid = true;
    expect(await billing.refresh(userId)).toMatchObject({ tier: "plus" });
    await db.insert(billingWebhookInbox).values({
      provider: "freemius",
      eventId: "sandbox:98",
      eventType:
        kind === "dispute" ? "payment.dispute.created" : "license.deleted",
      userId,
      customerId: "sandbox:10",
      licenseId: "sandbox:20",
      licenseDeleted: kind === "deletion" ? 1 : 0,
      orderId: kind === "dispute" ? "sandbox:40" : null,
      dispute: kind === "dispute" ? "open" : null,
      occurredAt: new Date(),
      nextSyncAt: new Date(),
    });
    state.outage = true;
    expect(await billing.refresh(userId)).toMatchObject({
      tier: "free",
      reason: kind === "dispute" ? "disputed" : "revoked",
    });
  },
);
