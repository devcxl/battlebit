// Command map-tool bakes unified map sources into the server collision
// package and client render package, and verifies committed baked artifacts.
package main

import (
	"bytes"
	"flag"
	"fmt"
	"os"
	"path/filepath"

	"github.com/devcxl/battlebit/server/internal/mapbake"
)

func main() {
	if len(os.Args) < 2 {
		usage()
		os.Exit(2)
	}
	var err error
	switch os.Args[1] {
	case "bake":
		err = runBake(os.Args[2:])
	case "verify":
		err = runVerify(os.Args[2:])
	case "hashes":
		err = runHashes(os.Args[2:])
	case "-h", "--help", "help":
		usage()
		return
	default:
		fmt.Fprintf(os.Stderr, "unknown command %q\n", os.Args[1])
		usage()
		os.Exit(2)
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "map-tool:", err)
		os.Exit(1)
	}
}

func usage() {
	fmt.Fprintln(os.Stderr, `usage:
  map-tool bake   --source <shared/maps/<map>/source.json> [--out <dir>]
  map-tool verify --source <shared/maps/<map>/source.json> [--out <dir>]
  map-tool hashes --source <shared/maps/<map>/source.json>`)
}

func parseSourceOut(args []string) (source, out string, err error) {
	fs := flag.NewFlagSet("map-tool", flag.ContinueOnError)
	fs.StringVar(&source, "source", "", "path to source.json")
	fs.StringVar(&out, "out", "", "output directory (default: <source dir>/baked)")
	if err = fs.Parse(args); err != nil {
		return "", "", err
	}
	if source == "" {
		return "", "", fmt.Errorf("--source is required")
	}
	if out == "" {
		out = filepath.Join(filepath.Dir(source), "baked")
	}
	return source, out, nil
}

func bakeFromSource(sourcePath string) (*mapbake.LoadedSource, *mapbake.BakeResult, error) {
	ls, err := mapbake.LoadSourceFile(sourcePath)
	if err != nil {
		return nil, nil, err
	}
	res, err := mapbake.Bake(ls)
	if err != nil {
		return nil, nil, err
	}
	return ls, res, nil
}

func runBake(args []string) error {
	source, out, err := parseSourceOut(args)
	if err != nil {
		return err
	}
	_, res, err := bakeFromSource(source)
	if err != nil {
		return err
	}
	if err := os.MkdirAll(out, 0o755); err != nil {
		return err
	}
	collisionPath := filepath.Join(out, "collision.json")
	renderPath := filepath.Join(out, "render.json")
	if err := os.WriteFile(collisionPath, res.CollisionBytes, 0o644); err != nil {
		return err
	}
	if err := os.WriteFile(renderPath, res.RenderBytes, 0o644); err != nil {
		return err
	}
	fmt.Printf("sourceHash %s\ncollision %s contentHash %s render %s contentHash %s\n",
		res.SourceHash, collisionPath, res.Collision.ContentHash, renderPath, res.Render.ContentHash)
	return nil
}

func runVerify(args []string) error {
	source, out, err := parseSourceOut(args)
	if err != nil {
		return err
	}
	_, res, err := bakeFromSource(source)
	if err != nil {
		return err
	}
	checks := []struct {
		name string
		path string
		want []byte
	}{
		{"collision", filepath.Join(out, "collision.json"), res.CollisionBytes},
		{"render", filepath.Join(out, "render.json"), res.RenderBytes},
	}
	for _, c := range checks {
		got, err := os.ReadFile(c.path)
		if err != nil {
			return fmt.Errorf("%s artifact: %w", c.name, err)
		}
		if !bytes.Equal(got, c.want) {
			return fmt.Errorf("%s artifact %s is stale; re-run map-tool bake", c.name, c.path)
		}
	}
	fmt.Printf("verified %s\nsourceHash %s\ncollisionContentHash %s\nrenderContentHash %s\n",
		source, res.SourceHash, res.Collision.ContentHash, res.Render.ContentHash)
	return nil
}

func runHashes(args []string) error {
	source, _, err := parseSourceOut(args)
	if err != nil {
		return err
	}
	_, res, err := bakeFromSource(source)
	if err != nil {
		return err
	}
	fmt.Printf("sourceHash %s\ncollisionContentHash %s\nrenderContentHash %s\n",
		res.SourceHash, res.Collision.ContentHash, res.Render.ContentHash)
	return nil
}
