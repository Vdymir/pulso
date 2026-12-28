// The attempts to fix an issue (protocol/issue-fix.md).

type Reported<T> = { value: T; reportedAt: number } | null;
type Match = "same_commit" | "other_commit" | "unknown";
type CommitState = "registered" | "unregistered" | "unknown";
interface Contained {
  /** `commit`: registered at exactly the fix commit. `declared`: only somebody's word. */
  basis: "commit" | "declared";
  registered: boolean;
  commitSha: string | null;
  registeredAt: number | null;
}

export interface FixDeployment extends Contained {
  deploymentId: string;
  releaseId: string | null;
  environment: string | null;
  platforms: string[];
}
export interface IssueFix {
  fixId: string;
  revision: number;
  createdAt: number;
  updatedAt: number;
  /** What clients said. Pulso did not verify it. */
  reported: {
    affectedCommit: Reported<string>;
    repository: Reported<string>;
    reproduction: Reported<{ outcome: "reproduced" | "not-reproduced" | "blocked"; confirmed: boolean; platform: string }>;
    regression: Reported<{ proven: boolean; platform: string }>;
    pullRequestUrl: Reported<string>;
    fixCommit: Reported<string>;
    ci: Reported<{ status: "passed" | "failed"; commitSha: string; url?: string }>;
    declaredReleases: Reported<string[]>;
    declaredDeployments: Reported<string[]>;
  };
  checked: { affectedCommit: CommitState; fixCommit: CommitState; reproduction: Match; regression: Match; ci: Match };
  contains: { releases: (Contained & { releaseId: string })[]; deployments: FixDeployment[]; more: boolean };
}
export interface IssueFixes {
  issueId: string;
  fixes: IssueFix[];
}
