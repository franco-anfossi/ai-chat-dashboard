locals {
  backend_name  = "${var.project_name}-backend"
  frontend_name = "${var.project_name}-frontend"

  # Render appends a random suffix when the bare service name collides with another
  # tenant's deployment, so we can't compute hostnames from the service names alone.
  # We also can't read `.url` computed attributes from the other resource without
  # creating a Terraform cycle (backend CORS → frontend url, frontend API → backend url).
  # The pragmatic fix: hardcode the suffixes Render assigned on first apply.
  backend_url  = var.backend_url_override != "" ? var.backend_url_override : "https://${local.backend_name}.onrender.com"
  frontend_url = var.frontend_url_override != "" ? var.frontend_url_override : "https://${local.frontend_name}.onrender.com"
  backend_ws   = "${replace(local.backend_url, "https://", "wss://")}/ws"
}

# ---- managed postgres ----
resource "render_postgres" "db" {
  name          = "${var.project_name}-db"
  plan          = "free"
  region        = var.region
  version       = "17"
  database_name = "ai_chat"
  database_user = "ai_chat"
}

# ---- backend: Fastify, Docker deploy from the monorepo ----
# Render builds the Dockerfile's default (last) target, which is `prod`. docker-compose
# overrides to `dev` explicitly; Render does not need to.
resource "render_web_service" "backend" {
  name   = local.backend_name
  plan   = "free"
  region = var.region

  runtime_source = {
    docker = {
      branch          = var.branch
      repo_url        = var.github_repo_url
      dockerfile_path = "./backend/Dockerfile"
      context         = "."
    }
  }

  env_vars = {
    DATABASE_URL = {
      value = render_postgres.db.connection_info.internal_connection_string
    }
    JWT_SECRET         = { value = var.jwt_secret }
    OPENROUTER_API_KEY = { value = var.openrouter_api_key }
    OPENROUTER_MODEL   = { value = var.openrouter_model }
    PORT               = { value = "8080" }
    LOG_LEVEL          = { value = "info" }
    CORS_ORIGIN        = { value = local.frontend_url }
  }
}

# ---- frontend: Vite static site ----
resource "render_static_site" "frontend" {
  name     = local.frontend_name
  repo_url = var.github_repo_url
  branch   = var.branch
  # Render sets NODE_ENV=production, which makes pnpm skip devDependencies — and Vite
  # itself is a devDependency. Override it just for the install step so tsc can find
  # `vite/client` types at typecheck time.
  build_command = "corepack enable && NODE_ENV=development pnpm install --frozen-lockfile && pnpm --filter @ai-chat/frontend build"
  publish_path  = "./frontend/dist"

  env_vars = {
    VITE_API_URL = { value = local.backend_url }
    VITE_WS_URL  = { value = local.backend_ws }
  }
}
