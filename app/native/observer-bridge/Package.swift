// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "observer-bridge",
    platforms: [.macOS(.v14)],
    targets: [
        .executableTarget(
            name: "observer-bridge",
            linkerSettings: [
                .linkedFramework("ApplicationServices"),
                .linkedFramework("AppKit"),
                .linkedFramework("CoreGraphics"),
                .linkedFramework("CryptoKit"),
                .linkedFramework("ImageIO"),
                .linkedFramework("ScreenCaptureKit")
            ]
        )
    ]
)
