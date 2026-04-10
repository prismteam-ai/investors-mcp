# Agent Project Bootstrap IaC

This Terraform package creates a **dedicated Google Cloud project per chat agent** (for example Pitch, Onboarding, Recruiting) and enables required APIs.

This is the first step for a new agent before running that agent's project-scoped Terraform package.

## What it creates

- new GCP project under your org/folder parent
- optional billing link
- required APIs in the new project

## Quick start

1. `cd infra/terraform/agent-project-bootstrap`
2. `cp terraform.tfvars.example terraform.tfvars`
3. edit `terraform.tfvars`
4. `terraform init`
5. `terraform plan`
6. `terraform apply`

## Parent and permissions

- Provide exactly one parent: `org_id` or `folder_id`.
- The identity running this package needs `resourcemanager.projects.create` on that parent.
- If `link_billing_account=true`, the identity also needs billing link permissions.

## No-billing path

If no billing account exists yet, keep `link_billing_account=false` and avoid billable APIs/services.

## Typical next steps

1. Run `infra/terraform/platform-foundation` in the new project.
2. Run agent-specific package (for onboarding: `infra/terraform/onboarding-google-chat`) in the new project.
3. Configure Google Chat app identity/webhook manually for that project.
