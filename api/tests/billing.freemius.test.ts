import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
  users,
} from "../src/db/schema.js";
import { createFreemiusProvider } from "../src/modules/billing/freemius.js";
import type { ProviderReferences } from "../src/modules/billing/provider.js";

const handles: ReturnType<typeof createPgliteClient>[] = [];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-11-15T12:00:00Z"));
});
afterEach(async () => {
  vi.useRealTimers();
  for (const h of handles.splice(0)) await h.close();
});
const choice = { tier: "plus", interval: "month" } as const;
const refs: ProviderReferences = {
  customerId: "sandbox:10",
  subscriptionIds: ["sandbox:30"],
  checkouts: [],
};
function transport({
  sub = fsSubscription,
  license = fsLicense,
  payments = [fsPayment],
}: { sub?: unknown; license?: unknown; payments?: unknown[] } = {}) {
  return vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith("/users.json") && init?.method === "POST")
      return Response.json(
        { id: "10", email: "buyer@test.local" },
        { status: 201 },
      );
    if (url.pathname.endsWith("/tokens/checkout.json"))
      return Response.json({ token: "checkout-token" }, { status: 201 });
    if (url.pathname.endsWith("/subscriptions.json"))
      return Response.json({ subscriptions: [sub] });
    if (url.pathname.endsWith("/payments.json"))
      return Response.json({
        payments:
          url.searchParams.get("extended") === "true"
            ? payments
            : payments.map((payment) =>
                typeof payment === "object" && payment !== null
                  ? { ...payment, currency: undefined }
                  : payment,
              ),
      });
    if (url.pathname.endsWith("/licenses/20.json"))
      return license === null
        ? new Response(null, { status: 404 })
        : Response.json(license);
    if (
      url.pathname.endsWith("/subscriptions/30.json") &&
      init?.method === "DELETE"
    )
      return Response.json(fsSubscription);
    if (url.pathname.endsWith("/portal/login.json"))
      return Response.json({
        link: "https://customers.freemius.com/login?token=private",
      });
    throw new Error(`Unexpected request ${url.pathname}`);
  });
}
async function setup() {
  const handle = createPgliteClient(new PGlite());
  handles.push(handle);
  await migrate(handle.db, { migrationsFolder: "src/db/migrations" });
  const userId = randomUUID();
  await handle.db.insert(users).values({
    id: userId,
    email: "buyer@test.local",
    emailVerifiedAt: new Date(),
  });
  const attemptId = randomUUID();
  const claimExpiresAt = new Date(Date.now() + 30_000);
  await handle.db.insert(billingCheckoutAttempts).values({
    attemptId,
    userId,
    provider: "freemius",
    ...choice,
    status: "creating",
    createClaimExpiresAt: claimExpiresAt,
  });
  return { ...handle, userId, attemptId, claimExpiresAt };
}

