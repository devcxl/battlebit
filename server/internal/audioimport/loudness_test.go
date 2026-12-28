package audioimport

import (
	"encoding/json"
	"math"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func testSineClip(sr int, dur, freq, amplitude float64) *Clip {
	n := samplesFor(sr, dur)
	samples := make([]float32, n)
	for i := 0; i < n; i++ {
		t := float64(i) / float64(sr)
		samples[i] = float32(amplitude * math.Sin(2*math.Pi*freq*t))
	}
	return &Clip{SampleRate: sr, Samples: samples}
}

func TestMeasureLoudnessKnownSignalsAndLinearity(t *testing.T) {
	clip := testSineClip(22050, 1.0, 997, 0.1)
	before := MeasureLoudness(clip)
	if before.ShortClip {
		t.Fatal("1s clip should not be flagged as short")
	}
	// 997 Hz mono sine at -20 dBFS peak: mean square 0.005 -> ~-23.7 LUFS
	// before small K-weight shelf contribution.
	if before.IntegratedLUFS < -24.5 || before.IntegratedLUFS > -23.0 {
		t.Fatalf("997Hz -20dBFS sine integrated = %.2f LUFS, want ~-23.7", before.IntegratedLUFS)
	}
	if before.TruePeakDB < -20.5 || before.TruePeakDB > -19.5 {
		t.Fatalf("true peak = %.2f dBTP, want near -20 dBTP", before.TruePeakDB)
	}
	half := clip.Clone()
	applyGain(half, 0.5)
	after := MeasureLoudness(half)
	diff := after.IntegratedLUFS - before.IntegratedLUFS
	if math.Abs(diff+6.0206) > 0.1 {
		t.Fatalf("halving amplitude changed loudness by %.3f LU, want -6.02 LU", diff)
	}
	if math.Abs((after.TruePeakDB-before.TruePeakDB)+6.0206) > 0.1 {
		t.Fatalf("halving amplitude changed true peak by %.3f dB, want -6.02 dB", after.TruePeakDB-before.TruePeakDB)
	}
	// Silence stays at the floor.
	silent := &Clip{SampleRate: 22050, Samples: make([]float32, 4410)}
	sr := MeasureLoudness(silent)
	if sr.IntegratedLUFS > -100 || sr.TruePeakDB > -100 {
		t.Fatalf("silent clip reported %.2f LUFS / %.2f dBTP", sr.IntegratedLUFS, sr.TruePeakDB)
	}
}

func TestTruePeakOversamplingFindsInterSamplePeak(t *testing.T) {
	const sr = 22050
	n := 512
	samples := make([]float32, n)
	for i := 0; i < n; i++ {
		// fs/4 sine starting at 45 degrees: sample peak is -3.01 dBFS while the
		// continuous waveform peaks at 0 dBFS.
		samples[i] = float32(math.Sin(2*math.Pi*float64(i)/4 + math.Pi/4))
	}
	clip := &Clip{SampleRate: sr, Samples: samples}
	samplePeakDB := 20 * math.Log10(clip.Peak())
	if math.Abs(samplePeakDB-(-3.01)) > 0.05 {
		t.Fatalf("test signal sample peak = %.2f dBFS, want -3.01", samplePeakDB)
	}
	tp := TruePeakDB(clip)
	if tp < -1.0 || tp > 0.5 {
		t.Fatalf("true peak = %.2f dBTP, want near 0 dBTP (above sample peak %.2f dBFS)", tp, samplePeakDB)
	}
}

func TestNormalizeLoudnessTargetsAndTruePeakCeiling(t *testing.T) {
	clip := testSineClip(22050, 0.5, 440, 0.25)
	norm := NormalizeLoudness(clip, LoudnessTargetLUFS, MaxTruePeakDBTP)
	if math.Abs(norm.After.IntegratedLUFS-LoudnessTargetLUFS) > 0.2 {
		t.Fatalf("normalized loudness = %.2f LUFS, want %.1f", norm.After.IntegratedLUFS, LoudnessTargetLUFS)
	}
	if norm.After.TruePeakDB > MaxTruePeakDBTP+1e-6 {
		t.Fatalf("normalized true peak = %.2f dBTP exceeds %.1f", norm.After.TruePeakDB, MaxTruePeakDBTP)
	}
	if !norm.After.CompliantWithTarget() {
		t.Fatalf("normalized report not compliant: %+v", norm.After)
	}

	// A single impulsive sample requires positive gain to reach -24 LUFS, so
	// the true-peak ceiling must kick in and leave loudness below target.
	imp := &Clip{SampleRate: 22050, Samples: make([]float32, 1102)}
	imp.Samples[10] = 1.0
	impNorm := NormalizeLoudness(imp, LoudnessTargetLUFS, MaxTruePeakDBTP)
	if !impNorm.LimitedByTruePeak {
		t.Fatalf("expected true-peak limiter to engage, got %+v", impNorm)
	}
	if impNorm.After.TruePeakDB > MaxTruePeakDBTP+1e-6 {
		t.Fatalf("limited true peak = %.2f dBTP exceeds %.1f", impNorm.After.TruePeakDB, MaxTruePeakDBTP)
	}
	if impNorm.After.IntegratedLUFS >= LoudnessTargetLUFS {
		t.Fatalf("limited impulse loudness = %.2f LUFS, expected below target after attenuation", impNorm.After.IntegratedLUFS)
	}
}

func TestShortClipLoudnessUsesSingleBlock(t *testing.T) {
	clip := testSineClip(22050, 0.06, 1450, 0.3)
	report := MeasureLoudness(clip)
	if !report.ShortClip {
		t.Fatal("60ms clip should be flagged ShortClip")
	}
	norm := NormalizeLoudness(clip, LoudnessTargetLUFS, MaxTruePeakDBTP)
	if math.Abs(norm.After.IntegratedLUFS-LoudnessTargetLUFS) > 0.2 {
		t.Fatalf("short clip normalized to %.2f LUFS, want %.1f", norm.After.IntegratedLUFS, LoudnessTargetLUFS)
	}
}

func TestProcessLoudnessNormalizationStage(t *testing.T) {
	clip := testSineClip(22050, 0.8, 440, 0.3)
	res, err := ApplyProcess(clip, ProcessConfig{
		TargetLoudnessLUFS: -24,
		MaxTruePeakDB:      -1,
		FadeInMs:           5,
		FadeOutMs:          20,
	})
	if err != nil {
		t.Fatalf("ApplyProcess: %v", err)
	}
	found := false
	for _, s := range res.Steps {
		if s.Step == "loudness_normalize_lufs" {
			found = true
		}
	}
	if !found {
		t.Fatalf("missing loudness_normalize_lufs step: %+v", res.Steps)
	}
	report := MeasureLoudness(res.Clip)
	if math.Abs(report.IntegratedLUFS-(-24)) > 0.3 {
		t.Fatalf("processed loudness = %.2f LUFS, want ~-24", report.IntegratedLUFS)
	}
	if report.TruePeakDB > -1+1e-6 {
		t.Fatalf("processed true peak = %.2f dBTP exceeds -1", report.TruePeakDB)
	}
	if err := (ProcessConfig{TargetLoudnessLUFS: -50}).Validate(); err == nil {
		t.Fatal("expected invalid targetLoudnessLufs to fail validation")
	}
	if err := (ProcessConfig{MaxTruePeakDB: 1}).Validate(); err == nil {
		t.Fatal("expected positive maxTruePeakDb to fail validation")
	}
}

func TestVariationValidationAndSlotSchema(t *testing.T) {
	if err := ValidateVariation(VariationSpec{PitchSemitones: 0.5, VolumeDB: 1.0}); err != nil {
		t.Fatalf("valid variation rejected: %v", err)
	}
	for _, bad := range []VariationSpec{
		{PitchSemitones: -0.1, VolumeDB: 1},
		{PitchSemitones: 4, VolumeDB: 1},
		{PitchSemitones: 0.5, VolumeDB: -1},
		{PitchSemitones: 0.5, VolumeDB: 7},
		{},
	} {
		if err := ValidateVariation(bad); err == nil {
			t.Fatalf("expected invalid variation %+v to fail", bad)
		}
	}
	base := SlotSpec{
		ID: "ui_confirm", Category: CategoryUI, Key: true, Loop: false, Spatial: false,
		MaxConcurrent: 2, Priority: 8, RefDistance: 1, MaxDistance: 2, Rolloff: 0,
		Volume: 0.8, Description: "desc", Synth: "ui_confirm",
	}
	withVar := base
	withVar.Variation = &VariationSpec{PitchSemitones: 0.2, VolumeDB: 0.5}
	if equalSlotSpec(base, withVar) {
		t.Fatal("slot specs with different variation should not be equal")
	}
	sameVar := withVar
	sameVar.Variation = &VariationSpec{PitchSemitones: 0.2, VolumeDB: 0.5}
	if !equalSlotSpec(withVar, sameVar) {
		t.Fatal("slot specs with equal variation values should compare equal")
	}
	if err := ValidateSlotSpec(withVar); err != nil {
		t.Fatalf("valid slot with variation failed: %v", err)
	}
	badSlot := base
	badSlot.Variation = &VariationSpec{PitchSemitones: -1}
	if err := ValidateSlotSpec(badSlot); err == nil {
		t.Fatal("expected slot with invalid variation to fail")
	}
}

func TestManifestLoudnessVerificationAndLegacyCompatibility(t *testing.T) {
	sf := SlotsFile{
		SchemaVersion: SlotsSchemaVersion,
		Slots: []SlotSpec{{
			ID: "ui_confirm", Category: CategoryUI, Key: true, Loop: false, Spatial: false,
			MaxConcurrent: 2, Priority: 8, RefDistance: 1, MaxDistance: 2, Rolloff: 0,
			Volume: 0.8, Description: "desc", Synth: "ui_confirm",
			Variation: &VariationSpec{PitchSemitones: 0.2, VolumeDB: 0.5},
		}},
	}
	manifest, files, err := BuildProceduralManifest(sf)
	if err != nil {
		t.Fatal(err)
	}
	if manifest.Slots[0].Variation == nil || manifest.Slots[0].Variation.PitchSemitones != 0.2 {
		t.Fatal("variation metadata was not propagated to manifest")
	}
	if manifest.Slots[0].Asset.Format.LoudnessMethod != LoudnessMethod {
		t.Fatal("manifest entry missing loudness method")
	}
	if manifest.Slots[0].Asset.Format.IntegratedLUFS < -26 || manifest.Slots[0].Asset.Format.IntegratedLUFS > -22 {
		t.Fatalf("manifest loudness = %.2f LUFS outside target", manifest.Slots[0].Asset.Format.IntegratedLUFS)
	}
	summary := SummarizeManifestLoudness(manifest)
	if summary.Measured != 1 || !summary.AllTargetMet || !summary.AllTruePeakMet {
		t.Fatalf("unexpected loudness summary: %+v", summary)
	}

	writeDir := func(t *testing.T, m *Manifest) string {
		t.Helper()
		dir := t.TempDir()
		for name, data := range files {
			if err := os.WriteFile(filepath.Join(dir, name), data, 0o644); err != nil {
				t.Fatal(err)
			}
		}
		data, err := MarshalIndented(m)
		if err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(dir, "manifest.json"), data, 0o644); err != nil {
			t.Fatal(err)
		}
		return dir
	}

	// Legacy manifest without loudness fields or variation remains valid.
	legacy := *manifest
	legacy.Slots = append([]SlotEntry(nil), manifest.Slots...)
	legacy.Slots[0].Asset.Format.LoudnessMethod = ""
	legacy.Slots[0].Asset.Format.IntegratedLUFS = 0
	legacy.Slots[0].Asset.Format.TruePeakDB = 0
	legacy.Slots[0].Variation = nil
	if err := VerifyAudioDir(writeDir(t, &legacy)); err != nil {
		t.Fatalf("legacy manifest without loudness/variation should verify: %v", err)
	}

	// Loudness metadata mismatch is rejected.
	mismatch := *manifest
	mismatch.Slots = append([]SlotEntry(nil), manifest.Slots...)
	mismatch.Slots[0].Asset.Format.IntegratedLUFS += 1
	err = VerifyAudioDir(writeDir(t, &mismatch))
	if err == nil || !strings.Contains(err.Error(), "integrated loudness") {
		t.Fatalf("expected loudness mismatch error, got %v", err)
	}

	// Variation metadata drift between slots.json and manifest is rejected.
	dir := writeDir(t, manifest)
	slotsBytes, err := MarshalIndented(&sf)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "slots.json"), slotsBytes, 0o644); err != nil {
		t.Fatal(err)
	}
	if err := VerifyAudioDir(dir); err != nil {
		t.Fatalf("matching slots.json should verify: %v", err)
	}
	drifted := sf
	drifted.Slots[0].Variation = &VariationSpec{PitchSemitones: 0.3, VolumeDB: 0.5}
	driftedBytes, _ := MarshalIndented(&drifted)
	if err := os.WriteFile(filepath.Join(dir, "slots.json"), driftedBytes, 0o644); err != nil {
		t.Fatal(err)
	}
	err = VerifyAudioDir(dir)
	if err == nil || !strings.Contains(err.Error(), "stale") {
		t.Fatalf("expected stale variation sync error, got %v", err)
	}

	// Direct true-peak ceiling check on a loud clip.
	loud := testSineClip(22050, 0.2, 440, 0.9)
	loudBytes, err := EncodeWAV(loud)
	if err != nil {
		t.Fatal(err)
	}
	src := Source{Type: SourceProcedural, Origin: "project-generated", Description: "test", License: "CC0-1.0"}
	ref, err := NewAssetRef(loud, loudBytes, "loud.wav", src, []ProcessingStep{{Step: "test", Summary: "test"}})
	if err != nil {
		t.Fatal(err)
	}
	err = VerifyAssetBytes(ref, loudBytes)
	if err == nil || !strings.Contains(err.Error(), "true peak") {
		t.Fatalf("expected true-peak ceiling error, got %v", err)
	}

	// Procedural loudness outside -24±2 LUFS is rejected.
	quiet := testSineClip(22050, 0.5, 440, 0.05)
	quietBytes, _ := EncodeWAV(quiet)
	qref, err := NewAssetRef(quiet, quietBytes, "quiet.wav", src, []ProcessingStep{{Step: "test", Summary: "test"}})
	if err != nil {
		t.Fatal(err)
	}
	err = VerifyAssetBytes(qref, quietBytes)
	if err == nil || !strings.Contains(err.Error(), "outside") {
		t.Fatalf("expected procedural loudness target error, got %v", err)
	}
}

