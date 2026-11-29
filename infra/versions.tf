terraform {
  required_version = ">= 1.6"

  required_providers {
    google = {
      source  = "hashicorp/google"
      version = "~> 6.0"
    }
  }

  # State lives in a GCS bucket created by bootstrap/. Bucket name is passed at init:
  # terraform init -backend-config="bucket=<state bucket>"
  backend "gcs" {
    prefix = "device-event-ingest"
  }
}

provider "google" {
  project = var.project_id
  region  = var.region
  zone    = var.zone
}
