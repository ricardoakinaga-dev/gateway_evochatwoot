# 08. Instance to Inbox Mapping

## 1. The Challenge
The Gateway needs to know which Chatwoot Inbox to route a message to based on which WhatsApp Instance received it.

## 2. Source of Truth

### Stage 1: Environment Variable (JSON)
For the MVP, since the number of instances is low, we will store the mapping in a JSON Environment Variable. This allows atomic updates without database migrations.

**Variable Name**: `INSTANCE_INBOX_MAP_JSON`

**Example Value**:
```json
{
  "cvgbot": 12,
  "cvg_emergency": 15,
  "cvg_reception": 2
}
```

### Stage 2: Database Table (Postgres)
Future implementation will look up from a `mappings` table.
`SELECT inbox_id FROM mappings WHERE instance_name = ?`

## 3. Resolution Logic (Pseudo-code)

```javascript
const map = JSON.parse(process.env.INSTANCE_INBOX_MAP_JSON);
const targetInboxId = map[incomingEvent.instance];

if (!targetInboxId) {
    if (process.env.DEFAULT_INBOX_ID) {
        return process.env.DEFAULT_INBOX_ID; // Fallback
    } else {
        throw new Error("ERR_INSTANCE_NOT_FOUND"); // Fatal Error
    }
}
return targetInboxId;
```

## 4. Rules
1.  **Unknown Instance**: If an instance sends a webhook but is not in the map, raise `ERR_INSTANCE_NOT_FOUND`. This is a **FATAL** error (do not retry indefinitely), but it should alert the admin to update the config.
2.  **Fallback**: Optionally, a `DEFAULT_INBOX_ID` can be set to catch misconfigured instances instead of dropping messages.
