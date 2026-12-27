part of '../pulso_sdk.dart';

/// A survey the app may show, from [Pulso.surveys] or a [Pulso.onSurvey] listener. The app draws it
/// and reports [Pulso.surveyShown], [Pulso.dismissSurvey] or [Pulso.completeSurvey].
class PulsoSurvey {
  final String id, name;

  /// Event name that opens the survey, or null when the app may show it at any time.
  final String? trigger;

  /// Questions in the order to show them.
  final List<PulsoSurveyQuestion> questions;
  const PulsoSurvey(
      {required this.id,
      required this.name,
      this.trigger,
      required this.questions});

  /// Decodes a delivered survey leniently, so a newer server never breaks an older app: questions of
  /// an unknown type are skipped, and the whole survey is skipped when one of them is required or
  /// when no question is left.
  static PulsoSurvey? _parse(Object? json) {
    if (json is! Map) return null;
    final id = json['id'], raw = json['questions'];
    if (id is! String || id.isEmpty || raw is! List) return null;
    final questions = <PulsoSurveyQuestion>[];
    for (final item in raw) {
      final question = PulsoSurveyQuestion._parse(item);
      if (question != null) {
        questions.add(question);
      } else if (item is Map && item['required'] == true) {
        return null;
      }
    }
    if (questions.isEmpty) return null;
    final name = json['name'], trigger = json['trigger'];
    return PulsoSurvey(
        id: id,
        name: name is String ? name : '',
        trigger: trigger is String ? trigger : null,
        questions: questions);
  }
}

enum PulsoSurveyQuestionType {
  /// A whole number from 1 to 5.
  rating,

  /// A whole number from 0 to 10.
  nps,

  /// One of the choices.
  single,

  /// One or more of the choices.
  multiple,

  /// Free text, 1 to 2000 characters.
  text
}

class PulsoSurveyQuestion {
  final String id, prompt;
  final PulsoSurveyQuestionType type;
  final bool required;

  /// Choices of single and multiple questions, empty for the other types.
  final List<String> choices;

  /// Labels for the ends of a rating or NPS scale.
  final String? lowLabel, highLabel;
  const PulsoSurveyQuestion(
      {required this.id,
      required this.type,
      required this.prompt,
      this.required = false,
      this.choices = const [],
      this.lowLabel,
      this.highLabel});

  static PulsoSurveyQuestion? _parse(Object? json) {
    if (json is! Map) return null;
    final id = json['id'], prompt = json['prompt'], rawType = json['type'];
    final type = rawType is String
        ? PulsoSurveyQuestionType.values.asNameMap()[rawType]
        : null;
    if (id is! String || prompt is! String || type == null) return null;
    final withChoices = type == PulsoSurveyQuestionType.single ||
        type == PulsoSurveyQuestionType.multiple;
    final rawChoices = json['choices'];
    final choices = rawChoices is List
        ? rawChoices.whereType<String>().toList()
        : const <String>[];
    if (withChoices && choices.isEmpty) return null;
    final low = json['lowLabel'], high = json['highLabel'];
    return PulsoSurveyQuestion(
        id: id,
        type: type,
        prompt: prompt,
        required: json['required'] == true,
        choices: withChoices ? choices : const [],
        lowLabel: low is String ? low : null,
        highLabel: high is String ? high : null);
  }
}

/// A random version 4 UUID, the ID of a survey outcome.
String _uuid() {
  final b = List<int>.generate(16, (_) => _rng.nextInt(256));
  b[6] = (b[6] & 0x0f) | 0x40;
  b[8] = (b[8] & 0x3f) | 0x80;
  final h = b.map((x) => x.toRadixString(16).padLeft(2, '0')).join();
  return '${h.substring(0, 8)}-${h.substring(8, 12)}-${h.substring(12, 16)}-'
      '${h.substring(16, 20)}-${h.substring(20)}';
}

/// Fetches surveys, opens them when their trigger event is recorded and queues their outcomes.
extension _SurveyDelivery on Pulso {
  bool get _surveysFresh => _surveysAt != 0 && _now() - _surveysAt < 300000;

  List<PulsoSurvey> get _eligibleSurveys => _access.surveys && !_closed
      ? _surveyCache.where((s) => !_surveysDone.contains(s.id)).toList()
      : const [];

  void _dropSurveys() {
    _surveyEpoch++;
    _surveyCache = const [];
    _surveysAt = 0;
    _surveysFailedAt = 0;
  }

  Future<void> _loadSurveys() {
    final running = _surveyFetch;
    if (running != null && _surveyFetchEpoch == _surveyEpoch) return running;
    final epoch = _surveyEpoch;
    late final Future<void> fetch;
    fetch = _fetchSurveys(epoch).whenComplete(() {
      if (identical(_surveyFetch, fetch)) _surveyFetch = null;
    });
    _surveyFetch = fetch;
    _surveyFetchEpoch = epoch;
    return fetch;
  }

  Future<void> _fetchSurveys(int epoch) async {
    final user = _user;
    try {
      final data = await _post('surveys', {
        'platform': platform,
        if (appVersion != null) 'appVersion': appVersion,
        if (user != null) 'userId': user,
        'anonymousId': _anonymous
      });
      final list = data['surveys'];
      if (list is! List) throw StateError('Invalid surveys');
      if (epoch != _surveyEpoch || !_access.surveys || _closed) return;
      _surveyCache =
          list.map(PulsoSurvey._parse).whereType<PulsoSurvey>().toList();
      _surveysAt = _now();
      _surveysFailedAt = 0;
    } catch (_) {
      // Keep the previous cache.
      if (epoch == _surveyEpoch) _surveysFailedAt = _now();
    }
  }

  Future<void> _fireSurvey(String name) async {
    if (!_access.surveys || _closed || _surveyListeners.isEmpty) return;
    // After a failed fetch, events wait a minute before fetching again, so offline apps don't retry
    // on every event. The previous cache still answers.
    final backoff = _surveysFailedAt != 0 && _now() - _surveysFailedAt < 60000;
    if (!_surveysFresh && (!backoff || _surveyFetch != null))
      await _loadSurveys();
    if (!_access.surveys || _closed) return;
    for (final survey in _eligibleSurveys) {
      if (survey.trigger != name || _surveysTriggered.contains(survey.id))
        continue;
      _surveysTriggered.add(survey.id);
      for (final listener in _surveyListeners.values.toList()) {
        try {
          listener(survey);
        } catch (_) {}
      }
      return;
    }
  }

  Future<void> _surveyOutcome(String id, String kind,
      [Map<String, Object>? answers]) async {
    if (!_access.surveys || _closed || id.isEmpty || id.length > 100) return;
    final Data item;
    try {
      item = jsonDecode(jsonEncode({
        'id': _uuid(),
        'surveyId': id,
        'kind': kind,
        'ts': _now(),
        'platform': platform,
        if (appVersion != null) 'appVersion': appVersion,
        'anonymousId': _anonymous,
        'sessionId': _session,
        if (_user != null) 'userId': _user,
        if (answers != null) 'answers': answers
      })) as Data;
    } on JsonUnsupportedObjectError {
      throw ArgumentError('Invalid survey answers');
    }
    // Completed and dismissed surveys are never offered again, even before the server knows.
    if (kind != 'shown') _surveysDone.add(id);
    _surveyOutbox.add(item);
    if (_surveyOutbox.length > 50) _surveyOutbox.removeAt(0);
    _saveSurveys();
    await flush();
    // A flush that was already running may have passed the outbox.
    if (_surveyOutbox.isNotEmpty && !_closed) _schedule();
  }
}
