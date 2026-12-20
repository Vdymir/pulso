/** Where an app open came from: the `utm_*` query parameters without their prefix. */
export interface Campaign {
  source?: string | null;
  medium?: string | null;
  campaign?: string | null;
  term?: string | null;
  content?: string | null;
}

/** The reserved track event that carries a campaign. The server keeps only the fields of {@link Campaign}. */
export const CAMPAIGN_EVENT = "campaign_open";
const FIELDS = ["source", "medium", "campaign", "term", "content"] as const;
const MAX = 100;

const value = (raw: unknown): string | undefined => {
  if (typeof raw !== "string") return undefined;
  const clean = raw.trim().slice(0, MAX).trim();
  return clean && !/:\/\/|[@?&=]/.test(clean) ? clean : undefined;
};

/**
 * Keep only the allowed campaign fields, trimmed and cut to 100 characters. Values that look like a URL, query or
 * email are dropped. Returns null when source, medium and campaign are all missing.
 */
export const cleanCampaign = (campaign: Campaign | null | undefined): Record<string, string> | null => {
  if (!campaign) return null;
  const out: Record<string, string> = {};
  for (const field of FIELDS) {
    const v = value(campaign[field]);
    if (v !== undefined) out[field] = v;
  }
  return (out.source ?? out.medium ?? out.campaign) ? out : null;
};

/**
 * Read the `utm_*` parameters of a landing or deep link URL. Only those values are kept: the URL itself is never
 * stored or sent. Returns null when the URL has no campaign.
 */
export const campaignFromUrl = (url: string | URL): Campaign | null => {
  let params: URLSearchParams;
  try {
    params = new URL(String(url), "http://relative.invalid").searchParams;
  } catch {
    return null;
  }
  const campaign: Campaign = {};
  for (const field of FIELDS) {
    const v = params.get(`utm_${field}`);
    if (v !== null) campaign[field] = v;
  }
  return cleanCampaign(campaign);
};
