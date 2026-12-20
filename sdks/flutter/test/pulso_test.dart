import 'dart:convert';
import 'dart:io';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:pulso_sdk/pulso_sdk.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  test('shared SDK scenarios and durable consent', () async {
    SharedPreferences.setMockInitialValues({});
    Future<Pulso> create(bool offline) => Pulso.create(
        publicKey: 'pk_demo',
        debug: true,
        endpoint: 'https://example.invalid',
        client: MockClient((request) async {
          if (request.url.path == '/v1/flags')
            return http.Response('{"flags":{"test":"A"}}', 200);
          if (request.url.path == '/v1/feedback')
            return http.Response(request.body, offline ? 503 : 200);
          final events = jsonDecode(request.body)['events'] as List;
          expect(events.length, 14);
          final path = Platform.environment['PULSO_CAPTURE'];
          if (path != null)
            File('$path.parity').writeAsStringSync(request.body);
          return http.Response(
              jsonEncode({'accepted': events.length, 'rejected': 0}), 200);
        }));
    final sdk = await create(true);
    sdk.identify('tester');
    sdk.setSuperProperties({'plan': 'pro'});
    sdk.screen('Home?token=private', {'password': 'hidden'});
    sdk.addBreadcrumb('ui', 'tap');
    sdk.captureMessage('oops');
    sdk.captureNativeCrash('Crash', 1700000000000);
    sdk.screenDuration('Home', 42);
    sdk.markAppReady();
    sdk.markAppReady();
    sdk.setTracePropagationTargets(['https://api.example.invalid']);
    final load = sdk.startScreenLoad('Home');
    final request = sdk.startRequest(
        'get', Uri.parse('https://api.example.invalid/items/42?token=private'),
        parent: load);
    expect(request.headers,
        {'traceparent': '00-${load.traceId}-${request.span.spanId}-01'});
    expect(
        sdk.startRequest('GET', Uri.parse('https://other.invalid/x')).headers,
        isEmpty);
    request.end(200);
    load.end();
    await sdk.refreshFlags();
    sdk.simulateFlag('test', 'B');
    expect(sdk.experiment('test'), isNull);
    sdk.simulateFlag('test');
    expect(sdk.experiment('test'), 'A');
    sdk.experiment('test');
    sdk.updateSubscription('rc', ['pro']);
    sdk.updateSubscription('rc', ['pro']);
    expect(await sdk.commerce('purchase', () => 42, product: 'pro'), 42);
    expect(await sdk.flush(), true);
    await sdk.reportBug('offline');
    expect(sdk.pendingFeedback, 1);
    sdk.close();
    final restored = await create(false);
    expect(await restored.flush(), true);
    expect(restored.pendingFeedback, 0);
    restored.setConsent(false);
    restored.close();
    final disabled = await create(false);
    disabled.identify('hidden');
    disabled.track('hidden');
    expect(disabled.pending, 0);
    disabled.configureConsent(crashes: true);
    disabled.captureMessage('detached');
    expect(disabled.recentErrors.single.containsKey('sessionId'), false);
    disabled.close();
  });
  test('validates delivery and revocation', () async {
    SharedPreferences.setMockInitialValues({});
    final sdk = await Pulso.create(
        publicKey: 'pk_demo',
        debug: true,
        endpoint: 'https://example.invalid',
        client: MockClient((request) async {
          expect(request.url.path, '/v1/ingest');
          expect(jsonDecode(request.body)['events'].length, 2);
          final path = Platform.environment['PULSO_CAPTURE'];
          if (path != null) File(path).writeAsStringSync(request.body);
          return http.Response('{"accepted":2,"rejected":0}', 200);
        }));
    sdk.track('purchase_completed', {'product': 'premium', 'price': 9.99});
    expect(await sdk.flush(), true);
    sdk.setConsent(false);
    sdk.screen('Private');
    expect(sdk.pending, 0);
    sdk.close();
  });
  test('forwards native crashes once across restarts', () async {
    SharedPreferences.setMockInitialValues({});
    const channel = MethodChannel('dev.pulso/diagnostics');
    final messenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    var reports = <Map<String, Object?>>[
      {'type': 'AndroidNativeCrash', 'ts': 100},
      {'type': 'MetricKitCrash', 'ts': 150, 'stack': '{}', 'version': '1.0'},
    ];
    messenger.setMockMethodCallHandler(channel, (call) async {
      expect(call.method, 'readCrashes');
      return reports;
    });
    Future<Pulso> create() => Pulso.create(
        publicKey: 'pk_native',
        debug: true,
        observe: false,
        endpoint: 'https://example.invalid',
        client: MockClient((_) async => http.Response('', 503)));
    final sdk = await create();
    expect(await sdk.collectNativeCrashes(), 2);
    expect(sdk.recentErrors.last['ctx']['appVersion'], '1.0');
    expect(sdk.recentErrors.last.containsKey('sessionId'), false);
    sdk.close();
    reports = [
      ...reports,
      {'type': 'AndroidCrash', 'ts': 200}
    ];
    final next = await create();
    expect(await next.collectNativeCrashes(), 1);
    next.configureConsent(crashes: false);
    expect(await next.collectNativeCrashes(), 0);
    next.close();
    messenger.setMockMethodCallHandler(channel, null);
    final missing = await create();
    expect(await missing.collectNativeCrashes(), 0);
    missing.close();
  });
  test('traces spans and propagates only to allowed origins', () async {
    SharedPreferences.setMockInitialValues({});
    final sdk = await Pulso.create(
        publicKey: 'pk_trace',
        debug: true,
        endpoint: 'https://example.invalid',
        client: MockClient((request) async => http.Response('', 503)));
    sdk.setTracePropagationTargets(['https://api.example.invalid:443']);
    final root = sdk.beginSpan('checkout', attrs: {'step': 'pay'});
    expect(RegExp(r'^00-[0-9a-f]{32}-[0-9a-f]{16}-01$').hasMatch(root.traceparent),
        true);
    final child = root.child('db.query');
    child.end(status: 'error');
    child.end();
    root.end();
    final seen = <http.BaseRequest>[];
    final client = PulsoHttpClient(
        sdk,
        MockClient((request) async {
          seen.add(request);
          return http.Response('{}', request.url.host == 'api.example.invalid' ? 200 : 502);
        }));
    await client.get(Uri.parse('https://api.example.invalid/users/123?email=a@b.invalid'),
        headers: {'authorization': 'Bearer app'});
    await client.get(Uri.parse('https://cdn.other.invalid/a.png'));
    expect(seen[0].headers['traceparent'], startsWith('00-'));
    expect(seen[0].headers['authorization'], 'Bearer app');
    expect(seen[1].headers.containsKey('traceparent'), false);
    final spans =
        (sdk.inspect()['events'] as List).where((e) => e['kind'] == 'perf').toList();
    expect(spans.map((e) => e['name']),
        ['db.query', 'checkout', 'http.request', 'http.request']);
    expect(spans[0]['parentSpanId'], root.spanId);
    expect(spans[0]['status'], 'error');
    expect(spans[1].containsKey('parentSpanId'), false);
    expect(spans[2]['attrs']['path'], '/users/:id');
    expect(seen[0].headers['traceparent'],
        '00-${spans[2]['traceId']}-${spans[2]['spanId']}-01');
    expect(spans[3]['status'], 'error');
    expect(jsonEncode(spans).contains('a@b.invalid'), false);

    sdk.configureConsent(performance: false);
    expect(
        sdk
            .startRequest('GET', Uri.parse('https://api.example.invalid/x'))
            .headers,
        isEmpty);
    sdk.configureConsent(performance: true);
    final late = sdk.beginSpan('late');
    sdk.close();
    late.end();
    expect(
        sdk
            .startRequest('GET', Uri.parse('https://api.example.invalid/x'))
            .headers,
        isEmpty);
    // Consent changes clear the inspector, so anything here was recorded without consent or after close.
    expect((sdk.inspect()['events'] as List).where((e) => e['kind'] == 'perf'),
        isEmpty);
  });
}
