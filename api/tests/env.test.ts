import { describe, expect, it } from "vitest";

import { loadEnv } from "../src/config/env.js";

const baseEnv = {
  DATABASE_URL: "postgres://user:pass@localhost:5432/careersim",
  AGENT_API_URL: "http://localhost:8001",
  JWT_SECRET: "test-secret-test-secret-test-secret",
  ALTCHA_HMAC_KEY: "test-altcha-hmac-key-test-altcha-hmac-key",
};

describe("loadEnv", () => {
  it("requires an explicit supported provider to use its client-IP header", () => {
    expect(loadEnv(baseEnv).CLIENT_IP_SOURCE).toBe("socket");
    expect(
      loadEnv({ ...baseEnv, CLIENT_IP_SOURCE: "digitalocean" })
        .CLIENT_IP_SOURCE,
    ).toBe("digitalocean");
    expect(() =>
      loadEnv({ ...baseEnv, CLIENT_IP_SOURCE: "x-forwarded-for" }),
    ).toThrow(/CLIENT_IP_SOURCE/);
  });
  it("accepts only explicit IP addresses and CIDRs as trusted proxies", () => {
    expect(loadEnv(baseEnv).TRUSTED_PROXIES).toEqual([]);
    expect(
      loadEnv({
        ...baseEnv,
        TRUSTED_PROXIES: " 10.20.0.0/24, 2001:db8::/64,127.0.0.1 ",
      }).TRUSTED_PROXIES,
    ).toEqual(["10.20.0.0/24", "2001:db8::/64", "127.0.0.1"]);
    for (const value of [
      "true",
      "*",
      "https://proxy.example",
      "10.0.0.0/999",
    ]) {
      expect(() => loadEnv({ ...baseEnv, TRUSTED_PROXIES: value })).toThrow(
        /TRUSTED_PROXIES/,
      );
    }
  });
  it("defaults the text message allowance to 350 per six hours and accepts overrides", () => {
    expect(loadEnv(baseEnv)).toMatchObject({
      CHAT_MESSAGES_MAX: 350,
      CHAT_MESSAGES_WINDOW: "6 hours",
    });
    expect(
      loadEnv({
        ...baseEnv,
        CHAT_MESSAGES_MAX: "25",
        CHAT_MESSAGES_WINDOW: "30 minutes",
      }),
    ).toMatchObject({
      CHAT_MESSAGES_MAX: 25,
      CHAT_MESSAGES_WINDOW: "30 minutes",
    });
    expect(() => loadEnv({ ...baseEnv, CHAT_MESSAGES_MAX: "0" })).toThrow(
      /CHAT_MESSAGES_MAX/,
    );
    expect(() => loadEnv({ ...baseEnv, CHAT_MESSAGES_WINDOW: "" })).toThrow(
      /CHAT_MESSAGES_WINDOW/,
    );
  });
  it("allows local sender domains when SMTP is disabled", () => {
    const env = loadEnv({
      ...baseEnv,
      NODE_ENV: "production",
      MAIL_FROM: "careersim.local <no-reply@careersim.local>",
    });

    expect(env.MAIL_FROM).toBe("careersim.local <no-reply@careersim.local>");
  });

  it("rejects local sender domains when production SMTP is enabled", () => {
    expect(() =>
      loadEnv({
        ...baseEnv,
        NODE_ENV: "production",
        SMTP_HOST: "smtp.resend.com",
        MAIL_FROM: "careersim.local <no-reply@careersim.local>",
      }),
    ).toThrow(/MAIL_FROM must use a verified sender domain/);
  });

  it("allows verified sender domains when production SMTP is enabled", () => {
    const env = loadEnv({
      ...baseEnv,
      NODE_ENV: "production",
      SMTP_HOST: "smtp.resend.com",
      MAIL_FROM: "CareerSIM <no-reply@careersim.com>",
    });

    expect(env.MAIL_FROM).toBe("CareerSIM <no-reply@careersim.com>");
  });

  describe("API_VERSION_PREFIX", () => {
    it('means "no prefix" when unset or empty (bare-container / cloud default)', () => {
      expect(loadEnv(baseEnv).API_VERSION_PREFIX).toBe("");
      expect(
        loadEnv({ ...baseEnv, API_VERSION_PREFIX: "" }).API_VERSION_PREFIX,
      ).toBe("");
      expect(
        loadEnv({ ...baseEnv, API_VERSION_PREFIX: "  " }).API_VERSION_PREFIX,
      ).toBe("");
    });

    it("accepts bare numbers, v-prefixed values, and stray slashes equivalently", () => {
      expect(
        loadEnv({ ...baseEnv, API_VERSION_PREFIX: "1" }).API_VERSION_PREFIX,
      ).toBe("v1");
      expect(
        loadEnv({ ...baseEnv, API_VERSION_PREFIX: "v1" }).API_VERSION_PREFIX,
      ).toBe("v1");
      expect(
        loadEnv({ ...baseEnv, API_VERSION_PREFIX: "2" }).API_VERSION_PREFIX,
      ).toBe("v2");
      expect(
        loadEnv({ ...baseEnv, API_VERSION_PREFIX: "/V3/" }).API_VERSION_PREFIX,
      ).toBe("v3");
    });

    it("rejects values that are not a single path segment", () => {
      expect(() =>
        loadEnv({ ...baseEnv, API_VERSION_PREFIX: "v1/extra" }),
      ).toThrow(/API_VERSION_PREFIX/);
    });
  });

  it("requires a positive voice checkpoint lease and defaults to sixty seconds", () => {
    expect(loadEnv(baseEnv).VOICE_ACTIVE_CALL_STALE_SECONDS).toBe(60);
    expect(() =>
      loadEnv({ ...baseEnv, VOICE_ACTIVE_CALL_STALE_SECONDS: "0" }),
    ).toThrow(/VOICE_ACTIVE_CALL_STALE_SECONDS/);
  });

  describe("VOICE_WORKER_URL", () => {
    it("is empty by default", () => {
      expect(loadEnv(baseEnv).VOICE_WORKER_URL).toBe("");
    });

    it("accepts a URL", () => {
      expect(
        loadEnv({ ...baseEnv, VOICE_WORKER_URL: "http://agent-voice:8081" })
          .VOICE_WORKER_URL,
      ).toBe("http://agent-voice:8081");
    });

    it("rejects a non-URL", () => {
      expect(() =>
        loadEnv({ ...baseEnv, VOICE_WORKER_URL: "not-a-url" }),
      ).toThrow(/VOICE_WORKER_URL/);
    });
  });
});

