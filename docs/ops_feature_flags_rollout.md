# Ops Guide: Feature Flags Rollout

## Philosophy
All features are "Safe by Default" (OFF). You must explicitly enable them via Environment Variables.

## 1. Pre-Check
Before enabling any feature, ensure:
- `/health` is OK.
- `/stats` shows normal traffic.
- DLQ is managed.

## 2. Enabling a Feature

### Media Handling
1.  **Set Env**: `FEATURE_MEDIA=true`
2.  **Verify volume**: Ensure `/data/media` is writable or configured in `MEDIA_STORAGE_PATH`.
3.  **Deploy/Restart**.
4.  **Verify**: Send an image to the bot. Check logs for `worker_media_detected`.

### Receipts
1.  **Set Env**: `FEATURE_RECEIPTS=true`
2.  **Deploy/Restart**.
3.  **Verify**: Log stream should show `worker_receipt_received`.

### Instance Monitor
1.  **Set Env**: `INSTANCE_MONITOR=true`
2.  **Set Interval**: `MONITOR_INTERVAL_SECONDS=60`
3.  **Deploy/Restart**.
4.  **Verify**: Filter logs for `monitor_run`.

## 3. Rollback
If any feature causes instability (e.g., storage full, high memory):
1.  **Set Env**: `FEATURE_X=false`
2.  **Restart**.
3.  The feature stops almost immediately (pending jobs in queue may still process or fail safely).
