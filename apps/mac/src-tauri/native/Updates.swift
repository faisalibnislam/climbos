// Sparkle 2 for climbOS. The feed is climbOS's own appcast, https://updates.climbos.app/appcast.xml (an R2 bucket,
// apps/mac/updates/README.md), set with SUFeedURL in src-tauri/Info.plist next to SUPublicEDKey. Updates are silent:
// Info.plist turns on automatic checks (so Sparkle never asks for permission on first launch), checks every 4 hours,
// and downloads and installs updates by itself; they take effect when climbOS quits or relaunches. "Check for
// Updates…" still shows Sparkle's window. "Get Beta Updates" adds the "beta" channel, saved in UserDefaults under
// climbos.betaUpdates.
//
// build.rs compiles this into a static library; lib.rs (`updates` module) calls the @_cdecl functions below from
// the main thread. Each one also hops to the main thread itself, so a call from elsewhere can't break Sparkle.
import Foundation
import Sparkle

private let betaKey = "climbos.betaUpdates"

private final class Delegate: NSObject, SPUUpdaterDelegate {
    func allowedChannels(for updater: SPUUpdater) -> Set<String> {
        UserDefaults.standard.bool(forKey: betaKey) ? ["beta"] : []
    }
}

@MainActor
private enum Updates {
    static var controller: SPUStandardUpdaterController?
    // The controller keeps only a weak reference to its delegate.
    static var delegate: Delegate?
}

private func onMain<T: Sendable>(_ body: @MainActor () -> T) -> T {
    if Thread.isMainThread {
        return MainActor.assumeIsolated(body)
    }
    return DispatchQueue.main.sync { MainActor.assumeIsolated(body) }
}

/// Starts Sparkle with the Info.plist feed and settings. Returns false if it couldn't start (for example no
/// SUFeedURL or SUPublicEDKey).
@_cdecl("climbos_updates_start")
public func climbosUpdatesStart() -> Bool {
    onMain {
        if Updates.controller != nil { return true }
        let delegate = Delegate()
        let controller = SPUStandardUpdaterController(startingUpdater: false, updaterDelegate: delegate, userDriverDelegate: nil)
        do {
            try controller.updater.start()
        } catch {
            NSLog("climbOS updates didn't start: %@", error.localizedDescription)
            return false
        }
        // Info.plist sets these as defaults; set them here too so a stale preference (for example from an old
        // "Check automatically?" answer) can't turn silent updates off.
        controller.updater.automaticallyChecksForUpdates = true
        controller.updater.automaticallyDownloadsUpdates = true
        Updates.delegate = delegate
        Updates.controller = controller
        return true
    }
}

/// "Check for Updates…"
@_cdecl("climbos_updates_check")
public func climbosUpdatesCheck() {
    onMain {
        guard let controller = Updates.controller, controller.updater.canCheckForUpdates else { return }
        controller.checkForUpdates(nil)
    }
}

/// Whether a check can start now (the updater is running and not already checking).
@_cdecl("climbos_updates_can_check")
public func climbosUpdatesCanCheck() -> Bool {
    onMain { Updates.controller?.updater.canCheckForUpdates ?? false }
}

/// "Get Beta Updates": people who opt in get beta versions as well as stable ones.
@_cdecl("climbos_updates_set_beta")
public func climbosUpdatesSetBeta(_ on: Bool) {
    UserDefaults.standard.set(on, forKey: betaKey)
}

@_cdecl("climbos_updates_beta")
public func climbosUpdatesBeta() -> Bool {
    UserDefaults.standard.bool(forKey: betaKey)
}
