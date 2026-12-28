package destruction

import (
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"fmt"
	"math"
	"sort"

	"github.com/devcxl/battlebit/server/internal/mapbake"
	"github.com/devcxl/battlebit/server/internal/mapcollision"
)

// DamageKind selects the material table multiplier.
type DamageKind int

const (
	DamageProjectile DamageKind = iota
	DamageExplosion
)

// PartState is the authoritative state of one prefab part.
type PartState uint8

const (
	PartIntact    PartState = 0
	PartDamaged   PartState = 1
	PartDestroyed PartState = 2
	PartRubble    PartState = 3
)

// ChangeKind identifies a destruction state transition emitted by State.
type ChangeKind int

const (
	ChangePartDamaged ChangeKind = iota + 1
	ChangePartDestroyed
	ChangeStructureCollapsed
)

// Collapse reason values carried in Change.Reason and protocol events.
const (
	CollapseReasonThreshold uint8 = 1
	CollapseReasonCritical  uint8 = 2
)

// Part is the immutable metadata plus mutable HP/state of one collidable part.
// Index is stable (collision package staticBoxes order) and used by the
// destruction state bitmap.
type Part struct {
	Index            uint32
	ID               string
	InstanceID       string
	PrefabID         string
	PartID           string
	PartType         string
	Material         string
	Min              mapbake.Vec3
	Max              mapbake.Vec3
	MaxHP            int
	HP               int
	State            PartState
	Destructible     bool
	Critical         bool
	Weight           float64
	DamageMultiplier float64
	DebrisShape      string
	DebrisCount      int
}

// RubbleBox is a simplified static collision box generated on collapse.
type RubbleBox struct {
	ID         string
	InstanceID string
	Min        mapbake.Vec3
	Max        mapbake.Vec3
}

// Change is one deterministic destruction transition. Room converts these to
// reliable protocol events.
type Change struct {
	Kind        ChangeKind
	Tick        uint32
	ActorID     uint32
	PartIndex   uint32
	PartID      string
	InstanceID  string
	HP          int
	MaxHP       int
	Damage      int
	Value       float64
	Reason      uint8
	RubbleCount int
	Pos         mapbake.Vec3
}

// ExplosionParams overrides explosion defaults; zero fields use Config values.
type ExplosionParams struct {
	Radius float64
	Damage float64
}

type instanceInfo struct {
	ID           string
	PartIndices  []uint32
	Destructible []uint32
	Min          mapbake.Vec3
	Max          mapbake.Vec3
	HasBounds    bool
	Collapsed    bool
}

// State holds the server-authoritative destruction state for one room/world.
type State struct {
	cfg           Config
	world         *mapcollision.World
	parts         []Part
	partIndex     map[string]uint32
	instances     map[string]*instanceInfo
	instanceOrder []string
	originalBoxes []mapbake.StaticBox
	active        map[string]bool
	collapsed     []string
	rubble        []RubbleBox
}

