fn main() {
    // `climbOS mcp`: the Connect Claude bridge Claude Desktop and Claude Code launch (mcp/bridge.rs). It relays to the
    // running app and never starts the app itself.
    let args: Vec<String> = std::env::args().collect();
    if climbos_mac_lib::mcp::bridge::wanted(&args) {
        std::process::exit(climbos_mac_lib::mcp::bridge::main());
    }
    climbos_mac_lib::run()
}
