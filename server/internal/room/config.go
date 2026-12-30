// Package room implements the authoritative 60Hz room simulation: fixed tick
// stages, deterministic RNG, stable entity slots, server-side movement and
// collision, input validation and prediction reconciliation messages.
package room

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"runtime"

	"github.com/devcxl/battlebit/server/internal/aoi"
	"github.com/devcxl/battlebit/server/internal/combat"
	"github.com/devcxl/battlebit/server/internal/destruction"
	"github.com/devcxl/battlebit/server/internal/engineer"
	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/mapcollision"
	"github.com/devcxl/battlebit/server/internal/medical"
	"github.com/devcxl/battlebit/server/internal/placeables"
	"github.com/devcxl/battlebit/server/internal/recon"
	"github.com/devcxl/battlebit/server/internal/rules"
	"github.com/devcxl/battlebit/server/internal/special"
	"github.com/devcxl/battlebit/server/internal/vehicles"
)

// MoveConfig carries all player movement physics parameters. Every value is
// configurable so map size and physics are never hardcoded.
type MoveConfig struct {
	WalkSpeed    float64
	SprintSpeed  float64
	JumpVelocity float64
	Gravity      float64
	Radius       float64
	Height       float64
	MaxStep      float64
	StaminaMax   float64
	StaminaDrain float64 // per second while sprinting
	StaminaRegen float64 // per second while not sprinting
}

// DefaultMoveConfig returns the baseline movement parameters (shared with the
// TypeScript client predictor).
func DefaultMoveConfig() MoveConfig {
	return MoveConfig{
		WalkSpeed:    4.5,
		SprintSpeed:  7.0,
		JumpVelocity: 6.0,
		Gravity:      18.0,
		Radius:       mapcollision.DefaultRadius,
		Height:       mapcollision.DefaultHeight,
		MaxStep:      mapcollision.DefaultMaxStep,
		StaminaMax:   100,
		StaminaDrain: 25,
		StaminaRegen: 15,
	}
}

func (m MoveConfig) normalize() MoveConfig {
	d := DefaultMoveConfig()
	if m.WalkSpeed == 0 {
		m.WalkSpeed = d.WalkSpeed
	}
	if m.SprintSpeed == 0 {
		m.SprintSpeed = d.SprintSpeed
	}
	if m.JumpVelocity == 0 {
		m.JumpVelocity = d.JumpVelocity
	}
	if m.Gravity == 0 {
		m.Gravity = d.Gravity
	}
	if m.Radius == 0 {
		m.Radius = d.Radius
	}
	if m.Height == 0 {
		m.Height = d.Height
	}
	if m.MaxStep == 0 {
		m.MaxStep = d.MaxStep
	}
	if m.StaminaMax == 0 {
		m.StaminaMax = d.StaminaMax
	}
	if m.StaminaDrain == 0 {
		m.StaminaDrain = d.StaminaDrain
	}
	if m.StaminaRegen == 0 {
		m.StaminaRegen = d.StaminaRegen
	}
	return m
}

func (m MoveConfig) validate() error {
	if m.WalkSpeed <= 0 || m.SprintSpeed <= 0 || m.JumpVelocity <= 0 || m.Gravity <= 0 {
		return errors.New("room: movement speeds and gravity must be positive")
	}
	if m.Radius <= 0 || m.Height <= 0 {
		return errors.New("room: player collision dimensions must be positive")
	}
	if m.MaxStep < 0 {
		return errors.New("room: max step must not be negative")
	}
	if m.StaminaMax <= 0 || m.StaminaDrain < 0 || m.StaminaRegen < 0 {
		return errors.New("room: invalid stamina parameters")
	}
	return nil
}

// InputLimits configures per-player input validation. All limits are evaluated
// in room-tick time so deterministic replays do not depend on wall clock.
type InputLimits struct {
	Burst             float64
	PerSecond         float64
	QueueCap          int
	MaxSeqJump        uint32
	MaxClientTickLead uint32
	MaxClientTickBack uint32
}