// New builds a destruction state from the current boxes of world. Parts are
// indexed in collision package order so the state bitmap is stable across
// rooms and keyframes.
func New(cfg Config, world *mapcollision.World) (*State, error) {
	normalized, err := cfg.Normalize()
	if err != nil {
		return nil, err
	}
	if world == nil {
		return nil, fmt.Errorf("destruction: world is required")
	}
	boxes := world.Boxes()
	s := &State{
		cfg:           normalized,
		world:         world,
		partIndex:     make(map[string]uint32, len(boxes)),
		instances:     make(map[string]*instanceInfo),
		originalBoxes: append([]mapbake.StaticBox(nil), boxes...),
		active:        make(map[string]bool, len(boxes)),
	}
	seen := make(map[string]bool, len(boxes))
	for i, box := range boxes {
		if seen[box.ID] {
			return nil, fmt.Errorf("destruction: duplicate part id %q", box.ID)
		}
		seen[box.ID] = true
		weight := box.Weight
		if weight <= 0 {
			weight = 1
		}
		damageMul := box.DamageMultiplier
		if damageMul <= 0 {
			damageMul = 1
		}
		part := Part{
			Index:            uint32(i),
			ID:               box.ID,
			InstanceID:       box.InstanceID,
			PrefabID:         box.PrefabID,
			PartID:           box.PartID,
			PartType:         box.PartType,
			Material:         box.Material,
			Min:              box.Min,
			Max:              box.Max,
			MaxHP:            box.HP,
			HP:               box.HP,
			State:            PartIntact,
			Destructible:     box.Destructible,
			Critical:         box.Critical,
			Weight:           weight,
			DamageMultiplier: damageMul,
			DebrisShape:      box.DebrisShape,
			DebrisCount:      box.DebrisCount,
		}
		s.parts = append(s.parts, part)
		s.partIndex[part.ID] = part.Index
		s.active[part.ID] = true
		inst := s.instances[part.InstanceID]
		if inst == nil {
			inst = &instanceInfo{ID: part.InstanceID}
			s.instances[part.InstanceID] = inst
			s.instanceOrder = append(s.instanceOrder, part.InstanceID)
		}
		inst.PartIndices = append(inst.PartIndices, part.Index)
		if part.Destructible {
			inst.Destructible = append(inst.Destructible, part.Index)
		}
		if !inst.HasBounds {
			inst.Min = part.Min
			inst.Max = part.Max
			inst.HasBounds = true
		} else {
			for k := 0; k < 3; k++ {
				if part.Min[k] < inst.Min[k] {
					inst.Min[k] = part.Min[k]
				}
				if part.Max[k] > inst.Max[k] {
					inst.Max[k] = part.Max[k]
				}
			}
		}
	}
	return s, nil
}

// Config returns the normalized destruction config.
func (s *State) Config() Config { return s.cfg }

// World returns the collision world mutated by destruction.
func (s *State) World() *mapcollision.World { return s.world }

// PartCount returns the number of parts tracked in the state bitmap.
func (s *State) PartCount() int { return len(s.parts) }

// Parts returns a copy of all parts in stable index order.
func (s *State) Parts() []Part {
	out := make([]Part, len(s.parts))
	copy(out, s.parts)
	return out
}

// Part returns one part by stable ID.
func (s *State) Part(id string) (Part, bool) {
	idx, ok := s.partIndex[id]
	if !ok {
		return Part{}, false
	}
	return s.parts[idx], true
}

// RubbleBoxes returns generated rubble boxes in deterministic creation order.
func (s *State) RubbleBoxes() []RubbleBox {
	return append([]RubbleBox(nil), s.rubble...)
}

// IsCollapsed reports whether an instance has collapsed.
func (s *State) IsCollapsed(instanceID string) bool {
	inst := s.instances[instanceID]
	return inst != nil && inst.Collapsed
}

// DamagedRatio returns the weighted (or count) ratio of damaged/destroyed
// destructible parts for an instance.
func (s *State) DamagedRatio(instanceID string) float64 {
	inst := s.instances[instanceID]
	if inst == nil {
		return 0
	}
	return s.damagedRatioLocked(inst)
}

func (s *State) damagedRatioLocked(inst *instanceInfo) float64 {
	if len(inst.Destructible) == 0 {
		return 0
	}
	if !s.cfg.WeightedRatio {
		damaged := 0
		for _, idx := range inst.Destructible {
			st := s.parts[idx].State
			if st == PartDamaged || st == PartDestroyed {
				damaged++
			}
		}
		return float64(damaged) / float64(len(inst.Destructible))
	}
	total := 0.0
	damaged := 0.0
	for _, idx := range inst.Destructible {
		p := s.parts[idx]
		w := p.Weight
		if w <= 0 {
			w = 1
		}
		total += w
		if p.State == PartDamaged || p.State == PartDestroyed {
			damaged += w
		}
	}
	if total <= 0 {
		return 0
	}
	return damaged / total
}

func (s *State) materialFor(material string) MaterialConfig {
	if m, ok := s.cfg.Materials[material]; ok {
		return m
	}
	if m, ok := s.cfg.Materials["default"]; ok {
		return m
	}
	return MaterialConfig{ProjectileMultiplier: 1, ExplosionMultiplier: 1}
}

// EffectiveMaterialDamage computes the integer HP loss for one hit against a
// material using the same damage table as prefab parts. Placeables reuse this
// so fortifications/mines share the destruction material model.
func (s *State) EffectiveMaterialDamage(material string, raw float64, kind DamageKind) int {
	if raw <= 0 || !finite(raw) {
		return 0
	}
	mat := s.materialFor(material)
	mult := mat.ProjectileMultiplier
	if kind == DamageExplosion {
		mult = mat.ExplosionMultiplier
	}
	eff := raw*mult - mat.FlatResistance
	if eff < 1 {
		eff = 1
	}
	return int(math.Round(eff))
}

