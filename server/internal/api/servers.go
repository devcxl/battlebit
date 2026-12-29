package api

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/devcxl/battlebit/server/internal/servicetoken"
)

// ServerInfo is a room entry exposed by GET /api/servers.
type ServerInfo struct {
	ID         string `json:"id"`
	Map        string `json:"map"`
	Mode       string `json:"mode"`
	Players    int    `json:"players"`
	MaxPlayers int    `json:"maxPlayers"`
	Status     string `json:"status"`
	Queue      int    `json:"queue"`
	Bots       int    `json:"bots,omitempty"`
}

type serverDirectory struct {
	gameURL string
	token   string
	ttl     time.Duration
	now     func() time.Time
	client  *http.Client

	mu       sync.Mutex
	cached   []ServerInfo
	expires  time.Time
	hasCache bool
}

func newServerDirectory(gameURL, token string, ttl time.Duration, now func() time.Time) *serverDirectory {
	if ttl <= 0 {
		ttl = 1500 * time.Millisecond
	}
	if now == nil {
		now = time.Now
	}
	return &serverDirectory{
		gameURL: strings.TrimRight(strings.TrimSpace(gameURL), "/"),
		token:   servicetoken.Normalize(token),
		ttl:     ttl,
		now:     now,
		client:  &http.Client{Timeout: 3 * time.Second},
	}
}

// List returns the cached official room list, refreshing it from the game
// service when the cache TTL has expired.
func (d *serverDirectory) List(ctx context.Context) ([]ServerInfo, error) {
	if d.gameURL == "" {
		return []ServerInfo{}, nil
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	now := d.now()
	if d.hasCache && now.Before(d.expires) {
		return cloneServers(d.cached), nil
	}
	servers, err := d.fetch(ctx)
	if err != nil {
		return nil, err
	}
	d.cached = servers
	d.expires = now.Add(d.ttl)
	d.hasCache = true
	return cloneServers(servers), nil
}

func (d *serverDirectory) fetch(ctx context.Context) ([]ServerInfo, error) {
	reqCtx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, d.gameURL+"/internal/rooms", nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set(servicetoken.Header, d.token)
	resp, err := d.client.Do(req)
	if err != nil {
		return nil, fmt.Errorf("query game rooms: %w", err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("game rooms status %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	var payload struct {
		Rooms []ServerInfo `json:"rooms"`
	}
	if err := json.Unmarshal(body, &payload); err != nil {
		return nil, fmt.Errorf("decode game rooms: %w", err)
	}
	if payload.Rooms == nil {
		payload.Rooms = []ServerInfo{}
	}
	return payload.Rooms, nil
}

func cloneServers(in []ServerInfo) []ServerInfo {
	out := make([]ServerInfo, len(in))
	copy(out, in)
	return out
}

// invalidate clears the cache (used by tests).
func (d *serverDirectory) invalidate() {
	d.mu.Lock()
	d.hasCache = false
	d.cached = nil
	d.mu.Unlock()
}
