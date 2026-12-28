package protocol

import (
	"fmt"
	"sort"
)

// Vec3 is a position or velocity in meters / meters-per-second.
type Vec3 struct {
	X float64 `json:"x"`
	Y float64 `json:"y"`
	Z float64 `json:"z"`
}

// EntityState is the replicated state of one room entity.
type EntityState struct {
	ID     uint32  `json:"id"`
	Pos    Vec3    `json:"pos"`
	Yaw    float64 `json:"yaw"`
	Pitch  float64 `json:"pitch"`
	Vel    Vec3    `json:"vel"`
	Health uint8   `json:"health"`
	Armor  uint8   `json:"armor"`
	Team   uint8   `json:"team"`
	Anim   uint8   `json:"anim"`
	Flags  uint16  `json:"flags"`
}

// Snapshot is a full world state at Tick. Removed lists entity IDs removed
// since the baseline when the frame is a delta; encoders derive it from the
// baseline and entities, decoders populate it.
type Snapshot struct {
	Tick     uint32        `json:"tick"`
	Entities []EntityState `json:"entities"`
	Removed  []uint32      `json:"removed"`
}

// Delta field mask bits for EntityState.
const (
	FieldPos    uint16 = 1 << 0
	FieldYaw    uint16 = 1 << 1
	FieldPitch  uint16 = 1 << 2
	FieldVel    uint16 = 1 << 3
	FieldHealth uint16 = 1 << 4
	FieldArmor  uint16 = 1 << 5
	FieldTeam   uint16 = 1 << 6
	FieldAnim   uint16 = 1 << 7
	FieldFlags  uint16 = 1 << 8

	fieldAll uint16 = (1 << 9) - 1
)

// Snapshot keyframe layout:
//
//	type 8 | tick 32 | baselineTick 32 (=0) | count 16 |
//	per entity: id 32, pos 3x24, yaw 16, pitch 16, vel 3x16,
//	            health 8, armor 8, team 8, anim 8, flags 16
//
// Entities are sorted by ID ascending before encoding for canonical bytes.
func EncodeSnapshot(snap Snapshot) []byte {
	entities := sortedEntities(snap.Entities)
	w := &bitWriter{}
	w.writeBits(uint64(MessageSnapshot), 8)
	w.writeBits(uint64(snap.Tick), 32)
	w.writeBits(0, 32) // baselineTick: 0 means keyframe
	w.writeBits(uint64(len(entities)), 16)
	for _, e := range entities {
		w.writeBits(uint64(e.ID), 32)
		writeEntityField(w, e, fieldAll)
	}
	return w.bytes()
}

// Snapshot delta layout:
//
//	type 8 | tick 32 | baselineTick 32 | removedCount 16 | removedID 32...
//	| updatedCount 16 | per updated entity: id 32, mask 16, present fields in ascending bit order
//
// The encoder derives removed IDs (baseline IDs missing from snap.Entities)
// and changed fields by comparing against base. snap.Removed is ignored on
// encode. Entities are emitted in ID ascending order.
func EncodeSnapshotDelta(base Snapshot, snap Snapshot) ([]byte, error) {
	if snap.Tick == 0 || snap.Tick <= base.Tick {
		return nil, fmt.Errorf("delta snapshot tick %d must be greater than baseline tick %d", snap.Tick, base.Tick)
	}
	baseByID := make(map[uint32]EntityState, len(base.Entities))
	for _, e := range base.Entities {
		baseByID[e.ID] = e
	}
	entities := sortedEntities(snap.Entities)
	present := make(map[uint32]bool, len(entities))
	removed := make([]uint32, 0)
	for _, e := range entities {
		present[e.ID] = true
	}
	for id := range baseByID {
		if !present[id] {
			removed = append(removed, id)
		}
	}
	sort.Slice(removed, func(i, j int) bool { return removed[i] < removed[j] })

	type update struct {
		entity EntityState
		mask   uint16
	}
	updates := make([]update, 0, len(entities))
	for _, e := range entities {
		prev, ok := baseByID[e.ID]
		if !ok {
			updates = append(updates, update{entity: e, mask: fieldAll})
			continue
		}
		mask := diffMask(prev, e)
		if mask != 0 {
			updates = append(updates, update{entity: e, mask: mask})
		}
	}

	w := &bitWriter{}
	w.writeBits(uint64(MessageSnapshot), 8)
	w.writeBits(uint64(snap.Tick), 32)
	w.writeBits(uint64(base.Tick), 32)
	w.writeBits(uint64(len(removed)), 16)
	for _, id := range removed {
		w.writeBits(uint64(id), 32)
	}
	w.writeBits(uint64(len(updates)), 16)
	for _, u := range updates {
		w.writeBits(uint64(u.entity.ID), 32)
		w.writeBits(uint64(u.mask), 16)
		writeEntityField(w, u.entity, u.mask)
	}
	return w.bytes(), nil
}

