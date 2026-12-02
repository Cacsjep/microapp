// Embeds the built editor (ui/dist), gzip-compressed, in the camera build as a table of files, and the example
// scripts (examples/<package>/<name>.js) in every build. Without the `embed` feature the editor
// table is empty and the Vite dev server serves the editor.
use std::fmt::Write as _;
use std::path::{Path, PathBuf};

fn main() {
    let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let dist = root.join("ui/dist");
    let mut table = String::from("pub static FILES: &[(&str, &[u8])] = &[\n");
    if std::env::var_os("CARGO_FEATURE_EMBED").is_some() {
        assert!(dist.join("index.html").exists(), "ui/dist is missing: build the editor first (npm run build in ui/)");
        // Each file is embedded gzip-compressed and served that way: a third of the size in the
        // binary, in memory and on the wire.
        let packed = Path::new(&std::env::var("OUT_DIR").unwrap()).join("ui");
        std::fs::create_dir_all(&packed).unwrap();
        for (i, file) in sorted(&dist).iter().enumerate() {
            let target = packed.join(format!("{i}.gz"));
            let mut encoder = flate2::write::GzEncoder::new(std::fs::File::create(&target).unwrap(), flate2::Compression::best());
            std::io::Write::write_all(&mut encoder, &std::fs::read(file).unwrap()).unwrap();
            encoder.finish().unwrap();
            let _ = writeln!(table, "    ({:?}, include_bytes!({:?})),", name(file, &dist), target.canonicalize().unwrap());
        }
        println!("cargo:rerun-if-changed={}", dist.display());
    }
    table.push_str("];\n");

    let examples = root.join("examples");
    table.push_str("pub static EXAMPLES: &[(&str, &str)] = &[\n");
    if examples.exists() {
        for file in sorted(&examples).into_iter().filter(|f| f.extension().is_some_and(|e| e == "js")) {
            let _ = writeln!(table, "    ({:?}, include_str!({:?})),", name(&file, &examples), file.canonicalize().unwrap());
        }
    }
    table.push_str("];\n");
    println!("cargo:rerun-if-changed={}", examples.display());

    // The shipped libraries (stdlib/<name>.js), which scripts import as "std/<name>".
    let stdlib = root.join("stdlib");
    table.push_str("pub static STDLIB: &[(&str, &str)] = &[\n");
    if stdlib.exists() {
        for file in sorted(&stdlib).into_iter().filter(|f| f.extension().is_some_and(|e| e == "js")) {
            let _ = writeln!(table, "    ({:?}, include_str!({:?})),", name(&file, &stdlib), file.canonicalize().unwrap());
        }
    }
    table.push_str("];\n");
    println!("cargo:rerun-if-changed={}", stdlib.display());

    let out = Path::new(&std::env::var("OUT_DIR").unwrap()).join("ui.rs");
    std::fs::write(out, table).unwrap();
    println!("cargo:rerun-if-changed=build.rs");
}

/// Path of a file below `base`, with "/" between folders.
fn name(file: &Path, base: &Path) -> String {
    file.strip_prefix(base).unwrap().to_string_lossy().replace('\\', "/")
}

fn sorted(dir: &Path) -> Vec<PathBuf> {
    let mut files = Vec::new();
    walk(dir, &mut files);
    files.sort();
    files
}

fn walk(dir: &Path, files: &mut Vec<PathBuf>) {
    for entry in std::fs::read_dir(dir).unwrap().flatten() {
        let path = entry.path();
        if path.is_dir() {
            walk(&path, files);
        } else {
            files.push(path);
        }
    }
}