describe("Freemius checkout", () => {
  it("persists a customer binding before returning a generated, customer-token-bound link", async () => {
    const { db, userId, attemptId, claimExpiresAt } = await setup();
    const request = transport();
    const provider = createFreemiusProvider(freemiusConfig(), db, request);
    const result = await provider.createCheckout({
      userId,
      choice,
      attemptId,
      claimExpiresAt,
    });
    expect(result).toMatchObject({ kind: "link", id: null, expiresAt: null });
    const url = new URL(result.url);
    expect(url.origin).toBe("https://checkout.freemius.com");
    expect(url.searchParams.get("user_token")).toBe("checkout-token");
    expect(url.searchParams.get("billing_cycle")).toBe("monthly");
    expect(url.searchParams.get("pricing_id")).toBe("201");
    expect(
      (await db.select().from(billingProviderCustomers))[0]?.customerId,
    ).toBe("sandbox:10");
  });
  it("never claims an existing remote customer by email after an ambiguous creation", async () => {
    const { db, userId, attemptId, claimExpiresAt } = await setup();
    const request = vi.fn<typeof fetch>(async () => {
      throw new Error("response lost");
    });
    const provider = createFreemiusProvider(freemiusConfig(), db, request);
    await expect(
      provider.createCheckout({ userId, choice, attemptId, claimExpiresAt }),
    ).rejects.toMatchObject({ code: "billing_provider_error" });
    await expect(
      provider.findCheckout(randomUUID(), null, {
        userId,
        choice,
        customerId: null,
      }),
    ).resolves.toBeNull();
    expect(request).toHaveBeenCalledTimes(1);
  });
  it("accepts the same customer binding when a late create returns again", async () => {
    const { db, userId, attemptId, claimExpiresAt } = await setup();
    const provider = createFreemiusProvider(freemiusConfig(), db, transport());
    await provider.createCheckout({
      userId,
      choice,
      attemptId,
      claimExpiresAt,
    });
    await expect(
      provider.createCheckout({ userId, choice, attemptId, claimExpiresAt }),
    ).resolves.toHaveProperty("url");
    expect(await db.select().from(billingProviderCustomers)).toMatchObject([
      { userId, customerId: "sandbox:10" },
    ]);
  });
  it("does not replace a binding when a create returns a different customer", async () => {
    const { db, userId, attemptId, claimExpiresAt } = await setup();
    const request = transport();
    await createFreemiusProvider(freemiusConfig(), db, request).createCheckout({
      userId,
      choice,
      attemptId,
      claimExpiresAt,
    });
    const other: typeof fetch = async (input, init) =>
      String(input).endsWith("/users.json")
        ? Response.json({ id: "11", email: "buyer@test.local" })
        : request(input, init);
    await expect(
      createFreemiusProvider(freemiusConfig(), db, other).createCheckout({
        userId,
        choice,
        attemptId,
        claimExpiresAt,
      }),
    ).rejects.toMatchObject({ code: "billing_identity_mismatch" });
    expect(await db.select().from(billingProviderCustomers)).toMatchObject([
      { customerId: "sandbox:10" },
    ]);
  });
  it("recovers a link from persisted identity without creating another remote customer", async () => {
    const { db, userId } = await setup();
    const request = transport();
    const provider = createFreemiusProvider(freemiusConfig(), db, request);
    const result = await provider.findCheckout(randomUUID(), null, {
      userId,
      choice,
      customerId: "sandbox:10",
    });
    expect(result?.id).toBeNull();
    expect(
      request.mock.calls.filter(([url]) => String(url).endsWith("/users.json")),
    ).toHaveLength(0);
  });
  it("rejects checkout for an unverified local email", async () => {
    const { db, userId, attemptId, claimExpiresAt } = await setup();
    await db.update(users).set({ emailVerifiedAt: null });
    const request = transport();
    await expect(
      createFreemiusProvider(freemiusConfig(), db, request).createCheckout({
        userId,
        choice,
        attemptId,
        claimExpiresAt,
      }),
    ).rejects.toMatchObject({ code: "billing_identity_mismatch" });
    expect(request).not.toHaveBeenCalled();
  });
});

