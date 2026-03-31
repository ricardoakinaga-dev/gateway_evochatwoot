import { query } from './pg';

export class StatsService {
    static async getOverview(windowHours: number = 24) {
        const rawEventsSql = `
      SELECT status, COUNT(*) as count 
      FROM raw_events 
      WHERE received_at >= NOW() - interval '${windowHours} hours'
      GROUP BY status
    `;

        const dlqSql = `
      SELECT COUNT(*) as total, 
             MIN(created_at) as oldest 
      FROM dlq_events 
      WHERE status = 'deadletter'
    `;

        const [rawRes, dlqRes] = await Promise.all([
            query(rawEventsSql),
            query(dlqSql)
        ]);

        const counts: Record<string, number> = {};
        rawRes.rows.forEach(r => {
            counts[r.status] = parseInt(r.count, 10);
        });

        return {
            window: `${windowHours}h`,
            raw_events: counts,
            dlq: {
                total: parseInt(dlqRes.rows[0].total, 10),
                oldest_age_seconds: dlqRes.rows[0].oldest
                    ? Math.floor((Date.now() - new Date(dlqRes.rows[0].oldest).getTime()) / 1000)
                    : 0
            },
            updated_at_utc: new Date().toISOString()
        };
    }
}
