locals {
  enabled_api_names = distinct(
    concat(
      var.enable_apis,
      [for name in ["secretmanager.googleapis.com"] : name if var.use_secret_manager]
    )
  )
  onboarding_secret_names_active = [
    for name in var.onboarding_secret_names : name if var.use_secret_manager
  ]
}

resource "google_project_service" "required" {
  for_each = toset(local.enabled_api_names)

  project            = var.project_id
  service            = each.value
  disable_on_destroy = false
}

resource "google_service_account" "onboarding_agent" {
  account_id   = var.onboarding_service_account_id
  display_name = var.onboarding_service_account_display_name
  project      = var.project_id

  depends_on = [google_project_service.required]
}

resource "google_secret_manager_secret" "onboarding" {
  for_each = toset(local.onboarding_secret_names_active)

  project   = var.project_id
  secret_id = each.value

  replication {
    auto {}
  }

  depends_on = [google_project_service.required]
}

resource "google_secret_manager_secret_iam_member" "runtime_accessor" {
  for_each = (
    var.use_secret_manager && var.grant_runtime_secret_accessor && trimspace(var.runtime_secret_accessor_principal) != ""
    ? google_secret_manager_secret.onboarding
    : {}
  )

  project   = each.value.project
  secret_id = each.value.secret_id
  role      = "roles/secretmanager.secretAccessor"
  member    = var.runtime_secret_accessor_principal
}

resource "google_service_account_key" "onboarding_agent" {
  count = var.create_service_account_key ? 1 : 0

  service_account_id = google_service_account.onboarding_agent.name
  public_key_type    = "TYPE_X509_PEM_FILE"
}
