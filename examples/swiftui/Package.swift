// swift-tools-version: 5.9
import PackageDescription
let package = Package(name:"Demo",platforms:[.macOS(.v12),.iOS(.v15)],
 dependencies:[.package(name:"Pulso",path:"../../sdks/swift")],
 targets:[.executableTarget(name:"Demo",dependencies:[.product(name:"Pulso",package:"Pulso")])])
