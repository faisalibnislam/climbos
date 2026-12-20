import Combine
import Sparkle

/// Sparkle 2. The feed, the public key and the four-hour check are in Info.plist; updates install themselves.
@MainActor
final class Updates: ObservableObject {
    private let controller: SPUStandardUpdaterController
    @Published private(set) var canCheck = false

    init(starts: Bool) {
        controller = SPUStandardUpdaterController(startingUpdater: starts, updaterDelegate: nil, userDriverDelegate: nil)
        controller.updater.publisher(for: \.canCheckForUpdates).assign(to: &$canCheck)
    }
    func check() { controller.checkForUpdates(nil) }
}
