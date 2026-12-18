type DisputeEvidence = {
  disputeAt?: Date | null;
  disputePaymentId?: string | null;
};

/** Order decisions by timestamp, then the Freemius payment-effect ID. */
export function compareDisputeEvidence(
  a: DisputeEvidence,
  b: DisputeEvidence,
): number {
  const left = a.disputeAt?.getTime() ?? Infinity;
  const right = b.disputeAt?.getTime() ?? Infinity;
  if (left !== right) return left > right ? 1 : -1;
  if (
    !a.disputePaymentId ||
    !b.disputePaymentId ||
    !/^[1-9]\d*$/.test(a.disputePaymentId) ||
    !/^[1-9]\d*$/.test(b.disputePaymentId)
  )
    return 0;
  const leftId = BigInt(a.disputePaymentId);
  const rightId = BigInt(b.disputePaymentId);
  return leftId > rightId ? 1 : leftId < rightId ? -1 : 0;
}
