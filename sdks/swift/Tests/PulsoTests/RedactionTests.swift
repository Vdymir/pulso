import XCTest

@testable import Pulso

final class RedactionTests: XCTestCase {
  private func redact(_ text: String) async throws -> String? {
    let client = try Pulso(
      publicKey: "pk_redaction", endpoint: URL(string: "https://example.invalid")!,
      suite: "pulso.redaction.\(UUID())")
    let clean = await client.redact(["text": text]) as? Properties
    await client.close()
    return clean?["text"] as? String
  }

  func testEmailsAfterAnotherOneOrAWordThatIsNotOne() async throws {
    let first = try await redact("a@b.com1@example.com x@y z@example.com")
    XCTAssertEqual(first, "[email][email] x@y [email]")
    let second = try await redact("<Ana.B+c@mail.example.co.uk>, a@b@c.io")
    XCTAssertEqual(second, "<[email]>, a@[email]")
  }

  func testLongWordsAreReadOnce() async throws {
    let word = String(repeating: "a", count: 600_000) + " @"
    let started = ProcessInfo.processInfo.systemUptime
    let clean = try await redact(word)
    XCTAssertEqual(clean, word)
    XCTAssertLessThan(ProcessInfo.processInfo.systemUptime - started, 5)
  }
}
