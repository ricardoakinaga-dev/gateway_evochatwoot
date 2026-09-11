#!/usr/bin/env ts-node
/**
 * Maintenance CLI (§11, §55, §56, §61, §62):
 *   dlq-summary | reconcile [--fix] | retention-cleanup [--dry-run | --apply --yes]
 *   | cleanup-media-temp [dir] | verify-schema
 *
 * Safety contract: same validated config, structured logging, dry-run default
 * for anything state-changing, explicit --yes for destructive retention, no secrets.
 */
import { unlink } from 'fs/promises';
import { query, closePool } from '../services/pg';
import { cleanupTempFiles } from '../infrastructure/media-store';
import { config } from '../config';
import { currentVersion } from '../services/migration.runner';
import { decideStaleIntent, RECONCILE_DEFAULTS, type OutboundIntentStatus } from '../domain/intent';
import { logger } from '../services/logger.service';

const hasFlag = (name: string): boolean => process.argv.includes(name);

async function reconcile(fix: boolean): Promise<void> {
  // 1. Stale in-flight intents (§11).
  const stale = await query(
    `SELECT idempotency_key, status, updated_at, provider_message_id, attempts
     FROM outbound_intents
     WHERE status IN ('claimed','sending','provider_accepted')
       AND updated_at < NOW() - INTERVAL '5 minutes'
     ORDER BY updated_at LIMIT 200`,
  );
  const nowMs = Date.now();
  const actions: Array<Record<string, unknown>> = [];
  for (const row of stale.rows as unknown as Array<{
    idempotency_key: string;
    status: OutboundIntentStatus;
    updated_at: string;
    provider_message_id: string | null;
    attempts: number;
  }>) {
    const decision = decideStaleIntent({
      status: row.status,
      updatedAtMs: new Date(row.updated_at).getTime(),
      nowMs,
      providerMessageId: row.provider_message_id,
      attempts: row.attempts,
    });
    actions.push({ key: row.idempotency_key, status: row.status, ...decision });
    if (fix && decision.action !== 'leave') {
      if (decision.action === 'reset-pending') {
        await query(`UPDATE outbound_intents SET status='pending', updated_at=NOW() WHERE idempotency_key=$1`, [
          row.idempotency_key,
        ]);
      } else if (decision.action === 'mark-uncertain') {
        await query(
          `UPDATE outbound_intents SET status='uncertain', uncertain_reason=$2, updated_at=NOW() WHERE idempotency_key=$1`,
          [row.idempotency_key, `reconciler: ${decision.reason}`.slice(0, 1000)],
        );
      } else if (decision.action === 'finalize-sent') {
        await query(
          `UPDATE outbound_intents SET status='sent', updated_at=NOW() WHERE idempotency_key=$1 AND status='provider_accepted'`,
          [row.idempotency_key],
        );
      }
    }
  }
  logger.info({ stale: stale.rows.length, fixed: fix }, 'intent reconciliation scan');

  // 2. Stranded durable events: persisted but never enqueued (§55/§56 outbox recovery).
  const stranded = await query(
    `SELECT raw_event_id, event_type FROM raw_events
     WHERE status='received' AND received_at < NOW() - INTERVAL '10 minutes'
     ORDER BY received_at LIMIT 100`,
  );
  let requeued = 0;
  if (fix) {
    const { QueueService } = await import('../services/queue.service');
    const { EvolutionApiNormalizer, toLegacy } = await import('../providers/evolution-api/normalizer');
    for (const s of stranded.rows as unknown as Array<{ raw_event_id: string; event_type: string }>) {
      const full = await query(`SELECT * FROM raw_events WHERE raw_event_id=$1`, [s.raw_event_id]);
      if ((full.rowCount ?? 0) === 0) continue;
      const ev = full.rows[0] as Record<string, unknown>;
      try {
        if (s.event_type === 'WA_INBOUND' || s.event_type === 'WA_RECEIPT') {
          const canonical = EvolutionApiNormalizer.normalize(ev['payload_raw']);
          if (!canonical) {
            await query(`UPDATE raw_events SET status='ignored', updated_at=NOW() WHERE raw_event_id=$1`, [
              s.raw_event_id,
            ]);
            continue;
          }
          if (canonical.type === 'receipt') {
            await QueueService.enqueueReceipt({
              rawEventId: s.raw_event_id,
              canonical,
              correlationId: String(ev['correlation_id'] ?? ''),
            });
          } else {
            await QueueService.enqueueInbound({
              rawEventId: s.raw_event_id,
              normalized: toLegacy(canonical),
              canonical,
              correlationId: String(ev['correlation_id'] ?? ''),
              isReplay: true,
            });
          }
        } else if (s.event_type === 'CW_OUTBOUND') {
          const body = (ev['payload_raw'] ?? {}) as Record<string, unknown>;
          const conv = body['conversation'] as Record<string, unknown> | undefined;
          await QueueService.enqueueOutbound({
            rawEventId: s.raw_event_id,
            conversationId: conv?.['id'],
            messageId: body['id'],
            content: body['content'],
            inboxId: (body['inbox'] as Record<string, unknown> | undefined)?.['id'],
            accountId: (body['account'] as Record<string, unknown> | undefined)?.['id'],
            correlationId: String(ev['correlation_id'] ?? ''),
            isReplay: true,
          });
        } else {
          continue;
        }
        await query(`UPDATE raw_events SET status='enqueued', updated_at=NOW() WHERE raw_event_id=$1`, [
          s.raw_event_id,
        ]);
        requeued += 1;
      } catch (e) {
        logger.warn({ rawEventId: s.raw_event_id, err: (e as Error).message }, 'stranded re-enqueue failed');
      }
    }
  }
  console.log(
    JSON.stringify(
      {
        staleThresholdsMs: RECONCILE_DEFAULTS,
        staleIntents: actions,
        strandedReceived: (stranded.rows as unknown[]).length,
        requeued,
        dryRun: !fix,
      },
      null,
      2,
    ),
  );
}