func diffMask(a, b EntityState) uint16 {
	var mask uint16
	if a.Pos != b.Pos {
		mask |= FieldPos
	}
	if a.Yaw != b.Yaw {
		mask |= FieldYaw
	}
	if a.Pitch != b.Pitch {
		mask |= FieldPitch
	}
	if a.Vel != b.Vel {
		mask |= FieldVel
	}
	if a.Health != b.Health {
		mask |= FieldHealth
	}
	if a.Armor != b.Armor {
		mask |= FieldArmor
	}
	if a.Team != b.Team {
		mask |= FieldTeam
	}
	if a.Anim != b.Anim {
		mask |= FieldAnim
	}
	if a.Flags != b.Flags {
		mask |= FieldFlags
	}
	return mask
}

func writeEntityField(w *bitWriter, e EntityState, mask uint16) {
	if mask&FieldPos != 0 {
		w.writeSigned(quantizePosition(e.Pos.X), PositionBits)
		w.writeSigned(quantizePosition(e.Pos.Y), PositionBits)
		w.writeSigned(quantizePosition(e.Pos.Z), PositionBits)
	}
	if mask&FieldYaw != 0 {
		w.writeBits(uint64(encodeYaw(e.Yaw)), AngleBits)
	}
	if mask&FieldPitch != 0 {
		w.writeBits(uint64(encodePitch(e.Pitch)), AngleBits)
	}
	if mask&FieldVel != 0 {
		w.writeSigned(quantizeVelocity(e.Vel.X), VelocityBits)
		w.writeSigned(quantizeVelocity(e.Vel.Y), VelocityBits)
		w.writeSigned(quantizeVelocity(e.Vel.Z), VelocityBits)
	}
	if mask&FieldHealth != 0 {
		w.writeBits(uint64(e.Health), 8)
	}
	if mask&FieldArmor != 0 {
		w.writeBits(uint64(e.Armor), 8)
	}
	if mask&FieldTeam != 0 {
		w.writeBits(uint64(e.Team), 8)
	}
	if mask&FieldAnim != 0 {
		w.writeBits(uint64(e.Anim), 8)
	}
	if mask&FieldFlags != 0 {
		w.writeBits(uint64(e.Flags), 16)
	}
}

func readEntityField(r *bitReader, id uint32, mask uint16) (EntityState, error) {
	e := EntityState{ID: id}
	var err error
	if mask&FieldPos != 0 {
		var x, y, z int64
		if x, err = r.readSigned(PositionBits); err != nil {
			return e, err
		}
		if y, err = r.readSigned(PositionBits); err != nil {
			return e, err
		}
		if z, err = r.readSigned(PositionBits); err != nil {
			return e, err
		}
		e.Pos = Vec3{X: dequantizePosition(x), Y: dequantizePosition(y), Z: dequantizePosition(z)}
	}
	if mask&FieldYaw != 0 {
		q, err := r.readBits(AngleBits)
		if err != nil {
			return e, err
		}
		e.Yaw = decodeYaw(uint16(q))
	}
	if mask&FieldPitch != 0 {
		q, err := r.readBits(AngleBits)
		if err != nil {
			return e, err
		}
		e.Pitch = decodePitch(uint16(q))
	}
	if mask&FieldVel != 0 {
		var x, y, z int64
		if x, err = r.readSigned(VelocityBits); err != nil {
			return e, err
		}
		if y, err = r.readSigned(VelocityBits); err != nil {
			return e, err
		}
		if z, err = r.readSigned(VelocityBits); err != nil {
			return e, err
		}
		e.Vel = Vec3{X: dequantizeVelocity(x), Y: dequantizeVelocity(y), Z: dequantizeVelocity(z)}
	}
	if mask&FieldHealth != 0 {
		v, err := r.readBits(8)
		if err != nil {
			return e, err
		}
		e.Health = uint8(v)
	}
	if mask&FieldArmor != 0 {
		v, err := r.readBits(8)
		if err != nil {
			return e, err
		}
		e.Armor = uint8(v)
	}
	if mask&FieldTeam != 0 {
		v, err := r.readBits(8)
		if err != nil {
			return e, err
		}
		e.Team = uint8(v)
	}
	if mask&FieldAnim != 0 {
		v, err := r.readBits(8)
		if err != nil {
			return e, err
		}
		e.Anim = uint8(v)
	}
	if mask&FieldFlags != 0 {
		v, err := r.readBits(16)
		if err != nil {
			return e, err
		}
		e.Flags = uint16(v)
	}
	return e, nil
}

