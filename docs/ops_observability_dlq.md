# Ops Guide: Observability, DLQ & Replay

## Health & Status

### Check System Health
```bash
curl https://gateway.cvg.vet/health
# Expected: 200 OK {"status":"ok", "postgres":{...}, "redis":{...}}
```

### Check Readiness (Webhooks)
```bash
curl https://gateway.cvg.vet/ready
# Expected: 200 OK {"ready": true}
```

### View Stats (Overview)
```bash
curl "https://gateway.cvg.vet/stats?window=24"
# Returns counts of processed, failed, and queued messages in last 24h.
```

## Dead Letter Queue (DLQ) Management

### List Failed Items
```bash
curl "https://gateway.cvg.vet/dlq?limit=20"
```
Response includes `dlq_id`, error reason, and payload excerpt.

### Replay an Item
If you fixed the issue (e.g. mapped the instance correctly), you can replay the failure.

```bash
curl -X POST https://gateway.cvg.vet/dlq/replay \
  -H "Content-Type: application/json" \
  -d '{
    "id": "UUID_OF_DLQ_ITEM",
    "mode": "requeue",
    "note": "Fixed instance mapping"
  }'
```

## Logs in EasyPanel
1. Go to **cvg-gateway-worker** or **cvg-gateway-api**.
2. Click **Logs**.
3. Search for `stage` keywords like `worker_dlq_written` or `status: failed`.
4. Copy the `correlation_id` to trace the full request.
