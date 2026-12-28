package protocol

import (
	"bytes"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

type goldenFile struct {
	ProtocolVersion uint32         `json:"protocolVersion"`
	Vectors         []goldenVector `json:"vectors"`
}

type goldenVector struct {
	Name       string          `json:"name"`
	Kind       string          `json:"kind"`
	Value      json.RawMessage `json:"value"`
	Baseline   json.RawMessage `json:"baseline,omitempty"`
	EncodedHex string          `json:"encodedHex"`
}

func goldenPath(t *testing.T) string {
	t.Helper()
	_, file, _, ok := runtime.Caller(0)
	if !ok {
		t.Fatal("cannot resolve runtime caller for golden path")
	}
	return filepath.Join(filepath.Dir(file), "..", "..", "..", "shared", "protocol", "golden.json")
}

func mustRaw(t *testing.T, v any) json.RawMessage {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatalf("marshal golden value: %v", err)
	}
	return b
}

func goldenSourceVectors(t *testing.T) []goldenVector {
	t.Helper()
	keyframeEntities := []EntityState{
		{
			ID: 1, Pos: Vec3{X: 10.25, Y: 1.5, Z: -20.75},
			Yaw: math.Pi / 2, Pitch: -20 * math.Pi / 180,
			Vel:    Vec3{X: 1.5, Y: 0, Z: -2.25},
			Health: 100, Armor: 50, Team: 1, Anim: 2, Flags: 0x0101,
		},
		{
			ID: 300, Pos: Vec3{X: -5.125, Y: 0, Z: 100},
			Yaw: -math.Pi / 2, Pitch: 20 * math.Pi / 180,
			Vel:    Vec3{X: 0, Y: 0, Z: 0},
			Health: 25, Armor: 0, Team: 2, Anim: 4, Flags: 0x0002,
		},
		{
			ID: 900, Pos: Vec3{X: 0, Y: 0, Z: 0},
			Yaw: 0, Pitch: 0, Vel: Vec3{X: 0, Y: 0, Z: 0},
			Health: 0, Armor: 0, Team: 0, Anim: 0, Flags: 0,
		},
	}
	keyframe := Snapshot{Tick: 100, Entities: keyframeEntities, Removed: []uint32{}}
	deltaEntities := []EntityState{
		{
			ID: 1, Pos: Vec3{X: 12.5, Y: 2.0, Z: -24.0},
			Yaw: 0, Pitch: 10 * math.Pi / 180,
			Vel:    Vec3{X: 1.5, Y: 0, Z: -2.25},
			Health: 80, Armor: 50, Team: 1, Anim: 3, Flags: 0x0101,
		},
		{
			ID: 777, Pos: Vec3{X: 3.0, Y: 0.5, Z: 7.25},
			Yaw: -math.Pi / 2, Pitch: 0.1,
			Vel:    Vec3{X: 0, Y: 1.25, Z: 0},
			Health: 100, Armor: 25, Team: 1, Anim: 1, Flags: 0x0004,
		},
		keyframeEntities[2],
	}
	delta := Snapshot{Tick: 101, Entities: deltaEntities, Removed: []uint32{300}}

	inputForward := ClientInput{Seq: 1, ClientTick: 60, MoveX: 0, MoveZ: -1, Yaw: 0, Pitch: 0, Buttons: ButtonFire}
	inputLook := ClientInput{
		Seq: 2, ClientTick: 120, MoveX: 0.5, MoveZ: -0.5,
		Yaw: math.Pi / 2, Pitch: 20 * math.Pi / 180,
		Buttons: ButtonSprint | ButtonJump,
	}
	inputCombat := ClientInput{
		Seq: 3, ClientTick: 180, MoveX: 0, MoveZ: 0,
		Yaw: -0.05, Pitch: 0.01,
		Buttons: ButtonFire | ButtonADS | ButtonReload | ButtonSwitchWeapon | ButtonWeaponSlot2,
	}
	handshake := Handshake{
		Version: 1, AccessToken: "test-access-token", ClientVersion: "0.2.0",
		Capabilities: 7, Nonce: 42,
	}
	handshakeJoin := Handshake{
		Version: 1, AccessToken: "test-access-token", ClientVersion: "0.2.0",
		Capabilities: 7, Nonce: 42, RoomID: "room-1",
	}
	handshakeLoadout := Handshake{
		Version: 1, AccessToken: "test-access-token", ClientVersion: "0.2.0",
		Capabilities: 7, Nonce: 42, RoomID: "room-1",
		ClassID: "medic", Primary: "mp7", Secondary: "m9", Gadget: "medic_kit", Armor: "standard",
	}
	handshakeLoadoutAttachments := Handshake{
		Version: 1, AccessToken: "test-access-token", ClientVersion: "0.2.0",
		Capabilities: 7, Nonce: 42, RoomID: "room-1",
		ClassID: "assault", Primary: "m4a1", Secondary: "m9", Gadget: "sledge_hammer", Armor: "heavy",
		Attachments: "primary=red_dot,primary=suppressor,secondary=laser_sight",
	}
	loadoutReq := LoadoutRequest{
		ClassID: "engineer", Primary: "scorpion_evo", Secondary: "m9", Gadget: "repair_tool", Armor: "standard",
	}
	loadoutReqAttachments := LoadoutRequest{
		ClassID: "assault", Primary: "m4a1", Secondary: "m9", Gadget: "sledge_hammer", Armor: "heavy",
		Attachments: "primary=extended_mag,primary=compensator",
	}
	loadoutState := LoadoutState{
		Accepted: true, ClassID: "medic", Primary: "mp7", Secondary: "m9", Gadget: "medic_kit", Armor: "standard",
		Bandages: 20, MaxArmor: 30, MaxHealth: 100, MoveSpeedMultiplier: 1.0,
		DamageReduction: 0.07, IsCaptain: true, PlayerID: 7, Applied: true,
	}
	loadoutStateAttachments := LoadoutState{
		Accepted: true, ClassID: "assault", Primary: "m4a1", Secondary: "m9", Gadget: "sledge_hammer", Armor: "heavy",
		Bandages: 6, MaxArmor: 50, MaxHealth: 100, MoveSpeedMultiplier: 1.0,
		DamageReduction: 0.12, IsCaptain: false, PlayerID: 8, Applied: true,
		Attachments: "primary=extended_mag,primary=compensator",
	}
	eventLoadout := Event{
		Kind: EventPlayerLoadoutChanged, Tick: 12348, ActorID: 7,
		Text: "medic", Param1: 121, Param2: 143, Value: 30,
	}
	ackJoin := HandshakeAck{
		Accepted: true, ErrorCode: ErrorOK, ProtocolVersion: 1,
		Message: "ok", ServerTimeMs: 1704067200000, RoomID: "room-1",
	}
	ackJoinMap := HandshakeAck{
		Accepted: true, ErrorCode: ErrorOK, ProtocolVersion: 1,
		Message: "ok", ServerTimeMs: 1704067200000, RoomID: "room-1",
		MapID: "saltline-2km",
	}
	ackQueued := HandshakeAck{
		Accepted: true, ErrorCode: ErrorOK, ProtocolVersion: 1,
		Message: "queued", ServerTimeMs: 1704067200000,
		Queued: true, QueuePosition: 3,
	}
	ackOK := HandshakeAck{
		Accepted: true, ErrorCode: ErrorOK, ProtocolVersion: 1,
		Message: "ok", ServerTimeMs: 1704067200000,
	}
	ackMismatch := HandshakeAck{
		Accepted: false, ErrorCode: ErrorProtocolVersionMismatch, ProtocolVersion: 1,
		Message: "protocol version mismatch: client=2 server=1", ServerTimeMs: 1704067200000,
	}
	eventShot := Event{
		Kind: EventShotFired, Tick: 12345, ActorID: 42, TargetID: 7,
		Param1: 47, Param2: 3, Value: 12.5,
	}
	eventChat := Event{Kind: EventChat, Tick: 12346, ActorID: 42, Text: "hello 世界"}
	eventImpact := Event{
		Kind: EventBulletImpact, Tick: 12347, ActorID: 42, TargetID: 7,
		Text: "player", Param1: 1, Param2: 1, Value: 12.5,
		PosX: 1.5, PosY: 1.4, PosZ: -100.25,
	}
	errMsg := ErrorMessage{Code: ErrorProtocolVersionMismatch, Message: "protocol version mismatch"}
	snapshotAck := SnapshotAck{Tick: 101, Flags: SnapshotAckFlagKeyframeRequest}
	authority := AuthorityState{
		Tick: 1234, PlayerID: 7, LastProcessedSeq: 4321,
		Pos: Vec3{X: 12.5, Y: 0.4, Z: -33.25},
		Vel: Vec3{X: 0, Y: 0, Z: -4.5},
		Yaw: 0, Pitch: 10 * math.Pi / 180,
		Flags: AuthorityFlagGrounded | AuthorityFlagSprinting, Stamina: 77,
	}

	deltaBytes, err := EncodeSnapshotDelta(keyframe, delta)
	if err != nil {
		t.Fatalf("encode delta: %v", err)
	}
	voiceSpatial := goldenVoiceValue{
		Channel:    VoiceChannelSpatial,
		FrameType:  VoiceFrameOpus,
		Seq:        100,
		Timestamp:  48000 + 960,
		SpeakerID:  7,
		PayloadHex: "f8fffe0102",
	}
	voiceSquad := goldenVoiceValue{
		Channel:    VoiceChannelSquad,
		FrameType:  VoiceFrameOpus,
		Seq:        65530,
		Timestamp:  4294960000,
		SpeakerID:  42,
		PayloadHex: "00",
	}
	voiceSpatialBytes, err := EncodeVoiceFrame(voiceSpatial.toFrame(t))
	if err != nil {
		t.Fatalf("encode voice spatial: %v", err)
	}
	voiceSquadBytes, err := EncodeVoiceFrame(voiceSquad.toFrame(t))
	if err != nil {
		t.Fatalf("encode voice squad: %v", err)
	}
	matchState := MatchState{
		Status:          MatchStatusRunning,
		BlueTickets:     500,
		RedTickets:      432.5,
		TimeRemainingMs: 1200000,
		ElapsedMs:       600000,
		DurationMs:      1800000,
		Winner:          0,
		Reason:          "",
		Points: []CapturePointState{
			{
				ID: "A", Owner: 1, Progress: 0.5, ProgressTeam: 1, SpawnLocked: true,
				PosX: -500, PosY: 1.5, PosZ: -420, Radius: 70, Name: "Harbor",
			},
			{
				ID: "B", Owner: 2, Progress: 0, ProgressTeam: 0, SpawnLocked: false,
				PosX: -120, PosY: 0, PosZ: 120, Radius: 65, Name: "Quarry",
			},
		},
		Spawns: []SpawnOption{
			{ID: "base", Kind: SpawnKindBase, Available: true, Locked: false},
			{ID: "cp:A", Kind: SpawnKindControlPoint, Available: false, Locked: true},
		},
		Dead:               true,
		RespawnRemainingMs: 3200,
		CanRespawn:         false,
		Team:               1,
		Tick:               1234,
	}
	respawnReq := RespawnRequest{SpawnID: "cp:A"}
	eventPartDamaged := Event{
		Kind: EventPartDamaged, Tick: 555, ActorID: 7,
		Text: "house-1/wall-east", Param1: 3, Param2: 320, Value: 180,
		PosX: 6, PosY: 2.5, PosZ: 0,
	}
	eventPartDestroyed := Event{
		Kind: EventPartDestroyed, Tick: 556, ActorID: 7,
		Text: "house-1/wall-east", Param1: 3, Param2: 0, Value: 320,
		PosX: 6, PosY: 2.5, PosZ: 0,
	}
	eventCollapsed := Event{
		Kind: EventStructureCollapsed, Tick: 557, ActorID: 7,
		Text: "house-1", Param1: uint32(1), Param2: 2, Value: 0.6,
	}
	destructionState := DestructionState{
		Tick:       557,
		PartStates: []uint8{0, 1, 2, 3, 1, 0},
		PartHP:     []uint32{500, 320, 0, 0, 210, 150},
		Rubble: []RubbleBox{
			{ID: "rubble/house-1/0", InstanceID: "house-1", MinX: -6, MinY: 0, MinZ: -5, MaxX: 6, MaxY: 1.5, MaxZ: 5},
		},
	}
	destructionBytes, err := EncodeDestructionState(destructionState)
	if err != nil {
		t.Fatalf("encode destruction state: %v", err)
	}
	squadState := SquadState{
		Tick:     1234,
		SquadID:  "blue-1",
		Team:     1,
		LeaderID: 7,
		Members: []SquadMember{
			{
				PlayerID: 7, Team: 1, Leader: true, Alive: true, Health: 100,
				PosX: 12.5, PosY: 0.5, PosZ: -33.25, Yaw: 0.75, ClassID: "medic",
			},
			{
				PlayerID: 9, Team: 1, Leader: false, Alive: false, Downed: true, Health: 0,
				PosX: -4, PosY: 1, PosZ: 8, Yaw: -1.5, ClassID: "assault",
			},
		},
		Squads: []SquadSummary{
			{ID: "blue-1", Team: 1, LeaderID: 7, MemberCount: 2, MaxMembers: 8, Full: false},
			{ID: "blue-2", Team: 1, LeaderID: 11, MemberCount: 8, MaxMembers: 8, Full: true},
		},
	}
	squadRequest := SquadRequest{Action: SquadActionJoin, SquadID: "blue-1"}
	medicalRequest := MedicalRequest{Action: MedicalActionRevive, TargetID: 9}
	medicalState := MedicalState{
		Tick: 1234, PlayerID: 7, Downed: true, Health: 0, MaxHealth: 100,
		BleedingRemainingMs: 21500, Bandages: 19, MaxBandages: 20,
		BandageCooldownMs: 500, Action: MedicalActionNone,
		BeingRevivedBy: 9, ReviveProgress: 0.5,
		DraggedBy: 11, MedicKitActive: true, MedicKitRemainingMs: 8000,
		MedicKitCooldownMs: 12000, MedicKitPlaceCooldownMs: 3000,
		Kits: []MedicalKitState{
			{ID: 3, OwnerID: 11, Team: 1, PosX: 1.5, PosY: 0.5, PosZ: -2.25, Health: 80, MaxHealth: 100, RemainingMs: 15000, Radius: 5},
		},
		CanGiveUp: true,
	}
	eventDowned := Event{
		Kind: EventPlayerDowned, Tick: 1240, ActorID: 3, TargetID: 7,
		Param1: 121, Param2: 1, Value: 34,
	}
	eventRevived := Event{
		Kind: EventPlayerRevived, Tick: 1260, ActorID: 9, TargetID: 7,
		Param1: 19, Value: 50,
	}
	eventMedicalDenied := Event{
		Kind: EventMedicalDenied, Tick: 1261, ActorID: 7, TargetID: 0,
		Text: "downed", Param1: MedicalActionBandageSelf,
	}
	beaconRequest := BeaconRequest{Action: BeaconActionPlace, HasPos: true, PosX: 12.5, PosY: 0.5, PosZ: -33.25}
	beaconState := BeaconState{
		Tick: 1234, CooldownRemainingMs: 45000, CooldownTotalMs: 120000,
		CanPlace: false, HasActiveBeacon: true, ActiveBeaconID: "blue-1-1",
		Beacons: []BeaconInfo{{
			ID: "blue-1-1", SquadID: "blue-1", Team: 1, OwnerID: 7,
			PosX: 12.5, PosY: 0.5, PosZ: -33.25, Yaw: 0.75,
			Health: 70, MaxHealth: 150, RemainingMs: 0,
		}},
	}
	eventBeaconPlaced := Event{
		Kind: EventBeaconPlaced, Tick: 1240, ActorID: 7, Text: "blue-1-1",
		Param1: 1, Param2: 150, PosX: 12.5, PosY: 0.5, PosZ: -33.25,
	}
	eventBeaconDestroyed := Event{
		Kind: EventBeaconDestroyed, Tick: 1300, ActorID: 9, Text: "blue-1-1",
		Param1: 1, Param2: 150, PosX: 12.5, PosY: 0.5, PosZ: -33.25,
	}
	eventBeaconDenied := Event{
		Kind: EventBeaconDenied, Tick: 1301, ActorID: 7,
		Text: "cooldown", Param1: BeaconActionPlace, Param2: 45000,
	}
	matchStateMed := MatchState{
		Status: 1, BlueTickets: 498, RedTickets: 500, TimeRemainingMs: 9000, ElapsedMs: 1000, DurationMs: 10000,
		Points: []CapturePointState{
			{ID: "A", Owner: 1, SpawnLocked: true, PosX: 1, PosY: 2, PosZ: 3, Radius: 10, Name: "Harbor"},
		},
		Spawns: []SpawnOption{
			{ID: "base", Kind: SpawnKindBase, Available: true, Name: "基地"},
			{ID: "cp:A", Kind: SpawnKindControlPoint, Available: false, Locked: true, Reason: "spawn_locked", Name: "据点 A"},
			{ID: "squad:9", Kind: SpawnKindSquadMember, Available: true, Name: "队友 #9"},
			{ID: "beacon:demo-blue", Kind: SpawnKindBeacon, Available: false, Reason: "beacon_destroyed", Name: "信标 demo-blue"},
			{ID: "vehicle:demo-blue", Kind: SpawnKindVehicle, Available: true, Name: "载具 demo-blue"},
		},
		Downed: true, BleedRemainingMs: 21500, Team: 1, Tick: 1234,
	}
	vehiclesState := VehiclesState{
		Tick: 900,
		Vehicles: []VehicleState{
			{
				ID: 1, Type: "truck", Team: 1,
				PosX: -140, PosY: 0.5, PosZ: -140,
				Yaw: 1.5707963267948966, Speed: 6.5,
				Health: 280, MaxHealth: 300, Alive: true,
				Seats: []VehicleSeat{{Seat: 0, PlayerID: 7}, {Seat: 2, PlayerID: 42}}, SeatCount: 6,
			},
			{
				ID: 2, Type: "truck", Team: 2,
				PosX: 140, PosY: 0, PosZ: 140,
				Yaw: -1.5707963267948966, Speed: 0,
				Health: 0, MaxHealth: 300, Alive: false, Seats: []VehicleSeat{}, SeatCount: 6,
			},
		},
	}
	vehicleCommand := VehicleCommand{Action: VehicleActionEnter, VehicleID: 1, Seat: SeatAuto}
	eventVehicleEntered := Event{
		Kind: EventVehicleEntered, Tick: 901, ActorID: 7, TargetID: 1,
		Text: "truck", Param1: 0,
	}
	toolCmdSelect := ToolCommand{Action: ToolActionSelectVariant, Variant: "tandem"}
	toolCmdRepair := ToolCommand{Action: ToolActionRepair, TargetKind: RepairTargetVehicle, TargetID: 4}
	toolState := ToolState{
		Accepted: true, ToolID: "rpg7", Variant: "heat",
		Variants: []ToolVariantAmmo{
			{ID: "heat", Ammo: 1, Reserve: 5},
			{ID: "frag", Ammo: 1, Reserve: 5},
			{ID: "tandem", Ammo: 1, Reserve: 2},
		},
		Cooldown: 1.5, Repairing: false,
	}
	toolStateRepair := ToolState{
		Accepted: true, ToolID: "repair_tool", Repairing: true,
		Variants: []ToolVariantAmmo{},
		TargetID: 4, TargetHealth: 223, TargetMaxHealth: 300,
	}
	eventRPGExploded := Event{
		Kind: EventRPGExploded, Tick: 902, ActorID: 7,
		Text: "heat", Param1: 200, Param2: 0, Value: 6.0,
		PosX: 1.5, PosY: 1.2, PosZ: -12.5,
	}
	eventAmmoVariantChanged := Event{
		Kind: EventAmmoVariantChanged, Tick: 903, ActorID: 7,
		Text: "tandem", Param1: 2, Param2: 1, Value: 2,
	}
	eventRepairState := Event{
		Kind: EventRepairState, Tick: 904, ActorID: 7, TargetID: 4,
		Text: "vehicle:4", Param1: 223, Param2: 300, Value: 23,
	}
	eventToolDenied := Event{
		Kind: EventToolDenied, Tick: 905, ActorID: 7, TargetID: 4,
		Text: "cooldown", Param1: ToolActionRepair,
	}

	chatSend := ChatSend{Channel: ChatChannelTeam, Text: "need medic at B"}
	chatMessage := ChatMessage{
		Tick: 1235, Channel: ChatChannelSquad, SenderID: 7,
		Text: "push A now", Team: 1, SquadID: "blue-1", TimestampMs: 1704067200123,
	}
	markerReq := MarkerRequest{
		Action: MarkerActionPlace, MarkerType: MarkerTypeAttack, Scope: MarkerScopeSquad,
		PosX: 12.5, PosY: 1.25, PosZ: -33.5, Yaw: 0.75, MarkerID: 0,
	}
	markerReqDelete := MarkerRequest{
		Action: MarkerActionDelete, MarkerID: 9,
	}
	markerState := MarkerState{
		Tick: 1236,
		Markers: []Marker{
			{
				ID: 9, OwnerID: 7, Team: 1, SquadID: "blue-1", Type: MarkerTypeEnemy,
				Scope: MarkerScopeTeam, PosX: -4, PosY: 0.5, PosZ: 8, Yaw: -1.5,
				CreatedTick: 1200, ExpireTick: 2100,
			},
			{
				ID: 10, OwnerID: 9, Team: 1, SquadID: "blue-1", Type: MarkerTypeDefend,
				Scope: MarkerScopeSquad, PosX: 1.5, PosY: 0, PosZ: 2.5, Yaw: 0.25,
				CreatedTick: 1210, ExpireTick: 2110,
			},
		},
	}

	vehiclesStateHeli := VehiclesState{
		Tick: 902,
		Vehicles: []VehicleState{
			{
				ID: 3, Type: "helicopter", Team: 1,
				PosX: 10, PosY: 12.5, PosZ: -20,
				Yaw: 0.75, Speed: 5.5,
				Health: 320, MaxHealth: 350, Alive: true,
				Seats: []VehicleSeat{{Seat: 0, PlayerID: 7}, {Seat: 2, PlayerID: 42}}, SeatCount: 8,
				VerticalSpeed: 1.5, Pitch: 0.2, Roll: -0.1,
				Weapons: []VehicleWeaponState{
					{Seat: 2, Slot: "m134_left", Ammo: 399, Reserve: 800, Heat: 0.012},
					{Seat: 3, Slot: "m134_right", Ammo: 400, Reserve: 800, Heat: 0, Overheated: true, Reloading: true},
				},
			},
		},
	}
	vehicleCommandGunFire := VehicleCommand{Action: VehicleActionGunFire, VehicleID: 3, Seat: 2}
	eventVehicleGunFired := Event{
		Kind: EventVehicleGunFired, Tick: 903, ActorID: 7, TargetID: 3,
		Text: "m134_left", Param1: 2, Param2: 399, Value: 850,
		PosX: 8.5, PosY: 13.2, PosZ: -20.5,
		DirX: -1, DirY: 0.05, DirZ: 0,
	}
	vehiclesStateAPC := VehiclesState{
		Tick: 904,
		Vehicles: []VehicleState{
			{
				ID: 5, Type: "apc", Team: 1,
				PosX: -145, PosY: 0, PosZ: -180,
				Yaw: 1.5707963267948966, Speed: 0,
				Health: 600, MaxHealth: 600, Alive: true,
				Seats: []VehicleSeat{{Seat: 0, PlayerID: 7}, {Seat: 1, PlayerID: 42}, {Seat: 5, PlayerID: 43}}, SeatCount: 9,
				Weapons: []VehicleWeaponState{
					{Seat: 0, Slot: "25mm_autocannon", Ammo: 49, Reserve: 150, Heat: 0.025, Cooldown: 0.4, AimYaw: 0.5, AimPitch: -0.1},
				},
			},
		},
	}
	eventVehicleShellExploded := Event{
		Kind: EventVehicleShellExploded, Tick: 905, ActorID: 7, TargetID: 5,
		Text: "25mm_autocannon", Param1: 0, Value: 5,
		PosX: 10.5, PosY: 1.2, PosZ: -30.25,
	}
	placeablesState := PlaceablesState{
		Tick: 950,
		Placeables: []PlaceableState{
			{
				ID: 1, Kind: "c4", OwnerID: 7, Team: 1,
				PosX: 12.5, PosY: 0.25, PosZ: -4.75,
				NormalX: 0, NormalY: 1, NormalZ: 0,
				Yaw: 0.5, Health: 20, MaxHealth: 20, State: 0, Repairing: false,
			},
			{
				ID: 2, Kind: "sandbag", OwnerID: 9, Team: 2,
				PosX: -10, PosY: 0, PosZ: 8,
				NormalX: 0, NormalY: 1, NormalZ: 0,
				Yaw: -1.25, Health: 200, MaxHealth: 350, State: 0, Repairing: true,
			},
			{
				ID: 3, Kind: "large_hesco_wall", OwnerID: 9, Team: 2,
				PosX: -14, PosY: 0, PosZ: 12,
				NormalX: 0, NormalY: 1, NormalZ: 0,
				Yaw: 2.5, Health: 0, MaxHealth: 600, State: 1, Repairing: false,
			},
		},
	}
	placeablesCommand := PlaceablesCommand{Action: PlaceableActionRepairStart, Kind: "sandbag", TargetID: 2}
	eventPlaceablePlaced := Event{
		Kind: EventPlaceablePlaced, Tick: 951, ActorID: 7, TargetID: 1,
		Text: "c4", Param1: 1, Param2: 20, Value: 0.5,
		PosX: 12.5, PosY: 0.25, PosZ: -4.75,
		DirX: 0, DirY: 1, DirZ: 0,
	}
	eventPlaceableDenied := Event{
		Kind: EventPlaceableDenied, Tick: 952, ActorID: 7, TargetID: 0,
		Text: "limit_reached", Param1: PlaceableActionPlace,
	}
	destructionPlaceableRubble := DestructionState{
		Tick:       558,
		PartStates: []uint8{0},
		PartHP:     []uint32{500},
		Rubble:     []RubbleBox{},
		PlaceableRubble: []RubbleBox{
			{ID: "rubble/placeable/2", InstanceID: "placeable/2", MinX: -1.2, MinY: 0, MinZ: -0.45, MaxX: 1.2, MaxY: 0.385, MaxZ: 0.45},
		},
	}
	destructionPlaceableRubbleBytes, err := EncodeDestructionState(destructionPlaceableRubble)
	if err != nil {
		t.Fatalf("encode destruction placeable rubble: %v", err)
	}
	specialCmdShield := SpecialCommand{Action: SpecialActionShieldSet, Active: true}
	specialCmdSwing := SpecialCommand{Action: SpecialActionMeleeSwing, Variant: "pickaxe"}
	specialCmdGrapple := SpecialCommand{Action: SpecialActionGrappleFire}
	specialCmdAmmo := SpecialCommand{Action: SpecialActionAmmoKitPlace, Variant: "heavy_ammo_kit"}
	specialState := SpecialState{
		Accepted: true, ClassID: "assault", Gadget: "grappling_hook",
		ShieldActive: false, ShieldCooldown: 0.25, SwingCooldown: 0.5, SwingTool: "pickaxe",
		GrappleActive: true, GrappleAnchorX: 4.5, GrappleAnchorY: 6.0, GrappleAnchorZ: -8.25,
		GrappleCooldown: 2.0, GrappleUses: 2, GrappleMaxUses: 3,
		AmmoKitKind: "small_ammo_kit", AmmoKitUses: 1, AmmoKitMaxUses: 2, AmmoKitCooldown: 4.0,
		AmmoKits: []AmmoKitState{
			{
				ID: 1, Kind: "heavy_ammo_kit", OwnerID: 9, Team: 2,
				PosX: 1.5, PosY: 0, PosZ: -2.5, Radius: 5, Charges: 3, MaxCharges: 6, RemainingMs: 9000,
			},
		},
		Grenades: 3, MaxGrenades: 3, Explosives: 0, MaxExplosives: 1, AmmoReserve: 90,
	}
	eventShieldState := Event{
		Kind: EventShieldState, Tick: 960, ActorID: 7, Text: "activated", Param1: 1, Value: 0.75,
	}
	eventMeleeSwing := Event{
		Kind: EventMeleeSwing, Tick: 961, ActorID: 7, Text: "sledge_hammer",
		Param1: 1, Param2: 2, Value: 1.8,
		PosX: 1.5, PosY: 1.2, PosZ: -2.0, DirX: 0, DirY: 0, DirZ: -1,
	}
	eventGrappleFired := Event{
		Kind: EventGrappleFired, Tick: 962, ActorID: 7, Text: "grappling_hook",
		Param1: 1, Value: 12.5, PosX: 4.5, PosY: 6, PosZ: -8.25,
		DirX: 0.3, DirY: 0.4, DirZ: -0.86,
	}
	eventAmmoResupplied := Event{
		Kind: EventAmmoKitResupplied, Tick: 963, ActorID: 7, TargetID: 9,
		Text: "heavy_ammo_kit", Param1: 80, Param2: 2, Value: 1,
		PosX: 1.5, PosY: 0, PosZ: -2.5,
	}
	eventSpecialDenied := Event{
		Kind: EventSpecialDenied, Tick: 964, ActorID: 7, Text: "cooldown", Param1: SpecialActionGrappleFire,
	}
	reconCmdDeploy := ReconCommand{Action: ReconActionDeploy}
	reconCmdControl := ReconCommand{Action: ReconActionControl, MoveX: 0.5, MoveZ: -1, Vertical: 0.25, Yaw: 1.25}
	reconCmdDetonate := ReconCommand{Action: ReconActionDetonate}
	reconDetected := []DroneDetectionState{
		{PlayerID: 9, Team: 2, PosX: 12, PosY: 0.5, PosZ: -8, Distance: 14.5, LastSeenTick: 1301},
	}
	reconState := ReconState{
		Accepted: true, ClassID: "recon",
		DroneActive: true, DroneID: 4, DroneX: 5.5, DroneY: 8.25, DroneZ: -12.5, DroneYaw: 0.75,
		DroneHealth: 60, DroneMaxHealth: 60, DroneExpireMs: 21000,
		DroneCooldown: 1.5, DroneUses: 1, DroneMaxUses: 2, DroneMaxActive: 1,
		DroneScanRadius: 22, DroneScanEnabled: true, DroneDetonateEnabled: true, DroneAutoMark: true,
		Detected:    reconDetected,
		MarkerBonus: true, MarkerTTLMultiplier: 1.5, MarkerCooldownMultiplier: 0.5,
		MarkerMaxPerPlayer: 6, MarkerRangeMultiplier: 1.5,
		Drones: []DroneState{{
			ID: 4, OwnerID: 7, Team: 1, PosX: 5.5, PosY: 8.25, PosZ: -12.5, Yaw: 0.75,
			Health: 60, MaxHealth: 60, ExpireMs: 21000, Detected: reconDetected,
		}},
	}
	markerStateReconBonus := MarkerState{
		Tick: 1237,
		Markers: []Marker{{
			ID: 11, OwnerID: 7, Team: 1, SquadID: "blue-1", Type: MarkerTypeEnemy,
			Scope: MarkerScopeTeam, PosX: 12, PosY: 0.5, PosZ: -8, Yaw: 0,
			CreatedTick: 1230, ExpireTick: 2580, Bonus: true,
		}},
	}
	eventDroneDeployed := Event{
		Kind: EventDroneDeployed, Tick: 1300, ActorID: 7, TargetID: 4,
		Text: "air_drone", Param1: 60, Param2: 1, Value: 30,
		PosX: 5.5, PosY: 1.5, PosZ: -12.5,
	}
	eventDroneDetected := Event{
		Kind: EventDroneDetected, Tick: 1301, ActorID: 7, TargetID: 9,
		Text: "air_drone", Param1: 4, Value: 14.5,
		PosX: 12, PosY: 0.5, PosZ: -8,
	}
	eventDroneDetonated := Event{
		Kind: EventDroneDetonated, Tick: 1302, ActorID: 7, TargetID: 4,
		Text: "detonate", Param1: 6, Value: 70,
		PosX: 5.5, PosY: 8.25, PosZ: -12.5,
	}
	eventDroneRemoved := Event{
		Kind: EventDroneRemoved, Tick: 1303, ActorID: 7, TargetID: 4,
		Text: "recalled", PosX: 5.5, PosY: 8.25, PosZ: -12.5,
	}
	eventDroneDenied := Event{
		Kind: EventDroneDenied, Tick: 1304, ActorID: 7, Text: "cooldown", Param1: ReconActionDeploy,
	}
	return []goldenVector{
		{Name: "handshake_request", Kind: "handshake", Value: mustRaw(t, handshake), EncodedHex: hex.EncodeToString(EncodeHandshake(handshake))},
		{Name: "handshake_join_room", Kind: "handshake", Value: mustRaw(t, handshakeJoin), EncodedHex: hex.EncodeToString(EncodeHandshake(handshakeJoin))},
		{Name: "handshake_loadout", Kind: "handshake", Value: mustRaw(t, handshakeLoadout), EncodedHex: hex.EncodeToString(EncodeHandshake(handshakeLoadout))},
		{Name: "handshake_loadout_attachments", Kind: "handshake", Value: mustRaw(t, handshakeLoadoutAttachments), EncodedHex: hex.EncodeToString(EncodeHandshake(handshakeLoadoutAttachments))},
		{Name: "loadout_request", Kind: "loadout_request", Value: mustRaw(t, loadoutReq), EncodedHex: hex.EncodeToString(EncodeLoadoutRequest(loadoutReq))},
		{Name: "loadout_request_attachments", Kind: "loadout_request", Value: mustRaw(t, loadoutReqAttachments), EncodedHex: hex.EncodeToString(EncodeLoadoutRequest(loadoutReqAttachments))},
		{Name: "loadout_state", Kind: "loadout_state", Value: mustRaw(t, loadoutState), EncodedHex: hex.EncodeToString(EncodeLoadoutState(loadoutState))},
		{Name: "loadout_state_attachments", Kind: "loadout_state", Value: mustRaw(t, loadoutStateAttachments), EncodedHex: hex.EncodeToString(EncodeLoadoutState(loadoutStateAttachments))},
		{Name: "event_player_loadout_changed", Kind: "event", Value: mustRaw(t, eventLoadout), EncodedHex: hex.EncodeToString(EncodeEvent(eventLoadout))},
		{Name: "handshake_ack_ok", Kind: "handshake_ack", Value: mustRaw(t, ackOK), EncodedHex: hex.EncodeToString(EncodeHandshakeAck(ackOK))},
		{Name: "handshake_ack_join_room", Kind: "handshake_ack", Value: mustRaw(t, ackJoin), EncodedHex: hex.EncodeToString(EncodeHandshakeAck(ackJoin))},
		{Name: "handshake_ack_join_room_map", Kind: "handshake_ack", Value: mustRaw(t, ackJoinMap), EncodedHex: hex.EncodeToString(EncodeHandshakeAck(ackJoinMap))},
		{Name: "handshake_ack_queued", Kind: "handshake_ack", Value: mustRaw(t, ackQueued), EncodedHex: hex.EncodeToString(EncodeHandshakeAck(ackQueued))},
		{Name: "handshake_ack_version_mismatch", Kind: "handshake_ack", Value: mustRaw(t, ackMismatch), EncodedHex: hex.EncodeToString(EncodeHandshakeAck(ackMismatch))},
		{Name: "error_message", Kind: "error", Value: mustRaw(t, errMsg), EncodedHex: hex.EncodeToString(EncodeErrorMessage(errMsg))},
		{Name: "event_shot_fired", Kind: "event", Value: mustRaw(t, eventShot), EncodedHex: hex.EncodeToString(EncodeEvent(eventShot))},
		{Name: "event_chat", Kind: "event", Value: mustRaw(t, eventChat), EncodedHex: hex.EncodeToString(EncodeEvent(eventChat))},
		{Name: "event_bullet_impact", Kind: "event", Value: mustRaw(t, eventImpact), EncodedHex: hex.EncodeToString(EncodeEvent(eventImpact))},
		{Name: "input_move_forward", Kind: "input", Value: mustRaw(t, inputForward), EncodedHex: hex.EncodeToString(EncodeInput(inputForward))},
		{Name: "input_look_around", Kind: "input", Value: mustRaw(t, inputLook), EncodedHex: hex.EncodeToString(EncodeInput(inputLook))},
		{Name: "input_combat_actions", Kind: "input", Value: mustRaw(t, inputCombat), EncodedHex: hex.EncodeToString(EncodeInput(inputCombat))},
		{Name: "snapshot_keyframe", Kind: "snapshot_keyframe", Value: mustRaw(t, keyframe), EncodedHex: hex.EncodeToString(EncodeSnapshot(keyframe))},
		{Name: "authority_state", Kind: "authority_state", Value: mustRaw(t, authority), EncodedHex: hex.EncodeToString(EncodeAuthorityState(authority))},
		{
			Name: "snapshot_delta", Kind: "snapshot_delta",
			Value: mustRaw(t, delta), Baseline: mustRaw(t, keyframe),
			EncodedHex: hex.EncodeToString(deltaBytes),
		},
		{Name: "snapshot_ack", Kind: "snapshot_ack", Value: mustRaw(t, snapshotAck), EncodedHex: hex.EncodeToString(EncodeSnapshotAck(snapshotAck))},
		{Name: "voice_frame_spatial", Kind: "voice_frame", Value: mustRaw(t, voiceSpatial), EncodedHex: hex.EncodeToString(voiceSpatialBytes)},
		{Name: "voice_frame_squad", Kind: "voice_frame", Value: mustRaw(t, voiceSquad), EncodedHex: hex.EncodeToString(voiceSquadBytes)},
		{Name: "match_state", Kind: "match_state", Value: mustRaw(t, matchState), EncodedHex: hex.EncodeToString(EncodeMatchState(matchState))},
		{Name: "respawn_request", Kind: "respawn_request", Value: mustRaw(t, respawnReq), EncodedHex: hex.EncodeToString(EncodeRespawnRequest(respawnReq))},
		{Name: "event_part_damaged", Kind: "event", Value: mustRaw(t, eventPartDamaged), EncodedHex: hex.EncodeToString(EncodeEvent(eventPartDamaged))},
		{Name: "event_part_destroyed", Kind: "event", Value: mustRaw(t, eventPartDestroyed), EncodedHex: hex.EncodeToString(EncodeEvent(eventPartDestroyed))},
		{Name: "event_structure_collapsed", Kind: "event", Value: mustRaw(t, eventCollapsed), EncodedHex: hex.EncodeToString(EncodeEvent(eventCollapsed))},
		{Name: "destruction_state", Kind: "destruction_state", Value: mustRaw(t, goldenDestructionValueFrom(destructionState)), EncodedHex: hex.EncodeToString(destructionBytes)},
		{Name: "squad_state", Kind: "squad_state", Value: mustRaw(t, squadState), EncodedHex: hex.EncodeToString(EncodeSquadState(squadState))},
		{Name: "squad_request", Kind: "squad_request", Value: mustRaw(t, squadRequest), EncodedHex: hex.EncodeToString(EncodeSquadRequest(squadRequest))},
		{Name: "medical_request", Kind: "medical_request", Value: mustRaw(t, medicalRequest), EncodedHex: hex.EncodeToString(EncodeMedicalRequest(medicalRequest))},
		{Name: "medical_state", Kind: "medical_state", Value: mustRaw(t, medicalState), EncodedHex: hex.EncodeToString(EncodeMedicalState(medicalState))},
		{Name: "event_player_downed", Kind: "event", Value: mustRaw(t, eventDowned), EncodedHex: hex.EncodeToString(EncodeEvent(eventDowned))},
		{Name: "event_player_revived", Kind: "event", Value: mustRaw(t, eventRevived), EncodedHex: hex.EncodeToString(EncodeEvent(eventRevived))},
		{Name: "event_medical_denied", Kind: "event", Value: mustRaw(t, eventMedicalDenied), EncodedHex: hex.EncodeToString(EncodeEvent(eventMedicalDenied))},
		{Name: "match_state_medical", Kind: "match_state", Value: mustRaw(t, matchStateMed), EncodedHex: hex.EncodeToString(EncodeMatchState(matchStateMed))},
		{Name: "beacon_request", Kind: "beacon_request", Value: mustRaw(t, beaconRequest), EncodedHex: hex.EncodeToString(EncodeBeaconRequest(beaconRequest))},
		{Name: "beacon_state", Kind: "beacon_state", Value: mustRaw(t, beaconState), EncodedHex: hex.EncodeToString(EncodeBeaconState(beaconState))},
		{Name: "event_beacon_placed", Kind: "event", Value: mustRaw(t, eventBeaconPlaced), EncodedHex: hex.EncodeToString(EncodeEvent(eventBeaconPlaced))},
		{Name: "event_beacon_destroyed", Kind: "event", Value: mustRaw(t, eventBeaconDestroyed), EncodedHex: hex.EncodeToString(EncodeEvent(eventBeaconDestroyed))},
		{Name: "event_beacon_denied", Kind: "event", Value: mustRaw(t, eventBeaconDenied), EncodedHex: hex.EncodeToString(EncodeEvent(eventBeaconDenied))},
		{Name: "vehicles_state", Kind: "vehicles_state", Value: mustRaw(t, vehiclesState), EncodedHex: hex.EncodeToString(EncodeVehiclesState(vehiclesState))},
		{Name: "vehicle_command", Kind: "vehicle_command", Value: mustRaw(t, vehicleCommand), EncodedHex: hex.EncodeToString(EncodeVehicleCommand(vehicleCommand))},
		{Name: "event_vehicle_entered", Kind: "event", Value: mustRaw(t, eventVehicleEntered), EncodedHex: hex.EncodeToString(EncodeEvent(eventVehicleEntered))},
		{Name: "tool_command_select_variant", Kind: "tool_command", Value: mustRaw(t, toolCmdSelect), EncodedHex: hex.EncodeToString(EncodeToolCommand(toolCmdSelect))},
		{Name: "tool_command_repair", Kind: "tool_command", Value: mustRaw(t, toolCmdRepair), EncodedHex: hex.EncodeToString(EncodeToolCommand(toolCmdRepair))},
		{Name: "tool_state", Kind: "tool_state", Value: mustRaw(t, toolState), EncodedHex: hex.EncodeToString(EncodeToolState(toolState))},
		{Name: "tool_state_repair", Kind: "tool_state", Value: mustRaw(t, toolStateRepair), EncodedHex: hex.EncodeToString(EncodeToolState(toolStateRepair))},
		{Name: "event_rpg_exploded", Kind: "event", Value: mustRaw(t, eventRPGExploded), EncodedHex: hex.EncodeToString(EncodeEvent(eventRPGExploded))},
		{Name: "event_ammo_variant_changed", Kind: "event", Value: mustRaw(t, eventAmmoVariantChanged), EncodedHex: hex.EncodeToString(EncodeEvent(eventAmmoVariantChanged))},
		{Name: "event_repair_state", Kind: "event", Value: mustRaw(t, eventRepairState), EncodedHex: hex.EncodeToString(EncodeEvent(eventRepairState))},
		{Name: "event_tool_denied", Kind: "event", Value: mustRaw(t, eventToolDenied), EncodedHex: hex.EncodeToString(EncodeEvent(eventToolDenied))},
		{Name: "chat_send", Kind: "chat_send", Value: mustRaw(t, chatSend), EncodedHex: hex.EncodeToString(EncodeChatSend(chatSend))},
		{Name: "chat_message", Kind: "chat_message", Value: mustRaw(t, chatMessage), EncodedHex: hex.EncodeToString(EncodeChatMessage(chatMessage))},
		{Name: "marker_request_place", Kind: "marker_request", Value: mustRaw(t, markerReq), EncodedHex: hex.EncodeToString(EncodeMarkerRequest(markerReq))},
		{Name: "marker_request_delete", Kind: "marker_request", Value: mustRaw(t, markerReqDelete), EncodedHex: hex.EncodeToString(EncodeMarkerRequest(markerReqDelete))},
		{Name: "marker_state", Kind: "marker_state", Value: mustRaw(t, markerState), EncodedHex: hex.EncodeToString(EncodeMarkerState(markerState))},
		{Name: "vehicles_state_helicopter", Kind: "vehicles_state", Value: mustRaw(t, vehiclesStateHeli), EncodedHex: hex.EncodeToString(EncodeVehiclesState(vehiclesStateHeli))},
		{Name: "vehicle_command_gun_fire", Kind: "vehicle_command", Value: mustRaw(t, vehicleCommandGunFire), EncodedHex: hex.EncodeToString(EncodeVehicleCommand(vehicleCommandGunFire))},
		{Name: "event_vehicle_gun_fired", Kind: "event", Value: mustRaw(t, eventVehicleGunFired), EncodedHex: hex.EncodeToString(EncodeEvent(eventVehicleGunFired))},
		{Name: "vehicles_state_apc", Kind: "vehicles_state", Value: mustRaw(t, vehiclesStateAPC), EncodedHex: hex.EncodeToString(EncodeVehiclesState(vehiclesStateAPC))},
		{Name: "event_vehicle_shell_exploded", Kind: "event", Value: mustRaw(t, eventVehicleShellExploded), EncodedHex: hex.EncodeToString(EncodeEvent(eventVehicleShellExploded))},
		{Name: "placeables_state", Kind: "placeables_state", Value: mustRaw(t, placeablesState), EncodedHex: hex.EncodeToString(EncodePlaceablesState(placeablesState))},
		{Name: "placeables_command", Kind: "placeables_command", Value: mustRaw(t, placeablesCommand), EncodedHex: hex.EncodeToString(EncodePlaceablesCommand(placeablesCommand))},
		{Name: "event_placeable_placed", Kind: "event", Value: mustRaw(t, eventPlaceablePlaced), EncodedHex: hex.EncodeToString(EncodeEvent(eventPlaceablePlaced))},
		{Name: "event_placeable_denied", Kind: "event", Value: mustRaw(t, eventPlaceableDenied), EncodedHex: hex.EncodeToString(EncodeEvent(eventPlaceableDenied))},
		{Name: "destruction_state_placeable_rubble", Kind: "destruction_state", Value: mustRaw(t, goldenDestructionValueFrom(destructionPlaceableRubble)), EncodedHex: hex.EncodeToString(destructionPlaceableRubbleBytes)},
		{Name: "special_command_shield", Kind: "special_command", Value: mustRaw(t, specialCmdShield), EncodedHex: hex.EncodeToString(EncodeSpecialCommand(specialCmdShield))},
		{Name: "special_command_swing", Kind: "special_command", Value: mustRaw(t, specialCmdSwing), EncodedHex: hex.EncodeToString(EncodeSpecialCommand(specialCmdSwing))},
		{Name: "special_command_grapple", Kind: "special_command", Value: mustRaw(t, specialCmdGrapple), EncodedHex: hex.EncodeToString(EncodeSpecialCommand(specialCmdGrapple))},
		{Name: "special_command_ammo", Kind: "special_command", Value: mustRaw(t, specialCmdAmmo), EncodedHex: hex.EncodeToString(EncodeSpecialCommand(specialCmdAmmo))},
		{Name: "special_state", Kind: "special_state", Value: mustRaw(t, specialState), EncodedHex: hex.EncodeToString(EncodeSpecialState(specialState))},
		{Name: "event_shield_state", Kind: "event", Value: mustRaw(t, eventShieldState), EncodedHex: hex.EncodeToString(EncodeEvent(eventShieldState))},
		{Name: "event_melee_swing", Kind: "event", Value: mustRaw(t, eventMeleeSwing), EncodedHex: hex.EncodeToString(EncodeEvent(eventMeleeSwing))},
		{Name: "event_grapple_fired", Kind: "event", Value: mustRaw(t, eventGrappleFired), EncodedHex: hex.EncodeToString(EncodeEvent(eventGrappleFired))},
		{Name: "event_ammo_kit_resupplied", Kind: "event", Value: mustRaw(t, eventAmmoResupplied), EncodedHex: hex.EncodeToString(EncodeEvent(eventAmmoResupplied))},
		{Name: "event_special_denied", Kind: "event", Value: mustRaw(t, eventSpecialDenied), EncodedHex: hex.EncodeToString(EncodeEvent(eventSpecialDenied))},
		{Name: "recon_command_deploy", Kind: "recon_command", Value: mustRaw(t, reconCmdDeploy), EncodedHex: hex.EncodeToString(EncodeReconCommand(reconCmdDeploy))},
		{Name: "recon_command_control", Kind: "recon_command", Value: mustRaw(t, reconCmdControl), EncodedHex: hex.EncodeToString(EncodeReconCommand(reconCmdControl))},
		{Name: "recon_command_detonate", Kind: "recon_command", Value: mustRaw(t, reconCmdDetonate), EncodedHex: hex.EncodeToString(EncodeReconCommand(reconCmdDetonate))},
		{Name: "recon_state", Kind: "recon_state", Value: mustRaw(t, reconState), EncodedHex: hex.EncodeToString(EncodeReconState(reconState))},
		{Name: "marker_state_recon_bonus", Kind: "marker_state", Value: mustRaw(t, markerStateReconBonus), EncodedHex: hex.EncodeToString(EncodeMarkerState(markerStateReconBonus))},
		{Name: "event_drone_deployed", Kind: "event", Value: mustRaw(t, eventDroneDeployed), EncodedHex: hex.EncodeToString(EncodeEvent(eventDroneDeployed))},
		{Name: "event_drone_detected", Kind: "event", Value: mustRaw(t, eventDroneDetected), EncodedHex: hex.EncodeToString(EncodeEvent(eventDroneDetected))},
		{Name: "event_drone_detonated", Kind: "event", Value: mustRaw(t, eventDroneDetonated), EncodedHex: hex.EncodeToString(EncodeEvent(eventDroneDetonated))},
		{Name: "event_drone_removed", Kind: "event", Value: mustRaw(t, eventDroneRemoved), EncodedHex: hex.EncodeToString(EncodeEvent(eventDroneRemoved))},
		{Name: "event_drone_denied", Kind: "event", Value: mustRaw(t, eventDroneDenied), EncodedHex: hex.EncodeToString(EncodeEvent(eventDroneDenied))},
	}
}

