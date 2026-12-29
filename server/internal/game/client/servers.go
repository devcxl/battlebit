package client

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// ServerInfo mirrors the room entry returned by API GET /api/servers.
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

// ListServers queries the API server directory using the player access token.
func ListServers(ctx context.Context, apiBaseURL, accessToken string, tlsConfig *tls.Config) ([]ServerInfo, error) {
	if strings.TrimSpace(apiBaseURL) == "" {
		return nil, fmt.Errorf("api base url is required")
	}
	base := strings.TrimRight(apiBaseURL, "/")
	reqCtx, cancel := context.WithTimeout(ctx, 5*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(reqCtx, http.MethodGet, base+"/api/servers", nil)
	if err != nil {
		return nil, err
	}
	if accessToken != "" {
		req.Header.Set("Authorization", "Bearer "+accessToken)
	}
	httpClient := &http.Client{Transport: &http.Transport{TLSClientConfig: tlsConfig}, Timeout: 5 * time.Second}
	resp, err := httpClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("list servers: status %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	var out struct {
		Servers []ServerInfo `json:"servers"`
	}
	if err := json.Unmarshal(body, &out); err != nil {
		return nil, fmt.Errorf("decode servers: %w", err)
	}
	return out.Servers, nil
}
