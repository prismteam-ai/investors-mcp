resource "google_project_service" "required" {
  for_each = toset(var.enable_apis)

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

locals {
  onboarding_secrets = toset(var.onboarding_secret_names)
}

resource "google_secret_manager_secret" "onboarding" {
  for_each = local.onboarding_secrets

  project   = var.project_id
  secret_id = each.value

  replication {
    auto {}
  }

  depends_on = [google_project_service.required]
}

resource "google_secret_manager_secret_iam_member" "runtime_accessor" {
  for_each = var.grant_runtime_secret_accessor && trimspace(var.runtime_secret_accessor_principal) != ""
    ? google_secret_manager_secret.onboarding
    : {}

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
