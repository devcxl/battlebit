package loadtest

import (
	"context"
	"crypto/tls"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/devcxl/battlebit/server/internal/game"
	"github.com/devcxl/battlebit/server/internal/servicetoken"
)

// StatsSource fetches a server stats snapshot.
type StatsSource interface {
	Collect(ctx context.Context) (*game.ServerStats, error)
}

// HTTPStatsSource polls the game gateway GET /internal/stats endpoint.
type HTTPStatsSource struct {
	URL          string
	ServiceToken string
	Client       *http.Client
}

// NewHTTPStatsSource creates a stats poller for the service-token-protected
// /internal/stats endpoint.
func NewHTTPStatsSource(url, serviceToken string, tlsConfig *tls.Config) *HTTPStatsSource {
	if serviceToken == "" {
		serviceToken = servicetoken.DefaultDevToken
	}
	return &HTTPStatsSource{
		URL:          url,
		ServiceToken: serviceToken,
		Client: &http.Client{
			Transport: &http.Transport{TLSClientConfig: tlsConfig},
			Timeout:   5 * time.Second,
		},
	}
}

func (s *HTTPStatsSource) Collect(ctx context.Context) (*game.ServerStats, error) {
	if strings.TrimSpace(s.URL) == "" {
		return nil, fmt.Errorf("stats url is empty")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, s.URL, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set(servicetoken.Header, s.ServiceToken)
	resp, err := s.Client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(io.LimitReader(resp.Body, 8<<20))
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("stats endpoint status %d: %s", resp.StatusCode, strings.TrimSpace(string(body)))
	}
	var stats game.ServerStats
	if err := json.Unmarshal(body, &stats); err != nil {
		return nil, fmt.Errorf("decode stats: %w", err)
	}
	return &stats, nil
}

// FuncStatsSource adapts an in-process collector (e.g. server.CollectStats)
// to StatsSource for room-sim mode and integration tests.
type FuncStatsSource struct {
	Fn func(ctx context.Context) (*game.ServerStats, error)
}

func (f FuncStatsSource) Collect(ctx context.Context) (*game.ServerStats, error) {
	return f.Fn(ctx)
}