// EffectiveDamage computes the integer HP loss for one hit against a part.
func (s *State) EffectiveDamage(part Part, raw float64, kind DamageKind) int {
	if raw <= 0 || !finite(raw) {
		return 0
	}
	mat := s.materialFor(part.Material)
	mult := mat.ProjectileMultiplier
	if kind == DamageExplosion {
		mult = mat.ExplosionMultiplier
	}
	partMul := part.DamageMultiplier
	if partMul <= 0 {
		partMul = 1
	}
	eff := raw*mult*partMul - mat.FlatResistance
	if eff < 1 {
		eff = 1
	}
	return int(math.Round(eff))
}

// ApplyDamage applies one direct hit to a part. It is idempotent for unknown,
// non-destructible, already destroyed or rubble parts (returns nil).
func (s *State) ApplyDamage(partID string, raw float64, kind DamageKind, actorID, tick uint32) []Change {
	idx, ok := s.partIndex[partID]
	if !ok {
		return nil
	}
	return s.applyDamageIndexLocked(idx, raw, kind, actorID, tick)
}

func (s *State) applyDamageIndexLocked(idx uint32, raw float64, kind DamageKind, actorID, tick uint32) []Change {
	if int(idx) >= len(s.parts) {
		return nil
	}
	part := &s.parts[idx]
	if !part.Destructible || part.State == PartDestroyed || part.State == PartRubble || part.MaxHP <= 0 {
		return nil
	}
	inst := s.instances[part.InstanceID]
	if inst == nil || inst.Collapsed {
		return nil
	}
	amount := s.EffectiveDamage(*part, raw, kind)
	if amount <= 0 {
		return nil
	}
	center := partCenter(*part)
	var changes []Change
	part.HP -= amount
	if part.HP < 0 {
		part.HP = 0
	}
	if part.HP == 0 {
		part.State = PartDestroyed
		changes = append(changes, Change{
			Kind: ChangePartDestroyed, Tick: tick, ActorID: actorID,
			PartIndex: part.Index, PartID: part.ID, InstanceID: part.InstanceID,
			HP: 0, MaxHP: part.MaxHP, Damage: amount, Pos: center,
		})
		s.removePartBoxLocked(part.ID)
	} else {
		part.State = PartDamaged
		changes = append(changes, Change{
			Kind: ChangePartDamaged, Tick: tick, ActorID: actorID,
			PartIndex: part.Index, PartID: part.ID, InstanceID: part.InstanceID,
			HP: part.HP, MaxHP: part.MaxHP, Damage: amount, Pos: center,
		})
	}
	if reason := s.collapseReasonLocked(inst, *part); reason != 0 {
		changes = append(changes, s.collapseInstanceLocked(inst, reason, part.Index, actorID, tick)...)
	}
	return changes
}

func (s *State) collapseReasonLocked(inst *instanceInfo, trigger Part) uint8 {
	if inst.Collapsed {
		return 0
	}
	if s.cfg.CriticalPartCollapse && trigger.State == PartDestroyed && trigger.Critical {
		return CollapseReasonCritical
	}
	if len(inst.Destructible) < s.cfg.MinPartsForRatioCollapse {
		return 0
	}
	if s.damagedRatioLocked(inst)+1e-9 >= s.cfg.CollapseThreshold {
		return CollapseReasonThreshold
	}
	return 0
}

func (s *State) removePartBoxLocked(partID string) {
	if !s.active[partID] {
		return
	}
	delete(s.active, partID)
	_ = s.world.ReplaceBoxes(mapcollision.BoxChange{RemoveIDs: []string{partID}})
}

