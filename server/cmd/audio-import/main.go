// Command audio-import is the offline audio asset pipeline CLI:
// fixture / convert / synthesize / verify / inspect.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/devcxl/battlebit/server/internal/audioimport"
)

func main() {
	if len(os.Args) < 2 {
		usage()
		os.Exit(2)
	}
	var err error
	switch os.Args[1] {
	case "fixture":
		err = runFixture(os.Args[2:])
	case "convert":
		err = runConvert(os.Args[2:])
	case "synthesize":
		err = runSynthesize(os.Args[2:])
	case "verify":
		err = runVerify(os.Args[2:])
	case "inspect":
		err = runInspect(os.Args[2:])
	default:
		usage()
		os.Exit(2)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "error:", err)
		os.Exit(1)
	}
}

func usage() {
	fmt.Fprintln(os.Stderr, `usage: audio-import <command> [flags]

commands:
  fixture     -spec <fixture.spec.json> -out <raw-fixture.wav> [-temp]
              materialize a synthetic raw WAV fixture (use /tmp, never commit)
  convert     -in <raw.wav> -out <out.wav> [-config <process.json>] [-manifest <manifest.json>]
              -source-kind <cc0|converted-original> -license <spdx> [-slot <id>] [-slots <slots.json>]
              [-source-url <url>] [-author <name>] [-game-version <version>] [-description <text>]
  synthesize  -dir <shared/audio> [-slots <slots.json>]
              regenerate project-generated procedural WAVs + manifest.json
  verify      [-dir <shared/audio>] [-tools <tools/audio-import>]
  inspect     -in <file.wav>`)
}

func runFixture(args []string) error {
	fs := flag.NewFlagSet("fixture", flag.ContinueOnError)
	specPath := fs.String("spec", "", "synthetic fixture spec JSON")
	outPath := fs.String("out", "", "raw WAV output path (temp dir recommended)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *specPath == "" || *outPath == "" {
		return fmt.Errorf("fixture requires -spec and -out")
	}
	data, err := os.ReadFile(*specPath)
	if err != nil {
		return err
	}
	var spec audioimport.FixtureSpec
	if err := json.Unmarshal(data, &spec); err != nil {
		return fmt.Errorf("decode fixture spec: %w", err)
	}
	clip, err := audioimport.SynthesizeFixture(spec)
	if err != nil {
		return err
	}
	wavBytes, err := audioimport.EncodeWAV(clip)
	if err != nil {
		return err
	}
	if err := writeFile(*outPath, wavBytes); err != nil {
		return err
	}
	fmt.Printf("fixture: wrote %s (%s)\n", *outPath, audioimport.DescribeFixture(spec))
	return nil
}

