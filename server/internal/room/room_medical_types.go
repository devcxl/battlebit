package room

import "github.com/devcxl/battlebit/server/internal/mapbake"

// MedicalRejectRecord is one audited rejected medical action.
type MedicalRejectRecord struct {
	Tick     uint32
	PlayerID uint32
	Action   uint32
	TargetID uint32
	Reason   string
}

// PlacedKit is one authoritative deployed healing pack (Medic Kit placement).
type PlacedKit struct {
	ID          uint32
	OwnerID     uint32
	Team        uint8
	Pos         mapbake.Vec3
	Health      uint16
	MaxHealth   uint16
	Radius      float64
	HealPerSec  float64
	ExpireTick  uint32
	HealAccum   float64
	CreatedTick uint32
}

// SpawnBeacon is a captain/squad spawn beacon data structure reserved for
// T28 integration (and usable by tests/demo config today).
type SpawnBeacon struct {
	ID         string
	Team       uint8
	SquadID    string // empty = team-wide beacon
	Pos        mapbake.Vec3
	Yaw        float64
	Health     int
	MaxHealth  int
	Destroyed  bool
	ExpireTick uint32 // 0 = no expiry
}

// VehicleSpawnPoint is a vehicle respawn anchor reserved for T30 integration.
type VehicleSpawnPoint struct {
	ID        string
	Team      uint8
	Pos       mapbake.Vec3
	Yaw       float64
	Available bool
	Reason    string
	Capacity  int // 0 = unlimited/unspecified
}

// SpawnPlayerInfo is a read-only view of a player for spawn providers.
type SpawnPlayerInfo struct {
	ID             uint32
	Team           uint8
	Dead           bool
	Downed         bool
	Pos            mapbake.Vec3
	Yaw            float64
	Dragging       bool
	DraggedBy      uint32
	Reviving       bool
	LastCombatTick uint32
}

// SpawnContext is handed to every registered SpawnProvider. It contains only
// read-only room snapshots so providers never acquire the room lock.
type SpawnContext struct {
	Tick           uint32
	RequesterID    uint32
	Team           uint8
	SquadID        string
	SquadMemberIDs []uint32
	Players        map[uint32]SpawnPlayerInfo
	Points         []rulesPointView
	Beacons        []SpawnBeacon
	Vehicles       []VehicleSpawnPoint
	MedicalConfig  MedicalSpawnConfig
}

// rulesPointView is a minimal read-only control point view for providers.
type rulesPointView struct {
	ID          string
	Owner       uint8
	SpawnLocked bool
	X, Y, Z     float64
	Radius      float64
}

// MedicalSpawnConfig carries spawn-related medical/lifecycle config.
type MedicalSpawnConfig struct {
	SquadCombatBlockSeconds float64
	SquadBlockWhileBusy     bool
	BeaconDemo              bool
	VehicleDemo             bool
	WorldHeight             func(x, z float64) float64
}

// SpawnProvider is the extension point for respawn point sources. T28
// (captain beacon) and T30 (vehicle) register providers without modifying the
// base/control-point/squad logic. Providers must be deterministic and must not
// call Room methods that acquire the room lock.
type SpawnProvider interface {
	Kind() uint8
	Options(ctx SpawnContext) []SpawnOption
}

// SpawnProviderFunc adapts a function into a SpawnProvider.
type SpawnProviderFunc struct {
	ProviderKind uint8
	Fn           func(SpawnContext) []SpawnOption
}

func (f SpawnProviderFunc) Kind() uint8 { return f.ProviderKind }
func (f SpawnProviderFunc) Options(ctx SpawnContext) []SpawnOption {
	if f.Fn == nil {
		return nil
	}
	return f.Fn(ctx)
}