func (s *State) collapseInstanceLocked(inst *instanceInfo, reason uint8, triggerIdx uint32, actorID, tick uint32) []Change {
	if inst.Collapsed {
		return nil
	}
	ratio := s.damagedRatioLocked(inst)
	var removeIDs []string
	for _, idx := range inst.PartIndices {
		p := &s.parts[idx]
		if s.active[p.ID] {
			removeIDs = append(removeIDs, p.ID)
			delete(s.active, p.ID)
		}
		if p.State != PartDestroyed && p.State != PartRubble {
			p.State = PartRubble
		}
		p.HP = 0
	}
	rubble := s.generateRubbleBoxesLocked(inst)
	addBoxes := make([]mapbake.StaticBox, 0, len(rubble))
	for _, rb := range rubble {
		addBoxes = append(addBoxes, mapbake.StaticBox{
			ID:         rb.ID,
			InstanceID: rb.InstanceID,
			PrefabID:   "rubble",
			PartID:     rb.ID,
			Min:        rb.Min,
			Max:        rb.Max,
			Material:   "rubble",
			PartType:   "rubble",
		})
	}
	if len(removeIDs) > 0 || len(addBoxes) > 0 {
		_ = s.world.ReplaceBoxes(mapcollision.BoxChange{RemoveIDs: removeIDs, Add: addBoxes})
	}
	inst.Collapsed = true
	s.collapsed = append(s.collapsed, inst.ID)
	s.rubble = append(s.rubble, rubble...)
	triggerPartID := ""
	if int(triggerIdx) < len(s.parts) {
		triggerPartID = s.parts[triggerIdx].ID
	}
	return []Change{{
		Kind: ChangeStructureCollapsed, Tick: tick, ActorID: actorID,
		PartIndex: triggerIdx, PartID: triggerPartID, InstanceID: inst.ID,
		Value: ratio, Reason: reason, RubbleCount: len(rubble),
	}}
}

func (s *State) generateRubbleBoxesLocked(inst *instanceInfo) []RubbleBox {
	if !inst.HasBounds {
		return nil
	}
	width := inst.Max[0] - inst.Min[0]
	depth := inst.Max[2] - inst.Min[2]
	fullHeight := inst.Max[1] - inst.Min[1]
	if width <= 0 || depth <= 0 || fullHeight <= 0 {
		return nil
	}
	maxExtent := s.cfg.Rubble.MaxFootprintExtent
	if maxExtent <= 0 {
		maxExtent = 12
	}
	nx := int(math.Ceil(width / maxExtent))
	nz := int(math.Ceil(depth / maxExtent))
	if nx < 1 {
		nx = 1
	}
	if nz < 1 {
		nz = 1
	}
	height := fullHeight * s.cfg.Rubble.HeightFraction
	if height < s.cfg.Rubble.MinHeight {
		height = s.cfg.Rubble.MinHeight
	}
	if height > s.cfg.Rubble.MaxHeight {
		height = s.cfg.Rubble.MaxHeight
	}
	if height > fullHeight {
		height = fullHeight
	}
	cellW := width / float64(nx)
	cellD := depth / float64(nz)
	out := make([]RubbleBox, 0, nx*nz)
	k := 0
	for iz := 0; iz < nz; iz++ {
		for ix := 0; ix < nx; ix++ {
			minX := cleanFloat(inst.Min[0] + float64(ix)*cellW)
			maxX := cleanFloat(inst.Min[0] + float64(ix+1)*cellW)
			minZ := cleanFloat(inst.Min[2] + float64(iz)*cellD)
			maxZ := cleanFloat(inst.Min[2] + float64(iz+1)*cellD)
			out = append(out, RubbleBox{
				ID:         fmt.Sprintf("rubble/%s/%d", inst.ID, k),
				InstanceID: inst.ID,
				Min:        mapbake.Vec3{minX, inst.Min[1], minZ},
				Max:        mapbake.Vec3{maxX, cleanFloat(inst.Min[1] + height), maxZ},
			})
			k++
		}
	}
	return out
}

// Explosion applies deterministic area damage to all destructible parts in
// radius using closest-point distance, the configured distance falloff curve
// and a binary LOS occlusion penalty (world raycast excluding the target box).
func (s *State) Explosion(center mapbake.Vec3, params ExplosionParams, actorID, tick uint32) []Change {
	radius, damage := s.explosionParams(params)
	var changes []Change
	for i := range s.parts {
		part := &s.parts[i]
		if !part.Destructible || part.State == PartDestroyed || part.State == PartRubble || part.MaxHP <= 0 {
			continue
		}
		inst := s.instances[part.InstanceID]
		if inst != nil && inst.Collapsed {
			continue
		}
		target := closestPoint(center, part.Min, part.Max)
		dist := distance(center, target)
		if dist > radius+1e-9 {
			continue
		}
		t := 0.0
		if radius > 0 {
			t = dist / radius
		}
		mult := s.explosionFalloff(t)
		if s.occludedLocked(center, target, part.ID) {
			mult *= s.cfg.Explosion.LosBlockedMultiplier
		}
		raw := damage * mult
		changes = append(changes, s.applyDamageIndexLocked(uint32(i), raw, DamageExplosion, actorID, tick)...)
	}
	return changes
}