// goldenDestructionValue mirrors DestructionState with a numeric array for
// partStates (Go marshals []uint8 as base64 otherwise).
type goldenDestructionValue struct {
	Tick            uint32      `json:"tick"`
	PartStates      []uint32    `json:"partStates"`
	PartHP          []uint32    `json:"partHP"`
	Rubble          []RubbleBox `json:"rubble"`
	PlaceableRubble []RubbleBox `json:"placeableRubble,omitempty"`
}

func goldenDestructionValueFrom(st DestructionState) goldenDestructionValue {
	states := make([]uint32, len(st.PartStates))
	for i, s := range st.PartStates {
		states[i] = uint32(s)
	}
	return goldenDestructionValue{Tick: st.Tick, PartStates: states, PartHP: st.PartHP, Rubble: st.Rubble, PlaceableRubble: st.PlaceableRubble}
}

func (g goldenDestructionValue) toState() DestructionState {
	states := make([]uint8, len(g.PartStates))
	for i, s := range g.PartStates {
		states[i] = uint8(s)
	}
	return DestructionState{Tick: g.Tick, PartStates: states, PartHP: g.PartHP, Rubble: g.Rubble, PlaceableRubble: g.PlaceableRubble}
}

// goldenVoiceValue mirrors VoiceFrame with a hex payload so the shared JSON
// vector stays readable across Go and TypeScript.
type goldenVoiceValue struct {
	Channel    VoiceChannel `json:"channel"`
	FrameType  uint8        `json:"frameType"`
	Seq        uint16       `json:"seq"`
	Timestamp  uint32       `json:"timestamp"`
	SpeakerID  uint16       `json:"speakerId"`
	PayloadHex string       `json:"payloadHex"`
}

