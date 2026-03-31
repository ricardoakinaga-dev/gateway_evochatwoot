import { config } from '../config';

export class FeatureFlagService {

    static isMediaEnabled(instance: string): boolean {
        // Simple global flag for now. Can implement canary/instance-specific logic here later.
        return config.featureMedia;
    }

    static isReceiptsEnabled(instance: string): boolean {
        return config.featureReceipts;
    }

    static isMonitorEnabled(): boolean {
        return config.instanceMonitor;
    }

    // Example Canary Logic (Future)
    /*
    static isCanary(messageId: string, percent: number): boolean {
       const hash = crypto.createHash('sha256').update(messageId).digest('hex');
       const val = parseInt(hash.substring(0, 4), 16); // 0-65535
       return val < (65535 * (percent / 100));
    }
    */
}
