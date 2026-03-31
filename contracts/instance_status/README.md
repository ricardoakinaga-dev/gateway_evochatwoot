# INSTANCE_STATUS Contract

## Description
Monitors the health of the connection between EvolutionAPI and WhatsApp servers.

## Usage
- **QR Code**: When `state` is `qr`, the `qr` field contains the image data. The Gateway can relay this to a simplified UI or send an alert.
- **Deduplication**: Status events may flap. The standard practice applies dedup logic to ignore rapid repetitive updates.
