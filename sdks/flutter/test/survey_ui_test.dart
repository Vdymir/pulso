import 'dart:convert';
// Keep compatibility with Flutter releases before the Material library split.
// ignore: deprecated_member_use
import 'package:flutter/cupertino.dart' show CupertinoLocalizations, DefaultCupertinoLocalizations;
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:pulso_sdk/pulso_sdk.dart';
import 'package:pulso_sdk/survey_ui.dart';
import 'package:shared_preferences/shared_preferences.dart';

const everyType = {
  'id': 'checkout',
  'name': 'Checkout',
  'trigger': 'checkout_completed',
  'questions': [
    {'id': 'stars', 'type': 'rating', 'prompt': 'Rate us', 'required': true, 'lowLabel': 'Bad', 'highLabel': 'Great'},
    {'id': 'nps', 'type': 'nps', 'prompt': 'Recommend us?', 'required': false, 'highLabel': 'Very likely'},
    {
      'id': 'plan',
      'type': 'single',
      'prompt': 'Your plan?',
      'required': true,
      'choices': ['Free', 'Pro']
    },
    {
      'id': 'uses',
      'type': 'multiple',
      'prompt': 'What do you use?',
      'required': true,
      'choices': ['Charts', 'Alerts', 'Flags']
    },
    {'id': 'why', 'type': 'text', 'prompt': 'Anything else?', 'required': false},
  ]
};

/// Fake server that records every survey outcome it receives.
class FakeServer {
  final outcomes = <Map<String, dynamic>>[];
  int fetches = 0;

  Future<Pulso> client() => Pulso.create(
      publicKey: 'pk_demo',
      endpoint: 'https://example.invalid',
      observe: false,
      client: MockClient((request) async {
        final body = jsonDecode(request.body) as Map<String, dynamic>;
        switch (request.url.path) {
          case '/v1/surveys':
            fetches++;
            return http.Response(
                jsonEncode({
                  'surveys': [everyType]
                }),
                200);
          case '/v1/surveys/responses':
            outcomes.add(body);
            return http.Response('{"accepted":true}', 200);
          case '/v1/ingest':
            final events = body['events'] as List;
            return http.Response(jsonEncode({'accepted': events.length, 'rejected': 0}), 200);
        }
        return http.Response('{}', 200);
      }));

  List<String> get kinds => outcomes.map((o) => o['kind'] as String).toList();
}

final survey = PulsoSurvey(id: 'checkout', name: 'Checkout', trigger: 'checkout_completed', questions: const [
  PulsoSurveyQuestion(
      id: 'stars',
      type: PulsoSurveyQuestionType.rating,
      prompt: 'Rate us',
      required: true,
      lowLabel: 'Bad',
      highLabel: 'Great'),
  PulsoSurveyQuestion(id: 'nps', type: PulsoSurveyQuestionType.nps, prompt: 'Recommend us?', highLabel: 'Very likely'),
  PulsoSurveyQuestion(
      id: 'plan', type: PulsoSurveyQuestionType.single, prompt: 'Your plan?', required: true, choices: ['Free', 'Pro']),
  PulsoSurveyQuestion(
      id: 'uses',
      type: PulsoSurveyQuestionType.multiple,
      prompt: 'What do you use?',
      required: true,
      choices: ['Charts', 'Alerts', 'Flags']),
  PulsoSurveyQuestion(id: 'why', type: PulsoSurveyQuestionType.text, prompt: 'Anything else?'),
]);

Future<(FakeServer, Pulso)> start(WidgetTester tester, {bool consent = true}) async {
  SharedPreferences.setMockInitialValues({});
  final server = FakeServer();
  final client = (await tester.runAsync(server.client))!;
  if (!consent) client.setConsent(false);
  addTearDown(client.close);
  return (server, client);
}

/// Lets the SDK store and send outcomes outside the fake clock.
Future<void> settle(WidgetTester tester) async {
  await tester.runAsync(() => Future<void>.delayed(const Duration(milliseconds: 50)));
  await tester.pumpAndSettle();
}

/// English framework texts for any locale, so tests need no translations of Flutter's own texts.
class AnyLocale<T> extends LocalizationsDelegate<T> {
  final LocalizationsDelegate<T> english;
  const AnyLocale(this.english);
  @override
  bool isSupported(Locale locale) => true;
  @override
  Future<T> load(Locale locale) => english.load(const Locale('en'));
  @override
  bool shouldReload(AnyLocale<T> old) => false;
}

Widget app(Widget child, {Locale? locale}) => MaterialApp(
    locale: locale,
    supportedLocales: const [Locale('en'), Locale('es')],
    localizationsDelegates: const [
      AnyLocale<MaterialLocalizations>(DefaultMaterialLocalizations.delegate),
      AnyLocale<WidgetsLocalizations>(DefaultWidgetsLocalizations.delegate),
      AnyLocale<CupertinoLocalizations>(DefaultCupertinoLocalizations.delegate),
    ],
    home: Scaffold(body: child));