func runConvert(args []string) error {
	fs := flag.NewFlagSet("convert", flag.ContinueOnError)
	inPath := fs.String("in", "", "input raw WAV (kept outside the repo)")
	outPath := fs.String("out", "", "processed WAV output")
	configPath := fs.String("config", "", "conversion process config JSON")
	manifestPath := fs.String("manifest", "", "manifest JSON output (default <out>.manifest.json; existing manifest is updated)")
	slotsPath := fs.String("slots", "", "optional slots.json for slot metadata lookup")
	slotID := fs.String("slot", "", "slot id (default output file basename)")
	sourceKind := fs.String("source-kind", audioimport.SourceConvertedOriginal, "source type: cc0 or converted-original")
	license := fs.String("license", "", "source license (default CC0-1.0 for cc0)")
	sourceURL := fs.String("source-url", "", "source URL for CC0 assets")
	author := fs.String("author", "", "author/creator for CC0 assets")
	gameVersion := fs.String("game-version", "", "source game version for converted-original")
	description := fs.String("description", "", "source description")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *inPath == "" || *outPath == "" {
		return fmt.Errorf("convert requires -in and -out")
	}
	if *slotID == "" {
		base := filepath.Base(*outPath)
		*slotID = strings.TrimSuffix(base, filepath.Ext(base))
	}
	if *manifestPath == "" {
		*manifestPath = strings.TrimSuffix(*outPath, filepath.Ext(*outPath)) + ".manifest.json"
	}
	inBytes, err := os.ReadFile(*inPath)
	if err != nil {
		return err
	}
	clip, info, err := audioimport.DecodeWAV(inBytes)
	if err != nil {
		return fmt.Errorf("decode input wav: %w", err)
	}
	_ = info
	cfg, err := loadProcessConfig(*configPath)
	if err != nil {
		return err
	}
	processed, err := audioimport.ApplyProcess(clip, cfg)
	if err != nil {
		return err
	}
	steps := append([]audioimport.ProcessingStep{{
		Step:    "import_source",
		Summary: fmt.Sprintf("decoded %s (%dHz, %.3fs, peak %.4f); original input kept outside repository", filepath.Base(*inPath), clip.SampleRate, clip.DurationSeconds(), clip.Peak()),
	}}, processed.Steps...)
	wavBytes, err := audioimport.EncodeWAV(processed.Clip)
	if err != nil {
		return err
	}
	steps = append(steps, audioimport.ProcessingStep{
		Step:    "encode_pcm16_wav",
		Summary: fmt.Sprintf("re-encoded to 16-bit PCM mono WAV %dHz", processed.Clip.SampleRate),
	})
	if err := writeFile(*outPath, wavBytes); err != nil {
		return err
	}

	spec, err := resolveSlotSpec(*slotID, *slotsPath, *outPath)
	if err != nil {
		return err
	}
	src, err := buildSource(*sourceKind, *license, *sourceURL, *author, *gameVersion, *description, filepath.Base(*inPath), audioimport.SHA256Hex(inBytes))
	if err != nil {
		return err
	}
	rel, err := relativeAssetPath(*manifestPath, *outPath)
	if err != nil {
		return err
	}
	ref, err := audioimport.NewAssetRef(processed.Clip, wavBytes, rel, src, steps)
	if err != nil {
		return err
	}
	entry := audioimport.SlotEntry{SlotSpec: spec, Asset: ref}
	if err := upsertManifest(*manifestPath, entry); err != nil {
		return err
	}
	fmt.Printf("converted %s -> %s (slot %s, %d processing steps, manifest %s)\n", *inPath, *outPath, spec.ID, len(steps), *manifestPath)
	return nil
}

func runSynthesize(args []string) error {
	fs := flag.NewFlagSet("synthesize", flag.ContinueOnError)
	dir := fs.String("dir", "shared/audio", "audio directory")
	slotsPath := fs.String("slots", "", "slots.json path (default <dir>/slots.json)")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *slotsPath == "" {
		*slotsPath = filepath.Join(*dir, "slots.json")
	}
	slotsBytes, err := os.ReadFile(*slotsPath)
	if err != nil {
		return err
	}
	var sf audioimport.SlotsFile
	if err := json.Unmarshal(slotsBytes, &sf); err != nil {
		return fmt.Errorf("decode slots file: %w", err)
	}
	manifest, files, err := audioimport.BuildProceduralManifest(sf)
	if err != nil {
		return err
	}
	for name, data := range files {
		if err := writeFile(filepath.Join(*dir, filepath.FromSlash(name)), data); err != nil {
			return err
		}
	}
	manifestBytes, err := audioimport.MarshalIndented(manifest)
	if err != nil {
		return err
	}
	if err := writeFile(filepath.Join(*dir, "manifest.json"), manifestBytes); err != nil {
		return err
	}
	fmt.Printf("synthesized %d slots into %s (manifest.json)\n", len(files), *dir)
	return nil
}

