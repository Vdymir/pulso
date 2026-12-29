import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:pulso_sdk/pulso_sdk.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  Future<Object?> clean(String text) async {
    SharedPreferences.setMockInitialValues({});
    final sdk = await Pulso.create(
        publicKey: 'pk_redaction',
        endpoint: 'https://example.invalid',
        debug: true,
        client: MockClient((_) async => http.Response('', 503)));
    sdk.track('note', {'text': text});
    final event = (sdk.inspect()['events'] as List)
        .singleWhere((e) => e['name'] == 'note');
    sdk.close();
    return event['props']['text'];
  }

  test('finds emails that follow another one or a word that is not one',
      () async {
    expect(await clean('a@b.com1@example.com x@y z@example.com'),
        '[email][email] x@y [email]');
    expect(await clean('<Ana.B+c@mail.example.co.uk>, a@b@c.io'),
        '<[email]>, a@[email]');
  });
  test('reads long words once', () async {
    // Almost as long as an event may be. It took seconds when the cost grew
    // with the square of the length.
    final word = '${'a' * 17000} @';
    final clock = Stopwatch()..start();
    expect(await clean(word), word);
    expect(clock.elapsed, lessThan(const Duration(seconds: 1)));
  });
}
