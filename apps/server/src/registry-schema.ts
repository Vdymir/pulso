// Tables of the release registry. openDb (db.ts) runs it on every start, so each statement must be safe to repeat.

export const REGISTRY_SCHEMA = `
-- Logical releases and the commit that each was built from. id is the releaseId that apps declare. Rows never change.
CREATE TABLE IF NOT EXISTS releases (
  seq INTEGER PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  commit_sha TEXT NOT NULL,
  repository TEXT,
  created_at INTEGER NOT NULL,
  UNIQUE (app_id, id)
);
CREATE INDEX IF NOT EXISTS releases_commit ON releases(app_id, commit_sha);

-- Built files, by hex SHA-256. What a file is never changes, so an app has one row per file, whatever releases ship it.
CREATE TABLE IF NOT EXISTS artifacts (
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  platform TEXT, app_version TEXT, build_number TEXT, runtime_version TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (app_id, id)
);

CREATE TABLE IF NOT EXISTS release_artifacts (
  app_id TEXT NOT NULL,
  release_id TEXT NOT NULL,
  artifact_id TEXT NOT NULL,
  PRIMARY KEY (app_id, release_id, artifact_id),
  FOREIGN KEY (app_id, release_id) REFERENCES releases(app_id, id) ON DELETE CASCADE,
  FOREIGN KEY (app_id, artifact_id) REFERENCES artifacts(app_id, id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS release_artifacts_artifact ON release_artifacts(app_id, artifact_id);

-- Rollouts of a release to an environment. id is the deploymentId that apps declare.
CREATE TABLE IF NOT EXISTS deployments (
  seq INTEGER PRIMARY KEY,
  app_id TEXT NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
  id TEXT NOT NULL,
  release_id TEXT NOT NULL,
  environment TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  UNIQUE (app_id, id),
  FOREIGN KEY (app_id, release_id) REFERENCES releases(app_id, id)
);
CREATE INDEX IF NOT EXISTS deployments_release ON deployments(app_id, release_id);

-- What a deployment put on each platform. NULL means unknown or not applicable.
CREATE TABLE IF NOT EXISTS deployment_targets (
  app_id TEXT NOT NULL,
  deployment_id TEXT NOT NULL,
  platform TEXT NOT NULL,
  artifact_id TEXT, app_version TEXT, build_number TEXT, runtime_version TEXT, channel TEXT, update_id TEXT,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (app_id, deployment_id, platform),
  FOREIGN KEY (app_id, deployment_id) REFERENCES deployments(app_id, id) ON DELETE CASCADE,
  FOREIGN KEY (app_id, artifact_id) REFERENCES artifacts(app_id, id)
);
CREATE INDEX IF NOT EXISTS deployment_targets_update ON deployment_targets(app_id, update_id);
CREATE INDEX IF NOT EXISTS deployment_targets_artifact ON deployment_targets(app_id, artifact_id);
`;
