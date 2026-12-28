# Did the fix work?

English · [Español](issue-verification.es.md) · [Link the fix](issue-fixes.md) · [Release recommendations](release-recommendations.md) · [Protocol](../protocol/issue-verification.md)

An issue without new errors may be fixed, or nobody may have reached that screen yet. Pulso compares how often the error happened before with how often it happens in the versions that have the fix, among the people who could have it.

**It never changes the issue.** You decide when to mark it as resolved.

## Before you start

- A [fix attempt](issue-fixes.md) with its commit.
- The deployment of that commit in the [release registry](release-registry.md), with its version and build or its update. That is how Pulso knows who has the fix.
- Users with analytics consent. SDKs need no changes.

## See it

Open the issue. Each attempt has a **Did it work?** section, with one answer for each platform:

| Answer                   | What it means                                                                                         |
| ------------------------ | ----------------------------------------------------------------------------------------------------- |
| **Not seen running**     | Nobody was seen using code with the fix, or Pulso does not know which one has it                      |
| **Not enough data**      | It is too soon, few people used it, or there is nothing to compare with. No errors proves nothing yet |
| **Better, not verified** | It clearly happens less, but there are still errors or a doubt                                        |
| **It still happens**     | With the fix it goes on, at half of the earlier rate or more                                          |
| **Verified**             | No errors with the fix, where there should have been several and chance could not explain it          |
| **It came back**         | It was verified and then happened again in code with the fix                                          |

Below are the sample, what is missing for a stronger answer, and the versions with their errors.

For example, 2,800 days of use reached the checkout before the fix and 280 had the error. With the fix there were 2,000 without any. At the earlier rate there would have been about 200, so it is **Verified**.

## How it counts

- **A day of use is one person on one day.** Somebody with ten errors in one day counts once.
- **By the version that ran, not by when the data arrived.** Errors of people who did not update, reports sent late and crashes of a previous session never count against the fix. The ones that do not say their version are shown as unknown.
- **Later versions do not have the fix by themselves.** Register them with their commit. If they were built from another one, [declare them](issue-fixes.md). A declared version is never **Verified**, because it is only somebody's word.
- **It does not look all the time.** There is a check every 6 hours for 14 days, since 200 people reached the flow with the fix. Reloading does not bring good news forward.
- **Each platform is apart.** A fix can work on iOS and not on Android.

### What comes before the error

Pulso looks for the screen or the event that comes before nearly all the errors, and only counts the people who reached it. If it is wrong, press **Change what comes before the error** and write the exact name of a screen, an event or a performance operation.

Choose something that happens with and without the error. An event such as `payment_failed` goes away with the error, and then nobody would seem exposed. If the fix gave the screen another name, use an event that both versions send.

Without that step, Pulso only knows who opened the app. It says so, and the answer is **Better, not verified** at most.

### New issues that look like this one

After a fix, the same error can appear with another name, because the code changed. Pulso shows the new issues with the same type, message or place. Open each one. If it is another problem, press **It is another problem**. Until then there is no **Verified**. They are never joined by themselves.

## How much use it needs

More the rarer the error is. These are the days of use without errors that it takes, with 14 days before the fix, the default thresholds and one platform:

| People | 1 in 10 days of use had it | 1 in 20 | 1 in 100 |
| ------ | -------------------------- | ------- | -------- |
| 300    | 118                        | 266     | 1,820    |
| 1,000  | 110                        | 239     | 1,448    |

It takes more when the errors belong to a few people who repeat them. The thresholds are the ones of the [recommendations](release-recommendations.md#thresholds): **with fewer than 200 people on each side there is no answer**, unless you lower that number.

## What it cannot say

- **That the fix is the cause.** The same release has other changes, and a problem of a server can end on the same day. Pulso warns when the versions without the fix also got better, and when you wrote down an incident for those days. It cannot see the rest.
- **That it never happens.** Verified is "clearly less than before, and none seen". In our simulations with a fix that left 1 of every 10 errors, it was called verified at some moment in up to 14% of the cases, and most of them later changed when an error arrived. With a fix that did nothing, or that left half of the errors, in none.
- **Anything about reports without a person.** The crashes that iOS and Android report on the next launch do not say whose they are in some SDKs. They are counted, but cannot be **Verified**.
- **Anything after the data is gone.** The answer is computed when you look. If [retention](privacy.md) deletes the days before the fix, it goes back to **Not enough data**. Write down the answer when you close the issue.
- **Anything about a fix that takes too long.** It is searched for 90 days after you register the deployment.

## From the API

With a token that has the `read` scope:

```sh
curl -fsS -H "Authorization: Bearer $PULSO_API_TOKEN" \
  "https://pulso.example.invalid/api/apps/$APP_ID/issues/$ISSUE_ID/fixes/pr-412/verification"
```

To correct the flow or dismiss a similar issue, send the `review.revision` that you read, with the `write` scope. Each list replaces the previous one:

```sh
curl -fsS -X PATCH -H "Authorization: Bearer $PULSO_API_TOKEN" -H "Content-Type: application/json" \
  -d '{"revision":0,"flows":[{"platform":"ios","kind":"screen","name":"Checkout"}],"dismissed":["OTHER_ISSUE_ID"]}' \
  "https://pulso.example.invalid/api/apps/$APP_ID/issues/$ISSUE_ID/fixes/pr-412/verification"
```

These changes are in the [audit log](audit-log.md). An agent reads the same with `pulso_fix_verification` of the [MCP server](mcp-tools.md), and cannot correct anything.
