// Settings of the WASM engine. The host and the precompiler (crates/tools) both include this
// file: a precompiled engine only loads with the settings it was compiled with.
pub fn engine_config() -> wasmtime::Config {
    let mut c = wasmtime::Config::new();
    c.wasm_component_model(true);
    // Stop ends a run through the epoch (see run.rs).
    c.epoch_interruption(true);
    // Room for deep recursion in a script: QuickJS reports it as a RangeError well before this
    // (see the engine's stack limit). The run thread's own stack is larger still (run.rs).
    c.max_wasm_stack(WASM_STACK);
    c
}

#[allow(dead_code)]
pub const WASM_STACK: usize = 1024 * 1024;
