/**
 * Deterministic fault-injection points for crash-window tests (§30).
 *
 * Enabled ONLY via GATEWAY_FAULTS env (comma-separated point names).
 * Production MUST leave it unset — server logs a fatal-level warning on boot
 * if faults are enabled outside test env. Each point throws a distinctive
 * error, simulating a crash at that exact step; BullMQ redelivery / restart
 * behavior is then asserted by the crash-injection suite.
 */
export type FaultPoint =
  | 'outbound:after-claim'
  | 'outbound:before-send'
  | 'outbound:after-send'
  | 'outbound:before-complete'
  | 'inbound:after-chatwoot-create'
  | 'inbound:before-mapping-save'
  | 'inbound:after-desk-delivery'
  | 'media:after-store'
  | 'media:before-attach';

export function faultEnabled(name: FaultPoint): boolean {
  const raw = process.env.GATEWAY_FAULTS ?? '';
  return raw
    .split(',')
    .map((s) => s.trim())
    .includes(name);
}

/** Throws ERR_FAULT_INJECTED when the point is armed; otherwise no-op. */
export async function faultPoint(name: FaultPoint): Promise<void> {
  if (faultEnabled(name)) {
    throw new Error(`ERR_FAULT_INJECTED:${name}`);
  }
}

export function anyFaultArmed(): boolean {
  return (process.env.GATEWAY_FAULTS ?? '').trim().length > 0;
}
