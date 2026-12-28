package protocol

import "fmt"

// bitWriter writes fields LSB-first into a byte slice.
type bitWriter struct {
	buf    []byte
	bitPos int
}

func (w *bitWriter) writeBits(v uint64, n int) {
	for i := 0; i < n; i++ {
		if w.bitPos%8 == 0 {
			w.buf = append(w.buf, 0)
		}
		if (v>>uint(i))&1 == 1 {
			w.buf[len(w.buf)-1] |= 1 << uint(w.bitPos%8)
		}
		w.bitPos++
	}
}

func (w *bitWriter) writeSigned(v int64, n int) {
	mask := uint64(1)<<uint(n) - 1
	w.writeBits(uint64(v)&mask, n)
}

func (w *bitWriter) bytes() []byte {
	return w.buf
}

// bitReader reads fields LSB-first from a byte slice.
type bitReader struct {
	data   []byte
	bitPos int
}

func (r *bitReader) readBits(n int) (uint64, error) {
	if n < 0 || n > 64 {
		return 0, fmt.Errorf("invalid bit width %d", n)
	}
	if r.bitPos+n > len(r.data)*8 {
		return 0, fmt.Errorf("unexpected end of bitstream: need %d bits at %d, have %d", n, r.bitPos, len(r.data)*8)
	}
	var v uint64
	for i := 0; i < n; i++ {
		byteIdx := r.bitPos / 8
		bitIdx := uint(r.bitPos % 8)
		if (r.data[byteIdx]>>bitIdx)&1 == 1 {
			v |= 1 << uint(i)
		}
		r.bitPos++
	}
	return v, nil
}

func (r *bitReader) readSigned(n int) (int64, error) {
	v, err := r.readBits(n)
	if err != nil {
		return 0, err
	}
	if v&(uint64(1)<<uint(n-1)) != 0 {
		return int64(v) - (int64(1) << uint(n)), nil
	}
	return int64(v), nil
}
