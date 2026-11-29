# One VM runs the container; SQLite lives on a separate persistent disk so it
# survives VM replacement. The device token lives in Secret Manager, never in state.

locals {
  name  = "device-event-ingest"
  image = "${var.region}-docker.pkg.dev/${var.project_id}/${google_artifact_registry_repository.images.repository_id}/${local.name}:${var.image_tag}"
}

resource "google_project_service" "apis" {
  for_each           = toset(["compute.googleapis.com", "artifactregistry.googleapis.com", "secretmanager.googleapis.com"])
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
