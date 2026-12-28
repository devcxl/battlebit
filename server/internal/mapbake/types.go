// Package mapbake defines the unified map source format and the deterministic
// baker that produces the server collision package and the client render
// package from a single source of truth.
package mapbake

const (
	FormatVersion = 1
	// ChunkSize is the client static-render chunk edge length in meters.
	ChunkSize = 128.0
	// SpatialHashCellSize is the server static-box spatial hash cell size in meters.
	SpatialHashCellSize = 8.0
	// DefaultPlayableFraction is only documentation; playable size is explicit in source.
)

// Vec3 is a 3D point/vector in meters (+Y up, right-handed).
type Vec3 [3]float64

// Box3 is an axis-aligned box in meters.
type Box3 struct {
	Min Vec3 `json:"min"`
	Max Vec3 `json:"max"`
}

// Source is shared/maps/<map>/source.json.
type Source struct {
	FormatVersion int              `json:"formatVersion"`
	ID            string           `json:"id"`
	Name          string           `json:"name"`
	Description   string           `json:"description,omitempty"`
	Terrain       TerrainSource    `json:"terrain"`
	PrefabLibrary string           `json:"prefabLibrary"`
	Instances     []PrefabInstance `json:"instances"`
	ControlPoints []ControlPoint   `json:"controlPoints"`
	SpawnZones    []SpawnZone      `json:"spawnZones"`
	VehicleSpawns []VehicleSpawn   `json:"vehicleSpawns"`
}

// TerrainSource describes terrain dimensions and heightmap origin.
type TerrainSource struct {
	Size             float64         `json:"size"`
	PlayableSize     float64         `json:"playableSize,omitempty"`
	Resolution       float64         `json:"resolution"`
	RenderResolution float64         `json:"renderResolution,omitempty"`
	Heightmap        HeightmapSource `json:"heightmap"`
}

// HeightmapSource is either a procedural seed or a reference to a raw f32 file.
type HeightmapSource struct {
	Kind       string  `json:"kind"`                // "procedural" | "reference"
	Generator  string  `json:"generator,omitempty"` // "flat" | "hills"
	Seed       int64   `json:"seed,omitempty"`
	BaseHeight float64 `json:"baseHeight,omitempty"`
	Amplitude  float64 `json:"amplitude,omitempty"`
	Frequency  float64 `json:"frequency,omitempty"`
	// Path is relative to the map directory. Little-endian float32,
	// row-major (z outer, x inner), samplesPerSide^2 values.
	Path string `json:"path,omitempty"`
}

// PrefabLibrary is shared/maps/prefabs.json.
type PrefabLibrary struct {
	FormatVersion int         `json:"formatVersion"`
	Prefabs       []PrefabDef `json:"prefabs"`
}

// PrefabDef is a reusable building/prop definition made of destroyable parts.
type PrefabDef struct {
	ID    string       `json:"id"`
	Kind  string       `json:"kind"`
	Tags  []string     `json:"tags,omitempty"`
	Parts []PrefabPart `json:"parts"`
}

// PrefabPart is the smallest destructible/collidable structure unit.
// Type/Critical/Weight/DamageMultiplier/DebrisShape are append-only T21
// destruction metadata; older sources missing them get safe defaults.
type PrefabPart struct {
	ID               string  `json:"id"`
	Material         string  `json:"material"`
	LocalBox         Box3    `json:"localBox"`
	Collidable       bool    `json:"collidable"`
	Destructible     bool    `json:"destructible"`
	HP               int     `json:"hp,omitempty"`
	Debris           []Box3  `json:"debris,omitempty"`
	Type             string  `json:"type,omitempty"`             // wall/window/door/stairs/column/roof/...
	Critical         bool    `json:"critical,omitempty"`         // key load-bearing part (destruction triggers collapse)
	Weight           float64 `json:"weight,omitempty"`           // structural weight for weighted collapse ratio (default 1)
	DamageMultiplier float64 `json:"damageMultiplier,omitempty"` // per-part incoming damage multiplier (default 1)
	DebrisShape      string  `json:"debrisShape,omitempty"`      // pre-fractured debris shape placeholder (default "box" when debris exists)
}

// PrefabInstance places a prefab in the world.
type PrefabInstance struct {
	ID       string  `json:"id"`
	Prefab   string  `json:"prefab"`
	Position Vec3    `json:"position"`
	YawDeg   float64 `json:"yawDeg,omitempty"`
}

// ControlPoint is a Conquest capture point.
type ControlPoint struct {
	ID           string  `json:"id"`
	Name         string  `json:"name"`
	Position     Vec3    `json:"position"`
	Radius       float64 `json:"radius"`
	InitialOwner string  `json:"initialOwner,omitempty"` // ""|"neutral"|"blue"|"red"
}

// SpawnZone is a team spawn area plus explicit spawn points.
type SpawnZone struct {
	ID     string `json:"id"`
	Team   string `json:"team"`
	Min    Vec3   `json:"min"`
	Max    Vec3   `json:"max"`
	Points []Vec3 `json:"points"`
}

