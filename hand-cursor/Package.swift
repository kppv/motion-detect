// swift-tools-version:5.10
import PackageDescription

let package = Package(
    name: "HandCursor",
    platforms: [.macOS(.v14)],
    targets: [
        .executableTarget(
            name: "HandCursor",
            path: "Sources/HandCursor",
            linkerSettings: [
                .linkedFramework("AVFoundation"),
                .linkedFramework("Vision"),
                .linkedFramework("AppKit"),
            ]
        ),
    ]
)
