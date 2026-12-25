part of '../pulso_sdk.dart';

class PulsoNavigatorObserver extends NavigatorObserver {
  final Pulso client;
  PulsoNavigatorObserver(this.client);
  void _visit(Route<dynamic>? route) {
    final name = route?.settings.name;
    if (name != null) client.screen(name.split('?').first);
  }

  @override
  void didPush(Route<dynamic> route, Route<dynamic>? previousRoute) =>
      _visit(route);
  @override
  void didPop(Route<dynamic> route, Route<dynamic>? previousRoute) =>
      _visit(previousRoute);
  @override
  void didReplace({Route<dynamic>? newRoute, Route<dynamic>? oldRoute}) =>
      _visit(newRoute);
}
