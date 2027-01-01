import { loadEnv } from "../../src/config/env.js";

export const freemiusSettings = {
  FREEMIUS_SINGLE_SUBSCRIPTION_VERIFIED: "true",
  FREEMIUS_API_KEY: "fixture-api-key",
  FREEMIUS_SECRET_KEY: "fixture-secret-key-32-characters-long",
  FREEMIUS_PUBLIC_KEY: "fixture-public-key",
  FREEMIUS_PRODUCT_ID: "100",
  FREEMIUS_PLUS_PLAN_ID: "200",
  FREEMIUS_PLUS_PRICING_ID: "201",
  FREEMIUS_PRO_PLAN_ID: "300",
  FREEMIUS_PRO_PRICING_ID: "301",
};
export function freemiusConfig() {
  return loadEnv({
    DATABASE_URL: "postgres://test",
    AGENT_API_URL: "http://test",
    JWT_SECRET: "test-secret-test-secret",
    ALTCHA_HMAC_KEY: "test-secret-test-secret",
    ...freemiusSettings,
    BILLING_ENABLED: "true",
    PRO_CHANNEL_URL: "https://example.com/pro",
  });
}
export const fsSubscription = {
  id: "30",
  user_id: "10",
  license_id: "20",
  plugin_id: "100",
  plan_id: "200",
  pricing_id: "201",
  environment: 1,
  billing_cycle: 1,
  currency: "usd",
  created: "2026-11-01 00:00:00",
  next_payment: "2026-12-01 00:00:00",
  canceled_at: null,
  failed_payments: 0,
  outstanding_balance: 0,
  trial_ends: null,
};
export const fsLicense = {
  id: "20",
  user_id: "10",
  plugin_id: "100",
  plan_id: "200",
  pricing_id: "201",
  environment: 1,
  expiration: "2026-12-01 00:00:00",
  is_cancelled: false,
  quota: 1,
};
export const fsPayment = {
  id: "40",
  user_id: "10",
  plugin_id: "100",
  license_id: "20",
  subscription_id: "30",
  plan_id: "200",
  pricing_id: "201",
  environment: 1,
  currency: "usd",
  type: "payment",
  gross: 9,
  vat: 0,
  created: "2026-11-01 00:00:00",
  bound_payment_id: null,
};
