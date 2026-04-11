output "backend_url" {
  description = "Public backend URL."
  value       = local.backend_url
}

output "frontend_url" {
  description = "Public frontend URL."
  value       = local.frontend_url
}

output "postgres_name" {
  description = "Render-assigned name of the managed Postgres instance."
  value       = render_postgres.db.name
}
