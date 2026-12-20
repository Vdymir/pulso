// Keep compatibility with Flutter releases before the Material library split.
// ignore: deprecated_member_use
import 'package:flutter/material.dart';
import 'package:pulso_sdk/pulso_sdk.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  final client = await Pulso.create(
    publicKey: 'pk_demo',
    endpoint: 'https://example.invalid',
    captureUnhandled: true,
  );
  await client.collectNativeCrashes();
  final campaign = PulsoCampaign.fromUri(Uri.base);
  if (campaign != null) client.trackCampaign(campaign);
  runApp(
    MaterialApp(
      navigatorObservers: [client.navigatorObserver],
      home: Scaffold(
        body: Center(
          child: ElevatedButton(
            onPressed: () async {
              client.track('demo_tap');
              await client.flush();
            },
            child: const Text('Send demo event'),
          ),
        ),
      ),
    ),
  );
}
