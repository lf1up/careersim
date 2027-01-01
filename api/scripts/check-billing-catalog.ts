/** Read-only enabled-provider catalog audit. Never prints provider bodies, IDs, or credentials. */
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

import { z } from "zod";
import {
  billingPricesSchema,
  tierEnvironmentMigrationError,
} from "../src/modules/billing/prices.js";

export const expectedProducts = [
  {
    key: "POLAR_PLUS_MONTHLY_PRODUCT_ID",
    tier: "plus",
    interval: "month",
    priceKey: "PLUS_MONTHLY_PRICE_CENTS",
  },
  {
    key: "POLAR_PLUS_YEARLY_PRODUCT_ID",
    tier: "plus",
    interval: "year",
    priceKey: "PLUS_YEARLY_PRICE_CENTS",
  },
  {
    key: "POLAR_PRO_MONTHLY_PRODUCT_ID",
    tier: "pro",
    interval: "month",
    priceKey: "PRO_MONTHLY_PRICE_CENTS",
  },
  {
    key: "POLAR_PRO_YEARLY_PRODUCT_ID",
    tier: "pro",
    interval: "year",
    priceKey: "PRO_YEARLY_PRICE_CENTS",
  },
] satisfies Array<{
  key: string;
  tier: string;
  interval: string;
  priceKey: keyof z.infer<typeof billingPricesSchema>;
}>;

type Provider = "creem" | "polar";

const ProductSchema = z.object({
  id: z.string(),
  is_archived: z.boolean(),
  is_recurring: z.boolean(),
  recurring_interval: z.string().nullable(),
  recurring_interval_count: z.number().int().nullable(),
  trial_interval: z.string().nullable().optional(),
  trial_interval_count: z.number().nullable().optional(),
  prices: z.array(
    z.object({
      is_archived: z.boolean(),
      amount_type: z.string(),
      price_amount: z.number().int().optional(),
      price_currency: z.string(),
      tax_behavior: z.string().nullable(),
      recurring_interval: z.string().nullable().optional(),
    }),
  ),
});

const CreemProductSchema = z.object({
  id: z.string(),
  status: z.string(),
  billing_type: z.string(),
  billing_period: z.string(),
  recurring_interval: z.string().nullable(),
  recurring_interval_count: z.number().int().nullable(),
  price: z.number().int(),
  currency: z.string(),
  tax_mode: z.string().nullable(),
  trial_period_days: z.number().nullable().optional(),
  trial_price: z.number().nullable().optional(),
  usage_prices: z.array(z.unknown()).default([]),
});

type Report = { ok: boolean; lines: string[] };
type FetchProduct = (id: string) => Promise<unknown>;

const freemiusId = z.string().regex(/^[1-9]\d*$/);
const freemiusPlan = z.object({
  id: freemiusId,
  plugin_id: freemiusId,
  trial_period: z.number().int().nullable(),
});
const freemiusPricing = z.object({
  pricing: z.object({
    id: freemiusId,
    plan_id: freemiusId,
    currency: z.string(),
    licenses: z.number().int().nullable(),
    monthly_price: z.number().finite().nullable(),
    annual_price: z.number().finite().nullable(),
    lifetime_price: z.number().finite().nullable(),
  }),
});

