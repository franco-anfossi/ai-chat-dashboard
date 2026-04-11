locals {
  backend_name  = "${var.project_name}-backend"
  frontend_name = "${var.project_name}-frontend"

  # Render assigns hostnames as <service-name>.onrender.com — compute both URLs up front
  # so we can break the circular CORS/API dependency between backend and frontend.
  backend_url  = "https://${local.backend_name}.onrender.com"
  frontend_url = "https://${local.frontend_name}.onrender.com"
  backend_ws   = "wss://${local.backend_name}.onrender.com/ws"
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
  name          = local.frontend_name
  repo_url      = var.github_repo_url
  branch        = var.branch
  build_command = "corepack enable && pnpm install --frozen-lockfile && pnpm --filter @ai-chat/frontend build"
  publish_path  = "./frontend/dist"

  env_vars = {
    VITE_API_URL = { value = local.backend_url }
    VITE_WS_URL  = { value = local.backend_ws }
  }
}
