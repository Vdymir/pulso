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
      set(.text(String(value.prefix(Self.maxText))), question)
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

    /// Records that the survey is on screen, once.
    func appear() async {
      guard !reportedShown, outcome == nil else { return }
      reportedShown = true
      await client.surveyShown(survey.id)
    }
    /// Checks the required questions and records the answers. Returns false, and fills `missing`,
    /// when a required question has no answer.
    @discardableResult
    func submit() async -> Bool {
      guard outcome == nil else { return false }
      missing = Set(survey.questions.filter { $0.required && answer($0) == nil }.map(\.id))
      guard missing.isEmpty else { return false }
      let answers = self.answers
      outcome = .completed(answers)
      await client.completeSurvey(survey.id, answers: answers)
      return true
    }
    /// Records that the person closed the survey. Does nothing once it completed or was dismissed.
    func dismiss() async {
      guard outcome == nil else { return }
      outcome = .dismissed
      await client.dismissSurvey(survey.id)
    }
  }

  /// A ready-to-use form for a `PulsoSurvey`, with every question type, the required check and
  /// accessible controls. It records `surveyShown` once when it appears, and `completeSurvey` or
  /// `dismissSurvey` through the client, which follow analytics consent like the headless calls.
  /// `onFinish` runs after the outcome is recorded: remove the view there.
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
              Button(labels.dismiss) { finish { await model.dismiss() } }
              Spacer()
              Button(labels.submit) {
                finish {
                  let sent = await model.submit()
                  if !sent, let first = model.survey.questions.first(where: { model.missing.contains($0.id) }) {
                    withAnimation { proxy.scrollTo(first.id, anchor: .top) }
                  }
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

    private func finish(_ action: @escaping @MainActor () async -> Void) {
      Task { @MainActor in
        let before = model.outcome
        await action()
        if before == nil, let outcome = model.outcome { onFinish(outcome) }
      }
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
  }

  struct PulsoSurveyPresenter: ViewModifier {
    let client: Pulso
    let labels: PulsoSurveyLabels
    /// The survey in the sheet, and whether it already recorded an outcome.
    @State private var survey: PulsoSurvey?
    @State private var presented: PulsoSurvey?
    @State private var recorded = false

    func body(content: Content) -> some View {
      content
        .task { await listen() }
        .sheet(item: $survey, onDismiss: closed) { survey in
          PulsoSurveyView(client: client, survey: survey, labels: labels) { _ in
            recorded = true
            self.survey = nil
          }
        }
    }

    /// Opens one survey at a time until the view goes away; a survey that fires while another is open
    /// is left for `surveys()`.
    @MainActor private func listen() async {
      var continuation: AsyncStream<PulsoSurvey>.Continuation?
      let stream = AsyncStream<PulsoSurvey> { continuation = $0 }
      let token = await client.onSurvey { [continuation] in continuation?.yield($0) }
      for await next in stream where survey == nil && presented == nil {
        presented = next
        recorded = false
        survey = next
      }
      await client.removeSurveyListener(token)
    }

    /// Swiped away before an outcome: the person closed it.
    @MainActor private func closed() {
      if let presented, !recorded {
        let id = presented.id
        Task { await client.dismissSurvey(id) }
      }
      presented = nil
    }
  }
#endif
