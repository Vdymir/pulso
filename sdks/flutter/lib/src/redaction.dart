part of '../pulso_sdk.dart';

/// Removes identifiers from screen names, and secrets and personal data from everything the SDK records.
extension _Redaction on Pulso {
  static final _secret = RegExp(
      r'password|passwd|token|authorization|cookie|secret|api[_-]?key|email|phone|credit[_-]?card',
      caseSensitive: false);

  /// The end is optional, so that a long word without it is read once and not
  /// again from each of its characters.
  static final _email =
      RegExp(r'[\w.+-]+(@[\w.-]+\.[a-z]{2,})?', caseSensitive: false);

  static final _routeId = RegExp(r'^(?:[0-9]+|[a-fA-F0-9-]{32,36})$');

  String? _route(String name) {
    if (_excluded.contains(name)) return null;
    final clean = name
        .split(RegExp('[?#]'))
        .first
        .split('/')
        .map((part) => _routeId.hasMatch(part) ? '[id]' : part)
        .join('/');
    return clean.isEmpty || _excluded.contains(clean) ? null : clean;
  }

  dynamic _redact(dynamic value, [String key = '']) {
    if (_secret.hasMatch(key)) return '[redacted]';
    if (value is Map)
      return <String, dynamic>{
        for (final k in value.keys) k: _redact(value[k], k)
      };
    if (value is List) return value.map((v) => _redact(v)).toList();
    if (value is! String ||
        ['id', 'userId', 'sessionId', 'anonymousId', 'externalId']
            .contains(key)) return value;
    return value
        .replaceAllMapped(_email, (m) => m[1] == null ? m[0]! : '[email]')
        .replaceAll(
            RegExp(r'Bearer\s+\S+', caseSensitive: false), 'Bearer [redacted]')
        .replaceAllMapped(
            RegExp(r'([?&](?:token|key|password|secret)=)[^&\s]+',
                caseSensitive: false),
            (m) => '${m[1]}[redacted]');
  }
}
