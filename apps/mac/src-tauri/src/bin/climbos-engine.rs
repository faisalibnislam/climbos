//! The headless cloud engine (docs/cloud-engine.md): `climbos-engine` runs it until SIGTERM or SIGINT;
//! `climbos-engine status` prints the running engine's last status. Built with
//! `cargo build --release --no-default-features --features engine --bin climbos-engine`.

fn main() {
    let args: Vec<String> = std::env::args().collect();
    std::process::exit(climbos_mac_lib::engine::main(&args));
}
