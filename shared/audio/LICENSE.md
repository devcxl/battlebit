# Audio Asset License

Most audio files committed directly in this directory (37 of 53 slots) were generated
deterministically by the project's own procedural DSP synthesizer
(`server/internal/audioimport`, invoked via `server/cmd/audio-import synthesize`)
and contain no third-party or extracted game samples.

16 slots (#199) are converted from OpenGameArt CC0-1.0 samples (Tabasco, kurt,
SpringySpringo, qubodup, GreyFrogGames, thebardofblasphemy, Fantozzi/qubodup,
TinyWorlds, EZduzziteh, rubberduck); per-slot author, source URL, SHA-256 and
processing steps are recorded in `manifest.json`. CC0-1.0 dedicates those works to
the public domain without attribution requirements.

To the extent possible under law, the battlebit project has waived all
copyright and related or neighboring rights to these project-generated audio
files under the Creative Commons CC0 1.0 Universal Public Domain Dedication:

- License: CC0-1.0
- URL: https://creativecommons.org/publicdomain/zero/1.0/
- Full legal text: https://creativecommons.org/publicdomain/zero/1.0/legalcode
  (a local copy is provided in `CC0-1.0.txt`)

Per-slot provenance, SHA-256 hashes and processing steps are recorded in
`manifest.json`.

## Future third-party or converted assets

If a future slot is populated from a CC0 source, its manifest record must
include the source URL, author, CC0-1.0 license and SHA-256. If a slot uses
offline-converted original game audio (`converted-original`), the manifest must
record the game version and every processing step; raw extracted audio, game
packages and extraction tools must never be committed to this directory.
Converted-original audio does not guarantee non-infringement and requires legal
review before public release or commercialization (ADR-9).
