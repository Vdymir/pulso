import Foundation

// Fetches surveys, opens them when their trigger event is recorded and queues their outcomes.
extension Pulso {
  /// Survey outcomes waiting to be sent.
  public var pendingSurveyResponses: Int { surveyOutbox.count }
  /// Surveys this person may see now, without those completed or dismissed on this device. Uses a cache
  /// of up to 5 minutes. Empty without analytics consent or after `close()`.
  public func surveys() async -> [PulsoSurvey] {
    guard access.surveys && !closed else { return [] }
    if !surveysFresh { await loadSurveys() }
    return eligibleSurveys
  }
  /// Call `handler` with the first eligible survey whose trigger is an event this client records. Each
  /// survey fires at most once per process, only with analytics consent. Keep the token to remove it.
  public func onSurvey(_ handler: @escaping @Sendable (PulsoSurvey) -> Void) -> UUID {
    let token = UUID()
    if !closed { surveyListeners[token] = handler }
    return token
  }
  public func removeSurveyListener(_ token: UUID) { surveyListeners[token] = nil }
  /// Record that the app displayed the survey. It is still offered later.
  public func surveyShown(_ id: String) async { await surveyOutcome(id, "shown") }
  /// Record that the person closed the survey without finishing it. It is never offered again.
  public func dismissSurvey(_ id: String) async { await surveyOutcome(id, "dismissed") }
  /// Record the answers, keyed by question ID. The survey is never offered again.
  public func completeSurvey(_ id: String, answers: [String: PulsoSurveyAnswer]) async {
    await surveyOutcome(id, "completed", answers: answers)
  }
  /// Treat the cached surveys as stale (tests).
  func expireSurveyCache() { surveysAt = nil }
  private var surveysFresh: Bool {
    surveysAt.map { Date().timeIntervalSince($0) < Self.surveyTTL } ?? false
  }
  private var eligibleSurveys: [PulsoSurvey] {
    access.surveys && !closed ? surveyCache.filter { !surveysDone.contains($0.id) } : []
  }
  func dropSurveys() {
    surveyEpoch += 1
    surveyCache = []
    surveysAt = nil
    surveysFailedAt = nil
  }
  private func loadSurveys() async {
    if let running = surveyFetch, surveyFetchEpoch == surveyEpoch { return await running.value }
    let epoch = surveyEpoch
    let task = Task { await self.fetchSurveys(epoch) }
    surveyFetch = task
    surveyFetchEpoch = epoch
    await task.value
  }
  private func fetchSurveys(_ epoch: Int) async {
    defer { if surveyFetchEpoch == epoch { surveyFetch = nil } }
    var body: Properties = ["platform": platform, "anonymousId": anonymous]
    body["appVersion"] = appVersion
    body["userId"] = user
    do {
      guard let list = try await post("surveys", body)["surveys"] as? [Any] else {
        throw URLError(.cannotParseResponse)
      }
      guard epoch == surveyEpoch && access.surveys && !closed else { return }
      surveyCache = list.compactMap { ($0 as? Properties).flatMap(PulsoSurvey.init(json:)) }
      surveysAt = Date()
      surveysFailedAt = nil
    } catch {
      // Keep the previous cache.
      if epoch == surveyEpoch { surveysFailedAt = Date() }
    }
  }
  func surveyTrigger(_ name: String) {
    guard access.surveys && !closed && !surveyListeners.isEmpty else { return }
    Task { await self.fireSurvey(name) }
  }
  private func fireSurvey(_ name: String) async {
    guard access.surveys && !closed && !surveyListeners.isEmpty else { return }
    // After a failed fetch, events wait a minute before fetching again, so offline apps don't retry
    // on every event. The previous cache still answers.
    let backoff = surveysFailedAt.map { Date().timeIntervalSince($0) < 60 } ?? false
    if !surveysFresh && (!backoff || surveyFetch != nil) { await loadSurveys() }
    guard access.surveys && !closed,
      let survey = eligibleSurveys.first(where: {
        $0.trigger == name && !surveysTriggered.contains($0.id)
      })
    else { return }
    surveysTriggered.insert(survey.id)
    for listener in surveyListeners.values { listener(survey) }
  }
  private func surveyOutcome(
    _ id: String, _ kind: String, answers: [String: PulsoSurveyAnswer]? = nil
  ) async {
    guard access.surveys && !closed && !id.isEmpty && id.utf16.count <= 100 else { return }
    var item: Properties = [
      "id": UUID().uuidString, "surveyId": id, "kind": kind,
      "ts": Int64(Date().timeIntervalSince1970 * 1000), "platform": platform,
      "anonymousId": anonymous, "sessionId": session,
    ]
    item["appVersion"] = appVersion
    item["userId"] = user
    item["answers"] = answers?.mapValues(\.json)
    // Completed and dismissed surveys are never offered again, even before the server knows.
    if kind != "shown" { surveysDone.insert(id) }
    surveyOutbox.append(item)
    if surveyOutbox.count > 50 { surveyOutbox.removeFirst() }
    persistSurveys()
    await flush()
  }
}
