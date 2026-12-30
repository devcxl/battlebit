# Audio Asset NOTICE — Sources, Authors, Licenses, SHA-256

This directory contains 54 audio assets (`shared/audio/manifest.json` is the
authoritative per-file record with author, source URL, license, processing
steps, output SHA-256, format, measured loudness and true peak):

- **46 slots** are CC0-1.0 recordings or CC0 composites (real recordings from
  OpenGameArt CC0 collections, layered with project-generated low-frequency
  bodies/thumps/soft-clip dynamics and processed through `tools/audio-import`).
- **8 slots** (`ui_countdown`, `ui_announce`, `ui_capture`, `ui_score`,
  `ui_match_end`, `ui_ticket_warning`, `ui_victory`, `ui_defeat`) remain
  deterministic project-generated procedural DSP, dedicated to the public
  domain under CC0-1.0.

No raw downloads, archives, game extracts or extraction tools are committed
here. Raw originals were kept only under `/tmp` during offline processing.

## CC0 sources (all CC0-1.0, https://creativecommons.org/publicdomain/zero/1.0/)

| Source page (OpenGameArt) | Author(s) | Files used | Raw download SHA-256 |
| --- | --- | --- | --- |
| https://opengameart.org/content/the-free-firearm-sound-library | Ben Jaszczak, Brian Nelson, Kevin Heras, Matthew Nanney | `Prepared SFX Library.7z`: AR-15 `D_32P`, `D_24P`; AK-47 `C_28P`; PPSh `P_30P`; Carl Gustav M45 `G_31P`; Benelli Nova `O_21P`; Savage 10 `.300 Blackout` `T_27P`; Tikka T3 `W_29P`; Walther PPQ `X_39P` | `cc1ab5a99a0a365105c7c5dd783f4b0b1fe90938114d3ceec53856bfe005f7d6` (193,954,738 B) |
| https://opengameart.org/content/2-gun-reloads | StarNinjas | `gun_reloads.zip`: `gun_reload.2.ogg` | `b370f6fde0792fd72b7651aa80dd831f419f82b59c824691dc6f8e0ef72bbacd` (35,543 B) |
| https://opengameart.org/content/gun-reload-sound-effects | BMacZero | `clipload1.wav`, `clipload2.wav` | `1cdc10c50a26834ce7562a5f2925b9aa1118e3bb58a86fea80f34558bf2c5101` (22,572 B), `a5441641e7e9ede24f3ac311642e06265c6f480e3b1ba4b92c19c81c3a5e4d86` (18,476 B) |
| https://opengameart.org/content/footsteps-leather-cloth-armor | HaelDB | `footsteps.zip`: `step_cloth1..4.ogg`, `step_lth1/2.ogg` | `94b5155d119d9378315c2b4457c00098d78a36f2a2c436d5145687d1d3bad257` (87,827 B) |
| https://opengameart.org/content/metal-impact-sounds | hazmat-harry | `clink1_0.wav`, `thud2.wav` | `0d439cd2b1f36f501b94c39661e39f91d160affe25c79f77dff7a2cd0ed7eadd` (27,692 B), `5fb5c1b37a95cb6716d0bb529a0b9fe1ae9f3e2228b8f30c5c3dcbb1b570a3af` (51,244 B) |
| https://opengameart.org/content/6-user-interface-ding-clicks | qubodup | `dingclicks.7z`: `dingCling-positive/neutral/negative.ogg` | `d73c088f6c2950db351c894ec74a6a0c9d02a497d8747e5409f8f3af64fc7a6c` (43,474 B) |
| https://opengameart.org/content/button-click-sound-effect-cc0public-domain | qubodup | `qubodup-click.zip`: `qubodup-click1.wav` | `27be309c6d6ad4933caa61a9ebbbf046fa853bf94016f02ea27afb8562438f26` (30,234 B) |
| https://opengameart.org/content/75-cc0-breaking-falling-hit-sfx | rubberduck | `sfx_breaking_and_falling.zip`: `bfh1_rock_hit_01.ogg`, `bfh1_rock_breaking_01..03`, `bfh1_rock_falling_01..07`, `bfh1_metal_hit_02.ogg`, `bfh1_metal_falling_01.ogg` | `e6ee04d91c5f4d30cfda1260d2c9d1faf96fda36319287215fbd07bcb1a80451` (1,624,406 B) |
| https://opengameart.org/content/ui-sound-effects-button-clicks-user-feedback-notifications | Robin Lamb | `ui_wav.zip`: `click_2.wav` | `8e4e23dd4ec501776dab1428c5f1e405b5065e296518feb04816f2892d163053` (1,364,100 B) |
| https://opengameart.org/content/15-vocal-male-strainhurtpainjump-sounds | qubodup | `slightscreams.7z`: `slightscream-11.flac`, `slightscream-15.flac` | `3220b234efed17305bef05fe82c5d2e2b38302ae02b0d188021af9b045499a1e` (1,444,637 B) |
| https://opengameart.org/content/metal-footsteps-on-concrete | Thimras | `metal_steps.7z`: `metal_steps_02/03/07/09.wav` | `3df6f81f669dd2f5bf83b8dab46cd0942bd86e7d33cc4409f1ba8470a9df488d` (672,381 B) |
| https://opengameart.org/content/impact | qubodup | `qubodupImpact.7z`: `qubodupImpactMeat01.ogg` | `98d72b55d6f78a32072439ed4d052fc43fdd80b8b409d18a9bb3150fc2ccd97b` (130,980 B) |
| https://opengameart.org/content/muffled-distant-explosion | NenadSimic | `NenadSimic - Muffled Distant Explosion.wav` | `13a0bf75af94ec6d332bc71cba489b573466e05c4b17288158b3d683b41de39f` (907,518 B) |
| https://opengameart.org/content/explosions-4 | EZduzziteh | `explosion1.ogg` | `1318485bd154f0ad271e7bc3c5a231b133382ee3c018418f791aade90c2eb32b` (37,165 B) |
| https://opengameart.org/content/low-rumbling | Musheran | `low-rumbling-176033.mp3` | `4fcd7b4a73ecdd1f8f1b84ff90300f1894ec1b5e1b6f196c4748ddd8f6d5c456` (453,120 B) |
| https://opengameart.org/content/car-sound-effects-pack-low-quality | GGBotNet | `car_engine_loop_1.ogg`, `car_horn_0.ogg` | `d0f8b89066792ccf23895f6d5bbc7fb1a0363691324b72c921099e57828fec96` (23,774 B), `01e3ba71c7f786bd1cbed34380a67044f5d07a1866ebcf58f9d08b0cf5bcd3e2` (7,480 B) |
| https://opengameart.org/content/helicopter-sfx | WuxiaScrub | `heli.ogg` | `39c574ce2c95b456863481b93873d6576b60acda6771d050168f1600529f0a24` (587,155 B) |
| https://opengameart.org/content/mild-wind-background-noise | Bashar3A | `wind background noise 2.wav` | `21938d3a3549974919c52e35df9f33ca933472379856f5832ecf9a8cd6973251` (4,931,530 B) |
| https://opengameart.org/content/grunts-male-death-and-pain | thebardofblasphemy | Existing #199 CC0 death vocal base (`player_death`) layered with hazmat-harry `thud2.wav` + synthetic low thump | (existing #199 source; raw not re-downloaded) |

`shared/audio/manifest.json` records per-slot `source.author`,
`source.sourceUrl`, `source.license`, `source.description` (including layered
component URLs), `source.inputSha256` (processed composite input) and
`asset.sha256` (committed output file). `docs/dev/v2-audio/audio-report.json`
mirrors the per-slot SHA-256/size/loudness table for quick review.

## Notes on composite assets

Several slots layer multiple CC0 recordings plus project-generated synthetic
layers (low-frequency thump, short marker ping, whoosh, soft-clip dynamics).
The manifest `source.description` and `asset.processing` steps enumerate the
components and operations for every slot. All source recordings are CC0-1.0;
the synthetic layers are original project-generated work dedicated to the
public domain under CC0-1.0. No attribution is legally required, but this
NOTICE preserves provenance for review.
