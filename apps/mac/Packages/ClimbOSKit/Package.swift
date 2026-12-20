// swift-tools-version: 6.2
import PackageDescription

let package = Package(
    name: "ClimbOSKit",
    platforms: [.macOS(.v26)],
    products: [.library(name: "ClimbOSKit", targets: ["ClimbOSKit"])],
    targets: [
        .target(name: "ClimbOSKit", resources: [.copy("Resources/report.js")]),
        .testTarget(name: "ClimbOSKitTests", dependencies: ["ClimbOSKit"]),
    ]
)
