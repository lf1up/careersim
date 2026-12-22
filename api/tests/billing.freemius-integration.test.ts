import { buildTestApp, registerAndAuth } from "./helpers/build-test-app.js";
import { createHmac, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { PGlite } from "@electric-sql/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterEach, expect, it, vi } from "vitest";
import { createPgliteClient } from "./helpers/db.js";
import {
  freemiusConfig,
  freemiusSettings,
  fsLicense,
  fsPayment,
  fsSubscription,
} from "./helpers/freemius.js";
import {
  billingCheckoutAttempts,
  billingOrders,
  billingProviderCustomers,
  billingWebhookInbox,
  users,
} from "../src/db/schema.js";
import { createFreemiusProvider } from "../src/modules/billing/freemius.js";
import { createBillingService } from "../src/modules/billing/billing.service.js";
import {
  createBillingSync,
  type BillingTransaction,
} from "../src/modules/billing/sync.js";
import { buildPlanCatalog } from "../src/modules/billing/catalog.js";
import { createEntitlementService } from "../src/modules/billing/entitlements.js";
import type { BillingProviders } from "../src/modules/billing/provider.js";
import { FakeBillingProvider } from "./helpers/fake-billing-provider.js";

const handles: ReturnType<typeof createPgliteClient>[] = [];
afterEach(async () => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  for (const handle of handles.splice(0)) await handle.close();
});
async function waitForCheckpoint(
  checkpoint: Promise<void>,
  checkout: Promise<unknown>,
): Promise<void> {
  await Promise.race([
    checkpoint,
    checkout.then(() => {
      throw new Error("Checkout settled before reaching checkpoint");
    }),
  ]);
}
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
    if (url.pathname.endsWith("/users/10.json"))
      return Response.json({ id: "10", email: "integration@test.local" });
    if (url.pathname.endsWith("/licenses.json"))
      return Response.json({ licenses: [{ ...fsLicense, secret_key: "receipt-license-key" }] });
    if (url.pathname.endsWith("/portal/login.json"))
      return Response.json({
        link: "https://customers.freemius.com/login?token=fixture",
      });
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
const hostedReturnUrl = "https://api.careersim.test/v1/billing/freemius/return";
function hostedReturnQuery() {
  const query = "?user_id=10&plan_id=200&pricing_id=201&email=integration%40test.local&license_id=20&subscription_id=30&payment_id=40";
  const signature = createHmac("sha256", freemiusSettings.FREEMIUS_SECRET_KEY)
    .update(hostedReturnUrl + query)
    .digest("hex");
  return query + "&signature=" + signature;
}

it("opens and reuses a first hosted checkout with only the verified email", async () => {
  const { db, billing, userId, state, config } = await setup();
  config.FREEMIUS_CHECKOUT_RETURN_URL = hostedReturnUrl;
  state.outage = true;
  const first = await billing.startCheckout({ userId, choice });
  const url = new URL(first.url);
  expect(url.searchParams.get("user_email")).toBe("integration@test.local");
  expect(url.searchParams.get("readonly_user")).toBe("true");
  expect(url.searchParams.has("user_token")).toBe(false);
  expect(await billing.startCheckout({ userId, choice })).toEqual(first);
  expect(await db.select().from(billingCheckoutAttempts)).toHaveLength(1);
  expect((await db.select().from(billingProviderCustomers))[0]?.customerId).toBeNull();
});

it("links the signed first purchase and reconciles a webhook that arrived first", async () => {
  const { db, billing, userId, state, config } = await setup();
  config.FREEMIUS_CHECKOUT_RETURN_URL = hostedReturnUrl;
  await billing.startCheckout({ userId, choice });
  await db.insert(billingWebhookInbox).values({
    provider: "freemius", eventId: "sandbox:50", eventType: "payment.created",
    customerId: "sandbox:10", licenseId: "sandbox:20", orderId: "sandbox:40",
  });
  state.paid = true;
  expect((await billing.getAccount(userId)).tier).toBe("free");
  await billing.activateFreemiusPurchase(userId, { redirectQuery: hostedReturnQuery() });
  expect((await billing.getAccount(userId)).tier).toBe("plus");
  expect((await db.select().from(billingWebhookInbox))[0]).toMatchObject({ userId, processedAt: expect.any(Date) });
  await billing.activateFreemiusPurchase(userId, { redirectQuery: hostedReturnQuery() });
  expect(await db.select().from(billingOrders)).toHaveLength(1);
});