// DefaultInputLimits returns default anti-cheat/input constraints.
func DefaultInputLimits() InputLimits {
	return InputLimits{
		Burst:             90,
		PerSecond:         75,
		QueueCap:          64,
		MaxSeqJump:        10000,
		MaxClientTickLead: 3600,
		MaxClientTickBack: 60,
	}
}

func (l InputLimits) normalize() InputLimits {
	d := DefaultInputLimits()
	if l.Burst == 0 {
		l.Burst = d.Burst
	}
	if l.PerSecond == 0 {
		l.PerSecond = d.PerSecond
	}
	if l.QueueCap == 0 {
		l.QueueCap = d.QueueCap
	}
	if l.MaxSeqJump == 0 {
		l.MaxSeqJump = d.MaxSeqJump
	}
	if l.MaxClientTickLead == 0 {
		l.MaxClientTickLead = d.MaxClientTickLead
	}
	if l.MaxClientTickBack == 0 {
		l.MaxClientTickBack = d.MaxClientTickBack
	}
	return l
}

// ChatConfig configures authoritative text chat validation and rate limits.
// All values are tunable design parameters (see docs/dev/social.md).
type ChatConfig struct {
	// MaxLength is the maximum accepted message length in characters (runes).
	// Default 200.
	MaxLength int
	// RateBurst is the per-player, per-channel token bucket burst. Default 3.
	RateBurst float64
	// RatePerSecond is the per-player, per-channel sustained refill rate.
	// Default 1/s (tick-time deterministic).
	RatePerSecond float64
}

// DefaultChatConfig returns the default chat validation/rate parameters.
func DefaultChatConfig() ChatConfig {
	return ChatConfig{MaxLength: 200, RateBurst: 3, RatePerSecond: 1}
}

func (c ChatConfig) normalize() (ChatConfig, error) {
	d := DefaultChatConfig()
	if c.MaxLength == 0 {
		c.MaxLength = d.MaxLength
	}
	if c.RateBurst == 0 {
		c.RateBurst = d.RateBurst
	}
	if c.RatePerSecond == 0 {
		c.RatePerSecond = d.RatePerSecond
	}
	if c.MaxLength < 1 || c.MaxLength > 2000 {
		return c, fmt.Errorf("room: chat max length %d out of range", c.MaxLength)
	}
	if c.RateBurst < 1 || c.RatePerSecond <= 0 {
		return c, errors.New("room: invalid chat rate limits")
	}
	return c, nil
}

// MarkerConfig configures authoritative world markers (ping/目标点提示).
type MarkerConfig struct {
	// TTLSeconds is the marker lifetime in seconds (converted to ticks at
	// TickRate). Default 15s.
	TTLSeconds float64
	// CooldownTicks is the minimum ticks between placements by one player
	// (default 60 = 1s at 60Hz; 1 effectively allows one per tick).
	CooldownTicks uint32
	// MaxPerPlayer caps a player's active markers; placing beyond the cap
	// overwrites the oldest owned marker. Default 4.
	MaxPerPlayer int
	// MaxActive caps total active markers per room (stability bound). Default 128.
	MaxActive int
	// MaxRange limits the placement distance from the player in meters (0
	// disables the range check; default 600m).
	MaxRange float64
	// StateInterval is the tick cadence for periodic personalized MarkerState
	// frames (default 60 = 1Hz at 60Hz); changes force an immediate state.
	StateInterval uint32
}

// DefaultMarkerConfig returns default marker parameters (design parameters).
func DefaultMarkerConfig() MarkerConfig {
	return MarkerConfig{
		TTLSeconds:    15,
		CooldownTicks: 60,
		MaxPerPlayer:  4,
		MaxActive:     128,
		MaxRange:      600,
		StateInterval: 60,
	}
}

