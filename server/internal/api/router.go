package api

import (
	"context"
	"net/http"
	"time"

	"github.com/gin-gonic/gin"
)

// NewRouter wires the API HTTP routes. health may be nil, in which case the
// health endpoint reports the database as unavailable.
func NewRouter(health HealthChecker) *gin.Engine {
	router := gin.New()
	router.Use(gin.Recovery())

	router.GET("/api/health", func(c *gin.Context) {
		if health == nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{"status": "degraded", "mysql": "unavailable"})
			return
		}
		ctx, cancel := context.WithTimeout(c.Request.Context(), 2*time.Second)
		defer cancel()
		if err := health.Check(ctx); err != nil {
			c.JSON(http.StatusServiceUnavailable, gin.H{"status": "degraded", "mysql": "unavailable"})
			return
		}
		c.JSON(http.StatusOK, gin.H{"status": "ok", "mysql": "ok"})
	})

	router.GET("/api/servers", func(c *gin.Context) {
		c.JSON(http.StatusOK, gin.H{"servers": []any{}})
	})

	return router
}
