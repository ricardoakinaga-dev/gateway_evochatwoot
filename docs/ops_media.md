# Ops Guide: Media Feature

## Overview
Downloads media from Evolution (images, audio, docs), stores locally, and attaches to Chatwoot messages.

## Configuration
- `FEATURE_MEDIA`: `true` / `false`
- `MEDIA_STORAGE_DRIVER`: `filesystem` (default)
- `MEDIA_STORAGE_PATH`: Path to save files (ensure persistence via Volume).

## Troubleshooting
- **Failed Downloads**: Check Evolution Instance connection.
- **Storage Full**: Monitor disk usage. Implementation limits file types but not storage size.
- **Chatwoot Upload Fail**: Check Chatwoot API limits (usually 10MB-40MB).
