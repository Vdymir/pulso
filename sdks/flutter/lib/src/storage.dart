part of '../pulso_sdk.dart';

/// The encoded copy of each queued event, so that saving the queue only encodes the new ones. Events never
/// change once they are queued.
final _encoded = Expando<String>();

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
    _saveQueue();
    unawaited(_storage.setString('$_key.feedback', jsonEncode(_feedback)));
  }

  /// Saves the same text as `jsonEncode(_queue)`.
  void _saveQueue() {
    final events = _queue.map((e) => _encoded[e] ??= jsonEncode(e));
    unawaited(_storage.setString(_key, '[${events.join(',')}]'));
  }

  void _saveSurveys() {
    unawaited(
        _storage.setString('$_key.surveyOutbox', jsonEncode(_surveyOutbox)));
    unawaited(_storage.setStringList(
        '$_key.surveysDone', _surveysDone.toList()..sort()));
  }
}
