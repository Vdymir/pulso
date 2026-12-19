import 'package:pulso_sdk/pulso_sdk.dart';

extension PulsoEvents on Pulso {
  void track_purchase_completed({required String p_product, required double p_price}) => track("purchase_completed", {"product": p_product, "price": p_price});
  void track_trial_started({required bool p_annual}) => track("trial_started", {"annual": p_annual});
  void track_demo_tap() => track("demo_tap", {});
}
