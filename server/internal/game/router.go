package game

import (
	"net/http"

	"github.com/gin-gonic/gin"
)

// NewRouter wires the game service placeholder endpoints.
func NewRouter() *gin.Engine {
	router := gin.New()
	router.Use(gin.Recovery())

	router.GET("/healthz", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"status": "ok", "service": "game"})
	})

	router.GET("/internal/rooms", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"rooms": []any{}})
	})

	router.GET("/internal/session", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"session": "placeholder", "ready": false})
	})

	router.GET("/ws", func(c *gin.Context) {
		c.JSON(http.StatusNotImplemented, gin.H{"error": "websocket gateway not implemented yet"})
	})

	return router
}
