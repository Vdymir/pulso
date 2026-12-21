#if canImport(SwiftUI) && canImport(Combine)
  import Combine
  import Foundation
  import SwiftUI

  /// Texts of `PulsoSurveyView`. Use `.automatic` (English or Spanish from the preferred language),
  /// `.english`, `.spanish`, or build your own from your app's localized strings.
  public struct PulsoSurveyLabels: Sendable {
    public var submit: String
    public var dismiss: String
    /// Shown next to the prompt of a required question.
    public var required: String
    /// Shown under a required question that has no answer after Submit.
    public var requiredError: String
    /// Placeholder of a text question.
    public var textPlaceholder: String
    /// Accessibility label of a scale value, from the value and the highest value: "4 of 5".
    public var scaleValue: @Sendable (Int, Int) -> String
    /// Accessibility hint of a multiple choice question.
    public var multipleHint: String

    public init(
      submit: String, dismiss: String, required: String, requiredError: String,
      textPlaceholder: String, scaleValue: @escaping @Sendable (Int, Int) -> String,
      multipleHint: String
    ) {
      self.submit = submit
      self.dismiss = dismiss
      self.required = required
      self.requiredError = requiredError
      self.textPlaceholder = textPlaceholder
      self.scaleValue = scaleValue
      self.multipleHint = multipleHint
    }

    public static let english = PulsoSurveyLabels(
      submit: "Submit", dismiss: "Not now", required: "Required",
      requiredError: "Please answer this question.", textPlaceholder: "Your answer",
      scaleValue: { value, max in "\(value) of \(max)" }, multipleHint: "Select all that apply.")

    public static let spanish = PulsoSurveyLabels(
      submit: "Enviar", dismiss: "Ahora no", required: "Obligatoria",
      requiredError: "Responde esta pregunta.", textPlaceholder: "Tu respuesta",
      scaleValue: { value, max in "\(value) de \(max)" }, multipleHint: "Elige todas las que apliquen.")

    /// Spanish when the first preferred language is Spanish, English otherwise.
    public static var automatic: PulsoSurveyLabels { labels(for: Locale.preferredLanguages) }

    static func labels(for languages: [String]) -> PulsoSurveyLabels {
      languages.first?.lowercased().hasPrefix("es") == true ? .spanish : .english
    }
  }

  /// How `PulsoSurveyView` ended.
  public enum PulsoSurveyOutcome: Sendable, Equatable {
    case completed([String: PulsoSurveyAnswer])
    case dismissed
  }

  /// State of one survey on screen: the answers, the required check and the outcomes it records. The
  /// view owns one per survey, so `shown` is recorded once however often SwiftUI redraws it.
  @MainActor
  final class PulsoSurveyModel: ObservableObject {
    let survey: PulsoSurvey
    private let client: Pulso
    @Published private(set) var values: [String: PulsoSurveyAnswer] = [:]
    /// Required questions without an answer after the last Submit.
    @Published private(set) var missing: Set<String> = []
    @Published private(set) var outcome: PulsoSurveyOutcome?
    private var reportedShown = false

    init(client: Pulso, survey: PulsoSurvey) {
      self.client = client
      self.survey = survey
    }

    /// The longest text answer the server accepts, in UTF-16 code units.
    static let maxText = 2000

    func number(_ question: PulsoSurveyQuestion) -> Int? {
      if case .number(let value) = values[question.id] { return value }
      return nil
    }
    func text(_ question: PulsoSurveyQuestion) -> String {
      if case .text(let value) = values[question.id] { return value }
      return ""
    }
    func isChosen(_ choice: String, _ question: PulsoSurveyQuestion) -> Bool {
      switch values[question.id] {
      case .text(let value): return value == choice
      case .choices(let values): return values.contains(choice)
      default: return false
      }
    }

    func setNumber(_ value: Int, _ question: PulsoSurveyQuestion) {
      let range = question.type == .nps ? 0...10 : 1...5
      guard outcome == nil, range.contains(value) else { return }
      set(.number(value), question)
    }
    func setText(_ value: String, _ question: PulsoSurveyQuestion) {
      guard outcome == nil else { return }
      set(.text(Self.capped(value)), question)
    }
    /// Keeps whole characters up to `maxText` UTF-16 code units, which is how the server counts text,
    /// so an emoji counts as two or more and is never split.
    static func capped(_ value: String) -> String {
      guard value.utf16.count > maxText else { return value }
      var result = ""
      var units = 0
      for character in value {
        units += character.utf16.count
        if units > maxText { break }
        result.append(character)
      }
      return result
    }
    /// Picks the choice of a single question, or toggles it in a multiple one, keeping the question's order.
    func choose(_ choice: String, _ question: PulsoSurveyQuestion) {
      guard outcome == nil, question.choices.contains(choice) else { return }
      if question.type == .single { return set(.text(choice), question) }
      var chosen = Set(question.choices.filter { isChosen($0, question) })
      if chosen.contains(choice) { chosen.remove(choice) } else { chosen.insert(choice) }
      set(.choices(question.choices.filter(chosen.contains)), question)
    }
    private func set(_ value: PulsoSurveyAnswer, _ question: PulsoSurveyQuestion) {
      values[question.id] = value
      if answer(question) != nil { missing.remove(question.id) }
    }

    /// The answer to send for a question, or nil when it has none: blank text and empty choices count
    /// as skipped, and text is trimmed.
    func answer(_ question: PulsoSurveyQuestion) -> PulsoSurveyAnswer? {
      switch values[question.id] {
      case .number(let value)?: return .number(value)
      case .text(let value)?:
        let trimmed = value.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : .text(trimmed)
      case .choices(let values)?: return values.isEmpty ? nil : .choices(values)
      case nil: return nil
      }
    }
    var answers: [String: PulsoSurveyAnswer] {
      var result: [String: PulsoSurveyAnswer] = [:]
      for question in survey.questions { result[question.id] = answer(question) }
      return result
    }

    /// The outcome call, which runs in the background: the client stores the outcome at once and then
    /// waits for a flush, and the form must not wait for the network to close.
    private var recording: Task<Void, Never>?

    /// Records that the survey is on screen, once.
    func appear() async {
      guard !reportedShown, outcome == nil else { return }
      reportedShown = true
      await client.surveyShown(survey.id)
    }
    /// Checks the required questions and decides the outcome at once; the client records it in the
    /// background. Returns false, and fills `missing`, when a required question has no answer.
    @discardableResult
    func submit() -> Bool {
      guard outcome == nil else { return false }
      missing = Set(survey.questions.filter { $0.required && answer($0) == nil }.map(\.id))
      guard missing.isEmpty else { return false }
      let (id, answers) = (survey.id, self.answers)
      outcome = .completed(answers)
      send { await $0.completeSurvey(id, answers: answers) }
      return true
    }
    /// Decides that the person closed the survey; the client records it in the background. Returns
    /// false, and records nothing, once it completed or was dismissed.
    @discardableResult
    func dismiss() -> Bool {
      guard outcome == nil else { return false }
      outcome = .dismissed
      let id = survey.id
      send { await $0.dismissSurvey(id) }
      return true
    }
    /// Waits until the client recorded the outcome (tests).
    func recorded() async { await recording?.value }

    private func send(_ call: @escaping @Sendable (Pulso) async -> Void) {
      let client = client
      recording = Task { await call(client) }
    }
  }

  /// A ready-to-use form for a `PulsoSurvey`, with every question type, the required check and
  /// accessible controls. It records `surveyShown` once when it appears, and `completeSurvey` or
  /// `dismissSurvey` through the client, which follow analytics consent like the headless calls.
  /// `onFinish` runs as soon as Submit or Not now decides the outcome, while the client records it in
  /// the background: remove the view there. To show it in a sheet, prefer `pulsoSurvey(item:client:)`,
  /// which also records a dismissal when the person swipes the sheet away.
  public struct PulsoSurveyView: View {
    @StateObject private var model: PulsoSurveyModel
    private let labels: PulsoSurveyLabels
    private let onFinish: @MainActor (PulsoSurveyOutcome) -> Void

    public init(
      client: Pulso, survey: PulsoSurvey, labels: PulsoSurveyLabels = .automatic,
      onFinish: @escaping @MainActor (PulsoSurveyOutcome) -> Void = { _ in }
    ) {
      _model = StateObject(wrappedValue: PulsoSurveyModel(client: client, survey: survey))
      self.labels = labels
      self.onFinish = onFinish
    }

    public var body: some View {
      ScrollViewReader { proxy in
        ScrollView {
          VStack(alignment: .leading, spacing: 20) {
            if !model.survey.name.isEmpty {
              Text(model.survey.name).font(.headline).accessibilityAddTraits(.isHeader)
            }
            ForEach(model.survey.questions) { question in
              PulsoSurveyQuestionView(model: model, question: question, labels: labels).id(question.id)
            }
            HStack {
              Button(labels.dismiss) { if model.dismiss() { onFinish(.dismissed) } }
              Spacer()
              Button(labels.submit) {
                if model.submit(), let outcome = model.outcome {
                  onFinish(outcome)
                } else if let first = model.survey.questions.first(where: { model.missing.contains($0.id) }) {
                  withAnimation { proxy.scrollTo(first.id, anchor: .top) }
                }
              }
              .font(.body.weight(.semibold))
            }
            .disabled(model.outcome != nil)
          }
          .padding()
        }
      }
      .task { await model.appear() }
    }
  }

  struct PulsoSurveyQuestionView: View {
    @ObservedObject var model: PulsoSurveyModel
    let question: PulsoSurveyQuestion
    let labels: PulsoSurveyLabels

    var body: some View {
      VStack(alignment: .leading, spacing: 8) {
        HStack(alignment: .firstTextBaseline) {
          Text(question.prompt).font(.body.weight(.medium))
          if question.required {
            Text(labels.required).font(.caption).foregroundColor(.secondary)
          }
        }
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
        input
        if model.missing.contains(question.id) {
          Text(labels.requiredError).font(.caption).foregroundColor(.red)
        }
      }
    }

    @ViewBuilder private var input: some View {
      switch question.type {
      case .rating: scale(1...5)
      case .nps: scale(0...10)
      case .single, .multiple: choices
      case .text: text
      }
    }

    private func scale(_ range: ClosedRange<Int>) -> some View {
      VStack(alignment: .leading, spacing: 4) {
        LazyVGrid(
          columns: Array(repeating: GridItem(.flexible(minimum: 24), spacing: 6), count: min(range.count, 6)),
          spacing: 6
        ) {
          ForEach(Array(range), id: \.self) { value in
            let selected = model.number(question) == value
            Button { model.setNumber(value, question) } label: {
              Text("\(value)").frame(maxWidth: .infinity, minHeight: 32)
                .background(selected ? Color.accentColor : Color.secondary.opacity(0.15))
                .foregroundColor(selected ? .white : .primary)
                .cornerRadius(6)
            }
            .buttonStyle(.plain)
            .accessibilityLabel(scaleLabel(value, range))
            .accessibilityAddTraits(selected ? .isSelected : [])
          }
        }
        if question.lowLabel != nil || question.highLabel != nil {
          HStack {
            Text(question.lowLabel ?? "")
            Spacer()
            Text(question.highLabel ?? "")
          }
          .font(.caption).foregroundColor(.secondary)
          .accessibilityHidden(true)
        }
      }
    }

    /// "9 of 10, Very likely": the scale end labels are read with the values they describe.
    private func scaleLabel(_ value: Int, _ range: ClosedRange<Int>) -> String {
      let base = labels.scaleValue(value, range.upperBound)
      let end = value == range.lowerBound ? question.lowLabel : value == range.upperBound ? question.highLabel : nil
      return end.map { "\(base), \($0)" } ?? base
    }

    private var choices: some View {
      VStack(alignment: .leading, spacing: 6) {
        ForEach(question.choices, id: \.self) { choice in
          let chosen = model.isChosen(choice, question)
          Button { model.choose(choice, question) } label: {
            HStack {
              Image(systemName: icon(chosen)).foregroundColor(chosen ? .accentColor : .secondary)
                .accessibilityHidden(true)
              Text(choice).foregroundColor(.primary)
              Spacer(minLength: 0)
            }
            .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .accessibilityLabel(choice)
          .accessibilityAddTraits(chosen ? .isSelected : [])
          .accessibilityHint(question.type == .multiple ? labels.multipleHint : "")
        }
      }
    }

    private func icon(_ chosen: Bool) -> String {
      question.type == .multiple
        ? (chosen ? "checkmark.square.fill" : "square") : (chosen ? "largecircle.fill.circle" : "circle")
    }

    private var text: some View {
      let binding = Binding(get: { model.text(question) }, set: { model.setText($0, question) })
      return TextField(labels.textPlaceholder, text: binding)
        .accessibilityLabel(question.prompt)
        #if os(iOS) || os(macOS)
          .textFieldStyle(.roundedBorder)
        #endif
    }
  }

  extension View {
    /// Opens the surveys whose trigger the client tracks in a sheet with `PulsoSurveyView`. Swiping the
    /// sheet away dismisses the survey. The listener is removed when this view goes away.
    public func pulsoSurveys(_ client: Pulso, labels: PulsoSurveyLabels = .automatic) -> some View {
      modifier(PulsoSurveyPresenter(client: client, labels: labels))
    }

    /// Shows `item` in a sheet with `PulsoSurveyView` and sets it back to nil when the survey ends.
    /// Swiping the sheet away records a dismissal, so every survey it shows ends completed or
    /// dismissed, never both. `onFinish` runs once the sheet is closed, with the outcome.
    public func pulsoSurvey(
      item: Binding<PulsoSurvey?>, client: Pulso, labels: PulsoSurveyLabels = .automatic,
      onFinish: @escaping @MainActor (PulsoSurveyOutcome) -> Void = { _ in }
    ) -> some View {
      modifier(PulsoSurveySheet(item: item, client: client, labels: labels, onFinish: onFinish))
    }
  }

  /// What the survey sheet decided, kept until the sheet is gone so a swipe can tell whether the
  /// survey still needs a dismissal.
  @MainActor
  final class PulsoSurveySheetState: ObservableObject {
    private(set) var open: PulsoSurvey?
    private var outcome: PulsoSurveyOutcome?
    /// The dismissal a swipe recorded (tests).
    private(set) var recording: Task<Void, Never>?

    /// The form for `survey` is on screen.
    func opened(_ survey: PulsoSurvey) {
      if open?.id != survey.id { outcome = nil }
      open = survey
    }
    /// The form decided its outcome with Submit or Not now.
    func finished(_ outcome: PulsoSurveyOutcome) { self.outcome = outcome }
    /// The sheet is gone. Without an outcome the person swiped it away: record a dismissal. Returns
    /// the outcome, or nil when no form was open.
    func closed(client: Pulso) -> PulsoSurveyOutcome? {
      guard let survey = open else { return nil }
      let result = outcome ?? .dismissed
      if outcome == nil {
        let id = survey.id
        recording = Task { await client.dismissSurvey(id) }
      }
      open = nil
      outcome = nil
      return result
    }
  }

  struct PulsoSurveySheet: ViewModifier {
    @Binding var item: PulsoSurvey?
    let client: Pulso
    let labels: PulsoSurveyLabels
    let onFinish: @MainActor (PulsoSurveyOutcome) -> Void
    @StateObject private var state = PulsoSurveySheetState()

    func body(content: Content) -> some View {
      content.sheet(item: $item, onDismiss: closed) { survey in
        PulsoSurveyView(client: client, survey: survey, labels: labels) { outcome in
          state.finished(outcome)
          item = nil
        }
        .onAppear { state.opened(survey) }
      }
    }

    @MainActor private func closed() {
      if let outcome = state.closed(client: client) { onFinish(outcome) }
    }
  }

  struct PulsoSurveyPresenter: ViewModifier {
    let client: Pulso
    let labels: PulsoSurveyLabels
    @State private var survey: PulsoSurvey?
    /// The survey on screen, until its sheet is gone.
    @State private var presented: PulsoSurvey?

    func body(content: Content) -> some View {
      content
        .task { await listen() }
        .pulsoSurvey(item: $survey, client: client, labels: labels) { _ in presented = nil }
    }

    /// Opens one survey at a time until the view goes away; a survey that fires while another is open
    /// is left for `surveys()`.
    @MainActor private func listen() async {
      var continuation: AsyncStream<PulsoSurvey>.Continuation?
      let stream = AsyncStream<PulsoSurvey> { continuation = $0 }
      let token = await client.onSurvey { [continuation] in continuation?.yield($0) }
      for await next in stream where presented == nil {
        presented = next
        survey = next
      }
      await client.removeSurveyListener(token)
    }
  }
#endif