async function retentionCleanup(apply: boolean): Promise<void> {
  // Order matters: DLQ/replay rows reference raw_events (FK) — purge them first.
  const plan: Array<{ label: string; countSql: string; countParams: unknown[]; deleteSql?: string }> = [
    {
      label: 'replay_audit',
      countSql: `SELECT COUNT(*)::int AS c FROM replay_audit WHERE created_at < NOW() - ($1 || ' days')::interval`,
      countParams: [String(config.retentionDlqDays)],
      deleteSql: `DELETE FROM replay_audit WHERE created_at < NOW() - ($1 || ' days')::interval`,
    },
    {
      label: 'dlq_events_resolved',
      countSql: `SELECT COUNT(*)::int AS c FROM dlq_events WHERE status IN ('replayed','resolved') AND created_at < NOW() - ($1 || ' days')::interval`,
      countParams: [String(config.retentionDlqDays)],
      deleteSql: `DELETE FROM dlq_events WHERE status IN ('replayed','resolved') AND created_at < NOW() - ($1 || ' days')::interval`,
    },
    {
      label: 'raw_events_unreferenced',
      countSql: `SELECT COUNT(*)::int AS c FROM raw_events r
        WHERE r.received_at < NOW() - ($1 || ' days')::interval
          AND NOT EXISTS (SELECT 1 FROM dlq_events d WHERE d.raw_event_id = r.raw_event_id)`,
      countParams: [String(config.retentionRawDays)],
      deleteSql: `DELETE FROM raw_events r
        WHERE r.received_at < NOW() - ($1 || ' days')::interval
          AND NOT EXISTS (SELECT 1 FROM dlq_events d WHERE d.raw_event_id = r.raw_event_id)`,
    },
  ];
  const report: Array<Record<string, unknown>> = [];
  for (const step of plan) {
    const counted = await query(step.countSql, step.countParams);
    const c = Number((counted.rows[0] as { c: number }).c ?? 0);
    let deleted = 0;
    if (apply && step.deleteSql && c > 0) {
      const done = await query(step.deleteSql, step.countParams);
      deleted = done.rowCount ?? 0;
    }
    report.push({ label: step.label, eligible: c, deleted });
  }
  // Media: DB rows + files on disk (only terminal attached/failed assets past retention).
  const mediaRows = await query(
    `SELECT storage_path_or_url, storage_driver FROM media_assets
     WHERE status IN ('attached','failed') AND created_at < NOW() - ($1 || ' days')::interval LIMIT 1000`,
    [String(config.retentionMediaDays)],
  );
  let filesRemoved = 0;
  const mediaList = mediaRows.rows as unknown as Array<{ storage_path_or_url: string; storage_driver: string }>;
  if (apply) {
    const { readStored } = await import('../infrastructure/media-store');
    void readStored;
    const path = await import('path');
    const root = path.resolve(config.mediaStoragePath);
    for (const m of mediaList) {
      const abs = path.resolve(root, m.storage_path_or_url ?? '');
      if (!abs.startsWith(root + path.sep) && abs !== root) continue; // traversal-safe
      try {
        await unlink(abs);
        filesRemoved += 1;
      } catch {
        /* already gone */
      }
    }
    if (mediaList.length > 0) {
      await query(
        `DELETE FROM media_assets WHERE status IN ('attached','failed') AND created_at < NOW() - ($1 || ' days')::interval`,
        [String(config.retentionMediaDays)],
      );
    }
  }
  report.push({
    label: 'media_assets',
    eligible: mediaList.length,
    filesRemoved,
    deleted: apply ? mediaList.length : 0,
  });
  logger.info({ apply }, 'retention cleanup');
  console.log(JSON.stringify({ dryRun: !apply, report }, null, 2));
}

