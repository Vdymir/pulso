---
title: Send your first event
description: Connect a JavaScript app, send a test event and troubleshoot missing data in Pulso SDK Health.
head:
  - tag: title
    content: "Send your first analytics event | Pulso"
---

## Connect a JavaScript app

Create a separate app for testing. Copy its public key from Settings. In your app directory, run `npx @vdymirlabs/pulso-cli init --test`, as described in the [integration guide](/docs/reference/integrations/). It sends `pulso_test` to the selected server.

## Check delivery

Open Events for the same app and date range. Look for `pulso_test`. Import the generated client when your app starts. After obtaining analytics consent, record an action when it succeeds.

```ts
pulso.track("workout_completed", { minutes: 32 });
```

## Missing events?

- Check the environment and public key. A physical phone needs a reachable HTTPS endpoint. On the phone, localhost points to the phone itself.
- Check consent and sampling in the [client configuration](/docs/reference/sdk/).
- Open SDK Health. It only counts requests that reached the server. Reconnect an offline device and allow the queue to flush.
