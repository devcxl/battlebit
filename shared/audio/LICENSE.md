# Audio Asset License

This directory contains 54 audio slots:

- **8 slots** (`ui_countdown`, `ui_announce`, `ui_capture`, `ui_score`,
  `ui_match_end`, `ui_ticket_warning`, `ui_victory`, `ui_defeat`) were generated
  deterministically by the project's own procedural DSP synthesizer
  (`server/internal/audioimport`, invoked via `server/cmd/audio-import synthesize`)
  and contain no third-party or extracted game samples.
- **46 slots** (#199 + #217) are converted or composited from OpenGameArt
  CC0-1.0 recordings (The Free Firearm Sound Library by Ben Jaszczak, Brian
  Nelson, Kevin Heras and Matthew Nanney; StarNinjas; BMacZero; HaelDB;
  hazmat-harry; qubodup; Robin Lamb; rubberduck; Thimras; NenadSimic;
  EZduzziteh; Musheran; GGBotNet; WuxiaScrub; Bashar3A; thebardofblasphemy;
  Tabasco; kurt; SpringySpringo) plus project-generated CC0-1.0 synthetic
  layers (low thump, marker ping, whoosh, soft-clip dynamics). Per-slot author,
  source URL, license, SHA-256 and processing steps are recorded in
  `manifest.json`; full source/license/raw-hash provenance is in `NOTICE.md`.
  CC0-1.0 dedicates those works to the public domain without attribution
  requirements.

To the extent possible under law, the battlebit project has waived all
copyright and related or neighboring rights to its project-generated audio
files and synthetic layers under the Creative Commons CC0 1.0 Universal Public
Domain Dedication:

- License: CC0-1.0
- URL: https://creativecommons.org/publicdomain/zero/1.0/
- Full legal text: https://creativecommons.org/publicdomain/zero/1.0/legalcode
  (a local copy is provided in `CC0-1.0.txt`)

Per-slot provenance, SHA-256 hashes and processing steps are recorded in
`manifest.json`. Raw downloaded archives/originals are never committed to this
directory (see `NOTICE.md` for offline raw hashes).

## Future third-party or converted assets

If a future slot is populated from a CC0 source, its manifest record must
include the source URL, author, CC0-1.0 license and SHA-256. If a slot uses
offline-converted original game audio (`converted-original`), the manifest must
record the game version and every processing step; raw extracted audio, game
packages and extraction tools must never be committed to this directory.
Converted-original audio does not guarantee non-infringement and requires legal
review before public release or commercialization (ADR-9).
