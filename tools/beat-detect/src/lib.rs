//! Beat and downbeat detection sidecar for ummea.
//!
//! Runs the Beat This! final0 model (via the `beat-this` crate's ONNX pipeline) on CUDA through
//! ONNX Runtime, or on the CPU through `rten`.

pub mod cli;
pub mod cuda;
pub mod device;
pub mod wav;
