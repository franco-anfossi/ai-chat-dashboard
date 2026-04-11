terraform {
  required_version = ">= 1.5.0"

  required_providers {
    render = {
      source  = "render-oss/render"
      version = "~> 1.4"
    }
  }
}

provider "render" {
  # RENDER_API_KEY and RENDER_OWNER_ID are read from env vars by default.
  owner_id = var.render_owner_id
}
