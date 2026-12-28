output "application_public_ip" {
  description = "Stable Elastic IP address"
  value       = aws_eip.app.public_ip
}

output "application_url" {
  description = "Application URL"
  value       = "http://${aws_instance.app.public_ip}"
}

output "database_endpoint" {
  description = "Private PostgreSQL endpoint"
  value       = aws_db_instance.postgres.address
}

