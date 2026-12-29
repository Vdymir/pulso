part of '../pulso_sdk.dart';

/// A timed operation in a W3C trace. Create it with `beginSpan`, `startScreenLoad` or `startRequest`.
class PulsoSpan {
  final Pulso _client;
  final String name, traceId, spanId;
  final String? parentSpanId;
  final Data _attrs;
  final bool _record;

  /// Whether the request got a `traceparent`. Null when the app lists no origin, or it is not a request.
  final bool? _propagated;
  final _clock = Stopwatch()..start();
  double? _duration;
  PulsoSpan._(this._client, this.name, this._attrs, PulsoSpan? parent,
      [this._record = true, this._propagated])
      : traceId = parent?.traceId ?? _Trace.id(16),
        spanId = _Trace.id(8),
        parentSpanId = parent?.spanId;

  /// `traceparent` header value for this span.
  String get traceparent => '00-$traceId-$spanId-01';

  /// Starts a span in the same trace whose parent is this span.
  PulsoSpan child(String name, {Data attrs = const {}}) =>
      PulsoSpan._(_client, name, attrs, this);

  /// Records the span once and returns its duration in milliseconds. [status] is "ok" or "error".
  double end({String status = 'ok', Data attrs = const {}}) {
    final done = _duration;
    if (done != null) return done;
    final elapsed = _clock.elapsedMicroseconds / 1000;
    _duration = elapsed;
    if (_record)
      _client._recordSpan(this, elapsed, status == 'error' ? 'error' : 'ok',
          {..._attrs, ...attrs});
    return elapsed;
  }
}

/// An outgoing HTTP request measured as an `http.request` span.
class PulsoRequest {
  final PulsoSpan span;

  /// `traceparent` when the URL's origin is a propagation target and performance consent is granted.
  final Map<String, String> headers;
  PulsoRequest._(this.span, this.headers);

  /// Records the request with its HTTP status (0 for a network failure). 0 and 5xx mark an error.
  double end(int status) => span.end(
      status: status == 0 || status >= 500 ? 'error' : 'ok',
      attrs: {'status': status});
}

/// An [http.Client] that measures every request as an `http.request` span and adds `traceparent`
/// to requests whose origin is a propagation target. It never changes a header the app already set.
class PulsoHttpClient extends http.BaseClient {
  final Pulso pulso;
  final http.Client _inner;
  PulsoHttpClient(this.pulso, [http.Client? inner])
      : _inner = inner ?? http.Client();

  @override
  Future<http.StreamedResponse> send(http.BaseRequest request) async {
    final traced = pulso._traceRequest(request.method, request.url,
        carries: request.headers.containsKey('traceparent'));
    request.headers.addAll(traced.headers);
    try {
      final response = await _inner.send(request);
      traced.end(response.statusCode);
      return response;
    } catch (_) {
      traced.end(0);
      rethrow;
    }
  }

  @override
  void close() => _inner.close();
}

class _Trace {
  static final _idSegment = RegExp(
      r'^(?:\d+|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}|[0-9a-fA-F]{16,}|[A-Za-z0-9_-]{24,})$');

  /// Random lowercase hex of [bytes] bytes, never all zeros.
  static String id(int bytes) {
    final raw = List.generate(bytes, (_) => _rng.nextInt(256));
    if (raw.every((b) => b == 0)) raw[bytes - 1] = 1;
    return raw.map((b) => b.toRadixString(16).padLeft(2, '0')).join();
  }

  static int defaultPort(String scheme) => scheme == 'https' ? 443 : 80;

  /// `scheme://host[:port]` of an http(s) URL, without default ports, as browsers define origins.
  static String? origin(String raw) {
    final url = Uri.tryParse(raw.trim());
    if (url == null || url.host.isEmpty) return null;
    final scheme = url.scheme.toLowerCase();
    if (scheme != 'https' && scheme != 'http') return null;
    final port = url.hasPort && url.port != defaultPort(scheme) ? ':${url.port}' : '';
    final host = url.host.toLowerCase();
    // Without its brackets, the end of an IPv6 address reads like a port.
    return '$scheme://${host.contains(':') ? '[$host]' : host}$port';
  }

  /// Route of a URL: no query or fragment, and identifier segments replaced by `:id`.
  static String path(Uri url) {
    final path = url.path
        .split('/')
        .map((part) => _idSegment.hasMatch(part) ? ':id' : part)
        .join('/');
    return path.substring(0, min(path.length, 200));
  }
}

/// Records what the spans measure.
extension _SpanRecorder on Pulso {
  /// [carries]: the app already put its own `traceparent` in the request, which stays.
  PulsoRequest _traceRequest(String method, Uri url,
      {PulsoSpan? parent, bool carries = false}) {
    final upper = method.toUpperCase();
    final allowed = !carries &&
        !_closed &&
        _enabled &&
        _performance &&
        _propagation.contains(_Trace.origin(url.toString()));
    final span = PulsoSpan._(
        this,
        'http.request',
        {
          'method': upper.substring(0, min(upper.length, 16)),
          'host': url.hasPort && url.port != _Trace.defaultPort(url.scheme)
              ? '${url.host}:${url.port}'
              : url.host,
          'path': _Trace.path(url)
        },
        parent,
        true,
        _propagation.isEmpty ? null : allowed);
    return PulsoRequest._(
        span, allowed ? {'traceparent': span.traceparent} : const {});
  }

  void _recordSpan(PulsoSpan span, double duration, String status, Data attrs) =>
      _record('perf', {
        'name': span.name,
        'value': duration,
        'unit': 'ms',
        'attrs': attrs,
        'traceId': span.traceId,
        'spanId': span.spanId,
        if (span.parentSpanId != null) 'parentSpanId': span.parentSpanId,
        'status': status,
        if (span._propagated != null) 'propagated': span._propagated
      });
}
