// What this Mac can do right now, for local compute (docs/local-compute-plan.md, "Mac capabilities" and the idle
// rule): time since the last input (IOHIDSystem's HIDIdleTime), the power source and battery, Low Power Mode, the
// thermal state, whether the lid is closed, and whether the network is metered or constrained (NWPathMonitor, the
// same framework the updater's networking uses). Every read is cheap (an IORegistry property, a ProcessInfo flag,
// or the last path the monitor reported), so the shell polls them often. src-tauri/src/compute.rs calls the
// @_cdecl functions below; build.rs compiles this file into its own static library.
import Foundation
import IOKit
import IOKit.ps
import Network

/// Registry entries looked up once and kept (each lookup walks the registry; reading a property doesn't).
private final class Entries: @unchecked Sendable {
    let lock = NSLock()
    var hid: io_registry_entry_t = 0
    var root: io_registry_entry_t = 0
}

private let entries = Entries()

/// Nanoseconds since the last keyboard, mouse or trackpad input; UInt64.max when macOS doesn't say.
@_cdecl("climbos_cap_hid_idle_ns")
public func climbosCapHidIdleNs() -> UInt64 {
    entries.lock.lock()
    defer { entries.lock.unlock() }
    if entries.hid == 0 {
        entries.hid = IOServiceGetMatchingService(kIOMainPortDefault, IOServiceMatching("IOHIDSystem"))
        if entries.hid == 0 { return UInt64.max }
    }
    guard let prop = IORegistryEntryCreateCFProperty(entries.hid, "HIDIdleTime" as CFString, kCFAllocatorDefault, 0)?.takeRetainedValue() else {
        return UInt64.max
    }
    if let n = prop as? NSNumber { return n.uint64Value }
    if let d = prop as? Data, d.count >= 8 { return d.withUnsafeBytes { $0.loadUnaligned(as: UInt64.self) } }
    return UInt64.max
}

/// -1 when there is no lid (or macOS doesn't say), 0 open, 1 closed.
@_cdecl("climbos_cap_lid")
public func climbosCapLid() -> Int32 {
    entries.lock.lock()
    defer { entries.lock.unlock() }
    if entries.root == 0 {
        entries.root = IOServiceGetMatchingService(kIOMainPortDefault, IOServiceMatching("IOPMrootDomain"))
        if entries.root == 0 { return -1 }
    }
    guard let v = IORegistryEntryCreateCFProperty(entries.root, "AppleClamshellState" as CFString, kCFAllocatorDefault, 0)?.takeRetainedValue() as? Bool else {
        return -1
    }
    return v ? 1 : 0
}

/// Bits 0-1: the source (0 unknown, 1 AC, 2 battery, 3 UPS). Bits 8-15: battery percent + 1 (0 when there's none).
@_cdecl("climbos_cap_power")
public func climbosCapPower() -> Int32 {
    guard let info = IOPSCopyPowerSourcesInfo()?.takeRetainedValue() else { return 0 }
    var source: Int32 = 0
    if let type = IOPSGetProvidingPowerSourceType(info)?.takeUnretainedValue() as String? {
        switch type {
        case "AC Power": source = 1
        case "Battery Power": source = 2
        case "UPS Power": source = 3
        default: source = 0
        }
    }
    var percent: Int32 = 0
    if let list = IOPSCopyPowerSourcesList(info)?.takeRetainedValue() as? [CFTypeRef] {
        for ps in list {
            guard let d = IOPSGetPowerSourceDescription(info, ps)?.takeUnretainedValue() as? [String: Any],
                  let current = d["Current Capacity"] as? Int, let max = d["Max Capacity"] as? Int, max > 0
            else { continue }
            percent = Int32(Swift.min(100, Swift.max(0, current * 100 / max))) + 1
            break
        }
    }
    return source | (percent << 8)
}

/// ProcessInfo's thermal state: 0 nominal, 1 fair, 2 serious, 3 critical.
@_cdecl("climbos_cap_thermal")
public func climbosCapThermal() -> Int32 {
    Int32(ProcessInfo.processInfo.thermalState.rawValue)
}

@_cdecl("climbos_cap_low_power")
public func climbosCapLowPower() -> Bool {
    ProcessInfo.processInfo.isLowPowerModeEnabled
}

private final class NetState: @unchecked Sendable {
    let lock = NSLock()
    var bits: Int32 = 0
    var monitor: NWPathMonitor?
}

private let net = NetState()

/// Bits: 8 known, 1 online, 2 expensive (metered: cellular, a phone's hotspot), 4 constrained (Low Data Mode).
/// 0 until the monitor's first answer, which comes a moment after the first call.
@_cdecl("climbos_cap_network")
public func climbosCapNetwork() -> Int32 {
    net.lock.lock()
    defer { net.lock.unlock() }
    if net.monitor == nil {
        let m = NWPathMonitor()
        m.pathUpdateHandler = { path in
            var b: Int32 = 8
            if path.status == .satisfied { b |= 1 }
            if path.isExpensive { b |= 2 }
            if path.isConstrained { b |= 4 }
            net.lock.lock()
            net.bits = b
            net.lock.unlock()
        }
        m.start(queue: DispatchQueue(label: "app.climbos.network-path"))
        net.monitor = m
    }
    return net.bits
}
