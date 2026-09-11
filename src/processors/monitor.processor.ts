/**
 * Instance monitor: polls provider connection state per mapped instance,
 * records transitions in instance_state_events + instance_health.
 * Skips gracefully when the provider is unreachable (no crash, no spam).
 */
import type { Job } from 'bullmq';
import { query } from '../services/pg';
import { logEvent } from '../services/logger.service';
import { listMappings } from '../services/instance-map.service';
import { getProviderRouter } from '../providers/router';
import { logger } from '../services/logger.service';

export const monitorProcessor = async (_job: Job) => {
  const mappings = listMappings();
  if (mappings.length === 0) {
    logEvent('monitor_run', 'no instances mapped; skipping', { stage: 'monitor_run' });
    return { status: 'skipped_empty_map' };
  }
  const provider = getProviderRouter().current();
  const results: Array<{ instance: string; state: string }> = [];
  for (const { instance } of mappings) {
    try {
      const st = await provider.getInstanceStatus(instance);
      const prev = await query(`SELECT last_state FROM instance_health WHERE instance=$1`, [instance]).catch(() => ({
        rows: [],
      }));
      const prevState = (prev.rows[0] as { last_state?: string } | undefined)?.last_state;
      if (prevState !== st.state) {
        await query(
          `INSERT INTO instance_state_events (instance, prev_state, new_state, reason) VALUES ($1,$2,$3,'monitor_poll')`,
          [instance, prevState ?? null, st.state],
        ).catch(() => undefined);
        logEvent('monitor_state_change', `${instance}: ${prevState ?? '?'} -> ${st.state}`, {
          stage: 'monitor_state_change',
        });
      }
      await query(
        `INSERT INTO instance_health (instance, last_state, last_state_at, last_ok_at, updated_at)
         VALUES ($1,$2,NOW(),NOW(),NOW())
         ON CONFLICT (instance) DO UPDATE SET last_state=EXCLUDED.last_state, last_state_at=NOW(), last_ok_at=NOW(), updated_at=NOW()`,
        [instance, st.state],
      ).catch(() => undefined);
      results.push({ instance, state: st.state });
    } catch (e) {
      logger.warn({ instance, err: (e as Error).message }, 'monitor poll failed');
      await query(
        `INSERT INTO instance_health (instance, last_state, last_state_at, last_error, updated_at)
         VALUES ($1,'unknown',NOW(),$2,NOW())
         ON CONFLICT (instance) DO UPDATE SET last_error=EXCLUDED.last_error, updated_at=NOW()`,
        [instance, JSON.stringify({ message: (e as Error).message }).slice(0, 1000)],
      ).catch(() => undefined);
    }
  }
  logEvent('monitor_run', `checked ${results.length} instances`, { stage: 'monitor_run' });
  return { status: 'checked', results };
};
