package migrations

import "embed"

// FS contains golang-migrate compatible SQL migrations executed by the api
// service on startup.
//
//go:embed *.sql
var FS embed.FS
