package modelimport

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

const (
	// SourceLocalGameUnpack marks an offline conversion from local game files.
	SourceLocalGameUnpack = "local_game_unpack"
	// SourceSyntheticFixture marks a synthetic test fixture.
	SourceSyntheticFixture = "synthetic_fixture"
	// SourceProjectGenerated marks a deterministic project-owned generator
	// output (no original game assets were involved).
	SourceProjectGenerated = "project_generated"
)

const riskNotice = "Transforms reduce similarity but do not guarantee non-infringement; raw game assets are never committed or distributed. Legal review is required before public release or commercialization."

var validSourceKinds = map[string]bool{
	SourceLocalGameUnpack:  true,
	SourceSyntheticFixture: true,
	SourceProjectGenerated: true,
}

// ForbiddenRawExtensions are unpacked game/binary media formats that must never
// be committed under shared/models or model tool fixtures.
var ForbiddenRawExtensions = map[string]bool{
	".glb":    true,
	".gltf":   true,
	".fbx":    true,
	".obj":    true,
	".blend":  true,
	".uasset": true,
	".umap":   true,
	".upk":    true,
	".pak":    true,
	".ucas":   true,
	".utoc":   true,
	".dds":    true,
	".png":    true,
	".jpg":    true,
	".jpeg":   true,
	".tga":    true,
	".bmp":    true,
	".psd":    true,
	".wav":    true,
	".mp3":    true,
	".ogg":    true,
	".flac":   true,
	".bin":    true,
	".zip":    true,
	".7z":     true,
	".rar":    true,
}

// SHA256Hex returns the lowercase hex SHA-256 digest of b.
func SHA256Hex(b []byte) string {
	sum := sha256.Sum256(b)
	return hex.EncodeToString(sum[:])
}

// BuildManifest creates a manifest for a shaped model and its serialized bytes.
func BuildManifest(source Source, model *Model, changes []Change, modelFile string, modelBytes []byte) (*Manifest, error) {
	if model == nil {
		return nil, fmt.Errorf("model is nil")
	}
	if len(modelBytes) == 0 {
		return nil, fmt.Errorf("model bytes are empty")
	}
	vertices, triangles := ModelStats(model)
	m := &Manifest{
		SchemaVersion: ManifestSchemaVersion,
		Source:        source,
		Model: ModelRef{
			Name:          model.Name,
			Type:          model.Type,
			File:          filepath.ToSlash(modelFile),
			SHA256:        SHA256Hex(modelBytes),
			SchemaVersion: model.SchemaVersion,
			Vertices:      vertices,
			Triangles:     triangles,
			LODs:          len(model.LODs),
		},
		Changes: append([]Change(nil), changes...),
		Compliance: Compliance{
			RawGameAssetsIncluded: false,
			RiskNotice:            riskNotice,
		},
	}
	if err := ValidateManifest(m); err != nil {
		return nil, err
	}
	return m, nil
}

// ValidateManifest checks manifest metadata, source, changes and compliance.
func ValidateManifest(m *Manifest) error {
	if m == nil {
		return fmt.Errorf("manifest is nil")
	}
	if m.SchemaVersion != ManifestSchemaVersion {
		return fmt.Errorf("manifest schemaVersion = %q, want %q", m.SchemaVersion, ManifestSchemaVersion)
	}
	if !validSourceKinds[m.Source.Kind] {
		return fmt.Errorf("manifest source.kind = %q is not supported", m.Source.Kind)
	}
	if strings.TrimSpace(m.Source.GameVersion) == "" {
		return fmt.Errorf("manifest source.gameVersion is required")
	}
	if m.Source.InputSHA256 != "" && !isSHA256Hex(m.Source.InputSHA256) {
		return fmt.Errorf("manifest source.inputSha256 must be 64 hex characters")
	}
	if strings.TrimSpace(m.Model.Name) == "" {
		return fmt.Errorf("manifest model.name is required")
	}
	if !validModelTypes[m.Model.Type] {
		return fmt.Errorf("manifest model.type = %q is not supported", m.Model.Type)
	}
	if m.Model.SchemaVersion != ModelSchemaVersion {
		return fmt.Errorf("manifest model.schemaVersion = %q, want %q", m.Model.SchemaVersion, ModelSchemaVersion)
	}
	if err := validateRelativeModelPath(m.Model.File); err != nil {
		return fmt.Errorf("manifest model.file: %w", err)
	}
	if !isSHA256Hex(m.Model.SHA256) {
		return fmt.Errorf("manifest model.sha256 must be 64 hex characters")
	}
	if m.Model.Vertices <= 0 || m.Model.Triangles <= 0 {
		return fmt.Errorf("manifest model vertex/triangle counts must be positive")
	}
	if len(m.Changes) == 0 {
		return fmt.Errorf("manifest must record at least one change")
	}
	for i, c := range m.Changes {
		if strings.TrimSpace(c.Rule) == "" || strings.TrimSpace(c.Summary) == "" {
			return fmt.Errorf("manifest change %d requires rule and summary", i)
		}
	}
	if m.Compliance.RawGameAssetsIncluded {
		return fmt.Errorf("manifest compliance.rawGameAssetsIncluded must be false")
	}
	return nil
}

