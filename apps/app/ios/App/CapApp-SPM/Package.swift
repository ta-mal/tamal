// swift-tools-version: 5.9
import PackageDescription

// DO NOT MODIFY THIS FILE - managed by Capacitor CLI commands
let package = Package(
    name: "CapApp-SPM",
    platforms: [.iOS(.v15)],
    products: [
        .library(
            name: "CapApp-SPM",
            targets: ["CapApp-SPM"])
    ],
    dependencies: [
        .package(url: "https://github.com/ionic-team/capacitor-swift-pm.git", exact: "8.6.3"),
        .package(name: "CapacitorCommunitySqlite", path: "../../../../../node_modules/.pnpm/@capacitor-community+sqlite@8.1.1_@capacitor+core@8.6.3/node_modules/@capacitor-community/sqlite"),
        .package(name: "TamalCapacitorDevice", path: "../../../node_modules/@tamal/capacitor-device"),
        .package(name: "TamalCapacitorPrinter", path: "../../../node_modules/@tamal/capacitor-printer")
    ],
    targets: [
        .target(
            name: "CapApp-SPM",
            dependencies: [
                .product(name: "Capacitor", package: "capacitor-swift-pm"),
                .product(name: "Cordova", package: "capacitor-swift-pm"),
                .product(name: "CapacitorCommunitySqlite", package: "CapacitorCommunitySqlite"),
                .product(name: "TamalCapacitorDevice", package: "TamalCapacitorDevice"),
                .product(name: "TamalCapacitorPrinter", package: "TamalCapacitorPrinter")
            ]
        )
    ]
)
