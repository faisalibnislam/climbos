import Foundation
import Security

/// climbOS 1.5.14 and older was a different app: outreach and leads, with a database that could reach tens of
/// gigabytes. Version 1.6.0 replaced it and reads none of that, so it deletes it once, without asking (the owner's
/// decision, 2026-12-19). The sandbox allows exactly these paths; Config/climbOS.entitlements holds the same list.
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
    static func remove(from home: URL) -> [String] {
        paths.filter { path in
            let item = home.appending(path: path)
            // A link could lead anywhere, so only the link itself would go. The old app made none of these as links.
            guard (try? FileManager.default.attributesOfItem(atPath: item.path(percentEncoded: false))) != nil else { return false }
            do { try FileManager.default.removeItem(at: item); return false } catch { return true }
        }
    }

    /// Runs once, after the update. Tries again at the next launch if something couldn't be deleted.
    @MainActor static func removeOnce(defaults: UserDefaults = .standard) {
        guard !defaults.bool(forKey: doneKey), let home = realHome else { return }
        Task.detached(priority: .utility) {
            let left = remove(from: home)
            removeKeychainItems()
            if left.isEmpty { await MainActor.run { UserDefaults.standard.set(true, forKey: doneKey) } }
        }
    }

    /// The person's home folder. In the sandbox, `NSHomeDirectory()` is the app's container.
    private static var realHome: URL? {
        guard let entry = getpwuid(getuid()), let dir = entry.pointee.pw_dir else { return nil }
        return URL(filePath: String(cString: dir), directoryHint: .isDirectory)
    }

    private static func removeKeychainItems() {
        for service in keychainServices {
            let query = [kSecClass: kSecClassGenericPassword, kSecAttrService: service, kSecMatchLimit: kSecMatchLimitAll] as CFDictionary
            SecItemDelete(query)
        }
    }
}