// ExplosionAttenuation returns the attenuated raw explosion damage at a point
// (e.g. a player torso) using the same distance curve and LOS occlusion test.
func (s *State) ExplosionAttenuation(center, target mapbake.Vec3, params ExplosionParams) (float64, bool) {
	return s.ExplosionAttenuationIgnoring(center, target, params, "")
}

// ExplosionAttenuationIgnoring is ExplosionAttenuation while ignoring one
// dynamic box id as an occluder (used by placeables so a fortification does
// not occlude damage to itself from its own collision box).
func (s *State) ExplosionAttenuationIgnoring(center, target mapbake.Vec3, params ExplosionParams, ignoreBoxID string) (float64, bool) {
	radius, damage := s.explosionParams(params)
	dist := distance(center, target)
	if dist > radius+1e-9 {
		return 0, false
	}
	t := 0.0
	if radius > 0 {
		t = dist / radius
	}
	mult := s.explosionFalloff(t)
	occluded := s.occludedLocked(center, target, ignoreBoxID)
	if occluded {
		mult *= s.cfg.Explosion.LosBlockedMultiplier
	}
	return damage * mult, occluded
}

// Occluded reports whether the world blocks line of sight from origin to
// target (binary static-box test, terrain ignored; shared with explosions).
func (s *State) Occluded(origin, target mapbake.Vec3) bool {
	if s == nil {
		return false
	}
	return s.occludedLocked(origin, target, "")
}

// ExplosionLOSMultiplier returns the configured LOS occlusion damage penalty.
func (s *State) ExplosionLOSMultiplier() float64 {
	if s == nil {
		return 0.35
	}
	if s.cfg.Explosion.LosBlockedMultiplier <= 0 {
		return 0.35
	}
	return s.cfg.Explosion.LosBlockedMultiplier
}

// RepairPart restores HP to a damaged destructible part (T23 repair tool).
// Destroyed/rubble/intact parts are rejected (returns false). Restored parts
// at full HP return to PartIntact.
func (s *State) RepairPart(partID string, amount int) (Part, bool) {
	idx, ok := s.partIndex[partID]
	if !ok || amount <= 0 {
		return Part{}, false
	}
	if int(idx) >= len(s.parts) {
		return Part{}, false
	}
	p := &s.parts[idx]
	if !p.Destructible || p.State != PartDamaged || p.HP <= 0 || p.MaxHP <= 0 || p.HP >= p.MaxHP {
		return Part{}, false
	}
	inst := s.instances[p.InstanceID]
	if inst != nil && inst.Collapsed {
		return Part{}, false
	}
	p.HP += amount
	if p.HP >= p.MaxHP {
		p.HP = p.MaxHP
		p.State = PartIntact
	}
	return *p, true
}

// PartCenter returns the world-space center of a part box.
func PartCenter(p Part) mapbake.Vec3 {
	return partCenter(p)
}

func (s *State) explosionParams(params ExplosionParams) (radius, damage float64) {
	radius = params.Radius
	if radius <= 0 {
		radius = s.cfg.Explosion.DefaultRadius
	}
	damage = params.Damage
	if damage <= 0 {
		damage = s.cfg.Explosion.DefaultDamage
	}
	return radius, damage
}

func (s *State) explosionFalloff(t float64) float64 {
	if t < 0 {
		t = 0
	}
	if t > 1 {
		t = 1
	}
	curve := s.cfg.Explosion.FalloffCurve
	if len(curve) == 0 {
		return 1
	}
	if t <= curve[0].Fraction {
		return curve[0].Multiplier
	}
	for i := 1; i < len(curve); i++ {
		a, b := curve[i-1], curve[i]
		if t <= b.Fraction {
			span := b.Fraction - a.Fraction
			if span <= 0 {
				return b.Multiplier
			}
			f := (t - a.Fraction) / span
			return a.Multiplier + (b.Multiplier-a.Multiplier)*f
		}
	}
	return curve[len(curve)-1].Multiplier
}