func (c MarkerConfig) normalize() (MarkerConfig, error) {
	d := DefaultMarkerConfig()
	if c.TTLSeconds == 0 {
		c.TTLSeconds = d.TTLSeconds
	}
	if c.CooldownTicks == 0 {
		c.CooldownTicks = d.CooldownTicks
	}
	if c.MaxPerPlayer == 0 {
		c.MaxPerPlayer = d.MaxPerPlayer
	}
	if c.MaxActive == 0 {
		c.MaxActive = d.MaxActive
	}
	if c.MaxRange == 0 {
		c.MaxRange = d.MaxRange
	}
	if c.StateInterval == 0 {
		c.StateInterval = d.StateInterval
	}
	if c.TTLSeconds < 0 || c.TTLSeconds > 3600 {
		return c, fmt.Errorf("room: marker ttl %.3f out of range", c.TTLSeconds)
	}
	if c.MaxPerPlayer < 1 || c.MaxPerPlayer > 64 {
		return c, fmt.Errorf("room: marker max per player %d out of range", c.MaxPerPlayer)
	}
	if c.MaxActive < 1 || c.MaxActive > 4096 {
		return c, fmt.Errorf("room: marker max active %d out of range", c.MaxActive)
	}
	if c.MaxRange < 0 {
		return c, errors.New("room: marker max range must not be negative")
	}
	return c, nil
}

// BotTuning configures server-authoritative AI bot behaviour. Zero fields use
// the default solo-playable ("normal/easy") tuning so existing rooms keep
// the exact baseline behaviour; compact fast modes can tune bots more active.
type BotTuning struct {
	SenseRange              float64
	AimErrorYaw             float64
	AimErrorPitch           float64
	GiveUpSeconds           float64
	ReactionMinSeconds      float64
	ReactionJitterSeconds   float64
	BurstCycleMinSeconds    float64
	BurstCycleJitterSeconds float64
	BurstOnMinSeconds       float64
	BurstOnJitterSeconds    float64
	SprintMinDistance       float64
	ObjectiveInsideRatio    float64
	// SpawnProtectionSeconds grants a freshly spawned human brief damage
	// immunity (cleared immediately when the player fires). Zero disables it
	// so legacy rooms keep their original behaviour.
	SpawnProtectionSeconds float64
	// SpawnSafeRadius expands each team's spawn object box so bots do not
	// target enemies still inside/near their own spawn (anti spawn-camping).
	// Zero disables it so legacy rooms keep their original behaviour.
	SpawnSafeRadius float64
}

// DefaultBotTuning returns the baseline bot AI parameters (docs/dev/solo-bots.md).
func DefaultBotTuning() BotTuning {
	return BotTuning{
		SenseRange:              botSenseRange,
		AimErrorYaw:             botAimErrorYaw,
		AimErrorPitch:           botAimErrorPitch,
		GiveUpSeconds:           botGiveUpSeconds,
		ReactionMinSeconds:      botReactionMinSec,
		ReactionJitterSeconds:   botReactionVarSec,
		BurstCycleMinSeconds:    botBurstCycleMin,
		BurstCycleJitterSeconds: botBurstCycleVar,
		BurstOnMinSeconds:       botBurstOnMin,
		BurstOnJitterSeconds:    botBurstOnVar,
		SprintMinDistance:       botSprintMinDist,
		ObjectiveInsideRatio:    0.35,
	}
}

