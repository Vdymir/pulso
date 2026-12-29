import 'dart:convert';
import 'dart:io';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:pulso_sdk/pulso_sdk.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// Which requests get a `traceparent`: the cases that every SDK runs.
void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  const api = 'https://api.example.invalid';
  final cases = jsonDecode(
      File('../../protocol/fixtures/trace-propagation.json').readAsStringSync());
  Future<Pulso> client() {
    SharedPreferences.setMockInitialValues({});
    return Pulso.create(
        publicKey: 'pk_trace',
        endpoint: 'https://example.invalid',
        debug: true,
        client: MockClient((_) async => http.Response('', 503)));
  }

  List<dynamic> requests(Pulso sdk) => (sdk.inspect()['events'] as List)
      .where((e) => e['name'] == 'http.request')
      .toList();

  test('follows the shared cases', () async {
    for (final item in cases['requests'] as List) {
      final sdk = await client();
      sdk.setTracePropagationTargets((item['targets'] as List).cast<String>());
      final expected =
          item['send'] != ((item['except'] ?? []) as List).contains('flutter');
      final url = Uri.tryParse(item['url'] as String);
      if (url == null) {
        expect(item['send'], false, reason: 'Dart refuses the URL, so nothing is sent');
        sdk.close();
        continue;
      }
      final request = sdk.startRequest('GET', url);
      expect(request.headers.keys, expected ? ['traceparent'] : isEmpty,
          reason: item['id'] as String);
      sdk.close();
    }
  });
  test('needs both consents and an open client', () async {
    for (final item in cases['states'] as List) {
      final sdk = await client();
      sdk.setTracePropagationTargets([api]);
      sdk.configureConsent(
          analytics: item['analytics'] as bool,
          performance: item['performance'] as bool);
      if (item['closed'] as bool) sdk.close();
      expect(sdk.startRequest('GET', Uri.parse(api)).headers.isNotEmpty,
          item['send'],
          reason: item['id'] as String);
      sdk.close();
    }
  });
  test('says in the span whether the request got the header', () async {
    final sdk = await client();
    sdk.startRequest('GET', Uri.parse(api)).end(200);
    sdk.setTracePropagationTargets([api]);
    sdk.startRequest('GET', Uri.parse(api)).end(200);
    sdk.startRequest('GET', Uri.parse('https://other.invalid')).end(200);
    expect(requests(sdk).map((e) => e['propagated']), [null, true, false]);
    sdk.close();
  });
  test('leaves the header of the app in a request', () async {
    final sdk = await client();
    sdk.setTracePropagationTargets([api]);
    final sent = <String?>[];
    final wrapped = PulsoHttpClient(sdk, MockClient((request) async {
      sent.add(request.headers['traceparent']);
      return http.Response('', 200);
    }));
    await wrapped.get(Uri.parse(api), headers: {'Traceparent': 'of-the-app'});
    await wrapped.get(Uri.parse(api));
    final spans = requests(sdk);
    expect(sent, [
      'of-the-app',
      '00-${spans[1]['traceId']}-${spans[1]['spanId']}-01'
    ]);
    expect(spans.map((e) => e['propagated']), [false, true]);
    sdk.close();
  });
}
