# One VM runs the container; SQLite lives on a separate persistent disk so it
# survives VM replacement. The device token lives in Secret Manager, never in state.

locals {
  name  = "device-event-ingest"
  image = "${var.region}-docker.pkg.dev/${var.project_id}/${google_artifact_registry_repository.images.repository_id}/${local.name}:${var.image_tag}"
}

resource "google_project_service" "apis" {
  for_each           = toset(["compute.googleapis.com", "artifactregistry.googleapis.com", "secretmanager.googleapis.com", "monitoring.googleapis.com"])
  service            = each.value
  disable_on_destroy = false
}

resource "google_artifact_registry_repository" "images" {
  repository_id = local.name
  location      = var.region
  format        = "DOCKER"
  depends_on    = [google_project_service.apis]
}

# Only the secret's container. The value is added outside Terraform:
# printf '%s' "$TOKEN" | gcloud secrets versions add device-token --data-file=-
resource "google_secret_manager_secret" "device_token" {
  secret_id = "device-token"
  replication {
    auto {}
  }
  depends_on = [google_project_service.apis]
}

resource "google_service_account" "vm" {
  account_id   = "dei-vm"
  display_name = "device-event-ingest VM"
}

resource "google_secret_manager_secret_iam_member" "vm_reads_token" {
  secret_id = google_secret_manager_secret.device_token.id
  role      = "roles/secretmanager.secretAccessor"
  member    = "serviceAccount:${google_service_account.vm.email}"
}

resource "google_artifact_registry_repository_iam_member" "vm_pulls_images" {
  location   = google_artifact_registry_repository.images.location
  repository = google_artifact_registry_repository.images.name
  role       = "roles/artifactregistry.reader"
  member     = "serviceAccount:${google_service_account.vm.email}"
}

resource "google_project_iam_member" "vm_writes_logs" {
  project = var.project_id
  role    = "roles/logging.logWriter"
  member  = "serviceAccount:${google_service_account.vm.email}"
}

resource "google_compute_disk" "data" {
  name       = "${local.name}-data"
  type       = "pd-balanced"
  size       = 10
  zone       = var.zone
  depends_on = [google_project_service.apis]
}

resource "google_compute_address" "api" {
  name       = local.name
  region     = var.region
  depends_on = [google_project_service.apis]
}

resource "google_compute_firewall" "http" {
  name          = "${local.name}-http"
  network       = "default"
  source_ranges = ["0.0.0.0/0"]
  target_tags   = [local.name]
  allow {
    protocol = "tcp"
    ports    = ["80"]
  }
  depends_on = [google_project_service.apis]
}

resource "google_compute_instance" "api" {
  name                      = local.name
  machine_type              = var.machine_type
  zone                      = var.zone
  tags                      = [local.name]
  allow_stopping_for_update = true

  boot_disk {
    initialize_params {
      image = "debian-cloud/debian-12"
    }
  }

  attached_disk {
    source      = google_compute_disk.data.id
    device_name = "data"
  }

  network_interface {
    network = "default"
    access_config {
      nat_ip = google_compute_address.api.address
    }
  }

  service_account {
    email  = google_service_account.vm.email
    scopes = ["cloud-platform"]
  }

  shielded_instance_config {
    enable_secure_boot = true
  }

  metadata_startup_script = templatefile("${path.module}/startup.sh.tftpl", {
    registry_host         = "${var.region}-docker.pkg.dev"
    image                 = local.image
    secret_id             = google_secret_manager_secret.device_token.secret_id
    offline_after_seconds = var.offline_after_seconds
    prepare_disk          = file("${path.module}/prepare-disk.sh")
  })

  depends_on = [
    google_secret_manager_secret_iam_member.vm_reads_token,
    google_artifact_registry_repository_iam_member.vm_pulls_images,
  ]
}
# Alarm: Google probes GET /health from several regions every minute.
# If more than one region fails for 2 minutes, the policy fires and emails on-call.
resource "google_monitoring_uptime_check_config" "health" {
  display_name = "${local.name} /health"
  period       = "60s"
  timeout      = "10s"
  http_check {
    path = "/health"
    port = 80
  }
  monitored_resource {
    type = "uptime_url"
    labels = {
      project_id = var.project_id
      host       = google_compute_address.api.address
    }
  }
  depends_on = [google_project_service.apis]
}

resource "google_monitoring_notification_channel" "email" {
  count        = var.alert_email == "" ? 0 : 1
  display_name = "${local.name} on-call"
  type         = "email"
  labels = {
    email_address = var.alert_email
  }
}

resource "google_monitoring_alert_policy" "down" {
  display_name = "${local.name} is down"
  combiner     = "OR"
  conditions {
    display_name = "/health failing from more than one region"
    condition_threshold {
      filter          = "metric.type=\"monitoring.googleapis.com/uptime_check/check_passed\" AND resource.type=\"uptime_url\" AND metric.label.check_id=\"${google_monitoring_uptime_check_config.health.uptime_check_id}\""
      comparison      = "COMPARISON_GT"
      threshold_value = 1
      duration        = "120s"
      aggregations {
        alignment_period     = "60s"
        per_series_aligner   = "ALIGN_NEXT_OLDER"
        cross_series_reducer = "REDUCE_COUNT_FALSE"
        group_by_fields      = ["resource.label.*"]
      }
      trigger {
        count = 1
      }
    }
  }
  notification_channels = google_monitoring_notification_channel.email[*].id
  documentation {
    content   = "Runbook: docs/RUNBOOK.md in the device-event-ingest repository."
    mime_type = "text/markdown"
  }
}