// VerifyManifestModel checks that modelBytes match the manifest hash, schema,
// identity and counts, and that the model document itself validates.
func VerifyManifestModel(m *Manifest, modelBytes []byte) error {
	if err := ValidateManifest(m); err != nil {
		return err
	}
	if got := SHA256Hex(modelBytes); got != m.Model.SHA256 {
		return fmt.Errorf("model sha256 = %s, manifest expects %s", got, m.Model.SHA256)
	}
	var model Model
	if err := json.Unmarshal(modelBytes, &model); err != nil {
		return fmt.Errorf("decode model: %w", err)
	}
	if err := ValidateModel(&model); err != nil {
		return fmt.Errorf("validate model: %w", err)
	}
	if model.Name != m.Model.Name || model.Type != m.Model.Type {
		return fmt.Errorf("model identity %s/%s does not match manifest %s/%s", model.Name, model.Type, m.Model.Name, m.Model.Type)
	}
	vertices, triangles := ModelStats(&model)
	if vertices != m.Model.Vertices || triangles != m.Model.Triangles {
		return fmt.Errorf("model counts %d/%d do not match manifest %d/%d", vertices, triangles, m.Model.Vertices, m.Model.Triangles)
	}
	if len(model.LODs) != m.Model.LODs {
		return fmt.Errorf("model lod count %d does not match manifest %d", len(model.LODs), m.Model.LODs)
	}
	return nil
}

// CheckNoRawAssets recursively rejects unpacked/game binary media extensions.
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
		ext := strings.ToLower(filepath.Ext(d.Name()))
		if ForbiddenRawExtensions[ext] {
			rel, _ := filepath.Rel(dir, path)
			issues = append(issues, fmt.Sprintf("raw/binary asset not allowed: %s", filepath.ToSlash(rel)))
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

// VerifyModelsDir validates all manifests and referenced models under dir and
// guarantees no forbidden raw/binary game assets are present.
func VerifyModelsDir(dir string) error {
	if err := CheckNoRawAssets(dir); err != nil {
		return err
	}
	var issues []string
	referenced := map[string]bool{}
	err := filepath.WalkDir(dir, func(path string, d os.DirEntry, walkErr error) error {
		if walkErr != nil {
			return walkErr
		}
		if d.IsDir() || !strings.HasSuffix(d.Name(), ".json") {
			return nil
		}
		data, err := os.ReadFile(path)
		if err != nil {
			issues = append(issues, fmt.Sprintf("%s: read: %v", path, err))
			return nil
		}
		if strings.HasSuffix(d.Name(), ".manifest.json") {
			var m Manifest
			if err := json.Unmarshal(data, &m); err != nil {
				issues = append(issues, fmt.Sprintf("%s: decode manifest: %v", path, err))
				return nil
			}
			if err := ValidateManifest(&m); err != nil {
				issues = append(issues, fmt.Sprintf("%s: %v", path, err))
				return nil
			}
			modelPath := filepath.Join(filepath.Dir(path), filepath.FromSlash(m.Model.File))
			modelPath = filepath.Clean(modelPath)
			modelBytes, err := os.ReadFile(modelPath)
			if err != nil {
				issues = append(issues, fmt.Sprintf("%s: read model %s: %v", path, m.Model.File, err))
				return nil
			}
			if err := VerifyManifestModel(&m, modelBytes); err != nil {
				issues = append(issues, fmt.Sprintf("%s: %v", path, err))
				return nil
			}
			referenced[modelPath] = true
			return nil
		}
		// Non-manifest JSON files: reject raw unpack docs, and ensure any model
		// document is referenced by a manifest.
		var probe struct {
			SchemaVersion string `json:"schemaVersion"`
		}
		if err := json.Unmarshal(data, &probe); err != nil {
			return nil // README-external JSON schema etc. may not be plain documents
		}
		if probe.SchemaVersion == RawSchemaVersion {
			issues = append(issues, fmt.Sprintf("%s: raw unpacked documents must not be stored in models directory", path))
		}
		return nil
	})
	if err != nil {
		return err
	}
	// Second pass: every model document must be referenced by a manifest.
	_ = filepath.WalkDir(dir, func(path string, d os.DirEntry, walkErr error) error {
		if walkErr != nil || d.IsDir() || !strings.HasSuffix(d.Name(), ".json") || strings.HasSuffix(d.Name(), ".manifest.json") {
			return nil
		}
		data, err := os.ReadFile(path)
		if err != nil {
			return nil
		}
		var probe struct {
			SchemaVersion string `json:"schemaVersion"`
		}
		if json.Unmarshal(data, &probe) == nil && probe.SchemaVersion == ModelSchemaVersion {
			if !referenced[filepath.Clean(path)] {
				rel, _ := filepath.Rel(dir, path)
				issues = append(issues, fmt.Sprintf("%s: model document has no manifest", filepath.ToSlash(rel)))
			}
		}
		return nil
	})
	if len(issues) > 0 {
		sort.Strings(issues)
		return fmt.Errorf("model directory verification failed for %s:\n- %s", dir, strings.Join(issues, "\n- "))
	}
	return nil
}

func validateRelativeModelPath(p string) error {
	if strings.TrimSpace(p) == "" {
		return fmt.Errorf("path is required")
	}
	if strings.HasPrefix(p, "/") || strings.HasPrefix(p, "\\") {
		return fmt.Errorf("path %q must be relative", p)
	}
	if !strings.HasSuffix(strings.ToLower(p), ".json") || strings.HasSuffix(strings.ToLower(p), ".manifest.json") {
		return fmt.Errorf("path %q must be a model .json file", p)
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

func isSHA256Hex(s string) bool {
	if len(s) != 64 {
		return false
	}
	_, err := hex.DecodeString(s)
	return err == nil
}
