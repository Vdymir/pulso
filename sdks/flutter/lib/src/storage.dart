part of '../pulso_sdk.dart';

/// The state that survives a restart.
extension _Storage on Pulso {
  void _restoreConsent() {
    try {
      _feedback.addAll(
          (jsonDecode(_storage.getString('$_key.feedback') ?? '[]') as List)
              .cast<Data>());
    } catch (_) {}
    try {
      _surveyOutbox.addAll(
          (jsonDecode(_storage.getString('$_key.surveyOutbox') ?? '[]') as List)
              .cast<Data>());
    } catch (_) {}
    _surveysDone.addAll(_storage.getStringList('$_key.surveysDone') ?? []);
    final mask = _storage.getInt('$_key.consent') ?? 7;
    configureConsent(
        analytics: mask & 1 != 0,
        crashes: mask & 2 != 0,
        performance: mask & 4 != 0);
  }

  void _save() {
    unawaited(_storage.setString(_key, jsonEncode(_queue)));
    unawaited(_storage.setString('$_key.feedback', jsonEncode(_feedback)));
  }

  void _saveSurveys() {
    unawaited(
        _storage.setString('$_key.surveyOutbox', jsonEncode(_surveyOutbox)));
    unawaited(_storage.setStringList(
        '$_key.surveysDone', _surveysDone.toList()..sort()));
  }
}
