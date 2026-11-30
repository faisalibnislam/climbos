// Sparkle 2 for climbOS, the way MaclovingKit's MaclovingUpdates wires it in the Macloving apps: the feed URL comes
// from the updater delegate at run time (Info.plist has SUPublicEDKey and no SUFeedURL), and "Get Beta Updates"
// adds the "beta" channel, saved in UserDefaults under macloving.betaUpdates.
//
// build.rs compiles this into a static library; lib.rs (`updates` module) calls the @_cdecl functions below from
// the main thread. Each one also hops to the main thread itself, so a call from elsewhere can't break Sparkle.
import Foundation
import Sparkle

private let betaKey = "macloving.betaUpdates"

private final class Delegate: NSObject, SPUUpdaterDelegate {
    let feedURL: String

    init(feedURL: String) {
        self.feedURL = feedURL
    }

    func feedURLString(for updater: SPUUpdater) -> String? {
        feedURL
    }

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

/// Starts Sparkle with `feedURL` (UTF-8). Returns false if it couldn't start (for example no SUPublicEDKey).
@_cdecl("climbos_updates_start")
public func climbosUpdatesStart(_ feedURL: UnsafePointer<CChar>) -> Bool {
    let url = String(cString: feedURL)
    return onMain {
        if Updates.controller != nil { return true }
        let delegate = Delegate(feedURL: url)
        let controller = SPUStandardUpdaterController(startingUpdater: false, updaterDelegate: delegate, userDriverDelegate: nil)
        do {
            try controller.updater.start()
        } catch {
            NSLog("climbOS updates didn't start: %@", error.localizedDescription)
            return false
        }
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
