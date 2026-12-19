import 'dart:convert';
import 'dart:io';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:pulso_sdk/pulso_sdk.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  test('validates delivery and revocation', () async {
    SharedPreferences.setMockInitialValues({});
    final sdk = await Pulso.create(
        publicKey: 'pk_demo',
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
}
