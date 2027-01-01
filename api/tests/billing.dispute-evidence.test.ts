import { expect, it } from "vitest";
import { compareDisputeEvidence } from "../src/modules/billing/dispute-evidence.js";
const at = new Date("2026-11-17T12:00:00Z");
it.each([
  [
    { disputeAt: at, disputePaymentId: "42" },
    { disputeAt: at, disputePaymentId: "41" },
    1,
  ],
  [
    { disputeAt: at, disputePaymentId: "41" },
    { disputeAt: at, disputePaymentId: "42" },
    -1,
  ],
  [
    { disputeAt: at, disputePaymentId: "42" },
    { disputeAt: at, disputePaymentId: "42" },
    0,
  ],
  [
    { disputeAt: at, disputePaymentId: "9007199254740993" },
    { disputeAt: at, disputePaymentId: "9007199254740992" },
    1,
  ],
  [
    { disputeAt: new Date("2026-11-18Z"), disputePaymentId: "1" },
    { disputeAt: at, disputePaymentId: "99" },
    1,
  ],
  [
    { disputeAt: at, disputePaymentId: "invalid" },
    { disputeAt: at, disputePaymentId: "42" },
    0,
  ],
  [{ disputeAt: at }, { disputeAt: at, disputePaymentId: "42" }, 0],
  [
    { disputeAt: at, disputePaymentId: "42" },
    { disputeAt: at, disputePaymentId: "invalid" },
    0,
  ],
  [{ disputeAt: at, disputePaymentId: "42" }, { disputeAt: at }, 0],
  [{}, { disputeAt: at }, 1],
  [{ disputeAt: at }, {}, -1],
  [{}, {}, 0],
] as const)(
  "orders dated decisions and keeps unknown suspensions conservative: %j",
  (candidate, current, expected) => {
    expect(compareDisputeEvidence(candidate, current)).toBe(expected);
  },
);

it("does not infer ordering from a legacy nonnumeric stored decision ID", () => {
  expect(
    compareDisputeEvidence(
      { disputeAt: at, disputePaymentId: "42" },
      { disputeAt: at, disputePaymentId: "legacy-reference" },
    ),
  ).toBe(0);
});
