import 'dart:convert';
import 'dart:io';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:pulso_sdk/pulso_sdk.dart';
import 'package:shared_preferences/shared_preferences.dart';

const delivered = {
  'surveys': [
    {
      'id': 'checkout',
      'name': 'Checkout',
      'trigger': 'checkout_completed',
      'questions': [
        {
          'id': 'nps',
          'type': 'nps',
          'prompt': 'Recommend us?',
          'required': true,
          'lowLabel': 'No',
          'highLabel': 'Yes'
        },
        {
          'id': 'uses',
          'type': 'multiple',
          'prompt': 'What do you use?',
          'required': false,
          'choices': ['Charts', 'Alerts']
        },
        {
          'id': 'why',
          'type': 'text',
          'prompt': 'Anything else?',
          'required': false
        }
      ]
    },
    {
      'id': 'anytime',
      'name': 'Anytime',
      'trigger': null,
      'questions': [
        {'id': 'stars', 'type': 'rating', 'prompt': 'Rate us', 'required': true}
      ]
    }
  ]
};

/// Fake server: records every request body by path and answers with a status per path.
class FakeServer {
  final bodies = <String, List<Map<String, dynamic>>>{};
  Object surveys = delivered;
  int status = 200;
  bool offline = false;
  int count(String path) => bodies[path]?.length ?? 0;

  Future<Pulso> client() => Pulso.create(
      publicKey: 'pk_surveys',
      endpoint: 'https://example.invalid',
      appVersion: '2.1.0',
      observe: false,
      client: MockClient((request) async {
        final path = request.url.path;
        final body = jsonDecode(request.body) as Map<String, dynamic>;
        bodies.putIfAbsent(path, () => []).add(body);
        if (offline) throw http.ClientException('offline');
        switch (path) {
          case '/v1/surveys':
            return http.Response(jsonEncode(surveys), 200);
          case '/v1/surveys/responses':
            return http.Response(
                status == 200 ? '{"accepted":true}' : '{"error":"x"}', status);
          case '/v1/ingest':
            final events = body['events'] as List;
            return http.Response(
                jsonEncode({'accepted': events.length, 'rejected': 0}), 200);
        }
        return http.Response('{}', 200);
      }));
}

