// swift-tools-version: 6.2
import PackageDescription

let package = Package(
    name: "WebGradeKit",
    platforms: [.macOS(.v26)],
    products: [.library(name: "WebGradeKit", targets: ["WebGradeKit"])],
    targets: [
        .target(name: "WebGradeKit"),
        .testTarget(name: "WebGradeKitTests", dependencies: ["WebGradeKit"]),
    ]
)
