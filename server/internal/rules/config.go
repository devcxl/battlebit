// Package rules implements deterministic Conquest match rules: capture point
// progress (rollback before reverse capture), spawn locks, ticket bleed, match
// timer, winner/tie resolution and respawn timing parameters.
//
// Every numeric value is a tunable design parameter (BattleBit does not
// publish exact official values); see docs/dev/rules.md.
package rules

import (
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"runtime"
)

// TieRule defines what happens when the match timer expires with equal tickets.
type TieRule string

const (
	// TieRuleDraw (default) ends the match immediately as a draw (Winner=0).
	TieRuleDraw TieRule = "draw"
	// TieRuleOvertime keeps the match running in overtime; bleed/deaths
	// continue and the first tick with unequal tickets decides the winner.
	TieRuleOvertime TieRule = "overtime"
)

// Config holds all Conquest rule parameters. JSON field names are shared
// documentation for shared/data/rules.json.
type Config struct {
	InitialTickets               float64 `json:"initialTickets"`
	MatchDurationSeconds         float64 `json:"matchDurationSeconds"`
	TicketBleedPerPointPerSecond float64 `json:"ticketBleedPerPointPerSecond"`
	DeathTicketCost              float64 `json:"deathTicketCost"`
	CaptureRatePerSecond         float64 `json:"captureRatePerSecond"`
	ExtraPlayerCaptureBonus      float64 `json:"extraPlayerCaptureBonus"`
	MaxCaptureSpeedMultiplier    float64 `json:"maxCaptureSpeedMultiplier"`
	RespawnDelaySeconds          float64 `json:"respawnDelaySeconds"`
	DisableControlPointSpawn     bool    `json:"disableControlPointSpawn"`
	TieRule                      TieRule `json:"tieRule"`
}

// DefaultConfig returns the baseline Conquest design parameters.
func DefaultConfig() Config {
	return Config{
		InitialTickets:               500,
		MatchDurationSeconds:         30 * 60,
		TicketBleedPerPointPerSecond: 0.5,
		DeathTicketCost:              1,
		CaptureRatePerSecond:         0.1, // solo capture 0 -> 100% in 10s
		ExtraPlayerCaptureBonus:      0.5,
		MaxCaptureSpeedMultiplier:    2.0,
		RespawnDelaySeconds:          5,
		DisableControlPointSpawn:     false,
		TieRule:                      TieRuleDraw,
	}
}

// Normalize fills zero/empty fields with defaults and validates the result.
func (c Config) Normalize() (Config, error) {
	d := DefaultConfig()
	if c.InitialTickets == 0 {
		c.InitialTickets = d.InitialTickets
	}
	if c.MatchDurationSeconds == 0 {
		c.MatchDurationSeconds = d.MatchDurationSeconds
	}
	if c.TicketBleedPerPointPerSecond == 0 {
		c.TicketBleedPerPointPerSecond = d.TicketBleedPerPointPerSecond
	}
	if c.DeathTicketCost == 0 {
		c.DeathTicketCost = d.DeathTicketCost
	}
	if c.CaptureRatePerSecond == 0 {
		c.CaptureRatePerSecond = d.CaptureRatePerSecond
	}
	if c.ExtraPlayerCaptureBonus == 0 {
		c.ExtraPlayerCaptureBonus = d.ExtraPlayerCaptureBonus
	}
	if c.MaxCaptureSpeedMultiplier == 0 {
		c.MaxCaptureSpeedMultiplier = d.MaxCaptureSpeedMultiplier
	}
	if c.RespawnDelaySeconds == 0 {
		c.RespawnDelaySeconds = d.RespawnDelaySeconds
	}
	if c.TieRule == "" {
		c.TieRule = d.TieRule
	}
	if err := c.Validate(); err != nil {
		return c, err
	}
	return c, nil
}

