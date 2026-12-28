// Keep compatibility with Flutter releases before the Material library split.
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:pulso_sdk/pulso_sdk.dart';
import 'package:pulso_sdk/survey_ui.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final client = await Pulso.create(
    publicKey: 'pk_demo',
    endpoint: 'https://example.invalid',
    // This release's version and build (Flutter's default 1.0.0+1 here).
    appVersion: '1.0.0',
    buildNumber: '1',
    deployment: const PulsoDeployment(
      releaseId: 'demo-1.0.0',
      environment: 'development',
    ),
    captureUnhandled: true,
  );
  // Crashes and ANRs (Android), crashes and hangs (iOS) of earlier runs.
  await client.collectNativeCrashes();
  final campaign = PulsoCampaign.fromUri(Uri.base);
  if (campaign != null) client.trackCampaign(campaign);
  client.setTracePropagationTargets(['https://example.invalid']);
  // Measures each request and adds traceparent only for the origins above.
  final http = PulsoHttpClient(client);
  final load = client.startScreenLoad('Home');
  runApp(
    MaterialApp(
      navigatorObservers: [client.navigatorObserver],
      // Opens an active survey in the ready-made form when its trigger event is tracked.
      home: PulsoSurveys(client: client, child: DemoHome(client: client, http: http)),
    ),
  );
  WidgetsBinding.instance.addPostFrameCallback((_) {
    load.end();
    client.markAppReady();
  });
}

class DemoHome extends StatelessWidget {
  const DemoHome({super.key, required this.client, required this.http});
  final Pulso client;
  final PulsoHttpClient http;

  @override
  Widget build(BuildContext context) => Scaffold(
        body: Center(
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              ElevatedButton(
                onPressed: () async {
                  client.track('demo_tap');
                  await http.get(Uri.parse('https://example.invalid/items'));
                  await client.flush();
                },
                child: const Text('Send demo event'),
              ),
              // A survey whose trigger is checkout_completed opens in a bottom sheet.
              ElevatedButton(
                onPressed: () => client.track('checkout_completed'),
                child: const Text('Complete checkout'),
              ),
              // Surveys without a trigger open where the app decides.
              ElevatedButton(
                onPressed: () async {
                  final surveys = await client.surveys();
                  final survey = surveys.where((s) => s.trigger == null).firstOrNull;
                  if (survey == null || !context.mounted) return;
                  await showPulsoSurvey(context, client: client, survey: survey);
                },
                child: const Text('Give feedback'),
              ),
            ],
          ),
        ),
      );
}
