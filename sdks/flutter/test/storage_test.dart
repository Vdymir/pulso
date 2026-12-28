import 'dart:convert';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:pulso_sdk/pulso_sdk.dart';
import 'package:shared_preferences/shared_preferences.dart';

/// What is on disk always matches the queue, although each event is encoded only once.
void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  setUp(() => SharedPreferences.setMockInitialValues({}));

  var online = false;
  final sent = <String>[];
  Future<Pulso> client() => Pulso.create(
      publicKey: 'pk_storage',
      endpoint: 'https://example.invalid',
      observe: false,
      client: MockClient((request) async {
        final events = (jsonDecode(request.body) as Map)['events'] as List;
        // Fail after the first batch, so that part of the queue stays.
        if (!online || events.length < 50) throw http.ClientException('offline');
        sent.addAll(events.map((e) => e['id'] as String));
        return http.Response('{"accepted":50,"rejected":0}', 200);
      }));

  Future<List<Map<String, dynamic>>> saved(Pulso sdk, int count) async {
    final text = (await SharedPreferences.getInstance()).getString('pulso.pk_storage')!;
    final events = (jsonDecode(text) as List).cast<Map<String, dynamic>>();
    expect(jsonEncode(events), text);
    expect(events, hasLength(count));
    expect(sdk.pending, count);
    return events;
  }

  test('the saved queue matches the queue after every change', () async {
    online = false;
    final first = await client();
    for (var i = 0; i < 60; i++)
      first.track('view', {'position': i, 'label': 'ñ "🎉" \\ /', 'email': 'a@b.co'});
    first.captureMessage('write to a@b.co');
    final before = await saved(first, 62);
    expect(jsonEncode(before), isNot(contains('a@b.co')));
    first.close();

    final second = await client();
    second.track('after restart');
    final after = await saved(second, 64);
    expect(after.take(62), before);
    online = true;
    await second.flush();
    expect(sent, after.take(50).map((e) => e['id']));
    expect(await saved(second, 14), after.skip(50));
    second.configureConsent(analytics: false);
    await saved(second, 0);
    second.close();
  });

  test('drops the oldest events from disk', () async {
    online = false;
    final sdk = await client();
    for (var i = 0; i < 510; i++) sdk.track('view', {'position': i});
    final events = await saved(sdk, 500);
    expect(events.first['props'], {'position': 10});
    expect(events.last['props'], {'position': 509});
    sdk.close();
  });
}
