//! Build-time tools. Not shipped to the camera.
//!   tools gen <wit dir> <out dir>          bindings.d.ts and docs.json parts, one per package
//!   tools precompile <in.wasm> <out.cwasm> [target]   the engine, compiled for the camera
//!   tools imports <in.wasm>                what the engine imports (to check the sandbox)
mod gen;
#[path = "../../host/src/engine_config.rs"]
mod engine_config;

use std::process::ExitCode;

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let a: Vec<&str> = args.iter().map(String::as_str).collect();
    let r = match a.as_slice() {
        ["gen", wit, out] => gen::run(wit.as_ref(), out.as_ref()),
        ["precompile", input, output] => precompile(input, output, "aarch64-unknown-linux-gnu"),
        ["precompile", input, output, target] => precompile(input, output, target),
        ["imports", input] => imports(input),
        _ => Err("usage: tools gen <wit dir> <out dir> | precompile <in.wasm> <out.cwasm> [target] | imports <in.wasm>".into()),
    };
    match r {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("error: {e}");
            ExitCode::FAILURE
        }
    }
}

fn precompile(input: &str, output: &str, target: &str) -> Result<(), String> {
    let wasm = std::fs::read(input).map_err(|e| format!("{input}: {e}"))?;
    let mut config = engine_config::engine_config();
    config.target(target).map_err(|e| e.to_string())?;
    let engine = wasmtime::Engine::new(&config).map_err(|e| e.to_string())?;
    let bytes = engine.precompile_component(&wasm).map_err(|e| format!("{e:?}"))?;
    std::fs::write(output, &bytes).map_err(|e| format!("{output}: {e}"))?;
    println!("{output}: {} bytes for {target}", bytes.len());
    Ok(())
}

fn imports(input: &str) -> Result<(), String> {
    let engine = wasmtime::Engine::new(&engine_config::engine_config()).map_err(|e| e.to_string())?;
    let component = wasmtime::component::Component::from_file(&engine, input).map_err(|e| format!("{e:?}"))?;
    for (name, _) in component.component_type().imports(&engine) {
        println!("{name}");
    }
    Ok(())
}