// VehicleSpawn is a configured vehicle spawn point.
type VehicleSpawn struct {
	ID              string  `json:"id"`
	Team            string  `json:"team"`
	Vehicle         string  `json:"vehicle"`
	Position        Vec3    `json:"position"`
	YawDeg          float64 `json:"yawDeg,omitempty"`
	CooldownSeconds int     `json:"cooldownSeconds,omitempty"`
}

// BakedTerrain is the baked heightfield shared by collision and render packages.
type BakedTerrain struct {
	Size             float64   `json:"size"`
	Resolution       float64   `json:"resolution"`
	SamplesPerSide   int       `json:"samplesPerSide"`
	Heights          []float64 `json:"heights"`
	RenderResolution float64   `json:"renderResolution,omitempty"`
}

// StaticBox is a world-space collision box produced from a prefab part.
// ID is the stable part id "<instanceId>/<partId>" used by destruction state,
// events and rubble box replacement.
type StaticBox struct {
	ID               string  `json:"id"`
	InstanceID       string  `json:"instanceId"`
	PrefabID         string  `json:"prefabId"`
	PartID           string  `json:"partId"`
	Min              Vec3    `json:"min"`
	Max              Vec3    `json:"max"`
	Destructible     bool    `json:"destructible"`
	HP               int     `json:"hp,omitempty"`
	Material         string  `json:"material"`
	PartType         string  `json:"partType,omitempty"`
	Critical         bool    `json:"critical,omitempty"`
	Weight           float64 `json:"weight,omitempty"`
	DamageMultiplier float64 `json:"damageMultiplier,omitempty"`
	DebrisShape      string  `json:"debrisShape,omitempty"`
	DebrisCount      int     `json:"debrisCount,omitempty"`
}

// SpatialHashInfo documents the baked spatial hash cell size.
type SpatialHashInfo struct {
	CellSize float64 `json:"cellSize"`
}

// CollisionPackage is the server-side baked package.
type CollisionPackage struct {
	FormatVersion int             `json:"formatVersion"`
	MapID         string          `json:"mapId"`
	SourceHash    string          `json:"sourceHash"`
	ContentHash   string          `json:"contentHash"`
	Terrain       BakedTerrain    `json:"terrain"`
	Bounds        Box3            `json:"bounds"`
	PlayableSize  float64         `json:"playableSize"`
	SpatialHash   SpatialHashInfo `json:"spatialHash"`
	StaticBoxes   []StaticBox     `json:"staticBoxes"`
	ControlPoints []ControlPoint  `json:"controlPoints"`
	SpawnZones    []SpawnZone     `json:"spawnZones"`
	VehicleSpawns []VehicleSpawn  `json:"vehicleSpawns"`
}

// ChunkGrid describes the 128m chunk coverage of the terrain.
type ChunkGrid struct {
	MinX   int `json:"minX"`
	MinZ   int `json:"minZ"`
	CountX int `json:"countX"`
	CountZ int `json:"countZ"`
}

// ChunkInstance is a prefab instance reference inside a render chunk.
type ChunkInstance struct {
	ID       string  `json:"id"`
	PrefabID string  `json:"prefabId"`
	Position Vec3    `json:"position"`
	YawDeg   float64 `json:"yawDeg,omitempty"`
	Bounds   Box3    `json:"bounds"`
}

// RenderChunk is one 128m static render chunk.
type RenderChunk struct {
	ID        string          `json:"id"`
	Coord     [2]int          `json:"coord"`
	Origin    Vec3            `json:"origin"`
	Size      float64         `json:"size"`
	Instances []ChunkInstance `json:"instances"`
}

// RenderPackage is the client-side baked package.
type RenderPackage struct {
	FormatVersion int            `json:"formatVersion"`
	MapID         string         `json:"mapId"`
	SourceHash    string         `json:"sourceHash"`
	ContentHash   string         `json:"contentHash"`
	Terrain       BakedTerrain   `json:"terrain"`
	Bounds        Box3           `json:"bounds"`
	PlayableSize  float64        `json:"playableSize"`
	ChunkSize     float64        `json:"chunkSize"`
	ChunkGrid     ChunkGrid      `json:"chunkGrid"`
	Chunks        []RenderChunk  `json:"chunks"`
	Prefabs       []PrefabDef    `json:"prefabs"`
	ControlPoints []ControlPoint `json:"controlPoints"`
	SpawnZones    []SpawnZone    `json:"spawnZones"`
	VehicleSpawns []VehicleSpawn `json:"vehicleSpawns"`
}

// LoadedSource is a validated source together with its prefab library.
type LoadedSource struct {
	Source     Source
	Prefabs    PrefabLibrary
	PrefabMap  map[string]PrefabDef
	Dir        string
	SourcePath string
	SourceHash string
}

// BakeResult contains both baked packages and their exact serialized bytes.
type BakeResult struct {
	Collision      *CollisionPackage
	Render         *RenderPackage
	CollisionBytes []byte
	RenderBytes    []byte
	SourceHash     string
}
