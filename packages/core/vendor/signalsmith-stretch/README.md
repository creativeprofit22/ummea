# Signalsmith Stretch (vendored)

- Source: <https://github.com/Signalsmith-Audio/signalsmith-stretch> at `88061fd4eda56a2353c5d65c74aa3f4ccf76f9da`, file `web/release/SignalsmithStretch.mjs`.
- License: MIT (`LICENSE`, copied from the same commit).
- Release file sha256: `97530b11d5bc01015af4cde40d6aa55ff10c40aa1294ca4c8c5762027d517a46`
- `stretch-wasm.mjs` sha256: `30319772f0245ad26af066f5def8bf02fcb613cdb0e1b642b89ea2f4bba5f6ff`
- Changes, made by `bun scripts/vendor-stretch.ts`: kept only the Emscripten module factory (the AudioWorklet wrapper is dropped) and replaced the `crypto.getRandomValues` entropy source with a fixed-seed generator, so the same input gives the same samples every run.
- `stretch-wasm.d.mts` is hand-written.