async function checkFreemiusCatalog(
  source: NodeJS.ProcessEnv,
  request: typeof fetch,
): Promise<Report> {
  const config = z
    .object({
      FREEMIUS_ENVIRONMENT: z
        .enum(["sandbox", "production"])
        .default("sandbox"),
      FREEMIUS_API_KEY: z.string().trim().min(1),
      FREEMIUS_PRODUCT_ID: freemiusId,
      FREEMIUS_PLUS_PLAN_ID: freemiusId,
      FREEMIUS_PLUS_PRICING_ID: freemiusId,
      FREEMIUS_PRO_PLAN_ID: freemiusId,
      FREEMIUS_PRO_PRICING_ID: freemiusId,
    })
    .safeParse(source);
  const prices = billingPricesSchema.safeParse(source);
  if (
    !config.success ||
    !prices.success ||
    tierEnvironmentMigrationError(source)
  )
    return {
      ok: false,
      lines: [
        "freemius/catalog: invalid configuration, prices or legacy tier settings; no requests made",
      ],
    };
  const settings = config.data;
  if (
    settings.FREEMIUS_PLUS_PLAN_ID === settings.FREEMIUS_PRO_PLAN_ID ||
    settings.FREEMIUS_PLUS_PRICING_ID === settings.FREEMIUS_PRO_PRICING_ID
  )
    return {
      ok: false,
      lines: [
        "freemius/catalog: tier plan and pricing mappings must be distinct; no requests made",
      ],
    };
  const lines: string[] = [];
  async function read(path: string): Promise<unknown> {
    const response = await request(
      `https://api.freemius.com/v1/products/${settings.FREEMIUS_PRODUCT_ID}${path}`,
      {
        method: "GET",
        headers: {
          Authorization: `Bearer ${settings.FREEMIUS_API_KEY}`,
          Accept: "application/json",
        },
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
      },
    );
    if (!response.ok) throw new Error("Provider read failed");
    return response.json();
  }
  try {
    const product = z
      .object({
        id: freemiusId,
        annual_renewals_discount: z.number().finite().nullable(),
      })
      .safeParse(await read(".json"));
    if (!product.success)
      lines.push("freemius/catalog: invalid provider product response");
    else {
      const mismatches: string[] = [];
      if (product.data.id !== settings.FREEMIUS_PRODUCT_ID)
        mismatches.push("product identity");
      // Checkout sandbox tokens select test transactions on the same catalog.
      if (
        product.data.annual_renewals_discount !== null &&
        product.data.annual_renewals_discount !== 0
      )
        mismatches.push("renewal discounts prohibited");
      if (mismatches.length)
        lines.push(`freemius/catalog: MISMATCH ${mismatches.join(", ")}`);
    }
  } catch {
    lines.push(
      "freemius/catalog: provider read failed; inspect credentials, environment and connectivity privately",
    );
  }
  const tiers = [
    {
      tier: "plus",
      planId: settings.FREEMIUS_PLUS_PLAN_ID,
      pricingId: settings.FREEMIUS_PLUS_PRICING_ID,
      month: prices.data.PLUS_MONTHLY_PRICE_CENTS,
      year: prices.data.PLUS_YEARLY_PRICE_CENTS,
    },
    {
      tier: "pro",
      planId: settings.FREEMIUS_PRO_PLAN_ID,
      pricingId: settings.FREEMIUS_PRO_PRICING_ID,
      month: prices.data.PRO_MONTHLY_PRICE_CENTS,
      year: prices.data.PRO_YEARLY_PRICE_CENTS,
    },
  ];
  for (const tier of tiers) {
    try {
      const plan = freemiusPlan.safeParse(
        await read(`/plans/${tier.planId}.json`),
      );
      const result = freemiusPricing.safeParse(
        await read(`/plans/${tier.planId}/pricing/${tier.pricingId}.json`),
      );
      if (!plan.success || !result.success) {
        lines.push(
          `freemius/${tier.tier}: invalid provider plan or pricing response`,
        );
        continue;
      }
      const pricing = result.data.pricing;
      const shared: string[] = [];
      if (
        plan.data.id !== tier.planId ||
        plan.data.plugin_id !== settings.FREEMIUS_PRODUCT_ID
      )
        shared.push("plan identity");
      if (pricing.id !== tier.pricingId || pricing.plan_id !== tier.planId)
        shared.push("pricing identity");
      if (plan.data.trial_period !== null) shared.push("trials prohibited");
      if (pricing.currency !== "usd") shared.push("currency must be USD");
      if (pricing.licenses !== 1) shared.push("quantity must be 1");
      if (pricing.lifetime_price !== null)
        shared.push("lifetime pricing prohibited");
      for (const interval of ["month", "year"] as const) {
        const amount =
          interval === "month" ? pricing.monthly_price : pricing.annual_price;
        const expected = tier[interval];
        const mismatches = [...shared];
        if (amount === null || Math.abs(amount * 100 - expected) > 0.000001)
          mismatches.push(`amount must be ${expected} cents`);
        lines.push(
          `freemius/${tier.tier}/${interval}: ${mismatches.length ? `MISMATCH ${mismatches.join(", ")}` : "OK"}`,
        );
      }
    } catch {
      lines.push(
        `freemius/${tier.tier}: provider read failed; inspect credentials, environment and connectivity privately`,
      );
    }
  }
  const ok = lines.length === 4 && lines.every((line) => line.endsWith(": OK"));
  // The documented catalog has no tax-presentation or checkout-coupon evidence.
  lines.push(
    "freemius/catalog: MANUAL tax presentation and checkout discounts not verified; required before release",
  );
  return { ok, lines };
}

