// swift-tools-version: 5.9
// Lets Xcode and SwiftPM install the Swift SDK from this repository's address, because they only look for a
// manifest in the root. The SDK lives in sdks/swift, whose own manifest adds the tests. Keep both in step.
import PackageDescription

let package = Package(
  name: "Pulso", platforms: [.iOS(.v15), .macOS(.v12), .tvOS(.v15), .watchOS(.v8)],
  products: [.library(name: "Pulso", targets: ["Pulso"])],
  targets: [.target(name: "Pulso", path: "sdks/swift/Sources/Pulso")])
