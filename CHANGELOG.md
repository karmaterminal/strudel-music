# Changelog

## Unreleased

### Added
- **A Claude Code plugin** (#71): `claude plugin marketplace add karmaterminal/strudel-music`, then `claude plugin install strudel-music@strudel-music`. Its one skill sets up a working copy of this repository in the plugin's data folder the first time someone asks for music, after asking them, then follows that copy's `SKILL.md`, so the plugin carries no second copy of the instructions. It shows the person any composition it didn't write or ship before rendering it. The plugin lives in `plugins/strudel-music/`, which `.clawhubignore` leaves out of the ClawHub bundle. Covered by `test/plugin.test.mjs`.
- **Both renderers play Strudel's filters, distortion, delay and reverb** (#68): `lpf` with `resonance`, `hpf` with `hresonance`, `distort` (`"3:0.5"`: amount, volume), `delay` with `delaytime` and `delayfeedback`, and `room` with `roomsize`, `roomfade`, `roomlp` and `roomdim`, each `orbit` with its own delay, as superdough 1.1.0 plays them. Both take them from `src/runtime/effects.mjs`. `offline-render-v2.mjs` plays them through Web Audio's own nodes; `chunked-render.mjs` runs the same arithmetic on its buffers, with an FFT convolver for the reverb, and the unit tests hold the two to each other. All 15 shipped compositions use `room`, 13 `delay`, 7 `hpf` and 2 `distort`, and until now none of it sounded.
  - Two differences from Strudel are on purpose. Strudel keeps one reverb per orbit and rebuilds it, cutting its tail off, whenever an event asks for another room; here each room has its own reverb, and a tail rings out in the room it started in. Strudel makes the reverb's noise with `Math.random`; here it comes from a seed, so a piece renders the same every time.
  - `chunked-render.mjs` is slower for it: 3.5 to 18 s for 32 cycles of a shipped composition, against 1 to 3.5 s before, on the same machine. `rain`, with six rooms up to 12 s long, is the slowest.
  - Covered by `test/effects.test.mjs` (the filters, the distortion curve, the delay and the reverb against node-web-audio-api's own nodes, the convolver against direct convolution) and `test/render-effects.test.mjs`, in each renderer.

### Fixed
- **Numeric notes render at the right pitch.** Both renderers treated a number in `note()`, such as `note(57)` or the result of `.add(note(12))`, as Hz instead of a MIDI note number. `note(57)` played at 57 Hz, not A3 (220 Hz). The echo voices in `elliott-theme` and `silas-theme` were affected. `note(0)` played 440 Hz in both; it now plays MIDI note 0. `test/render-pitch.test.mjs` covers both renderers.
- **`dispatch.sh play <name> <channel-id>` streams to that channel.** It set `DISCORD_CHANNEL_ID`, which `vc-play.mjs` never reads, so the channel was ignored. It now passes `--channel`. Covered by `test/dispatch-play.test.mjs`.
- **`samples/strudel.json` reaches the ClawHub bundle.** `.clawhubignore` and `.gitignore` ignored `samples/`, which made the `!samples/strudel.json` re-include impossible. Both now use `samples/*`. Covered by `test/bundle-ignore.test.mjs`. None of its entries resolves in a ClawHub install yet: the `bloom_*` WAVs stay out of the bundle, and the other 28 samples it names were never committed.
- `package-lock.json` carries the package version (it said 1.0.4), so `npm install` no longer rewrites it.
- CI's check for hardcoded token assignments can fail again. Its last `grep` treated `\$\{` as a broken regex and exited 2, so the check always passed.
- **Every sound the shipped compositions name now plays** (#66). Nine of the fifteen named a sound setup never installed: `chunked-render.mjs` dropped those events, and `offline-render-v2.mjs` played them as a 440 Hz triangle.
  - Setup fetches eight more Dirt-Samples banks (`ho rm metal chin insect wind industrial glitch`) and no longer asks for `oh`, `ride` and `rim`, which Dirt-Samples doesn't have.
  - Strudel's `oh` and `rim` play the `ho` and `rm` banks.
  - Both renderers play `white`, `pink` and `brown` noise, made as superdough 1.1.0 makes it, from a fixed seed.
  - `n` wraps around a bank as in Strudel: `insect:4` of three files plays `insect:1`. It used to play the first file.
  - `chunked-render.mjs` plays a note with no `.s()` as a triangle, Strudel's default. It dropped it.
  - Covered by `test/render-sounds.test.mjs` and `test/sounds.test.mjs`.
- **Corrections in three of Silas's pieces** (#66). `elliott-theme`'s octave shimmer is `x.add(note(12))`: `.add(12)` made Strudel warn and leave the pitch alone. Its pentatonic voice is `"g5:major:pentatonic"`: the space made it play G major. `victory-imperium`'s detuned copies are `add(note(0.03))` and `add(note(0.02))`; they doubled the note instead. `cathedral-ritual`'s bells, which had no sample, are `metal:1` and `metal:3`.
- **The snare and cowbell are no longer silent** (#66). Dirt-Samples' `sd` and `cb` banks are 32-bit float WAVs, and both renderers read only 16- and 24-bit PCM, so they loaded as silence. The snares in `cael-theme`, `combat-assault`, `lofi-chill-beats` and `victory-imperium` never sounded, and `--strict` passed. The renderers now share one WAV decoder, for PCM at 8, 16, 24 or 32 bits and float at 32 or 64, plain or WAVE_FORMAT_EXTENSIBLE. With the snare audible, the examples in SKILL.md and docs/ONBOARDING.md failed the QA gate in `offline-render-v2.mjs` (true peak −0.1 and −0.9 dBFS); their snare gain is now 0.25, and both pass in both renderers.
- **Bad input fails instead of passing quietly** (#66).
  - A WAV the renderers can't read no longer takes its bank with it. They name it after loading, an event that picks it is dropped (which fails `--strict`), and the bank's other files keep their places, so `n` picks the same file. A file cut short plays what it holds. A float file holding a sample that isn't a finite number counts as unreadable: one such sample silenced the whole render.
  - A bank folder the renderers can't open is named the same way. It used to pass for a sound that doesn't exist.
  - Dot-files, such as the `._name.wav` files macOS leaves beside copies, and hidden folders are skipped.
  - An unknown option, an extra argument, a cycle count or BPM that isn't a positive number, a chunk size that isn't a whole number of cycles, or a `--samples` folder or `--prebake` file that doesn't exist stops the render with exit status 1. A misspelt `--strict` used to render without it, a cycle count of `abc` crashed `offline-render-v2.mjs` and gave an empty file from `chunked-render.mjs`, and a chunk size of 0 made `chunked-render.mjs` loop forever.
  - `chunked-render.mjs` fails with exit status 1 when nothing plays, as `offline-render-v2.mjs` does. It wrote a silent file.
  - An `n` that isn't a number plays the bank's first file with Strudel's own warning, which fails `--strict`.
  - `download-samples.sh` refuses any argument but `--force`. It copies each bank beside the old one and swaps it in with two renames, so a run that stops partway leaves the old bank or the new one. A run after one killed between the two renames puts the old bank back before it starts. A misspelt `--force` ran as a plain update, and an interrupted run could leave part of a bank that later runs took as present.
  - Covered by `test/render-sounds.test.mjs`, `test/sounds.test.mjs` and `test/download-samples.test.mjs`.
- **Samples play as Strudel plays them** (#75). Both renderers share superdough 1.1.0's rule, in `src/runtime/sounds.mjs`: a sample plays once, from `begin` to `end` at its playback rate, even past the end of its event. `clip`, `release` or `loop` holds it for its event instead (`clip` scales the event), its ADSR envelope shapes it, and `loop(1)` repeats it, between `loopBegin` and `loopEnd`, until the hold ends. A negative `speed` plays it backwards, and `speed(0)` plays nothing.
  - `offline-render-v2.mjs` looped every sample shorter than its event. discovery-xenos's 4 ms `chin:2` tick buzzed for 15 s, and a slow `s("bd")` rolled. Each now plays once.
  - Both renderers cut a sample longer than its event at the event's end unless `clip` was 1 or more, the reverse of Strudel's `clip`. A sample now rings to its end, and `clip(1)` cuts it.
  - `offline-render-v2.mjs` stacked a copy of an event with `clip` for each cycle a later control split it into (#22's onset filter let them through). `chunked-render.mjs` restarted an event at each chunk edge and at each such split. Both start an event once, where it begins, and `chunked-render.mjs` carries a sound across chunk edges, synths included.
  - Samples get superdough's ADSR envelope (attack 0.001 s, decay 0.001 s, sustain 1, release 0.01 s unless set) in place of fixed fades. victory-imperium's crash, `.decay(0.5)`, now dies away in half a second, as written.
  - `loopAt` stretches a sample over its cycles. Both renderers ignored `unit` and queried the pattern without the tempo, so `loopAt(n)` played a sample at 0.5 ÷ n of its speed, whatever its length or the tempo.
  - Layers meant to sustain keep sustaining, with `.loop(1)`: dark-ambient-tension's breathing hi-hat, agent-parameterized's environmental texture, the pads in bloom-elliott, bloom-elliott-full and bloom-ronan, and bloom-ronan's lead and counter-melody (in place of `.clip(3)` and `.clip(6)`). bloom-cael-notelevel drops `.clip(1)`, which would now cut its basses and leads short.
  - bloom-elliott's lead (LAYER 6) gives its notes before `s()`, so each note starts the sample. Written the other way, it was one 16-bar event, which Strudel plays once, at gain 0; only `chunked-render.mjs`'s restarts made it sound.
  - bloom-elliott's lead also sounds in bars 1 to 8, at 0.35, the gain bar 9 starts at, as Elliott 🌻 asked on #79. Its score gave those bars gain 0, so the motif's first half (D3 F3 E3 D3) was silent in both renderers, before and after the fix above.
  - The SKILL.md example's kick and hi-hat are a little quieter, and the fog-and-starlight render in README's quick start and in SKILL.md is 32 cycles, so both pass the QA gate again.
  - Covered by `test/render-sample-length.test.mjs`, 18 cases in each renderer, and `test/sounds.test.mjs`.
- **`chunked-render.mjs`'s pitch shift no longer clicks** (#81). A tonal sample played away from its root note is resampled, then stretched back to its own length. Under the stretch's first grain alone, the note's first 4.5 ms came out near silent and the next 15 ms up to 30 dB too loud. They now play at the sample's own level, and only the first 40 ms of each shifted note change. The click could set a render's peak, so normalization turned the whole piece down: bloom-elliott comes out 3.7 dB louder, at −16.0 LUFS where it was −19.7. No shipped composition shifts a tonal sample. Covered by `test/chunked-pitch-shift.test.mjs`.
- **A synth note holds for `clip` (`legato`) and `duration`**, as in Strudel. Both renderers held it for the whole event, though samples already followed them. Covered by `test/render-effects.test.mjs`.
- **`samples-manage.sh add` checks an archive before it extracts it** (#72). It lists every entry first (`unzip -Z1`, `tar -t`) and refuses an absolute path, a `..` component, or anything but a file or a folder; a zip entry stored without a file type, as Python's `zipfile` writes it, counts as a file. After extracting, it checks that only files and folders came out. It used to extract, then check the names `unzip -l` printed, with each name cut at its last space and only the first 1,000 checked; a tar archive was checked only for what tar printed while extracting. A zip or tar.gz holding a symlink to a file outside it copied that file into `samples/`. Covered by `test/samples-manage.test.mjs`.
- **`npm test` passes without `@discordjs/voice`** (#72). Only `play` needs it, so the smoke test notes its absence instead of counting it as a failure.
- **`dispatch.sh list` shows titles, moods and tempos on macOS** (#72). It read them with `grep -P`, which macOS grep doesn't have, and fell back to file names. Both covered by `test/smoke-and-list.test.mjs`.

### Changed
- **A render names each control Strudel plays and it doesn't** (#68): `Not played here: "vowel" (3 events play without it)`, and `--strict` fails on it. The list is superdough 1.1.0's own (`UNPLAYED_CONTROLS` in `src/runtime/sounds.mjs`), so a control Strudel ignores too, such as `color`, passes. No shipped composition uses one. Covered by `test/sounds.test.mjs` and `test/render-effects.test.mjs`.
- `offline-render-v2.mjs` gives an event's `lpf` superdough's resonance, 1 unless the event sets `resonance`, in place of a fixed Q of 1.5. An event without an `lpf` keeps the 6 kHz lowpass this renderer has always added.
- **SKILL.md rewritten against OpenClaw 2026.9.8 and ClawHub CLI 0.23.3.**
  - The frontmatter is `name`, `description` and one-line JSON `metadata`.
  - Installers are `brew` (ffmpeg) and `uv` (demucs). OpenClaw silently dropped the old `script` and `apt` kinds.
  - Every environment variable the scripts read is declared in `envVars`.
  - Corrected: voice streaming needs `DISCORD_BOT_TOKEN`.
  - Corrected: the command is `/strudel_music`, not `/strudel`.
  - Paths use `{baseDir}`, and the exec parameters are OpenClaw's current ones.
  - New: which sounds and controls each renderer actually implements.
  - Corrected: `offline-render-v2.mjs`'s environment scrub covers only the file's top level, not `import()` or callbacks that run during the render.
- README, docs/ONBOARDING.md and CONTRIBUTING.md match the code. The onboarding example used a sound that doesn't ship and effects neither renderer implements; it now renders cleanly and passes the QA gate.
- Added AGENTS.md and CLAUDE.md for coding agents.
- Added `docs/audit-2026-10.md`, the resurrection audit (#65).
- CI runs `npm run test:unit`.
- Stale integration docs are marked as such.
- **`scripts/download-samples.sh` fetches Dirt-Samples at a pinned commit** (c74fc80, 2025-03-18) and only the banks that are missing, so an install that ran the old script picks up the new banks. Its file count includes `.WAV` files and leaves out the committed `bloom_*` set (#66).
- **Both renderers list what didn't play as written** after each render: sound names with no sample or synth, dropped events, and Strudel's own warnings and errors. `--strict` makes that list fail the render with exit status 2 (#66, and part of #26). `--samples=<dir>` reads banks from another folder.
- CI renders every shipped composition with both renderers in strict mode: `offline-render-v2.mjs` for 2 cycles, `chunked-render.mjs` for 32. The old step ran only v2 and filtered its output, so missing sounds never failed it.
- README and SKILL.md say how to update and remove an installed skill. Once setup has run, `openclaw skills update` needs `--force`, which replaces the folder, so setup has to run again (#70).
- Corrected: SKILL.md's length example sat under fog-and-starlight's render commands but worked out 32 s for another tempo. It now uses fog-and-starlight's own tempo, at which 32 cycles make 128 s and 16 make 64 s (#71).
- Corrected: the 1.2.2 entry says its `dispatch.sh` fix resolved ClawHub's "suspicious" rating. ClawHub's latest scan of 1.2.2, on 2026-09-10, rates it suspicious (#70).
- **CI no longer publishes to ClawHub** (#69). Its publish job ran on every push to `main` that changed the version, with no dry run and no one deciding, and its last two runs went red after they had published. CONTRIBUTING.md § Releasing has the manual steps: a dry run from a fresh clone, a check of the file list, then figs publishes and confirms the result on ClawHub.

### Removed
- `.github/workflows/stale.yml` (#72). The stale bot closed real defects and asks that still stood, among them #51, #52 and #61.
- `src/runtime/synth.mjs`, which nothing imported (#72). Its highpass read `hpf`, which Strudel never sets (it sets `hcutoff`), and took a plain first difference whatever the cutoff, so #68 had nothing to lift from it.
- The `@strudel/webaudio` dependency, which nothing imported (#72). `superdough`, `@strudel/draw` and `nanostores` went with it.
- `output/solarstone-frisson-clone.mp3`, a 7.5 MB render committed past `.gitignore` (#72).
- The root `bank-manifest.json`, one bank's pitch analysis, moved beside the composition that uses it, as `src/compositions/hallur-bank-manifest.json` (#72).
- The `clawhub` devDependency (#69). Nothing in the repository runs it now; the release steps use `npx -y clawhub@0.23.3`.
- `docs/TESTING.md`, `docs/testing-checklist.md` and `docs/PROMOTION.md`, which described the retired release path through the private fork `strudel-music-dev` (#69).

### Security
- `npm audit` reports no vulnerabilities, down from 6 (3 high, 3 moderate) (#69). Removing `clawhub` took out undici 7.22.0 and fflate 0.8.2. `npm audit fix` updated discord.js to 14.27.0 (with @discordjs/rest 2.6.3), undici to 6.29.0, ws to 8.22.0 and lodash to 4.18.1, all within the existing version ranges.

## 1.2.2

### Security
- **Shell injection fix in `scripts/dispatch.sh`** — All user-controlled arguments (composition names, channel IDs, BPM, cycles) are now validated before use. Composition names restricted to `[a-zA-Z0-9_-]`, channel IDs and numeric args validated as numeric-only, file paths checked for traversal and shell metacharacters. Resolves ClawHub scanner "suspicious" classification.

### Fixed
- **T9: graceful error on missing composition file** — `offline-render-v2.mjs` now checks `existsSync` before `readFileSync`, showing a clean filename-only error instead of a stack trace when a composition path doesn't exist.

### Changed
- **Doc cleanup** — Replaced internal jargon with general-audience language in `references/gain-calibration.md`, `references/composing.md`, and `docs/PROMOTION.md`.

## 1.2.1

### Removed
- **`scripts/render-pattern.sh`** — Browser-based renderer using Puppeteer with `--no-sandbox`. Superseded by `src/runtime/offline-render-v2.mjs` which runs entirely in Node.js with frozen `process.env` and blocked `child_process`. Retrievable from git history at commit prior to this removal.
- **`scripts/stream-to-vc.sh`** — Legacy VC streaming wrapper. Superseded by `scripts/vc-play.mjs`.
- **`scripts/repl-capture.mjs`** — Puppeteer-based REPL capture utility with `--no-sandbox`. No longer needed — offline rendering handles all use cases.
- **`src/runtime/render.mjs`** — V1 local renderer using `vm.runInNewContext`. Superseded by `offline-render-v2.mjs` which uses stronger sandboxing. Retrievable from git history.

### Why
ClaHub security scanner flagged these deprecated scripts as suspicious due to Puppeteer `--no-sandbox` and `vm.runInNewContext` usage. All functionality is covered by the active renderer (`offline-render-v2.mjs`) which implements proper security hardening. Removing dead code from the bundle moves the skill from "suspicious" to "benign" in scanner classification.

## 1.2.0

### Added
- `references/composing.md` — Dream-to-composition methodology (Ronan 🌊)
- `references/gain-calibration.md` — Sample gain ranges and the 300× lesson (Cael 🩸 / Elliott 🌻)
- `references/rendering.md` — Pipeline documentation (Cael 🩸)
- `references/spectral-validation.md` — QA and spectral analysis (Silas 🌫️)
- SKILL.md cold-start guide and quickstart section (Elliott 🌻 / Cael 🩸)
