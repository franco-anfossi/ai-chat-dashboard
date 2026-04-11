# Terraform — Render deployment

Provisions the full stack on Render:

- `render_postgres.db` — managed Postgres 17 (free plan, 90-day expiry)
- `render_web_service.backend` — Docker deploy of `backend/Dockerfile` target `prod`
- `render_static_site.frontend` — Vite build of the frontend

Auto-deploy is wired to the Git branch specified in `var.branch` — Render redeploys on every push.
CI (GitHub Actions) only gates merges with typecheck/tests; the deploy happens via Render's git integration.

## Prerequisites

1. A Render account and API key (Account Settings → API Keys).
2. The Render GitHub App installed on the target repo (Dashboard → New → Connect repository).
3. Terraform ≥ 1.6.

## Usage

```bash
cd infra/terraform

export RENDER_API_KEY=rnd_xxxxxxxxxxxxxxxxxxxx
export TF_VAR_jwt_secret=$(openssl rand -base64 48)
export TF_VAR_openrouter_api_key=sk-or-v1-...

cp terraform.tfvars.example terraform.tfvars
# Edit terraform.tfvars: set render_owner_id and github_repo_url.

terraform init
terraform plan
terraform apply
```

After apply, outputs print the backend and frontend URLs. First deploy takes ~5 min
(Docker build) — watch progress in the Render dashboard.

## Seeding the database

Migrations run automatically on every backend boot (baked into the Dockerfile's CMD).
Seeds don't. Run them once after the first deploy via a Render **shell session**:

```bash
# Render dashboard → ai-chat-backend → Shell
node_modules/.bin/tsx prisma/seed.ts
```

## Notes and tradeoffs

- **Hostnames are computed, not read back.** `backend_url` and `frontend_url` are built as
  `https://<service-name>.onrender.com` so CORS and `VITE_API_URL` can be wired without a
  dependency cycle. If Render assigns a different hostname (rare — only with custom domains),
  update CORS_ORIGIN manually after the first apply.
- **Free plan caveats.** The backend web service sleeps after 15 min of inactivity (~30s cold
  start). Postgres expires after 90 days and must be recreated. Not suitable for production.
- **Secrets are not managed by Terraform state.** Mark your state file as sensitive or use a
  remote backend (S3 + encryption) if you're going past this test.
- **Single-region.** Both services deploy to `var.region`; change it for latency tuning.
