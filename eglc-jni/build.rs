//! Reads the EGLC SDK version from the SDK manifest so the native health report
//! tracks the real SDK release instead of a copied constant.

use std::fs;
use std::path::Path;

fn main() {
    let manifest = Path::new(&std::env::var("CARGO_MANIFEST_DIR").unwrap_or_else(|_| ".".to_string())).join("vendor/eglc/Cargo.toml");
    let version = fs::read_to_string(&manifest)
        .ok()
        .and_then(|text| {
            text.lines()
                .find(|line| line.trim_start().starts_with("version"))
                .and_then(|line| line.split('"').nth(1).map(str::to_string))
        })
        .unwrap_or_else(|| "0.17.0".to_string());
    println!("cargo:rustc-env=EGLC_SDK_VERSION={version}");
    println!("cargo:rerun-if-changed={}", manifest.display());
}
