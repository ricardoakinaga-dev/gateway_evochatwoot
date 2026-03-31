import { Job } from 'bullmq';
import { query } from '../services/pg';
import { config } from '../config';
import { logEvent } from '../services/logger.service';

export const monitorProcessor = async (job: Job) => {
    const logCtx = { stage: 'monitor_run' };

    // In real implementation:
    // 1. Fetch list of instances from DB or Config
    // 2. For each instance, call Evolution API /instance/connectionState/{instance} make sure NOT to block.
    // 3. Compare with DB state.
    // 4. If changed, insert into instance_state_events and instance_health.

    // MVP Stub
    logEvent('monitor_run', 'Monitor check completed (stub)', logCtx);
    return { status: 'checked' };
};
