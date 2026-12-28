package protocol

import (
	"encoding/binary"
	"fmt"
	"math"
)

// Minimal deterministic protobuf wire helpers. Rules:
//   - fields are emitted in ascending field-number order
//   - proto3-style default omission: zero varints/bools, empty strings, 0.0 doubles omitted
//   - varint = unsigned LEB128, string = length-delimited UTF-8, double = fixed64 little-endian

const (
	wireVarint  = 0
	wireFixed64 = 1
	wireBytes   = 2
)

func appendVarint(buf []byte, v uint64) []byte {
	for v >= 0x80 {
		buf = append(buf, byte(v)|0x80)
		v >>= 7
	}
	return append(buf, byte(v))
}

func appendTag(buf []byte, field int, wire int) []byte {
	return appendVarint(buf, uint64(field<<3|wire))
}

func appendUint32Field(buf []byte, field int, v uint32) []byte {
	if v == 0 {
		return buf
	}
	buf = appendTag(buf, field, wireVarint)
	return appendVarint(buf, uint64(v))
}

func appendUint64Field(buf []byte, field int, v uint64) []byte {
	if v == 0 {
		return buf
	}
	buf = appendTag(buf, field, wireVarint)
	return appendVarint(buf, v)
}

func appendBoolField(buf []byte, field int, v bool) []byte {
	if !v {
		return buf
	}
	buf = appendTag(buf, field, wireVarint)
	return appendVarint(buf, 1)
}

func appendStringField(buf []byte, field int, s string) []byte {
	if s == "" {
		return buf
	}
	buf = appendTag(buf, field, wireBytes)
	buf = appendVarint(buf, uint64(len(s)))
	return append(buf, s...)
}

func appendDoubleField(buf []byte, field int, v float64) []byte {
	if v == 0 {
		return buf
	}
	buf = appendTag(buf, field, wireFixed64)
	var tmp [8]byte
	binary.LittleEndian.PutUint64(tmp[:], math.Float64bits(v))
	return append(buf, tmp[:]...)
}

type protoReader struct {
	data []byte
	pos  int
}

func (r *protoReader) readVarint() (uint64, error) {
	var v uint64
	var shift uint
	for i := 0; i < 10; i++ {
		if r.pos >= len(r.data) {
			return 0, fmt.Errorf("truncated protobuf varint")
		}
		b := r.data[r.pos]
		r.pos++
		v |= uint64(b&0x7f) << shift
		if b&0x80 == 0 {
			return v, nil
		}
		shift += 7
	}
	return 0, fmt.Errorf("protobuf varint too long")
}

func (r *protoReader) readTag() (field int, wire int, err error) {
	t, err := r.readVarint()
	if err != nil {
		return 0, 0, err
	}
	field = int(t >> 3)
	wire = int(t & 7)
	if field <= 0 {
		return 0, 0, fmt.Errorf("invalid protobuf field number %d", field)
	}
	return field, wire, nil
}

func (r *protoReader) readBytes() ([]byte, error) {
	n, err := r.readVarint()
	if err != nil {
		return nil, err
	}
	if n > uint64(len(r.data)-r.pos) {
		return nil, fmt.Errorf("truncated protobuf length-delimited field")
	}
	out := r.data[r.pos : r.pos+int(n)]
	r.pos += int(n)
	return out, nil
}

func (r *protoReader) readFixed64() (uint64, error) {
	if len(r.data)-r.pos < 8 {
		return 0, fmt.Errorf("truncated protobuf fixed64")
	}
	v := binary.LittleEndian.Uint64(r.data[r.pos : r.pos+8])
	r.pos += 8
	return v, nil
}

func (r *protoReader) skip(wire int) error {
	switch wire {
	case wireVarint:
		_, err := r.readVarint()
		return err
	case wireFixed64:
		_, err := r.readFixed64()
		return err
	case wireBytes:
		_, err := r.readBytes()
		return err
	default:
		return fmt.Errorf("unsupported protobuf wire type %d", wire)
	}
}

func expectWire(field int, wire int, want int) error {
	if wire != want {
		return fmt.Errorf("field %d has wire type %d, want %d", field, wire, want)
	}
	return nil
}
