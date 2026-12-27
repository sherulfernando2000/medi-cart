output "application_public_ip" {
  description = "Public IP address of the application server"
  value       = aws_instance.app.public_ip
}

output "application_url" {
  description = "Application URL"
  value       = "http://${aws_instance.app.public_ip}"
}

output "database_endpoint" {
  description = "Private PostgreSQL endpoint"
  value       = aws_db_instance.postgres.address
}