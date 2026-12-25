part of '../pulso_sdk.dart';

/// Where an app open came from: the `utm_*` query parameters without their prefix.
class PulsoCampaign {
  final String? source, medium, campaign, term, content;
  const PulsoCampaign(
      {this.source, this.medium, this.campaign, this.term, this.content});

  /// Reads the `utm_*` parameters of a deep or app link. Only those values are kept, never the URL.
  /// Returns null when the link has no source, medium or campaign.
  static PulsoCampaign? fromUri(Uri uri) {
    final Map<String, String> query;
    try {
      query = uri.queryParameters;
    } catch (_) {
      return null;
    }
    final campaign = PulsoCampaign(
        source: query['utm_source'],
        medium: query['utm_medium'],
        campaign: query['utm_campaign'],
        term: query['utm_term'],
        content: query['utm_content']);
    return campaign.props == null ? null : campaign;
  }

  static String? _clean(String? raw) {
    if (raw == null) return null;
    var value = raw.trim();
    if (value.length > 100) value = value.substring(0, 100).trim();
    if (value.isEmpty || value.contains('://') || value.contains(RegExp('[@?&=]')))
      return null;
    return value;
  }

  /// The allowed fields, trimmed and cut to 100 characters. Values that look like a URL, query or email
  /// are dropped. Null when source, medium and campaign are all missing.
  Map<String, String>? get props {
    final out = <String, String>{};
    final fields = {
      'source': source,
      'medium': medium,
      'campaign': campaign,
      'term': term,
      'content': content
    };
    fields.forEach((key, raw) {
      final value = _clean(raw);
      if (value != null) out[key] = value;
    });
    return (out['source'] ?? out['medium'] ?? out['campaign']) == null
        ? null
        : out;
  }
}
