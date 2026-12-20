import Foundation
import Security

/// climbOS 1.5.14 and older was a different app: outreach and leads, with a database that could reach tens of
/// gigabytes. Version 1.6.0 replaced it and reads none of that, so it deletes it once, without asking (the owner's
/// decision, 2026-12-19).
enum OldData {
    static let paths = [
        "Library/Application Support/app.climbos.climbOS",
        "Library/Caches/app.climbos.climbOS",
        "Library/HTTPStorages/app.climbos.climbOS",
        "Library/HTTPStorages/app.climbos.climbOS.binarycookies",
        "Library/LaunchAgents/climbOS.plist",
        "Library/Logs/app.climbos.climbOS",
        "Library/Preferences/app.climbos.climbOS.plist",
        "Library/WebKit/app.climbos.climbOS",
    ]
    private static let keychainServices = ["app.climbos.climbOS.db-connections", "app.climbos.climbOS.db-passwords"]
    private static let doneKey = "removedOldData"

    /// Deletes what is left of the old app in `home`. Returns the paths it couldn't delete.
    static func remove(from home: URL, keeping: String? = nil) -> [String] {
        paths.filter { path in
            if let keeping, path.hasPrefix(keeping) { return false }
            let item = home.appending(path: path)
            // A link could lead anywhere, so only the link itself would go. The old app made none of these as links.
            guard (try? FileManager.default.attributesOfItem(atPath: item.path(percentEncoded: false))) != nil else { return false }
            do { try FileManager.default.removeItem(at: item); return false } catch { return true }
        }
    }

    /// Runs once, at the first launch after the update and before anything writes to these folders, which have this app's names too.
    /// Big folders are moved aside at once and deleted in the background.
    @MainActor static func removeOnce(defaults: UserDefaults = .standard, home: URL = .homeDirectory) {
        guard !defaults.bool(forKey: doneKey) else { return }
        if let id = Bundle.main.bundleIdentifier { defaults.removePersistentDomain(forName: id) }
        let files = FileManager.default, aside = home.appending(path: "Library/Caches/climbOS-old-\(UUID().uuidString)", directoryHint: .isDirectory)
        try? files.createDirectory(at: aside, withIntermediateDirectories: true)
        for (n, path) in paths.enumerated() where !path.hasSuffix(".plist") || path.contains("LaunchAgents") {
            try? files.moveItem(at: home.appending(path: path), to: aside.appending(path: "\(n)"))
        }
        let left = remove(from: home, keeping: "Library/Preferences/")
        removeKeychainItems()
        if left.isEmpty { defaults.set(true, forKey: doneKey) } // otherwise it tries again at the next launch
        Task.detached(priority: .utility) { try? FileManager.default.removeItem(at: aside) }
    }

    private static func removeKeychainItems() {
        for service in keychainServices {
            let query = [kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecMatchLimit: kSecMatchLimitAll] as CFDictionary
            SecItemDelete(query)
        }
    }
}
