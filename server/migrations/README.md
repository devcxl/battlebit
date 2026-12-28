# Migrations

golang-migrate SQL migrations for the MySQL schema (owned by `api`).

- Files use golang-migrate naming: `000001_name.up.sql` / `000001_name.down.sql`.
- Migrations are embedded in the `api` binary (`go:embed`) and applied
  automatically on startup before the HTTP server listens.
- The migration runner uses a separate connection with `multiStatements=true`
  and records state in golang-migrate's `schema_migrations` table.
- Manual run with golang-migrate CLI (optional): point `-path server/migrations`
  and `-database "mysql://$DB_DSN"` at the same DSN.