async function main(): Promise<void> {
  const cmd = process.argv[2] ?? 'help';
  if (cmd === 'dlq-summary') {
    const res = await query(`SELECT status, COUNT(*)::int AS c FROM dlq_events GROUP BY status`);
    const depth = await query(
      `SELECT COUNT(*)::int AS total, MIN(created_at) AS oldest FROM dlq_events WHERE status='deadletter'`,
    );
    const uncertain = await query(`SELECT COUNT(*)::int AS total FROM outbound_intents WHERE status='uncertain'`);
    console.log(
      JSON.stringify(
        { byStatus: res.rows, dlq: depth.rows[0], uncertain: (uncertain.rows[0] as { total: number }).total },
        null,
        2,
      ),
    );
  } else if (cmd === 'reconcile') {
    await reconcile(hasFlag('--fix'));
  } else if (cmd === 'retention-cleanup') {
    const apply = hasFlag('--apply') && hasFlag('--yes');
    if (hasFlag('--apply') && !hasFlag('--yes')) {
      console.error('retention-cleanup --apply requires --yes (destructive). Showing dry-run instead.');
      await retentionCleanup(false);
    } else {
      await retentionCleanup(apply);
    }
  } else if (cmd === 'cleanup-media-temp') {
    const dir = process.argv[3] ?? `${config.mediaStoragePath}/tmp`;
    const { removed } = await cleanupTempFiles(dir, 24 * 3600 * 1000);
    console.log(JSON.stringify({ removed, dir }));
  } else if (cmd === 'verify-schema') {
    const version = await currentVersion();
    if (version < config.expectedSchemaVersion) {
      console.error(`SCHEMA MISMATCH: applied=${version} expected>=${config.expectedSchemaVersion}`);
      process.exitCode = 2;
    } else {
      console.log(JSON.stringify({ ok: true, version }));
    }
  } else {
    console.log(
      'usage: maintenance <dlq-summary|reconcile [--fix]|retention-cleanup [--dry-run|--apply --yes]|cleanup-media-temp [dir]|verify-schema>',
    );
    process.exitCode = 1;
  }
  await closePool();
}

main().catch(async (e) => {
  console.error('maintenance failed:', (e as Error).message);
  try {
    await closePool();
  } catch {
    /* noop */
  }
  process.exit(1);
});
