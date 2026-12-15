# Notice

Trimmed from supa-video-produzah (the owner's own code) at commit
`7de30c35bc38eb8bfcbae2394a51c52f095ee8f6`, `apps/desktop/src-tauri/beat-detector/`: only the
`probe` and `detect` commands, the device policy, the CUDA loader, the WAV reader and their tests
are kept. Shots, faces, mood, matte, depth and MusiCNN are dropped, so no NonCommercial model is
used anywhere.

## Third-party

- **Beat This!** (model `final0`, weights exported to ONNX) by Francesco Foscarin, Jan Schlüter and
  Gerhard Widmer, Institute of Computational Perception, JKU Linz. MIT code and MIT weights:
  "The code and the published model weights are released under the MIT license"
  ([README L352–354](https://github.com/CPJKU/beat_this/blob/b95c8ab0c58c2d9fcfd40508ae8dffbc05ac4f5c/README.md#L352-L354),
  [LICENSE](https://github.com/CPJKU/beat_this/blob/b95c8ab0c58c2d9fcfd40508ae8dffbc05ac4f5c/LICENSE)).
- **beat-this-rs** (crate `beat-this` 1.1.0, Rust port, `mel_spectrogram.onnx` and `beat_this.onnx`)
  by danigb, MIT
  ([LICENSE](https://github.com/danigb/beat-this-rs/blob/1ae768e78f1ad83b0ed3886241dc29ffde853c40/LICENSE)).
- **ONNX Runtime** 1.28.0 (CUDA pack only, never bundled), Microsoft, MIT. The CUDA and cuDNN
  libraries in the optional pack are NVIDIA's, under the CUDA EULA and cuDNN licence; the app never
  downloads them (`bun scripts/bootstrap-beats.ts --cuda` does, on request).
