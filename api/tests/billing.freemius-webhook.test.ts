import { createHmac, randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import Fastify from "fastify";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createPgliteClient } from "./helpers/db.js";
import {
  billingProviderCustomers,
  billingSubscriptions,
  billingWebhookInbox,
  users,
} from "../src/db/schema.js";
import { freemiusBillingWebhookRoutes } from "../src/modules/billing/webhook.route.js";
import { providerReferences } from "../src/modules/billing/sync.js";
import { fsLicense, fsPayment, freemiusSettings } from "./helpers/freemius.js";

let handle: ReturnType<typeof createPgliteClient>;
let app: ReturnType<typeof Fastify>;
let userId: string;
const syncCustomer = vi.fn(async () => {});
const secret = freemiusSettings.FREEMIUS_SECRET_KEY;
beforeEach(async () => {
  handle = createPgliteClient(new PGlite());
  await migrate(handle.db, { migrationsFolder: "src/db/migrations" });
  userId = randomUUID();
  await handle.db
    .insert(users)
    .values({ id: userId, email: "webhook@test.local" });
  await handle.db
    .insert(billingProviderCustomers)
    .values({ userId, provider: "freemius", customerId: "sandbox:10" });
  await handle.db.insert(billingSubscriptions).values({
    userId,
    provider: "freemius",
    subscriptionId: "sandbox:30",
    licenseId: "sandbox:20",
    productId: "freemius:sandbox:100:200:201:month",
    status: "active",
  });
  app = Fastify();
  syncCustomer.mockClear();
  await app.register(freemiusBillingWebhookRoutes, {
    db: handle.db,
    enabled: true,
    secret,
    productId: "100",
    environment: "sandbox",
    syncCustomer,
  });
});
afterEach(async () => {
  await app.close();
  await handle.close();
});
function event(
  type = "license.created",
  objects: object = { license: fsLicense },
  data: object = {},
) {
  return {
    id: "50",
    type,
    created: "2026-11-15 12:00:00",
    plugin_id: "100",
    objects,
    data,
  };
}
function deliver(value: unknown, valid: boolean | string = true) {
  const payload = JSON.stringify(value);
  return app.inject({
    method: "POST",
    url: "/billing/webhook/freemius",
    headers: {
      "content-type": "application/json",
      "x-signature":
        typeof valid === "string"
          ? valid
          : valid
            ? createHmac("sha256", secret).update(payload).digest("hex")
            : "bad",
    },
    payload,
  });
}
it("rejects forged raw-body signatures before persisting evidence", async () => {
  expect((await deliver(event(), false)).statusCode).toBe(403);
  expect(await handle.db.select().from(billingWebhookInbox)).toEqual([]);
});
it("rejects a correctly shaped signature made with another key", async () => {
  const signature = createHmac("sha256", "incorrect fixture key")
    .update(JSON.stringify(event()))
    .digest("hex");
  expect((await deliver(event(), signature)).statusCode).toBe(403);
  expect(await handle.db.select().from(billingWebhookInbox)).toEqual([]);
  expect(syncCustomer).not.toHaveBeenCalled();
});
it("binds events by stored customer identity and persists provider-scoped event IDs", async () => {
  expect((await deliver(event())).statusCode).toBe(200);
  expect(await handle.db.select().from(billingWebhookInbox)).toMatchObject([
    {
      provider: "freemius",
      eventId: "sandbox:50",
      customerId: "sandbox:10",
      userId,
      licenseId: "sandbox:20",
    },
  ]);
  expect(syncCustomer).toHaveBeenCalledWith(
    expect.objectContaining({ userId, provider: "freemius" }),
  );
  await deliver(event());
  expect(await handle.db.select().from(billingWebhookInbox)).toHaveLength(1);
});
it.each([
  { plugin_id: "999" },
  { objects: { license: { ...fsLicense, environment: 0 } } },
])(
  "rejects events outside the configured product or environment",
  async (fields) => {
    expect((await deliver({ ...event(), ...fields })).statusCode).toBe(400);
    expect(await handle.db.select().from(billingWebhookInbox)).toEqual([]);
  },
);
it("stores deletion evidence even when Freemius no longer includes the license object", async () => {
  expect(
    (
      await deliver(
        event("license.deleted", { license: false }, { license_id: "20" }),
      )
    ).statusCode,
  ).toBe(200);
  expect(
    (await providerReferences(handle.db, userId, "freemius")).deletedLicenseIds,
  ).toEqual(["sandbox:20"]);
  expect(syncCustomer).toHaveBeenCalledTimes(1);
});
it("keeps an event pending when its customer binding has not arrived", async () => {
  expect(
    (
      await deliver(
        event("license.created", {
          license: { ...fsLicense, id: "99", user_id: "99" },
        }),
      )
    ).statusCode,
  ).toBe(200);
  expect(
    (await handle.db.select().from(billingWebhookInbox))[0]?.userId,
  ).toBeNull();
  expect(syncCustomer).not.toHaveBeenCalled();
});
it("stores payment dispute suspension against the original payment", async () => {
  expect(
    (
      await deliver(
        event("payment.dispute.created", {
          payment: { ...fsPayment, id: "41", bound_payment_id: "40" },
        }),
      )
    ).statusCode,
  ).toBe(200);
  expect((await handle.db.select().from(billingWebhookInbox))[0]).toMatchObject(
    { orderId: "sandbox:40", dispute: "open", disputePaymentId: "41" },
  );
});
it("retains acknowledged work when authoritative synchronization fails", async () => {
  syncCustomer.mockRejectedValueOnce(new Error("provider unavailable"));
  expect((await deliver(event())).statusCode).toBe(200);
  expect(
    (await handle.db.select().from(billingWebhookInbox))[0]?.processedAt,
  ).toBeNull();
});