func runVerify(args []string) error {
	fs := flag.NewFlagSet("verify", flag.ContinueOnError)
	dir := fs.String("dir", "shared/audio", "audio directory to verify")
	toolsDir := fs.String("tools", "", "optional tools/audio-import directory to check for raw audio files")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if fs.NArg() > 0 {
		*dir = fs.Arg(0)
	}
	if err := audioimport.VerifyAudioDir(*dir); err != nil {
		return err
	}
	if summary, err := summarizeLoudnessDir(*dir); err == nil && summary.Measured > 0 {
		status := "compliant"
		if !summary.AllTruePeakMet || !summary.AllTargetMet {
			status = "non-compliant"
		}
		fmt.Printf("loudness: %d assets measured, integrated %.2f..%.2f LUFS (target %.0f±%.0f LUFS), max true peak %.2f dBTP (ceiling %.1f dBTP) [%s]\n",
			summary.Measured, summary.MinLUFS, summary.MaxLUFS, audioimport.LoudnessTargetLUFS, audioimport.LoudnessToleranceLU,
			summary.MaxTruePeakDB, audioimport.MaxTruePeakDBTP, status)
	}
	fmt.Printf("ok: %s verified (slots, sources, hashes, loudness, no raw game audio)\n", *dir)
	if *toolsDir != "" {
		if err := audioimport.CheckNoRawAssets(*toolsDir); err != nil {
			return err
		}
		fmt.Printf("ok: %s verified (no raw audio fixtures committed)\n", *toolsDir)
	}
	return nil
}

func runInspect(args []string) error {
	fs := flag.NewFlagSet("inspect", flag.ContinueOnError)
	inPath := fs.String("in", "", "audio WAV path")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *inPath == "" {
		return fmt.Errorf("inspect requires -in")
	}
	data, err := os.ReadFile(*inPath)
	if err != nil {
		return err
	}
	clip, info, err := audioimport.DecodeWAV(data)
	if err != nil {
		return err
	}
	report := audioimport.MeasureLoudness(clip)
	fmt.Printf("%s: %dHz %dch %d-bit %d frames -> %.4fs peak=%.4f rms=%.4f\n",
		*inPath, info.SampleRate, info.Channels, info.BitsPerSample, info.FrameCount,
		clip.DurationSeconds(), clip.Peak(), clip.RMS())
	compliance := "compliant"
	if !report.CompliantWithTarget() {
		compliance = "non-compliant"
	}
	fmt.Printf("  loudness: integrated=%.2f LUFS truePeak=%.2f dBTP shortClip=%v method=%s [%s: target %.0f±%.0f LUFS, truePeak <= %.1f dBTP]\n",
		report.IntegratedLUFS, report.TruePeakDB, report.ShortClip, report.Method,
		compliance, audioimport.LoudnessTargetLUFS, audioimport.LoudnessToleranceLU, audioimport.MaxTruePeakDBTP)
	return nil
}

func summarizeLoudnessDir(dir string) (audioimport.LoudnessSummary, error) {
	data, err := os.ReadFile(filepath.Join(dir, "manifest.json"))
	if err != nil {
		return audioimport.LoudnessSummary{}, err
	}
	var m audioimport.Manifest
	if err := json.Unmarshal(data, &m); err != nil {
		return audioimport.LoudnessSummary{}, err
	}
	return audioimport.SummarizeManifestLoudness(&m), nil
}

func loadProcessConfig(path string) (audioimport.ProcessConfig, error) {
	var cfg audioimport.ProcessConfig
	if path == "" {
		return cfg, nil
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return cfg, err
	}
	if err := json.Unmarshal(b, &cfg); err != nil {
		return cfg, fmt.Errorf("decode process config: %w", err)
	}
	if err := cfg.Validate(); err != nil {
		return cfg, err
	}
	return cfg, nil
}

func resolveSlotSpec(id, slotsPath, outPath string) (audioimport.SlotSpec, error) {
	if slotsPath != "" {
		b, err := os.ReadFile(slotsPath)
		if err != nil {
			return audioimport.SlotSpec{}, err
		}
		var sf audioimport.SlotsFile
		if err := json.Unmarshal(b, &sf); err != nil {
			return audioimport.SlotSpec{}, err
		}
		if err := audioimport.ValidateSlotsFile(&sf); err != nil {
			return audioimport.SlotSpec{}, err
		}
		for _, s := range sf.Slots {
			if s.ID == id {
				return s, nil
			}
		}
		return audioimport.SlotSpec{}, fmt.Errorf("slot %q not found in %s", id, slotsPath)
	}
	base := filepath.Base(outPath)
	_ = base
	return audioimport.SlotSpec{
		ID:            id,
		Category:      audioimport.CategoryCombat,
		Key:           false,
		Loop:          false,
		Spatial:       true,
		MaxConcurrent: 4,
		Priority:      5,
		RefDistance:   4,
		MaxDistance:   100,
		Rolloff:       1,
		Volume:        0.8,
		Description:   "Converted/imported audio slot.",
	}, nil
}

