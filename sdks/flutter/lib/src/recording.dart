part of '../pulso_sdk.dart';

extension _PulsoRecording on Pulso {
  void _record(String kind,
      [Data fields = const {}, bool native = false, bool sample = true]) {
    if (!_access.allows(kind) || _closed) return;
    if (sample &&
        kind == 'track' &&
        _rng.nextDouble() >= (_rates[fields['name']] ?? 1)) return;
    // Reports of an earlier process never belong to the current session.
    final detached = native || fields['fatal'] == true;
    final named = !detached && _access.identity;
    if (!detached && _enabled && _started == null) {
      _started = _now();
      _record('session_start');
    }
    final event = {
      'kind': kind,
      'id': _id(),
      'ts': _now(),
      if (named) ...{
        'anonymousId': _anonymous,
        if (_enabled) 'sessionId': _session,
        if (_user != null) 'userId': _user
      },
      if (kind == 'error' && named) 'breadcrumbs': _crumbs,
      'ctx': _context,
      ...fields
    };
    try {
      if (_filter?.call(event) == false) return;
      final raw = jsonEncode(event);
      if (utf8.encode(raw).length > 18000) return;
      _queue.add(_redact(jsonDecode(raw)) as Data);
      if (_debug || kind == 'error') _history.add(_queue.last);
      if (_history.length > 50) _history.removeAt(0);
    } catch (_) {
      return;
    }
    if (_queue.length > 500) _queue.removeAt(0);
    _saveQueue();
    _schedule();
    final name = fields['name'];
    if (kind == 'track' && name is String && _surveyListeners.isNotEmpty)
      unawaited(Future.microtask(() => _fireSurvey(name)));
  }
}