/** Only allow known mismatch labels into output; provider values stay private. */
export async function checkBillingCatalog(
  source: NodeJS.ProcessEnv,
  fetchProduct: FetchProduct,
  provider: Provider,
): Promise<Report> {
  if (provider !== "creem" && provider !== "polar")
    return {
      ok: false,
      lines: ["catalog: unknown provider; no requests made"],
    };
  if (tierEnvironmentMigrationError(source))
    return {
      ok: false,
      lines: [
        "catalog: legacy tier settings must migrate to PLUS_ and PRO_ settings; no requests made",
      ],
    };
  const configuredPrices = billingPricesSchema.safeParse(source);
  if (!configuredPrices.success)
    return {
      ok: false,
      lines: [
        "catalog: prices must be positive integer USD cents; no requests made",
      ],
    };
  const lines: string[] = [];
  const products = expectedProducts.map((expected) => ({
    ...expected,
    key:
      provider === "creem"
        ? expected.key.replace("POLAR_", "CREEM_")
        : expected.key,
  }));
  const ids = products.map(({ key }) => source[key]?.trim() ?? "");
  for (const [index, expected] of products.entries()) {
    const id = ids[index];
    const validId =
      provider === "creem"
        ? /^prod_[A-Za-z0-9]+$/.test(id ?? "")
        : z.uuid().safeParse(id).success;
    if (!id || !validId) {
      lines.push(
        `${expected.tier}/${expected.interval}: missing or invalid ${expected.key}`,
      );
    }
  }
  if (new Set(ids).size !== ids.length)
    lines.push("catalog: product mappings must be distinct");
  if (lines.length) return { ok: false, lines };

  for (const [index, expected] of products.entries()) {
    const id = ids[index];
    if (!id) throw new Error("Validated product mapping missing");
    const prefix = `${expected.tier}/${expected.interval}`;
    try {
      const data = await fetchProduct(id);
      if (provider === "creem") {
        const result = CreemProductSchema.safeParse(data);
        if (!result.success) {
          lines.push(`${prefix}: invalid provider product response`);
          continue;
        }
        const product = result.data;
        const mismatches: string[] = [];
        if (product.id !== id) mismatches.push("product identity");
        if (product.status !== "active")
          mismatches.push("active product required");
        if (product.billing_type !== "recurring")
          mismatches.push("recurring product required");
        if (
          product.billing_period !== `every-${expected.interval}` ||
          product.recurring_interval !== expected.interval
        )
          mismatches.push("billing interval");
        if (product.recurring_interval_count !== 1)
          mismatches.push("interval count must be 1");
        if (product.trial_period_days != null || product.trial_price != null)
          mismatches.push("trials prohibited");
        const expectedCents = configuredPrices.data[expected.priceKey];
        if (product.price !== expectedCents)
          mismatches.push(`amount must be ${expectedCents} cents`);
        if (product.currency !== "USD") mismatches.push("currency must be USD");
        if (product.tax_mode !== "exclusive")
          mismatches.push("tax behavior must be exclusive");
        if (product.usage_prices.length)
          mismatches.push("metered prices prohibited");
        lines.push(
          `${prefix}: ${mismatches.length ? `MISMATCH ${mismatches.join(", ")}` : "OK"}`,
        );
        continue;
      }
      const result = ProductSchema.safeParse(data);
      if (!result.success) {
        lines.push(`${prefix}: invalid provider product response`);
        continue;
      }
      const product = result.data;
      const mismatches: string[] = [];
      if (product.id !== id) mismatches.push("product identity");
      if (product.is_archived) mismatches.push("archived product");
      if (!product.is_recurring) mismatches.push("recurring product required");
      if (product.recurring_interval !== expected.interval)
        mismatches.push("billing interval");
      if (product.recurring_interval_count !== 1)
        mismatches.push("interval count must be 1");
      if (
        product.trial_interval != null ||
        product.trial_interval_count != null
      )
        mismatches.push("trials prohibited");
      const prices = product.prices.filter((price) => !price.is_archived);
      if (prices.length !== 1) {
        mismatches.push("exactly one active fixed price required");
      } else {
        const price = prices[0];
        if (!price) throw new Error("Active price missing");
        if (price.amount_type !== "fixed")
          mismatches.push("fixed amount required");
        const expectedCents = configuredPrices.data[expected.priceKey];
        if (price.price_amount !== expectedCents)
          mismatches.push(`amount must be ${expectedCents} cents`);
        if (price.price_currency !== "usd")
          mismatches.push("currency must be USD");
        if (price.tax_behavior !== "exclusive")
          mismatches.push("tax behavior must be exclusive");
        if (
          price.recurring_interval != null &&
          price.recurring_interval !== expected.interval
        ) {
          mismatches.push("legacy price interval");
        }
      }
      lines.push(
        `${prefix}: ${mismatches.length ? `MISMATCH ${mismatches.join(", ")}` : "OK"}`,
      );
    } catch {
      lines.push(
        `${prefix}: provider read failed; inspect credentials, environment and connectivity privately`,
      );
    }
  }
  return { ok: lines.every((line) => line.endsWith(": OK")), lines };
}