func buildSource(kind, license, sourceURL, author, gameVersion, description, inputName, inputSHA string) (audioimport.Source, error) {
	switch kind {
	case audioimport.SourceCC0, audioimport.SourceConvertedOriginal:
	default:
		return audioimport.Source{}, fmt.Errorf("source-kind %q must be cc0 or converted-original", kind)
	}
	if license == "" {
		if kind == audioimport.SourceCC0 {
			license = "CC0-1.0"
		} else {
			license = "converted-original (offline processed; legal review required)"
		}
	}
	if description == "" {
		if kind == audioimport.SourceCC0 {
			description = "CC0 audio asset registered by audio-import"
		} else {
			description = "Offline converted/processed original game audio (raw source not committed)"
		}
	}
	if kind == audioimport.SourceConvertedOriginal && gameVersion == "" {
		return audioimport.Source{}, fmt.Errorf("converted-original requires -game-version")
	}
	if kind == audioimport.SourceCC0 && sourceURL == "" {
		return audioimport.Source{}, fmt.Errorf("cc0 requires -source-url")
	}
	if kind == audioimport.SourceCC0 && author == "" {
		author = "unknown"
	}
	src := audioimport.Source{
		Type:        kind,
		Description: description,
		Author:      author,
		License:     license,
		LicenseURL:  "https://creativecommons.org/publicdomain/zero/1.0/",
		SourceURL:   sourceURL,
		GameVersion: gameVersion,
		InputSHA256: inputSHA,
		InputName:   inputName,
	}
	if kind == audioimport.SourceConvertedOriginal {
		src.LicenseURL = ""
	}
	return src, nil
}

func upsertManifest(path string, entry audioimport.SlotEntry) error {
	var m audioimport.Manifest
	if data, err := os.ReadFile(path); err == nil {
		if err := json.Unmarshal(data, &m); err != nil {
			return fmt.Errorf("decode existing manifest: %w", err)
		}
	} else if !os.IsNotExist(err) {
		return err
	} else {
		m = audioimport.Manifest{
			SchemaVersion: audioimport.ManifestSchemaVersion,
			Compliance: audioimport.Compliance{
				RawGameAssetsIncluded: false,
				RawAudioPolicy:        "Only project-owned audio assets and manifests are committed under shared/audio; raw/unpacked game audio, game packages and extraction tools are never stored here (ADR-9).",
				RiskNotice:            "Converted-original audio reduces similarity but does not guarantee non-infringement; raw game audio and extraction tools are never committed or distributed. Legal review is required before public release or commercialization (ADR-9).",
			},
		}
	}
	replaced := false
	for i := range m.Slots {
		if m.Slots[i].ID == entry.ID {
			m.Slots[i] = entry
			replaced = true
			break
		}
	}
	if !replaced {
		m.Slots = append(m.Slots, entry)
	}
	if m.SchemaVersion == "" {
		m.SchemaVersion = audioimport.ManifestSchemaVersion
	}
	if err := audioimport.ValidateManifest(&m); err != nil {
		return err
	}
	data, err := audioimport.MarshalIndented(&m)
	if err != nil {
		return err
	}
	return writeFile(path, data)
}

func relativeAssetPath(manifestPath, assetPath string) (string, error) {
	rel, err := filepath.Rel(filepath.Dir(manifestPath), assetPath)
	if err != nil {
		return "", err
	}
	rel = filepath.ToSlash(rel)
	if strings.HasPrefix(rel, "../") || rel == ".." || strings.HasPrefix(rel, "/") {
		return "", fmt.Errorf("asset %s must be inside manifest directory %s", assetPath, filepath.Dir(manifestPath))
	}
	return rel, nil
}

func writeFile(path string, data []byte) error {
	if dir := filepath.Dir(path); dir != "." && dir != "" {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return err
		}
	}
	return os.WriteFile(path, data, 0o644)
}
