part of '../pulso_sdk.dart';

extension PulsoConfig on Pulso {
  /// FNV-1a over the identity, matching the other SDKs so cache scope is predictable.
  String _configHash(String text) {
    var hash = 0x811c9dc5;
    for (final code in text.codeUnits) {
      hash ^= code;
      hash = (hash * 0x01000193) & 0xffffffff;
    }
    return hash.toRadixString(16).padLeft(8, '0');
  }

  /// Server value, or its default/fallback. Remote config is disabled unless [configKey] is valid.
  dynamic getValue(String key, [dynamic fallback]) {
    final base = fallback ?? _configDefaults[key];
    final entry = _configValues[key];
    if (entry is! Map || !_validConfigEntry(entry)) return base;
    if (base != null && !_sameConfigKind(entry['type'] as String, base))
      return base;
    return entry['value'];
  }

  bool getBoolean(String key, [bool? fallback]) {
    final value = _configValues[key];
    if (value is Map && value['type'] == 'boolean' && value['value'] is bool)
      return value['value'] as bool;
    final d = fallback ?? _configDefaults[key];
    return d is bool ? d : false;
  }

  String getString(String key, [String? fallback]) {
    final value = _configValues[key];
    if (value is Map && value['type'] == 'string' && value['value'] is String)
      return value['value'] as String;
    final d = fallback ?? _configDefaults[key];
    return d is String ? d : '';
  }

  num getNumber(String key, [num? fallback]) {
    final value = _configValues[key];
    if (value is Map &&
        value['type'] == 'number' &&
        value['value'] is num &&
        (value['value'] as num).isFinite) return value['value'] as num;
    final d = fallback ?? _configDefaults[key];
    return d is num && d.isFinite ? d : 0;
  }

  T? getJson<T>(String key, [T? fallback]) {
    final value = _configValues[key];
    if (value is Map &&
        value['type'] == 'json' &&
        (value['value'] is Map || value['value'] is List) &&
        value['value'] is T) return value['value'] as T;
    final d = fallback ?? _configDefaults[key];
    return (d is Map || d is List) && d is T ? d : null;
  }

  Data getValues() => {
        ..._configDefaults,
        for (final entry in _configValues.entries)
          if (entry.value is Map && _validConfigEntry(entry.value))
            entry.key: entry.value['value']
      };

  Future<void> refreshConfig() => _refreshConfig(force: true);

  bool _sameConfigKind(String type, dynamic value) => switch (type) {
        'boolean' => value is bool,
        'string' => value is String,
        'number' => value is num,
        'json' => value is Map || value is List,
        _ => false
      };

  bool _validConfigEntry(dynamic entry) {
    if (entry is! Map ||
        entry['type'] is! String ||
        !entry.containsKey('value')) return false;
    final type = entry['type'] as String;
    final value = entry['value'];
    return _sameConfigKind(type, value) &&
        (type != 'number' || (value as num).isFinite);
  }

  bool get _configEnabled =>
      _access.modules.contains(PulsoModule.config) &&
      configKey != null &&
      configKey!.trim().startsWith('pck_') &&
      configKey!.trim().length > 4 &&
      !RegExp(r'^(sk_|pat_|rcw_|pk_|Bearer )', caseSensitive: false)
          .hasMatch(configKey!.trim());

  String get _configCacheKey =>
      'pulso.config.${_configHash('$endpoint|$publicKey|${configKey!.trim()}')}';

  void _startConfig() {
    if (!_configEnabled || _closed) return;
    _loadConfigCache();
    if (_configRefreshInterval > Duration.zero) {
      _configTimer = Timer.periodic(
          _configRefreshInterval, (_) => unawaited(_refreshConfig(force: true)));
    }
    unawaited(_refreshConfig());
  }

  void _loadConfigCache() {
    try {
      final decoded = jsonDecode(_storage.getString(_configCacheKey) ?? 'null');
      if (decoded is! Map || decoded['values'] is! Map) return;
      final next = <String, dynamic>{};
      (decoded['values'] as Map).forEach((key, value) {
        if (key is String && _validConfigEntry(value)) next[key] = value;
      });
      _configValues.addAll(next);
      final version = decoded['version'];
      if (version is num && version.isFinite && version >= 0)
        _configVersion = version.toInt();
      if (decoded['etag'] is String) _configEtag = decoded['etag'] as String;
      _changes.add(null);
    } catch (_) {}
  }

  Future<void> _refreshConfig({bool force = false}) async {
    if (!_configEnabled || _closed) return;
    final current = _configFetch;
    if (current != null) return current;
    // Monotonic: a change of the device's clock never stops the refreshes.
    final now = _clock.elapsedMilliseconds;
    if (!force &&
        _configLastAttempt >= 0 &&
        now - _configLastAttempt < _configRefreshInterval.inMilliseconds)
      return;
    _configLastAttempt = now;
    final future = () async {
      try {
        final response =
            await _http.get(Uri.parse('$endpoint/v1/config'), headers: {
          'x-pulso-config-key': configKey!.trim(),
          if (_configEtag != null) 'if-none-match': _configEtag!,
        }).timeout(const Duration(seconds: 15));
        // 304: the cache already has the server's version. Any other status keeps it too.
        if (_closed || response.statusCode != 200) return;
        final body = jsonDecode(utf8.decode(response.bodyBytes));
        if (body is! Map ||
            body['version'] is! num ||
            !(body['version'] as num).isFinite ||
            body['values'] is! Map) return;
        final next = <String, dynamic>{};
        (body['values'] as Map).forEach((key, value) {
          if (key is String && _validConfigEntry(value)) next[key] = value;
        });
        _configValues
          ..clear()
          ..addAll(next);
        // Requests never overlap, so the last reply is the newest. A lower version is a server restored from a backup.
        _configVersion = (body['version'] as num).toInt();
        _configEtag = response.headers['etag'];
        unawaited(_storage.setString(
            _configCacheKey,
            jsonEncode({
              'version': _configVersion,
              'values': _configValues,
              if (_configEtag != null) 'etag': _configEtag,
            })));
        _changes.add(null);
      } catch (_) {
        // Keep defaults or the last validated cache when offline or when the response is malformed.
      }
    }();
    _configFetch = future;
    try {
      await future;
    } finally {
      if (identical(_configFetch, future)) _configFetch = null;
    }
  }
}
