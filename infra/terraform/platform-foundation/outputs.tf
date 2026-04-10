output "terraform_deployer_service_account_email" {
  description = "Email for Terraform deployer service account."
  value       = google_service_account.terraform_deployer.email
}

output "terraform_deployer_service_account_unique_id" {
  description = "Unique id for Terraform deployer service account."
  value       = google_service_account.terraform_deployer.unique_id
}

output "terraform_deployer_project_roles" {
  description = "Project roles granted to Terraform deployer service account."
  value       = var.terraform_deployer_project_roles
}

output "terraform_deployer_service_account_key_private_key" {
  description = "Base64-encoded private key JSON when create_terraform_deployer_key=true."
  value       = var.create_terraform_deployer_key ? google_service_account_key.terraform_deployer[0].private_key : null
  sensitive   = true
}

output "runtime_project_iam_bindings" {
  description = "Runtime IAM bindings requested by runtime_project_iam_bindings."
  value       = var.runtime_project_iam_bindings
}
