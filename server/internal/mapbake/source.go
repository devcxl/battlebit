package mapbake

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path/filepath"
)

// LoadSourceFile reads and validates source.json and its referenced prefab library.
func LoadSourceFile(path string) (*LoadedSource, error) {
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("read source: %w", err)
	}
	var src Source
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&src); err != nil {
		return nil, fmt.Errorf("decode source %s: %w", path, err)
	}

	dir := filepath.Dir(path)
	if src.PrefabLibrary == "" {
		return nil, fmt.Errorf("source %s: prefabLibrary is required", path)
	}
	libPath := filepath.Join(dir, src.PrefabLibrary)
	libRaw, err := os.ReadFile(libPath)
	if err != nil {
		return nil, fmt.Errorf("read prefab library: %w", err)
	}
	var lib PrefabLibrary
	dec = json.NewDecoder(bytes.NewReader(libRaw))
	dec.DisallowUnknownFields()
	if err := dec.Decode(&lib); err != nil {
		return nil, fmt.Errorf("decode prefab library %s: %w", libPath, err)
	}

	if err := normalizeSource(&src); err != nil {
		return nil, err
	}
	if err := validatePrefabLibrary(&lib); err != nil {
		return nil, err
	}
	prefabMap := make(map[string]PrefabDef, len(lib.Prefabs))
	for _, p := range lib.Prefabs {
		prefabMap[p.ID] = p
	}
	if err := validateSource(&src, prefabMap); err != nil {
		return nil, err
	}

	ls := &LoadedSource{
		Source:     src,
		Prefabs:    lib,
		PrefabMap:  prefabMap,
		Dir:        dir,
		SourcePath: path,
	}
	ls.SourceHash = computeSourceHash(src, lib)
	return ls, nil
}

func normalizeSource(src *Source) error {
	if src.FormatVersion != FormatVersion {
		return fmt.Errorf("source %q: unsupported formatVersion %d (want %d)", src.ID, src.FormatVersion, FormatVersion)
	}
	if src.Terrain.PlayableSize == 0 {
		src.Terrain.PlayableSize = src.Terrain.Size
	}
	return nil
}

func computeSourceHash(src Source, lib PrefabLibrary) string {
	srcBytes, _ := json.Marshal(src)
	libBytes, _ := json.Marshal(lib)
	h := sha256.New()
	h.Write([]byte("battlebit-map-source-v1\nsource:"))
	h.Write(srcBytes)
	h.Write([]byte("\nprefabs:"))
	h.Write(libBytes)
	return hex.EncodeToString(h.Sum(nil))
}

func validatePrefabLibrary(lib *PrefabLibrary) error {
	if lib.FormatVersion != FormatVersion {
		return fmt.Errorf("prefab library: unsupported formatVersion %d", lib.FormatVersion)
	}
	if len(lib.Prefabs) == 0 {
		return fmt.Errorf("prefab library: at least one prefab is required")
	}
	seen := map[string]bool{}
	for i, p := range lib.Prefabs {
		if p.ID == "" {
			return fmt.Errorf("prefab[%d]: id is required", i)
		}
		if seen[p.ID] {
			return fmt.Errorf("prefab %q: duplicate id", p.ID)
		}
		seen[p.ID] = true
		if len(p.Parts) == 0 {
			return fmt.Errorf("prefab %q: at least one part is required", p.ID)
		}
		partSeen := map[string]bool{}
		for _, part := range p.Parts {
			if part.ID == "" {
				return fmt.Errorf("prefab %q: part id is required", p.ID)
			}
			if partSeen[part.ID] {
				return fmt.Errorf("prefab %q: duplicate part id %q", p.ID, part.ID)
			}
			partSeen[part.ID] = true
			if part.Material == "" {
				return fmt.Errorf("prefab %q part %q: material is required", p.ID, part.ID)
			}
			if err := validateBox(part.LocalBox); err != nil {
				return fmt.Errorf("prefab %q part %q: %w", p.ID, part.ID, err)
			}
			if part.Destructible && part.HP <= 0 {
				return fmt.Errorf("prefab %q part %q: destructible part requires hp > 0", p.ID, part.ID)
			}
			if part.Weight < 0 || !isFinite(part.Weight) {
				return fmt.Errorf("prefab %q part %q: weight must be a finite non-negative number", p.ID, part.ID)
			}
			if part.DamageMultiplier < 0 || !isFinite(part.DamageMultiplier) {
				return fmt.Errorf("prefab %q part %q: damageMultiplier must be a finite non-negative number", p.ID, part.ID)
			}
			for j, d := range part.Debris {
				if err := validateBox(d); err != nil {
					return fmt.Errorf("prefab %q part %q debris[%d]: %w", p.ID, part.ID, j, err)
				}
			}
		}
	}
	return nil
}

