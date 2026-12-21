import Foundation

/// A survey the app may show, from `surveys()` or an `onSurvey` listener. The app draws it and reports
/// `surveyShown`, `dismissSurvey` or `completeSurvey`.
public struct PulsoSurvey: Sendable, Equatable, Identifiable {
  public let id: String
  public let name: String
  /// Event name that opens the survey, or nil when the app may show it at any time.
  public let trigger: String?
  /// Questions in the order to show them.
  public let questions: [PulsoSurveyQuestion]
  public init(id: String, name: String, trigger: String? = nil, questions: [PulsoSurveyQuestion]) {
    self.id = id
    self.name = name
    self.trigger = trigger
    self.questions = questions
  }
}

public enum PulsoSurveyQuestionType: String, Sendable {
  /// A whole number from 1 to 5.
  case rating
  /// A whole number from 0 to 10.
  case nps
  /// One of `choices`.
  case single
  /// One or more of `choices`.
  case multiple
  /// Free text, 1 to 2000 characters.
  case text
}

public struct PulsoSurveyQuestion: Sendable, Equatable, Identifiable {
  public let id: String
  public let type: PulsoSurveyQuestionType
  public let prompt: String
  public let required: Bool
  /// Choices of `single` and `multiple` questions, empty for the other types.
  public let choices: [String]
  /// Labels for the ends of a `rating` or `nps` scale.
  public let lowLabel: String?
  public let highLabel: String?
  public init(
    id: String, type: PulsoSurveyQuestionType, prompt: String, required: Bool = false,
    choices: [String] = [], lowLabel: String? = nil, highLabel: String? = nil
  ) {
    self.id = id
    self.type = type
    self.prompt = prompt
    self.required = required
    self.choices = choices
    self.lowLabel = lowLabel
    self.highLabel = highLabel
  }
}

/// One answer of `completeSurvey`, keyed by question ID: `.number` for rating and nps, `.text` for
/// single and text, `.choices` for multiple.
public enum PulsoSurveyAnswer: Sendable, Equatable {
  case number(Int)
  case text(String)
  case choices([String])
  var json: Any {
    switch self {
    case .number(let value): return value
    case .text(let value): return value
    case .choices(let values): return values
    }
  }
}

extension PulsoSurvey {
  /// Decodes a delivered survey leniently, so a newer server never breaks an older app: questions of
  /// an unknown type are skipped, and the whole survey is skipped when one of them is required or when
  /// no question is left.
  init?(json: Properties) {
    guard let id = json["id"] as? String, !id.isEmpty, let raw = json["questions"] as? [Any] else {
      return nil
    }
    var questions: [PulsoSurveyQuestion] = []
    for item in raw {
      let object = item as? Properties ?? [:]
      if let question = PulsoSurveyQuestion(json: object) {
        questions.append(question)
      } else if object["required"] as? Bool == true {
        return nil
      }
    }
    guard !questions.isEmpty else { return nil }
    self.init(
      id: id, name: json["name"] as? String ?? "", trigger: json["trigger"] as? String,
      questions: questions)
  }
}

extension PulsoSurveyQuestion {
  init?(json: Properties) {
    guard let id = json["id"] as? String, let prompt = json["prompt"] as? String,
      let type = (json["type"] as? String).flatMap(PulsoSurveyQuestionType.init(rawValue:))
    else { return nil }
    let choices = json["choices"] as? [String] ?? []
    if (type == .single || type == .multiple) && choices.isEmpty { return nil }
    self.init(
      id: id, type: type, prompt: prompt, required: json["required"] as? Bool ?? false,
      choices: type == .single || type == .multiple ? choices : [],
      lowLabel: json["lowLabel"] as? String, highLabel: json["highLabel"] as? String)
  }
}
