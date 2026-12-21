import 'dart:convert';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:pulso_sdk/pulso_sdk.dart';
import 'package:shared_preferences/shared_preferences.dart';

const queued = ['/v1/ingest', '/v1/feedback', '/v1/surveys/responses'];

/// Fake server that throttles the queued uploads while [status] is not 200.
class ThrottlingServer {
  ThrottlingServer(this.retryAfter, {this.status = 429});
  final String? retryAfter;
  int status;
  final bodies = <String, List<Map<String, dynamic>>>{};
  int count(String path) => bodies[path]?.length ?? 0;
  int get queuedCount => queued.fold(0, (sum, path) => sum + count(path));
  List<List<Object?>> ids(String path) => [
        for (final body in bodies[path]!)
          [
            for (final item in (body['events'] as List?) ?? [body]) item['id']
          ]
      ];

  Future<Pulso> client() {
    SharedPreferences.setMockInitialValues({});
    return Pulso.create(
        publicKey: 'pk_throttle',
        endpoint: 'https://example.invalid',
        observe: false,
        client: MockClient((request) async {
          final path = request.url.path;
          final body = jsonDecode(request.body) as Map<String, dynamic>;
          bodies.putIfAbsent(path, () => []).add(body);
          if (path == '/v1/flags') return http.Response('{"flags":{}}', 200);
          if (path == '/v1/surveys') {
            return http.Response('{"surveys":[]}', 200);
          }
          if (status != 200) {
            return http.Response('{"error":"rate limit exceeded"}', status,
                headers: {if (retryAfter != null) 'retry-after': retryAfter!});
          }
          if (path == '/v1/ingest') {
            final events = body['events'] as List;
            return http.Response(
                jsonEncode({'accepted': events.length, 'rejected': 0}), 200);
          }
          return http.Response(
              path == '/v1/feedback'
                  ? jsonEncode({'id': body['id']})
                  : '{"accepted":true}',
              200);
        }));
  }
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('pauses the three queues and resumes with the same IDs', () async {
    final server = ThrottlingServer('60');
    final sdk = await server.client();
    sdk.track('first');
    expect(await sdk.flush(), isFalse);
    expect(server.queuedCount, 1);

    for (var i = 0; i < 60; i++) {
      sdk.track('more');
    }
    expect(await sdk.flush(), isFalse);
    await sdk.feedback('hello');
    await sdk.completeSurvey('s1', {});
    sdk.captureNativeCrash('Crash', 1700000000000);
    expect(await sdk.flush(), isFalse);
    expect(server.queuedCount, 1);
    expect(sdk.pendingFeedback, 1);
    expect(sdk.pendingSurveyResponses, 1);
    final stored = await SharedPreferences.getInstance();
    expect(stored.getString('pulso.pk_throttle'), contains('native'));

    // Flags and survey fetches are not limited.
    await sdk.refreshFlags();
    await sdk.surveys();
    expect(server.count('/v1/flags'), 1);
    expect(server.count('/v1/surveys'), 1);

    sdk.elapsePause(const Duration(seconds: 59));
    expect(await sdk.flush(), isFalse);
    expect(server.queuedCount, 1);

    server.status = 200;
    sdk.elapsePause(const Duration(milliseconds: 1100));
    expect(await sdk.flush(), isTrue);
    final batches = server.ids('/v1/ingest');
    expect(batches[1].take(batches[0].length), batches[0]);
    final all = batches.skip(1).expand((ids) => ids).toList();
    expect(all.toSet().length, all.length);
    expect(server.count('/v1/feedback'), 1);
    expect(server.count('/v1/surveys/responses'), 1);
    sdk.close();
  });

  test('feedback and survey outcomes start the pause', () async {
    for (final path in ['/v1/feedback', '/v1/surveys/responses']) {
      final server = ThrottlingServer('60', status: 503);
      final sdk = await server.client();
      if (path == '/v1/feedback') {
        await sdk.feedback('hello');
      } else {
        await sdk.completeSurvey('s1', {});
      }
      sdk.track('event');
      expect(await sdk.flush(), isFalse);
      expect(server.queuedCount, 1);
      server.status = 200;
      sdk.elapsePause(const Duration(seconds: 60));
      expect(await sdk.flush(), isTrue);
      expect(server.ids(path)[1], server.ids(path)[0]);
      expect(server.queuedCount, 3);
      sdk.close();
    }
  });

  test('ignores missing and invalid values', () async {
    final values = [
      null,
      '',
      '0',
      '-5',
      '1.5',
      'soon',
      '60, 60',
      'Wed, 21 Oct 2015 07:28:00 GMT'
    ];
    for (final (value, status) in [
      for (final value in values) (value, 429),
      ('60', 500)
    ]) {
      final server = ThrottlingServer(value, status: status);
      final sdk = await server.client();
      sdk.track('event');
      await sdk.flush();
      await sdk.flush();
      expect(server.queuedCount, 2, reason: '$value $status');
      sdk.close();
    }
  });

  test('waits one hour at most', () async {
    for (final value in ['86400', '9' * 40]) {
      final server = ThrottlingServer(value);
      final sdk = await server.client();
      sdk.track('event');
      await sdk.flush();
      sdk.elapsePause(const Duration(seconds: 3599));
      await sdk.flush();
      expect(server.queuedCount, 1);
      sdk.elapsePause(const Duration(milliseconds: 1100));
      await sdk.flush();
      expect(server.queuedCount, 2);
      sdk.close();
    }
  });

  testWidgets('sends by itself when the pause ends', (tester) async {
    final server = ThrottlingServer('60');
    final sdk = await server.client();
    sdk.track('event');
    await sdk.flush();
    server.status = 200;
    // The fake timers and the pause clock move separately.
    await tester.pump(const Duration(seconds: 30));
    expect(server.queuedCount, 1);
    sdk.elapsePause(const Duration(seconds: 61));
    await tester.pump(const Duration(seconds: 31));
    expect(server.queuedCount, 2);
    expect(server.ids('/v1/ingest')[1], server.ids('/v1/ingest')[0]);
    sdk.close();
  });
}