describe("billing configuration", () => {
  const enabled = {
    ...baseEnv,
    FREEMIUS_ENABLED: "false",
    BILLING_ENABLED: "true",
    CREEM_ENABLED: "false",
    POLAR_ENABLED: "true",
    BILLING_DEFAULT_PROVIDER: "polar",
    POLAR_ACCESS_TOKEN: "test-token",
    POLAR_WEBHOOK_SECRET: "test-webhook",
    POLAR_PLUS_MONTHLY_PRODUCT_ID: "plus-month",
    POLAR_PLUS_YEARLY_PRODUCT_ID: "plus-year",
  };
  it.each([false, true])(
    "allows zero Free inventory limits with billing enabled=%s",
    (billingEnabled) => {
      const config = loadEnv({
        ...(billingEnabled ? enabled : baseEnv),
        CUSTOM_SIMULATIONS_MAX: "0",
        CUSTOM_PERSONAS_MAX: "0",
      });
      expect(config.CUSTOM_SIMULATIONS_MAX).toBe(0);
      expect(config.CUSTOM_PERSONAS_MAX).toBe(0);
      expect(config.PLUS_CUSTOM_SIMULATIONS_MAX).toBe(250);
      expect(config.PLUS_CUSTOM_PERSONAS_MAX).toBe(250);
    },
  );
  it.each(["CUSTOM_SIMULATIONS_MAX", "CUSTOM_PERSONAS_MAX"])(
    "rejects invalid Free inventory limit %s",
    (key) => {
      for (const value of ["-1", "0.5", "2147483648"]) {
        expect(() => loadEnv({ ...baseEnv, [key]: value })).toThrow(key);
      }
    },
  );
  it("defaults billing off and publishes requested finite paid caps with parsed windows", () => {
    expect(loadEnv(baseEnv)).toMatchObject({
      BILLING_ENABLED: false,
      POLAR_ENVIRONMENT: "sandbox",
      PLUS_SESSIONS_CREATE_MAX: 100,
      PLUS_CHAT_MESSAGES_MAX: 3000,
      PLUS_CUSTOM_SIMULATIONS_MAX: 250,
      PLUS_CUSTOM_PERSONAS_MAX: 250,
      PLUS_VOICE_DAILY_MINUTES_PER_USER: 360,
      PRO_SESSIONS_CREATE_MAX: 200,
      PRO_CHAT_MESSAGES_MAX: 6000,
      PRO_CUSTOM_SIMULATIONS_MAX: 500,
      PRO_CUSTOM_PERSONAS_MAX: 500,
      PRO_VOICE_DAILY_MINUTES_PER_USER: 720,
      PLUS_MONTHLY_PRICE_CENTS: 900,
      PLUS_YEARLY_PRICE_CENTS: 9000,
      PRO_MONTHLY_PRICE_CENTS: 4900,
      PRO_YEARLY_PRICE_CENTS: 49000,
      SESSIONS_CREATE_WINDOW_MS: 21_600_000,
      CHAT_MESSAGES_WINDOW_MS: 21_600_000,
    });
  });
  it("loads configured monthly and yearly prices in USD cents", () => {
    expect(
      loadEnv({
        ...baseEnv,
        PLUS_MONTHLY_PRICE_CENTS: "1200",
        PLUS_YEARLY_PRICE_CENTS: "14400",
        PRO_MONTHLY_PRICE_CENTS: "15000",
        PRO_YEARLY_PRICE_CENTS: "150000",
      }),
    ).toMatchObject({
      PLUS_MONTHLY_PRICE_CENTS: 1200,
      PLUS_YEARLY_PRICE_CENTS: 14400,
      PRO_MONTHLY_PRICE_CENTS: 15000,
      PRO_YEARLY_PRICE_CENTS: 150000,
    });
  });
  it("loads independent Pro limit overrides", () => {
    expect(
      loadEnv({
        ...baseEnv,
        PLUS_CHAT_MESSAGES_MAX: "450",
        PRO_SESSIONS_CREATE_MAX: "210",
        PRO_CHAT_MESSAGES_MAX: "400",
        PRO_CUSTOM_SIMULATIONS_MAX: "510",
        PRO_CUSTOM_PERSONAS_MAX: "520",
        PRO_VOICE_DAILY_MINUTES_PER_USER: "1450",
      }),
    ).toMatchObject({
      PLUS_CHAT_MESSAGES_MAX: 450,
      PRO_SESSIONS_CREATE_MAX: 210,
      PRO_CHAT_MESSAGES_MAX: 400,
      PRO_CUSTOM_SIMULATIONS_MAX: 510,
      PRO_CUSTOM_PERSONAS_MAX: 520,
      PRO_VOICE_DAILY_MINUTES_PER_USER: 1450,
    });
  });
  it.each([
    "PRO_SESSIONS_CREATE_MAX",
    "PRO_CHAT_MESSAGES_MAX",
    "PRO_CUSTOM_SIMULATIONS_MAX",
    "PRO_CUSTOM_PERSONAS_MAX",
    "PRO_VOICE_DAILY_MINUTES_PER_USER",
  ])("validates Pro storage bounds and the Free floor for %s", (key) => {
    for (const value of ["0", "-1", "1.5", "2147483648", "1"]) {
      expect(() => loadEnv({ ...baseEnv, [key]: value })).toThrow(key);
    }
  });
  it("keeps Pro voice seconds within integer storage bounds", () => {
    expect(() =>
      loadEnv({
        ...baseEnv,
        PRO_VOICE_DAILY_MINUTES_PER_USER: "35791395",
      }),
    ).toThrow("PRO_VOICE_DAILY_MINUTES_PER_USER");
  });
  it.each([
    "PLUS_MONTHLY_PRICE_CENTS",
    "PLUS_YEARLY_PRICE_CENTS",
    "PRO_MONTHLY_PRICE_CENTS",
    "PRO_YEARLY_PRICE_CENTS",
  ])("rejects invalid price cents in %s", (key) => {
    for (const value of [
      "0",
      "-1",
      "1.5",
      "NaN",
      "Infinity",
      "2147483648",
      "9007199254740992",
      "",
    ])
      expect(() => loadEnv({ ...baseEnv, [key]: value })).toThrow(key);
  });
  it("accepts price cents at the supported integer boundaries", () => {
    expect(
      loadEnv({
        ...baseEnv,
        PLUS_MONTHLY_PRICE_CENTS: "1",
        PLUS_YEARLY_PRICE_CENTS: "2147483647",
        PRO_MONTHLY_PRICE_CENTS: "1",
        PRO_YEARLY_PRICE_CENTS: "2147483647",
      }),
    ).toMatchObject({
      PLUS_MONTHLY_PRICE_CENTS: 1,
      PLUS_YEARLY_PRICE_CENTS: 2147483647,
      PRO_MONTHLY_PRICE_CENTS: 1,
      PRO_YEARLY_PRICE_CENTS: 2147483647,
    });
  });
  it("requires private keys and Plus products only when enabled", () => {
    expect(() => loadEnv({ ...baseEnv, BILLING_ENABLED: "true" })).toThrow(
      /FREEMIUS_API_KEY/,
    );
    expect(loadEnv(enabled).BILLING_ENABLED).toBe(true);
  });
  it("requires Redis and quota enforcement for production billing", () => {
    expect(() => loadEnv({ ...enabled, NODE_ENV: "production" })).toThrow(
      /REDIS_URL/,
    );
    expect(() =>
      loadEnv({
        ...enabled,
        NODE_ENV: "production",
        REDIS_URL: "redis://localhost:6379",
        RATE_LIMIT_ENABLED: "false",
      }),
    ).toThrow(/RATE_LIMIT_ENABLED/);
    expect(
      loadEnv({
        ...enabled,
        NODE_ENV: "production",
        REDIS_URL: "redis://localhost:6379",
      }).BILLING_ENABLED,
    ).toBe(true);
    expect(
      loadEnv({ ...enabled, NODE_ENV: "test", RATE_LIMIT_ENABLED: "false" })
        .BILLING_ENABLED,
    ).toBe(true);
  });
  it("retains production quota requirements when new purchases are disabled but billing is configured", () => {
    const closed = {
      ...enabled,
      BILLING_ENABLED: "false",
      NODE_ENV: "production",
    };
    expect(() => loadEnv(closed)).toThrow(/REDIS_URL/);
    expect(() =>
      loadEnv({
        ...closed,
        REDIS_URL: "redis://localhost:6379",
        RATE_LIMIT_ENABLED: "false",
      }),
    ).toThrow(/RATE_LIMIT_ENABLED/);
    expect(() =>
      loadEnv({
        ...closed,
        REDIS_URL: "redis://localhost:6379",
        VOICE_DAILY_MINUTES_PER_USER: "0",
      }),
    ).toThrow(/PLUS_VOICE_DAILY_MINUTES_PER_USER/);
    expect(
      loadEnv({
        ...baseEnv,
        NODE_ENV: "production",
        VOICE_DAILY_MINUTES_PER_USER: "0",
      }).BILLING_ENABLED,
    ).toBe(false);
  });
  it("allows Pro at one enabled provider while another offers only Plus", () => {
    const mixed = {
      ...enabled,
      CREEM_ENABLED: "true",
      CREEM_API_KEY: "fixture",
      CREEM_WEBHOOK_SECRET: "fixture",
      CREEM_PLUS_MONTHLY_PRODUCT_ID: "prod_pm",
      CREEM_PLUS_YEARLY_PRODUCT_ID: "prod_py",
      CREEM_PRO_MONTHLY_PRODUCT_ID: "prod_pro_m",
      CREEM_PRO_YEARLY_PRODUCT_ID: "prod_pro_y",
      PRO_CHANNEL_URL: "https://private.example/pro",
    };
    expect(() => loadEnv(mixed)).not.toThrow();
    expect(() =>
      loadEnv({ ...mixed, CREEM_PRO_YEARLY_PRODUCT_ID: "" }),
    ).toThrow("CREEM_PRO_YEARLY_PRODUCT_ID");
    expect(() =>
      loadEnv({
        ...mixed,
        CREEM_PRO_MONTHLY_PRODUCT_ID: "",
        CREEM_PRO_YEARLY_PRODUCT_ID: "",
      }),
    ).toThrow("Pro");
  });
  it("enables configured Pro billing without a separate launch flag", () => {
    const pro = {
      ...enabled,
      PRO_CHANNEL_URL: "https://private.example/channel",
      POLAR_PRO_MONTHLY_PRODUCT_ID: "pro-month",
      POLAR_PRO_YEARLY_PRODUCT_ID: "pro-year",
    };
    expect(loadEnv(pro)).not.toHaveProperty("PRO_CHECKOUT_ENABLED");
    for (const key of [
      "PRO_CHANNEL_URL",
      "POLAR_PRO_MONTHLY_PRODUCT_ID",
      "POLAR_PRO_YEARLY_PRODUCT_ID",
    ] as const) {
      expect(() => loadEnv({ ...pro, [key]: "" })).toThrow(key);
    }
  });
  it("rejects duplicate products, unsafe paid integers, lower paid caps and unlimited Free voice with billing enabled", () => {
    expect(() =>
      loadEnv({ ...enabled, POLAR_PLUS_YEARLY_PRODUCT_ID: "plus-month" }),
    ).toThrow(/unique/);
    for (const value of ["0", "-1", "1.5", "9007199254740992"])
      expect(() =>
        loadEnv({ ...baseEnv, PLUS_CHAT_MESSAGES_MAX: value }),
      ).toThrow(/PLUS_CHAT_MESSAGES_MAX/);
    expect(() => loadEnv({ ...baseEnv, SESSIONS_CREATE_MAX: "101" })).toThrow(
      /PLUS_SESSIONS_CREATE_MAX/,
    );
    expect(() =>
      loadEnv({ ...enabled, VOICE_DAILY_MINUTES_PER_USER: "0" }),
    ).toThrow(/PLUS_VOICE_DAILY_MINUTES_PER_USER/);
  });
  it("rejects ambiguous durations and accepts explicit non-default windows", () => {
    for (const value of [
      "1 month",
      "6 monkeys",
      "tomorrow",
      "0",
      "-1 hour",
      "",
    ])
      expect(() =>
        loadEnv({ ...baseEnv, CHAT_MESSAGES_WINDOW: value }),
      ).toThrow(/CHAT_MESSAGES_WINDOW/);
    expect(
      loadEnv({
        ...baseEnv,
        SESSIONS_CREATE_WINDOW: "90 minutes",
        CHAT_MESSAGES_WINDOW: "1800000",
      }),
    ).toMatchObject({
      SESSIONS_CREATE_WINDOW_MS: 5_400_000,
      CHAT_MESSAGES_WINDOW_MS: 1_800_000,
    });
  });
});

describe("tier environment migration", () => {
  it.each([
    "SUPPORTER_CHAT_MESSAGES_MAX",
    "SUPPORTER_MONTHLY_PRICE_CENTS",
    "POLAR_SUPPORTER_MONTHLY_PRODUCT_ID",
    "SUPPORTER_CHANNEL_URL",
  ])(
    "rejects legacy %s rather than silently applying old PRO values to the new Pro tier",
    (key) => {
      expect(() =>
        loadEnv({
          ...baseEnv,
          PRO_MONTHLY_PRICE_CENTS: "900",
          [key]: "private-value",
        }),
      ).toThrow(/PLUS_/);
      try {
        loadEnv({ ...baseEnv, [key]: "private-value" });
      } catch (error) {
        expect(String(error)).not.toContain("private-value");
      }
    },
  );
});
