import Foundation
import XCTest

@testable import Pulso

extension Pulso {
  func pretendLaunch(_ launch: AppLaunch) { appLaunch = launch }
  var starts: [Properties] { events.filter { $0["name"] as? String == "app.start" } }
}

final class AppLaunchTests: XCTestCase {
  func testCountsFromTheProcessAndSaysWhatCameBeforeTheClient() throws {
    let start = try XCTUnwrap(AppLaunch.process(beforeSDK: 800).start(elapsed: 200))
    XCTAssertEqual(start.value, 1000)
    XCTAssertEqual(
      start.attrs as? [String: AnyHashable],
      ["type": "cold", "source": "process", "beforeSdkMs": 800.0])
  }

  func testDecidesWhatTheLaunchCountsFrom() {
    XCTAssertEqual(
      AppLaunch.resolve(age: 800, background: false, prewarmed: false), .process(beforeSDK: 800))
    // iOS prewarmed the process, the system does not tell its age, or the clock went back.
    XCTAssertEqual(AppLaunch.resolve(age: 800, background: false, prewarmed: true), .sdk)
    XCTAssertEqual(AppLaunch.resolve(age: nil, background: false, prewarmed: false), .sdk)
    XCTAssertEqual(AppLaunch.resolve(age: -5, background: false, prewarmed: false), .sdk)
    // Prewarmed and still in the background when the client was created: nobody has opened the app.
    XCTAssertEqual(AppLaunch.resolve(age: 800, background: true, prewarmed: true), .background)
  }

  func testOnlyTheFirstClientOfAProcessCountsFromItsStart() {
    _ = AppLaunch.current()
    XCTAssertEqual(AppLaunch.current(), .sdk)
  }

  func testDropsStartsNobodyWaitedFor() {
    XCTAssertNil(AppLaunch.background.start(elapsed: 200))
    XCTAssertNil(AppLaunch.process(beforeSDK: 179_900).start(elapsed: 200))
    XCTAssertNil(AppLaunch.sdk.start(elapsed: 180_001))
    XCTAssertEqual(AppLaunch.sdk.start(elapsed: 200)?.attrs["source"] as? String, "sdk_init")
  }

  func testABackgroundLaunchIsNotRecordedWhenThePersonOpensTheAppLater() async throws {
    let client = try Pulso(
      publicKey: "pk_demo", endpoint: URL(string: "https://example.invalid")!,
      suite: "pulso.launch.\(UUID())", transport: { _ in throw URLError(.notConnectedToInternet) })
    await client.pretendLaunch(.background)
    await client.markAppReady()
    await client.pretendLaunch(.process(beforeSDK: 800))
    await client.markAppReady()
    let starts = await client.starts
    XCTAssertEqual(starts.count, 0)
    await client.close()
  }
}
