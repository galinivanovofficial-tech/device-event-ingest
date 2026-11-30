# device-event-ingest

An HTTP service that ingests events from security panels, records each event once,
and reports each device's current state: online or offline, armed state, and open sensors.

- **Core:** the three endpoints, tests that never wait in real time, Docker, and CI.
- **Extensions:** [Deploy to the cloud](#extension-1-deploy-to-the-cloud) (Terraform on GCP)
  and [Observe it](#extension-2-observe-it) (`/health`, metrics, an alarm in code, a runbook).

Node.js 24, no runtime dependencies: `node:http`, `node:sqlite` and `node:test`.
ESLint is the only dev dependency.

## Run it

Locally (Node 24+):

```bash
npm ci
DEVICE_TOKEN=dev-shared-token npm start        # http://localhost:3000
npm test                                       # 37 tests, a few seconds
npm run lint
```

With Docker:

```bash
docker compose up --build                      # token defaults to dev-shared-token
```

Configuration comes from environment variables:

| Variable | Default | Meaning |
|---|---|---|
| `DEVICE_TOKEN` | required | Shared secret every request must send in `X-Device-Token` |
| `OFFLINE_AFTER_SECONDS` | `300` | A device is offline when it has been silent longer than this |
| `PORT` | `3000` | HTTP port |
| `DB_PATH` | `data/events.db` | SQLite file (`/data/events.db` in the container, on a volume) |
| `APP_VERSION` | `dev` | Reported by `/health`; the Docker build sets it to the git SHA |

## Examples

```bash
H='X-Device-Token: dev-shared-token'

# Ingest an event: 201 the first time, 200 with the stored event on a retry
curl -i -X POST localhost:3000/devices/panel-0042/events -H "$H" -H 'Content-Type: application/json' \
  -d '{"event_id":"3f1c2b9e-1d2a-4b8e-9c3f-2a1b0c9d8e7f","type":"armed","occurred_at":"2026-09-29T14:00:00Z","payload":{"mode":"away","user_id":3}}'
# HTTP/1.1 201 Created
# {"device_id":"panel-0042","event_id":"3f1c2b9e-...","type":"armed","occurred_at":"2026-09-29T14:00:00Z","payload":{"mode":"away","user_id":3}}

# One device's state
curl localhost:3000/devices/panel-0042 -H "$H"
# {"device_id":"panel-0042","status":"online","last_seen_at":"2026-11-29T20:20:44Z","arm_state":"armed","arm_mode":"away","open_sensors":[]}

# All devices, or filtered by status
curl "localhost:3000/devices?status=offline" -H "$H"
# {"devices":[]}

# Errors share one shape
curl localhost:3000/devices -H 'X-Device-Token: nope'
# {"error":true,"message":"missing or wrong X-Device-Token"}

# Health and metrics (no token: they're for uptime checks and scrapers)
curl localhost:3000/health
# {"status":"ok","version":"dev"}
curl localhost:3000/metrics
```

`test/worked-example.test.js` replays the spec's worked example step by step.

## Design

```
HTTP request
  -> src/app.js       routing, auth, JSON in and out, errors -> status codes, request metrics
  -> src/validate.js  untrusted input -> clean object, or a 400 with a message
  -> src/service.js   business rules: dedupe, apply the event to state, online/offline
  -> src/db.js        SQLite schema
     src/clock.js     "what time is it?": real in production, fake in tests
     src/config.js    settings from the environment, checked once at startup
     src/metrics.js   counters and a latency histogram in the Prometheus text format
     src/server.js    wires it all together; graceful shutdown on SIGTERM
```

Each layer gets what it needs passed in (database, clock, config, metrics), so tests
build the real app with an in-memory database and a fake clock, and talk to it over HTTP.

**Duplicates.** `events` has the primary key `(device_id, event_id)`, and the insert is
`ON CONFLICT DO NOTHING`. If the insert changed a row, the event is new: we apply it to
the device state and return 201. If not, it's a retry: we change nothing and return 200
with the event as first stored. The insert and the state update run in one
`BEGIN IMMEDIATE` transaction, so a crash can't leave an event recorded but not applied.
The database enforces uniqueness, not a read-then-write check in code, so two
concurrent retries can't both count.

**Online and offline.** Status isn't stored; it's computed on read from `last_seen_at`
and the clock: offline when `now - last_seen_at > OFFLINE_AFTER_SECONDS`. Nothing needs
to run in the background to flip devices offline, and the threshold can change without
a data migration. `last_seen_at` is the server's receive time, not the device's
`occurred_at`, because device clocks drift. The `?status=` filter turns into a range query
on an index over `last_seen_at`.

**State.** `arm_state` and `arm_mode` live on the device row. Open sensors are rows in
`open_sensors`, so opening twice or closing an unknown sensor is a no-op.

**Errors.** Validation throws `ValidationError` (400); `HttpError` carries 401, 404 or 413;
anything else is logged and returned as a generic 500. Every error body is
`{"error": true, "message": "..."}`.

**Security.** The token is compared in constant time (`crypto.timingSafeEqual`), bodies are
capped at 16 KB, and payloads are allowlisted per event type. The container runs as a
non-root user.

## Assumptions

Things the spec left open, and what I chose:

1. A device that has never been armed or disarmed is `disarmed`, with `arm_mode: null`.
2. `GET /devices` without `?status` returns all devices; an unknown status is a 400.
3. Timestamps must be UTC with a `Z`, with optional milliseconds. Impossible dates such as
   February 30 are rejected.
4. Unknown payload fields are dropped, not rejected, so newer firmware with extra fields
   still works. Stored payloads only contain the fields we understand.
5. Validation runs before dedupe, so a retry with an invalid body gets a 400.
6. If a retry reuses an `event_id` with a different body, the first one wins and the
   response shows what was stored.
7. `event_id` must be a UUID. Device IDs are 1 to 64 letters, digits, `-` or `_`, starting
   with a letter or digit.
8. A wrong method on a known path is a 404, not a 405.
9. `GET /health` and `GET /metrics` don't need the token, unlike every other request.
   Uptime checks and metric scrapers don't have it, and neither endpoint returns device
   data. In production I'd serve `/metrics` on a separate port that isn't public.
10. Events change device state in the order they arrive, because the spec says each
    device's events arrive in the order they occurred. Without that guarantee, I'd keep the
    latest `occurred_at` for each piece of state (arm state, each sensor) and let older
    events into the history without changing state.
11. A duplicate doesn't refresh `last_seen_at`, as the spec's worked example requires. A
    panel that only resends old events goes offline, since it isn't reporting anything new.

## Extensions

I chose **Deploy to the cloud** and **Observe it**. They tell one story: the service runs
in the cloud, you can see what it's doing and which version is running, and something
wakes you when it's down. Owning code, CI/CD, infrastructure, metrics and alerts end to end
is how the assignment describes the team's work, so these felt like the most relevant
extensions to show.

### Extension 1: Deploy to the cloud

**Provider: Google Cloud.** It's the cloud I have hands-on experience with, and Workload
Identity Federation lets CI authenticate without stored keys.

**Compute: one Compute Engine VM** (Debian 12, `e2-small`) running the same Docker image as CI.
**Data store: SQLite on a separate persistent disk.** SQLite needs one process with a
local, persistent filesystem. Cloud Run would be simpler to operate, but it's stateless and
scales out, so each instance would get its own database. A separate disk survives the VM
being replaced. The startup script formats it only when `blkid` reports it blank; a disk
it can't find or read, or any other `blkid` error, stops the script instead, because a
wrong guess there would delete the database. `infra/prepare-disk.sh` holds that logic, and
`test/prepare-disk.test.js` runs it against fake system commands.

What `infra/` creates:

- Artifact Registry for images, tagged with the git SHA
- Secret Manager secret for the device token. Terraform creates only the secret; the value
  is added with `gcloud`, so it never appears in Terraform state or plan output
- A service account for the VM with three permissions: read that one secret, pull from that
  one registry, write logs
- A static IP, and a firewall rule that opens only tcp:80
- The VM, with a startup script that mounts the disk, starts the container and restarts it on reboot
- The uptime check and alert from Observe it

Terraform state is in a GCS bucket with versioning and locking. `infra/bootstrap/` creates
that bucket and the CI identity, once, with local state.

**CI** runs `terraform fmt -check`, `validate` and `plan` on every pull request. The plan
authenticates with GitHub's OIDC token through Workload Identity Federation as a read-only
service account. Only workflows from this repository can use it, and no keys are stored
anywhere. Applying is manual.

#### Deploy

You need `gcloud`, `terraform` and `docker`, and a GCP project with billing enabled.

```bash
export PROJECT=my-gcp-project REGION=europe-central2
export GOOGLE_OAUTH_ACCESS_TOKEN=$(gcloud auth print-access-token)   # Terraform uses it; expires in an hour

# 1. Once per project: state bucket and the CI identity
cd infra/bootstrap
terraform init
terraform apply -var="project_id=$PROJECT" -var="github_repo=<owner>/device-event-ingest"
#    Its output is the four GitHub repository variables the CI plan needs.

# 2. Connect to the state bucket
cd ..
terraform init -backend-config="bucket=$PROJECT-dei-tfstate"

# 3. First deploy only: create the registry and the secret, then fill them
SHA=$(git rev-parse HEAD)
terraform apply -var="project_id=$PROJECT" -var="image_tag=$SHA" \
  -target=google_artifact_registry_repository.images -target=google_secret_manager_secret.device_token
printf '%s' "$(openssl rand -hex 32)" | gcloud secrets versions add device-token --data-file=- --project=$PROJECT

# 4. Build and push the image (linux/amd64, even when building on an ARM Mac)
IMAGE=$REGION-docker.pkg.dev/$PROJECT/device-event-ingest/device-event-ingest:$SHA
gcloud auth configure-docker $REGION-docker.pkg.dev
docker build --platform linux/amd64 --build-arg GIT_SHA=$SHA -t $IMAGE ..
docker push $IMAGE

# 5. Everything else
terraform apply -var="project_id=$PROJECT" -var="image_tag=$SHA" -var="alert_email=you@example.com"
curl "$(terraform output -raw api_url)/health"
```

To ship a new version, repeat steps 4 and 5 with the new SHA. A new `image_tag` changes the
startup script, which makes Terraform replace the VM; the data disk and the IP stay.
Rolling back is the same command with an older SHA.

#### Destroy

```bash
cd infra && terraform destroy -var="project_id=$PROJECT" -var="image_tag=any"
cd bootstrap && terraform destroy -var="project_id=$PROJECT" -var="github_repo=<owner>/device-event-ingest"
```

Or delete the whole project: `gcloud projects delete $PROJECT`.

### Extension 2: Observe it

- **`GET /health`** returns `{"status":"ok","version":"<git sha>"}`, or a 503 if SQLite doesn't
  answer. The version answers "which build is actually running?". CI builds the image and
  checks that `/health` reports the commit it just built.
- **`GET /metrics`** in the Prometheus text format:
  - `device_events_total{type, result}`, where `result` is `created` or `duplicate`. Its rate is
    the **ingest rate**; duplicates over all events is the **duplicate rate**.
  - `http_request_duration_seconds`, a latency histogram per route, for p95 and p99.
  - `http_requests_total{route, status}`, for error rate and auth failures.

  Labels use the route pattern (`GET /devices/:id`), never the device ID, so the number of
  time series stays small with a million devices. A test checks this.
- **Alarm, in Terraform:** a Cloud Monitoring uptime check calls `/health` every minute from
  several regions. If more than one region fails for two minutes, an alert policy emails
  on-call with a link to the runbook. Requiring several regions and two minutes keeps one
  region's network blip, or a container restart, from paging anyone.
- **Runbook:** [`docs/RUNBOOK.md`](docs/RUNBOOK.md): what pages you, and the first three
  debugging steps.

The alarm is black-box: it checks what a device experiences from outside (DNS, firewall,
VM, container, app and database). The metrics are white-box: they explain *why*, but if
the VM is down there's nothing to scrape. You need both.

## Where the ideas come from, and where I used AI

Several design choices come from my background in nuclear physics:

- **Dedupe is the Pauli exclusion principle.** No two electrons in an atom can share the
  same set of quantum numbers; no two events can share the same `(device_id, event_id)`.
  The composite primary key enforces it, so a resent event has nowhere to go.
- **Status works like radioactive decay.** You don't store how much of a sample is left;
  you calculate it from where it started and how much time has passed. Online and offline
  are calculated the same way, from `last_seen_at` and the clock, so nothing has to run
  in the background to change them.
- **Latency is a spectrum.** A multichannel analyzer sorts detector pulses into energy
  channels; the latency histogram sorts requests into time buckets, and p95 is read from
  the cumulative counts.
- **One reference clock.** Detectors in a coincidence measurement are timed against one
  shared clock, not each against its own. `last_seen_at` uses the server's clock for the
  same reason: device clocks drift.

Other patterns come from my own projects: shared-token auth with a constant-time compare,
idempotent ingest keyed by the sender's event ID, upserted device state, and GCP with
Terraform and keyless CI through Workload Identity Federation.

I used Claude as a pair programmer to apply all of this to the spec: talking through the
design, drafting parts of the code, and reviewing my changes. I wrote and ran every
change myself, checked each step with tests and lint, and decided what went in.

## Unfinished, and what I'd do next

- **HTTPS and per-device credentials.** The VM serves plain HTTP on port 80, so the token
  travels unencrypted. Next: an HTTPS load balancer with a Google-managed certificate in
  front. Before real panels connect, I'd replace the shared token with one credential per
  device, bound to its `device_id`, so one panel can be revoked without touching the fleet.
- **Write failures.** `/health` runs `SELECT 1`, so it stays green when the disk is full
  and inserts fail. The 5xx rate on the ingest route catches that, once metrics are
  collected.
- **Metrics collection.** `/metrics` is exposed, but nothing scrapes it in the cloud yet.
  Next: the Ops Agent's Prometheus receiver, or Google Managed Prometheus, plus alerts on
  5xx rate and p95 ingest latency.
- **Continuous deployment.** Workload Identity Federation is already in place for the plan.
  Next: a separate deploy identity with write access, used only by a workflow that builds,
  pushes and applies on merge to `main`.
- **Backups.** Scheduled snapshots of the data disk.
- **Single VM.** One instance is a single point of failure, and a deploy replaces it with a
  short downtime. Fine for this scope, not for production.
- **API details:** 405 for wrong methods, structured JSON logs with a request ID, per-device
  rate limiting.

## At 10x scale

- **Database:** move from SQLite to Postgres (Cloud SQL), which allows several API instances.
  The same `(device_id, event_id)` unique key keeps dedupe correct across instances.
- **Stateless API:** run it on Cloud Run or a managed instance group behind a load balancer,
  and scale on CPU and request rate.
- **Absorb bursts:** accept events into a queue (Pub/Sub) and apply them with workers, so a
  spike or a slow database doesn't make panels time out and resend.
- **Hot table:** partition `events` by time and expire old partitions; keep device state in
  its own small table, as now.
- **Offline detection:** the indexed `last_seen_at` query stays cheap. If many clients poll
  `?status=offline`, cache it for a few seconds.
- **Per-device protection:** rate limits per device, so one misbehaving panel can't starve
  the others.
- **Paging and retention:** `GET /devices` returns every device; at this size it needs a
  cursor. Old events need a retention period that is longer than any device can replay,
  or a late retry would look like a new event.