it.each([
  [{ ...event(), created: "invalid" }, 400],
  [event("user.updated"), 200],
  [{ ...event(), user_id: "99" }, 409],
  [
    event("license.created", { license: { ...fsLicense, plugin_id: "999" } }),
    400,
  ],
  [
    event("license.created", {
      license: { ...fsLicense, environment: undefined },
    }),
    400,
  ],
  [event("license.deleted", { license: false }), 400],
])(
  "rejects or ignores unrelated signed evidence without persisting it: %j",
  async (value, status) => {
    expect((await deliver(value)).statusCode).toBe(status);
    expect(await handle.db.select().from(billingWebhookInbox)).toEqual([]);
    expect(syncCustomer).not.toHaveBeenCalled();
  },
);
it("rejects a signed body that is not valid JSON", async () => {
  const payload = "{";
  const response = await app.inject({
    method: "POST",
    url: "/billing/webhook/freemius",
    payload,
    headers: {
      "content-type": "application/json",
      "x-signature": createHmac("sha256", secret).update(payload).digest("hex"),
    },
  });
  expect(response.statusCode).toBe(400);
  expect(await handle.db.select().from(billingWebhookInbox)).toEqual([]);
});
it("rejects a license owned by a different account from the signed customer", async () => {
  const otherId = randomUUID();
  await handle.db
    .insert(users)
    .values({ id: otherId, email: "other@test.local" });
  await handle.db.insert(billingSubscriptions).values({
    userId: otherId,
    provider: "freemius",
    subscriptionId: "sandbox:31",
    licenseId: "sandbox:21",
    productId: "freemius:sandbox:100:200:201:month",
    status: "active",
  });
  expect(
    (
      await deliver(
        event("license.created", { license: { ...fsLicense, id: "21" } }),
      )
    ).statusCode,
  ).toBe(409);
  expect(await handle.db.select().from(billingWebhookInbox)).toEqual([]);
});
it.each([
  ["payment.dispute.lost", "lost"],
  ["payment.dispute.won", "won"],
])("records %s against its original payment", async (type, dispute) => {
  expect(
    (
      await deliver(
        event(type, {
          payment: { ...fsPayment, id: "41", bound_payment_id: "40" },
        }),
      )
    ).statusCode,
  ).toBe(200);
  expect(await handle.db.select().from(billingWebhookInbox)).toMatchObject([
    { orderId: "sandbox:40", dispute },
  ]);
});
it("keeps an early subscription event without customer or license ownership pending", async () => {
  expect(
    (
      await deliver(
        event("subscription.created", {
          subscription: { id: "31", environment: 1 },
        }),
      )
    ).statusCode,
  ).toBe(200);
  expect(await handle.db.select().from(billingWebhookInbox)).toMatchObject([
    { userId: null, customerId: null, licenseId: null },
  ]);
  expect(syncCustomer).not.toHaveBeenCalled();
});
it("does not acknowledge a disabled provider", async () => {
  await app.close();
  app = Fastify();
  await app.register(freemiusBillingWebhookRoutes, {
    db: handle.db,
    enabled: false,
    secret,
    productId: "100",
    environment: "sandbox",
    syncCustomer,
  });
  expect((await deliver(event())).statusCode).toBe(503);
  expect(await handle.db.select().from(billingWebhookInbox)).toEqual([]);
});

it("fails closed when the webhook secret is not configured", async () => {
  await app.close();
  app = Fastify();
  await app.register(freemiusBillingWebhookRoutes, {
    db: handle.db,
    enabled: true,
    secret: "",
    productId: "100",
    environment: "sandbox",
    syncCustomer,
  });
  expect((await deliver(event())).statusCode).toBe(403);
  expect(await handle.db.select().from(billingWebhookInbox)).toEqual([]);
});

it("keeps production webhook identity separate from an existing sandbox binding", async () => {
  await app.close();
  app = Fastify();
  await app.register(freemiusBillingWebhookRoutes, {
    db: handle.db,
    enabled: true,
    secret,
    productId: "100",
    environment: "production",
    syncCustomer,
  });
  expect(
    (
      await deliver(
        event("license.created", { license: { ...fsLicense, environment: 0 } }),
      )
    ).statusCode,
  ).toBe(200);
  expect(await handle.db.select().from(billingWebhookInbox)).toMatchObject([
    {
      eventId: "production:50",
      customerId: "production:10",
      licenseId: "production:20",
      userId: null,
    },
  ]);
  expect(syncCustomer).not.toHaveBeenCalled();
});
