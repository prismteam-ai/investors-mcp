variable "project_id" {
  description = "GCP project id for the onboarding Chat app and provisioning infrastructure."
  type        = string
}

variable "region" {
  description = "Default region for regional resources."
  type        = string
  default     = "us-central1"
}

variable "onboarding_service_account_id" {
  description = "Service account id for the onboarding Chat app runtime."
  type        = string
  default     = "onboarding-agent"
}

variable "onboarding_service_account_display_name" {
  description = "Display name for the onboarding Chat app service account."
  type        = string
  default     = "Onboarding Agent Service Account"
}

variable "enable_apis" {
  description = "Google APIs to enable for onboarding automation."
  type        = list(string)
  default = [
    "admin.googleapis.com",
    "chat.googleapis.com",
    "iam.googleapis.com",
    "serviceusage.googleapis.com"
  ]
}

variable "use_secret_manager" {
  description = "Whether to provision Secret Manager resources for onboarding secrets. Keep false if billing is not configured yet."
  type        = bool
  default     = false
}

variable "onboarding_secret_names" {
  description = "Secret Manager secret names used by the onboarding app."
  type        = list(string)
  default = [
    "onboarding-google-chat-webhook-token",
    "onboarding-google-chat-service-account-json",
    "onboarding-google-chat-app-name",
    "onboarding-google-chat-app-avatar-url",
    "onboarding-google-workspace-service-account-json",
    "onboarding-google-workspace-admin-subject",
    "onboarding-google-workspace-domain",
    "onboarding-asana-webhook-url",
    "onboarding-asana-webhook-token",
    "onboarding-deel-webhook-url",
    "onboarding-deel-webhook-token"
  ]
}

variable "runtime_secret_accessor_principal" {
  description = "Principal granted Secret Manager accessor, e.g. serviceAccount:my-runtime@project.iam.gserviceaccount.com. Leave empty to skip IAM binding."
  type        = string
  default     = ""
}

variable "grant_runtime_secret_accessor" {
  description = "Grant Secret Manager accessor role to runtime_secret_accessor_principal."
  type        = bool
  default     = true
}

variable "create_service_account_key" {
  description = "Whether to create a JSON key for onboarding_service_account. Keep false unless your runtime cannot use workload identity."
  type        = bool
  default     = false
}
