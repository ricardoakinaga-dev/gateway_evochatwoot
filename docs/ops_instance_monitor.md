# Ops Guide: Instance Monitor

## Overview
Runs a background job every 60s (configurable) to check health of connected instances.

## alerts
- Currently logs `monitor_run` events.
- In future, link this to an alerting webhook.

## Performance
- Monitor is a lightweight check. Should not impact message throughput.
