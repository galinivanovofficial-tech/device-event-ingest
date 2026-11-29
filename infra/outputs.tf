output "api_url" {
  description = "Base URL of the deployed service"
  value       = "http://${google_compute_address.api.address}"
}

output "image" {
  description = "Image the VM runs; push it before applying"
  value       = local.image
}
