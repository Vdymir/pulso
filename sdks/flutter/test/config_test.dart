import 'dart:async';
import 'dart:convert';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:pulso_sdk/pulso_sdk.dart'
    show Pulso, PulsoConfig, PulsoDeployment;
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('remote config is opt-in and keeps typed defaults', () async {
    SharedPreferences.setMockInitialValues({});
    var calls = 0;
    final sdk = await Pulso.create(
      publicKey: 'pk_demo',
      endpoint: 'https://example.invalid',
      observe: false,
      configDefaults: {
        'ready': false,
        'title': 'Default',
        'count': 2,
        'theme': {'dark': false}
      },
      client: MockClient((request) async {
        calls++;
        return http.Response('{}', 200);
      }),
    );
    await Future<void>.delayed(Duration.zero);
    expect(calls, 0);
    expect(sdk.getBoolean('ready'), false);
    expect(sdk.getString('title'), 'Default');
    expect(sdk.getNumber('count'), 2);
    expect(sdk.getJson<Map>('theme'), {'dark': false});
    sdk.close();
  });

  test('fetches validated typed snapshot with ETag and reuses scoped cache',
      () async {
    SharedPreferences.setMockInitialValues({});
    final requests = <http.Request>[];
    final sdk = await Pulso.create(
      publicKey: 'pk_demo',
      endpoint: 'https://example.invalid',
      observe: false,
      configKey: 'pck_demo',
      configRefreshInterval: Duration.zero,
      configDefaults: {
        'ready': false,
        'title': 'Default',
        'count': 2,
        'theme': {'dark': false}
      },
      client: MockClient((request) async {
        requests.add(request);
        if (requests.length == 1)
          return http.Response(
              jsonEncode({
                'version': 1,
                'values': {
                  'ready': {'type': 'boolean', 'value': true},
                  'title': {'type': 'string', 'value': 'Remote'},
                  'count': {'type': 'number', 'value': 3},
                  'theme': {
                    'type': 'json',
                    'value': {'dark': true}
                  },
                  'bad': {'type': 'number', 'value': 'not a number'},
                }
              }),
              200,
              headers: {'etag': '"v1"'});
        return http.Response('', 304);
      }),
    );
    await sdk.refreshConfig();
    expect(requests.first.method, 'GET');
    expect(requests.first.url.path, '/v1/config');
    expect(requests.first.headers['x-pulso-config-key'], 'pck_demo');
    expect(sdk.getBoolean('ready'), true);
    expect(sdk.getString('title'), 'Remote');
    expect(sdk.getNumber('count'), 3);
    expect(sdk.getJson<Map>('theme'), {'dark': true});
    expect(sdk.getValues().containsKey('bad'), false);
    await sdk.refreshConfig();
    expect(requests.last.headers['if-none-match'], '"v1"');
    sdk.close();
  });

  test(
      'keeps flags, deployment context and release-only overrides beside config',
      () async {
    SharedPreferences.setMockInitialValues({});
    final requests = <http.Request>[];
    final sdk = await Pulso.create(
      publicKey: 'pk_demo',
      appVersion: '1.2.3',
      buildNumber: '42',
      deployment: const PulsoDeployment(
          releaseId: 'checkout-2.1.0',
          deploymentId: 'deploy-7',
          environment: 'preview'),
      endpoint: 'https://example.invalid',
      observe: false,
      configKey: 'pck_demo',
      configRefreshInterval: Duration.zero,
      client: MockClient((request) async {
        requests.add(request);
        if (request.url.path == '/v1/flags') {
          return http.Response('{"flags":{"paywall":"B"}}', 200);
        }
        if (request.url.path == '/v1/config') {
          return http.Response(
              jsonEncode({
                'version': 1,
                'values': {
                  'title': {'type': 'string', 'value': 'Remote'}
                },
              }),
              200,
              headers: {'etag': '"v1"'});
        }
        if (request.url.path == '/v1/ingest') {
          final events = jsonDecode(request.body)['events'] as List;
          return http.Response(
              jsonEncode({'accepted': events.length, 'rejected': 0}), 200);
        }
        return http.Response('', 404);
      }),
    );
    final dynamic publicSdk = sdk;
    await publicSdk.refreshFlags();
    await sdk.refreshConfig();
    expect(publicSdk.flag<String>('paywall', 'A'), 'B');
    expect(publicSdk.experiment('paywall'), 'B');
    sdk.simulateFlag('paywall', 'C');
    expect(publicSdk.flag<String>('paywall', 'A'), 'B');
    expect(sdk.getString('title'), 'Remote');
    sdk.track('purchase');
    expect(await sdk.flush(), true);
    final ingest = requests.singleWhere((r) => r.url.path == '/v1/ingest');
    final events = (jsonDecode(ingest.body)['events'] as List)
        .cast<Map<String, dynamic>>();
    final event = events.firstWhere((e) => e['name'] == 'purchase');
    final ctx = event['ctx'] as Map<String, dynamic>;
    expect(ctx['appVersion'], '1.2.3');
    expect(ctx['buildNumber'], '42');
    expect(ctx['releaseId'], 'checkout-2.1.0');
    expect(ctx['deploymentId'], 'deploy-7');
    expect(ctx['environment'], 'preview');
    sdk.close();
  });

  test('follows a restored server and reads UTF-8 without a charset', () async {
    SharedPreferences.setMockInitialValues({});
    var version = 9;
    final sdk = await Pulso.create(
      publicKey: 'pk_demo',
      endpoint: 'https://example.invalid',
      observe: false,
      configKey: 'pck_demo',
      configRefreshInterval: Duration.zero,
      client: MockClient((_) async => http.Response.bytes(
          utf8.encode(jsonEncode({
            'version': version,
            'values': {
              'title': {'type': 'string', 'value': 'Configuración $version'}
            }
          })),
          200,
          headers: {'content-type': 'text/plain'})),
    );
    await sdk.refreshConfig();
    expect(sdk.getString('title'), 'Configuración 9');
    version = 5; // the server went back to a backup
    await sdk.refreshConfig();
    expect(sdk.getString('title'), 'Configuración 5');
    sdk.close();
  });

  testWidgets('a request that hangs does not block the next ones',
      (tester) async {
    SharedPreferences.setMockInitialValues({});
    var calls = 0;
    final sdk = await Pulso.create(
      publicKey: 'pk_demo',
      endpoint: 'https://example.invalid',
      observe: false,
      configKey: 'pck_demo',
      configRefreshInterval: Duration.zero,
      client: MockClient((_) {
        calls++;
        return calls == 1
            ? Completer<http.Response>().future
            : Future.value(http.Response('', 304));
      }),
    );
    await tester.pump(const Duration(seconds: 16));
    await sdk.refreshConfig();
    expect(calls, 2);
    sdk.close();
  });

  test('invalid keys make no request and revoked keys keep defaults', () async {
    SharedPreferences.setMockInitialValues({});
    var calls = 0;
    final sdk = await Pulso.create(
      publicKey: 'pk_demo',
      endpoint: 'https://example.invalid',
      observe: false,
      configKey: 'pk_wrong',
      configDefaults: {'ready': true},
      client: MockClient((_) async {
        calls++;
        return http.Response('{}', 200);
      }),
    );
    await sdk.refreshConfig();
    expect(calls, 0);
    expect(sdk.getBoolean('ready'), true);
    sdk.close();

    SharedPreferences.setMockInitialValues({});
    var revokedCalls = 0;
    final revoked = await Pulso.create(
      publicKey: 'pk_demo',
      endpoint: 'https://example.invalid',
      observe: false,
      configKey: 'pck_revoked',
      configDefaults: {'ready': true},
      client: MockClient((request) async {
        revokedCalls++;
        expect(request.headers['x-pulso-config-key'], 'pck_revoked');
        return http.Response('{"error":"invalid config key"}', 401);
      }),
    );
    await revoked.refreshConfig();
    expect(revokedCalls, 1);
    expect(revoked.getBoolean('ready'), true);
    revoked.close();
  });
}
