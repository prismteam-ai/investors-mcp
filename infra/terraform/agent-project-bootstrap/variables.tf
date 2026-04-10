variable "project_id" {
  description = "Project ID for the new dedicated chat app project."
  type        = string
}

variable "project_name" {
  description = "Human-readable project name."
  type        = string
}

variable "region" {
  description = "Default region for regional resources."
  type        = string
  default     = "us-central1"
}

variable "org_id" {
  description = "Organization ID used as project parent when folder_id is not provided."
  type        = string
  default     = ""
}

variable "folder_id" {
  description = "Folder ID used as project parent (takes precedence over org_id)."
  type        = string
  default     = ""
}

variable "link_billing_account" {
  description = "Whether to link a billing account to the new project."
  type        = bool
  default     = false
}

variable "billing_account_id" {
  description = "Billing account ID (e.g. 000000-000000-000000). Required when link_billing_account=true."
  type        = string
  default     = ""

  validation {
    condition     = !var.link_billing_account || trimspace(var.billing_account_id) != ""
    error_message = "billing_account_id is required when link_billing_account=true."
  }
}

variable "enable_apis" {
  description = "APIs to enable in the new project."
  type        = list(string)
  default = [
    "admin.googleapis.com",
    "chat.googleapis.com",
    "iam.googleapis.com",
    "serviceusage.googleapis.com"
  ]
}

variable "project_admin_role" {
  description = "Project IAM role granted to project_admin_members."
  type        = string
  default     = "roles/owner"
}

variable "project_admin_members" {
  description = "IAM members granted project_admin_role on the new project (for example user:alice@example.com, group:platform@example.com)."
  type        = list(string)
  default     = []
}
