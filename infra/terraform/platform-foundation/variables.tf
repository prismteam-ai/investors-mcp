variable "project_id" {
  description = "GCP project id for one-time platform foundation resources."
  type        = string
}

variable "region" {
  description = "Default region for regional resources."
  type        = string
  default     = "us-central1"
}

variable "enable_apis" {
  description = "Project APIs required for Terraform-driven onboarding automation foundations."
  type        = list(string)
  default = [
    "cloudresourcemanager.googleapis.com",
    "iam.googleapis.com",
    "serviceusage.googleapis.com"
  ]
}

variable "terraform_deployer_service_account_id" {
  description = "Service account id used by Terraform deploy pipelines."
  type        = string
  default     = "terraform-deployer"
}

variable "terraform_deployer_service_account_display_name" {
  description = "Display name for the Terraform deployer service account."
  type        = string
  default     = "Terraform Deployer Service Account"
}

variable "terraform_deployer_project_roles" {
  description = "Project roles granted to the Terraform deployer service account."
  type        = list(string)
  default = [
    "roles/iam.serviceAccountAdmin",
    "roles/serviceusage.serviceUsageAdmin"
  ]
}

variable "manage_deployer_project_role_bindings" {
  description = "Whether Terraform should create/manage project IAM bindings for terraform_deployer_project_roles. Requires project IAM policy permissions (Owner/Project IAM Admin)."
  type        = bool
  default     = false
}

variable "create_terraform_deployer_key" {
  description = "Whether to create a static JSON key for the Terraform deployer. Keep false unless your CI cannot use workload identity."
  type        = bool
  default     = false
}

variable "runtime_project_iam_bindings" {
  description = "Additional project-level IAM bindings for runtime principals. Map key is IAM member (for example serviceAccount:bot@project.iam.gserviceaccount.com), value is list of roles."
  type        = map(list(string))
  default     = {}
}
