# Modules

[Español](modules.es.md)

Pulso has six modules. Each app uses the ones it needs, and the dashboard only shows their sections. An app that only wants error tracking sees **Overview**, **Errors**, **Releases** and its setup, and nothing else.

| Module        | Sections                                                      | Where its data comes from                              |
| ------------- | ------------------------------------------------------------- | ------------------------------------------------------ |
| `errors`      | Errors, Releases                                              | Crashes and exceptions that the SDK reports            |
| `analytics`   | Events, Funnels, Retention, Attribution, Users, Live, Reports | Events, screens and sessions that the SDK sends        |
| `performance` | Performance                                                   | Startup, screen and request timings that the SDK sends |
| `flags`       | Flags, and Experiments when `analytics` is on too             | Your app reads them; experiments count events          |
| `feedback`    | Feedback, and Surveys when `analytics` is on too              | Messages and answers that people send from your app    |
| `revenue`     | Revenue                                                       | The [RevenueCat webhook](integrations.md), without SDK |

**Overview**, **Alerts**, **SDK health**, **Privacy** and **Settings** always show, with only what the app uses:

- **Overview** has the figures of its modules. With `errors` alone those are the open issues, the errors per day and the most common issues.
- **Crash-free rates** need sessions. They come with `analytics`, so an app with only `errors` has none unless it sends sessions too.
- **Alerts** offers rules about its modules, and [digests](digests.md) carry only their numbers. A rule you already have keeps working if you hide its module.
- **The portfolio** leaves out of its totals and incidents what each app hides.

## Choose the modules of an app

Choose them when you create the app, or later under **Settings → Modules**. Changing them needs the `manage` permission. Apps created before modules existed use all of them.

The installation code in **Settings → Install** follows the choice, so it only sets up what the app uses.

The API takes the same list. `modules` is optional when you create an app:

```sh
curl -X PATCH -H "Authorization: Bearer $PULSO_TOKEN" -H "Content-Type: application/json" \
  -d '{ "modules": ["errors"] }' "https://pulso.example.invalid/api/apps/$APP_ID"
```

`GET /api/apps/:appId` returns `modules`, and `GET /api/apps/:appId/modules` adds `lastData`, when each module last got data. Flags are read, not sent, so they are not in it.

## What turning a module off does

- **It hides, it never deletes.** The data stays, and comes back when you turn the module on again. [Retention](privacy.md) still applies.
- **The server keeps storing what arrives.** Builds of your app that are already installed still send it. Settings tells you when a hidden module got data in the last 7 days. To stop it, turn the module off in your app too.
- **Flags keep working.** Hiding them never changes the values your app reads.
- **Links still open.** A link to a hidden section, such as a person from an error, works as before.
