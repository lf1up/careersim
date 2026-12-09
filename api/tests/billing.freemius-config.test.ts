import { describe, expect, it } from "vitest";
import { freemiusSettings } from "./helpers/freemius.js";
import { loadEnv } from "../src/config/env.js";
import { selectBillingProvider } from "../src/modules/billing/routing.js";
import {
  buildPlanCatalog,
  choiceForProduct,
  productForChoice,
} from "../src/modules/billing/catalog.js";

const base = {
  DATABASE_URL: "postgres://test",
  AGENT_API_URL: "http://test",
  JWT_SECRET: "test-secret-test-secret",
  ALTCHA_HMAC_KEY: "test-secret-test-secret",
};

describe("Freemius configuration", () => {
  it("routes fresh installs to Freemius while purchases and legacy providers remain disabled", () => {
    const config = loadEnv(base);
    expect(selectBillingProvider(config)).toBe("freemius");
    expect(config.BILLING_ENABLED).toBe(false);
    expect(config.CREEM_ENABLED).toBe(false);
    expect(config.POLAR_ENABLED).toBe(false);
    expect(config.FREEMIUS_SINGLE_SUBSCRIPTION_VERIFIED).toBe(false);
  });
  it("accepts two plans with shared monthly and annual pricing IDs", () => {
    const config = loadEnv({
      ...base,
      ...freemiusSettings,
      BILLING_ENABLED: "true",
      PRO_CHANNEL_URL: "https://example.com/pro",
    });
    const monthly = productForChoice(config, {
      tier: "plus",
      interval: "month",
    });
    const annual = productForChoice(config, { tier: "plus", interval: "year" });
    expect(monthly).toBe("freemius:sandbox:100:200:201:month");
    expect(annual).toBe("freemius:sandbox:100:200:201:year");
    expect(choiceForProduct(config, annual)).toEqual({
      tier: "plus",
      interval: "year",
    });
    expect(
      buildPlanCatalog(config).plans.find((p) => p.tier === "pro")
        ?.availability,
    ).toBe("available");
  });
  it("does not recognize a sandbox selection in production", () => {
    const config = loadEnv({
      ...base,
      ...freemiusSettings,
      FREEMIUS_ENVIRONMENT: "production",
    });
    expect(
      choiceForProduct(config, "freemius:sandbox:100:200:201:month"),
    ).toBeNull();
  });
  it("keeps explicit Creem and Polar routing usable without Freemius credentials", () => {
    const config = loadEnv({
      ...base,
      FREEMIUS_ENABLED: "false",
      CREEM_ENABLED: "true",
      POLAR_ENABLED: "true",
      BILLING_DEFAULT_PROVIDER: "creem",
      BILLING_COUNTRY_PROVIDERS: "US=polar",
    });
    expect(selectBillingProvider(config, "GE")).toBe("creem");
    expect(selectBillingProvider(config, "US")).toBe("polar");
  });
  it.each([
    "FREEMIUS_API_KEY",
    "FREEMIUS_SECRET_KEY",
    "FREEMIUS_PUBLIC_KEY",
    "FREEMIUS_PRODUCT_ID",
    "FREEMIUS_PLUS_PLAN_ID",
    "FREEMIUS_PLUS_PRICING_ID",
  ])("rejects live purchase admission without %s", (key) => {
    expect(() =>
      loadEnv({
        ...base,
        ...freemiusSettings,
        [key]: "",
        BILLING_ENABLED: "true",
        PRO_CHANNEL_URL: "https://example.com/pro",
      }),
    ).toThrow();
  });
  it("rejects ambiguous tier mappings and incomplete Pro settings", () => {
    expect(() =>
      loadEnv({ ...base, ...freemiusSettings, FREEMIUS_PRO_PLAN_ID: "200" }),
    ).toThrow();
    expect(() =>
      loadEnv({ ...base, ...freemiusSettings, FREEMIUS_PRO_PRICING_ID: "" }),
    ).toThrow();
  });
});