func (g goldenVoiceValue) toFrame(t *testing.T) VoiceFrame {
	t.Helper()
	payload, err := hex.DecodeString(g.PayloadHex)
	if err != nil {
		t.Fatalf("decode voice payload hex: %v", err)
	}
	return VoiceFrame{
		Channel:   g.Channel,
		FrameType: g.FrameType,
		Seq:       g.Seq,
		Timestamp: g.Timestamp,
		SpeakerID: g.SpeakerID,
		Payload:   payload,
	}
}

// TestUpdateGolden regenerates shared/protocol/golden.json when UPDATE_GOLDEN=1.
// Only use after an intentional, reviewed protocol change; both Go and TS tests
// must still pass against the updated file.
func TestUpdateGolden(t *testing.T) {
	if os.Getenv("UPDATE_GOLDEN") != "1" {
		t.Skip("set UPDATE_GOLDEN=1 to regenerate shared/protocol/golden.json")
	}
	file := goldenFile{
		ProtocolVersion: ProtocolVersion,
		Vectors:         goldenSourceVectors(t),
	}
	b, err := json.MarshalIndent(file, "", "  ")
	if err != nil {
		t.Fatalf("marshal golden file: %v", err)
	}
	b = append(b, '\n')
	path := goldenPath(t)
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatalf("mkdir golden dir: %v", err)
	}
	if err := os.WriteFile(path, b, 0o644); err != nil {
		t.Fatalf("write golden file: %v", err)
	}
	t.Logf("wrote %s (%d vectors)", path, len(file.Vectors))
}

