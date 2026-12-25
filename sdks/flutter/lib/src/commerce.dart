part of '../pulso_sdk.dart';

/// Subscription status and purchase flows.
extension _Commerce on Pulso {
  void _recordSubscription(
      String customer, List<String> active, String? entitlement) {
    if (!_enabled) return;
    if (_customer != customer) {
      linkRevenueCat(customer);
      _customer = customer;
      _subscription = null;
    }
    final keys = active.toSet().toList()..sort();
    final premium =
        entitlement == null ? keys.isNotEmpty : keys.contains(entitlement);
    setSuperProperties({'premium': premium});
    final signature = jsonEncode([keys, premium]);
    if (signature != _subscription)
      track(
          _subscription == null
              ? 'subscription_status'
              : 'subscription_changed',
          {'entitlements': keys});
    _subscription = signature;
  }

  Future<T> _purchaseFlow<T>(String kind, FutureOr<T> Function() action,
      String? product, bool Function(Object)? cancelled) async {
    final props = {if (product != null) 'product': product};
    track(kind == 'paywall' ? 'paywall_viewed' : '${kind}_started', props);
    try {
      final result = await action();
      if (kind != 'paywall') track('${kind}_completed', props);
      return result;
    } catch (e) {
      track(kind + ((cancelled?.call(e) ?? false) ? '_cancelled' : '_failed'),
          props);
      rethrow;
    } finally {
      if (kind == 'paywall') track('paywall_closed');
    }
  }
}
