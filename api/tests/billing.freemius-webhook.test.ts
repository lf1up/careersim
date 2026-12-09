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
    { orderId: "sandbox:40", dispute: "open" },
  );
});
it("retains acknowledged work when authoritative synchronization fails", async () => {
  syncCustomer.mockRejectedValueOnce(new Error("provider unavailable"));
  expect((await deliver(event())).statusCode).toBe(200);
  expect(
    (await handle.db.select().from(billingWebhookInbox))[0]?.processedAt,
  ).toBeNull();
});