// Normalize fills zero fields with defaults and validates bounds.
func (t BotTuning) Normalize() (BotTuning, error) {
	d := DefaultBotTuning()
	if t.SenseRange == 0 {
		t.SenseRange = d.SenseRange
	}
	if t.AimErrorYaw == 0 {
		t.AimErrorYaw = d.AimErrorYaw
	}
	if t.AimErrorPitch == 0 {
		t.AimErrorPitch = d.AimErrorPitch
	}
	if t.GiveUpSeconds == 0 {
		t.GiveUpSeconds = d.GiveUpSeconds
	}
	if t.ReactionMinSeconds == 0 {
		t.ReactionMinSeconds = d.ReactionMinSeconds
	}
	if t.ReactionJitterSeconds == 0 {
		t.ReactionJitterSeconds = d.ReactionJitterSeconds
	}
	if t.BurstCycleMinSeconds == 0 {
		t.BurstCycleMinSeconds = d.BurstCycleMinSeconds
	}
	if t.BurstCycleJitterSeconds == 0 {
		t.BurstCycleJitterSeconds = d.BurstCycleJitterSeconds
	}
	if t.BurstOnMinSeconds == 0 {
		t.BurstOnMinSeconds = d.BurstOnMinSeconds
	}
	if t.BurstOnJitterSeconds == 0 {
		t.BurstOnJitterSeconds = d.BurstOnJitterSeconds
	}
	if t.SprintMinDistance == 0 {
		t.SprintMinDistance = d.SprintMinDistance
	}
	if t.ObjectiveInsideRatio == 0 {
		t.ObjectiveInsideRatio = d.ObjectiveInsideRatio
	}
	if t.SenseRange < 5 || t.SenseRange > 500 {
		return t, fmt.Errorf("room: bot sense range %.2f out of range", t.SenseRange)
	}
	if t.AimErrorYaw < 0 || t.AimErrorYaw > 1 || t.AimErrorPitch < 0 || t.AimErrorPitch > 1 {
		return t, errors.New("room: bot aim error out of range")
	}
	if t.GiveUpSeconds < 0 || t.GiveUpSeconds > 120 {
		return t, fmt.Errorf("room: bot give-up %.2f out of range", t.GiveUpSeconds)
	}
	if t.ReactionMinSeconds < 0 || t.ReactionMinSeconds > 10 || t.ReactionJitterSeconds < 0 || t.ReactionJitterSeconds > 10 {
		return t, errors.New("room: bot reaction timing out of range")
	}
	if t.BurstCycleMinSeconds <= 0 || t.BurstCycleMinSeconds > 30 || t.BurstCycleJitterSeconds < 0 || t.BurstCycleJitterSeconds > 30 {
		return t, errors.New("room: bot burst cycle out of range")
	}
	if t.BurstOnMinSeconds <= 0 || t.BurstOnMinSeconds > 30 || t.BurstOnJitterSeconds < 0 || t.BurstOnJitterSeconds > 30 {
		return t, errors.New("room: bot burst duration out of range")
	}
	if t.SprintMinDistance < 0 || t.SprintMinDistance > 500 {
		return t, errors.New("room: bot sprint distance out of range")
	}
	if t.ObjectiveInsideRatio < 0.05 || t.ObjectiveInsideRatio > 1 {
		return t, fmt.Errorf("room: bot objective inside ratio %.2f out of range", t.ObjectiveInsideRatio)
	}
	if t.SpawnProtectionSeconds < 0 || t.SpawnProtectionSeconds > 10 {
		return t, fmt.Errorf("room: spawn protection %.2f out of range", t.SpawnProtectionSeconds)
	}
	if t.SpawnSafeRadius < 0 || t.SpawnSafeRadius > 100 {
		return t, fmt.Errorf("room: spawn safe radius %.2f out of range", t.SpawnSafeRadius)
	}
	return t, nil
}

