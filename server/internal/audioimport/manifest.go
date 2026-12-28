package audioimport

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

// AllowedAudioExtensions are project-owned output formats for shared/audio.
var AllowedAudioExtensions = map[string]bool{
	".wav":  true,
	".ogg":  true,
	".opus": true,
}

// ForbiddenRawExtensions are unpacked audio/game package formats and
// unprocessed source formats that must never be committed under shared/audio
// or tools/audio-import.
var ForbiddenRawExtensions = map[string]bool{
	".pak":    true,
	".ucas":   true,
	".utoc":   true,
	".uasset": true,
	".umap":   true,
	".upk":    true,
	".fsb":    true,
	".bank":   true,
	".bnk":    true,
	".wem":    true,
	".bik":    true,
	".mp3":    true,
	".flac":   true,
	".m4a":    true,
	".aac":    true,
	".aif":    true,
	".aiff":   true,
	".bin":    true,
	".zip":    true,
	".7z":     true,
	".rar":    true,
}

// ForbiddenToolExtensions covers audio + archive/game package formats that are
// not allowed in tools/audio-import (synthetic fixtures are generated in temp
// directories at test time).
var ForbiddenToolExtensions = map[string]bool{
	".wav":    true,
	".ogg":    true,
	".opus":   true,
	".mp3":    true,
	".flac":   true,
	".m4a":    true,
	".aac":    true,
	".aif":    true,
	".aiff":   true,
	".pak":    true,
	".ucas":   true,
	".utoc":   true,
	".uasset": true,
	".umap":   true,
	".upk":    true,
	".fsb":    true,
	".bank":   true,
	".bnk":    true,
	".wem":    true,
	".zip":    true,
	".7z":     true,
	".rar":    true,
}

var validSourceTypes = map[string]bool{
	SourceCC0:               true,
	SourceConvertedOriginal: true,
	SourceProcedural:        true,
}

var validCategories = map[string]bool{
	CategoryUI:          true,
	CategoryWeapon:      true,
	CategoryMovement:    true,
	CategoryCombat:      true,
	CategoryVehicle:     true,
	CategoryAmbient:     true,
	CategoryDestruction: true,
	CategoryMedical:     true,
}

