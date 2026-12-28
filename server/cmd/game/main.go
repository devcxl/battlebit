package main

import (
	"log"
	"os"

	"github.com/devcxl/battlebit/server/internal/game"
)

func main() {
	port := os.Getenv("PORT")
	if port == "" {
		port = "8081"
	}
	router := game.NewRouter()
	log.Printf("game listening on :%s", port)
	if err := router.Run(":" + port); err != nil {
		log.Fatalf("game server: %v", err)
	}
}