// Config configures a Room simulation instance.
type Config struct {
	Name    string
	Seed    int64
	MapPath string
	// World overrides MapPath when non-nil (used by tests/custom maps).
	World *mapcollision.World
	// WeaponsPath optionally overrides shared/data/weapons.json.
	WeaponsPath string
	// AttachmentsPath optionally overrides shared/data/attachments.json.
	AttachmentsPath string
	// RulesPath optionally loads shared/data/rules.json for Conquest rules.
	// Rules fields act as non-zero overrides on top of the file/defaults.
	RulesPath string
	// DestructionPath optionally overrides shared/data/destruction.json.
	// Destruction fields act as non-zero overrides on top of the file/defaults.
	DestructionPath string
	// ClassesPath optionally overrides shared/data/classes.json (five-class
	// definitions, weapon pools, armor/gadgets/passives).
	ClassesPath string
	// MedicalPath optionally overrides shared/data/medical.json (T20 medical
	// design parameters). Medical fields act as non-zero overrides on top.
	MedicalPath string
	// EngineerPath optionally overrides shared/data/engineer.json (T23 RPG-7
	// variants and repair tool parameters).
	EngineerPath string
	// VehiclesDamagePath optionally overrides shared/data/vehicles-damage.json
	// (T23 generic L-Armor/H-Armor damage table).
	VehiclesDamagePath string
	// PlaceablesPath optionally overrides shared/data/placeables.json (T24
	// C4/mine/fortification design parameters and class permissions).
	PlaceablesPath string
	// SpecialEquipmentPath optionally overrides
	// shared/data/special-equipment.json (T25 assault/support equipment).
	SpecialEquipmentPath string
	// Special optionally overrides the loaded T25 special equipment config.
	Special *special.Config
	// ReconPath optionally overrides shared/data/recon.json (T26 Recon).
	ReconPath string
	// Recon optionally overrides the loaded T26 recon config.
	Recon *recon.Config
	// Engineer optionally overrides the loaded engineer tool configuration.
	Engineer *engineer.Config
	// VehicleDamage optionally overrides the loaded vehicle damage table.
	VehicleDamage *vehicles.DamageTable

	Move        MoveConfig
	Input       InputLimits
	Combat      combat.Config
	Rules       rules.Config
	Medical     medical.Config
	Destruction destruction.Config
	// Placeables supplies non-zero overrides on top of placeables.json/defaults.
	Placeables placeables.Config
	// Vehicles configures T30 ground vehicles (enter range, respawn cooldown,
	// state cadence, optional type-definition overrides).
	Vehicles vehicles.Config
	// MatchStateInterval is the tick cadence for personalized MatchState
	// frames (default 6 = 10Hz at 60Hz); state changes also force a send.
	MatchStateInterval uint32
	// SquadStateInterval is the tick cadence for personalized SquadState
	// frames (default 6 = 10Hz at 60Hz); membership changes force a send.
	SquadStateInterval uint32
	// MedicalStateInterval is the tick cadence for personalized MedicalState
	// frames (default 6 = 10Hz at 60Hz); state changes force a send.
	MedicalStateInterval uint32
	// SquadMaxMembers overrides the per-squad cap (default 8).
	SquadMaxMembers int
	// Chat configures authoritative text chat validation/rate limits.
	Chat ChatConfig
	// Marker configures authoritative world markers (TTL, cooldown, visibility).
	Marker MarkerConfig

	// Placeholders spawns deterministic non-session placeholder entities
	// (used by the T12 256-entity render benchmark / wind tunnel). They are
	// replicated in snapshots/AOI exactly like player entities but accept no
	// inputs and emit no authority state to clients.
	Placeholders int

	// BotFillPerTeam enables official-room bot auto-fill: each team is kept at
	// up to N server-authoritative AI bots, yielding slots as human players
	// join that team (0 disables auto-fill). Bots use the same input,
	// movement, combat, capture, respawn and rules paths as human players.
	BotFillPerTeam int

	// BotTuning overrides the bot AI personality/aggression. Zero fields use
	// DefaultBotTuning (baseline official-room behaviour).
	BotTuning BotTuning

	TickRate         int
	StateAckInterval uint32 // ticks between authority state frames per player
	// SnapshotInterval is retained for backward compatibility; AOI snapshot
	// cadence is configured through AOI (NearHz/FarHz/KeyframeInterval).
	SnapshotInterval uint32
	// AOI configures interest management and snapshot cadence.
	AOI aoi.Config
}