/// Lets asynchronous listeners run; they never run inside `track`.
Future<void> settle() => Future.delayed(const Duration(milliseconds: 50));

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  test('fetches, caches, gates and excludes surveys', () async {
    SharedPreferences.setMockInitialValues({});
    final server = FakeServer();
    final sdk = await server.client();
    final surveys = await sdk.surveys();
    expect(surveys.map((s) => s.id), ['checkout', 'anytime']);
    expect(surveys[0].questions.map((q) => q.type), [
      PulsoSurveyQuestionType.nps,
      PulsoSurveyQuestionType.multiple,
      PulsoSurveyQuestionType.text
    ]);
    expect(surveys[0].questions[1].choices, ['Charts', 'Alerts']);
    expect(surveys[0].questions[0].lowLabel, 'No');
    expect(surveys[1].trigger, isNull);
    final request = server.bodies['/v1/surveys']![0];
    expect(request, {
      'platform': sdk.platform,
      'appVersion': '2.1.0',
      'anonymousId': sdk.anonymousId
    });

    // Cached, then refreshed once stale and after identify.
    await sdk.surveys();
    expect(server.count('/v1/surveys'), 1);
    sdk.expireSurveyCache();
    await sdk.surveys();
    expect(server.count('/v1/surveys'), 2);
    sdk.identify('user-1');
    await sdk.surveys();
    expect(server.bodies['/v1/surveys']!.last['userId'], 'user-1');

    // A network error keeps the previous cache.
    server.offline = true;
    sdk.expireSurveyCache();
    expect((await sdk.surveys()).length, 2);
    server.offline = false;

    // Shown doesn't exclude; dismissed and completed do, across a restart.
    await sdk.surveyShown('anytime');
    await sdk.dismissSurvey('checkout');
    expect((await sdk.surveys()).map((s) => s.id), ['anytime']);
    await sdk.completeSurvey('anytime', {'stars': 5});
    sdk.close();
    expect(await sdk.surveys(), isEmpty);
    final restarted = await server.client();
    expect(await restarted.surveys(), isEmpty);

    // Without consent: nothing, and no request.
    restarted.setConsent(false);
    final before = server.count('/v1/surveys');
    expect(await restarted.surveys(), isEmpty);
    await restarted.completeSurvey('anytime', {'stars': 5});
    expect(restarted.pendingSurveyResponses, 0);
    expect(server.count('/v1/surveys'), before);
    // Revoking consent resets the person, so a new one may see both surveys again.
    restarted.setConsent(true);
    expect((await restarted.surveys()).map((s) => s.id), ['checkout', 'anytime']);
    restarted.close();
  });

  test('triggers fire once and only with consent', () async {
    SharedPreferences.setMockInitialValues({});
    final server = FakeServer();
    final sdk = await server.client();
    // No listener, no fetch.
    sdk.track('checkout_completed');
    await settle();
    expect(server.count('/v1/surveys'), 0);

    final seen = <String>[];
    final remove = sdk.onSurvey((survey) => seen.add(survey.id));
    sdk.track('checkout_completed');
    expect(seen, isEmpty);
    await settle();
    sdk.track('checkout_completed');
    sdk.track('anything');
    await settle();
    expect(seen, ['checkout']);
    expect(server.count('/v1/surveys'), 1);
    remove();
    sdk.close();

    SharedPreferences.setMockInitialValues({});
    final other = await FakeServer().client();
    final blocked = <String>[];
    other.onSurvey((survey) => blocked.add(survey.id));
    other.setConsent(false);
    other.track('checkout_completed');
    await settle();
    expect(blocked, isEmpty);
    other.close();
  });

  test('a survey without trigger never fires', () async {
    SharedPreferences.setMockInitialValues({});
    final server = FakeServer()
      ..surveys = {
        'surveys': [
          {
            'id': 'anytime',
            'name': 'Anytime',
            'trigger': null,
            'questions': [
              {'id': 'stars', 'type': 'rating', 'prompt': 'Rate us', 'required': true}
            ]
          }
        ]
      };
    final sdk = await server.client();
    final seen = <String>[];
    sdk.onSurvey((survey) => seen.add(survey.id));
    sdk.track('anytime');
    sdk.track('checkout_completed');
    await settle();
    expect(seen, isEmpty);
    expect((await sdk.surveys()).map((s) => s.id), ['anytime']);
    sdk.close();
  });

  test('the outbox persists, retries and drops', () async {
    SharedPreferences.setMockInitialValues({});
    final server = FakeServer()..offline = true;
    final sdk = await server.client();
    sdk.identify('user-1');
    await sdk.completeSurvey('checkout', {
      'nps': 9,
      'uses': ['Charts'],
      'why': 'Fast'
    });
    expect(sdk.pendingSurveyResponses, 1);
    sdk.close();

    // Restored after a restart, retried on 500, 429 and 408 with the same ID, then sent.
    server.offline = false;
    final restored = await server.client();
    expect(restored.pendingSurveyResponses, 1);
    for (final status in [500, 429, 408]) {
      server.status = status;
      expect(await restored.flush(), false);
      expect(restored.pendingSurveyResponses, 1, reason: 'retries $status');
    }
    server.status = 200;
    expect(await restored.flush(), true);
    expect(restored.pendingSurveyResponses, 0);
    // The offline attempt, the three retries and the accepted send all carry the same ID.
    final attempts = server.bodies['/v1/surveys/responses']!;
    expect(attempts.length, 5);
    expect(attempts.map((a) => a['id']).toSet().length, 1);
    final sent = attempts.last;
    expect(
        RegExp(r'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$')
            .hasMatch(sent['id'] as String),
        true);
    expect(sent['surveyId'], 'checkout');
    expect(sent['kind'], 'completed');
    expect(sent['userId'], 'user-1');
    expect(sent['platform'], restored.platform);
    expect(sent['appVersion'], '2.1.0');
    expect(sent.containsKey('sessionId') && sent.containsKey('anonymousId'), true);
    expect((sent['ts'] as int) > 0, true);
    expect(sent['answers'], {
      'nps': 9,
      'uses': ['Charts'],
      'why': 'Fast'
    });

    // Dropped on 422 and 404, without blocking the next outcome.
    for (final status in [422, 404]) {
      server.status = status;
      await restored.surveyShown('gone');
      expect(restored.pendingSurveyResponses, 0, reason: 'drops $status');
    }
    server.status = 200;
    await restored.dismissSurvey('checkout');
    await restored.surveyShown('anytime');
    expect(restored.pendingSurveyResponses, 0);
    final all = server.bodies['/v1/surveys/responses']!;
    for (final body in all.sublist(all.length - 2)) {
      expect(body.containsKey('answers'), false);
    }
    await restored.surveys();
    restored.close();

    // Requests for the conformance check against the protocol schemas. Retries repeat an ID.
    final path = Platform.environment['PULSO_CAPTURE'];
    if (path != null) {
      final ids = <Object?>{};
      File('$path.surveys').writeAsStringSync(jsonEncode({
        'request': server.bodies['/v1/surveys']!.first,
        'responses': all.where((r) => ids.add(r['id'])).toList()
      }));
    }
  });

  test('decodes surveys leniently', () async {
    SharedPreferences.setMockInitialValues({});
    final server = FakeServer()
      ..surveys = {
        'surveys': [
          'not a survey',
          {
            'id': 'future',
            'name': 'Future',
            'trigger': null,
            'questions': [
              {'id': 'x', 'type': 'slider', 'prompt': '?', 'required': true}
            ]
          },
          {
            'id': 'empty',
            'name': 'Empty',
            'trigger': null,
            'questions': [
              {'id': 'x', 'type': 'slider', 'prompt': '?'}
            ]
          },
          {
            'id': 'mixed',
            'name': 'Mixed',
            'trigger': 'open',
            'questions': [
              {'id': 'slider', 'type': 'slider', 'prompt': 'New type', 'required': false},
              {'id': 'stars', 'type': 'rating', 'prompt': 'Rate us', 'required': true},
              {'id': 'pick', 'type': 'single', 'prompt': 'No choices', 'required': false}
            ]
          },
          {
            'id': 'ok',
            'name': 'OK',
            'trigger': null,
            'extra': {'new': true},
            'questions': [
              {'id': 'why', 'type': 'text', 'prompt': 'Why?', 'required': true}
            ]
          }
        ]
      };
    final sdk = await server.client();
    final surveys = await sdk.surveys();
    expect(surveys.map((s) => s.id), ['mixed', 'ok']);
    expect(surveys[0].questions.map((q) => q.id), ['stars']);
    expect(surveys[0].trigger, 'open');
    sdk.close();
  });
}
