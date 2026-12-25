// Saved cohorts (apps/server/src/cohorts.ts).

export type CohortCondition =
  | {
      type: "trait";
      key: string;
      op: "eq" | "neq" | "contains" | "gt" | "lt" | "exists" | "not_exists";
      value?: string | number;
    }
  | { type: "platform" | "app_version"; op: "eq" | "neq"; value: string }
  | { type: "first_seen"; op: "within" | "before"; days: number }
  | {
      type: "event";
      op: "did" | "did_not";
      kind: "track" | "screen";
      name: string;
      count: number;
      days: number;
      where?: { key: string; value: string };
    }
  | { type: "revenue"; op: "paid" | "not_paid"; days: number };

export interface CohortDefinition {
  match: "all" | "any";
  activeDays: number;
  conditions: CohortCondition[];
}

/** What POST and PUT /api/apps/:appId/cohorts take. */
export interface CohortInput {
  name: string;
  description: string;
  definition: CohortDefinition;
}

export interface Cohort extends CohortInput {
  id: string;
  createdBy: string | null;
  createdAt: number;
  updatedAt: number;
}

/** What GET /api/apps/:appId/cohorts/:id/members and POST /api/apps/:appId/cohorts/preview return. */
export interface CohortMembership {
  size: number;
  population: number;
  members: { userKey: string; firstSeen: number; lastSeen: number; sessions: number }[];
  nextCursor: string | null;
  computedAt: number;
}
