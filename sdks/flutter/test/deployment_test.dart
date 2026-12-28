import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:pulso_sdk/pulso_sdk.dart';
import 'package:shared_preferences/shared_preferences.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('drops what cannot identify a deployment', () async {
    Future<Map<String, dynamic>> context(PulsoDeployment deployment) async {
      SharedPreferences.setMockInitialValues({});
      final sdk = await Pulso.create(
          publicKey: 'pk_demo',
          endpoint: 'https://example.invalid',
          deployment: deployment,
          observe: false,
          client: MockClient((_) async => http.Response('', 503)));
      sdk.captureMessage('oops');
      final ctx = sdk.recentErrors.last['ctx'] as Map<String, dynamic>;
      sdk.close();
      return ctx..remove('platform');
    }

    expect(await context(const PulsoDeployment()), isEmpty);
    for (final value in ['', '  ', '[redacted]', 'a\nb', 'x' * 81])
      expect(await context(PulsoDeployment(releaseId: value)), isEmpty);
    expect(
        await context(PulsoDeployment(
            releaseId: 'x' * 80, environment: ' Producción EU ')),
        {'releaseId': 'x' * 80, 'environment': 'Producción EU'});
  });
}
