import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';

/// Answers `readLaunch` as the native plugin does; null is what it says after the first client.
void nativeLaunch(Map<String, Object>? launch) =>
    TestDefaultBinaryMessengerBinding.instance.defaultBinaryMessenger
        .setMockMethodCallHandler(const MethodChannel('dev.pulso/diagnostics'),
            (call) async => call.method == 'readLaunch' ? launch : null);
