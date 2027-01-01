import type { FastifyRequest } from "fastify";
import type { FastifyPluginAsyncZod } from "fastify-type-provider-zod";
import { z } from "zod";
import { HttpError } from "../../plugins/errors.js";

import {
  billingAccountSchema,
  billingChoiceSchema,
  checkoutChoiceSchema,
  planCatalogSchema,
  type PlanCatalog,
} from "./billing.schema.js";
import type { createBillingService } from "./billing.service.js";

interface BillingRouteOptions {
  service: ReturnType<typeof createBillingService>;
  catalog: PlanCatalog;
  freemiusReturnWebAppUrl?: string;
}
const destinationSchema = z.object({ url: z.url() });
const emptyBody = z.strictObject({}).nullish();
const billingRateLimit = (operation: string) => ({
  max: 6,
  timeWindow: "1 minute",
  keyGenerator: (request: FastifyRequest) =>
    `billing:${operation}:${request.user.sub}`,
});

export const billingRoutes: FastifyPluginAsyncZod<BillingRouteOptions> = async (
  app,
  { service, catalog, freemiusReturnWebAppUrl },
) => {
  app.get(
    "/billing/catalog",
    { schema: { tags: ["billing"], response: { 200: planCatalogSchema } } },
    async () => catalog,
  );
  app.get(
    "/billing/account",
    {
      onRequest: [app.authenticate],
      schema: { tags: ["billing"], response: { 200: billingAccountSchema } },
    },
    async (request) => service.getAccount(request.user.sub),
  );
  app.post(
    "/billing/checkout",
    {
      onRequest: [app.authenticate],
      config: { rateLimit: billingRateLimit("checkout") },
      schema: {
        tags: ["billing"],
        body: checkoutChoiceSchema,
        response: { 200: destinationSchema },
      },
    },
    async (request) =>
      service.startCheckout({ userId: request.user.sub, choice: request.body }),
  );
  if (freemiusReturnWebAppUrl) {
    app.get(
      "/billing/freemius/return",
      {
        exposeHeadRoute: false,
        schema: { hide: true },
        // The provider's signed return URL contains buyer and purchase data.
        childLoggerFactory(logger, bindings, options) {
          return logger.child(bindings, {
            ...options,
            serializers: {
              ...options.serializers,
              req: () => ({ method: "GET", url: "/billing/freemius/return" }),
            },
          });
        },
      },
      async (request, reply) => {
        const destination = new URL("/profile#billing", freemiusReturnWebAppUrl);
        reply.header("cache-control", "no-store").header("referrer-policy", "no-referrer");
        try {
          await request.jwtVerify({ onlyCookie: true });
          const rawUrl = request.raw.url ?? "";
          const queryIndex = rawUrl.indexOf("?");
          if (queryIndex < 0 || rawUrl.length - queryIndex > 4096) {
            destination.searchParams.set("billingActivation", "resume");
          } else {
            await service.activateFreemiusPurchase(request.user.sub, {
              redirectQuery: rawUrl.slice(queryIndex),
            });
          }
        } catch (failure) {
          if (failure instanceof HttpError)
            request.log.info({ code: failure.code }, "Freemius purchase activation deferred");
          destination.searchParams.set("billingActivation", "resume");
        }
        return reply.redirect(destination.href, 303);
      },
    );
    app.post(
      "/billing/freemius/activate",
      {
        onRequest: [app.authenticate],
        config: { rateLimit: billingRateLimit("freemius-activation") },
        schema: {
          tags: ["billing"],
          body: z.strictObject({ licenseKey: z.string().trim().min(1).max(256) }),
          response: { 200: billingAccountSchema },
        },
      },
      async (request) => {
        await service.activateFreemiusPurchase(request.user.sub, request.body);
        return service.getAccount(request.user.sub);
      },
    );
  }
  app.post(
    "/billing/refresh",
    {
      onRequest: [app.authenticate],
      config: { rateLimit: billingRateLimit("refresh") },
      schema: {
        tags: ["billing"],
        body: emptyBody,
        response: { 200: billingAccountSchema },
      },
    },
    async (request) => service.refresh(request.user.sub),
  );
  app.post(
    "/billing/portal",
    {
      onRequest: [app.authenticate],
      config: { rateLimit: billingRateLimit("portal") },
      schema: {
        tags: ["billing"],
        body: emptyBody,
        response: { 200: destinationSchema },
      },
    },
    async (request) => service.portal(request.user.sub),
  );
  app.post(
    "/billing/change",
    {
      onRequest: [app.authenticate],
      config: { rateLimit: billingRateLimit("change") },
      schema: {
        tags: ["billing"],
        body: billingChoiceSchema,
        response: {
          200: z.object({
            choice: billingChoiceSchema,
            effectiveAt: z.string(),
          }),
        },
      },
    },
    async (request) =>
      service.scheduleChange({
        userId: request.user.sub,
        choice: request.body,
      }),
  );
  app.get(
    "/billing/pro",
    {
      onRequest: [app.authenticate],
      schema: {
        tags: ["billing"],
        response: {
          200: z.object({ channelUrl: z.url(), instructions: z.string() }),
        },
      },
    },
    async (request) => service.proAccess(request.user.sub),
  );
};
