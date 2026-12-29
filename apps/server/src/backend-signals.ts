// What every signal that backends send shares, without anything of one of them.

/** What a credential may write. One from before logs only writes traces, until somebody chooses otherwise. */
export const SIGNALS = ["traces", "logs"] as const;
export type Signal = (typeof SIGNALS)[number];

/** Why a whole request is not taken. */
export const REFUSALS = ["unsupported", "too_large", "timeout", "malformed", "rate_limited", "busy", "failed"] as const;
export type Refusal = (typeof REFUSALS)[number];