func TestProceduralSynthesisLoudnessAndVariants(t *testing.T) {
	slotsPath := repoPath("shared", "audio", "slots.json")
	data, err := os.ReadFile(slotsPath)
	if err != nil {
		t.Fatal(err)
	}
	var sf SlotsFile
	if err := json.Unmarshal(data, &sf); err != nil {
		t.Fatal(err)
	}
	manifest, _, err := BuildProceduralManifest(sf)
	if err != nil {
		t.Fatal(err)
	}
	variations := 0
	for _, entry := range manifest.Slots {
		f := entry.Asset.Format
		if f.LoudnessMethod != LoudnessMethod {
			t.Errorf("slot %s missing loudness method", entry.ID)
		}
		if f.TruePeakDB > MaxTruePeakDBTP+1e-6 {
			t.Errorf("slot %s true peak %.2f dBTP exceeds %.1f", entry.ID, f.TruePeakDB, MaxTruePeakDBTP)
		}
		if f.IntegratedLUFS < LoudnessTargetLUFS-LoudnessToleranceLU || f.IntegratedLUFS > LoudnessTargetLUFS+LoudnessToleranceLU {
			t.Errorf("slot %s integrated loudness %.2f LUFS outside target", entry.ID, f.IntegratedLUFS)
		}
		if entry.Variation != nil {
			variations++
			if entry.Loop {
				t.Errorf("loop slot %s should not request playback variation", entry.ID)
			}
			if err := ValidateVariation(*entry.Variation); err != nil {
				t.Errorf("slot %s invalid variation: %v", entry.ID, err)
			}
		}
		// Processing must record synthesis, loudness normalization and encoding.
		steps := map[string]bool{}
		for _, p := range entry.Asset.Processing {
			steps[p.Step] = true
		}
		for _, want := range []string{"procedural_dsp_synthesis", "loudness_normalize_lufs", "encode_pcm16_wav"} {
			if !steps[want] {
				t.Errorf("slot %s missing processing step %s", entry.ID, want)
			}
		}
	}
	if variations < 30 {
		t.Fatalf("expected repeated one-shot slots to declare variation metadata, got %d", variations)
	}
}
