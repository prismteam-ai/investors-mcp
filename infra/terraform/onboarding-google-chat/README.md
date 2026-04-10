# Onboarding Agent Google Cloud IaC

This Terraform package provisions Google Cloud resources for a **dedicated onboarding Google Chat app** (separate from the Pitch app):

- required APIs
- dedicated service account
- optional Secret Manager secrets for onboarding runtime configuration
- optional Secret Manager access grant for your runtime principal
- optional service-account JSON key creation (disabled by default)

## Why this package exists

The onboarding chat agent is intended to have its own app identity (name/photo/webhook/token/credentials) so it can evolve independently from the Pitch agent.

## Quick start

Prerequisites:

- Per-agent: run `infra/terraform/agent-project-bootstrap` to create a dedicated project for this agent.
- First agent only: run `infra/terraform/platform-foundation` to create a dedicated Terraform deployer identity in that project.

1. `cd infra/terraform/onboarding-google-chat`
2. `cp terraform.tfvars.example terraform.tfvars`
3. Edit `terraform.tfvars`
4. `terraform init`
5. `terraform plan`
6. `terraform apply`

## No-billing path (env-only)

If billing is not configured yet, keep `use_secret_manager = false` (the default) and provide onboarding config via your deployment environment variables instead of Secret Manager.

## Secrets created (optional)

Secret resources are created only when `use_secret_manager = true`.

Default secret ids (customizable with `onboarding_secret_names`):

- `onboarding-google-chat-webhook-token`
- `onboarding-google-chat-service-account-json`
- `onboarding-google-chat-app-name`
- `onboarding-google-chat-app-avatar-url`
- `onboarding-google-workspace-service-account-json`
- `onboarding-google-workspace-admin-subject`
- `onboarding-google-workspace-domain`
- `onboarding-asana-webhook-url`
- `onboarding-asana-webhook-token`
- `onboarding-deel-webhook-url`
- `onboarding-deel-webhook-token`

## App/runtime env mapping

Use onboarding-specific env vars in your app deployment:

- `ONBOARDING_GOOGLE_CHAT_WEBHOOK_TOKEN`
- `ONBOARDING_GOOGLE_CHAT_SERVICE_ACCOUNT_JSON`
- `ONBOARDING_GOOGLE_CHAT_APP_NAME`
- `ONBOARDING_GOOGLE_CHAT_APP_AVATAR_URL`
- `ONBOARDING_GOOGLE_WORKSPACE_SERVICE_ACCOUNT_JSON`
- `ONBOARDING_GOOGLE_WORKSPACE_ADMIN_SUBJECT`
- `ONBOARDING_GOOGLE_WORKSPACE_DOMAIN`
- `ONBOARDING_ASANA_WEBHOOK_URL`
- `ONBOARDING_ASANA_WEBHOOK_TOKEN`
- `ONBOARDING_DEEL_WEBHOOK_URL`
- `ONBOARDING_DEEL_WEBHOOK_TOKEN`

### Programmatic Vercel upload

You can bulk-sync these vars to Vercel with:

1. Copy `docs/onboarding/vercel-env.example` to `docs/onboarding/vercel-env.local` and fill values.
2. Run:
   - `node scripts/vercel/sync-onboarding-env.mjs --file docs/onboarding/vercel-env.local --env production`
3. Optional:
   - add `--env preview` and/or `--env development`
   - add `--dry-run` to preview changes

## Manual steps still required

Terraform cannot complete everything end-to-end for Google Workspace onboarding.

1. Google Chat app branding and identity
- In Google Cloud / Chat app config, set the onboarding app name and avatar.
- Point its event webhook to `/api/integrations/google-chat/onboarding`.

2. Google Workspace domain-wide delegation
- Use output `onboarding_service_account_unique_id` as the OAuth client id.
- In Workspace Admin Console, add domain-wide delegation for Admin SDK scopes needed for onboarding.
- Minimum scope for current implementation: `https://www.googleapis.com/auth/admin.directory.user`.

3. Asana and Deel integration endpoints
- Configure your integration webhooks and tokens in secrets/env.

## Security notes

- Keep `create_service_account_key = false` whenever possible.
- Prefer workload identity or platform-managed identity where available.
- If you enable JSON key creation, store and rotate it via Secret Manager (or your secure secret store of choice).
