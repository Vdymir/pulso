// swift-tools-version: 5.9
import PackageDescription

let package = Package(
  name: "Pulso", platforms: [.iOS(.v15), .macOS(.v12), .tvOS(.v15), .watchOS(.v8)],
  products: [.library(name: "Pulso", targets: ["Pulso"])],
  targets: [.target(name: "Pulso"), .testTarget(name: "PulsoTests", dependencies: ["Pulso"])])
