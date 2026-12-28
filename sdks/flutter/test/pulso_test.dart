import 'dart:convert';
import 'dart:io';
import 'dart:ui' as ui;
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:pulso_sdk/pulso_sdk.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'launch.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  test('shared SDK scenarios and durable consent', () async {
    SharedPreferences.setMockInitialValues({});
    Future<Pulso> create(bool offline) => Pulso.create(
        publicKey: 'pk_demo',
        deployment: const PulsoDeployment(
            releaseId: ' checkout-2.1.0 ',
            deploymentId: 'deploy-7',
            environment: 'preview'),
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
    nativeLaunch({'processAgeMs': 5000.0, 'background': false});
    final sdk = await create(true);
    nativeLaunch(null);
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
  test('forwards native crashes delivered after collecting', () async {
    SharedPreferences.setMockInitialValues({});
    const channel = MethodChannel('dev.pulso/diagnostics');
    final messenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    var waiting = <Map<String, Object?>>[];
    messenger.setMockMethodCallHandler(channel, (call) async => waiting);
    // Simulates the plugin's native-to-Dart call and returns whether Dart handled it.
    Future<bool> deliver(List<Map<String, Object?>> reports) async {
      ByteData? reply;
      await messenger.handlePlatformMessage(
          channel.name,
          channel.codec
              .encodeMethodCall(MethodCall('crashesDelivered', reports)),
          (data) => reply = data);
      return reply != null;
    }

    Future<Pulso> create(String key) => Pulso.create(
        publicKey: key,
        debug: true,
        observe: false,
        endpoint: 'https://example.invalid',
        client: MockClient((_) async => http.Response('', 503)));
    int natives(Pulso sdk) => sdk.recentErrors
        .where((e) => e['tags']?['source'] == 'native')
        .length;
    const crash = {
      'type': 'MetricKitCrash',
      'ts': 300,
      'message': 'EXC_BAD_ACCESS (SIGSEGV)',
      'version': '1.0',
      'build': '7'
    };

    final early = await create('pk_early');
    final sdk = await create('pk_live');
    final other = await create('pk_other');
    // Nothing listens before collectNativeCrashes; the startup read picks the report up later.
    expect(await deliver([crash]), false);
    expect(natives(sdk), 0);
    expect(await sdk.collectNativeCrashes(), 0);
    expect(await other.collectNativeCrashes(), 0);
    expect(await deliver([crash]), true);
    expect(natives(sdk), 1);
    expect(natives(other), 1);
    expect(natives(early), 0);
    final error = sdk.recentErrors.last;
    expect(error['type'], 'MetricKitCrash');
    expect(error['fatal'], true);
    expect(error['ctx']['buildNumber'], '7');
    expect(error.containsKey('sessionId'), false);
    // MetricKit later lists the same payload in pastDiagnosticPayloads.
    await deliver([crash]);
    waiting = [crash];
    expect(await sdk.collectNativeCrashes(), 0);
    expect(natives(sdk), 1);
    sdk.close();
    final restarted = await create('pk_live');
    expect(await restarted.collectNativeCrashes(), 0);
    restarted.close();

    const hang = {'type': 'AppHang', 'ts': 400, 'fatal': false};
    other.configureConsent(crashes: false);
    await deliver([hang]);
    other.configureConsent(crashes: true);
    expect(natives(other), 0);
    // Without consent the report was not consumed, so it still goes out once allowed.
    await deliver([hang]);
    expect(natives(other), 1);
    other.close();
    expect(
        await deliver([
          {'type': 'MetricKitCrash', 'ts': 500}
        ]),
        false);
    expect(natives(other), 1);
    early.close();
    messenger.setMockMethodCallHandler(channel, null);
  });
  test('campaign attribution keeps only allowed fields', () async {
    expect(
        PulsoCampaign.fromUri(Uri.parse(
                'myapp://open?utm_source=%20newsletter%20&utm_medium=email&utm_term=a%3Db&token=secret'))
            ?.props,
        {'source': 'newsletter', 'medium': 'email'});
    expect(
        PulsoCampaign.fromUri(
            Uri.parse('https://example.invalid/?utm_term=shoes')),
        isNull);
    expect(
        const PulsoCampaign(
                source: 'https://ads.example.invalid',
                medium: 'cpc',
                content: 'me@example.invalid')
            .props,
        {'medium': 'cpc'});
    expect(PulsoCampaign(source: 'x' * 150).props?['source']?.length, 100);

    SharedPreferences.setMockInitialValues({});
    final sent = <Map<String, dynamic>>[];
    final sdk = await Pulso.create(
        eventSampleRates: const {'campaign_open': 0},
        publicKey: 'pk_demo',
        endpoint: 'https://example.invalid',
        client: MockClient((request) async {
          final events = jsonDecode(request.body)['events'] as List;
          sent.addAll(events.cast<Map<String, dynamic>>());
          return http.Response(
              jsonEncode({'accepted': events.length, 'rejected': 0}), 200);
        }));
    sdk.setSuperProperties({'plan': 'pro'});
    sdk.trackCampaign(const PulsoCampaign(
        source: 'ads', medium: 'cpc', campaign: 'spring'));
    sdk.trackCampaign(const PulsoCampaign(term: 'only-term'));
    expect(await sdk.flush(), true);
    final opens = sent.where((e) => e['name'] == 'campaign_open').toList();
    expect(opens.length, 1);
    expect(opens.single['props'],
        {'source': 'ads', 'medium': 'cpc', 'campaign': 'spring'});
    expect(opens.single.containsKey('sessionId'), true);
    sdk.setConsent(false);
    sdk.trackCampaign(const PulsoCampaign(source: 'ads'));
    expect(sdk.pending, 0);
    sdk.close();
  });
  test('keeps the build of ANRs and hangs and detaches them from the session',
      () async {
    SharedPreferences.setMockInitialValues({});
    const channel = MethodChannel('dev.pulso/diagnostics');
    final messenger =
        TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger;
    messenger.setMockMethodCallHandler(
        channel,
        (call) async => [
              {
                'type': 'ANR',
                'ts': 100,
                'stack': '"main" prio=5 tid=1 Blocked\n  at a.b(SourceFile:5)',
                'message': 'Application Not Responding: Input dispatching timed out',
                'version': '1.3.0',
                'build': '41'
              },
              {
                'type': 'AppHang',
                'ts': 100,
                'fatal': false,
                'message': 'App hang for 2500 ms',
                'stack':
                    '  at Runner + 0x4b4 {7240C87C-8BC8-3118-B7EA-C4EDE7C9382A}'
              },
            ]);
    final sdk = await Pulso.create(
        publicKey: 'pk_anr',
        debug: true,
        observe: false,
        appVersion: '1.4.0',
        buildNumber: '42',
        endpoint: 'https://example.invalid',
        client: MockClient((_) async => http.Response('', 503)));
    expect(await sdk.collectNativeCrashes(), 2);
    final anr = sdk.recentErrors.firstWhere((e) => e['type'] == 'ANR');
    expect(anr['ctx'], {
      'platform': sdk.platform,
      'appVersion': '1.3.0',
      'buildNumber': '41'
    });
    expect(anr['fatal'], true);
    final hang = sdk.recentErrors.firstWhere((e) => e['type'] == 'AppHang');
    expect(hang['fatal'], false);
    expect(hang['message'], 'App hang for 2500 ms');
    expect(hang.containsKey('sessionId'), false);
    sdk.captureMessage('live');
    expect(sdk.recentErrors.last['ctx']['buildNumber'], '42');
    sdk.close();
    messenger.setMockMethodCallHandler(channel, null);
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
  test('autocapture records install, update and lifecycle only when enabled',
      () async {
    SharedPreferences.setMockInitialValues({});
    Future<Pulso> create(String? version, String? build) => Pulso.create(
            publicKey: 'pk_auto',
            endpoint: 'https://example.invalid',
            appVersion: version,
            buildNumber: build,
            debug: true,
            observe: false,
            client: MockClient((request) async {
              final events = jsonDecode(request.body)['events'] as List;
              return http.Response(
                  jsonEncode({'accepted': events.length, 'rejected': 0}), 200);
            }));
    List<Map> events(Pulso sdk) =>
        (sdk.inspect()['events'] as List).cast<Map>().toList();
    List<String> names(Pulso sdk) =>
        [for (final e in events(sdk)) '${e['kind']}:${e['name'] ?? ''}'];

    final first = await create('1.0', '1');
    first.setSuperProperties({'plan': 'pro'});
    first.didChangeAppLifecycleState(ui.AppLifecycleState.paused);
    first.didChangeAppLifecycleState(ui.AppLifecycleState.resumed);
    // Off by default: no lifecycle events, only the existing session handling.
    expect(names(first), isEmpty);
    final stop = first.enableAutocapture();
    first.enableAutocapture();
    first.didChangeAppLifecycleState(ui.AppLifecycleState.inactive);
    first.didChangeAppLifecycleState(ui.AppLifecycleState.hidden);
    first.didChangeAppLifecycleState(ui.AppLifecycleState.paused);
    first.didChangeAppLifecycleState(ui.AppLifecycleState.hidden);
    first.didChangeAppLifecycleState(ui.AppLifecycleState.inactive);
    first.didChangeAppLifecycleState(ui.AppLifecycleState.resumed);
    expect(names(first), [
      'session_start:',
      'track:app_installed',
      'track:app_opened',
      'track:app_backgrounded',
      'session_end:',
      'session_start:',
      'track:app_opened'
    ]);
    final recorded = events(first);
    // Reserved events carry only their own props, never super properties.
    expect(recorded[1]['props'], {'version': '1.0', 'build': '1'});
    expect(recorded[2]['props'], {'fromBackground': false});
    expect(recorded[3]['props'], isEmpty);
    expect(recorded[3]['sessionId'], recorded[2]['sessionId']);
    expect(recorded[6]['props'], {'fromBackground': true});
    expect(recorded[6]['sessionId'], isNot(recorded[2]['sessionId']));
    stop();
    first.didChangeAppLifecycleState(ui.AppLifecycleState.paused);
    expect(names(first).where((n) => n.startsWith('track:')).length, 4);
    first.close();

    final same = await create('1.0', '1');
    same.enableAutocapture();
    expect(names(same), ['session_start:', 'track:app_opened']);
    same.close();

    final updated = await create('2' * 150, '7');
    updated.enableAutocapture();
    expect(names(updated),
        ['session_start:', 'track:app_updated', 'track:app_opened']);
    final props = events(updated)[1]['props'] as Map;
    expect((props['version'] as String).length, 100);
    expect(props['build'], '7');
    expect(props['previousVersion'], '1.0');
    expect(props['previousBuild'], '1');
    updated.close();
  });
  test('autocapture sends no install for earlier state, unknown versions or without consent',
      () async {
    Future<Pulso> create(String? version, {bool? consent}) => Pulso.create(
        publicKey: 'pk_auto',
        endpoint: 'https://example.invalid',
        appVersion: version,
        consent: consent,
        debug: true,
        observe: false,
        client: MockClient((_) async => http.Response('', 503)));
    List<String> names(Pulso sdk) => [
          for (final e in sdk.inspect()['events'] as List)
            '${e['kind']}:${e['name'] ?? ''}'
        ];
    // The app used Pulso before enabling autocapture: no false install.
    SharedPreferences.setMockInitialValues({'pulso.pk_auto.anon': 'earlier'});
    final upgraded = await create('1.0');
    upgraded.enableAutocapture();
    expect(names(upgraded), ['session_start:', 'track:app_opened']);
    upgraded.close();

    SharedPreferences.setMockInitialValues({});
    final unknown = await create(null);
    unknown.enableAutocapture();
    expect(names(unknown), ['session_start:', 'track:app_opened']);
    unknown.close();

    SharedPreferences.setMockInitialValues({});
    final denied = await create('1.0', consent: false);
    denied.enableAutocapture();
    denied.didChangeAppLifecycleState(ui.AppLifecycleState.paused);
    denied.didChangeAppLifecycleState(ui.AppLifecycleState.resumed);
    expect(denied.pending, 0);
    expect(names(denied), isEmpty);
    denied.close();
    denied.enableAutocapture();
    expect(denied.pending, 0);
  });
}
