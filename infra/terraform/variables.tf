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
