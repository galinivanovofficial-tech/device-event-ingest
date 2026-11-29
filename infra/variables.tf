variable "project_id" {
  description = "GCP project to deploy into"
  type        = string
}

variable "region" {
  description = "Region for the registry, VM and disk"
  type        = string
  default     = "europe-central2"
}

variable "zone" {
  description = "Zone for the VM and its data disk"
  type        = string
  default     = "europe-central2-a"
}

variable "image_tag" {
  description = "Image tag to run, normally the git commit SHA"
  type        = string
}

variable "machine_type" {
  description = "VM size; one small VM is enough for a single SQLite writer"
  type        = string
  default     = "e2-small"
}

variable "offline_after_seconds" {
  description = "Seconds without a new event before a device is offline"
  type        = number
  default     = 300
}

variable "alert_email" {
  description = "Email that gets the downtime alert; empty means the alert has no channel"
  type        = string
  default     = ""
}