// Validate checks rule parameter bounds.
func (c Config) Validate() error {
	if c.InitialTickets <= 0 {
		return errors.New("rules: initialTickets must be positive")
	}
	if c.MatchDurationSeconds <= 0 {
		return errors.New("rules: matchDurationSeconds must be positive")
	}
	if c.TicketBleedPerPointPerSecond < 0 {
		return errors.New("rules: ticketBleedPerPointPerSecond must not be negative")
	}
	if c.DeathTicketCost < 0 {
		return errors.New("rules: deathTicketCost must not be negative")
	}
	if c.CaptureRatePerSecond <= 0 {
		return errors.New("rules: captureRatePerSecond must be positive")
	}
	if c.ExtraPlayerCaptureBonus < 0 {
		return errors.New("rules: extraPlayerCaptureBonus must not be negative")
	}
	if c.MaxCaptureSpeedMultiplier < 1 {
		return errors.New("rules: maxCaptureSpeedMultiplier must be >= 1")
	}
	if c.RespawnDelaySeconds < 0 {
		return errors.New("rules: respawnDelaySeconds must not be negative")
	}
	switch c.TieRule {
	case TieRuleDraw, TieRuleOvertime:
	default:
		return fmt.Errorf("rules: unknown tieRule %q (want %s or %s)", c.TieRule, TieRuleDraw, TieRuleOvertime)
	}
	return nil
}

// Overlay applies non-zero fields from override on top of base. Bool overrides
// can only be enabled (false means "leave base unchanged").
func (c Config) Overlay(override Config) Config {
	if override.InitialTickets != 0 {
		c.InitialTickets = override.InitialTickets
	}
	if override.MatchDurationSeconds != 0 {
		c.MatchDurationSeconds = override.MatchDurationSeconds
	}
	if override.TicketBleedPerPointPerSecond != 0 {
		c.TicketBleedPerPointPerSecond = override.TicketBleedPerPointPerSecond
	}
	if override.DeathTicketCost != 0 {
		c.DeathTicketCost = override.DeathTicketCost
	}
	if override.CaptureRatePerSecond != 0 {
		c.CaptureRatePerSecond = override.CaptureRatePerSecond
	}
	if override.ExtraPlayerCaptureBonus != 0 {
		c.ExtraPlayerCaptureBonus = override.ExtraPlayerCaptureBonus
	}
	if override.MaxCaptureSpeedMultiplier != 0 {
		c.MaxCaptureSpeedMultiplier = override.MaxCaptureSpeedMultiplier
	}
	if override.RespawnDelaySeconds != 0 {
		c.RespawnDelaySeconds = override.RespawnDelaySeconds
	}
	if override.DisableControlPointSpawn {
		c.DisableControlPointSpawn = true
	}
	if override.TieRule != "" {
		c.TieRule = override.TieRule
	}
	return c
}

// LoadConfigFile reads and normalizes a rules JSON file.
func LoadConfigFile(path string) (Config, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return Config{}, fmt.Errorf("rules: read %s: %w", path, err)
	}
	var cfg Config
	if err := json.Unmarshal(data, &cfg); err != nil {
		return Config{}, fmt.Errorf("rules: decode %s: %w", path, err)
	}
	return cfg.Normalize()
}

// FindConfigPath locates shared/data/rules.json across common working
// directories and source-tree layouts.
func FindConfigPath() string {
	rel := filepath.Join("shared", "data", "rules.json")
	candidates := []string{
		rel,
		filepath.Join("..", rel),
		filepath.Join("..", "..", rel),
		filepath.Join("..", "..", "..", rel),
		filepath.Join("/app", rel),
	}
	if _, file, _, ok := runtime.Caller(0); ok {
		root := filepath.Dir(file)
		for i := 0; i < 5; i++ {
			root = filepath.Dir(root)
		}
		candidates = append(candidates, filepath.Join(root, rel))
	}
	for _, candidate := range candidates {
		if info, err := os.Stat(candidate); err == nil && !info.IsDir() {
			return candidate
		}
	}
	return ""
}

// DefaultConfigPath returns FindConfigPath; kept as a named helper for callers.
func DefaultConfigPath() string { return FindConfigPath() }

// RespawnDelayTicks converts the respawn delay into whole room ticks, rounding
// up so a 5s delay at 60Hz is exactly 300 ticks.
func (c Config) RespawnDelayTicks(tickRate int) uint32 {
	if tickRate <= 0 {
		tickRate = 60
	}
	ticks := math.Ceil(c.RespawnDelaySeconds*float64(tickRate) - 1e-9)
	if ticks < 0 {
		ticks = 0
	}
	return uint32(ticks)
}
