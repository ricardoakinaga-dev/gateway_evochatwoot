/**
 * Minimal Prometheus-compatible metrics registry (no new dependency).
 * High-cardinality labels (phone, message id) are FORBIDDEN by construction:
 * label values pass through an allowlist scrubber.
 */
export type MetricLabels = Record<string, string>;

const ALLOWED_LABEL_KEYS = new Set([
  'provider',
  'instance',
  'direction',
  'type',
  'queue',
  'status',
  'outcome',
  'event_type',
  'code',
  'method',
  'route',
]);

function scrubLabels(labels: MetricLabels): MetricLabels {
  const out: MetricLabels = {};
  for (const [k, v] of Object.entries(labels)) {
    if (!ALLOWED_LABEL_KEYS.has(k)) continue;
    out[k] = String(v)
      .slice(0, 64)
      .replace(/["\\\n]/g, '_');
  }
  return out;
}

function keyOf(name: string, labels: MetricLabels): string {
  const parts = Object.entries(labels)
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([k, v]) => `${k}="${v}"`);
  return `${name}{${parts.join(',')}}`;
}

class Counter {
  private values = new Map<string, { labels: MetricLabels; value: number }>();
  constructor(
    readonly name: string,
    readonly help: string,
  ) {}
  inc(labels: MetricLabels = {}, amount = 1): void {
    const l = scrubLabels(labels);
    const k = keyOf(this.name, l);
    const cur = this.values.get(k);
    this.values.set(k, { labels: l, value: (cur?.value ?? 0) + amount });
  }
  render(): string {
    const lines = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} counter`];
    for (const [k, v] of this.values) lines.push(`${k} ${v.value}`);
    return lines.join('\n');
  }
}

class Gauge {
  private values = new Map<string, { labels: MetricLabels; value: number }>();
  constructor(
    readonly name: string,
    readonly help: string,
  ) {}
  set(labels: MetricLabels, value: number): void {
    this.values.set(keyOf(this.name, scrubLabels(labels)), { labels: scrubLabels(labels), value });
  }
  inc(labels: MetricLabels = {}, amount = 1): void {
    const l = scrubLabels(labels);
    const k = keyOf(this.name, l);
    const cur = this.values.get(k);
    this.values.set(k, { labels: l, value: (cur?.value ?? 0) + amount });
  }
  dec(labels: MetricLabels = {}, amount = 1): void {
    this.inc(labels, -amount);
  }
  render(): string {
    const lines = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} gauge`];
    for (const [k, v] of this.values) lines.push(`${k} ${v.value}`);
    return lines.join('\n');
  }
}

class Histogram {
  private sums = new Map<string, { labels: MetricLabels; sum: number; count: number }>();
  constructor(
    readonly name: string,
    readonly help: string,
  ) {}
  observe(labels: MetricLabels, seconds: number): void {
    const l = scrubLabels(labels);
    const k = keyOf(this.name, l);
    const cur = this.sums.get(k) ?? { labels: l, sum: 0, count: 0 };
    cur.sum += seconds;
    cur.count += 1;
    this.sums.set(k, cur);
  }
  render(): string {
    const lines = [`# HELP ${this.name} ${this.help}`, `# TYPE ${this.name} histogram`];
    for (const [k, v] of this.sums) {
      lines.push(`${k}_count ${v.count}`);
      lines.push(`${k}_sum ${v.sum.toFixed(3)}`);
    }
    return lines.join('\n');
  }
}

export const metrics = {
  webhooksReceived: new Counter('gateway_webhooks_received_total', 'Webhooks received by provider/route'),
  webhooksRejected: new Counter('gateway_webhooks_rejected_total', 'Webhooks rejected by reason code'),
  eventsDuplicate: new Counter('gateway_events_duplicate_total', 'Duplicate deliveries detected'),
  jobsEnqueued: new Counter('gateway_jobs_enqueued_total', 'Jobs enqueued by queue'),
  jobsProcessed: new Counter('gateway_jobs_processed_total', 'Jobs processed by queue/outcome'),
  jobsFailed: new Counter('gateway_jobs_failed_total', 'Jobs failed by queue'),
  jobsRetried: new Counter('gateway_jobs_retried_total', 'Job retries by queue'),
  dlqDepth: new Gauge('gateway_dlq_depth', 'Current dead-letter depth'),
  queueDepth: new Gauge('gateway_queue_depth', 'Queue depth by queue'),
  mediaBytes: new Counter('gateway_media_bytes_processed_total', 'Media bytes processed by direction'),
  queueLatency: new Histogram('gateway_queue_latency_seconds', 'Enqueue-to-start latency'),
  processingLatency: new Histogram('gateway_processing_latency_seconds', 'Job processing latency'),
  evolutionDuration: new Histogram('gateway_evolution_request_duration_seconds', 'Evolution request duration'),
  chatwootDuration: new Histogram('gateway_chatwoot_request_duration_seconds', 'Chatwoot request duration'),
  mediaDuration: new Histogram('gateway_media_processing_duration_seconds', 'Media processing duration'),
  unknownEvents: new Counter('gateway_unknown_events_total', 'Unknown/unsupported provider events'),
  outboundUncertain: new Counter(
    'gateway_outbound_uncertain_total',
    'Outbound intents classified uncertain (ambiguous post-send outcome, needs operator)',
  ),
  reconciled: new Counter('gateway_reconciled_total', 'Reconciler actions by action label'),
};

export function renderMetrics(): string {
  return (
    Object.values(metrics)
      .map((m) => m.render())
      .join('\n\n') + '\n'
  );
}
