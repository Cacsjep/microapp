//! The Rust side of the WIT files, made by wasmtime's own generator at build time: one trait per
//! interface that the host implements (see packages/), and the call into the engine's `run`.
wasmtime::component::bindgen!({ path: "../../wit", world: "script-engine" });
