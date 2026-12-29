package audioimport

import (
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func repoPath(parts ...string) string {
	return filepath.Join(append([]string{"..", "..", ".."}, parts...)...)
}

func testFixtureSpec() FixtureSpec {
	return FixtureSpec{
		SchemaVersion:         FixtureSchemaVersion,
		Description:           "unit test tone with noise tail",
		SampleRate:            22050,
		Channels:              1,
		DurationSeconds:       1.0,
		Frequency:             440,
		Amplitude:             0.55,
		SilenceLeadSeconds:    0.05,
		SilenceTailSeconds:    0.05,
		NoiseTailStartSeconds: 0.6,
		NoiseTailLevel:        0.02,
		FadeSeconds:           0.005,
	}
}

func TestWAVRoundTripAndDecodeErrors(t *testing.T) {
	clip := &Clip{SampleRate: 16000, Samples: []float32{0, 0.5, -0.5, 0.99, -0.99}}
	wav, err := EncodeWAV(clip)
	if err != nil {
		t.Fatalf("EncodeWAV: %v", err)
	}
	decoded, info, err := DecodeWAV(wav)
	if err != nil {
		t.Fatalf("DecodeWAV: %v", err)
	}
	if info.SampleRate != 16000 || info.Channels != 1 || info.BitsPerSample != 16 || info.FrameCount != len(clip.Samples) {
		t.Fatalf("unexpected info: %+v", info)
	}
	for i, want := range clip.Samples {
		if math.Abs(float64(decoded.Samples[i])-float64(want)) > 0.001 {
			t.Fatalf("sample %d = %v, want %v", i, decoded.Samples[i], want)
		}
	}
	if _, _, err := DecodeWAV([]byte("not a wav")); err == nil {
		t.Fatal("expected error for invalid wav")
	}
}

func TestSyntheticFixtureStagesAndManifest(t *testing.T) {
	rawClip, err := SynthesizeFixture(testFixtureSpec())
	if err != nil {
		t.Fatalf("SynthesizeFixture: %v", err)
	}
	rawBytes, err := EncodeWAV(rawClip)
	if err != nil {
		t.Fatalf("EncodeWAV raw: %v", err)
	}
	tmp := t.TempDir()
	rawPath := filepath.Join(tmp, "raw-fixture.wav")
	if err := os.WriteFile(rawPath, rawBytes, 0o644); err != nil {
		t.Fatal(err)
	}
	// Decode from the temp raw file like the CLI does.
	rawData, err := os.ReadFile(rawPath)
	if err != nil {
		t.Fatal(err)
	}
	inputClip, _, err := DecodeWAV(rawData)
	if err != nil {
		t.Fatal(err)
	}

	cfg := ProcessConfig{
		TrimStartSeconds: 0.05,
		TailThresholdDB:  -30,
		TailPaddingMs:    20,
		PitchSemitones:   3,
		EQ: []EQBand{
			{Type: "highpass", Frequency: 80, Q: 0.7},
			{Type: "peak", Frequency: 1500, GainDB: 3, Q: 1},
			{Type: "highshelf", Frequency: 5000, GainDB: -2, Q: 0.7},
		},
		NormalizeRMSDB:   -18,
		MaxPeakDB:        -1,
		FadeInMs:         5,
		FadeOutMs:        20,
		TargetSampleRate: 16000,
		Rename:           "weapon_fire_converted.wav",
	}
	res, err := ApplyProcess(inputClip, cfg)
	if err != nil {
		t.Fatalf("ApplyProcess: %v", err)
	}
	if res.Clip.SampleRate != 16000 {
		t.Fatalf("sample rate = %d, want 16000", res.Clip.SampleRate)
	}
	if res.Clip.DurationSeconds() >= inputClip.DurationSeconds()-0.1 {
		t.Fatalf("expected trimmed/retimed output shorter than raw, got %.3fs vs %.3fs", res.Clip.DurationSeconds(), inputClip.DurationSeconds())
	}
	peakDB := 20 * math.Log10(res.Clip.Peak())
	if peakDB > -0.99 {
		t.Fatalf("peak %.2f dBFS exceeds max peak -1 dBFS", peakDB)
	}
	rmsDB := 20 * math.Log10(res.Clip.RMS())
	if math.Abs(rmsDB-(-18)) > 1.5 {
		t.Fatalf("rms %.2f dBFS, want near -18 dBFS", rmsDB)
	}

	stepSet := map[string]bool{}
	for _, s := range res.Steps {
		stepSet[s.Step] = true
	}
	for _, want := range []string{"trim", "trim_tail", "pitch_shift", "eq", "loudness_normalize", "fade", "reencode_resample", "rename"} {
		if !stepSet[want] {
			t.Fatalf("missing processing step %q (have %v)", want, stepSet)
		}
	}

	outBytes, err := EncodeWAV(res.Clip)
	if err != nil {
		t.Fatal(err)
	}
	if SHA256Hex(outBytes) == SHA256Hex(rawBytes) {
		t.Fatal("converted output should differ from raw fixture")
	}

	// Simulate CLI manifest creation with converted-original provenance.
	outPath := filepath.Join(tmp, "out", "weapon_fire_converted.wav")
	if err := os.MkdirAll(filepath.Dir(outPath), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(outPath, outBytes, 0o644); err != nil {
		t.Fatal(err)
	}
	manifestSteps := append([]ProcessingStep{{
		Step:    "import_source",
		Summary: "decoded raw-fixture.wav from temp directory",
	}}, res.Steps...)
	manifestSteps = append(manifestSteps, ProcessingStep{Step: "encode_pcm16_wav", Summary: "encoded 16-bit mono WAV"})
	spec := SlotSpec{
		ID:            "weapon_fire_rifle",
		Category:      CategoryWeapon,
		Key:           true,
		Loop:          false,
		Spatial:       true,
		MaxConcurrent: 4,
		Priority:      9,
		RefDistance:   8,
		MaxDistance:   180,
		Rolloff:       1.4,
		Volume:        0.9,
		Description:   "Converted rifle fire slot.",
	}
	src := Source{
		Type:        SourceConvertedOriginal,
		Description: "Offline converted fixture tone (no game audio)",
		License:     "converted-original (offline processed; legal review required)",
		GameVersion: "2.2.5-hotfix-synthetic",
		InputName:   "raw-fixture.wav",
		InputSHA256: SHA256Hex(rawBytes),
	}
	ref, err := NewAssetRef(res.Clip, outBytes, "weapon_fire_converted.wav", src, manifestSteps)
	if err != nil {
		t.Fatalf("NewAssetRef: %v", err)
	}
	manifest := &Manifest{
		SchemaVersion: ManifestSchemaVersion,
		Compliance: Compliance{
			RawGameAssetsIncluded: false,
			RawAudioPolicy:        "Only processed project audio is committed; raw fixtures stay in temp directories.",
			RiskNotice:            riskNotice,
		},
		Slots: []SlotEntry{{SlotSpec: spec, Asset: ref}},
	}
	if err := ValidateManifest(manifest); err != nil {
		t.Fatalf("ValidateManifest: %v", err)
	}
	manifestBytes, err := MarshalIndented(manifest)
	if err != nil {
		t.Fatal(err)
	}
	manifestPath := filepath.Join(filepath.Dir(outPath), "manifest.json")
	if err := os.WriteFile(manifestPath, manifestBytes, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := VerifyAudioDir(filepath.Dir(outPath)); err != nil {
		t.Fatalf("VerifyAudioDir converted output: %v", err)
	}
}

func TestCC0ImportRegistrationAndSourceValidation(t *testing.T) {
	clip := &Clip{SampleRate: 22050, Samples: []float32{0, 0.2, -0.2, 0}}
	wav, err := EncodeWAV(clip)
	if err != nil {
		t.Fatal(err)
	}
	steps := []ProcessingStep{{Step: "register_cc0", Summary: "registered CC0 source and re-encoded to PCM16"}}
	src := Source{
		Type:        SourceCC0,
		Description: "CC0 test tone",
		Author:      "Tester",
		License:     "CC0-1.0",
		LicenseURL:  "https://creativecommons.org/publicdomain/zero/1.0/",
		SourceURL:   "https://example.invalid/cc0-tone",
	}
	ref, err := NewAssetRef(clip, wav, "cc0_tone.wav", src, steps)
	if err != nil {
		t.Fatalf("NewAssetRef cc0: %v", err)
	}
	if err := VerifyAssetBytes(ref, wav); err != nil {
		t.Fatalf("VerifyAssetBytes: %v", err)
	}
	if _, err := NewAssetRef(clip, wav, "bad.wav", Source{Type: SourceCC0, Description: "x", License: "CC0-1.0"}, steps); err == nil {
		t.Fatal("expected cc0 source without url/author to fail")
	}
	// Converted-original must carry gameVersion and at least one conversion step.
	if _, err := NewAssetRef(clip, wav, "bad.wav", Source{Type: SourceConvertedOriginal, Description: "x", License: "X"}, steps); err == nil {
		t.Fatal("expected converted-original without gameVersion to fail")
	}
	if _, err := NewAssetRef(clip, wav, "bad.wav", Source{Type: SourceConvertedOriginal, Description: "x", License: "X", GameVersion: "2.2.5"}, []ProcessingStep{{Step: "register_source", Summary: "only registered"}}); err == nil {
		t.Fatal("expected converted-original without conversion step to fail")
	}
	if _, err := NewAssetRef(clip, wav, "bad.wav", Source{Type: "raw-unpack", Description: "x", License: "X"}, steps); err == nil {
		t.Fatal("expected unsupported source type to fail")
	}
	// Missing processing steps fail.
	if _, err := NewAssetRef(clip, wav, "bad.wav", src, nil); err == nil {
		t.Fatal("expected missing processing steps to fail")
	}
	// Forbidden raw file extension fails.
	if _, err := NewAssetRef(clip, wav, "bad.mp3", src, steps); err == nil {
		t.Fatal("expected mp3 output path to fail")
	}
}

func TestValidateManifestRejectsComplianceAndDuplicateSlots(t *testing.T) {
	sf := SlotsFile{
		SchemaVersion: SlotsSchemaVersion,
		Slots: []SlotSpec{{
			ID: "ui_confirm", Category: CategoryUI, Key: true, Loop: false, Spatial: false,
			MaxConcurrent: 2, Priority: 8, RefDistance: 1, MaxDistance: 2, Rolloff: 0,
			Volume: 0.8, Description: "desc", Synth: "ui_confirm",
		}},
	}
	m, _, err := BuildProceduralManifest(sf)
	if err != nil {
		t.Fatal(err)
	}
	m.Compliance.RawGameAssetsIncluded = true
	if err := ValidateManifest(m); err == nil || !strings.Contains(err.Error(), "rawGameAssetsIncluded") {
		t.Fatalf("expected rawGameAssetsIncluded error, got %v", err)
	}
	m, _, _ = BuildProceduralManifest(sf)
	m.Slots = append(m.Slots, m.Slots[0])
	if err := ValidateManifest(m); err == nil || !strings.Contains(err.Error(), "duplicate") {
		t.Fatalf("expected duplicate slot error, got %v", err)
	}
	m, _, _ = BuildProceduralManifest(sf)
	m.Slots[0].Asset.Source.License = ""
	if err := ValidateManifest(m); err == nil || !strings.Contains(err.Error(), "license") {
		t.Fatalf("expected license error, got %v", err)
	}
}

func TestSynthDeterminismAndCommittedSharedAudioSync(t *testing.T) {
	slotsPath := repoPath("shared", "audio", "slots.json")
	slotsBytes, err := os.ReadFile(slotsPath)
	if err != nil {
		t.Fatalf("read slots.json: %v", err)
	}
	var sf SlotsFile
	if err := json.Unmarshal(slotsBytes, &sf); err != nil {
		t.Fatalf("decode slots.json: %v", err)
	}
	if err := ValidateSlotsFile(&sf); err != nil {
		t.Fatalf("ValidateSlotsFile: %v", err)
	}
	keyCount := 0
	for _, s := range sf.Slots {
		if s.Key {
			keyCount++
		}
	}
	if keyCount == 0 {
		t.Fatal("expected at least one key slot")
	}

	manifest, files, err := BuildProceduralManifest(sf)
	if err != nil {
		t.Fatalf("BuildProceduralManifest: %v", err)
	}
	// Determinism: generating twice produces identical bytes.
	manifest2, files2, err := BuildProceduralManifest(sf)
	if err != nil {
		t.Fatal(err)
	}
	mb1, _ := MarshalIndented(manifest)
	mb2, _ := MarshalIndented(manifest2)
	if string(mb1) != string(mb2) {
		t.Fatal("manifest generation is not deterministic")
	}
	for name, data := range files {
		if string(files2[name]) != string(data) {
			t.Fatalf("generated asset %s is not deterministic", name)
		}
	}

	audioDir := repoPath("shared", "audio")
	committedManifest, err := os.ReadFile(filepath.Join(audioDir, "manifest.json"))
	if err != nil {
		t.Fatalf("read committed manifest: %v", err)
	}
	var committedParsed Manifest
	if err := json.Unmarshal(committedManifest, &committedParsed); err != nil {
		t.Fatalf("decode committed manifest: %v", err)
	}
	cc0IDs := make(map[string]bool)
	cc0Files := make(map[string]bool)
	cc0Entries := make(map[string]SlotEntry)
	for _, entry := range committedParsed.Slots {
		if entry.Asset.Source.Type == SourceCC0 {
			cc0IDs[entry.ID] = true
			cc0Files[entry.Asset.File] = true
			cc0Entries[entry.ID] = entry
		}
	}
	for name, data := range files {
		if cc0Files[name] {
			// CC0-imported slots are verified by hash/loudness via VerifyAudioDir below.
			continue
		}
		committed, err := os.ReadFile(filepath.Join(audioDir, filepath.FromSlash(name)))
		if err != nil {
			t.Fatalf("read committed asset %s: %v", name, err)
		}
		if string(committed) != string(data) {
			t.Fatalf("shared/audio/%s is stale; regenerate with audio-import synthesize", name)
		}
	}
	expected := *manifest
	expected.Slots = append([]SlotEntry(nil), manifest.Slots...)
	for i := range expected.Slots {
		if cc0IDs[expected.Slots[i].ID] {
			expected.Slots[i] = cc0Entries[expected.Slots[i].ID]
		}
	}
	expectedBytes, err := MarshalIndented(&expected)
	if err != nil {
		t.Fatal(err)
	}
	if string(committedManifest) != string(expectedBytes) {
		t.Fatal("shared/audio/manifest.json is stale; regenerate procedural slots with audio-import synthesize and re-import CC0 slots with audio-import convert")
	}
	if err := VerifyAudioDir(audioDir); err != nil {
		t.Fatalf("VerifyAudioDir(shared/audio): %v", err)
	}
	if err := CheckNoRawAssets(repoPath("tools", "audio-import")); err != nil {
		t.Fatalf("CheckNoRawAssets(tools/audio-import): %v", err)
	}
}

func TestVerifyAudioDirRejectsViolations(t *testing.T) {
	sf := SlotsFile{
		SchemaVersion: SlotsSchemaVersion,
		Slots: []SlotSpec{{
			ID: "ui_confirm", Category: CategoryUI, Key: true, Loop: false, Spatial: false,
			MaxConcurrent: 2, Priority: 8, RefDistance: 1, MaxDistance: 2, Rolloff: 0,
			Volume: 0.8, Description: "desc", Synth: "ui_confirm",
		}},
	}
	manifest, files, err := BuildProceduralManifest(sf)
	if err != nil {
		t.Fatal(err)
	}
	manifestBytes, _ := MarshalIndented(manifest)
	writeValid := func(t *testing.T) string {
		t.Helper()
		dir := t.TempDir()
		for name, data := range files {
			if err := os.WriteFile(filepath.Join(dir, name), data, 0o644); err != nil {
				t.Fatal(err)
			}
		}
		if err := os.WriteFile(filepath.Join(dir, "manifest.json"), manifestBytes, 0o644); err != nil {
			t.Fatal(err)
		}
		if err := VerifyAudioDir(dir); err != nil {
			t.Fatalf("base dir should verify: %v", err)
		}
		return dir
	}
	t.Run("unreferenced audio", func(t *testing.T) {
		dir := writeValid(t)
		if err := os.WriteFile(filepath.Join(dir, "stray.wav"), files["ui_confirm.wav"], 0o644); err != nil {
			t.Fatal(err)
		}
		err := VerifyAudioDir(dir)
		if err == nil || !strings.Contains(err.Error(), "not referenced") {
			t.Fatalf("expected unreferenced error, got %v", err)
		}
	})
	t.Run("forbidden package", func(t *testing.T) {
		dir := writeValid(t)
		if err := os.WriteFile(filepath.Join(dir, "game.pak"), []byte("nope"), 0o644); err != nil {
			t.Fatal(err)
		}
		err := VerifyAudioDir(dir)
		if err == nil || !strings.Contains(err.Error(), "forbidden raw/package") {
			t.Fatalf("expected forbidden error, got %v", err)
		}
	})
	t.Run("sha mismatch", func(t *testing.T) {
		dir := writeValid(t)
		if err := os.WriteFile(filepath.Join(dir, "ui_confirm.wav"), []byte("corrupt"), 0o644); err != nil {
			t.Fatal(err)
		}
		err := VerifyAudioDir(dir)
		if err == nil || !strings.Contains(err.Error(), "sha256") {
			t.Fatalf("expected sha error, got %v", err)
		}
	})
	t.Run("raw unpack document", func(t *testing.T) {
		dir := writeValid(t)
		if err := os.WriteFile(filepath.Join(dir, "raw.json"), []byte(`{"schemaVersion":"battlebit.raw-audio-unpack/v1"}`), 0o644); err != nil {
			t.Fatal(err)
		}
		err := VerifyAudioDir(dir)
		if err == nil || !strings.Contains(err.Error(), "raw unpack") {
			t.Fatalf("expected raw unpack error, got %v", err)
		}
	})
	t.Run("missing file", func(t *testing.T) {
		dir := writeValid(t)
		if err := os.Remove(filepath.Join(dir, "ui_confirm.wav")); err != nil {
			t.Fatal(err)
		}
		err := VerifyAudioDir(dir)
		if err == nil || !strings.Contains(err.Error(), "read") {
			t.Fatalf("expected read error, got %v", err)
		}
	})
	t.Run("missing slots metadata sync", func(t *testing.T) {
		dir := writeValid(t)
		stale := *manifest
		stale.Slots = append([]SlotEntry(nil), manifest.Slots...)
		stale.Slots[0].SlotSpec.Key = false
		data, _ := MarshalIndented(&stale)
		if err := os.WriteFile(filepath.Join(dir, "manifest.json"), data, 0o644); err != nil {
			t.Fatal(err)
		}
		slots := sf
		slotsBytes, _ := MarshalIndented(&slots)
		if err := os.WriteFile(filepath.Join(dir, "slots.json"), slotsBytes, 0o644); err != nil {
			t.Fatal(err)
		}
		err := VerifyAudioDir(dir)
		if err == nil || !strings.Contains(err.Error(), "stale") {
			t.Fatalf("expected slots sync error, got %v", err)
		}
	})
}

func TestCheckNoRawAssetsRejectsAudioInTools(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "fixture.wav"), []byte("RIFF"), 0o644); err != nil {
		t.Fatal(err)
	}
	err := CheckNoRawAssets(dir)
	if err == nil || !strings.Contains(err.Error(), "raw/unprocessed") {
		t.Fatalf("expected raw asset error, got %v", err)
	}
	if err := os.Remove(filepath.Join(dir, "fixture.wav")); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "config.json"), []byte(`{}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := CheckNoRawAssets(dir); err != nil {
		t.Fatalf("config-only tools dir should pass: %v", err)
	}
}
