package protocol

import (
	"encoding/binary"
	"fmt"
	"math"
)

// DestructionState is the reliable full destruction keyframe (T21). It holds
// the 2-bit part state bitmap, current HP per part and all generated rubble
// collision boxes so a joining client can restore the authoritative state
// exactly.
//
// Protobuf fields:
//
//	1 tick uint32
//	2 part_count uint32
//	3 part_states bytes (2 bits per part LSB-first: 0 intact,1 damaged,2 destroyed,3 rubble)
//	4 part_hp bytes (little-endian uint32 per part)
//	5 rubble repeated RubbleBox
type DestructionState struct {
	Tick       uint32      `json:"tick"`
	PartStates []uint8     `json:"partStates"`
	PartHP     []uint32    `json:"partHP"`
	Rubble     []RubbleBox `json:"rubble"`
}

// RubbleBox is one simplified rubble collision box.
//
// Protobuf fields:
//
//	1 id string
//	2 instance_id string
//	3 min_x double
//	4 min_y double
//	5 min_z double
//	6 max_x double
//	7 max_y double
//	8 max_z double
type RubbleBox struct {
	ID         string  `json:"id"`
	InstanceID string  `json:"instanceId"`
	MinX       float64 `json:"minX"`
	MinY       float64 `json:"minY"`
	MinZ       float64 `json:"minZ"`
	MaxX       float64 `json:"maxX"`
	MaxY       float64 `json:"maxY"`
	MaxZ       float64 `json:"maxZ"`
}

func encodeRubbleBox(r RubbleBox) []byte {
	var payload []byte
	payload = appendStringField(payload, 1, r.ID)
	payload = appendStringField(payload, 2, r.InstanceID)
	payload = appendDoubleField(payload, 3, r.MinX)
	payload = appendDoubleField(payload, 4, r.MinY)
	payload = appendDoubleField(payload, 5, r.MinZ)
	payload = appendDoubleField(payload, 6, r.MaxX)
	payload = appendDoubleField(payload, 7, r.MaxY)
	payload = appendDoubleField(payload, 8, r.MaxZ)
	return payload
}

func decodeRubbleBox(data []byte) (RubbleBox, error) {
	var r RubbleBox
	pr := &protoReader{data: data}
	for pr.pos < len(pr.data) {
		field, wire, err := pr.readTag()
		if err != nil {
			return r, err
		}
		switch field {
		case 1:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return r, err
			}
			b, err := pr.readBytes()
			if err != nil {
				return r, err
			}
			r.ID = string(b)
		case 2:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return r, err
			}
			b, err := pr.readBytes()
			if err != nil {
				return r, err
			}
			r.InstanceID = string(b)
		case 3, 4, 5, 6, 7, 8:
			if err := expectWire(field, wire, wireFixed64); err != nil {
				return r, err
			}
			v, err := pr.readFixed64()
			if err != nil {
				return r, err
			}
			f := math.Float64frombits(v)
			switch field {
			case 3:
				r.MinX = f
			case 4:
				r.MinY = f
			case 5:
				r.MinZ = f
			case 6:
				r.MaxX = f
			case 7:
				r.MaxY = f
			case 8:
				r.MaxZ = f
			}
		default:
			if err := pr.skip(wire); err != nil {
				return r, err
			}
		}
	}
	return r, nil
}

// EncodeDestructionState encodes a DestructionState frame.
func EncodeDestructionState(st DestructionState) ([]byte, error) {
	if len(st.PartStates) != len(st.PartHP) {
		return nil, fmt.Errorf("destruction state: partStates len %d != partHP len %d", len(st.PartStates), len(st.PartHP))
	}
	n := len(st.PartStates)
	stateBytes := make([]byte, (n+3)/4)
	for i, s := range st.PartStates {
		if s > 3 {
			return nil, fmt.Errorf("destruction state: invalid part state %d at %d", s, i)
		}
		stateBytes[i/4] |= (s & 3) << (2 * uint(i%4))
	}
	hpBytes := make([]byte, 4*n)
	for i, hp := range st.PartHP {
		binary.LittleEndian.PutUint32(hpBytes[i*4:i*4+4], hp)
	}
	var payload []byte
	payload = appendUint32Field(payload, 1, st.Tick)
	payload = appendUint32Field(payload, 2, uint32(n))
	if n > 0 {
		payload = appendMessageField(payload, 3, stateBytes)
		payload = appendMessageField(payload, 4, hpBytes)
	}
	for _, rb := range st.Rubble {
		payload = appendMessageField(payload, 5, encodeRubbleBox(rb))
	}
	return frame(MessageDestructionState, payload), nil
}

// DecodeDestructionState decodes a DestructionState frame.
func DecodeDestructionState(data []byte) (DestructionState, error) {
	payload, err := unframe(data, MessageDestructionState)
	if err != nil {
		return DestructionState{}, err
	}
	var st DestructionState
	var stateBytes, hpBytes []byte
	var partCount uint32
	pr := &protoReader{data: payload}
	for pr.pos < len(pr.data) {
		field, wire, err := pr.readTag()
		if err != nil {
			return st, err
		}
		switch field {
		case 1:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return st, err
			}
			v, err := pr.readVarint()
			if err != nil {
				return st, err
			}
			st.Tick = uint32(v)
		case 2:
			if err := expectWire(field, wire, wireVarint); err != nil {
				return st, err
			}
			v, err := pr.readVarint()
			if err != nil {
				return st, err
			}
			partCount = uint32(v)
		case 3:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return st, err
			}
			b, err := pr.readBytes()
			if err != nil {
				return st, err
			}
			stateBytes = append([]byte(nil), b...)
		case 4:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return st, err
			}
			b, err := pr.readBytes()
			if err != nil {
				return st, err
			}
			hpBytes = append([]byte(nil), b...)
		case 5:
			if err := expectWire(field, wire, wireBytes); err != nil {
				return st, err
			}
			b, err := pr.readBytes()
			if err != nil {
				return st, err
			}
			rb, err := decodeRubbleBox(b)
			if err != nil {
				return st, err
			}
			st.Rubble = append(st.Rubble, rb)
		default:
			if err := pr.skip(wire); err != nil {
				return st, err
			}
		}
	}
	if len(hpBytes)%4 != 0 {
		return st, fmt.Errorf("destruction state: invalid hp bytes length %d", len(hpBytes))
	}
	n := len(hpBytes) / 4
	if int(partCount) != n {
		return st, fmt.Errorf("destruction state: part count %d does not match hp payload %d", partCount, n)
	}
	if n > 0 && len(stateBytes) != (n+3)/4 {
		return st, fmt.Errorf("destruction state: state bytes length %d does not match part count %d", len(stateBytes), n)
	}
	if n == 0 && len(stateBytes) != 0 {
		return st, fmt.Errorf("destruction state: state bytes present without parts")
	}
	st.PartStates = make([]uint8, n)
	st.PartHP = make([]uint32, n)
	for i := 0; i < n; i++ {
		st.PartStates[i] = (stateBytes[i/4] >> (2 * uint(i%4))) & 3
		st.PartHP[i] = binary.LittleEndian.Uint32(hpBytes[i*4 : i*4+4])
	}
	if st.PartStates == nil {
		st.PartStates = []uint8{}
	}
	if st.PartHP == nil {
		st.PartHP = []uint32{}
	}
	if st.Rubble == nil {
		st.Rubble = []RubbleBox{}
	}
	return st, nil
}