it("reconciles a signed return for an already linked Freemius customer", async () => {
  const { db, billing, userId, state, config } = await setup();
  config.FREEMIUS_CHECKOUT_RETURN_URL = hostedReturnUrl;
  await db.insert(billingProviderCustomers)
    .values({ userId, provider: "freemius", customerId: "sandbox:10" });
  const checkout = await billing.startCheckout({ userId, choice });
  expect(new URL(checkout.url).searchParams.get("user_token")).toBe("bound-user-token");
  state.paid = true;
  await billing.activateFreemiusPurchase(userId, { redirectQuery: hostedReturnQuery() });
  expect((await billing.getAccount(userId)).tier).toBe("plus");
});

it("resumes a paid checkout after local expiry and renewed email verification", async () => {
  const { db, billing, userId, state, config } = await setup();
  config.FREEMIUS_CHECKOUT_RETURN_URL = hostedReturnUrl;
  await billing.startCheckout({ userId, choice });
  state.paid = true;
  vi.setSystemTime(new Date("2026-11-15T14:00:00Z"));
  await db.update(users).set({ emailVerifiedAt: new Date() }).where(eq(users.id, userId));
  await expect(billing.activateFreemiusPurchase(userId, { licenseKey: "wrong-key" }))
    .rejects.toMatchObject({ code: "billing_activation_mismatch" });
  expect((await billing.getAccount(userId)).tier).toBe("free");
  await billing.activateFreemiusPurchase(userId, { licenseKey: "receipt-license-key" });
  expect((await billing.getAccount(userId)).tier).toBe("plus");
});

it("rejects an altered or unpaid return before binding the buyer", async () => {
  const { db, billing, userId, state, config } = await setup();
  config.FREEMIUS_CHECKOUT_RETURN_URL = hostedReturnUrl;
  await billing.startCheckout({ userId, choice });
  await expect(billing.activateFreemiusPurchase(userId, { redirectQuery: hostedReturnQuery() }))
    .rejects.toMatchObject({ code: "billing_activation_pending" });
  state.paid = true;
  await expect(billing.activateFreemiusPurchase(userId, { redirectQuery: hostedReturnQuery() + "&license_id=21" }))
    .rejects.toMatchObject({ code: "billing_activation_mismatch" });
  expect((await db.select().from(billingProviderCustomers))[0]?.customerId).toBeNull();
});

it("returns unauthenticated buyers to a clean profile URL for recovery", async () => {
  const config = freemiusConfig();
  config.FREEMIUS_CHECKOUT_RETURN_URL = hostedReturnUrl;
  const harness = await buildTestApp({ billing: { config } });
  try {
    const returned = await harness.app.inject({
      method: "GET", url: "/v1/billing/freemius/return" + hostedReturnQuery(),
    });
    expect(returned.statusCode).toBe(303);
    expect(returned.headers["cache-control"]).toBe("no-store");
    expect(returned.headers["referrer-policy"]).toBe("no-referrer");
    const destination = new URL(String(returned.headers.location));
    expect(destination.pathname).toBe("/profile");
    expect(destination.search).toBe("?billingActivation=resume");
    expect(destination.hash).toBe("#billing");
  } finally {
    await harness.close();
  }
});