export async function runBillingCatalogCheck(
  source: NodeJS.ProcessEnv,
  request: typeof fetch = fetch,
): Promise<Report> {
  const enabled = z
    .object({
      FREEMIUS_ENABLED: z.enum(["true", "false", "1", "0"]).default("true"),
      CREEM_ENABLED: z.enum(["true", "false", "1", "0"]).default("false"),
      POLAR_ENABLED: z.enum(["true", "false", "1", "0"]).default("false"),
    })
    .safeParse(source);
  if (!enabled.success)
    return {
      ok: false,
      lines: [
        "catalog: provider enabled flags must be true, false, 1 or 0; no requests made",
      ],
    };
  const providers: Provider[] = [];
  if (
    enabled.data.CREEM_ENABLED === "true" ||
    enabled.data.CREEM_ENABLED === "1"
  )
    providers.push("creem");
  if (
    enabled.data.POLAR_ENABLED === "true" ||
    enabled.data.POLAR_ENABLED === "1"
  )
    providers.push("polar");
  const lines: string[] = [];
  let ok = true;
  if (
    enabled.data.FREEMIUS_ENABLED === "true" ||
    enabled.data.FREEMIUS_ENABLED === "1"
  ) {
    const report = await checkFreemiusCatalog(source, request);
    ok = report.ok;
    lines.push(...report.lines);
  }
  for (const provider of providers) {
    const prefix = provider === "creem" ? "CREEM" : "POLAR";
    const credentialKey =
      provider === "creem" ? "CREEM_API_KEY" : "POLAR_ACCESS_TOKEN";
    const token = source[credentialKey]?.trim();
    const server = source[`${prefix}_ENVIRONMENT`] ?? "sandbox";
    if (!token) {
      ok = false;
      lines.push(`${provider}: ${credentialKey} is required; no requests made`);
      continue;
    }
    if (server !== "sandbox" && server !== "production") {
      ok = false;
      lines.push(
        `${provider}: ${prefix}_ENVIRONMENT must be sandbox or production; no requests made`,
      );
      continue;
    }
    const base =
      provider === "creem"
        ? server === "sandbox"
          ? "https://test-api.creem.io"
          : "https://api.creem.io"
        : server === "sandbox"
          ? "https://sandbox-api.polar.sh"
          : "https://api.polar.sh";
    const headers =
      provider === "creem"
        ? { "x-api-key": token, Accept: "application/json" }
        : {
            Authorization: `Bearer ${token}`,
            Accept: "application/json",
            "Polar-Version": "2026-10",
          };
    const report = await checkBillingCatalog(
      source,
      async (id) => {
        const response = await request(
          `${base}/v1/products/${encodeURIComponent(id)}`,
          {
            method: "GET",
            headers,
            redirect: "error",
            signal: AbortSignal.timeout(15_000),
          },
        );
        if (!response.ok) throw new Error("Provider read failed");
        return response.json();
      },
      provider,
    );
    ok = ok && report.ok;
    lines.push(...report.lines.map((line) => `${provider}/${line}`));
  }
  return { ok, lines };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
) {
  runBillingCatalogCheck(process.env)
    .then((report) => {
      process.stdout.write(`${report.lines.join("\n")}\n`);
      process.exitCode = report.ok ? 0 : 1;
    })
    .catch(() => {
      process.stderr.write(
        "catalog: validation failed; no provider data logged\n",
      );
      process.exitCode = 1;
    });
}
