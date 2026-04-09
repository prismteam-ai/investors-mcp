output "onboarding_service_account_email" {
  description = "Email for the onboarding app service account."
  value       = google_service_account.onboarding_agent.email
}

output "onboarding_service_account_unique_id" {
  description = "Unique id (client id) for the onboarding app service account. Use this in Workspace domain-wide delegation."
  value       = google_service_account.onboarding_agent.unique_id
}

output "onboarding_secret_ids" {
  description = "Created Secret Manager secret ids (empty when use_secret_manager=false)."
  value       = [for secret in google_secret_manager_secret.onboarding : secret.secret_id]
}

output "onboarding_service_account_key_private_key" {
  description = "Base64-encoded private key JSON for onboarding service account when create_service_account_key=true."
  value       = var.create_service_account_key ? google_service_account_key.onboarding_agent[0].private_key : null
  sensitive   = true
}
