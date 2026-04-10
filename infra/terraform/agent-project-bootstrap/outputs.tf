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