func (c Config) normalize() (Config, error) {
	if c.Name == "" {
		c.Name = "room-1"
	}
	if c.TickRate == 0 {
		c.TickRate = 60
	}
	if c.TickRate < 1 || c.TickRate > 240 {
		return c, fmt.Errorf("room: tick rate %d out of range", c.TickRate)
	}
	if c.Placeholders < 0 || c.Placeholders > 1024 {
		return c, fmt.Errorf("room: placeholder count %d out of range", c.Placeholders)
	}
	if c.BotFillPerTeam < 0 || c.BotFillPerTeam > 64 {
		return c, fmt.Errorf("room: bot fill per team %d out of range", c.BotFillPerTeam)
	}
	botTuning, err := c.BotTuning.Normalize()
	if err != nil {
		return c, err
	}
	c.BotTuning = botTuning
	c.Move = c.Move.normalize()
	if err := c.Move.validate(); err != nil {
		return c, err
	}
	c.Input = c.Input.normalize()
	if c.Input.Burst < 1 || c.Input.PerSecond <= 0 || c.Input.QueueCap < 1 {
		return c, errors.New("room: invalid input limits")
	}
	if c.WeaponsPath != "" && c.Combat.WeaponsPath == "" && c.Combat.Registry == nil {
		c.Combat.WeaponsPath = c.WeaponsPath
	}
	if c.AttachmentsPath != "" && c.Combat.AttachmentsPath == "" && c.Combat.Attachments == nil {
		c.Combat.AttachmentsPath = c.AttachmentsPath
	}
	combatCfg, err := c.Combat.Normalize()
	if err != nil {
		return c, fmt.Errorf("room.Combat: %w", err)
	}
	c.Combat = combatCfg
	rulesCfg := rules.DefaultConfig()
	if c.RulesPath != "" {
		loaded, err := rules.LoadConfigFile(c.RulesPath)
		if err != nil {
			return c, err
		}
		rulesCfg = loaded
	}
	rulesCfg = rulesCfg.Overlay(c.Rules)
	normalizedRules, err := rulesCfg.Normalize()
	if err != nil {
		return c, fmt.Errorf("room.Rules: %w", err)
	}
	c.Rules = normalizedRules
	medCfg := medical.DefaultConfig()
	if c.MedicalPath != "" {
		loaded, err := medical.LoadConfigFile(c.MedicalPath)
		if err != nil {
			return c, err
		}
		medCfg = loaded
	} else if path := medical.FindConfigPath(); path != "" {
		loaded, err := medical.LoadConfigFile(path)
		if err != nil {
			return c, fmt.Errorf("room medical config: %w", err)
		}
		medCfg = loaded
	}
	medCfg = medCfg.Overlay(c.Medical)
	normalizedMedical, err := medCfg.Normalize()
	if err != nil {
		return c, fmt.Errorf("room.Medical: %w", err)
	}
	c.Medical = normalizedMedical
	destCfg := destruction.DefaultConfig()
	if c.DestructionPath != "" {
		loaded, err := destruction.LoadConfigFile(c.DestructionPath)
		if err != nil {
			return c, err
		}
		destCfg = loaded
	} else if path := destruction.FindConfigPath(); path != "" {
		loaded, err := destruction.LoadConfigFile(path)
		if err != nil {
			return c, fmt.Errorf("room destruction config: %w", err)
		}
		destCfg = loaded
	}
	destCfg = destCfg.Overlay(c.Destruction)
	normalizedDest, err := destCfg.Normalize()
	if err != nil {
		return c, fmt.Errorf("room.Destruction: %w", err)
	}
	c.Destruction = normalizedDest
	placeablesCfg := placeables.DefaultConfig()
	if c.PlaceablesPath != "" {
		loaded, err := placeables.LoadConfigFile(c.PlaceablesPath)
		if err != nil {
			return c, err
		}
		placeablesCfg = loaded
	} else if path := placeables.FindConfigPath(); path != "" {
		loaded, err := placeables.LoadConfigFile(path)
		if err != nil {
			return c, fmt.Errorf("room placeables config: %w", err)
		}
		placeablesCfg = loaded
	}
	placeablesCfg = placeablesCfg.Overlay(c.Placeables)
	normalizedPlaceables, err := placeablesCfg.Normalize()
	if err != nil {
		return c, fmt.Errorf("room.Placeables: %w", err)
	}
	c.Placeables = normalizedPlaceables
	if c.Special == nil {
		path := c.SpecialEquipmentPath
		if path == "" {
			path = special.FindConfigPath()
		}
		if path == "" {
			c.Special = special.DefaultConfig()
		} else {
			loaded, err := special.LoadConfigFile(path)
			if err != nil {
				return c, fmt.Errorf("room.Special: %w", err)
			}
			c.Special = loaded
			c.SpecialEquipmentPath = path
		}
	}
	if c.Recon == nil {
		path := c.ReconPath
		if path == "" {
			path = recon.FindConfigPath()
		}
		if path == "" {
			c.Recon = recon.DefaultConfig()
		} else {
			loaded, err := recon.LoadConfigFile(path)
			if err != nil {
				return c, fmt.Errorf("room.Recon: %w", err)
			}
			c.Recon = loaded
			c.ReconPath = path
		}
	}
	vehicleCfg, err := c.Vehicles.Normalize()
	if err != nil {
		return c, fmt.Errorf("room.Vehicles: %w", err)
	}
	c.Vehicles = vehicleCfg
	if c.Engineer == nil {
		path := c.EngineerPath
		if path == "" {
			path = engineer.DefaultEngineerPath()
		}
		if path == "" {
			return c, errors.New("room: engineer configuration not found")
		}
		eng, err := engineer.LoadConfigFile(path)
		if err != nil {
			return c, fmt.Errorf("room.Engineer: %w", err)
		}
		c.Engineer = eng
		c.EngineerPath = path
	}
	if c.VehicleDamage == nil {
		path := c.VehiclesDamagePath
		if path == "" {
			path = vehicles.DefaultDamageTablePath()
		}
		if path == "" {
			c.VehicleDamage = vehicles.DefaultDamageTable()
		} else {
			dt, err := vehicles.LoadDamageTableFile(path)
			if err != nil {
				return c, fmt.Errorf("room.VehicleDamage: %w", err)
			}
			c.VehicleDamage = dt
			c.VehiclesDamagePath = path
		}
	}
	if c.MatchStateInterval == 0 {
		c.MatchStateInterval = 6
	}
	if c.SquadStateInterval == 0 {
		c.SquadStateInterval = 6
	}
	if c.MedicalStateInterval == 0 {
		c.MedicalStateInterval = 6
	}
	if c.SquadMaxMembers <= 0 {
		c.SquadMaxMembers = 8
	}
	if c.SquadMaxMembers > 8 {
		return c, fmt.Errorf("room: squad max members %d exceeds 8", c.SquadMaxMembers)
	}
	chatCfg, err := c.Chat.normalize()
	if err != nil {
		return c, err
	}
	c.Chat = chatCfg
	markerCfg, err := c.Marker.normalize()
	if err != nil {
		return c, err
	}
	c.Marker = markerCfg
	if c.StateAckInterval == 0 {
		c.StateAckInterval = 3
	}
	if c.SnapshotInterval == 0 {
		c.SnapshotInterval = 6
	}
	normalizedAOI, err := c.AOI.Normalize()
	if err != nil {
		return c, fmt.Errorf("room.AOI: %w", err)
	}
	c.AOI = normalizedAOI
	if c.World == nil {
		path := c.MapPath
		if path == "" {
			path = DefaultMapPath()
		}
		if path == "" {
			return c, errors.New("room: collision map path not found")
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return c, fmt.Errorf("room: read collision map %s: %w", path, err)
		}
		w, err := mapcollision.LoadCollision(data)
		if err != nil {
			return c, fmt.Errorf("room: load collision map %s: %w", path, err)
		}
		c.MapPath = path
		c.World = w
	}
	return c, nil
}

// FindMapPath locates shared/maps/<mapID>/baked/collision.json across common
// working directories and source-tree layouts. Map IDs are validated to avoid
// path traversal when configured through environment variables.
func FindMapPath(mapID string) string {
	if mapID == "" || filepath.Base(mapID) != mapID || mapID == "." || mapID == ".." {
		return ""
	}
	rel := filepath.Join("shared", "maps", mapID, "baked", "collision.json")
	candidates := []string{
		rel,
		filepath.Join("..", rel),
		filepath.Join("..", "..", rel),
		filepath.Join("..", "..", "..", rel),
		filepath.Join("/app", rel),
	}
	if _, file, _, ok := runtime.Caller(0); ok {
		root := filepath.Dir(file)
		for i := 0; i < 4; i++ {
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

// DefaultMapPath locates the baked training-400m collision package.
func DefaultMapPath() string {
	return FindMapPath("training-400m")
}

// SpawnZone is a normalized spawn description derived from the baked package.
type SpawnZone struct {
	Team   uint8
	Min    mapbake.Vec3
	Max    mapbake.Vec3
	Points []mapbake.Vec3
}
