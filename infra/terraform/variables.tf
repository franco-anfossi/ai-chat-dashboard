variable "render_owner_id" {
  description = "Render owner ID (workspace or user). Find it in Render dashboard → Account Settings."
  type        = string
}

variable "github_repo_url" {
  description = "HTTPS URL of the GitHub repository connected to Render (must be authorized via Render's GitHub app)."
  type        = string
}

variable "branch" {
  description = "Git branch Render auto-deploys from."
  type        = string
  default     = "develop"
}

variable "project_name" {
  description = "Prefix applied to every Render resource name. Keep it short — Render hostnames derive from service names."
  type        = string
  default     = "ai-chat"
}

variable "region" {
  description = "Render region. Free plan supports oregon, frankfurt, singapore, ohio, virginia."
  type        = string
  default     = "oregon"
}

# ---- secrets (set via TF_VAR_* or terraform.tfvars, never commit) ----

variable "jwt_secret" {
  description = "At least 32 chars. Generate with: openssl rand -base64 48"
  type        = string
  sensitive   = true
}

variable "openrouter_api_key" {
  description = "OpenRouter API key (https://openrouter.ai/keys)."
  type        = string
  sensitive   = true
}

variable "openrouter_model" {
  description = "OpenRouter model slug."
  type        = string
  default     = "openai/gpt-oss-120b:free"
}

# ---- URL overrides for the Render-assigned suffixes ----
# Render appends a random suffix (e.g. `-761t`) when the bare service name collides
# with another tenant's existing deployment. After the first apply, look up the real
# URLs in the Render dashboard and set these so CORS and VITE_API_URL stay in sync.

variable "backend_url_override" {
  description = "Full https URL of the deployed backend, e.g. https://ai-chat-backend-761t.onrender.com. Leave empty to compute from service name."
  type        = string
  default     = ""
}

variable "frontend_url_override" {
  description = "Full https URL of the deployed frontend, e.g. https://ai-chat-frontend-bbto.onrender.com. Leave empty to compute from service name."
  type        = string
  default     = ""
}
