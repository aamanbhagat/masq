// swift-tools-version: 6.0
// Masq's Mac app. Build with the macOS 26.5 SDK (see scripts/build-app.sh): the Command Line Tools ship
// no SwiftUI macro plugin for the 27 SDK.
import PackageDescription

let swift5: [SwiftSetting] = [.swiftLanguageMode(.v5)]

let package = Package(
    name: "Masq",
    platforms: [.macOS(.v15)],
    targets: [
        // Everything that isn't a screen: the core's data, the connection to it, and the flow tree.
        .target(name: "MasqKit", swiftSettings: swift5),
        // The screens and the state behind them.
        .target(name: "MasqUI", dependencies: ["MasqKit"], swiftSettings: swift5),
        .executableTarget(name: "Masq", dependencies: ["MasqUI"], swiftSettings: swift5),
        // Draws every screen to PNG files without opening a window, for review.
        .executableTarget(name: "MasqShots", dependencies: ["MasqUI"], swiftSettings: swift5),
        // The Command Line Tools keep the test macros in a folder the compiler isn't always pointed at.
        .testTarget(name: "MasqKitTests", dependencies: ["MasqKit"], swiftSettings: swift5 + [
            .unsafeFlags(["-plugin-path", "/Library/Developer/CommandLineTools/usr/lib/swift/host/plugins/testing"]),
        ]),
    ]
)
