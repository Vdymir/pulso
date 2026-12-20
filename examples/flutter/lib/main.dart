// Keep compatibility with Flutter releases before the Material library split.
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:pulso_sdk/pulso_sdk.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final client = await Pulso.create(
    publicKey: 'pk_demo',
    endpoint: 'https://example.invalid',
    // This release's version and build (Flutter's default 1.0.0+1 here).
    appVersion: '1.0.0',
    buildNumber: '1',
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
      home: Scaffold(
        body: Center(
          child: ElevatedButton(
            onPressed: () async {
              client.track('demo_tap');
              await http.get(Uri.parse('https://example.invalid/items'));
              await client.flush();
            },
            child: const Text('Send demo event'),
          ),
        ),
      ),
    ),
  );
  WidgetsBinding.instance.addPostFrameCallback((_) {
    load.end();
    client.markAppReady();
  });
}
