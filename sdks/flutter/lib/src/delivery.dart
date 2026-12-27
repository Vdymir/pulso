part of '../pulso_sdk.dart';

/// A response other than 200. It is a [StateError], like other request failures.
class _HttpError extends StateError {
  final int status;
  _HttpError(this.status) : super('HTTP $status');
}

/// Sends the queues in order and respects the pause a `Retry-After` asks for.
extension _Delivery on Pulso {
  /// Waits for the end of a pause when there is one, or [delay].
  void _schedule([Duration delay = const Duration(seconds: 5)]) {
    final pause = _pauseLeft;
    _timer ??= Timer(pause > Duration.zero ? pause : delay, () {
      _timer = null;
      unawaited(flush());
    });
  }

  Duration get _pauseLeft => _pausedUntil - _clock.elapsed;

  /// Honors the `Retry-After` of a throttled upload: whole seconds, one hour at most.
  void _throttle(http.Response response) {
    if (response.statusCode != 429 && response.statusCode != 503) return;
    final value = response.headers['retry-after']?.trim();
    if (value == null || !RegExp(r'^[0-9]+$').hasMatch(value)) return;
    // Too many digits for an int still means a very long time.
    final seconds = min(int.tryParse(value) ?? 3600, 3600);
    final until = _clock.elapsed + Duration(seconds: seconds);
    if (seconds == 0 || until <= _pausedUntil) return;
    _pausedUntil = until;
    // A timer created while this request was in flight does not know about the pause.
    _timer?.cancel();
    _timer = null;
  }

  Future<Data> _post(String route, Data data) async {
    if (!_access.allowsRoute(route) || _closed)
      throw StateError('Pulso disabled');
    final response = await _http
        .post(
            Uri.parse('$endpoint/v1/$route')
                .replace(queryParameters: {'key': publicKey}),
            headers: {'content-type': 'text/plain;charset=UTF-8'},
            body: jsonEncode(data))
        .timeout(const Duration(seconds: 15));
    if (response.statusCode != 200) {
      // Flags and surveys are not limited, so they never start a pause.
      if (route == 'ingest' || route == 'feedback' || route == 'surveys/responses')
        _throttle(response);
      throw _HttpError(response.statusCode);
    }
    return jsonDecode(utf8.decode(response.bodyBytes)) as Data;
  }

  Future<bool> _drain() async {
    // Nothing queued goes out while paused. The remainder is passed on: it may run out meanwhile.
    final pause = _pauseLeft;
    if (pause > Duration.zero) {
      if (!_closed && pending + pendingFeedback + pendingSurveyResponses > 0)
        _schedule(pause);
      return false;
    }
    try {
      while (_access.feedback && !_closed && _feedback.isNotEmpty) {
        final item = _feedback.first;
        final response = await _post('feedback', item);
        if (response['id'] != item['id'])
          throw StateError('Invalid feedback acknowledgement');
        _feedback.remove(item);
        _save();
      }
      while (_access.surveys && !_closed && _surveyOutbox.isNotEmpty) {
        final item = _surveyOutbox.first;
        try {
          final response = await _post('surveys/responses', item);
          if (response['accepted'] != true)
            throw StateError('Invalid survey acknowledgement');
        } on _HttpError catch (error) {
          // Retry 408, 429 and 5xx later with the same ID; drop what the server rejected.
          final status = error.status;
          if (status < 400 || status > 499 || status == 408 || status == 429)
            rethrow;
        }
        _surveyOutbox.remove(item);
        _saveSurveys();
      }
      while (_queue.isNotEmpty && (_enabled || _crashes) && !_closed) {
        final chunk = _queue.take(50).toList();
        final result = await _post('ingest', {
          'events': chunk,
          'sdk': _sdk
        });
        if (result['accepted'] + result['rejected'] != chunk.length)
          throw StateError('Invalid acknowledgement');
        _sent += result['accepted'] as int;
        _queue.removeWhere(chunk.contains);
        _save();
      }
      return _queue.isEmpty;
    } catch (_) {
      if (!_closed && pending + pendingFeedback + pendingSurveyResponses > 0)
        _schedule();
      return false;
    }
  }
}
