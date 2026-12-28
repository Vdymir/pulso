import XCTest

@testable import Pulso

final class DeploymentTests: XCTestCase {
  func testDropsWhatCannotIdentifyADeployment() {
    XCTAssertNil(PulsoDeployment().releaseId)
    for value in ["", "  ", "[redacted]", "a\nb", String(repeating: "x", count: 81)] {
      XCTAssertNil(PulsoDeployment(releaseId: value).releaseId, value)
    }
    let longest = String(repeating: "x", count: 80)
    let deployment = PulsoDeployment(releaseId: longest, environment: " Producción EU ")
    XCTAssertEqual(
      deployment.context as? [String: String], ["releaseId": longest, "environment": "Producción EU"])
  }
}
