locals {
  runtime_project_iam_pairs = flatten([
    for member, roles in var.runtime_project_iam_bindings : [
      for role in roles : {
        member = trimspace(member)
        role   = trimspace(role)
      }
      if trimspace(member) != "" && trimspace(role) != ""
    ]
  ])

  runtime_project_iam_pairs_by_key = {
    for pair in local.runtime_project_iam_pairs :
    "${pair.member}|${pair.role}" => pair
  }
}

resource "google_project_service" "required" {
  for_each = toset(var.enable_apis)

  project            = var.project_id
  service            = each.value
  disable_on_destroy = false
}

resource "google_service_account" "terraform_deployer" {
  account_id   = var.terraform_deployer_service_account_id
  display_name = var.terraform_deployer_service_account_display_name
  project      = var.project_id

  depends_on = [google_project_service.required]
}

resource "google_project_iam_member" "terraform_deployer_roles" {
  for_each = (
    var.manage_deployer_project_role_bindings
    ? toset(var.terraform_deployer_project_roles)
    : toset([])
  )

  project = var.project_id
  role    = each.value
  member  = "serviceAccount:${google_service_account.terraform_deployer.email}"
}

resource "google_service_account_key" "terraform_deployer" {
  count = var.create_terraform_deployer_key ? 1 : 0

  service_account_id = google_service_account.terraform_deployer.name
  public_key_type    = "TYPE_X509_PEM_FILE"
}

resource "google_project_iam_member" "runtime_roles" {
  for_each = local.runtime_project_iam_pairs_by_key

  project = var.project_id
  role    = each.value.role
  member  = each.value.member
}
