use std::env;
use std::path::{Path, PathBuf};
use std::process::Command;

fn main() {
    let manifest = PathBuf::from(env::var("CARGO_MANIFEST_DIR").unwrap());
    ensure_node_sidecar(&manifest);
    bake_error_tracking(&manifest);
    // The error-tracking DSN the pages' Content Security Policy names (src/api/csp.rs).
    println!("cargo:rerun-if-env-changed=CLIMBOS_SENTRY_DSN");
    if env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("macos") {
        build_updates(&manifest);
        build_capability(&manifest);
        build_chrome(&manifest);
        link_compiler_runtime();
    }
    tauri_build::build()
}

/// ONNX Runtime's static library (ort, src/models/) checks the macOS version with `@available`, which needs
/// clang's runtime (`___isPlatformVersionAtLeast`); the release link with LTO doesn't add it on its own.
fn link_compiler_runtime() {
    let Ok(out) = Command::new("clang").arg("--print-runtime-dir").output() else { return };
    let dir = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if !dir.is_empty() && Path::new(&dir).join("libclang_rt.osx.a").exists() {
        println!("cargo:rustc-link-search=native={dir}");
        println!("cargo:rustc-link-lib=static=clang_rt.osx");
    }
}

/// tauri-build refuses to build without the Node sidecar (bundle.externalBin). The build scripts make it with
/// scripts/prepare-node.mjs; a bare `cargo build` makes it here with the `node` on PATH.
fn ensure_node_sidecar(manifest: &Path) {
    let target = env::var("TARGET").unwrap();
    let exe = if target.contains("windows") { ".exe" } else { "" };
    let sidecar = manifest.join(format!("binaries/node-{target}{exe}"));
    println!("cargo:rerun-if-changed={}", sidecar.display());
    if sidecar.exists() {
        return;
    }
    // Only this Mac's own Node can be copied; another target needs that platform's Node put there by hand.
    if env::var("HOST").as_deref() != Ok(target.as_str()) {
        panic!("No Node sidecar for {target} at {}", sidecar.display());
    }
    let script = manifest.join("../scripts/prepare-node.mjs");
    let ok = Command::new("node")
        .arg(&script)
        .env("TAURI_ENV_TARGET_TRIPLE", &target)
        .status()
        .map(|s| s.success())
        .unwrap_or(false);
    if !ok || !sidecar.exists() {
        panic!("No Node sidecar at {}: run `node scripts/prepare-node.mjs` in apps/mac", sidecar.display());
    }
}

/// Compiles native/Updates.swift (Sparkle) into a static library and links it with the
/// vendored Sparkle.framework. tauri-build copies the framework (bundle.macOS.frameworks) next to the build and
/// sets the @executable_path/../Frameworks rpath, for development runs and the app bundle alike.
fn build_updates(manifest: &Path) {
    let source = manifest.join("native/Updates.swift");
    let frameworks = manifest.join("../vendor/Sparkle");
    println!("cargo:rerun-if-changed={}", source.display());
    println!("cargo:rerun-if-changed={}", frameworks.join("Sparkle.framework/Versions/B/Sparkle").display());

    let out = PathBuf::from(env::var("OUT_DIR").unwrap());
    let arch = match env::var("CARGO_CFG_TARGET_ARCH").unwrap().as_str() {
        "aarch64" => "arm64",
        other => other,
    }
    .to_string();
    let lib = out.join("libclimbos_updates.a");
    let status = Command::new("xcrun")
        .args(["swiftc", "-parse-as-library", "-emit-library", "-static", "-O", "-whole-module-optimization"])
        .args(["-module-name", "ClimbosUpdates", "-swift-version", "6"])
        .arg("-target")
        .arg(format!("{arch}-apple-macos26.0"))
        .arg("-F")
        .arg(&frameworks)
        .arg("-module-cache-path")
        .arg(out.join("module-cache"))
        .arg(&source)
        .arg("-o")
        .arg(&lib)
        .status()
        .expect("Couldn't run swiftc (install Xcode)");
    assert!(status.success(), "swiftc failed on native/Updates.swift");

    println!("cargo:rustc-link-search=native={}", out.display());
    println!("cargo:rustc-link-lib=static=climbos_updates");
    println!("cargo:rustc-link-search=framework={}", frameworks.display());
    println!("cargo:rustc-link-lib=framework=Sparkle");
    // The Swift runtime and overlays the library autolinks (part of macOS 26; the SDK has their stubs).
    let sdk = xcrun(&["--sdk", "macosx", "--show-sdk-path"]);
    println!("cargo:rustc-link-search=native={sdk}/usr/lib/swift");
    let swiftc = xcrun(&["--find", "swiftc"]);
    let toolchain_lib = Path::new(&swiftc).parent().unwrap().join("../lib/swift/macosx");
    println!("cargo:rustc-link-search=native={}", toolchain_lib.display());
    println!("cargo:rustc-link-arg=-Wl,-rpath,/usr/lib/swift");
    // Test binaries live in target/debug/deps, where @executable_path/../Frameworks has no Sparkle: debug builds
    // also look in the vendored copy. Release builds only use the app bundle's Frameworks folder.
    if env::var("PROFILE").as_deref() == Ok("debug") {
        println!("cargo:rustc-link-arg=-Wl,-rpath,{}", frameworks.canonicalize().unwrap().display());
    }
}

