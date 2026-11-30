import { describe, expect, it, vi } from "vitest";
import { runBillingCatalogCheck } from "../scripts/check-billing-catalog.js";

const configured = {
  FREEMIUS_API_KEY: "private-token",
  FREEMIUS_PRODUCT_ID: "100",
  FREEMIUS_PLUS_PLAN_ID: "200",
  FREEMIUS_PLUS_PRICING_ID: "300",
  FREEMIUS_PRO_PLAN_ID: "201",
  FREEMIUS_PRO_PRICING_ID: "301",
};
const product = { id: "100", environment: 0, annual_renewals_discount: null };
function plan(id: string) {
  return { id, plugin_id: "100", trial_period: null };
}
function pricing(id: string) {
  return {
    id: id === "200" ? "300" : "301",
    plan_id: id,
    currency: "usd",
    licenses: 1,
    monthly_price: id === "200" ? 9 : 49,
    annual_price: id === "200" ? 90 : 490,
    lifetime_price: null,
  };
}
function transport(
  change: { product?: object; plan?: object; pricing?: object } = {},
) {
  return vi.fn<typeof fetch>(async (input) => {
    const path = new URL(String(input)).pathname;
    if (path === "/v1/products/100.json")
      return Response.json({ ...product, ...change.product });
    const match =
      /^\/v1\/products\/100\/plans\/(200|201)(\/pricing\/(300|301))?\.json$/.exec(
        path,
      );
    if (!match?.[1]) throw new Error("Unexpected catalog URL");
    return Response.json(
      match[2]
        ? { pricing: { ...pricing(match[1]), ...change.pricing } }
        : { ...plan(match[1]), ...change.plan },
    );
  });
}

