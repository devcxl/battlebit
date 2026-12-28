package api

import (
	"encoding/json"
	"errors"
	"io"
	"log/slog"
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"

	"github.com/devcxl/battlebit/server/internal/auth"
	"github.com/devcxl/battlebit/server/internal/matches"
)

const maxMatchReportBytes = 1 << 20 // 1 MiB

type matchHandler struct {
	svc     *matches.Service
	auth    *auth.Service
	metrics *apiMetrics
}

func newMatchHandler(svc *matches.Service, authSvc *auth.Service) *matchHandler {
	return &matchHandler{svc: svc, auth: authSvc}
}

func (h *matchHandler) record(c *gin.Context) {
	body := http.MaxBytesReader(c.Writer, c.Request.Body, maxMatchReportBytes)
	defer body.Close()
	var report matches.MatchReport
	dec := json.NewDecoder(body)
	if err := dec.Decode(&report); err != nil {
		var maxErr *http.MaxBytesError
		if errors.As(err, &maxErr) {
			c.JSON(http.StatusRequestEntityTooLarge, gin.H{"error": "payload_too_large"})
			return
		}
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid match report", "detail": err.Error()})
		return
	}
	// Reject trailing garbage after the JSON object.
	if err := dec.Decode(&struct{}{}); err != io.EOF {
		c.JSON(http.StatusBadRequest, gin.H{"error": "invalid match report"})
		return
	}
	rec, created, err := h.svc.Record(c.Request.Context(), report)
	if err != nil {
		if matches.IsInvalidReport(err) {
			c.JSON(http.StatusBadRequest, gin.H{"error": "invalid match report", "detail": err.Error()})
			return
		}
		slog.Error("match report error", "event", "api.error", "error", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "internal error"})
		return
	}
	if h.metrics != nil {
		h.metrics.matchReports.Add(1)
	}
	if created {
		c.JSON(http.StatusCreated, gin.H{"status": "created", "matchId": rec.MatchID, "recordId": strconv.FormatInt(rec.ID, 10)})
		return
	}
	c.JSON(http.StatusOK, gin.H{"status": "exists", "matchId": rec.MatchID, "recordId": strconv.FormatInt(rec.ID, 10)})
}

func (h *matchHandler) authenticateUser(c *gin.Context) (auth.UserView, bool) {
	token := bearerToken(c.GetHeader("Authorization"))
	if token == "" {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "unauthorized"})
		return auth.UserView{}, false
	}
	if h.auth == nil {
		c.JSON(http.StatusUnauthorized, gin.H{"error": "unauthorized"})
		return auth.UserView{}, false
	}
	user, err := h.auth.Authenticate(c.Request.Context(), token)
	if err != nil {
		if errors.Is(err, auth.ErrUnauthorized) {
			c.JSON(http.StatusUnauthorized, gin.H{"error": "unauthorized"})
			return auth.UserView{}, false
		}
		slog.Error("stats authenticate error", "event", "api.error", "error", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "internal error"})
		return auth.UserView{}, false
	}
	return user, true
}

type statsResponse struct {
	UserID        string                `json:"userId"`
	Nickname      string                `json:"nickname"`
	Summary       matches.Summary       `json:"summary"`
	RecentMatches []matches.RecentMatch `json:"recentMatches"`
}

func statsDTO(stats *matches.Stats) statsResponse {
	recent := stats.RecentMatches
	if recent == nil {
		recent = []matches.RecentMatch{}
	}
	return statsResponse{
		UserID:        strconv.FormatInt(stats.UserID, 10),
		Nickname:      stats.Nickname,
		Summary:       stats.Summary,
		RecentMatches: recent,
	}
}

func (h *matchHandler) myStats(c *gin.Context) {
	user, ok := h.authenticateUser(c)
	if !ok {
		return
	}
	stats, err := h.svc.Stats(c.Request.Context(), user.ID, user.Nickname, matches.DefaultRecentLimit)
	if err != nil {
		slog.Error("my stats error", "event", "api.error", "error", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "internal error"})
		return
	}
	c.JSON(http.StatusOK, statsDTO(stats))
}

func (h *matchHandler) playerStats(c *gin.Context) {
	id, err := matches.ValidateRecordID(c.Param("id"))
	if err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "not_found"})
		return
	}
	if h.auth == nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "not_found"})
		return
	}
	profile, err := h.auth.ProfileByUserID(c.Request.Context(), id)
	if err != nil {
		if errors.Is(err, auth.ErrNotFound) {
			c.JSON(http.StatusNotFound, gin.H{"error": "not_found"})
			return
		}
		slog.Error("player stats profile error", "event", "api.error", "error", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "internal error"})
		return
	}
	stats, err := h.svc.Stats(c.Request.Context(), id, profile.Nickname, matches.DefaultRecentLimit)
	if err != nil {
		slog.Error("player stats error", "event", "api.error", "error", err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "internal error"})
		return
	}
	c.JSON(http.StatusOK, statsDTO(stats))
}