/// Compiles native/Capability.swift (idle time, power, thermal state, Low Power Mode, lid, metered network; src/compute.rs)
/// into its own static library. Only system frameworks: IOKit and Network, linked here.
fn build_capability(manifest: &Path) {
    let source = manifest.join("native/Capability.swift");
    println!("cargo:rerun-if-changed={}", source.display());
    let out = PathBuf::from(env::var("OUT_DIR").unwrap());
    let arch = match env::var("CARGO_CFG_TARGET_ARCH").unwrap().as_str() {
        "aarch64" => "arm64",
        other => other,
    }
    .to_string();
    let status = Command::new("xcrun")
        .args(["swiftc", "-parse-as-library", "-emit-library", "-static", "-O", "-whole-module-optimization"])
        .args(["-module-name", "ClimbosCapability", "-swift-version", "6"])
        .arg("-target")
        .arg(format!("{arch}-apple-macos26.0"))
        .arg("-module-cache-path")
        .arg(out.join("module-cache"))
        .arg(&source)
        .arg("-o")
        .arg(out.join("libclimbos_capability.a"))
        .status()
        .expect("Couldn't run swiftc (install Xcode)");
    assert!(status.success(), "swiftc failed on native/Capability.swift");
    println!("cargo:rustc-link-lib=static=climbos_capability");
    println!("cargo:rustc-link-lib=framework=IOKit");
    println!("cargo:rustc-link-lib=framework=Network");
}

/// Compiles native/Chrome.swift (the window buttons, drag areas, Quick Add's shortcut and panel, Share, file drag-out
/// and the menu bar icon's images; src/desktop/native.rs) into its own static library. Only system frameworks.
fn build_chrome(manifest: &Path) {
    let source = manifest.join("native/Chrome.swift");
    println!("cargo:rerun-if-changed={}", source.display());
    let out = PathBuf::from(env::var("OUT_DIR").unwrap());
    let arch = match env::var("CARGO_CFG_TARGET_ARCH").unwrap().as_str() {
        "aarch64" => "arm64",
        other => other,
    }
    .to_string();
    // Swift 5 mode: AppKit's delegate protocols are main-actor ones, and the file hops to the main thread itself.
    let status = Command::new("xcrun")
        .args(["swiftc", "-parse-as-library", "-emit-library", "-static", "-O", "-whole-module-optimization"])
        .args(["-module-name", "ClimbosChrome", "-swift-version", "5"])
        .arg("-target")
        .arg(format!("{arch}-apple-macos26.0"))
        .arg("-module-cache-path")
        .arg(out.join("module-cache"))
        .arg(&source)
        .arg("-o")
        .arg(out.join("libclimbos_chrome.a"))
        .status()
        .expect("Couldn't run swiftc (install Xcode)");
    assert!(status.success(), "swiftc failed on native/Chrome.swift");
    println!("cargo:rustc-link-lib=static=climbos_chrome");
    println!("cargo:rustc-link-lib=framework=AppKit");
    println!("cargo:rustc-link-lib=framework=Carbon");
    println!("cargo:rustc-link-lib=framework=UniformTypeIdentifiers");
}

fn xcrun(args: &[&str]) -> String {
    let out = Command::new("xcrun").args(args).output().expect("Couldn't run xcrun");
    assert!(out.status.success(), "xcrun {args:?} failed");
    String::from_utf8(out.stdout).unwrap().trim().to_string()
}

/// Error tracking's settings, baked into the binary (src/error_tracking.rs), as scripts/error-tracking-config.mjs
/// bakes them into the engine: the DSN from CLIMBOS_SENTRY_DSN, else the login Keychain item "climbos-sentry-dsn"
/// (only for app builds, which pass Tauri's --config; plain `cargo test` and `cargo clippy` never ask the Keychain);
/// the environment from CLIMBOS_SENTRY_ENVIRONMENT, else "local"; the release "climbos-mac@<version>" from
/// CLIMBOS_VERSION, else apps/mac/VERSION. Without a DSN the app sends nothing. The DSN is never printed.
fn bake_error_tracking(manifest: &Path) {
    for k in ["CLIMBOS_SENTRY_DSN", "CLIMBOS_SENTRY_ENVIRONMENT", "CLIMBOS_VERSION", "TAURI_CONFIG"] {
        println!("cargo:rerun-if-env-changed={k}");
    }
    let version_file = manifest.join("../VERSION");
    println!("cargo:rerun-if-changed={}", version_file.display());
    let dsn = match env::var("CLIMBOS_SENTRY_DSN") {
        Ok(d) => d.trim().to_string(),
        Err(_) if env::var_os("TAURI_CONFIG").is_some() && env::var("HOST").is_ok_and(|h| h.contains("apple")) => Command::new("security")
            .args(["find-generic-password", "-s", "climbos-sentry-dsn", "-w"])
            .output()
            .ok()
            .filter(|o| o.status.success())
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
            .unwrap_or_default(),
        Err(_) => String::new(),
    };
    let environment = env::var("CLIMBOS_SENTRY_ENVIRONMENT").ok().map(|e| e.trim().to_string()).filter(|e| !e.is_empty()).unwrap_or_else(|| "local".into());
    let version = env::var("CLIMBOS_VERSION")
        .ok()
        .map(|v| v.trim().to_string())
        .filter(|v| !v.is_empty())
        .or_else(|| std::fs::read_to_string(&version_file).ok().map(|v| v.trim().to_string()))
        .unwrap_or_default();
    println!("cargo:rustc-env=CLIMBOS_BAKED_SENTRY_DSN={dsn}");
    println!("cargo:rustc-env=CLIMBOS_BAKED_SENTRY_ENVIRONMENT={environment}");
    println!("cargo:rustc-env=CLIMBOS_BAKED_SENTRY_RELEASE=climbos-mac@{version}");
}
