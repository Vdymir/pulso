part of '../pulso_sdk.dart';

/// Feedback, kept on the device until it is sent.
extension _Feedback on Pulso {
  Future<void> _queueFeedback(String message, String kind, String? email,
      String? screenshot, Data metadata) async {
    if (!_access.feedback || _closed) return;
    if (message.trim().isEmpty ||
        message.length > 10000 ||
        !['idea', 'bug', 'other'].contains(kind) ||
        (email?.length ?? 0) > 200 ||
        (screenshot?.length ?? 0) > 8000000)
      throw ArgumentError('Invalid feedback');
    final item = {
      'message': message,
      'id': _id(),
      'kind': kind,
      'anonymousId': _anonymous,
      if (_enabled) 'sessionId': _session,
      ..._context,
      if (_user != null) 'userId': _user,
      if (email != null) 'email': email,
      if (screenshot != null) 'screenshot': screenshot,
      'metadata': _redact(metadata)
    };
    _feedback.add(jsonDecode(jsonEncode(item)) as Data);
    if (_feedback.length > 10) _feedback.removeAt(0);
    _save();
    await flush();
  }
}
