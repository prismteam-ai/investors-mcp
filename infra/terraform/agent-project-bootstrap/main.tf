locals {
  parent_folder_id = trimspace(var.folder_id)
  parent_org_id    = trimspace(var.org_id)
}

resource "google_project" "agent" {
  project_id      = var.project_id
  name            = var.project_name
  billing_account = var.link_billing_account ? var.billing_account_id : null

  folder_id = local.parent_folder_id != "" ? local.parent_folder_id : null
  org_id    = local.parent_folder_id == "" ? local.parent_org_id : null

  lifecycle {
    precondition {
      condition = (
        (local.parent_folder_id != "" && local.parent_org_id == "") ||
        (local.parent_folder_id == "" && local.parent_org_id != "")
      )
      error_message = "Provide exactly one parent: folder_id OR org_id."
    }
  }
}

resource "google_project_service" "required" {
  for_each = toset(var.enable_apis)

  project            = google_project.agent.project_id
  service            = each.value
  disable_on_destroy = false

  depends_on = [
    google_project.agent,
  ]
}

resource "google_project_iam_member" "project_admins" {
  for_each = toset(var.project_admin_members)

  project = google_project.agent.project_id
  role    = var.project_admin_role
  member  = each.value

  depends_on = [
    google_project.agent,
  ]
}
