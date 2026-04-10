output "project_id" {
  description = "Created project id."
  value       = google_project.agent.project_id
}

output "project_number" {
  description = "Created project number."
  value       = google_project.agent.number
}

output "project_name" {
  description = "Created project display name."
  value       = google_project.agent.name
}

output "enabled_apis" {
  description = "APIs enabled by this module."
  value       = var.enable_apis
}

output "project_admin_role" {
  description = "Role granted to project_admin_members."
  value       = var.project_admin_role
}

output "project_admin_members" {
  description = "IAM members granted project_admin_role during bootstrap."
  value       = var.project_admin_members
}
