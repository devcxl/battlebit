package audioimport

import (
	"fmt"
	"path/filepath"
)

// GenerateProceduralSlot synthesizes one slot as a project-generated CC0 WAV
// asset and returns its manifest entry plus encoded bytes.
func GenerateProceduralSlot(spec SlotSpec) (SlotEntry, []byte, error) {
	if err := ValidateSlotSpec(spec); err != nil {
		return SlotEntry{}, nil, err
	}
	if spec.Synth == "" {
		return SlotEntry{}, nil, fmt.Errorf("slot %q requires a synth recipe", spec.ID)
	}
	clip, steps, err := SynthesizeSlot(spec)
	if err != nil {
		return SlotEntry{}, nil, err
	}
	wavBytes, err := EncodeWAV(clip)
	if err != nil {
		return SlotEntry{}, nil, err
	}
	src := Source{
		Type:        SourceProcedural,
		Origin:      "project-generated",
		Description: "Original DSP synthesized audio created by tools/audio-import; dedicated to the public domain under CC0-1.0. No external or game samples used.",
		Author:      "battlebit project",
		License:     "CC0-1.0",
		LicenseURL:  "https://creativecommons.org/publicdomain/zero/1.0/",
		SourceURL:   "https://creativecommons.org/publicdomain/zero/1.0/",
	}
	ref, err := NewAssetRef(clip, wavBytes, spec.ID+".wav", src, steps)
	if err != nil {
		return SlotEntry{}, nil, err
	}
	entry := SlotEntry{SlotSpec: spec, Asset: ref}
	if err := ValidateSlotSpec(entry.SlotSpec); err != nil {
		return SlotEntry{}, nil, err
	}
	if err := ValidateAssetRef(entry.Asset); err != nil {
		return SlotEntry{}, nil, err
	}
	return entry, wavBytes, nil
}

// BuildProceduralManifest builds the manifest and file map for every slot in
// the slots file using project-generated procedural synthesis.
func BuildProceduralManifest(sf SlotsFile) (*Manifest, map[string][]byte, error) {
	if err := ValidateSlotsFile(&sf); err != nil {
		return nil, nil, err
	}
	m := &Manifest{
		SchemaVersion: ManifestSchemaVersion,
		Compliance: Compliance{
			RawGameAssetsIncluded: false,
			RawAudioPolicy:        "Only project-owned audio assets and manifests are committed under shared/audio; raw/unpacked game audio, game packages and extraction tools are never stored here (ADR-9).",
			RiskNotice:            riskNotice,
		},
		Slots: make([]SlotEntry, 0, len(sf.Slots)),
	}
	files := make(map[string][]byte, len(sf.Slots))
	for _, spec := range sf.Slots {
		entry, wavBytes, err := GenerateProceduralSlot(spec)
		if err != nil {
			return nil, nil, fmt.Errorf("slot %q: %w", spec.ID, err)
		}
		files[entry.Asset.File] = wavBytes
		m.Slots = append(m.Slots, entry)
	}
	if err := ValidateManifest(m); err != nil {
		return nil, nil, err
	}
	return m, files, nil
}

// AssetFileName returns the relative file name for a slot output.
func AssetFileName(rename, slotID string) string {
	if rename != "" {
		return filepath.ToSlash(rename)
	}
	return slotID + ".wav"
}