func (s *State) occludedLocked(origin, target mapbake.Vec3, targetBoxID string) bool {
	dist := distance(origin, target)
	if dist <= 1e-9 {
		return false
	}
	dir := mapbake.Vec3{
		(target[0] - origin[0]) / dist,
		(target[1] - origin[1]) / dist,
		(target[2] - origin[2]) / dist,
	}
	hit, ok := s.world.Raycast(origin, dir, dist)
	if !ok || hit.Kind != "box" {
		return false
	}
	if targetBoxID != "" && hit.BoxID == targetBoxID {
		return false
	}
	return hit.T < dist-1e-6
}

// Reset restores all parts and the collision world to their initial state
// (new match reset).
func (s *State) Reset() {
	current := s.world.Boxes()
	removeIDs := make([]string, 0, len(current))
	for _, b := range current {
		removeIDs = append(removeIDs, b.ID)
	}
	add := append([]mapbake.StaticBox(nil), s.originalBoxes...)
	_ = s.world.ReplaceBoxes(mapcollision.BoxChange{RemoveIDs: removeIDs, Add: add})
	for i := range s.parts {
		s.parts[i].HP = s.parts[i].MaxHP
		s.parts[i].State = PartIntact
	}
	for _, inst := range s.instances {
		inst.Collapsed = false
	}
	s.collapsed = s.collapsed[:0]
	s.rubble = s.rubble[:0]
	s.active = make(map[string]bool, len(s.parts))
	for _, p := range s.parts {
		s.active[p.ID] = true
	}
}

// Digest returns a deterministic SHA-256 digest of the destruction state
// (included in Room.Digest for replay determinism tests).
func (s *State) Digest() string {
	h := sha256.New()
	writeU32 := func(v uint32) {
		var buf [4]byte
		binary.LittleEndian.PutUint32(buf[:], v)
		h.Write(buf[:])
	}
	writeF64 := func(v float64) {
		var buf [8]byte
		binary.LittleEndian.PutUint64(buf[:], math.Float64bits(v))
		h.Write(buf[:])
	}
	writeU32(uint32(len(s.parts)))
	for _, p := range s.parts {
		writeU32(p.Index)
		h.Write([]byte{byte(p.State)})
		writeU32(uint32(p.HP))
	}
	writeU32(uint32(len(s.collapsed)))
	for _, id := range s.collapsed {
		h.Write([]byte(id))
		h.Write([]byte{0})
	}
	writeU32(uint32(len(s.rubble)))
	for _, rb := range s.rubble {
		h.Write([]byte(rb.ID))
		h.Write([]byte{0})
		h.Write([]byte(rb.InstanceID))
		h.Write([]byte{0})
		for k := 0; k < 3; k++ {
			writeF64(rb.Min[k])
			writeF64(rb.Max[k])
		}
	}
	return hex.EncodeToString(h.Sum(nil))
}

func partCenter(p Part) mapbake.Vec3 {
	return mapbake.Vec3{
		(p.Min[0] + p.Max[0]) / 2,
		(p.Min[1] + p.Max[1]) / 2,
		(p.Min[2] + p.Max[2]) / 2,
	}
}

func closestPoint(p, min, max mapbake.Vec3) mapbake.Vec3 {
	var out mapbake.Vec3
	for i := 0; i < 3; i++ {
		if p[i] < min[i] {
			out[i] = min[i]
		} else if p[i] > max[i] {
			out[i] = max[i]
		} else {
			out[i] = p[i]
		}
	}
	return out
}

func distance(a, b mapbake.Vec3) float64 {
	dx := a[0] - b[0]
	dy := a[1] - b[1]
	dz := a[2] - b[2]
	return math.Sqrt(dx*dx + dy*dy + dz*dz)
}

func cleanFloat(v float64) float64 {
	if v == 0 {
		return 0
	}
	return v
}

// sortedRubble returns rubble in stable id order (helper for tests).
func sortedRubble(in []RubbleBox) []RubbleBox {
	out := append([]RubbleBox(nil), in...)
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}
