# Release health

[Español](release-health.es.md)

Under **Stability → Releases** the dashboard compares the versions of each app per platform: adoption, crash-free sessions and users, the change against the previous version, new issues and the buyers a release hurt. To see two of them side by side, with speed, conversion and purchases, [compare them](release-comparison.md). The same data is available to members and API tokens with the `read` permission:

```sh
curl -H "Authorization: Bearer $PULSO_TOKEN" "https://pulso.example.invalid/api/apps/$APP_ID/release-health?days=30"
```

## Definitions

| Figure              | How it is measured                                                                                                                                                                                                                                      |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Attribution         | Sessions, errors and crashes count toward the `appVersion` and platform sent with them, so a crash belongs to the build that produced it, not to the version the user runs today.                                                                       |
| Adoption            | Share of a platform's users whose latest session in the period ran this version. A platform adds up to 100 %.                                                                                                                                           |
| Crash-free sessions | Sessions without a fatal report linked to them, over all sessions of the version.                                                                                                                                                                       |
| Crash-free users    | Users without a crashed session, over all users of the version.                                                                                                                                                                                         |
| Unlinked fatal      | Fatal reports without a session (such as those sent while analytics consent is off), or whose session never reached the server. Native crashes collected on the next launch are detached on purpose. They are counted apart, never in crash-free rates. |
| Regression          | Crash-free sessions at least 0.5 points below the closest older version with 30 or more sessions, both versions with 30 or more sessions, significant at 95 % (one-sided two-proportion z-test).                                                        |
| New issues          | Issues first seen in this version during the period.                                                                                                                                                                                                    |
| Buyers affected     | Users with a paid production purchase who had a crashed session or a fatal report, linked or not, on the version.                                                                                                                                       |

Sessions without an app version appear as **Unknown** and are never judged. The coverage figures show how many sessions carry a version and how many fatal reports are linked to a session, so you can tell when a rate rests on partial data.
