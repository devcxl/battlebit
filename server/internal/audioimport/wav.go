package audioimport

import (
	"bytes"
	"encoding/binary"
	"errors"
	"fmt"
	"math"
)

// Clip is a decoded mono floating-point audio clip with samples in [-1, 1].
type Clip struct {
	SampleRate int
	Samples    []float32
}

// WAVInfo holds parsed PCM WAV header information.
type WAVInfo struct {
	AudioFormat   uint16
	Channels      int
	SampleRate    int
	BitsPerSample int
	FrameCount    int
}

// DecodeWAV decodes an uncompressed PCM WAV (8/16-bit, mono or stereo) into a
// mono float32 clip. Multi-channel input is down-mixed by averaging channels.
func DecodeWAV(data []byte) (*Clip, WAVInfo, error) {
	if len(data) < 12 {
		return nil, WAVInfo{}, errors.New("wav: file too short")
	}
	if string(data[0:4]) != "RIFF" || string(data[8:12]) != "WAVE" {
		return nil, WAVInfo{}, errors.New("wav: not a RIFF/WAVE file")
	}
	var info WAVInfo
	var dataChunk []byte
	haveFmt := false
	for off := 12; off+8 <= len(data); {
		id := string(data[off : off+4])
		size := int(binary.LittleEndian.Uint32(data[off+4 : off+8]))
		off += 8
		if size < 0 || off+size > len(data) {
			return nil, WAVInfo{}, fmt.Errorf("wav: chunk %q size %d out of range", id, size)
		}
		chunk := data[off : off+size]
		switch id {
		case "fmt ":
			if len(chunk) < 16 {
				return nil, WAVInfo{}, errors.New("wav: fmt chunk too short")
			}
			info.AudioFormat = binary.LittleEndian.Uint16(chunk[0:2])
			info.Channels = int(binary.LittleEndian.Uint16(chunk[2:4]))
			info.SampleRate = int(binary.LittleEndian.Uint32(chunk[4:8]))
			info.BitsPerSample = int(binary.LittleEndian.Uint16(chunk[14:16]))
			haveFmt = true
		case "data":
			dataChunk = chunk
		}
		off += size
		if size%2 == 1 {
			off++
		}
	}
	if !haveFmt {
		return nil, WAVInfo{}, errors.New("wav: missing fmt chunk")
	}
	if info.AudioFormat != 1 {
		return nil, WAVInfo{}, fmt.Errorf("wav: unsupported audio format %d (want PCM=1)", info.AudioFormat)
	}
	if info.Channels != 1 && info.Channels != 2 {
		return nil, WAVInfo{}, fmt.Errorf("wav: unsupported channel count %d", info.Channels)
	}
	if info.SampleRate <= 0 {
		return nil, WAVInfo{}, errors.New("wav: invalid sample rate")
	}
	if info.BitsPerSample != 8 && info.BitsPerSample != 16 {
		return nil, WAVInfo{}, fmt.Errorf("wav: unsupported bits per sample %d (want 8 or 16)", info.BitsPerSample)
	}
	if dataChunk == nil {
		return nil, WAVInfo{}, errors.New("wav: missing data chunk")
	}
	bytesPerSample := info.BitsPerSample / 8
	frameBytes := bytesPerSample * info.Channels
	if frameBytes == 0 || len(dataChunk)%frameBytes != 0 {
		return nil, WAVInfo{}, errors.New("wav: data chunk is not aligned to frame size")
	}
	frames := len(dataChunk) / frameBytes
	info.FrameCount = frames
	samples := make([]float32, frames)
	for f := 0; f < frames; f++ {
		var sum float64
		for ch := 0; ch < info.Channels; ch++ {
			p := f*frameBytes + ch*bytesPerSample
			switch info.BitsPerSample {
			case 8:
				sum += (float64(dataChunk[p]) - 128) / 128
			case 16:
				v := int16(binary.LittleEndian.Uint16(dataChunk[p : p+2]))
				sum += float64(v) / 32768
			}
		}
		samples[f] = float32(sum / float64(info.Channels))
	}
	return &Clip{SampleRate: info.SampleRate, Samples: samples}, info, nil
}

// EncodeWAV encodes a clip as 16-bit signed PCM mono WAV.
func EncodeWAV(clip *Clip) ([]byte, error) {
	if clip == nil {
		return nil, errors.New("wav: clip is nil")
	}
	if clip.SampleRate <= 0 {
		return nil, errors.New("wav: invalid sample rate")
	}
	if len(clip.Samples) == 0 {
		return nil, errors.New("wav: clip has no samples")
	}
	const channels = 1
	const bitsPerSample = 16
	bytesPerSample := bitsPerSample / 8
	dataSize := len(clip.Samples) * channels * bytesPerSample
	buf := bytes.NewBuffer(make([]byte, 0, 44+dataSize))
	buf.WriteString("RIFF")
	_ = binary.Write(buf, binary.LittleEndian, uint32(36+dataSize))
	buf.WriteString("WAVE")
	buf.WriteString("fmt ")
	_ = binary.Write(buf, binary.LittleEndian, uint32(16))
	_ = binary.Write(buf, binary.LittleEndian, uint16(1))
	_ = binary.Write(buf, binary.LittleEndian, uint16(channels))
	_ = binary.Write(buf, binary.LittleEndian, uint32(clip.SampleRate))
	_ = binary.Write(buf, binary.LittleEndian, uint32(clip.SampleRate*channels*bytesPerSample))
	_ = binary.Write(buf, binary.LittleEndian, uint16(channels*bytesPerSample))
	_ = binary.Write(buf, binary.LittleEndian, uint16(bitsPerSample))
	buf.WriteString("data")
	_ = binary.Write(buf, binary.LittleEndian, uint32(dataSize))
	for _, s := range clip.Samples {
		v := s
		if math.IsNaN(float64(v)) || math.IsInf(float64(v), 0) {
			v = 0
		}
		if v > 1 {
			v = 1
		} else if v < -1 {
			v = -1
		}
		q := int16(math.Round(float64(v) * 32767))
		_ = binary.Write(buf, binary.LittleEndian, q)
	}
	return buf.Bytes(), nil
}

// DurationSeconds returns the clip duration.
func (c *Clip) DurationSeconds() float64 {
	if c == nil || c.SampleRate <= 0 {
		return 0
	}
	return float64(len(c.Samples)) / float64(c.SampleRate)
}

// Peak returns the maximum absolute sample value.
func (c *Clip) Peak() float64 {
	if c == nil {
		return 0
	}
	peak := 0.0
	for _, s := range c.Samples {
		a := math.Abs(float64(s))
		if a > peak {
			peak = a
		}
	}
	return peak
}

// RMS returns the root-mean-square level of the clip.
func (c *Clip) RMS() float64 {
	if c == nil || len(c.Samples) == 0 {
		return 0
	}
	var sum float64
	for _, s := range c.Samples {
		sum += float64(s) * float64(s)
	}
	return math.Sqrt(sum / float64(len(c.Samples)))
}

// Clone returns a deep copy of the clip.
func (c *Clip) Clone() *Clip {
	if c == nil {
		return nil
	}
	cp := &Clip{SampleRate: c.SampleRate, Samples: make([]float32, len(c.Samples))}
	copy(cp.Samples, c.Samples)
	return cp
}
