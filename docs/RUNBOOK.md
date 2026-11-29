# Runbook: device-event-ingest

## What pages you

**"device-event-ingest is down"**: the Cloud Monitoring uptime check on `GET /health`
failed from more than one region for 2 minutes (defined in `infra/main.tf`).

`/health` returns 200 only when the process is up and SQLite answers a query.
A 503 means the process is up but the database is not.

While it's down, panels can't deliver events. They retry, and the API dedupes by
`event_id`, so retried events are safe once it's back. Devices will show `offline`
in `GET /devices` after 5 minutes even if they are fine.

## First three debugging steps

**1. Is it the service, or the path to it?**

```bash
curl -i http://<api_url>/health
```

- Times out: the VM, the firewall or the container is down. Go to step 2.
- `503`: the process runs but the database doesn't answer. Go to step 3.
- `200`: it recovered, or the problem was between the probes and the VM. Check
  that `version` is the commit you expect to be running.

**2. Is the VM up, and is the container running?**

```bash
gcloud compute instances describe device-event-ingest --zone europe-central2-a --format='value(status)'
gcloud compute ssh device-event-ingest --zone europe-central2-a -- 'sudo docker ps -a; sudo docker logs --tail 100 api'
```

- VM not `RUNNING`: start it. The startup script mounts the disk and starts the container.
- Container restarting: read the last log lines. `DEVICE_TOKEN is required` means the
  secret has no version; a crash on start usually means a config or image problem.
  Roll back by applying the previous image tag:
  `terraform apply -var="image_tag=<previous sha>"`.

**3. Is the data disk healthy?**

```bash
gcloud compute ssh device-event-ingest --zone europe-central2-a -- 'df -h /mnt/data; ls -l /mnt/data; sudo journalctl -u google-startup-scripts --since -1h | tail -50'
```

- Disk full: SQLite can't write. Grow the disk (`size` in `infra/main.tf`) and apply.
- Not mounted, or wrong owner: the startup script logs show why. Owner must be uid 1000
  (the `node` user in the container).

SSH needs a firewall rule for tcp:22 (for example from Google's IAP range
`35.235.240.0/20` with `--tunnel-through-iap`). It is not open by default.

## Metrics worth watching

From `GET /metrics` (Prometheus text format):

| Question | Query |
|---|---|
| Ingest rate | `sum(rate(device_events_total[5m]))` |
| Duplicate rate | `sum(rate(device_events_total{result="duplicate"}[5m])) / sum(rate(device_events_total[5m]))` |
| p95 ingest latency | `histogram_quantile(0.95, sum by (le) (rate(http_request_duration_seconds_bucket{route="POST /devices/:id/events"}[5m])))` |
| Error rate | `sum(rate(http_requests_total{status=~"5.."}[5m]))` |
| Auth failures | `sum(rate(http_requests_total{status="401"}[5m]))` |

A sudden rise in duplicates usually means panels aren't getting our responses
(network or latency), so they resend. A rise in 401s means a token rollout went wrong.
