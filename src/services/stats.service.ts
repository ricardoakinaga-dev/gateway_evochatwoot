import { query } from './pg';

export class StatsService {
  static async getOverview(windowHours = 24) {
    const window = Math.min(Math.max(Math.floor(windowHours) || 24, 1), 168);
    const rawEventsSql = `
      SELECT status, COUNT(*) as count
      FROM raw_events
      WHERE received_at >= NOW() - ($1 || ' hours')::interval
      GROUP BY status
    `;
    const dlqSql = `
      SELECT COUNT(*) as total,
             MIN(created_at) as oldest
      FROM dlq_events
      WHERE status = 'deadletter'
    `;
    const [rawRes, dlqRes] = await Promise.all([query(rawEventsSql, [String(window)]), query(dlqSql)]);
    const counts: Record<string, number> = {};
    rawRes.rows.forEach((r: { status: string; count: string }) => {
      counts[r.status] = parseInt(r.count, 10);
    });
    return {
      window: `${window}h`,
      raw_events: counts,
      dlq: {
        total: parseInt(dlqRes.rows[0].total, 10),
        oldest_age_seconds: dlqRes.rows[0].oldest
          ? Math.floor((Date.now() - new Date(dlqRes.rows[0].oldest).getTime()) / 1000)
          : 0,
      },
      updated_at_utc: new Date().toISOString(),
    };
  }
}