it("activates the first purchase through the authenticated hosted return route", async () => {
  const { config, request, state } = await setup();
  config.FREEMIUS_CHECKOUT_RETURN_URL = hostedReturnUrl;
  vi.stubGlobal("fetch", request);
  const harness = await buildTestApp({ billing: { config } });
  try {
    const { token, authHeader } = await registerAndAuth(harness.app, "integration@test.local");
    const started = await harness.app.inject({
      method: "POST", url: "/v1/billing/checkout", headers: authHeader, payload: choice,
    });
    expect(started.statusCode).toBe(200);
    state.paid = true;
    const returned = await harness.app.inject({
      method: "GET", url: "/v1/billing/freemius/return" + hostedReturnQuery(),
      headers: { cookie: `careersim_auth=${token}` },
    });
    expect(returned.statusCode).toBe(303);
    expect(returned.headers.location).toMatch(/\/profile#billing$/);
    const account = await harness.app.inject({
      method: "GET", url: "/v1/billing/account", headers: authHeader,
    });
    expect(account.json()).toMatchObject({ tier: "plus", pendingCheckout: false });
  } finally {
    await harness.close();
  }
});
function deferred() {
  let resolve = () => {};
  const promise = new Promise<void>((finish) => {
    resolve = finish;
  });
  return { promise, resolve: () => resolve() };
}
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
it("retains synchronization and verified portal access when the purchase gate is off", async () => {
  const { billing, userId, state, config } = await setup();
  await billing.startCheckout({ userId, choice });
  state.paid = true;
  await billing.refresh(userId);
  config.FREEMIUS_SINGLE_SUBSCRIPTION_VERIFIED = false;
  config.BILLING_ENABLED = false;
  config.FREEMIUS_PORTAL_ENABLED = true;
  state.canceled = true;
  expect(await billing.refresh(userId)).toMatchObject({
    tier: "plus",
    cancelAtPeriodEnd: true,
  });
  await expect(billing.portal(userId)).resolves.toEqual({
    url: "https://customers.freemius.com/login?token=fixture",
  });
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
it("claims an ambiguous customer retry before another request can post", async () => {
  const { billing, userId, state, request } = await setup();
  state.customerResponseLost = true;
  await expect(billing.startCheckout({ userId, choice })).rejects.toMatchObject(
    { code: "billing_checkout_pending" },
  );
  const transport = request.getMockImplementation();
  if (!transport) throw new Error("Missing transport");
  const entered = deferred();
  const duplicate = deferred();
  const release = deferred();
  let retries = 0;
  request.mockImplementation(async (input, init) => {
    if (String(input).endsWith("/users.json")) {
      retries++;
      if (retries === 1) entered.resolve();
      else duplicate.resolve();
      await release.promise;
    }
    return transport(input, init);
  });
  const first = billing.startCheckout({ userId, choice });
  const workers: Promise<unknown>[] = [first];
  try {
    await waitForCheckpoint(entered.promise, first);
    const second = billing.startCheckout({ userId, choice }).then(
      () => "unexpected checkout",
      (error: unknown) => error,
    );
    workers.push(second);
    expect(
      await Promise.race([
        second,
        duplicate.promise.then(() => "duplicate POST"),
      ]),
    ).toMatchObject({ code: "billing_checkout_pending" });
  } finally {
    release.resolve();
    await Promise.allSettled(workers);
  }
  expect(retries).toBe(1);
  await expect(first).resolves.toHaveProperty("url");
});
it("recovers a crashed retry only after its latest claim expires", async () => {
  const { db, billing, userId } = await setup();
  const attemptId = randomUUID();
  await db.insert(billingCheckoutAttempts).values({
    attemptId,
    userId,
    provider: "freemius",
    ...choice,
    status: "creating",
    createdAt: new Date("2026-11-15T11:59:00Z"),
    createClaimExpiresAt: new Date("2026-11-15T12:00:30.500Z"),
  });
  await expect(billing.startCheckout({ userId, choice })).rejects.toMatchObject(
    { code: "billing_checkout_pending" },
  );
  vi.setSystemTime(new Date("2026-11-15T12:00:31Z"));
  await expect(
    billing.startCheckout({ userId, choice }),
  ).resolves.toHaveProperty("url");
  expect(await db.select().from(billingCheckoutAttempts)).toMatchObject([
    {
      attemptId,
      status: "pending",
      createClaimExpiresAt: null,
      createdAt: new Date("2026-11-15T11:59:00Z"),
    },
  ]);
});
it("waits for a live create claim even if its customer binding is already stored", async () => {
  const { db, billing, userId, request } = await setup();
  await db
    .insert(billingProviderCustomers)
    .values({ userId, provider: "freemius", customerId: "sandbox:10" });
  await db.insert(billingCheckoutAttempts).values({
    attemptId: randomUUID(),
    userId,
    provider: "freemius",
    ...choice,
    status: "creating",
    createdAt: new Date("2026-11-15T11:59:00Z"),
    createClaimExpiresAt: new Date("2026-11-15T12:00:30.500Z"),
  });
  await expect(billing.startCheckout({ userId, choice })).rejects.toMatchObject(
    { code: "billing_checkout_pending" },
  );
  expect(
    request.mock.calls.filter(([url]) =>
      String(url).includes("/tokens/checkout.json"),
    ),
  ).toHaveLength(0);
  vi.setSystemTime(new Date("2026-11-15T12:00:31Z"));
  await expect(
    billing.startCheckout({ userId, choice }),
  ).resolves.toHaveProperty("url");
  expect(await db.select().from(billingCheckoutAttempts)).toMatchObject([
    { status: "pending", createClaimExpiresAt: null },
  ]);
});
it("does not return a stale worker's link after its retry claim is replaced", async () => {
  const { db, billing, userId, state, request } = await setup();
  state.customerResponseLost = true;
  await expect(billing.startCheckout({ userId, choice })).rejects.toMatchObject(
    { code: "billing_checkout_pending" },
  );
  const transport = request.getMockImplementation();
  if (!transport) throw new Error("Missing transport");
  const entered = deferred();
  const release = deferred();
  let posts = 0;
  request.mockImplementation(async (input, init) => {
    if (String(input).endsWith("/users.json") && ++posts === 1) {
      entered.resolve();
      await release.promise;
    }
    return transport(input, init);
  });
  const first = billing.startCheckout({ userId, choice }).then(
    (value) => value,
    (error: unknown) => error,
  );
  try {
    await waitForCheckpoint(entered.promise, first);
    vi.setSystemTime(new Date("2026-11-15T12:00:31Z"));
    await expect(
      billing.startCheckout({ userId, choice }),
    ).resolves.toHaveProperty("url");
  } finally {
    release.resolve();
    await Promise.allSettled([first]);
  }
  expect(await first).toMatchObject({ code: "billing_checkout_pending" });
  expect(await db.select().from(billingCheckoutAttempts)).toMatchObject([
    { status: "pending", createClaimExpiresAt: null },
  ]);
});
it("does not release a newer claim when an older worker fails", async () => {
  const { billing, userId, state, request } = await setup();
  state.customerResponseLost = true;
  await expect(billing.startCheckout({ userId, choice })).rejects.toMatchObject(
    { code: "billing_checkout_pending" },
  );
  const transport = request.getMockImplementation();
  if (!transport) throw new Error("Missing transport");
  const firstEntered = deferred();
  const secondEntered = deferred();
  const firstRelease = deferred();
  const secondRelease = deferred();
  let posts = 0;
  request.mockImplementation(async (input, init) => {
    if (String(input).endsWith("/users.json")) {
      const post = ++posts;
      if (post === 1) {
        firstEntered.resolve();
        await firstRelease.promise;
        throw new Error("old response lost");
      }
      if (post === 2) {
        secondEntered.resolve();
        await secondRelease.promise;
      }
    }
    return transport(input, init);
  });
  const first = billing.startCheckout({ userId, choice }).then(
    (value) => value,
    (error: unknown) => error,
  );
  const workers: Promise<unknown>[] = [first];
  try {
    await waitForCheckpoint(firstEntered.promise, first);
    vi.setSystemTime(new Date("2026-11-15T12:00:31Z"));
    const second = billing.startCheckout({ userId, choice });
    workers.push(second);
    await waitForCheckpoint(secondEntered.promise, second);
    firstRelease.resolve();
    expect(await first).toMatchObject({ code: "billing_checkout_pending" });
    await expect(
      billing.startCheckout({ userId, choice }),
    ).rejects.toMatchObject({ code: "billing_checkout_pending" });
    expect(posts).toBe(2);
    secondRelease.resolve();
    await expect(second).resolves.toHaveProperty("url");
  } finally {
    firstRelease.resolve();
    secondRelease.resolve();
    await Promise.allSettled(workers);
  }
});
it.each([
  { reclaimed: false, changeIdentity: true },
  { reclaimed: true, changeIdentity: true },
  { reclaimed: true, changeIdentity: false },
])(
  "rejects a stale customer binding (reclaimed: $reclaimed, identity changed: $changeIdentity)",
  async ({ reclaimed, changeIdentity }) => {
    const { db, billing, userId, request } = await setup();
    const transport = request.getMockImplementation();
    if (!transport) throw new Error("Missing transport");
    const entered = deferred();
    const release = deferred();
    const retryEntered = deferred();
    const retryRelease = deferred();
    let posts = 0;
    request.mockImplementation(async (input, init) => {
      if (String(input).endsWith("/users.json")) {
        if (++posts === 1) {
          entered.resolve();
          await release.promise;
          return Response.json({ id: "10", email: "integration@test.local" });
        }
        retryEntered.resolve();
        await retryRelease.promise;
        return Response.json({
          id: "11",
          email: changeIdentity
            ? "changed@test.local"
            : "integration@test.local",
        });
      }
      return transport(input, init);
    });
    const first = billing
      .startCheckout({ userId, choice })
      .catch((error: unknown) => error);
    const workers: Promise<unknown>[] = [first];
    try {
      await waitForCheckpoint(entered.promise, first);
      if (changeIdentity)
        await db
          .update(users)
          .set({ email: "changed@test.local", emailVerifiedAt: new Date() })
          .where(eq(users.id, userId));
      if (reclaimed) {
        vi.setSystemTime(new Date("2026-11-15T12:00:31Z"));
        const retry = billing.startCheckout({ userId, choice });
        workers.push(retry);
        await waitForCheckpoint(retryEntered.promise, retry);
      }
      release.resolve();
      expect(await first).toMatchObject({ code: "billing_checkout_pending" });
      expect(await db.select().from(billingProviderCustomers)).toMatchObject([
        { customerId: null },
      ]);
      retryRelease.resolve();
      if (!reclaimed) workers.push(billing.startCheckout({ userId, choice }));
      await expect(workers[1]).resolves.toHaveProperty("url");
      expect(await db.select().from(billingProviderCustomers)).toMatchObject([
        { customerId: "sandbox:11" },
      ]);
    } finally {
      release.resolve();
      retryRelease.resolve();
      await Promise.allSettled(workers);
    }
  },
);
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
it("does not recover a gated Freemius link after routing changes to Creem", async () => {
  const { db, billing, userId, config, providers, request } = await setup();
  await db
    .insert(billingProviderCustomers)
    .values({ userId, provider: "freemius", customerId: "sandbox:10" });
  await db.insert(billingCheckoutAttempts).values({
    attemptId: randomUUID(),
    userId,
    provider: "freemius",
    ...choice,
    status: "ambiguous",
    createdAt: new Date(),
  });
  config.BILLING_DEFAULT_PROVIDER = "creem";
  config.CREEM_ENABLED = true;
  config.CREEM_PLUS_MONTHLY_PRODUCT_ID = "prod_plus_month";
  config.FREEMIUS_SINGLE_SUBSCRIPTION_VERIFIED = false;
  const creem = new FakeBillingProvider();
  providers.creem = creem;
  await expect(billing.startCheckout({ userId, choice })).rejects.toMatchObject(
    { code: "billing_checkout_unavailable" },
  );
  expect(
    request.mock.calls.filter(([url]) =>
      String(url).includes("/tokens/checkout.json"),
    ),
  ).toHaveLength(0);
  expect(creem.created).toHaveLength(0);
  expect(await billing.refresh(userId)).toMatchObject({ tier: "free" });
});
it("rejects a recovered link that finishes past its original deadline", async () => {
  const { db, billing, userId, request } = await setup();
  await billing.startCheckout({ userId, choice });
  const [attempt] = await db.select().from(billingCheckoutAttempts);
  const transport = request.getMockImplementation();
  if (!transport) throw new Error("Missing transport");
  request.mockImplementation(async (input, init) => {
    const response = await transport(input, init);
    if (String(input).includes("/tokens/checkout.json"))
      vi.setSystemTime(new Date("2026-11-15T12:30:01Z"));
    return response;
  });
  vi.setSystemTime(new Date("2026-11-15T12:29:59Z"));
  await expect(billing.startCheckout({ userId, choice })).rejects.toMatchObject(
    { code: "billing_checkout_pending" },
  );
  expect(await db.select().from(billingCheckoutAttempts)).toMatchObject([
    { attemptId: attempt?.attemptId, url: attempt?.url, status: "expired" },
  ]);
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

it.each([true, false])(
  "preserves a newer dispute win when older evidence arrives (payment omitted: %s)",
  async (omitHistory) => {
    const { db, billing, userId, state, request } = await setup();
    await billing.startCheckout({ userId, choice });
    vi.setSystemTime(new Date("2026-11-20T12:00:00Z"));
    state.paid = true;
    const transport = request.getMockImplementation();
    if (!transport) throw new Error("Missing transport");
    let omitted = false;
    request.mockImplementation(async (input, init) =>
      String(input).includes("/payments.json")
        ? Response.json({
            payments:
              omitted && omitHistory
                ? []
                : [
                    { ...fsPayment, created: "2026-11-15 12:00:00" },
                    {
                      ...fsPayment,
                      id: "41",
                      type: omitted ? "disputed" : "won_dispute",
                      bound_payment_id: "40",
                      created: omitted
                        ? "2026-11-16 12:00:00"
                        : "2026-11-17 12:00:00",
                    },
                  ],
          })
        : transport(input, init),
    );
    expect(await billing.refresh(userId)).toMatchObject({ tier: "plus" });
    omitted = true;
    await db.insert(billingWebhookInbox).values({
      provider: "freemius",
      eventId: "sandbox:99",
      userId,
      orderId: "sandbox:40",
      eventType: "payment.dispute.created",
      dispute: "open",
      occurredAt: new Date("2026-11-16T12:00:00Z"),
    });
    expect(await billing.refresh(userId)).toMatchObject({ tier: "plus" });
    expect(await db.select().from(billingOrders)).toMatchObject([
      { dispute: "won", disputeAt: new Date("2026-11-17T12:00:00Z") },
    ]);
  },
);
it("retains country verification for a link-only order after its attempt completes", async () => {
  const { db, billing, userId, state, request } = await setup();
  await billing.startCheckout({
    userId,
    choice: { ...choice, billingCountry: "US" },
  });
  state.paid = true;
  const transport = request.getMockImplementation();
  if (!transport) throw new Error("Missing transport");
  let country = "CA";
  request.mockImplementation(async (input, init) =>
    String(input).includes("/subscriptions.json")
      ? Response.json({
          subscriptions: [{ ...fsSubscription, country_code: country }],
        })
      : transport(input, init),
  );
  for (const [verified, mismatch] of [
    ["CA", true],
    ["GB", true],
    ["US", false],
  ] as const) {
    country = verified;
    await billing.refresh(userId);
    expect(await db.select().from(billingProviderCustomers)).toMatchObject([
      {
        snapshot: {
          billingCountry: verified,
          billingCountryMismatch: mismatch,
        },
      },
    ]);
    expect(await db.select().from(billingCheckoutAttempts)).toMatchObject([
      { status: "completed" },
    ]);
  }
});

it("boots and uses the installed Freemius adapter from complete configuration", async () => {
  const request = vi.fn<typeof fetch>(async (input) => {
    if (String(input).includes("/subscriptions.json"))
      return Response.json({ subscriptions: [] });
    if (String(input).includes("/payments.json"))
      return Response.json({ payments: [] });
    throw new Error("Unexpected provider request");
  });
  vi.stubGlobal("fetch", request);
  const h = await buildTestApp({ billing: { config: freemiusConfig() } });
  try {
    const { userId, authHeader } = await registerAndAuth(h.app);
    await h.db.db
      .insert(billingProviderCustomers)
      .values({ userId, provider: "freemius", customerId: "sandbox:10" });
    const response = await h.app.inject({
      method: "POST",
      url: "/v1/billing/refresh",
      headers: authHeader,
    });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({
      tier: "free",
      confirmationPending: false,
    });
    expect(request.mock.calls.map(([url]) => String(url))).toEqual(
      expect.arrayContaining([
        "https://api.freemius.com/v1/products/100/users/10/subscriptions.json?filter=all&count=50&offset=0",
        "https://api.freemius.com/v1/products/100/users/10/payments.json?filter=all&extended=true&count=50&offset=0",
      ]),
    );
  } finally {
    await h.close();
    vi.unstubAllGlobals();
  }
});

it("does not credit a later attempt when an older delivered link could explain payment", async () => {
  const { db, billing, userId, state, request } = await setup();
  await billing.startCheckout({
    userId,
    choice: { ...choice, billingCountry: "US" },
  });
  vi.setSystemTime(new Date("2026-11-15T12:31:00Z"));
  await billing.startCheckout({
    userId,
    choice: { ...choice, billingCountry: "CA" },
  });
  vi.setSystemTime(new Date("2026-11-15T12:31:02Z"));
  state.paid = true;
  const transport = request.getMockImplementation();
  if (!transport) throw new Error("Missing transport");
  request.mockImplementation(async (input, init) =>
    String(input).includes("/payments.json")
      ? Response.json({
          payments: [{ ...fsPayment, created: "2026-11-15 12:31:01" }],
        })
      : String(input).includes("/subscriptions.json")
        ? Response.json({
            subscriptions: [{ ...fsSubscription, country_code: "US" }],
          })
        : transport(input, init),
  );
  expect(await billing.refresh(userId)).toMatchObject({ tier: "plus" });
  const attempts = await db.select().from(billingCheckoutAttempts);
  expect(attempts.map((attempt) => attempt.status).sort()).toEqual([
    "expired",
    "pending",
  ]);
  const [customer] = await db.select().from(billingProviderCustomers);
  expect(customer?.snapshot).toMatchObject({ billingCountry: "US" });
  if (customer?.snapshot?.kind !== "subscription")
    throw new Error("Expected paid snapshot");
  expect(customer.snapshot.orders[0]?.attemptId).toBeUndefined();
});
it("does not overwrite a create URL when recovery loses a save race", async () => {
  const { db, billing, userId, request } = await setup();
  await billing.startCheckout({ userId, choice });
  const [attempt] = await db.select().from(billingCheckoutAttempts);
  if (!attempt) throw new Error("Missing attempt");
  await db.update(billingCheckoutAttempts).set({
    status: "creating",
    url: null,
    createClaimExpiresAt: new Date("2026-11-15T11:59:59Z"),
  });
  let active: BillingTransaction | undefined;
  const transaction = db.transaction.bind(db);
  vi.spyOn(db, "transaction").mockImplementation((fn, options) =>
    transaction(async (tx) => {
      active = tx;
      return fn(tx);
    }, options),
  );
  const transport = request.getMockImplementation();
  if (!transport) throw new Error("Missing transport");
  const winner = "https://checkout.freemius.com/winning-create";
  request.mockImplementation(async (input, init) => {
    if (String(input).includes("/tokens/checkout.json")) {
      if (!active) throw new Error("Recovery must hold a transaction");
      // Model a committed create between recovery's read and conditional save.
      await active
        .update(billingCheckoutAttempts)
        .set({ status: "pending", url: winner, createClaimExpiresAt: null })
        .where(eq(billingCheckoutAttempts.attemptId, attempt.attemptId));
    }
    return transport(input, init);
  });
  try {
    await expect(
      billing.startCheckout({ userId, choice }),
    ).rejects.toMatchObject({ code: "billing_checkout_pending" });
    expect(await db.select().from(billingCheckoutAttempts)).toMatchObject([
      { url: winner, status: "pending" },
    ]);
  } finally {
    vi.restoreAllMocks();
  }
});

it("preserves payment-effect order when dispute decisions share a timestamp", async () => {
  const { db, billing, userId, state, request } = await setup();
  await billing.startCheckout({ userId, choice });
  vi.setSystemTime(new Date("2026-11-20T12:00:00Z"));
  state.paid = true;
  const transport = request.getMockImplementation();
  if (!transport) throw new Error("Missing transport");
  const openEffect = {
    ...fsPayment,
    id: "41",
    type: "disputed",
    bound_payment_id: "40",
    created: "2026-11-17 12:00:00",
  };
  let effects = [openEffect];
  request.mockImplementation(async (input, init) =>
    String(input).includes("/payments.json")
      ? Response.json({
          payments: [
            { ...fsPayment, created: "2026-11-15 12:00:00" },
            ...effects,
          ],
        })
      : transport(input, init),
  );
  expect(await billing.refresh(userId)).toMatchObject({
    tier: "free",
    reason: "disputed",
  });
  effects = [...effects, { ...openEffect, id: "42", type: "won_dispute" }];
  expect(await billing.refresh(userId)).toMatchObject({ tier: "plus" });
  expect(await db.select().from(billingOrders)).toMatchObject([
    { dispute: "won", disputePaymentId: "42" },
  ]);
  effects = effects.filter((effect) => effect.id === "41");
  expect(await billing.refresh(userId)).toMatchObject({ tier: "plus" });
  await db.insert(billingWebhookInbox).values({
    provider: "freemius",
    eventId: "sandbox:99",
    userId,
    orderId: "sandbox:40",
    dispute: "open",
    eventType: "payment.dispute.created",
    occurredAt: new Date("2026-11-17T12:00:00Z"),
    disputePaymentId: "43",
  });
  expect(await billing.refresh(userId)).toMatchObject({
    tier: "free",
    reason: "disputed",
  });
  effects = [...effects, { ...openEffect, id: "44", type: "won_dispute" }];
  expect(await billing.refresh(userId)).toMatchObject({ tier: "plus" });
  expect(await db.select().from(billingOrders)).toMatchObject([
    { dispute: "won", disputePaymentId: "44" },
  ]);
});
it("attributes an old delivered link without crediting an undelivered reservation", async () => {
  const { db, billing, userId, state, request } = await setup();
  await billing.startCheckout({
    userId,
    choice: { ...choice, billingCountry: "US" },
  });
  const [original] = await db.select().from(billingCheckoutAttempts);
  if (!original) throw new Error("Missing delivered link");
  await db.update(billingCheckoutAttempts).set({ status: "expired" });
  vi.setSystemTime(new Date("2026-11-15T12:31:00Z"));
  await db.insert(billingCheckoutAttempts).values({
    userId,
    provider: "freemius",
    attemptId: randomUUID(),
    ...choice,
    billingCountry: "CA",
    status: "creating",
    createdAt: new Date(),
    createClaimExpiresAt: new Date(Date.now() + 30_000),
  });
  state.paid = true;
  const transport = request.getMockImplementation();
  if (!transport) throw new Error("Missing transport");
  request.mockImplementation(async (input, init) =>
    String(input).includes("/payments.json")
      ? Response.json({
          payments: [{ ...fsPayment, created: "2026-11-15 12:31:00" }],
        })
      : String(input).includes("/subscriptions.json")
        ? Response.json({
            subscriptions: [{ ...fsSubscription, country_code: "GB" }],
          })
        : transport(input, init),
  );
  expect(await billing.refresh(userId)).toMatchObject({ tier: "plus" });
  expect(await db.select().from(billingProviderCustomers)).toMatchObject([
    {
      snapshot: {
        billingCountry: "GB",
        billingCountryMismatch: true,
        orders: [{ attemptId: original.attemptId }],
      },
    },
  ]);
});

it.each(["create", "reuse"] as const)(
  "does not return a %s link when database commit crosses its deadline",
  async (path) => {
    const { db, billing, userId } = await setup();
    if (path === "reuse") {
      await billing.startCheckout({ userId, choice });
      vi.setSystemTime(new Date("2026-11-15T12:29:59Z"));
    }
    const transaction = db.transaction.bind(db);
    vi.spyOn(db, "transaction").mockImplementation(async (fn, options) => {
      const result = await transaction(fn, options);
      if (
        Array.isArray(result) ||
        (typeof result === "object" &&
          result !== null &&
          "kind" in result &&
          result.kind === "reuse")
      ) {
        vi.setSystemTime(new Date("2026-11-15T12:30:01Z"));
      }
      return result;
    });
    try {
      await expect(
        billing.startCheckout({ userId, choice }),
      ).rejects.toMatchObject({ code: "billing_checkout_pending" });
    } finally {
      vi.restoreAllMocks();
    }
  },
);