// DecodeSnapshot decodes a keyframe or delta snapshot. For a delta, base must
// be non-nil and match the encoded baseline tick. The returned Snapshot is
// always the full merged state, sorted by entity ID, with Removed populated.
func DecodeSnapshot(data []byte, base *Snapshot) (Snapshot, error) {
	if len(data) == 0 || MessageType(data[0]) != MessageSnapshot {
		return Snapshot{}, fmt.Errorf("not a snapshot message")
	}
	r := &bitReader{data: data}
	if _, err := r.readBits(8); err != nil {
		return Snapshot{}, err
	}
	tickBits, err := r.readBits(32)
	if err != nil {
		return Snapshot{}, err
	}
	baseTickBits, err := r.readBits(32)
	if err != nil {
		return Snapshot{}, err
	}
	tick := uint32(tickBits)
	baseTick := uint32(baseTickBits)
	if baseTick == 0 {
		countBits, err := r.readBits(16)
		if err != nil {
			return Snapshot{}, err
		}
		entities := make([]EntityState, 0, int(countBits))
		for i := 0; i < int(countBits); i++ {
			idBits, err := r.readBits(32)
			if err != nil {
				return Snapshot{}, err
			}
			e, err := readEntityField(r, uint32(idBits), fieldAll)
			if err != nil {
				return Snapshot{}, err
			}
			entities = append(entities, e)
		}
		if r.bitPos != len(data)*8 {
			return Snapshot{}, fmt.Errorf("trailing %d bits in snapshot keyframe", len(data)*8-r.bitPos)
		}
		sort.Slice(entities, func(i, j int) bool { return entities[i].ID < entities[j].ID })
		return Snapshot{Tick: tick, Entities: entities, Removed: []uint32{}}, nil
	}

	if base == nil {
		return Snapshot{}, fmt.Errorf("delta snapshot requires a baseline")
	}
	if base.Tick != baseTick {
		return Snapshot{}, fmt.Errorf("delta baseline tick mismatch: frame=%d provided=%d", baseTick, base.Tick)
	}
	removedCountBits, err := r.readBits(16)
	if err != nil {
		return Snapshot{}, err
	}
	removedSet := make(map[uint32]bool, int(removedCountBits))
	removed := make([]uint32, 0, int(removedCountBits))
	for i := 0; i < int(removedCountBits); i++ {
		idBits, err := r.readBits(32)
		if err != nil {
			return Snapshot{}, err
		}
		id := uint32(idBits)
		removedSet[id] = true
		removed = append(removed, id)
	}
	sort.Slice(removed, func(i, j int) bool { return removed[i] < removed[j] })

	byID := make(map[uint32]EntityState, len(base.Entities))
	for _, e := range base.Entities {
		if !removedSet[e.ID] {
			byID[e.ID] = e
		}
	}
	updatedCountBits, err := r.readBits(16)
	if err != nil {
		return Snapshot{}, err
	}
	for i := 0; i < int(updatedCountBits); i++ {
		idBits, err := r.readBits(32)
		if err != nil {
			return Snapshot{}, err
		}
		maskBits, err := r.readBits(16)
		if err != nil {
			return Snapshot{}, err
		}
		id := uint32(idBits)
		mask := uint16(maskBits)
		if mask&^fieldAll != 0 {
			return Snapshot{}, fmt.Errorf("unknown entity field mask bits %#x", mask&^fieldAll)
		}
		prev, exists := byID[id]
		if !exists && mask != fieldAll {
			return Snapshot{}, fmt.Errorf("new entity %d must carry all fields, mask=%#x", id, mask)
		}
		delta, err := readEntityField(r, id, mask)
		if err != nil {
			return Snapshot{}, err
		}
		if exists {
			d := delta
			merged := prev
			if mask&FieldPos != 0 {
				merged.Pos = d.Pos
			}
			if mask&FieldYaw != 0 {
				merged.Yaw = d.Yaw
			}
			if mask&FieldPitch != 0 {
				merged.Pitch = d.Pitch
			}
			if mask&FieldVel != 0 {
				merged.Vel = d.Vel
			}
			if mask&FieldHealth != 0 {
				merged.Health = d.Health
			}
			if mask&FieldArmor != 0 {
				merged.Armor = d.Armor
			}
			if mask&FieldTeam != 0 {
				merged.Team = d.Team
			}
			if mask&FieldAnim != 0 {
				merged.Anim = d.Anim
			}
			if mask&FieldFlags != 0 {
				merged.Flags = d.Flags
			}
			byID[id] = merged
		} else {
			byID[id] = delta
		}
	}
	if r.bitPos != len(data)*8 {
		return Snapshot{}, fmt.Errorf("trailing %d bits in snapshot delta", len(data)*8-r.bitPos)
	}
	entities := make([]EntityState, 0, len(byID))
	for _, e := range byID {
		entities = append(entities, e)
	}
	sort.Slice(entities, func(i, j int) bool { return entities[i].ID < entities[j].ID })
	return Snapshot{Tick: tick, Entities: entities, Removed: removed}, nil
}

func sortedEntities(in []EntityState) []EntityState {
	out := make([]EntityState, len(in))
	copy(out, in)
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}
