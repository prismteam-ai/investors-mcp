# Platform Foundation Terraform (One-Time)

This package bootstraps one-time Google Cloud foundations used by all chat agents (Pitch, Onboarding, Recruiting, etc.).

Resources provisioned:

- required platform APIs for Terraform/IAM workflows
- dedicated `terraform-deployer` service account
- project-level least-privilege roles for Terraform deploys
- optional static key for legacy CI systems (disabled by default)

## Quick start

1. `cd infra/terraform/platform-foundation`
2. `cp terraform.tfvars.example terraform.tfvars`
3. edit `terraform.tfvars`
4. `terraform init`
5. `terraform plan`
6. `terraform apply`

Set `manage_deployer_project_role_bindings = true` only when you run Terraform with Owner/Project IAM Admin credentials. Keep it `false` for deployer-only runs after bootstrap.

Prerequisite: if this is for a brand-new agent, first create the project with `infra/terraform/agent-project-bootstrap`.

## Recommended role model

Use this deployer SA for Terraform applies. Do not use runtime service accounts (for example, file attachment readers or chat bot runtimes) as deploy identities.

To grant project IAM roles to the deployer SA, the identity running this package must have permission to read/write project IAM policy (typically `roles/resourcemanager.projectIamAdmin` or `roles/owner`).

Default deployer roles in this package:

- `roles/serviceusage.serviceUsageAdmin`
- `roles/iam.serviceAccountAdmin`

If additional resources are managed later (for example Secret Manager), add only the minimum required role(s).

## Manage runtime IAM via Terraform

You can manage runtime principal roles declaratively with `runtime_project_iam_bindings`.

Example:

```hcl
runtime_project_iam_bindings = {
  "serviceAccount:google-chat-media-reader@my-gcp-project.iam.gserviceaccount.com" = [
    "roles/serviceusage.serviceUsageConsumer"
  ]
}
```

For Eevee pitch Google Docs creation, ensure:

- the project has `docs.googleapis.com` and `drive.googleapis.com` enabled (managed through your module's `enable_apis`)
- the runtime service account has permission to call enabled services (for example `roles/serviceusage.serviceUsageConsumer`)

## Rotate away from temporary elevated runtime SA access

If you temporarily granted elevated roles to a runtime SA to unblock bootstrap, remove those bindings after deployer cutover.

Example (Cloud Shell, run as project owner/admin):

```bash
gcloud projects remove-iam-policy-binding PROJECT_ID \
  --member="serviceAccount:google-chat-media-reader@PROJECT_ID.iam.gserviceaccount.com" \
  --role="roles/serviceusage.serviceUsageAdmin"

gcloud projects remove-iam-policy-binding PROJECT_ID \
  --member="serviceAccount:google-chat-media-reader@PROJECT_ID.iam.gserviceaccount.com" \
  --role="roles/iam.serviceAccountAdmin"
```

Or run the repo script (with owner/admin credential key):

```bash
node scripts/gcp/revoke-project-iam-roles.mjs \
  --project PROJECT_ID \
  --member "serviceAccount:google-chat-media-reader@PROJECT_ID.iam.gserviceaccount.com" \
  --key-file /absolute/path/to/admin-service-account.json
```

## Security notes

- Keep `create_terraform_deployer_key = false` whenever possible.
- Prefer workload identity or short-lived federated credentials for CI/CD.
- If a static key is unavoidable, store and rotate it via a secure secret store.
