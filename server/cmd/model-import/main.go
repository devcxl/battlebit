// Command model-import is the offline model pipeline CLI:
// validate / import / shape / verify.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/devcxl/battlebit/server/internal/modelimport"
)

func main() {
	if len(os.Args) < 2 {
		usage()
		os.Exit(2)
	}
	var err error
	switch os.Args[1] {
	case "validate":
		err = runValidate(os.Args[2:])
	case "import":
		err = runImport(os.Args[2:])
	case "shape":
		err = runShape(os.Args[2:])
	case "verify":
		err = runVerify(os.Args[2:])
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
	fmt.Fprintln(os.Stderr, `usage: model-import <command> [flags]

commands:
  validate  -model <model.json> [-manifest <manifest.json>]
  import    -in <raw.json> -out <model.json> [-manifest <manifest.json>] [-config <shape.json>]
            [-source-kind <kind>] [-game-version <version>]
  shape     -in <model.json> -out <model.json> -config <shape.json> [-manifest <manifest.json>]
            -game-version <version> [-source-kind <kind>] [-input-sha256 <hex>]
  verify    [-dir <shared/models>]`)
}

func runValidate(args []string) error {
	fs := flag.NewFlagSet("validate", flag.ContinueOnError)
	modelPath := fs.String("model", "", "model JSON path")
	manifestPath := fs.String("manifest", "", "manifest JSON path")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *manifestPath == "" && *modelPath == "" {
		return fmt.Errorf("validate requires -model and/or -manifest")
	}
	if *manifestPath != "" {
		m, err := readManifest(*manifestPath)
		if err != nil {
			return err
		}
		if *modelPath == "" {
			*modelPath = filepath.Join(filepath.Dir(*manifestPath), filepath.FromSlash(m.Model.File))
		}
		modelBytes, err := os.ReadFile(*modelPath)
		if err != nil {
			return err
		}
		if err := modelimport.VerifyManifestModel(m, modelBytes); err != nil {
			return err
		}
		fmt.Printf("ok: %s matches manifest %s\n", *modelPath, *manifestPath)
		return nil
	}
	modelBytes, err := os.ReadFile(*modelPath)
	if err != nil {
		return err
	}
	var model modelimport.Model
	if err := json.Unmarshal(modelBytes, &model); err != nil {
		return fmt.Errorf("decode model: %w", err)
	}
	if err := modelimport.ValidateModel(&model); err != nil {
		return err
	}
	vertices, triangles := modelimport.ModelStats(&model)
	fmt.Printf("ok: %s (%d vertices, %d triangles)\n", *modelPath, vertices, triangles)
	return nil
}

func runImport(args []string) error {
	fs := flag.NewFlagSet("import", flag.ContinueOnError)
	inPath := fs.String("in", "", "raw unpacked JSON input")
	outPath := fs.String("out", "", "shaped model JSON output")
	manifestPath := fs.String("manifest", "", "manifest JSON output")
	configPath := fs.String("config", "", "shape config JSON (optional)")
	sourceKind := fs.String("source-kind", "", "override source kind")
	gameVersion := fs.String("game-version", "", "override game version")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *inPath == "" || *outPath == "" {
		return fmt.Errorf("import requires -in and -out")
	}
	if *manifestPath == "" {
		*manifestPath = strings.TrimSuffix(*outPath, ".json") + ".manifest.json"
	}
	rawBytes, err := os.ReadFile(*inPath)
	if err != nil {
		return err
	}
	var raw modelimport.RawModel
	if err := json.Unmarshal(rawBytes, &raw); err != nil {
		return fmt.Errorf("decode raw input: %w", err)
	}
	cfg, err := loadShapeConfig(*configPath)
	if err != nil {
		return err
	}
	model, changes, err := modelimport.ImportAndShape(raw, cfg)
	if err != nil {
		return err
	}
	modelBytes, err := modelimport.MarshalIndented(model)
	if err != nil {
		return err
	}
	if err := writeFile(*outPath, modelBytes); err != nil {
		return err
	}
	source := modelimport.Source{
		Kind:        raw.SourceKind,
		GameVersion: raw.GameVersion,
		InputName:   filepath.Base(*inPath),
		InputSHA256: modelimport.SHA256Hex(rawBytes),
	}
	if *sourceKind != "" {
		source.Kind = *sourceKind
	}
	if *gameVersion != "" {
		source.GameVersion = *gameVersion
	}
	rel, err := relativeModelPath(*manifestPath, *outPath)
	if err != nil {
		return err
	}
	manifest, err := modelimport.BuildManifest(source, model, changes, rel, modelBytes)
	if err != nil {
		return err
	}
	if err := writeJSON(*manifestPath, manifest); err != nil {
		return err
	}
	fmt.Printf("imported %s -> %s (%d changes, manifest %s)\n", *inPath, *outPath, len(changes), *manifestPath)
	return nil
}

func runShape(args []string) error {
	fs := flag.NewFlagSet("shape", flag.ContinueOnError)
	inPath := fs.String("in", "", "input model JSON")
	outPath := fs.String("out", "", "shaped model JSON output")
	manifestPath := fs.String("manifest", "", "manifest JSON output")
	configPath := fs.String("config", "", "shape config JSON")
	sourceKind := fs.String("source-kind", modelimport.SourceLocalGameUnpack, "source kind")
	gameVersion := fs.String("game-version", "", "source game version")
	inputSHA := fs.String("input-sha256", "", "optional input sha256")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *inPath == "" || *outPath == "" || *configPath == "" {
		return fmt.Errorf("shape requires -in, -out and -config")
	}
	if *gameVersion == "" {
		return fmt.Errorf("shape requires -game-version")
	}
	if *manifestPath == "" {
		*manifestPath = strings.TrimSuffix(*outPath, ".json") + ".manifest.json"
	}
	inBytes, err := os.ReadFile(*inPath)
	if err != nil {
		return err
	}
	var model modelimport.Model
	if err := json.Unmarshal(inBytes, &model); err != nil {
		return fmt.Errorf("decode model: %w", err)
	}
	if err := modelimport.ValidateModel(&model); err != nil {
		return fmt.Errorf("input model invalid: %w", err)
	}
	cfg, err := loadShapeConfig(*configPath)
	if err != nil {
		return err
	}
	changes, err := modelimport.ApplyShape(&model, cfg)
	if err != nil {
		return err
	}
	if len(changes) == 0 {
		return fmt.Errorf("shape config produced no changes")
	}
	modelBytes, err := modelimport.MarshalIndented(&model)
	if err != nil {
		return err
	}
	if err := writeFile(*outPath, modelBytes); err != nil {
		return err
	}
	if *inputSHA == "" {
		*inputSHA = modelimport.SHA256Hex(inBytes)
	}
	source := modelimport.Source{
		Kind:        *sourceKind,
		GameVersion: *gameVersion,
		InputName:   filepath.Base(*inPath),
		InputSHA256: *inputSHA,
	}
	rel, err := relativeModelPath(*manifestPath, *outPath)
	if err != nil {
		return err
	}
	manifest, err := modelimport.BuildManifest(source, &model, changes, rel, modelBytes)
	if err != nil {
		return err
	}
	if err := writeJSON(*manifestPath, manifest); err != nil {
		return err
	}
	fmt.Printf("shaped %s -> %s (%d changes, manifest %s)\n", *inPath, *outPath, len(changes), *manifestPath)
	return nil
}

func runVerify(args []string) error {
	fs := flag.NewFlagSet("verify", flag.ContinueOnError)
	dir := fs.String("dir", "shared/models", "models directory to verify")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if fs.NArg() > 0 {
		*dir = fs.Arg(0)
	}
	if err := modelimport.VerifyModelsDir(*dir); err != nil {
		return err
	}
	fmt.Printf("ok: %s verified (no raw game assets, manifests consistent)\n", *dir)
	return nil
}

func loadShapeConfig(path string) (modelimport.ShapeConfig, error) {
	var cfg modelimport.ShapeConfig
	if path == "" {
		return cfg, nil
	}
	b, err := os.ReadFile(path)
	if err != nil {
		return cfg, err
	}
	if err := json.Unmarshal(b, &cfg); err != nil {
		return cfg, fmt.Errorf("decode shape config: %w", err)
	}
	if err := cfg.Validate(); err != nil {
		return cfg, err
	}
	return cfg, nil
}

func readManifest(path string) (*modelimport.Manifest, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, err
	}
	var m modelimport.Manifest
	if err := json.Unmarshal(b, &m); err != nil {
		return nil, fmt.Errorf("decode manifest: %w", err)
	}
	if err := modelimport.ValidateManifest(&m); err != nil {
		return nil, err
	}
	return &m, nil
}

func relativeModelPath(manifestPath, modelPath string) (string, error) {
	rel, err := filepath.Rel(filepath.Dir(manifestPath), modelPath)
	if err != nil {
		return "", err
	}
	rel = filepath.ToSlash(rel)
	if strings.HasPrefix(rel, "../") || rel == ".." || strings.HasPrefix(rel, "/") {
		return "", fmt.Errorf("model %s must be inside manifest directory %s", modelPath, filepath.Dir(manifestPath))
	}
	return rel, nil
}

func writeFile(path string, data []byte) error {
	if dir := filepath.Dir(path); dir != "." {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			return err
		}
	}
	return os.WriteFile(path, data, 0o644)
}

func writeJSON(path string, v any) error {
	b, err := modelimport.MarshalIndented(v)
	if err != nil {
		return err
	}
	return writeFile(path, b)
}