func loadGolden(t *testing.T) goldenFile {
	t.Helper()
	b, err := os.ReadFile(goldenPath(t))
	if err != nil {
		t.Fatalf("read golden file: %v", err)
	}
	var file goldenFile
	if err := json.Unmarshal(b, &file); err != nil {
		t.Fatalf("unmarshal golden file: %v", err)
	}
	return file
}

func TestGoldenVectors(t *testing.T) {
	file := loadGolden(t)
	if file.ProtocolVersion != ProtocolVersion {
		t.Fatalf("golden protocolVersion = %d, code = %d", file.ProtocolVersion, ProtocolVersion)
	}
	if len(file.Vectors) == 0 {
		t.Fatal("golden file has no vectors")
	}
	for _, vec := range file.Vectors {
		vec := vec
		t.Run(vec.Name, func(t *testing.T) {
			wantBytes, err := hex.DecodeString(vec.EncodedHex)
			if err != nil {
				t.Fatalf("decode golden hex: %v", err)
			}
			switch vec.Kind {
			case "handshake":
				var v Handshake
				mustUnmarshal(t, vec.Value, &v)
				if got := EncodeHandshake(v); !bytes.Equal(got, wantBytes) {
					t.Fatalf("encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
				dec, err := DecodeHandshake(wantBytes)
				if err != nil {
					t.Fatalf("decode: %v", err)
				}
				assertHandshakeEqual(t, dec, v)
				if got := EncodeHandshake(dec); !bytes.Equal(got, wantBytes) {
					t.Fatalf("re-encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
			case "handshake_ack":
				var v HandshakeAck
				mustUnmarshal(t, vec.Value, &v)
				if got := EncodeHandshakeAck(v); !bytes.Equal(got, wantBytes) {
					t.Fatalf("encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
				dec, err := DecodeHandshakeAck(wantBytes)
				if err != nil {
					t.Fatalf("decode: %v", err)
				}
				if dec != v {
					t.Fatalf("decoded ack = %+v, want %+v", dec, v)
				}
				if got := EncodeHandshakeAck(dec); !bytes.Equal(got, wantBytes) {
					t.Fatalf("re-encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
			case "error":
				var v ErrorMessage
				mustUnmarshal(t, vec.Value, &v)
				if got := EncodeErrorMessage(v); !bytes.Equal(got, wantBytes) {
					t.Fatalf("encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
				dec, err := DecodeErrorMessage(wantBytes)
				if err != nil {
					t.Fatalf("decode: %v", err)
				}
				if dec != v {
					t.Fatalf("decoded error = %+v, want %+v", dec, v)
				}
				if got := EncodeErrorMessage(dec); !bytes.Equal(got, wantBytes) {
					t.Fatalf("re-encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
			case "event":
				var v Event
				mustUnmarshal(t, vec.Value, &v)
				if got := EncodeEvent(v); !bytes.Equal(got, wantBytes) {
					t.Fatalf("encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
				dec, err := DecodeEvent(wantBytes)
				if err != nil {
					t.Fatalf("decode: %v", err)
				}
				assertEventEqual(t, dec, v)
				if got := EncodeEvent(dec); !bytes.Equal(got, wantBytes) {
					t.Fatalf("re-encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
			case "input":
				var v ClientInput
				mustUnmarshal(t, vec.Value, &v)
				if got := EncodeInput(v); !bytes.Equal(got, wantBytes) {
					t.Fatalf("encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
				dec, err := DecodeInput(wantBytes)
				if err != nil {
					t.Fatalf("decode: %v", err)
				}
				assertInputApprox(t, dec, v)
				if got := EncodeInput(dec); !bytes.Equal(got, wantBytes) {
					t.Fatalf("re-encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
			case "snapshot_keyframe":
				var v Snapshot
				mustUnmarshal(t, vec.Value, &v)
				if got := EncodeSnapshot(v); !bytes.Equal(got, wantBytes) {
					t.Fatalf("encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
				dec, err := DecodeSnapshot(wantBytes, nil)
				if err != nil {
					t.Fatalf("decode: %v", err)
				}
				assertSnapshotApprox(t, dec, v)
				if got := EncodeSnapshot(dec); !bytes.Equal(got, wantBytes) {
					t.Fatalf("re-encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
			case "authority_state":
				var v AuthorityState
				mustUnmarshal(t, vec.Value, &v)
				if got := EncodeAuthorityState(v); !bytes.Equal(got, wantBytes) {
					t.Fatalf("encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
				dec, err := DecodeAuthorityState(wantBytes)
				if err != nil {
					t.Fatalf("decode: %v", err)
				}
				assertAuthorityStateApprox(t, dec, v)
				if got := EncodeAuthorityState(dec); !bytes.Equal(got, wantBytes) {
					t.Fatalf("re-encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
			case "snapshot_delta":
				var base, v Snapshot
				mustUnmarshal(t, vec.Baseline, &base)
				mustUnmarshal(t, vec.Value, &v)
				got, err := EncodeSnapshotDelta(base, v)
				if err != nil {
					t.Fatalf("encode delta: %v", err)
				}
				if !bytes.Equal(got, wantBytes) {
					t.Fatalf("encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
				dec, err := DecodeSnapshot(wantBytes, &base)
				if err != nil {
					t.Fatalf("decode delta: %v", err)
				}
				assertSnapshotApprox(t, dec, v)
				gotAgain, err := EncodeSnapshotDelta(base, dec)
				if err != nil {
					t.Fatalf("re-encode delta: %v", err)
				}
				if !bytes.Equal(gotAgain, wantBytes) {
					t.Fatalf("re-encode delta mismatch\n got %x\nwant %x", gotAgain, wantBytes)
				}
			case "snapshot_ack":
				var v SnapshotAck
				mustUnmarshal(t, vec.Value, &v)
				if got := EncodeSnapshotAck(v); !bytes.Equal(got, wantBytes) {
					t.Fatalf("encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
				dec, err := DecodeSnapshotAck(wantBytes)
				if err != nil {
					t.Fatalf("decode: %v", err)
				}
				if dec != v {
					t.Fatalf("decoded = %+v, want %+v", dec, v)
				}
				if got := EncodeSnapshotAck(dec); !bytes.Equal(got, wantBytes) {
					t.Fatalf("re-encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
			case "voice_frame":
				var gv goldenVoiceValue
				mustUnmarshal(t, vec.Value, &gv)
				v := gv.toFrame(t)
				got, err := EncodeVoiceFrame(v)
				if err != nil {
					t.Fatalf("encode voice frame: %v", err)
				}
				if !bytes.Equal(got, wantBytes) {
					t.Fatalf("encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
				dec, err := DecodeVoiceFrame(wantBytes)
				if err != nil {
					t.Fatalf("decode voice frame: %v", err)
				}
				if dec.Channel != v.Channel || dec.FrameType != v.FrameType ||
					dec.Seq != v.Seq || dec.Timestamp != v.Timestamp ||
					dec.SpeakerID != v.SpeakerID || !bytes.Equal(dec.Payload, v.Payload) {
					t.Fatalf("decoded voice frame = %+v, want %+v", dec, v)
				}
				gotAgain, err := EncodeVoiceFrame(dec)
				if err != nil {
					t.Fatalf("re-encode voice frame: %v", err)
				}
				if !bytes.Equal(gotAgain, wantBytes) {
					t.Fatalf("re-encode mismatch\n got %x\nwant %x", gotAgain, wantBytes)
				}
			case "match_state":
				var v MatchState
				mustUnmarshal(t, vec.Value, &v)
				if got := EncodeMatchState(v); !bytes.Equal(got, wantBytes) {
					t.Fatalf("encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
				dec, err := DecodeMatchState(wantBytes)
				if err != nil {
					t.Fatalf("decode: %v", err)
				}
				assertMatchStateEqual(t, dec, v)
				if got := EncodeMatchState(dec); !bytes.Equal(got, wantBytes) {
					t.Fatalf("re-encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
			case "respawn_request":
				var v RespawnRequest
				mustUnmarshal(t, vec.Value, &v)
				if got := EncodeRespawnRequest(v); !bytes.Equal(got, wantBytes) {
					t.Fatalf("encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
				dec, err := DecodeRespawnRequest(wantBytes)
				if err != nil {
					t.Fatalf("decode: %v", err)
				}
				if dec != v {
					t.Fatalf("decoded respawn request = %+v, want %+v", dec, v)
				}
				if got := EncodeRespawnRequest(dec); !bytes.Equal(got, wantBytes) {
					t.Fatalf("re-encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
			case "loadout_request":
				var v LoadoutRequest
				mustUnmarshal(t, vec.Value, &v)
				if got := EncodeLoadoutRequest(v); !bytes.Equal(got, wantBytes) {
					t.Fatalf("encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
				dec, err := DecodeLoadoutRequest(wantBytes)
				if err != nil {
					t.Fatalf("decode: %v", err)
				}
				if dec != v {
					t.Fatalf("decoded loadout request = %+v, want %+v", dec, v)
				}
				if got := EncodeLoadoutRequest(dec); !bytes.Equal(got, wantBytes) {
					t.Fatalf("re-encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
			case "loadout_state":
				var v LoadoutState
				mustUnmarshal(t, vec.Value, &v)
				if got := EncodeLoadoutState(v); !bytes.Equal(got, wantBytes) {
					t.Fatalf("encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
				dec, err := DecodeLoadoutState(wantBytes)
				if err != nil {
					t.Fatalf("decode: %v", err)
				}
				if dec != v {
					t.Fatalf("decoded loadout state = %+v, want %+v", dec, v)
				}
				if got := EncodeLoadoutState(dec); !bytes.Equal(got, wantBytes) {
					t.Fatalf("re-encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
			case "squad_state":
				var v SquadState
				mustUnmarshal(t, vec.Value, &v)
				if got := EncodeSquadState(v); !bytes.Equal(got, wantBytes) {
					t.Fatalf("encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
				dec, err := DecodeSquadState(wantBytes)
				if err != nil {
					t.Fatalf("decode squad state: %v", err)
				}
				assertSquadStateEqual(t, dec, v)
				if got := EncodeSquadState(dec); !bytes.Equal(got, wantBytes) {
					t.Fatalf("re-encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
			case "squad_request":
				var v SquadRequest
				mustUnmarshal(t, vec.Value, &v)
				if got := EncodeSquadRequest(v); !bytes.Equal(got, wantBytes) {
					t.Fatalf("encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
				dec, err := DecodeSquadRequest(wantBytes)
				if err != nil {
					t.Fatalf("decode squad request: %v", err)
				}
				if dec != v {
					t.Fatalf("decoded squad request = %+v, want %+v", dec, v)
				}
				if got := EncodeSquadRequest(dec); !bytes.Equal(got, wantBytes) {
					t.Fatalf("re-encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
			case "medical_request":
				var v MedicalRequest
				mustUnmarshal(t, vec.Value, &v)
				if got := EncodeMedicalRequest(v); !bytes.Equal(got, wantBytes) {
					t.Fatalf("encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
				dec, err := DecodeMedicalRequest(wantBytes)
				if err != nil {
					t.Fatalf("decode medical request: %v", err)
				}
				if dec != v {
					t.Fatalf("decoded medical request = %+v, want %+v", dec, v)
				}
				if got := EncodeMedicalRequest(dec); !bytes.Equal(got, wantBytes) {
					t.Fatalf("re-encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
			case "medical_state":
				var v MedicalState
				mustUnmarshal(t, vec.Value, &v)
				if got := EncodeMedicalState(v); !bytes.Equal(got, wantBytes) {
					t.Fatalf("encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
				dec, err := DecodeMedicalState(wantBytes)
				if err != nil {
					t.Fatalf("decode medical state: %v", err)
				}
				assertMedicalStateEqual(t, dec, v)
				if got := EncodeMedicalState(dec); !bytes.Equal(got, wantBytes) {
					t.Fatalf("re-encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
			case "beacon_request":
				var v BeaconRequest
				mustUnmarshal(t, vec.Value, &v)
				if got := EncodeBeaconRequest(v); !bytes.Equal(got, wantBytes) {
					t.Fatalf("encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
				dec, err := DecodeBeaconRequest(wantBytes)
				if err != nil {
					t.Fatalf("decode beacon request: %v", err)
				}
				if dec != v {
					t.Fatalf("decoded beacon request = %+v, want %+v", dec, v)
				}
				if got := EncodeBeaconRequest(dec); !bytes.Equal(got, wantBytes) {
					t.Fatalf("re-encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
			case "beacon_state":
				var v BeaconState
				mustUnmarshal(t, vec.Value, &v)
				if got := EncodeBeaconState(v); !bytes.Equal(got, wantBytes) {
					t.Fatalf("encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
				dec, err := DecodeBeaconState(wantBytes)
				if err != nil {
					t.Fatalf("decode beacon state: %v", err)
				}
				assertBeaconStateEqual(t, dec, v)
				if got := EncodeBeaconState(dec); !bytes.Equal(got, wantBytes) {
					t.Fatalf("re-encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
			case "vehicles_state":
				var v VehiclesState
				mustUnmarshal(t, vec.Value, &v)
				if got := EncodeVehiclesState(v); !bytes.Equal(got, wantBytes) {
					t.Fatalf("encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
				dec, err := DecodeVehiclesState(wantBytes)
				if err != nil {
					t.Fatalf("decode: %v", err)
				}
				assertVehiclesStateEqual(t, dec, v)
				if got := EncodeVehiclesState(dec); !bytes.Equal(got, wantBytes) {
					t.Fatalf("re-encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
			case "vehicle_command":
				var v VehicleCommand
				mustUnmarshal(t, vec.Value, &v)
				if got := EncodeVehicleCommand(v); !bytes.Equal(got, wantBytes) {
					t.Fatalf("encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
				dec, err := DecodeVehicleCommand(wantBytes)
				if err != nil {
					t.Fatalf("decode: %v", err)
				}
				if dec != v {
					t.Fatalf("decoded vehicle command = %+v, want %+v", dec, v)
				}
				if got := EncodeVehicleCommand(dec); !bytes.Equal(got, wantBytes) {
					t.Fatalf("re-encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
			case "tool_command":
				var v ToolCommand
				mustUnmarshal(t, vec.Value, &v)
				if got := EncodeToolCommand(v); !bytes.Equal(got, wantBytes) {
					t.Fatalf("encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
				dec, err := DecodeToolCommand(wantBytes)
				if err != nil {
					t.Fatalf("decode: %v", err)
				}
				if dec != v {
					t.Fatalf("decoded tool command = %+v, want %+v", dec, v)
				}
				if got := EncodeToolCommand(dec); !bytes.Equal(got, wantBytes) {
					t.Fatalf("re-encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
			case "tool_state":
				var v ToolState
				mustUnmarshal(t, vec.Value, &v)
				if got := EncodeToolState(v); !bytes.Equal(got, wantBytes) {
					t.Fatalf("encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
				dec, err := DecodeToolState(wantBytes)
				if err != nil {
					t.Fatalf("decode: %v", err)
				}
				assertToolStateEqual(t, dec, v)
				if got := EncodeToolState(dec); !bytes.Equal(got, wantBytes) {
					t.Fatalf("re-encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
			case "chat_send":
				var v ChatSend
				mustUnmarshal(t, vec.Value, &v)
				if got := EncodeChatSend(v); !bytes.Equal(got, wantBytes) {
					t.Fatalf("encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
				dec, err := DecodeChatSend(wantBytes)
				if err != nil {
					t.Fatalf("decode chat send: %v", err)
				}
				if dec != v {
					t.Fatalf("decoded chat send = %+v, want %+v", dec, v)
				}
				if got := EncodeChatSend(dec); !bytes.Equal(got, wantBytes) {
					t.Fatalf("re-encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
			case "chat_message":
				var v ChatMessage
				mustUnmarshal(t, vec.Value, &v)
				if got := EncodeChatMessage(v); !bytes.Equal(got, wantBytes) {
					t.Fatalf("encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
				dec, err := DecodeChatMessage(wantBytes)
				if err != nil {
					t.Fatalf("decode chat message: %v", err)
				}
				if dec != v {
					t.Fatalf("decoded chat message = %+v, want %+v", dec, v)
				}
				if got := EncodeChatMessage(dec); !bytes.Equal(got, wantBytes) {
					t.Fatalf("re-encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
			case "marker_request":
				var v MarkerRequest
				mustUnmarshal(t, vec.Value, &v)
				if got := EncodeMarkerRequest(v); !bytes.Equal(got, wantBytes) {
					t.Fatalf("encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
				dec, err := DecodeMarkerRequest(wantBytes)
				if err != nil {
					t.Fatalf("decode marker request: %v", err)
				}
				if dec != v {
					t.Fatalf("decoded marker request = %+v, want %+v", dec, v)
				}
				if got := EncodeMarkerRequest(dec); !bytes.Equal(got, wantBytes) {
					t.Fatalf("re-encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
			case "marker_state":
				var v MarkerState
				mustUnmarshal(t, vec.Value, &v)
				if got := EncodeMarkerState(v); !bytes.Equal(got, wantBytes) {
					t.Fatalf("encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
				dec, err := DecodeMarkerState(wantBytes)
				if err != nil {
					t.Fatalf("decode marker state: %v", err)
				}
				assertMarkerStateEqual(t, dec, v)
				if got := EncodeMarkerState(dec); !bytes.Equal(got, wantBytes) {
					t.Fatalf("re-encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
			case "placeables_state":
				var v PlaceablesState
				mustUnmarshal(t, vec.Value, &v)
				if got := EncodePlaceablesState(v); !bytes.Equal(got, wantBytes) {
					t.Fatalf("encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
				dec, err := DecodePlaceablesState(wantBytes)
				if err != nil {
					t.Fatalf("decode: %v", err)
				}
				assertPlaceablesStateEqual(t, dec, v)
				if got := EncodePlaceablesState(dec); !bytes.Equal(got, wantBytes) {
					t.Fatalf("re-encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
			case "placeables_command":
				var v PlaceablesCommand
				mustUnmarshal(t, vec.Value, &v)
				if got := EncodePlaceablesCommand(v); !bytes.Equal(got, wantBytes) {
					t.Fatalf("encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
				dec, err := DecodePlaceablesCommand(wantBytes)
				if err != nil {
					t.Fatalf("decode: %v", err)
				}
				if dec != v {
					t.Fatalf("decoded placeables command = %+v, want %+v", dec, v)
				}
				if got := EncodePlaceablesCommand(dec); !bytes.Equal(got, wantBytes) {
					t.Fatalf("re-encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
			case "special_command":
				var v SpecialCommand
				mustUnmarshal(t, vec.Value, &v)
				if got := EncodeSpecialCommand(v); !bytes.Equal(got, wantBytes) {
					t.Fatalf("encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
				dec, err := DecodeSpecialCommand(wantBytes)
				if err != nil {
					t.Fatalf("decode: %v", err)
				}
				if dec != v {
					t.Fatalf("decoded special command = %+v, want %+v", dec, v)
				}
				if got := EncodeSpecialCommand(dec); !bytes.Equal(got, wantBytes) {
					t.Fatalf("re-encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
			case "special_state":
				var v SpecialState
				mustUnmarshal(t, vec.Value, &v)
				if got := EncodeSpecialState(v); !bytes.Equal(got, wantBytes) {
					t.Fatalf("encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
				dec, err := DecodeSpecialState(wantBytes)
				if err != nil {
					t.Fatalf("decode: %v", err)
				}
				assertSpecialStateEqual(t, dec, v)
				if got := EncodeSpecialState(dec); !bytes.Equal(got, wantBytes) {
					t.Fatalf("re-encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
			case "recon_command":
				var v ReconCommand
				mustUnmarshal(t, vec.Value, &v)
				if got := EncodeReconCommand(v); !bytes.Equal(got, wantBytes) {
					t.Fatalf("encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
				dec, err := DecodeReconCommand(wantBytes)
				if err != nil {
					t.Fatalf("decode recon command: %v", err)
				}
				if dec != v {
					t.Fatalf("decoded recon command = %+v, want %+v", dec, v)
				}
			case "recon_state":
				var v ReconState
				mustUnmarshal(t, vec.Value, &v)
				if got := EncodeReconState(v); !bytes.Equal(got, wantBytes) {
					t.Fatalf("encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
				dec, err := DecodeReconState(wantBytes)
				if err != nil {
					t.Fatalf("decode recon state: %v", err)
				}
				assertReconStateEqual(t, dec, v)
				if got := EncodeReconState(dec); !bytes.Equal(got, wantBytes) {
					t.Fatalf("re-encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
			case "destruction_state":
				var gv goldenDestructionValue
				mustUnmarshal(t, vec.Value, &gv)
				v := gv.toState()
				got, err := EncodeDestructionState(v)
				if err != nil {
					t.Fatalf("encode destruction state: %v", err)
				}
				if !bytes.Equal(got, wantBytes) {
					t.Fatalf("encode mismatch\n got %x\nwant %x", got, wantBytes)
				}
				dec, err := DecodeDestructionState(wantBytes)
				if err != nil {
					t.Fatalf("decode: %v", err)
				}
				assertDestructionStateEqual(t, dec, v)
				gotAgain, err := EncodeDestructionState(dec)
				if err != nil {
					t.Fatalf("re-encode destruction state: %v", err)
				}
				if !bytes.Equal(gotAgain, wantBytes) {
					t.Fatalf("re-encode mismatch\n got %x\nwant %x", gotAgain, wantBytes)
				}
			default:
				t.Fatalf("unknown golden kind %q", vec.Kind)
			}
		})
	}
}

func mustUnmarshal(t *testing.T, raw json.RawMessage, out any) {
	t.Helper()
	if err := json.Unmarshal(raw, out); err != nil {
		t.Fatalf("unmarshal golden value: %v", err)
	}
}

const decodeTolerance = 0.01

func approx(a, b float64) bool {
	return math.Abs(a-b) <= decodeTolerance
}

func assertHandshakeEqual(t *testing.T, got, want Handshake) {
	t.Helper()
	if got != want {
		t.Fatalf("handshake = %+v, want %+v", got, want)
	}
}

func assertToolStateEqual(t *testing.T, got, want ToolState) {
	t.Helper()
	if got.Accepted != want.Accepted || got.Reason != want.Reason || got.ToolID != want.ToolID ||
		got.Variant != want.Variant || got.Cooldown != want.Cooldown || got.Repairing != want.Repairing ||
		got.TargetID != want.TargetID || got.TargetHealth != want.TargetHealth ||
		got.TargetMaxHealth != want.TargetMaxHealth || len(got.Variants) != len(want.Variants) {
		t.Fatalf("tool state = %+v, want %+v", got, want)
	}
	for i := range want.Variants {
		if got.Variants[i] != want.Variants[i] {
			t.Fatalf("tool variant[%d] = %+v, want %+v", i, got.Variants[i], want.Variants[i])
		}
	}
}

func assertEventEqual(t *testing.T, got, want Event) {
	t.Helper()
	if got.Kind != want.Kind || got.Tick != want.Tick || got.ActorID != want.ActorID ||
		got.TargetID != want.TargetID || got.Text != want.Text ||
		got.Param1 != want.Param1 || got.Param2 != want.Param2 || got.Value != want.Value ||
		got.PosX != want.PosX || got.PosY != want.PosY || got.PosZ != want.PosZ ||
		got.DirX != want.DirX || got.DirY != want.DirY || got.DirZ != want.DirZ {
		t.Fatalf("event = %+v, want %+v", got, want)
	}
}

func assertInputApprox(t *testing.T, got, want ClientInput) {
	t.Helper()
	if got.Seq != want.Seq || got.ClientTick != want.ClientTick || got.Buttons != want.Buttons {
		t.Fatalf("input header = %+v, want %+v", got, want)
	}
	if !approx(got.MoveX, want.MoveX) || !approx(got.MoveZ, want.MoveZ) ||
		!approx(got.Yaw, want.Yaw) || !approx(got.Pitch, want.Pitch) {
		t.Fatalf("input values = %+v, want %+v", got, want)
	}
}

func assertVecApprox(t *testing.T, label string, got, want Vec3) {
	t.Helper()
	if !approx(got.X, want.X) || !approx(got.Y, want.Y) || !approx(got.Z, want.Z) {
		t.Fatalf("%s = %+v, want %+v", label, got, want)
	}
}

func assertAuthorityStateApprox(t *testing.T, got, want AuthorityState) {
	t.Helper()
	if got.Tick != want.Tick || got.PlayerID != want.PlayerID ||
		got.LastProcessedSeq != want.LastProcessedSeq ||
		got.Flags != want.Flags || got.Stamina != want.Stamina {
		t.Fatalf("authority header = %+v, want %+v", got, want)
	}
	assertVecApprox(t, "authority.pos", got.Pos, want.Pos)
	assertVecApprox(t, "authority.vel", got.Vel, want.Vel)
	if !approx(got.Yaw, want.Yaw) || !approx(got.Pitch, want.Pitch) {
		t.Fatalf("authority angles = (%f,%f), want (%f,%f)", got.Yaw, got.Pitch, want.Yaw, want.Pitch)
	}
}

func assertMatchStateEqual(t *testing.T, got, want MatchState) {
	t.Helper()
	if got.Status != want.Status || got.BlueTickets != want.BlueTickets ||
		got.RedTickets != want.RedTickets || got.TimeRemainingMs != want.TimeRemainingMs ||
		got.ElapsedMs != want.ElapsedMs || got.DurationMs != want.DurationMs ||
		got.Winner != want.Winner || got.Reason != want.Reason ||
		got.Dead != want.Dead || got.RespawnRemainingMs != want.RespawnRemainingMs ||
		got.CanRespawn != want.CanRespawn || got.Team != want.Team || got.Tick != want.Tick ||
		got.Downed != want.Downed || got.BleedRemainingMs != want.BleedRemainingMs {
		t.Fatalf("match state header = %+v, want %+v", got, want)
	}
	if len(got.Points) != len(want.Points) {
		t.Fatalf("match state points = %d, want %d", len(got.Points), len(want.Points))
	}
	for i := range want.Points {
		if got.Points[i] != want.Points[i] {
			t.Fatalf("match state point[%d] = %+v, want %+v", i, got.Points[i], want.Points[i])
		}
	}
	if len(got.Spawns) != len(want.Spawns) {
		t.Fatalf("match state spawns = %d, want %d", len(got.Spawns), len(want.Spawns))
	}
	for i := range want.Spawns {
		if got.Spawns[i] != want.Spawns[i] {
			t.Fatalf("match state spawn[%d] = %+v, want %+v", i, got.Spawns[i], want.Spawns[i])
		}
	}
}

func assertSnapshotApprox(t *testing.T, got, want Snapshot) {
	t.Helper()
	if got.Tick != want.Tick {
		t.Fatalf("snapshot tick = %d, want %d", got.Tick, want.Tick)
	}
	if len(got.Removed) != len(want.Removed) {
		t.Fatalf("removed = %v, want %v", got.Removed, want.Removed)
	}
	for i := range want.Removed {
		if got.Removed[i] != want.Removed[i] {
			t.Fatalf("removed = %v, want %v", got.Removed, want.Removed)
		}
	}
	if len(got.Entities) != len(want.Entities) {
		t.Fatalf("entity count = %d, want %d", len(got.Entities), len(want.Entities))
	}
	for i := range want.Entities {
		g, w := got.Entities[i], want.Entities[i]
		if g.ID != w.ID || g.Health != w.Health || g.Armor != w.Armor ||
			g.Team != w.Team || g.Anim != w.Anim || g.Flags != w.Flags {
			t.Fatalf("entity[%d] = %+v, want %+v", i, g, w)
		}
		assertVecApprox(t, fmt.Sprintf("entity[%d].pos", i), g.Pos, w.Pos)
		assertVecApprox(t, fmt.Sprintf("entity[%d].vel", i), g.Vel, w.Vel)
		if !approx(g.Yaw, w.Yaw) || !approx(g.Pitch, w.Pitch) {
			t.Fatalf("entity[%d] angles = (%f,%f), want (%f,%f)", i, g.Yaw, g.Pitch, w.Yaw, w.Pitch)
		}
	}
}

func assertSquadStateEqual(t *testing.T, got, want SquadState) {
	t.Helper()
	if got.Tick != want.Tick || got.SquadID != want.SquadID || got.Team != want.Team || got.LeaderID != want.LeaderID {
		t.Fatalf("squad state header = %+v, want %+v", got, want)
	}
	if len(got.Members) != len(want.Members) {
		t.Fatalf("squad members = %d, want %d", len(got.Members), len(want.Members))
	}
	for i := range want.Members {
		if got.Members[i] != want.Members[i] {
			t.Fatalf("squad member[%d] = %+v, want %+v", i, got.Members[i], want.Members[i])
		}
	}
	if len(got.Squads) != len(want.Squads) {
		t.Fatalf("squad summaries = %d, want %d", len(got.Squads), len(want.Squads))
	}
	for i := range want.Squads {
		if got.Squads[i] != want.Squads[i] {
			t.Fatalf("squad summary[%d] = %+v, want %+v", i, got.Squads[i], want.Squads[i])
		}
	}
}

func assertMedicalStateEqual(t *testing.T, got, want MedicalState) {
	t.Helper()
	if got.Tick != want.Tick || got.PlayerID != want.PlayerID || got.Downed != want.Downed ||
		got.Dead != want.Dead || got.Health != want.Health || got.MaxHealth != want.MaxHealth ||
		got.BleedingRemainingMs != want.BleedingRemainingMs || got.Bandages != want.Bandages ||
		got.MaxBandages != want.MaxBandages || got.BandageCooldownMs != want.BandageCooldownMs ||
		got.Action != want.Action || got.ActionTargetID != want.ActionTargetID ||
		got.BeingRevivedBy != want.BeingRevivedBy || got.DraggedBy != want.DraggedBy ||
		got.DraggingTargetID != want.DraggingTargetID || got.MedicKitActive != want.MedicKitActive ||
		got.MedicKitRemainingMs != want.MedicKitRemainingMs || got.MedicKitCooldownMs != want.MedicKitCooldownMs ||
		got.MedicKitPlaceCooldownMs != want.MedicKitPlaceCooldownMs || got.CanGiveUp != want.CanGiveUp {
		t.Fatalf("medical state = %+v, want %+v", got, want)
	}
	if len(got.Kits) != len(want.Kits) {
		t.Fatalf("medical state kits = %d, want %d", len(got.Kits), len(want.Kits))
	}
	for i := range want.Kits {
		if got.Kits[i] != want.Kits[i] {
			t.Fatalf("medical kit[%d] = %+v, want %+v", i, got.Kits[i], want.Kits[i])
		}
	}
}

func assertBeaconStateEqual(t *testing.T, got, want BeaconState) {
	t.Helper()
	if got.Tick != want.Tick || got.CooldownRemainingMs != want.CooldownRemainingMs ||
		got.CooldownTotalMs != want.CooldownTotalMs || got.CanPlace != want.CanPlace ||
		got.HasActiveBeacon != want.HasActiveBeacon || got.ActiveBeaconID != want.ActiveBeaconID {
		t.Fatalf("beacon state = %+v, want %+v", got, want)
	}
	if len(got.Beacons) != len(want.Beacons) {
		t.Fatalf("beacon state beacons = %d, want %d", len(got.Beacons), len(want.Beacons))
	}
	for i := range want.Beacons {
		g, w := got.Beacons[i], want.Beacons[i]
		if g.ID != w.ID || g.SquadID != w.SquadID || g.Team != w.Team || g.OwnerID != w.OwnerID ||
			!approx(g.PosX, w.PosX) || !approx(g.PosY, w.PosY) || !approx(g.PosZ, w.PosZ) ||
			!approx(g.Yaw, w.Yaw) || g.Health != w.Health || g.MaxHealth != w.MaxHealth ||
			g.RemainingMs != w.RemainingMs {
			t.Fatalf("beacon info[%d] = %+v, want %+v", i, g, w)
		}
	}
}

func assertDestructionStateEqual(t *testing.T, got, want DestructionState) {
	t.Helper()
	if got.Tick != want.Tick {
		t.Fatalf("destruction tick = %d, want %d", got.Tick, want.Tick)
	}
	if len(got.PartStates) != len(want.PartStates) || len(got.PartHP) != len(want.PartHP) {
		t.Fatalf("destruction parts = %d/%d, want %d/%d", len(got.PartStates), len(got.PartHP), len(want.PartStates), len(want.PartHP))
	}
	for i := range want.PartStates {
		if got.PartStates[i] != want.PartStates[i] || got.PartHP[i] != want.PartHP[i] {
			t.Fatalf("destruction part[%d] = (%d,%d), want (%d,%d)", i, got.PartStates[i], got.PartHP[i], want.PartStates[i], want.PartHP[i])
		}
	}
	if len(got.PlaceableRubble) != len(want.PlaceableRubble) {
		t.Fatalf("destruction placeable rubble = %d, want %d", len(got.PlaceableRubble), len(want.PlaceableRubble))
	}
	for i := range want.PlaceableRubble {
		g, w := got.PlaceableRubble[i], want.PlaceableRubble[i]
		if g.ID != w.ID || g.InstanceID != w.InstanceID ||
			!approx(g.MinX, w.MinX) || !approx(g.MinY, w.MinY) || !approx(g.MinZ, w.MinZ) ||
			!approx(g.MaxX, w.MaxX) || !approx(g.MaxY, w.MaxY) || !approx(g.MaxZ, w.MaxZ) {
			t.Fatalf("destruction placeable rubble[%d] = %+v, want %+v", i, g, w)
		}
	}
	if len(got.Rubble) != len(want.Rubble) {
		t.Fatalf("destruction rubble = %d, want %d", len(got.Rubble), len(want.Rubble))
	}
	for i := range want.Rubble {
		g, w := got.Rubble[i], want.Rubble[i]
		if g.ID != w.ID || g.InstanceID != w.InstanceID ||
			!approx(g.MinX, w.MinX) || !approx(g.MinY, w.MinY) || !approx(g.MinZ, w.MinZ) ||
			!approx(g.MaxX, w.MaxX) || !approx(g.MaxY, w.MaxY) || !approx(g.MaxZ, w.MaxZ) {
			t.Fatalf("destruction rubble[%d] = %+v, want %+v", i, g, w)
		}
	}
}

func assertPlaceablesStateEqual(t *testing.T, got, want PlaceablesState) {
	t.Helper()
	if got.Tick != want.Tick || len(got.Placeables) != len(want.Placeables) {
		t.Fatalf("placeables state header = %+v, want %+v", got, want)
	}
	for i := range want.Placeables {
		g, w := got.Placeables[i], want.Placeables[i]
		if g.ID != w.ID || g.Kind != w.Kind || g.OwnerID != w.OwnerID || g.Team != w.Team ||
			g.Health != w.Health || g.MaxHealth != w.MaxHealth || g.State != w.State || g.Repairing != w.Repairing ||
			!approx(g.PosX, w.PosX) || !approx(g.PosY, w.PosY) || !approx(g.PosZ, w.PosZ) ||
			!approx(g.NormalX, w.NormalX) || !approx(g.NormalY, w.NormalY) || !approx(g.NormalZ, w.NormalZ) ||
			!approx(g.Yaw, w.Yaw) {
			t.Fatalf("placeable[%d] = %+v, want %+v", i, g, w)
		}
	}
}

func assertSpecialStateEqual(t *testing.T, got, want SpecialState) {
	t.Helper()
	if got.Accepted != want.Accepted || got.Reason != want.Reason || got.ClassID != want.ClassID ||
		got.Gadget != want.Gadget || got.ShieldActive != want.ShieldActive ||
		!approx(got.ShieldCooldown, want.ShieldCooldown) || !approx(got.SwingCooldown, want.SwingCooldown) ||
		got.SwingTool != want.SwingTool || got.GrappleActive != want.GrappleActive ||
		!approx(got.GrappleAnchorX, want.GrappleAnchorX) || !approx(got.GrappleAnchorY, want.GrappleAnchorY) ||
		!approx(got.GrappleAnchorZ, want.GrappleAnchorZ) || !approx(got.GrappleCooldown, want.GrappleCooldown) ||
		got.GrappleUses != want.GrappleUses || got.GrappleMaxUses != want.GrappleMaxUses ||
		got.AmmoKitKind != want.AmmoKitKind || got.AmmoKitUses != want.AmmoKitUses ||
		got.AmmoKitMaxUses != want.AmmoKitMaxUses || !approx(got.AmmoKitCooldown, want.AmmoKitCooldown) ||
		got.Grenades != want.Grenades || got.MaxGrenades != want.MaxGrenades ||
		got.Explosives != want.Explosives || got.MaxExplosives != want.MaxExplosives ||
		got.AmmoReserve != want.AmmoReserve || len(got.AmmoKits) != len(want.AmmoKits) {
		t.Fatalf("special state = %+v, want %+v", got, want)
	}
	for i := range want.AmmoKits {
		g, w := got.AmmoKits[i], want.AmmoKits[i]
		if g.ID != w.ID || g.Kind != w.Kind || g.OwnerID != w.OwnerID || g.Team != w.Team ||
			!approx(g.PosX, w.PosX) || !approx(g.PosY, w.PosY) || !approx(g.PosZ, w.PosZ) ||
			!approx(g.Radius, w.Radius) || g.Charges != w.Charges || g.MaxCharges != w.MaxCharges ||
			g.RemainingMs != w.RemainingMs {
			t.Fatalf("ammo kit[%d] = %+v, want %+v", i, g, w)
		}
	}
}

func assertVehiclesStateEqual(t *testing.T, got, want VehiclesState) {
	t.Helper()
	if got.Tick != want.Tick || len(got.Vehicles) != len(want.Vehicles) {
		t.Fatalf("vehicles state header = %+v, want %+v", got, want)
	}
	for i := range want.Vehicles {
		g, w := got.Vehicles[i], want.Vehicles[i]
		if g.ID != w.ID || g.Type != w.Type || g.Team != w.Team ||
			g.Health != w.Health || g.MaxHealth != w.MaxHealth || g.Alive != w.Alive || g.SeatCount != w.SeatCount ||
			!approx(g.PosX, w.PosX) || !approx(g.PosY, w.PosY) || !approx(g.PosZ, w.PosZ) ||
			!approx(g.Yaw, w.Yaw) || !approx(g.Speed, w.Speed) {
			t.Fatalf("vehicle[%d] = %+v, want %+v", i, g, w)
		}
		if len(g.Seats) != len(w.Seats) {
			t.Fatalf("vehicle[%d] seats = %+v, want %+v", i, g.Seats, w.Seats)
		}
		for j := range w.Seats {
			if g.Seats[j] != w.Seats[j] {
				t.Fatalf("vehicle[%d] seat[%d] = %+v, want %+v", i, j, g.Seats[j], w.Seats[j])
			}
		}
	}
}

func assertMarkerStateEqual(t *testing.T, got, want MarkerState) {
	t.Helper()
	if got.Tick != want.Tick || len(got.Markers) != len(want.Markers) {
		t.Fatalf("marker state = %+v, want %+v", got, want)
	}
	for i := range want.Markers {
		g, w := got.Markers[i], want.Markers[i]
		if g.ID != w.ID || g.OwnerID != w.OwnerID || g.Team != w.Team || g.SquadID != w.SquadID ||
			g.Type != w.Type || g.Scope != w.Scope || g.PosX != w.PosX || g.PosY != w.PosY ||
			g.PosZ != w.PosZ || g.Yaw != w.Yaw || g.CreatedTick != w.CreatedTick || g.ExpireTick != w.ExpireTick || g.Bonus != w.Bonus {
			t.Fatalf("marker[%d] = %+v, want %+v", i, g, w)
		}
	}
}

func assertReconStateEqual(t *testing.T, got, want ReconState) {
	t.Helper()
	if got.Accepted != want.Accepted || got.Reason != want.Reason || got.ClassID != want.ClassID ||
		got.DroneActive != want.DroneActive || got.DroneID != want.DroneID ||
		!approx(got.DroneX, want.DroneX) || !approx(got.DroneY, want.DroneY) || !approx(got.DroneZ, want.DroneZ) ||
		!approx(got.DroneYaw, want.DroneYaw) || got.DroneHealth != want.DroneHealth ||
		got.DroneMaxHealth != want.DroneMaxHealth || got.DroneExpireMs != want.DroneExpireMs ||
		!approx(got.DroneCooldown, want.DroneCooldown) || got.DroneUses != want.DroneUses ||
		got.DroneMaxUses != want.DroneMaxUses || got.DroneMaxActive != want.DroneMaxActive ||
		!approx(got.DroneScanRadius, want.DroneScanRadius) || got.DroneScanEnabled != want.DroneScanEnabled ||
		got.DroneDetonateEnabled != want.DroneDetonateEnabled || got.DroneAutoMark != want.DroneAutoMark ||
		got.MarkerBonus != want.MarkerBonus || !approx(got.MarkerTTLMultiplier, want.MarkerTTLMultiplier) ||
		!approx(got.MarkerCooldownMultiplier, want.MarkerCooldownMultiplier) ||
		got.MarkerMaxPerPlayer != want.MarkerMaxPerPlayer ||
		!approx(got.MarkerRangeMultiplier, want.MarkerRangeMultiplier) ||
		len(got.Detected) != len(want.Detected) || len(got.Drones) != len(want.Drones) {
		t.Fatalf("recon state = %+v, want %+v", got, want)
	}
	for i := range want.Detected {
		g, w := got.Detected[i], want.Detected[i]
		if g.PlayerID != w.PlayerID || g.Team != w.Team || !approx(g.PosX, w.PosX) ||
			!approx(g.PosY, w.PosY) || !approx(g.PosZ, w.PosZ) || !approx(g.Distance, w.Distance) ||
			g.LastSeenTick != w.LastSeenTick {
			t.Fatalf("recon detected[%d] = %+v, want %+v", i, g, w)
		}
	}
	for i := range want.Drones {
		g, w := got.Drones[i], want.Drones[i]
		if g.ID != w.ID || g.OwnerID != w.OwnerID || g.Team != w.Team ||
			!approx(g.PosX, w.PosX) || !approx(g.PosY, w.PosY) || !approx(g.PosZ, w.PosZ) ||
			!approx(g.Yaw, w.Yaw) || g.Health != w.Health || g.MaxHealth != w.MaxHealth ||
			g.ExpireMs != w.ExpireMs || len(g.Detected) != len(w.Detected) {
			t.Fatalf("recon drone[%d] = %+v, want %+v", i, g, w)
		}
	}
}