describe("Freemius read-only catalog audit", () => {
  it("defaults to Freemius, checks shared pricing IDs for all four choices, and reports the separate manual tax check", async () => {
    const request = transport();
    const result = await runBillingCatalogCheck(configured, request);
    expect(result.ok).toBe(true);
    expect(result.lines).toEqual([
      "freemius/plus/month: OK",
      "freemius/plus/year: OK",
      "freemius/pro/month: OK",
      "freemius/pro/year: OK",
      "freemius/catalog: MANUAL tax presentation and checkout discounts not verified; required before release",
    ]);
    expect(request).toHaveBeenCalledTimes(5);
    for (const [input, options] of request.mock.calls) {
      expect(new URL(String(input)).origin).toBe("https://api.freemius.com");
      expect(options?.method).toBe("GET");
      expect(options?.redirect).toBe("error");
      expect(options?.signal).toBeInstanceOf(AbortSignal);
      expect(new Headers(options?.headers).get("Authorization")).toBe(
        "Bearer private-token",
      );
      expect(options?.body).toBeUndefined();
    }
  });
  it.each([
    { FREEMIUS_ENABLED: "invalid-private" },
    { FREEMIUS_API_KEY: "" },
    { FREEMIUS_ENVIRONMENT: "invalid-private" },
    { FREEMIUS_PRODUCT_ID: "https://private.invalid" },
    { FREEMIUS_PLUS_PLAN_ID: "../private" },
    { FREEMIUS_PLUS_PRICING_ID: "0" },
    { FREEMIUS_PRO_PLAN_ID: "200" },
    { FREEMIUS_PRO_PRICING_ID: "300" },
    { PLUS_MONTHLY_PRICE_CENTS: "0" },
    { SUPPORTER_MONTHLY_PRICE_CENTS: "private" },
  ])("rejects invalid configuration before requests: %j", async (invalid) => {
    const request = transport();
    const result = await runBillingCatalogCheck(
      { ...configured, ...invalid },
      request,
    );
    expect(result.ok).toBe(false);
    expect(result.lines.join("\n")).not.toMatch(/private|private-token/);
    expect(request).not.toHaveBeenCalled();
  });
  it.each([
    { product: { id: "999" } },
    { product: { annual_renewals_discount: 10 } },
    { product: { annual_renewals_discount: undefined } },
    { plan: { id: "999" } },
    { plan: { plugin_id: "999" } },
    { plan: { trial_period: 7 } },
    { plan: { trial_period: undefined } },
    { pricing: { id: "999" } },
    { pricing: { plan_id: "999" } },
    { pricing: { currency: "eur" } },
    { pricing: { currency: undefined } },
    { pricing: { licenses: null } },
    { pricing: { licenses: 2 } },
    { pricing: { monthly_price: 8 } },
    { pricing: { annual_price: 89 } },
    { pricing: { monthly_price: 9.001 } },
    { pricing: { annual_price: null } },
    { pricing: { lifetime_price: 1000 } },
    { pricing: { lifetime_price: undefined } },
  ])("reports unsafe or unavailable catalog facts: %j", async (change) => {
    const result = await runBillingCatalogCheck(configured, transport(change));
    expect(result.ok).toBe(false);
    expect(
      result.lines.some((line) => /MISMATCH|invalid provider/.test(line)),
    ).toBe(true);
    expect(result.lines.join("\n")).not.toMatch(/999|private-token/);
  });
  it("compares Freemius decimal amounts against configured cents", async () => {
    const result = await runBillingCatalogCheck(
      {
        ...configured,
        PLUS_MONTHLY_PRICE_CENTS: "1234",
        PLUS_YEARLY_PRICE_CENTS: "12345",
        PRO_MONTHLY_PRICE_CENTS: "1234",
        PRO_YEARLY_PRICE_CENTS: "12345",
      },
      transport({ pricing: { monthly_price: 12.34, annual_price: 123.45 } }),
    );
    expect(
      result.lines.slice(0, 4).every((line) => line.endsWith(": OK")),
    ).toBe(true);
  });
  it.each([0, 1, undefined])(
    "audits a shared catalog in either checkout mode regardless of product environment %s",
    async (environment) => {
      for (const mode of ["sandbox", "production"]) {
        const result = await runBillingCatalogCheck(
          { ...configured, FREEMIUS_ENVIRONMENT: mode },
          transport({ product: { environment } }),
        );
        expect(result.ok).toBe(true);
        expect(result.lines.slice(0, 4)).toEqual([
          "freemius/plus/month: OK",
          "freemius/plus/year: OK",
          "freemius/pro/month: OK",
          "freemius/pro/year: OK",
        ]);
      }
    },
  );
  it("uses the same API host in production checkout mode", async () => {
    const request = transport({ product: { environment: 0 } });
    const result = await runBillingCatalogCheck(
      {
        ...configured,
        FREEMIUS_ENABLED: "1",
        FREEMIUS_ENVIRONMENT: "production",
      },
      request,
    );
    expect(
      result.lines.slice(0, 4).every((line) => line.endsWith(": OK")),
    ).toBe(true);
    expect(
      request.mock.calls.every(
        ([input]) =>
          new URL(String(input)).origin === "https://api.freemius.com",
      ),
    ).toBe(true);
  });
  it("requires no credentials and makes no calls for disabled Freemius", async () => {
    const request = transport();
    expect(
      await runBillingCatalogCheck(
        {
          FREEMIUS_ENABLED: "0",
          CREEM_ENABLED: "0",
          POLAR_ENABLED: "0",
          FREEMIUS_PRODUCT_ID: "invalid-private",
        },
        request,
      ),
    ).toEqual({ ok: true, lines: [] });
    expect(request).not.toHaveBeenCalled();
  });
  it.each(["network", "status", "json"])(
    "sanitizes %s errors",
    async (failure) => {
      const result = await runBillingCatalogCheck(configured, async () => {
        if (failure === "network")
          throw new Error("private-token customer@example.com");
        return new Response("private-body", {
          status: failure === "status" ? 401 : 200,
        });
      });
      expect(result.ok).toBe(false);
      expect(result.lines.join("\n")).toContain("provider read failed");
      expect(result.lines.join("\n")).not.toMatch(
        /private-token|private-body|customer@example/,
      );
    },
  );
});