describe("Freemius payment normalization", () => {
  it("joins verified payment, license and subscription ownership into a paid snapshot", async () => {
    const { db, userId } = await setup();
    const snapshot = await createFreemiusProvider(
      freemiusConfig(),
      db,
      transport(),
    ).fetchSnapshot(userId, refs);
    expect(snapshot).toMatchObject({
      kind: "subscription",
      customerId: "sandbox:10",
      subscriptionId: "sandbox:30",
      licenseId: "sandbox:20",
      choice,
      paidPeriod: {
        orderId: "sandbox:40",
        totalAmount: 900,
        refundedAmount: 0,
        start: new Date("2026-11-01Z"),
        end: new Date("2026-12-01Z"),
      },
      revoked: false,
    });
  });
  it.each(["first synchronization", "stored payment", "renewal"])(
    "records the provider amount after a catalog price change for %s",
    async (scenario) => {
      const { db, userId } = await setup();
      const snapshot = await createFreemiusProvider(
        { ...freemiusConfig(), PLUS_MONTHLY_PRICE_CENTS: 1000 },
        db,
        transport({
          payments: [
            { ...fsPayment, is_renewal: scenario === "renewal" },
            {
              ...fsPayment,
              id: "41",
              type: "refund",
              gross: 3,
              bound_payment_id: "40",
            },
          ],
        }),
      ).fetchSnapshot(userId, {
        ...refs,
        orders:
          scenario === "stored payment"
            ? [
                {
                  orderId: "sandbox:40",
                  productId: "freemius:sandbox:100:200:201:month",
                  subscriptionId: "sandbox:30",
                  start: new Date("2026-11-01Z"),
                  end: new Date("2026-12-01Z"),
                },
              ]
            : [],
      });
      expect(snapshot).toMatchObject({
        kind: "subscription",
        choice,
        paidPeriod: { totalAmount: 900, refundedAmount: 300 },
      });
    },
  );
  it.each([0, -1, 9.001])(
    "rejects an invalid original payment amount of %s",
    async (gross) => {
      const { db, userId } = await setup();
      await expect(
        createFreemiusProvider(
          freemiusConfig(),
          db,
          transport({ payments: [{ ...fsPayment, gross }] }),
        ).fetchSnapshot(userId, refs),
      ).rejects.toMatchObject({ code: "billing_provider_error" });
    },
  );
  it.each([
    ["customer", { user_id: "999" }],
    ["product", { plugin_id: "999" }],
    ["currency", { currency: "eur" }],
    ["plan", { plan_id: "999" }],
    ["pricing", { pricing_id: "999" }],
  ])("rejects a payment with mismatched %s", async (label, fields) => {
    const { db, userId } = await setup();
    await expect(
      createFreemiusProvider(
        freemiusConfig(),
        db,
        transport({ payments: [{ ...fsPayment, ...fields }] }),
      ).fetchSnapshot(userId, refs),
    ).rejects.toMatchObject({
      code:
        label === "plan" || label === "pricing"
          ? "billing_provider_error"
          : "billing_identity_mismatch",
    });
  });
  it("keeps a canceled subscription paid through license expiry", async () => {
    const { db, userId } = await setup();
    const snapshot = await createFreemiusProvider(
      freemiusConfig(),
      db,
      transport({
        sub: {
          ...fsSubscription,
          next_payment: null,
          canceled_at: "2026-11-15 00:00:00",
        },
      }),
    ).fetchSnapshot(userId, refs);
    expect(snapshot).toMatchObject({
      cancelAtPeriodEnd: true,
      revoked: false,
      paidPeriod: { end: new Date("2026-12-01Z") },
    });
  });
  it("does not count an extension before first synchronization as another paid day", async () => {
    const { db, userId } = await setup();
    const snapshot = await createFreemiusProvider(
      freemiusConfig(),
      db,
      transport({
        license: { ...fsLicense, expiration: "2026-12-02 00:00:00" },
        sub: { ...fsSubscription, next_payment: "2026-12-02 00:00:00" },
      }),
    ).fetchSnapshot(userId, refs);
    expect(snapshot).toMatchObject({
      paidPeriod: { end: new Date("2026-12-01Z") },
    });
  });
  it.each([
    ["2026-01-31 12:00:00", "2026-02-28 12:00:00"],
    ["2026-12-31 12:00:00", "2027-01-31 12:00:00"],
  ])(
    "bounds a first monthly payment at %s by the actual calendar month",
    async (created, end) => {
      const { db, userId } = await setup();
      const snapshot = await createFreemiusProvider(
        freemiusConfig(),
        db,
        transport({
          payments: [{ ...fsPayment, created }],
          license: { ...fsLicense, expiration: end },
          sub: { ...fsSubscription, next_payment: end },
        }),
      ).fetchSnapshot(userId, refs);
      expect(snapshot).toMatchObject({
        paidPeriod: { end: new Date(end.replace(" ", "T") + "Z") },
      });
    },
  );
  it("bounds a first annual payment across leap day without an unpaid extension", async () => {
    const { db, userId } = await setup();
    const snapshot = await createFreemiusProvider(
      freemiusConfig(),
      db,
      transport({
        payments: [{ ...fsPayment, gross: 90, created: "2024-02-29 12:00:00" }],
        license: { ...fsLicense, expiration: "2025-03-01 12:00:00" },
        sub: {
          ...fsSubscription,
          billing_cycle: 12,
          next_payment: "2025-03-01 12:00:00",
        },
      }),
    ).fetchSnapshot(userId, refs);
    expect(snapshot).toMatchObject({
      paidPeriod: { end: new Date("2025-02-28T12:00:00Z") },
    });
  });
  it("anchors an early renewal to the previously verified paid deadline", async () => {
    const { db, userId } = await setup();
    const snapshot = await createFreemiusProvider(
      freemiusConfig(),
      db,
      transport({
        payments: [
          fsPayment,
          {
            ...fsPayment,
            id: "41",
            created: "2026-11-30 00:00:00",
            is_renewal: true,
          },
        ],
        license: { ...fsLicense, expiration: "2027-01-01 00:00:00" },
        sub: { ...fsSubscription, next_payment: "2027-01-01 00:00:00" },
      }),
    ).fetchSnapshot(userId, {
      ...refs,
      orders: [
        {
          orderId: "sandbox:40",
          productId: "freemius:sandbox:100:200:201:month",
          subscriptionId: "sandbox:30",
          start: new Date("2026-11-01Z"),
          end: new Date("2026-12-01Z"),
        },
      ],
    });
    expect(snapshot).toMatchObject({
      paidPeriod: {
        orderId: "sandbox:41",
        start: new Date("2026-12-01Z"),
        end: new Date("2027-01-01Z"),
      },
    });
  });
  it("retains the original month-end billing anchor after February", async () => {
    const { db, userId } = await setup();
    const snapshot = await createFreemiusProvider(
      freemiusConfig(),
      db,
      transport({
        payments: [
          {
            ...fsPayment,
            id: "41",
            created: "2026-02-28 12:00:00",
            is_renewal: true,
          },
        ],
        license: { ...fsLicense, expiration: "2026-03-31 12:00:00" },
        sub: {
          ...fsSubscription,
          created: "2026-01-31 12:00:00",
          next_payment: "2026-03-31 12:00:00",
        },
      }),
    ).fetchSnapshot(userId, {
      ...refs,
      orders: [
        {
          orderId: "sandbox:40",
          productId: "freemius:sandbox:100:200:201:month",
          subscriptionId: "sandbox:30",
          start: new Date("2026-01-31T12:00:00Z"),
          end: new Date("2026-02-28T12:00:00Z"),
        },
      ],
    });
    expect(snapshot).toMatchObject({
      paidPeriod: { end: new Date("2026-03-31T12:00:00Z") },
    });
  });
  it("reconstructs intervening renewals when two payment events were missed", async () => {
    const { db, userId } = await setup();
    const snapshot = await createFreemiusProvider(
      freemiusConfig(),
      db,
      transport({
        payments: [
          fsPayment,
          {
            ...fsPayment,
            id: "41",
            created: "2026-12-01 00:00:00",
            is_renewal: true,
          },
          {
            ...fsPayment,
            id: "42",
            created: "2027-01-01 00:00:00",
            is_renewal: true,
          },
        ],
        license: { ...fsLicense, expiration: "2027-02-01 00:00:00" },
        sub: { ...fsSubscription, next_payment: "2027-02-01 00:00:00" },
      }),
    ).fetchSnapshot(userId, {
      ...refs,
      orders: [
        {
          orderId: "sandbox:40",
          productId: "freemius:sandbox:100:200:201:month",
          subscriptionId: "sandbox:30",
          start: new Date("2026-11-01Z"),
          end: new Date("2026-12-01Z"),
        },
      ],
    });
    expect(snapshot).toMatchObject({
      paidPeriod: {
        orderId: "sandbox:42",
        start: new Date("2027-01-01Z"),
        end: new Date("2027-02-01Z"),
      },
    });
  });
  it("treats a missing next payment as stopped renewal even without a cancellation timestamp", async () => {
    const { db, userId } = await setup();
    const snapshot = await createFreemiusProvider(
      freemiusConfig(),
      db,
      transport({
        sub: { ...fsSubscription, next_payment: null, canceled_at: null },
      }),
    ).fetchSnapshot(userId, refs);
    expect(snapshot).toMatchObject({ cancelAtPeriodEnd: true, revoked: false });
  });
  it("does not extend a known paid period after a manual license extension", async () => {
    const { db, userId } = await setup();
    const snapshot = await createFreemiusProvider(
      freemiusConfig(),
      db,
      transport({
        license: { ...fsLicense, expiration: "2027-12-01 00:00:00" },
        sub: { ...fsSubscription, next_payment: "2027-12-01 00:00:00" },
      }),
    ).fetchSnapshot(userId, {
      ...refs,
      orders: [
        {
          orderId: "sandbox:40",
          productId: "freemius:sandbox:100:200:201:month",
          subscriptionId: "sandbox:30",
          start: new Date("2026-11-01Z"),
          end: new Date("2026-12-01Z"),
        },
      ],
    });
    expect(snapshot).toMatchObject({
      paidPeriod: { end: new Date("2026-12-01Z") },
    });
  });
  it.each([
    [9, 900],
    [3, 300],
  ])("normalizes a refund of %s dollars", async (gross, expected) => {
    const { db, userId } = await setup();
    const snapshot = await createFreemiusProvider(
      freemiusConfig(),
      db,
      transport({
        payments: [
          fsPayment,
          {
            ...fsPayment,
            id: "41",
            type: "refund",
            gross,
            bound_payment_id: "40",
          },
        ],
      }),
    ).fetchSnapshot(userId, refs);
    expect(snapshot).toMatchObject({
      paidPeriod: { refundedAmount: expected },
    });
  });
  it.each([
    ["disputed", "open"],
    ["lost_dispute", "lost"],
    ["won_dispute", "won"],
  ])("normalizes %s evidence", async (type, dispute) => {
    const { db, userId } = await setup();
    const snapshot = await createFreemiusProvider(
      freemiusConfig(),
      db,
      transport({
        payments: [
          fsPayment,
          { ...fsPayment, id: "41", type, bound_payment_id: "40" },
        ],
      }),
    ).fetchSnapshot(userId, refs);
    expect(snapshot).toMatchObject({ paidPeriod: { dispute } });
  });
  it("retains deletion evidence when the license is no longer retrievable", async () => {
    const { db, userId } = await setup();
    const snapshot = await createFreemiusProvider(
      freemiusConfig(),
      db,
      transport({ license: null }),
    ).fetchSnapshot(userId, { ...refs, deletedLicenseIds: ["sandbox:20"] });
    expect(snapshot).toMatchObject({ revoked: true });
  });
  it("ignores production payments while synchronizing sandbox access", async () => {
    const { db, userId } = await setup();
    const snapshot = await createFreemiusProvider(
      freemiusConfig(),
      db,
      transport({ payments: [{ ...fsPayment, environment: 0 }] }),
    ).fetchSnapshot(userId, refs);
    expect(snapshot).toMatchObject({ paidPeriod: null });
  });
  it("marks only an actually failed renewal for the shared grace policy", async () => {
    const { db, userId } = await setup();
    const snapshot = await createFreemiusProvider(
      freemiusConfig(),
      db,
      transport({
        sub: { ...fsSubscription, failed_payments: 1, outstanding_balance: 9 },
      }),
    ).fetchSnapshot(userId, refs);
    expect(snapshot).toMatchObject({
      failedRenewal: true,
      cancelAtPeriodEnd: false,
    });
  });
  it("does not confuse a historical failed-payment counter with a current failed renewal", async () => {
    const { db, userId } = await setup();
    const snapshot = await createFreemiusProvider(
      freemiusConfig(),
      db,
      transport({
        sub: { ...fsSubscription, failed_payments: 1, outstanding_balance: 0 },
      }),
    ).fetchSnapshot(userId, refs);
    expect(snapshot).toMatchObject({ failedRenewal: false });
  });
  it("retains signed failed-renewal evidence even if the API omits a balance", async () => {
    const { db, userId } = await setup();
    const snapshot = await createFreemiusProvider(
      freemiusConfig(),
      db,
      transport(),
    ).fetchSnapshot(userId, {
      ...refs,
      failedRenewals: [
        { licenseId: "sandbox:20", occurredAt: new Date("2026-12-01Z") },
      ],
    });
    expect(snapshot).toMatchObject({ failedRenewal: true });
  });
  it("does not erase a newer suspension with an older dispute win", async () => {
    const { db, userId } = await setup();
    const snapshot = await createFreemiusProvider(
      freemiusConfig(),
      db,
      transport({
        payments: [
          fsPayment,
          {
            ...fsPayment,
            id: "41",
            type: "won_dispute",
            bound_payment_id: "40",
            created: "2026-11-10 00:00:00",
          },
        ],
      }),
    ).fetchSnapshot(userId, {
      ...refs,
      disputes: [
        {
          orderId: "sandbox:40",
          dispute: "open",
          occurredAt: new Date("2026-11-12Z"),
        },
      ],
    });
    expect(snapshot).toMatchObject({ paidPeriod: { dispute: "open" } });
  });
  it("allows a newer verified dispute win to resolve an older suspension", async () => {
    const { db, userId } = await setup();
    const snapshot = await createFreemiusProvider(
      freemiusConfig(),
      db,
      transport({
        payments: [
          fsPayment,
          {
            ...fsPayment,
            id: "41",
            type: "won_dispute",
            bound_payment_id: "40",
            created: "2026-11-12 00:00:00",
          },
        ],
      }),
    ).fetchSnapshot(userId, {
      ...refs,
      disputes: [
        {
          orderId: "sandbox:40",
          dispute: "open",
          occurredAt: new Date("2026-11-10Z"),
        },
      ],
    });
    expect(snapshot).toMatchObject({ paidPeriod: { dispute: "won" } });
  });
  it.each(["payments", "subscriptions"])(
    "finds paid access beyond full 50-record pages of %s",
    async (collection) => {
      const { db, userId } = await setup();
      const fallback = transport();
      const record = collection === "payments" ? fsPayment : fsSubscription;
      const history = [
        ...Array.from({ length: 100 }, (_, index) => ({
          ...record,
          id: String(1000 + index),
          environment: 0,
        })),
        record,
      ];
      const request = vi.fn<typeof fetch>(async (input, init) => {
        const url = new URL(String(input));
        if (url.pathname.endsWith(`/${collection}.json`)) {
          const count = Number(url.searchParams.get("count"));
          const offset = Number(url.searchParams.get("offset"));
          if (count < 1 || count > 50)
            return new Response(null, { status: 400 });
          return Response.json({
            [collection]: history.slice(offset, offset + count),
          });
        }
        return fallback(input, init);
      });
      const snapshot = await createFreemiusProvider(
        freemiusConfig(),
        db,
        request,
      ).fetchSnapshot(userId, refs);
      expect(snapshot).toMatchObject({
        paidPeriod: { orderId: "sandbox:40", totalAmount: 900 },
      });
      expect(
        request.mock.calls
          .map(([input]) => new URL(String(input)))
          .filter((url) => url.pathname.endsWith(`/${collection}.json`))
          .map((url) => Number(url.searchParams.get("offset"))),
      ).toEqual([0, 50, 100]);
    },
  );
  it("does not mistake a failed provider read for an empty account", async () => {
    const { db, userId } = await setup();
    await expect(
      createFreemiusProvider(
        freemiusConfig(),
        db,
        async () => new Response(null, { status: 503 }),
      ).fetchSnapshot(userId, refs),
    ).rejects.toMatchObject({ code: "billing_provider_error" });
  });
  it("maps the documented portal link response to the shared URL contract", async () => {
    const { db, userId } = await setup();
    await db
      .insert(billingProviderCustomers)
      .values({ userId, provider: "freemius", customerId: "sandbox:10" });
    const request = transport();
    const result = await createFreemiusProvider(
      { ...freemiusConfig(), FREEMIUS_PORTAL_ENABLED: true },
      db,
      request,
    ).createPortal(userId);
    expect(result).toEqual({
      url: "https://customers.freemius.com/login?token=private",
    });
    expect(request.mock.calls[0]?.[1]?.body).toBe(JSON.stringify({ id: "10" }));
  });
  it("keeps the unrestricted portal closed until its restrictions are verified", async () => {
    const { db, userId } = await setup();
    const request = transport();
    await expect(
      createFreemiusProvider(freemiusConfig(), db, request).createPortal(
        userId,
      ),
    ).rejects.toMatchObject({ code: "billing_management_unavailable" });
    expect(request).not.toHaveBeenCalled();
  });
  it("rejects a missing license instead of erasing paid state", async () => {
    const { db, userId } = await setup();
    await expect(
      createFreemiusProvider(
        freemiusConfig(),
        db,
        transport({ license: null }),
      ).fetchSnapshot(userId, refs),
    ).rejects.toMatchObject({ code: "billing_provider_error" });
  });
  it("rejects refund evidence belonging to another subscription", async () => {
    const { db, userId } = await setup();
    await expect(
      createFreemiusProvider(
        freemiusConfig(),
        db,
        transport({
          payments: [
            fsPayment,
            {
              ...fsPayment,
              id: "41",
              type: "refund",
              bound_payment_id: "40",
              subscription_id: "999",
            },
          ],
        }),
      ).fetchSnapshot(userId, refs),
    ).rejects.toMatchObject({ code: "billing_identity_mismatch" });
  });
  it("does not open a portal without a persisted customer identity", async () => {
    const { db, userId } = await setup();
    const request = transport();
    await expect(
      createFreemiusProvider(
        { ...freemiusConfig(), FREEMIUS_PORTAL_ENABLED: true },
        db,
        request,
      ).createPortal(userId),
    ).rejects.toMatchObject({ code: "billing_identity_mismatch" });
    expect(request).not.toHaveBeenCalled();
  });
  it("rejects a provider portal response pointing outside Freemius", async () => {
    const { db, userId } = await setup();
    await db
      .insert(billingProviderCustomers)
      .values({ userId, provider: "freemius", customerId: "sandbox:10" });
    await expect(
      createFreemiusProvider(
        { ...freemiusConfig(), FREEMIUS_PORTAL_ENABLED: true },
        db,
        async () => Response.json({ link: "https://example.com/steal-token" }),
      ).createPortal(userId),
    ).rejects.toMatchObject({ code: "billing_provider_error" });
  });
  it("keeps unverified plan changes closed without contacting the provider", async () => {
    const { db } = await setup();
    const request = transport();
    await expect(
      createFreemiusProvider(freemiusConfig(), db, request).scheduleChange({
        subscriptionId: "sandbox:30",
        choice,
      }),
    ).rejects.toMatchObject({ code: "billing_change_unavailable" });
    expect(request).not.toHaveBeenCalled();
  });
  it("revokes only a subscription in the configured environment", async () => {
    const { db } = await setup();
    const request = transport();
    const provider = createFreemiusProvider(freemiusConfig(), db, request);
    await provider.revokeSubscription("sandbox:30");
    expect(request.mock.calls).toMatchObject([
      [expect.stringContaining("/subscriptions/30.json"), { method: "DELETE" }],
    ]);
    request.mockClear();
    await expect(
      provider.revokeSubscription("production:30"),
    ).rejects.toMatchObject({ code: "billing_identity_mismatch" });
    expect(request).not.toHaveBeenCalled();
  });
});
