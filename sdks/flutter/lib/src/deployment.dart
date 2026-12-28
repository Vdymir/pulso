part of '../pulso_sdk.dart';

/// The release and deployment this copy of the app belongs to, sent with every event. Leave out what the
/// app cannot know: a missing value is stored as unknown, never guessed. Values are trimmed, and one that
/// is empty, longer than 80 characters or has square brackets or control characters is left out.
class PulsoDeployment {
  /// Your name for the logical release, shared by all its builds and deployments.
  final String? releaseId;

  /// The one rollout that delivered this copy, as your CI or host names it.
  final String? deploymentId;

  /// Where it was deployed, such as `production` or `preview`. Not the environment of purchases.
  final String? environment;
  const PulsoDeployment({this.releaseId, this.deploymentId, this.environment});

  static final _unusable = RegExp(r'[\[\]\x00-\x1f\x7f]');

  /// A cut ID could name another release, so a value that does not fit is dropped rather than shortened.
  static String? _known(String? value) {
    final text = value?.trim() ?? '';
    return text.isEmpty || text.length > 80 || _unusable.hasMatch(text)
        ? null
        : text;
  }
}

extension _DeploymentContext on Pulso {
  Data get _context => {
        'platform': platform,
        for (final (key, value) in [
          ('appVersion', appVersion),
          ('buildNumber', buildNumber),
          ('releaseId', PulsoDeployment._known(deployment.releaseId)),
          ('deploymentId', PulsoDeployment._known(deployment.deploymentId)),
          ('environment', PulsoDeployment._known(deployment.environment)),
        ])
          if (value != null) key: value
      };
}
