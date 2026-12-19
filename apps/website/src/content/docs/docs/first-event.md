---
title: Send your first event
description: Connect a JavaScript app, send a test event and troubleshoot missing data in Pulso SDK Health.
---

## Connect a JavaScript app

Create a separate app for testing. Copy its public key from Settings. Follow [local package installation](/docs/reference/integrations/) from the repository root, then run the CLI in your app with `--test`. It sends `pulso_test` to the selected server.

## Check delivery

Open Events for the same app and date range. Look for `pulso_test`. Import the generated client when your app starts. After obtaining analytics consent, record an action when it succeeds.

```ts
pulso.track("workout_completed", { minutes: 32 });
```

## Missing events?

- Check the environment and public key. A physical phone needs a reachable HTTPS endpoint. On the phone, localhost points to the phone itself.
- Check consent and sampling in the [client configuration](/docs/reference/sdk/).
- Open SDK Health. It only counts requests that reached the server. Reconnect an offline device and allow the queue to flush.
