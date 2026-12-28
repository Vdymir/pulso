import Foundation

/// The release and deployment this copy of the app belongs to, sent with every event. Leave out what the
/// app cannot know: a missing value is stored as unknown, never guessed. Values are trimmed, and one that
/// is empty, longer than 80 characters or has square brackets or control characters is left out.
public struct PulsoDeployment: Sendable {
  /// Your name for the logical release, shared by all its builds and deployments.
  public let releaseId: String?
  /// The one rollout that delivered this copy, as your CI or host names it.
  public let deploymentId: String?
  /// Where it was deployed, such as `production` or `preview`. Not the environment of purchases.
  public let environment: String?

  public init(releaseId: String? = nil, deploymentId: String? = nil, environment: String? = nil) {
    self.releaseId = Self.known(releaseId)
    self.deploymentId = Self.known(deploymentId)
    self.environment = Self.known(environment)
  }

  /// A cut ID could name another release, so a value that does not fit is dropped rather than shortened.
  private static func known(_ value: String?) -> String? {
    guard let text = value?.trimmingCharacters(in: .whitespacesAndNewlines), !text.isEmpty,
      text.utf16.count <= 80,
      !text.unicodeScalars.contains(where: { $0.value < 0x20 || "[]\u{7F}".unicodeScalars.contains($0) })
    else { return nil }
    return text
  }

  var context: Properties {
    var c: Properties = [:]
    c["releaseId"] = releaseId
    c["deploymentId"] = deploymentId
    c["environment"] = environment
    return c
  }
}