// SHA256Hex returns the lowercase hex SHA-256 digest of b.
func SHA256Hex(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

// ValidateSlotSpec checks slot metadata invariants.
func ValidateSlotSpec(s SlotSpec) error {
	if strings.TrimSpace(s.ID) == "" {
		return fmt.Errorf("slot id is required")
	}
	if strings.ContainsAny(s.ID, " /\\") {
		return fmt.Errorf("slot id %q must not contain spaces or slashes", s.ID)
	}
	if !validCategories[s.Category] {
		return fmt.Errorf("slot %q category = %q is not supported", s.ID, s.Category)
	}
	if s.MaxConcurrent < 1 {
		return fmt.Errorf("slot %q maxConcurrent must be >= 1", s.ID)
	}
	if s.Priority < 0 || s.Priority > 10 {
		return fmt.Errorf("slot %q priority must be in [0, 10]", s.ID)
	}
	if !isFinite(s.RefDistance) || s.RefDistance <= 0 {
		return fmt.Errorf("slot %q refDistance must be > 0", s.ID)
	}
	if !isFinite(s.MaxDistance) || s.MaxDistance <= s.RefDistance {
		return fmt.Errorf("slot %q maxDistance must be > refDistance", s.ID)
	}
	if !isFinite(s.Rolloff) || s.Rolloff < 0 {
		return fmt.Errorf("slot %q rolloff must be >= 0", s.ID)
	}
	if !isFinite(s.Volume) || s.Volume <= 0 || s.Volume > 1 {
		return fmt.Errorf("slot %q volume must be in (0, 1]", s.ID)
	}
	if strings.TrimSpace(s.Description) == "" {
		return fmt.Errorf("slot %q description is required", s.ID)
	}
	if s.Variation != nil {
		if err := ValidateVariation(*s.Variation); err != nil {
			return fmt.Errorf("slot %q variation: %w", s.ID, err)
		}
	}
	return nil
}

// ValidateVariation checks optional per-playback randomization bounds.
func ValidateVariation(v VariationSpec) error {
	if !isFinite(v.PitchSemitones) || v.PitchSemitones < 0 || v.PitchSemitones > 3 {
		return fmt.Errorf("pitchSemitones must be in [0, 3]")
	}
	if !isFinite(v.VolumeDB) || v.VolumeDB < 0 || v.VolumeDB > 6 {
		return fmt.Errorf("volumeDb must be in [0, 6]")
	}
	if v.PitchSemitones == 0 && v.VolumeDB == 0 {
		return fmt.Errorf("variation must request a non-zero pitch or volume offset")
	}
	return nil
}

// ValidateSource checks that every asset records provenance and license.
func ValidateSource(s Source) error {
	if !validSourceTypes[s.Type] {
		return fmt.Errorf("source type = %q is not supported (want cc0, converted-original or procedural)", s.Type)
	}
	if strings.TrimSpace(s.Description) == "" {
		return fmt.Errorf("source description is required")
	}
	if strings.TrimSpace(s.License) == "" {
		return fmt.Errorf("source license is required")
	}
	switch s.Type {
	case SourceCC0:
		if strings.TrimSpace(s.SourceURL) == "" {
			return fmt.Errorf("cc0 source requires sourceUrl")
		}
		if strings.TrimSpace(s.Author) == "" {
			return fmt.Errorf("cc0 source requires author")
		}
	case SourceConvertedOriginal:
		if strings.TrimSpace(s.GameVersion) == "" {
			return fmt.Errorf("converted-original source requires gameVersion")
		}
		if strings.TrimSpace(s.Origin) == "project-generated" {
			return fmt.Errorf("converted-original source cannot be project-generated")
		}
	case SourceProcedural:
		if strings.TrimSpace(s.Origin) == "" {
			s.Origin = "project-generated"
		}
		if s.Origin != "project-generated" {
			return fmt.Errorf("procedural source origin = %q, want project-generated", s.Origin)
		}
	}
	if s.InputSHA256 != "" && !isSHA256Hex(s.InputSHA256) {
		return fmt.Errorf("source inputSha256 must be 64 hex characters")
	}
	if s.SourceURL != "" && !strings.HasPrefix(s.SourceURL, "https://") && !strings.HasPrefix(s.SourceURL, "http://") && !strings.HasPrefix(s.SourceURL, "cc0://") {
		return fmt.Errorf("source sourceUrl %q must be an http(s) or cc0:// reference", s.SourceURL)
	}
	return nil
}

// ValidateAssetRef checks file path, hash, format, source and processing steps.
func ValidateAssetRef(a AssetRef) error {
	if err := validateRelativeAssetPath(a.File); err != nil {
		return fmt.Errorf("asset.file: %w", err)
	}
	if !isSHA256Hex(a.SHA256) {
		return fmt.Errorf("asset.sha256 must be 64 hex characters")
	}
	if a.Format.Container == "" || a.Format.Codec == "" {
		return fmt.Errorf("asset.format container and codec are required")
	}
	if a.Format.SampleRate <= 0 || a.Format.Channels <= 0 || !isFinite(a.Format.DurationSeconds) || a.Format.DurationSeconds <= 0 {
		return fmt.Errorf("asset.format values must be positive")
	}
	if !isFinite(a.Format.Peak) || a.Format.Peak < 0 || a.Format.Peak > 1.0001 {
		return fmt.Errorf("asset.format peak must be in [0, 1]")
	}
	if a.Format.LoudnessMethod != "" {
		if !isFinite(a.Format.IntegratedLUFS) || a.Format.IntegratedLUFS < -120 || a.Format.IntegratedLUFS > 6 {
			return fmt.Errorf("asset.format integratedLufs must be in [-120, 6]")
		}
		if !isFinite(a.Format.TruePeakDB) || a.Format.TruePeakDB < -120 || a.Format.TruePeakDB > 6 {
			return fmt.Errorf("asset.format truePeakDb must be in [-120, 6]")
		}
	}
	if err := ValidateSource(a.Source); err != nil {
		return fmt.Errorf("asset.source: %w", err)
	}
	if len(a.Processing) == 0 {
		return fmt.Errorf("asset.processing must record at least one step")
	}
	for i, p := range a.Processing {
		if strings.TrimSpace(p.Step) == "" || strings.TrimSpace(p.Summary) == "" {
			return fmt.Errorf("asset.processing[%d] requires step and summary", i)
		}
	}
	if a.Source.Type == SourceConvertedOriginal {
		hasConversion := false
		for _, p := range a.Processing {
			if p.Step != "import_raw" && p.Step != "register_source" {
				hasConversion = true
				break
			}
		}
		if !hasConversion {
			return fmt.Errorf("converted-original asset must record at least one conversion processing step")
		}
	}
	return nil
}

// ValidateManifest checks the whole manifest metadata and uniqueness.
func ValidateManifest(m *Manifest) error {
	if m == nil {
		return fmt.Errorf("manifest is nil")
	}
	if m.SchemaVersion != ManifestSchemaVersion {
		return fmt.Errorf("manifest schemaVersion = %q, want %q", m.SchemaVersion, ManifestSchemaVersion)
	}
	if m.Compliance.RawGameAssetsIncluded {
		return fmt.Errorf("manifest compliance.rawGameAssetsIncluded must be false")
	}
	if strings.TrimSpace(m.Compliance.RawAudioPolicy) == "" {
		return fmt.Errorf("manifest compliance.rawAudioPolicy is required")
	}
	if len(m.Slots) == 0 {
		return fmt.Errorf("manifest must contain at least one slot")
	}
	seenIDs := map[string]bool{}
	seenFiles := map[string]bool{}
	for i, e := range m.Slots {
		if err := ValidateSlotSpec(e.SlotSpec); err != nil {
			return fmt.Errorf("manifest slot %d: %w", i, err)
		}
		if seenIDs[e.ID] {
			return fmt.Errorf("manifest slot %d: duplicate id %q", i, e.ID)
		}
		seenIDs[e.ID] = true
		if seenFiles[e.Asset.File] {
			return fmt.Errorf("manifest slot %d: duplicate file %q", i, e.Asset.File)
		}
		seenFiles[e.Asset.File] = true
		if err := ValidateAssetRef(e.Asset); err != nil {
			return fmt.Errorf("manifest slot %q: %w", e.ID, err)
		}
	}
	return nil
}

// ValidateSlotsFile checks shared/audio/slots.json.
func ValidateSlotsFile(sf *SlotsFile) error {
	if sf == nil {
		return fmt.Errorf("slots file is nil")
	}
	if sf.SchemaVersion != SlotsSchemaVersion {
		return fmt.Errorf("slots schemaVersion = %q, want %q", sf.SchemaVersion, SlotsSchemaVersion)
	}
	if len(sf.Slots) == 0 {
		return fmt.Errorf("slots file must contain at least one slot")
	}
	seen := map[string]bool{}
	for i, s := range sf.Slots {
		if err := ValidateSlotSpec(s); err != nil {
			return fmt.Errorf("slots[%d]: %w", i, err)
		}
		if seen[s.ID] {
			return fmt.Errorf("slots[%d]: duplicate id %q", i, s.ID)
		}
		seen[s.ID] = true
	}
	return nil
}

// NewAssetRef builds a validated AssetRef for encoded WAV bytes.
func NewAssetRef(clip *Clip, wavBytes []byte, file string, src Source, steps []ProcessingStep) (AssetRef, error) {
	if clip == nil {
		return AssetRef{}, fmt.Errorf("clip is nil")
	}
	if len(wavBytes) == 0 {
		return AssetRef{}, fmt.Errorf("wav bytes are empty")
	}
	if src.Type == SourceProcedural && src.Origin == "" {
		src.Origin = "project-generated"
	}
	decoded, info, err := DecodeWAV(wavBytes)
	if err != nil {
		return AssetRef{}, fmt.Errorf("decode encoded wav: %w", err)
	}
	loudness := MeasureLoudness(decoded)
	ref := AssetRef{
		File:   filepath.ToSlash(file),
		SHA256: SHA256Hex(wavBytes),
		Format: FormatInfo{
			Container:       "wav",
			Codec:           "pcm_s16le",
			SampleRate:      info.SampleRate,
			Channels:        info.Channels,
			DurationSeconds: round4(decoded.DurationSeconds()),
			Peak:            round4(decoded.Peak()),
			IntegratedLUFS:  loudness.IntegratedLUFS,
			TruePeakDB:      loudness.TruePeakDB,
			LoudnessMethod:  LoudnessMethod,
		},
		Source:     src,
		Processing: append([]ProcessingStep(nil), steps...),
	}
	if err := ValidateAssetRef(ref); err != nil {
		return AssetRef{}, err
	}
	return ref, nil
}

// VerifyAssetBytes checks that encoded bytes match an AssetRef. WAV assets are
// also decoded and compared against manifest format metadata.
func VerifyAssetBytes(ref AssetRef, data []byte) error {
	if err := ValidateAssetRef(ref); err != nil {
		return err
	}
	if got := SHA256Hex(data); got != ref.SHA256 {
		return fmt.Errorf("asset sha256 = %s, manifest expects %s", got, ref.SHA256)
	}
	ext := strings.ToLower(filepath.Ext(ref.File))
	if ext == ".wav" {
		clip, _, err := DecodeWAV(data)
		if err != nil {
			return fmt.Errorf("decode wav: %w", err)
		}
		if clip.SampleRate != ref.Format.SampleRate {
			return fmt.Errorf("wav sampleRate = %d, manifest expects %d", clip.SampleRate, ref.Format.SampleRate)
		}
		if round4(clip.DurationSeconds()) != ref.Format.DurationSeconds {
			return fmt.Errorf("wav duration = %.4f, manifest expects %.4f", round4(clip.DurationSeconds()), ref.Format.DurationSeconds)
		}
		if round4(clip.Peak()) != ref.Format.Peak {
			return fmt.Errorf("wav peak = %.4f, manifest expects %.4f", round4(clip.Peak()), ref.Format.Peak)
		}
		if ref.Format.LoudnessMethod != "" {
			report := MeasureLoudness(clip)
			if math.Abs(report.IntegratedLUFS-ref.Format.IntegratedLUFS) > 0.05 {
				return fmt.Errorf("wav integrated loudness = %.4f LUFS, manifest expects %.4f", report.IntegratedLUFS, ref.Format.IntegratedLUFS)
			}
			if math.Abs(report.TruePeakDB-ref.Format.TruePeakDB) > 0.05 {
				return fmt.Errorf("wav true peak = %.4f dBTP, manifest expects %.4f", report.TruePeakDB, ref.Format.TruePeakDB)
			}
			if report.TruePeakDB > MaxTruePeakDBTP+1e-6 {
				return fmt.Errorf("wav true peak %.2f dBTP exceeds %.1f dBTP ceiling", report.TruePeakDB, MaxTruePeakDBTP)
			}
			if ref.Source.Type == SourceProcedural {
				lo := LoudnessTargetLUFS - LoudnessToleranceLU
				hi := LoudnessTargetLUFS + LoudnessToleranceLU
				if report.IntegratedLUFS < lo || report.IntegratedLUFS > hi {
					return fmt.Errorf("wav integrated loudness %.2f LUFS outside %.0f±%.0f LUFS target", report.IntegratedLUFS, LoudnessTargetLUFS, LoudnessToleranceLU)
				}
			}
		}
	}
	return nil
}

// CheckNoRawAssets rejects forbidden audio/game package formats and raw audio
// in a repository directory (used for tools/audio-import).
func CheckNoRawAssets(dir string) error {
	info, err := os.Stat(dir)
	if err != nil {
		return err
	}
	if !info.IsDir() {
		return fmt.Errorf("%s is not a directory", dir)
	}
	var issues []string
	err = filepath.WalkDir(dir, func(path string, d os.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if d.IsDir() {
			return nil
		}
		lower := strings.ToLower(d.Name())
		ext := filepath.Ext(lower)
		rel, _ := filepath.Rel(dir, path)
		rel = filepath.ToSlash(rel)
		if ForbiddenToolExtensions[ext] || ForbiddenRawExtensions[ext] || strings.Contains(lower, ".raw.") {
			issues = append(issues, fmt.Sprintf("raw/unprocessed audio or game package not allowed: %s", rel))
		}
		return nil
	})
	if err != nil {
		return err
	}
	if len(issues) > 0 {
		sort.Strings(issues)
		return fmt.Errorf("raw asset check failed for %s:\n- %s", dir, strings.Join(issues, "\n- "))
	}
	return nil
}

// VerifyAudioDir validates shared audio manifests, file hashes, slot metadata
// sync and the raw-asset boundary.
func VerifyAudioDir(dir string) error {
	info, err := os.Stat(dir)
	if err != nil {
		return err
	}
	if !info.IsDir() {
		return fmt.Errorf("%s is not a directory", dir)
	}
	var issues []string

	// Reject forbidden extensions anywhere under the directory.
	err = filepath.WalkDir(dir, func(path string, d os.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if d.IsDir() {
			return nil
		}
		lower := strings.ToLower(d.Name())
		ext := filepath.Ext(lower)
		rel, _ := filepath.Rel(dir, path)
		rel = filepath.ToSlash(rel)
		if ForbiddenRawExtensions[ext] || strings.Contains(lower, ".raw.") {
			issues = append(issues, fmt.Sprintf("%s: forbidden raw/package format", rel))
		}
		return nil
	})
	if err != nil {
		return err
	}

	manifestPath := filepath.Join(dir, "manifest.json")
	manifestBytes, err := os.ReadFile(manifestPath)
	if err != nil {
		return fmt.Errorf("read manifest: %w", err)
	}
	var m Manifest
	if err := json.Unmarshal(manifestBytes, &m); err != nil {
		return fmt.Errorf("decode manifest: %w", err)
	}
	if err := ValidateManifest(&m); err != nil {
		issues = append(issues, fmt.Sprintf("manifest.json: %v", err))
	}

	// If slots.json exists, it must be valid and consistent with the manifest.
	slotsPath := filepath.Join(dir, "slots.json")
	if slotsBytes, err := os.ReadFile(slotsPath); err == nil {
		var sf SlotsFile
		if err := json.Unmarshal(slotsBytes, &sf); err != nil {
			issues = append(issues, fmt.Sprintf("slots.json: decode: %v", err))
		} else if err := ValidateSlotsFile(&sf); err != nil {
			issues = append(issues, fmt.Sprintf("slots.json: %v", err))
		} else if err := compareSlotsManifest(sf.Slots, m.Slots); err != nil {
			issues = append(issues, fmt.Sprintf("slots.json vs manifest.json: %v", err))
		}
	} else if !os.IsNotExist(err) {
		return err
	}

	referenced := map[string]bool{}
	for _, entry := range m.Slots {
		assetPath := filepath.Clean(filepath.Join(dir, filepath.FromSlash(entry.Asset.File)))
		if !pathWithinDir(dir, assetPath) {
			issues = append(issues, fmt.Sprintf("manifest slot %q: file %q escapes audio directory", entry.ID, entry.Asset.File))
			continue
		}
		referenced[assetPath] = true
		data, err := os.ReadFile(assetPath)
		if err != nil {
			issues = append(issues, fmt.Sprintf("manifest slot %q: read %s: %v", entry.ID, entry.Asset.File, err))
			continue
		}
		if err := VerifyAssetBytes(entry.Asset, data); err != nil {
			issues = append(issues, fmt.Sprintf("manifest slot %q: %v", entry.ID, err))
		}
	}

	// Every audio file in the directory must be referenced by the manifest.
	err = filepath.WalkDir(dir, func(path string, d os.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if d.IsDir() {
			return nil
		}
		ext := strings.ToLower(filepath.Ext(d.Name()))
		if !AllowedAudioExtensions[ext] {
			return nil
		}
		clean := filepath.Clean(path)
		if !referenced[clean] {
			rel, _ := filepath.Rel(dir, path)
			issues = append(issues, fmt.Sprintf("%s: audio file is not referenced by manifest", filepath.ToSlash(rel)))
		}
		return nil
	})
	if err != nil {
		return err
	}

	// Reject raw-unpack marker documents inside shared/audio.
	err = filepath.WalkDir(dir, func(path string, d os.DirEntry, walkErr error) error {
		if walkErr != nil || d.IsDir() || !strings.HasSuffix(strings.ToLower(d.Name()), ".json") {
			return walkErr
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return nil
		}
		var probe struct {
			SchemaVersion string `json:"schemaVersion"`
			SourceKind    string `json:"sourceKind"`
		}
		if json.Unmarshal(data, &probe) == nil {
			if strings.Contains(strings.ToLower(probe.SchemaVersion), "raw-audio-unpack") || probe.SourceKind == "raw_unpack" {
				rel, _ := filepath.Rel(dir, path)
				issues = append(issues, fmt.Sprintf("%s: raw unpack documents must not be stored in audio directory", filepath.ToSlash(rel)))
			}
		}
		return nil
	})
	if err != nil {
		return err
	}

	if len(issues) > 0 {
		sort.Strings(issues)
		return fmt.Errorf("audio directory verification failed for %s:\n- %s", dir, strings.Join(issues, "\n- "))
	}
	return nil
}

func compareSlotsManifest(specs []SlotSpec, entries []SlotEntry) error {
	if len(specs) != len(entries) {
		return fmt.Errorf("slot count = %d, manifest has %d", len(specs), len(entries))
	}
	byID := make(map[string]SlotEntry, len(entries))
	for _, e := range entries {
		byID[e.ID] = e
	}
	for _, s := range specs {
		e, ok := byID[s.ID]
		if !ok {
			return fmt.Errorf("slot %q missing from manifest", s.ID)
		}
		if !equalSlotSpec(e.SlotSpec, s) {
			return fmt.Errorf("slot %q metadata is stale; regenerate manifest with audio-import synthesize", s.ID)
		}
	}
	return nil
}

func equalSlotSpec(a, b SlotSpec) bool {
	if a.ID != b.ID || a.Category != b.Category || a.Key != b.Key || a.Loop != b.Loop ||
		a.Spatial != b.Spatial || a.MaxConcurrent != b.MaxConcurrent || a.Priority != b.Priority ||
		a.RefDistance != b.RefDistance || a.MaxDistance != b.MaxDistance || a.Rolloff != b.Rolloff ||
		a.Volume != b.Volume || a.Description != b.Description || a.Synth != b.Synth {
		return false
	}
	if (a.Variation == nil) != (b.Variation == nil) {
		return false
	}
	if a.Variation != nil && *a.Variation != *b.Variation {
		return false
	}
	return true
}

func validateRelativeAssetPath(p string) error {
	if strings.TrimSpace(p) == "" {
		return fmt.Errorf("path is required")
	}
	if strings.HasPrefix(p, "/") || strings.HasPrefix(p, "\\") {
		return fmt.Errorf("path %q must be relative", p)
	}
	ext := strings.ToLower(filepath.Ext(p))
	if !AllowedAudioExtensions[ext] {
		return fmt.Errorf("path %q must be a project audio file (.wav/.ogg/.opus)", p)
	}
	if strings.Contains(strings.ToLower(p), ".raw.") {
		return fmt.Errorf("path %q looks like an unprocessed raw audio file", p)
	}
	norm := filepath.ToSlash(filepath.Clean(filepath.FromSlash(p)))
	if norm != p {
		return fmt.Errorf("path %q must be clean", p)
	}
	for _, part := range strings.Split(norm, "/") {
		if part == ".." || part == "." || part == "" {
			return fmt.Errorf("path %q must stay inside the manifest directory", p)
		}
	}
	return nil
}

func pathWithinDir(dir, path string) bool {
	rel, err := filepath.Rel(dir, path)
	if err != nil {
		return false
	}
	return rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) && !strings.HasPrefix(rel, "/")
}

func isSHA256Hex(s string) bool {
	if len(s) != 64 {
		return false
	}
	_, err := hex.DecodeString(s)
	return err == nil
}

func isFinite(v float64) bool {
	return !math.IsNaN(v) && !math.IsInf(v, 0)
}

func round4(v float64) float64 {
	return math.Round(v*10000) / 10000
}