void main() {
  testWidgets('shows every question type once and completes with valid answers', (tester) async {
    final (server, client) = await start(tester);
    final finished = <PulsoSurveyOutcome>[];
    await tester.pumpWidget(app(PulsoSurveyForm(client: client, survey: survey, onFinish: finished.add)));
    // Rebuilding doesn't record shown again.
    await tester.pumpWidget(app(PulsoSurveyForm(client: client, survey: survey, onFinish: finished.add)));
    await settle(tester);
    expect(server.kinds, ['shown']);

    expect(find.text('Checkout'), findsOneWidget);
    for (final prompt in ['Rate us', 'Recommend us?', 'Your plan?', 'What do you use?', 'Anything else?']) {
      expect(find.textContaining(prompt, findRichText: true), findsOneWidget);
    }
    expect(find.text('Bad'), findsOneWidget);
    expect(find.text('Very likely'), findsOneWidget);
    // 1-5 and 0-10.
    expect(find.text('5'), findsNWidgets(2));
    expect(find.text('0'), findsOneWidget);
    expect(find.text('10'), findsOneWidget);
    expect(find.byType(CheckboxListTile), findsNWidgets(3));
    expect(find.byType(TextField), findsOneWidget);

    // Required questions block the submission and show an error each.
    await tester.ensureVisible(find.text('Submit'));
    await tester.tap(find.text('Submit'));
    await tester.pumpAndSettle();
    expect(find.text('Please answer this question.'), findsNWidgets(3));
    expect(finished, isEmpty);

    await tester.ensureVisible(find.text('4').first);
    await tester.tap(find.text('4').first);
    await tester.pump();
    expect(find.text('Please answer this question.'), findsNWidgets(2));
    await tester.ensureVisible(find.text('Pro'));
    await tester.tap(find.text('Pro'));
    await tester.ensureVisible(find.text('Flags'));
    // Sent in the question's order, not the order of the taps.
    for (final choice in ['Flags', 'Charts', 'Alerts', 'Alerts']) {
      await tester.tap(find.text(choice));
      await tester.pump();
    }
    await tester.enterText(find.byType(TextField), '  Faster charts  ');
    await tester.ensureVisible(find.text('Submit'));
    await tester.tap(find.text('Submit'));
    await tester.pump();
    expect(find.text('Please answer this question.'), findsNothing);
    // A second tap does nothing.
    await tester.tap(find.text('Submit'));
    await tester.tap(find.text('Not now'));
    await settle(tester);

    final answers = {
      'stars': 4,
      'plan': 'Pro',
      'uses': ['Charts', 'Flags'],
      'why': 'Faster charts'
    };
    expect(finished.length, 1);
    expect((finished.single as PulsoSurveyCompleted).answers, answers);
    expect(server.kinds, ['shown', 'completed']);
    expect(server.outcomes.last['surveyId'], 'checkout');
    expect(server.outcomes.last['answers'], answers);
    expect(await tester.runAsync(client.surveys), isEmpty);
  });

  testWidgets('blank text and empty multiple choice count as no answer', (tester) async {
    final (server, client) = await start(tester);
    final short = PulsoSurvey(id: 's', name: '', questions: const [
      PulsoSurveyQuestion(id: 'why', type: PulsoSurveyQuestionType.text, prompt: 'Why?', required: true),
      PulsoSurveyQuestion(
          id: 'uses', type: PulsoSurveyQuestionType.multiple, prompt: 'Uses?', required: true, choices: ['A', 'B']),
    ]);
    PulsoSurveyOutcome? outcome;
    await tester.pumpWidget(app(PulsoSurveyForm(client: client, survey: short, onFinish: (o) => outcome = o)));
    await tester.enterText(find.byType(TextField), '   ');
    await tester.tap(find.text('A'));
    await tester.pump();
    await tester.tap(find.text('A'));
    await tester.pump();
    await tester.ensureVisible(find.text('Submit'));
    await tester.tap(find.text('Submit'));
    await tester.pumpAndSettle();
    expect(find.text('Please answer this question.'), findsNWidgets(2));
    expect(outcome, isNull);
    await settle(tester);
    expect(server.kinds, ['shown']);
  });

  testWidgets('text answers fit the server limit in UTF-16 code units, even with emoji', (tester) async {
    final (server, client) = await start(tester);
    final short = PulsoSurvey(
      id: 's',
      name: '',
      questions: const [
        PulsoSurveyQuestion(id: 'why', type: PulsoSurveyQuestionType.text, prompt: 'Why?', required: true),
      ],
    );
    PulsoSurveyOutcome? outcome;
    await tester.pumpWidget(app(PulsoSurveyForm(client: client, survey: short, onFinish: (o) => outcome = o)));
    // 1,500 characters, but 3,001 UTF-16 code units: the server counts the latter.
    await tester.enterText(find.byType(TextField), 'a${'😀' * 1500}');
    final field = tester.widget<TextField>(find.byType(TextField)).controller!.text;
    expect(field.length, lessThanOrEqualTo(2000));
    expect(field.length, 1999);
    await tester.ensureVisible(find.text('Submit'));
    await tester.tap(find.text('Submit'));
    await settle(tester);

    final answer = (outcome! as PulsoSurveyCompleted).answers['why']! as String;
    expect(answer.length, lessThanOrEqualTo(2000));
    expect(answer, 'a${'😀' * 999}');
    // Well formed: no surrogate half was cut off, so it survives a UTF-8 round trip.
    expect(utf8.decode(utf8.encode(answer)), answer);
    expect(server.outcomes.last['answers'], {'why': answer});
  });

  testWidgets('Not now dismisses once', (tester) async {
    final (server, client) = await start(tester);
    final finished = <PulsoSurveyOutcome>[];
    await tester.pumpWidget(app(PulsoSurveyForm(client: client, survey: survey, onFinish: finished.add)));
    await tester.ensureVisible(find.text('Not now'));
    await tester.tap(find.text('Not now'));
    await tester.pump();
    await tester.tap(find.text('Submit'));
    await settle(tester);
    expect(finished.single, isA<PulsoSurveyDismissed>());
    expect(server.kinds, ['shown', 'dismissed']);
  });

  testWidgets('without consent the form closes and sends nothing', (tester) async {
    final (server, client) = await start(tester, consent: false);
    final finished = <PulsoSurveyOutcome>[];
    await tester.pumpWidget(app(PulsoSurveyForm(client: client, survey: survey, onFinish: finished.add)));
    await tester.ensureVisible(find.text('Not now'));
    await tester.tap(find.text('Not now'));
    await settle(tester);
    expect(finished.single, isA<PulsoSurveyDismissed>());
    expect(server.outcomes, isEmpty);
    expect(client.pendingSurveyResponses, 0);
  });

  testWidgets('labels follow the locale and can be replaced', (tester) async {
    final (_, client) = await start(tester);
    await tester.pumpWidget(app(PulsoSurveyForm(client: client, survey: survey), locale: const Locale('es')));
    expect(find.text('Enviar'), findsOneWidget);
    expect(find.text('Ahora no'), findsOneWidget);
    expect(find.textContaining('Obligatoria', findRichText: true), findsNWidgets(3));
    expect(find.widgetWithText(TextField, 'Tu respuesta'), findsOneWidget);
    await tester.ensureVisible(find.text('Enviar'));
    await tester.tap(find.text('Enviar'));
    await tester.pumpAndSettle();
    expect(find.text('Responde esta pregunta.'), findsNWidgets(3));

    final custom = PulsoSurveyLabels.english.copyWith(submit: 'Send', scaleValue: (v, max) => '$v out of $max');
    await tester
        .pumpWidget(app(PulsoSurveyForm(client: client, survey: survey, labels: custom), locale: const Locale('es')));
    expect(find.text('Send'), findsOneWidget);
    expect(find.text('Not now'), findsOneWidget);
    expect(find.bySemanticsLabel('3 out of 5'), findsOneWidget);

    expect(PulsoSurveyLabels.forLocale(const Locale('es', 'MX')), same(PulsoSurveyLabels.spanish));
    expect(PulsoSurveyLabels.forLocale(const Locale('fr')), same(PulsoSurveyLabels.english));
  });

  testWidgets('is accessible', (tester) async {
    final handle = tester.ensureSemantics();
    final (_, client) = await start(tester);
    await tester.pumpWidget(app(PulsoSurveyForm(client: client, survey: survey)));

    final header = tester.getSemantics(find.text('Checkout'));
    expect(header, isSemantics(isHeader: true));
    final prompt = tester.getSemantics(find.textContaining('Rate us', findRichText: true));
    expect(prompt.label, contains('Required'));
    expect(prompt, isSemantics(isHeader: true));

    // Scale values are buttons with their position, and the ends add their labels.
    expect(find.bySemanticsLabel('1 of 5, Bad'), findsOneWidget);
    expect(find.bySemanticsLabel('5 of 5, Great'), findsOneWidget);
    expect(find.bySemanticsLabel('10 of 10, Very likely'), findsOneWidget);
    expect(find.bySemanticsLabel('0 of 10'), findsOneWidget);
    var four = tester.getSemantics(find.bySemanticsLabel('4 of 5'));
    expect(four, isSemantics(isButton: true, isSelected: false, hasTapAction: true));
    await tester.tap(find.bySemanticsLabel('4 of 5'));
    await tester.pump();
    four = tester.getSemantics(find.bySemanticsLabel('4 of 5'));
    expect(four, isSemantics(isSelected: true));

    // Single choice rows are a mutually exclusive group; multiple choice rows say how to answer.
    await tester.ensureVisible(find.text('Pro'));
    await tester.tap(find.text('Pro'));
    await tester.pump();
    // The sample does not bundle Material Icons. Neither state may fall back to a font glyph.
    for (final label in ['Free', 'Pro']) {
      final row = find.ancestor(of: find.text(label), matching: find.byType(Row)).first;
      expect(find.descendant(of: row, matching: find.byType(Icon)), findsNothing);
      final circles = find.byWidgetPredicate((widget) =>
          widget is DecoratedBox &&
          widget.decoration is BoxDecoration &&
          (widget.decoration as BoxDecoration).shape == BoxShape.circle);
      expect(find.descendant(of: row, matching: circles), findsNWidgets(label == 'Pro' ? 2 : 1));
    }
    final pro = tester.getSemantics(find.bySemanticsLabel('Pro'));
    expect(pro, isSemantics(isInMutuallyExclusiveGroup: true, isChecked: true, hasCheckedState: true));
    expect(tester.getSemantics(find.bySemanticsLabel('Free')), isSemantics(isChecked: false));
    final charts = tester.getSemantics(find.text('Charts'));
    expect(charts.hint, 'Select all that apply.');
    handle.dispose();
  });

  testWidgets('PulsoSurveys opens a triggered survey once and records a swipe as dismissed', (tester) async {
    final (server, client) = await start(tester);
    final closed = <PulsoSurveyOutcome>[];
    await tester.pumpWidget(
        app(PulsoSurveys(client: client, onFinish: (s, outcome) => closed.add(outcome), child: const Text('Home'))));
    client.track('checkout_completed');
    await settle(tester);
    expect(server.fetches, 1);
    expect(find.byType(PulsoSurveyForm), findsOneWidget);
    expect(find.text('Rate us', findRichText: true), findsNothing); // the prompt is part of a rich text
    expect(find.textContaining('Rate us', findRichText: true), findsOneWidget);

    // Tapping outside the sheet closes it without an answer.
    await tester.tapAt(const Offset(10, 10));
    await settle(tester);
    expect(find.byType(PulsoSurveyForm), findsNothing);
    expect(closed.single, isA<PulsoSurveyDismissed>());
    expect(server.kinds, ['shown', 'dismissed']);

    // Fires once per process, and the survey is no longer offered.
    client.track('checkout_completed');
    await settle(tester);
    expect(find.byType(PulsoSurveyForm), findsNothing);
    expect(await tester.runAsync(client.surveys), isEmpty);
  });

  testWidgets('PulsoSurveys completes in the sheet and stops listening when removed', (tester) async {
    final (server, client) = await start(tester);
    final closed = <PulsoSurveyOutcome>[];
    final navigator = GlobalKey<NavigatorState>();
    await tester.pumpWidget(MaterialApp(
        navigatorKey: navigator,
        builder: (context, child) =>
            PulsoSurveys(client: client, navigatorKey: navigator, onFinish: (s, o) => closed.add(o), child: child!),
        home: const Scaffold(body: Text('Home'))));
    client.track('checkout_completed');
    await settle(tester);
    await tester.tap(find.text('5').first);
    await tester.ensureVisible(find.text('Free'));
    await tester.tap(find.text('Free'));
    await tester.ensureVisible(find.text('Alerts'));
    await tester.tap(find.text('Alerts'));
    await tester.ensureVisible(find.text('Submit'));
    await tester.tap(find.text('Submit'));
    await settle(tester);
    expect(find.byType(PulsoSurveyForm), findsNothing);
    expect((closed.single as PulsoSurveyCompleted).answers, {
      'stars': 5,
      'plan': 'Free',
      'uses': ['Alerts']
    });
    expect(server.kinds, ['shown', 'completed']);

    // Removed: a new client's trigger opens nothing.
    await tester.pumpWidget(const MaterialApp(home: Text('Gone')));
    SharedPreferences.setMockInitialValues({});
    final other = FakeServer();
    final fresh = (await tester.runAsync(other.client))!;
    addTearDown(fresh.close);
    await tester.pumpWidget(MaterialApp(home: PulsoSurveys(client: fresh, child: const Text('Home'))));
    await tester.pumpWidget(const MaterialApp(home: Text('Gone')));
    fresh.track('checkout_completed');
    await settle(tester);
    expect(other.fetches, 0);
    expect(find.byType(PulsoSurveyForm), findsNothing);
  });
}
