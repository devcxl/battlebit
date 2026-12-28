// Command model-gen deterministically generates the project-owned model set
// (5 characters, 47 weapons, 3 vehicles), runs each through the modelimport
// import/shape pipeline, writes models + manifests + registry, and verifies the
// resulting directory has no raw game assets.
package main

import (
	"bytes"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"sort"

	"github.com/devcxl/battlebit/server/internal/modelgen"
	"github.com/devcxl/battlebit/server/internal/modelimport"
)

func main() {
	dir := flag.String("dir", filepath.Join("..", "..", "shared", "models"), "shared/models directory")
	check := flag.Bool("check", false, "verify committed model set is up to date without writing")
	flag.Parse()

	files, err := modelgen.RenderAll()
	if err != nil {
		fmt.Fprintln(os.Stderr, "error:", err)
		os.Exit(1)
	}
	keys := make([]string, 0, len(files))
	for k := range files {
		keys = append(keys, k)
	}
	sort.Strings(keys)

	if *check {
		stale := 0
		for _, rel := range keys {
			path := filepath.Join(*dir, filepath.FromSlash(rel))
			existing, err := os.ReadFile(path)
			if err != nil {
				fmt.Fprintf(os.Stderr, "missing %s: %v\n", rel, err)
				stale++
				continue
			}
			if !bytes.Equal(existing, files[rel]) {
				fmt.Fprintf(os.Stderr, "stale %s (run model-gen)\n", rel)
				stale++
			}
		}
		if stale > 0 {
			os.Exit(1)
		}
		if err := modelimport.VerifyModelsDir(*dir); err != nil {
			fmt.Fprintln(os.Stderr, "error:", err)
			os.Exit(1)
		}
		fmt.Printf("ok: %d generated files up to date in %s\n", len(keys), *dir)
		return
	}

	for _, rel := range keys {
		path := filepath.Join(*dir, filepath.FromSlash(rel))
		if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
			fmt.Fprintln(os.Stderr, "error:", err)
			os.Exit(1)
		}
		if err := os.WriteFile(path, files[rel], 0o644); err != nil {
			fmt.Fprintln(os.Stderr, "error:", err)
			os.Exit(1)
		}
	}
	if err := modelimport.VerifyModelsDir(*dir); err != nil {
		fmt.Fprintln(os.Stderr, "error:", err)
		os.Exit(1)
	}
	fmt.Printf("generated %d files in %s (5 characters, %d weapons, %d vehicles + registry)\n",
		len(keys), *dir, len(modelgen.Weapons), len(modelgen.Vehicles))
}
