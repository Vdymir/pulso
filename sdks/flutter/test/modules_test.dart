import 'dart:convert';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:pulso_sdk/pulso_sdk.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  late List<(String, Map<String, dynamic>)> requests;
  setUp(() {
    SharedPreferences.setMockInitialValues({});
    requests = [];
  });
  List<Map<String, dynamic>> events() => [
        for (final (_, body) in requests)
          ...((body['events'] as List?) ?? []).cast<Map<String, dynamic>>()
      ];

  Future<Pulso> client(Set<PulsoModule>? modules) => Pulso.create(
      publicKey: 'pk_modules',
      endpoint: 'https://example.invalid',
      observe: false,
      modules: modules,
      client: MockClient((request) async {
        final route = request.url.path.replaceFirst('/v1/', '');
        final body = jsonDecode(request.body) as Map<String, dynamic>;
        requests.add((route, body));
        return http.Response(
            jsonEncode(switch (route) {
              'flags' => {
                  'flags': {'paywall': 'B'}
                },
              'feedback' => {'id': body['id']},
              _ => {
                  'accepted': (body['events'] as List).length,
                  'rejected': 0
                },
            }),
            200);
      }));

  Future<void> useEverything(Pulso sdk) async {
    sdk.identify('u1');
    sdk.track('checkout');
    sdk.screen('Home');
    sdk.metric('load', 12);
    sdk.addBreadcrumb('ui', 'tap');
    sdk.captureMessage('oops');
    await sdk.refreshFlags().catchError((_) {});
    await sdk.reportBug('broken');
    await sdk.surveys();
    await sdk.flush();
  }

  test('only errors sends who had them and nothing else', () async {
    final sdk = await client({PulsoModule.errors});
    await useEverything(sdk);
    final error = events().single;
    expect(error['kind'], 'error');
    expect(error['userId'], 'u1');
    expect(error['anonymousId'], isNotNull);
    expect(error['breadcrumbs'], hasLength(1));
    expect(error.containsKey('sessionId'), isFalse);
    expect(requests.map((r) => r.$1), ['ingest']);
    expect(sdk.consent,
        {'analytics': false, 'crashes': true, 'performance': false});
    sdk.close();
  });

  test('sessions are opt-in', () async {
    final sdk = await client({PulsoModule.errors, PulsoModule.sessions});
    await useEverything(sdk);
    expect(events().map((e) => e['kind']),
        ['session_start', 'identify', 'error']);
    expect(events().last['sessionId'], isNotNull);
    sdk.close();
  });

  test('flags and feedback do not need analytics', () async {
    final sdk = await client({PulsoModule.flags, PulsoModule.feedback});
    sdk.configureConsent(analytics: false);
    await useEverything(sdk);
    expect(sdk.flag('paywall', 'A'), 'B');
    expect(requests.map((r) => r.$1), ['flags', 'feedback']);
    expect(requests.last.$2['userId'], 'u1');
    expect(requests.last.$2.containsKey('sessionId'), isFalse);
    sdk.close();
  });

  test('a module added later finds what the person granted', () async {
    final errors = await client({PulsoModule.errors});
    errors.configureConsent(crashes: true);
    errors.close();
    final all = await client(null);
    expect(
        all.consent, {'analytics': true, 'crashes': true, 'performance': true});
    all.close();
  });
}
