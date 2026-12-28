package main

import (
	"database/sql"
	"log"
	"os"

	_ "github.com/go-sql-driver/mysql"

	"github.com/devcxl/battlebit/server/internal/api"
)

func main() {
	port := getenv("PORT", "8080")
	dsn := os.Getenv("DB_DSN")
	if dsn == "" {
		log.Fatal("DB_DSN is required")
	}

	db, err := sql.Open("mysql", dsn)
	if err != nil {
		log.Fatalf("open mysql: %v", err)
	}
	defer db.Close()
	db.SetMaxOpenConns(10)
	db.SetMaxIdleConns(5)

	router := api.NewRouter(api.MySQLChecker{DB: db})
	log.Printf("api listening on :%s", port)
	if err := router.Run(":" + port); err != nil {
		log.Fatalf("api server: %v", err)
	}
}

func getenv(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}