func validateSource(src *Source, prefabs map[string]PrefabDef) error {
	if src.ID == "" {
		return fmt.Errorf("source: id is required")
	}
	if !isFinite(src.Terrain.Size) || src.Terrain.Size <= 0 {
		return fmt.Errorf("source %q: terrain.size must be > 0", src.ID)
	}
	if !isFinite(src.Terrain.Resolution) || src.Terrain.Resolution <= 0 {
		return fmt.Errorf("source %q: terrain.resolution must be > 0", src.ID)
	}
	if src.Terrain.Resolution > src.Terrain.Size {
		return fmt.Errorf("source %q: terrain.resolution must be <= terrain.size", src.ID)
	}
	samples := src.Terrain.Size / src.Terrain.Resolution
	if math.Abs(samples-math.Round(samples)) > 1e-9 || math.Round(samples) < 1 {
		return fmt.Errorf("source %q: terrain.size/resolution must be a positive integer (got %v)", src.ID, samples)
	}
	if src.Terrain.RenderResolution != 0 {
		rr := src.Terrain.RenderResolution
		if !isFinite(rr) || rr < src.Terrain.Resolution {
			return fmt.Errorf("source %q: terrain.renderResolution must be >= resolution", src.ID)
		}
		stride := rr / src.Terrain.Resolution
		if math.Abs(stride-math.Round(stride)) > 1e-9 || math.Round(stride) < 1 {
			return fmt.Errorf("source %q: terrain.renderResolution must be a positive integer multiple of resolution", src.ID)
		}
		cells := src.Terrain.Size / rr
		if math.Abs(cells-math.Round(cells)) > 1e-9 || math.Round(cells) < 1 {
			return fmt.Errorf("source %q: terrain.size/renderResolution must be a positive integer", src.ID)
		}
	}
	if !isFinite(src.Terrain.PlayableSize) || src.Terrain.PlayableSize <= 0 || src.Terrain.PlayableSize > src.Terrain.Size {
		return fmt.Errorf("source %q: playableSize must be in (0, size]", src.ID)
	}
	hm := src.Terrain.Heightmap
	switch hm.Kind {
	case "procedural":
		switch hm.Generator {
		case "flat":
		case "hills":
			if hm.Amplitude < 0 || !isFinite(hm.Amplitude) {
				return fmt.Errorf("source %q: invalid heightmap amplitude", src.ID)
			}
			if hm.Frequency < 0 || !isFinite(hm.Frequency) {
				return fmt.Errorf("source %q: invalid heightmap frequency", src.ID)
			}
		default:
			return fmt.Errorf("source %q: unsupported procedural generator %q", src.ID, hm.Generator)
		}
	case "reference":
		if hm.Path == "" {
			return fmt.Errorf("source %q: reference heightmap requires path", src.ID)
		}
	default:
		return fmt.Errorf("source %q: unsupported heightmap kind %q", src.ID, hm.Kind)
	}

	instSeen := map[string]bool{}
	for i, inst := range src.Instances {
		if inst.ID == "" {
			return fmt.Errorf("source %q: instances[%d] id is required", src.ID, i)
		}
		if instSeen[inst.ID] {
			return fmt.Errorf("source %q: duplicate instance id %q", src.ID, inst.ID)
		}
		instSeen[inst.ID] = true
		if _, ok := prefabs[inst.Prefab]; !ok {
			return fmt.Errorf("source %q: instance %q references unknown prefab %q", src.ID, inst.ID, inst.Prefab)
		}
		if err := validateVec3(inst.Position); err != nil {
			return fmt.Errorf("source %q instance %q: %w", src.ID, inst.ID, err)
		}
		if !isFinite(inst.YawDeg) {
			return fmt.Errorf("source %q instance %q: yawDeg must be finite", src.ID, inst.ID)
		}
	}

	cpSeen := map[string]bool{}
	for i, cp := range src.ControlPoints {
		if cp.ID == "" {
			return fmt.Errorf("source %q: controlPoints[%d] id is required", src.ID, i)
		}
		if cpSeen[cp.ID] {
			return fmt.Errorf("source %q: duplicate control point id %q", src.ID, cp.ID)
		}
		cpSeen[cp.ID] = true
		if cp.Name == "" {
			return fmt.Errorf("source %q control point %q: name is required", src.ID, cp.ID)
		}
		if err := validateVec3(cp.Position); err != nil {
			return fmt.Errorf("source %q control point %q: %w", src.ID, cp.ID, err)
		}
		if !isFinite(cp.Radius) || cp.Radius <= 0 {
			return fmt.Errorf("source %q control point %q: radius must be > 0", src.ID, cp.ID)
		}
		switch cp.InitialOwner {
		case "", "neutral", "blue", "red":
		default:
			return fmt.Errorf("source %q control point %q: initialOwner must be neutral, blue or red", src.ID, cp.ID)
		}
	}

	szSeen := map[string]bool{}
	for _, sz := range src.SpawnZones {
		if sz.ID == "" {
			return fmt.Errorf("source %q: spawn zone id is required", src.ID)
		}
		if szSeen[sz.ID] {
			return fmt.Errorf("source %q: duplicate spawn zone id %q", src.ID, sz.ID)
		}
		szSeen[sz.ID] = true
		if sz.Team != "blue" && sz.Team != "red" {
			return fmt.Errorf("source %q spawn zone %q: team must be blue or red", src.ID, sz.ID)
		}
		if err := validateBox(Box3{Min: sz.Min, Max: sz.Max}); err != nil {
			return fmt.Errorf("source %q spawn zone %q: %w", src.ID, sz.ID, err)
		}
		for j, p := range sz.Points {
			if err := validateVec3(p); err != nil {
				return fmt.Errorf("source %q spawn zone %q point[%d]: %w", src.ID, sz.ID, j, err)
			}
		}
	}

	vsSeen := map[string]bool{}
	for _, vs := range src.VehicleSpawns {
		if vs.ID == "" {
			return fmt.Errorf("source %q: vehicle spawn id is required", src.ID)
		}
		if vsSeen[vs.ID] {
			return fmt.Errorf("source %q: duplicate vehicle spawn id %q", src.ID, vs.ID)
		}
		vsSeen[vs.ID] = true
		if vs.Team != "blue" && vs.Team != "red" {
			return fmt.Errorf("source %q vehicle spawn %q: team must be blue or red", src.ID, vs.ID)
		}
		if vs.Vehicle == "" {
			return fmt.Errorf("source %q vehicle spawn %q: vehicle is required", src.ID, vs.ID)
		}
		if err := validateVec3(vs.Position); err != nil {
			return fmt.Errorf("source %q vehicle spawn %q: %w", src.ID, vs.ID, err)
		}
		if !isFinite(vs.YawDeg) {
			return fmt.Errorf("source %q vehicle spawn %q: yawDeg must be finite", src.ID, vs.ID)
		}
		if vs.CooldownSeconds < 0 {
			return fmt.Errorf("source %q vehicle spawn %q: cooldownSeconds must not be negative", src.ID, vs.ID)
		}
	}
	return nil
}

func validateVec3(v Vec3) error {
	for _, c := range v {
		if !isFinite(c) {
			return fmt.Errorf("vector contains non-finite value")
		}
	}
	return nil
}

func validateBox(b Box3) error {
	if err := validateVec3(b.Min); err != nil {
		return err
	}
	if err := validateVec3(b.Max); err != nil {
		return err
	}
	for i := 0; i < 3; i++ {
		if b.Min[i] > b.Max[i] {
			return fmt.Errorf("box min[%d] > max[%d]", i, i)
		}
	}
	return nil
}

func isFinite(v float64) bool {
	return !math.IsNaN(v) && !math.IsInf(v, 0)
}
