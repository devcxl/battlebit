// Package audioimport defines the audio asset slot list, manifest schema and
// the offline import / conversion / synthesis / verification pipeline.
//
// The package never reads original game files from the repository. It consumes
// either project-generated synthesis recipes or synthetic fixtures produced in
// a temporary directory; raw game audio and extraction tools are never stored
// in the repository.
package audioimport

import (
	"bytes"
	"encoding/json"
)

const (
	// SlotsSchemaVersion is the schema version for shared/audio/slots.json.
	SlotsSchemaVersion = "battlebit.audio-slots/v1"
	// ManifestSchemaVersion is the schema version for shared/audio/manifest.json.
	ManifestSchemaVersion = "battlebit.audio-manifest/v1"
	// FixtureSchemaVersion is the schema version for synthetic fixture specs.
	FixtureSchemaVersion = "battlebit.audio-fixture-spec/v1"
)

const (
	SourceCC0               = "cc0"
	SourceConvertedOriginal = "converted-original"
	SourceProcedural        = "procedural"
)

const (
	CategoryUI          = "ui"
	CategoryWeapon      = "weapon"
	CategoryMovement    = "movement"
	CategoryCombat      = "combat"
	CategoryVehicle     = "vehicle"
	CategoryAmbient     = "ambient"
	CategoryDestruction = "destruction"
	CategoryMedical     = "medical"
)

const riskNotice = "Converted-original audio reduces similarity but does not guarantee non-infringement; raw game audio and extraction tools are never committed or distributed. Legal review is required before public release or commercialization (ADR-9)."

// Source describes where a slot audio asset came from.
//
// Type is one of cc0, converted-original or procedural. Procedural assets
// synthesized by this project carry Origin "project-generated" and are
// dedicated to the public domain under CC0-1.0.
type Source struct {
	Type        string `json:"type"`
	Origin      string `json:"origin,omitempty"`
	Description string `json:"description"`
	Author      string `json:"author,omitempty"`
	License     string `json:"license"`
	LicenseURL  string `json:"licenseUrl,omitempty"`
	SourceURL   string `json:"sourceUrl,omitempty"`
	GameVersion string `json:"gameVersion,omitempty"`
	InputSHA256 string `json:"inputSha256,omitempty"`
	InputName   string `json:"inputName,omitempty"`
}

// ProcessingStep records one applied conversion or synthesis stage.
type ProcessingStep struct {
	Step    string `json:"step"`
	Summary string `json:"summary"`
}

// FormatInfo summarizes the encoded audio file.
type FormatInfo struct {
	Container       string  `json:"container"`
	Codec           string  `json:"codec"`
	SampleRate      int     `json:"sampleRate"`
	Channels        int     `json:"channels"`
	DurationSeconds float64 `json:"durationSeconds"`
	Peak            float64 `json:"peak"`
	// Loudness fields are optional for backward compatibility with legacy
	// manifests. New assets record BS.1770-style integrated loudness, 4x
	// oversampled true peak and the measurement method name.
	IntegratedLUFS float64 `json:"integratedLufs,omitempty"`
	TruePeakDB     float64 `json:"truePeakDb,omitempty"`
	LoudnessMethod string  `json:"loudnessMethod,omitempty"`
}

// AssetRef describes a committed audio file and its provenance.
type AssetRef struct {
	File       string           `json:"file"`
	SHA256     string           `json:"sha256"`
	Format     FormatInfo       `json:"format"`
	Source     Source           `json:"source"`
	Processing []ProcessingStep `json:"processing"`
}

// VariationSpec declares per-playback randomization applied by the runtime
// audio engine to repeated one-shot SFX (pitch in ±semitones, volume in ±dB).
// It is optional metadata: legacy manifests without it remain valid, and the
// schema is additive for runtime T19 to consume without breaking loading.
type VariationSpec struct {
	PitchSemitones float64 `json:"pitchSemitones"`
	VolumeDB       float64 `json:"volumeDb"`
}

// SlotSpec defines one gameplay audio slot.
type SlotSpec struct {
	ID            string         `json:"id"`
	Category      string         `json:"category"`
	Key           bool           `json:"key"`
	Loop          bool           `json:"loop"`
	Spatial       bool           `json:"spatial"`
	MaxConcurrent int            `json:"maxConcurrent"`
	Priority      int            `json:"priority"`
	RefDistance   float64        `json:"refDistance"`
	MaxDistance   float64        `json:"maxDistance"`
	Rolloff       float64        `json:"rolloff"`
	Volume        float64        `json:"volume"`
	Description   string         `json:"description"`
	Synth         string         `json:"synth,omitempty"`
	Variation     *VariationSpec `json:"variation,omitempty"`
}

// SlotEntry is a slot with its resolved asset reference.
type SlotEntry struct {
	SlotSpec
	Asset AssetRef `json:"asset"`
}

// SlotsFile is shared/audio/slots.json.
type SlotsFile struct {
	SchemaVersion string     `json:"schemaVersion"`
	Slots         []SlotSpec `json:"slots"`
}

// Compliance records the raw-asset boundary for the audio directory.
type Compliance struct {
	RawGameAssetsIncluded bool   `json:"rawGameAssetsIncluded"`
	RawAudioPolicy        string `json:"rawAudioPolicy"`
	RiskNotice            string `json:"riskNotice"`
}

// Manifest is shared/audio/manifest.json.
type Manifest struct {
	SchemaVersion string      `json:"schemaVersion"`
	Compliance    Compliance  `json:"compliance"`
	Slots         []SlotEntry `json:"slots"`
}

// FixtureSpec describes a deterministic synthetic raw WAV fixture. It is
// materialized into a temporary directory for tests and manual CLI examples.
type FixtureSpec struct {
	SchemaVersion         string  `json:"schemaVersion"`
	Description           string  `json:"description"`
	SampleRate            int     `json:"sampleRate"`
	Channels              int     `json:"channels"`
	DurationSeconds       float64 `json:"durationSeconds"`
	Frequency             float64 `json:"frequency"`
	Amplitude             float64 `json:"amplitude"`
	SilenceLeadSeconds    float64 `json:"silenceLeadSeconds"`
	SilenceTailSeconds    float64 `json:"silenceTailSeconds"`
	NoiseTailStartSeconds float64 `json:"noiseTailStartSeconds"`
	NoiseTailLevel        float64 `json:"noiseTailLevel"`
	FadeSeconds           float64 `json:"fadeSeconds"`
}

// MarshalIndented encodes v as indented JSON with a trailing newline and without
// HTML escaping.
func MarshalIndented(v any) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	if err := enc.Encode(v); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}
