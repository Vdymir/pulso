import 'dart:convert';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:pulso_sdk/pulso_sdk.dart';
import 'package:shared_preferences/shared_preferences.dart';
import 'launch.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  /// The `app.start` events a client sends when the app is ready.
  Future<List<Map<String, dynamic>>> starts() async {
    SharedPreferences.setMockInitialValues({});
    final sent = <Map<String, dynamic>>[];
    final sdk = await Pulso.create(
        publicKey: 'pk_demo',
        endpoint: 'https://example.invalid',
        observe: false,
        client: MockClient((request) async {
          sent.addAll((jsonDecode(request.body)['events'] as List).cast());
          return http.Response('{"accepted":1,"rejected":0}', 200);
        }));
    sdk.markAppReady();
    // The answer arrives after create returns. Without a plugin the engine itself sends it, which
    // can take longer than any fixed number of event loop turns.
    await TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .platformMessagesFinished;
    await pumpEventQueue();
    await sdk.flush();
    sdk.close();
    return sent.where((e) => e['name'] == 'app.start').toList();
  }

  test('counts from the process and says what came before the client',
      () async {
    nativeLaunch({'processAgeMs': 800.0, 'background': false});
    final start = (await starts()).single;
    final before = start['attrs']['beforeSdkMs'] as num;
    expect(start['attrs'],
        {'type': 'cold', 'source': 'process', 'beforeSdkMs': before});
    // The age was read just after creating the client, so the client's own time is taken off.
    expect(before, inExclusiveRange(0, 800));
    expect(start['value'], greaterThanOrEqualTo(before));
  });

  test('counts from the client when the process start is unknown', () async {
    // iOS prewarmed the process; the process already had a client; and there is no plugin.
    for (final launch in [
      {'background': false},
      null
    ]) {
      nativeLaunch(launch);
      expect((await starts()).single['attrs'],
          {'type': 'cold', 'source': 'sdk_init'});
    }
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(
            const MethodChannel('dev.pulso/diagnostics'), null);
    expect((await starts()).single['attrs']['source'], 'sdk_init');
  });

  test('drops starts nobody waited for', () async {
    nativeLaunch({'processAgeMs': 800.0, 'background': true});
    expect(await starts(), isEmpty);
    nativeLaunch({'processAgeMs': 180001.0, 'background': false});
    expect(await starts(), isEmpty);
  });
}
