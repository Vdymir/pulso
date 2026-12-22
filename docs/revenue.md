# Revenue

English · [Español](revenue.es.md) · [Connect RevenueCat](integrations.md#revenuecat) · [Cohorts](cohorts.md)

The **Revenue** tab shows what RevenueCat reports through its webhook: gross sales, refunds, net revenue, estimated proceeds, MRR, subscriptions, trials, churn and revenue by product, store, country and platform. Prices are in USD. Refunds count as negative revenue and sandbox events are excluded unless you include them. To connect RevenueCat, see [Connect RevenueCat](../README.md#connect-revenuecat).

Revenue is linked to usage by user ID: call `Purchases.logIn(userId)` and `pulso.identify(userId)` with the same ID, or `pulso.linkRevenueCat(await Purchases.getAppUserID())` for anonymous RevenueCat users. Purchases that cannot be linked still count in the totals, but not in anything that needs usage, such as revenue by platform or LTV by cohort.

## LTV by cohort

**LTV by cohort** shows how much revenue each acquisition cohort brings per user as it ages. It answers questions like "do users acquired in November pay more by day 30 than users acquired in October?" or "is Android catching up with iOS by day 90?".

### Definitions

| Term                   | Meaning                                                                                                                                         |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| First seen             | The start of the user's earliest session in Pulso. A user is a user ID, or an anonymous ID until identified, as everywhere else in Pulso        |
| Group                  | The UTC week (Monday to Sunday) or calendar month of the first session (default: week), or the platform of that first session                   |
| Net revenue            | Production purchases and renewals minus refunds, in USD before store fees and taxes. Sandbox events are always excluded                         |
| Dn                     | Net revenue in the first n + 1 days after the first session, as 24-hour windows from that moment. D0 is the first 24 hours, D7 the first 8 days |
| Revenue per user at Dn | Net revenue up to Dn of the users who reached Dn, divided by all of them, paying or not                                                         |
| Paying users           | Users with at least one production purchase. Conversion is paying users divided by users                                                        |
| ARPU and ARPPU         | Net revenue to date divided by users, and by paying users. Groups of different ages are not comparable on these: compare day marks instead      |

The day marks are **D0, D1, D7, D14, D30, D60, D90, D180 and D365**: the first day, the first week and the usual monthly, quarterly, half-year and one-year horizons for subscriptions.

### Incomplete cells

A user counts towards Dn only once n + 1 full days have passed since their first session. Values are never extrapolated:

- A cell is **complete** when every user in the group reached the mark. The dashboard colors complete cells on a green scale.
- A cell is **incomplete** when only some users reached it. The value covers only those users, which are the earliest ones in the group, and the dashboard hatches the cell and shows how many users it covers (for example `57/94`).
- When no user reached a mark, the cell is empty. The dashboard hides marks that no group has reached.

The line chart draws revenue per user for all users and up to five of the largest groups. Each line ends at the last mark that every user in its group reached, and marks are evenly spaced rather than to scale.

### Exclusions and edge cases

- **No revenue data.** If no RevenueCat event, production or sandbox, ever reached the app, revenue fields are `null` (unknown), not `0`, and the dashboard says so. Cohort sizes are still shown. If only sandbox events arrived, revenue is `0`.
- **Unlinked revenue.** Revenue without a user ID, or whose user never had a session, has no first seen and is left out.
- **Revenue before the first session.** Revenue up to one day before a user's first session counts at D0, to absorb clock differences between devices and RevenueCat. Older revenue predates what Pulso knows about the user, is left out, and is counted in `revenueData.excludedBeforeFirstSeen`.
- **Retention and erasure.** First seen comes from the sessions that are kept. If an app expires analytics data, users whose first sessions were deleted look newer than they are; keep analytics at least as long as the LTV window you read. Erased users disappear from every group.
- **Saved cohorts.** Choosing a saved cohort keeps only its **current** members, as listed on its members page, and still groups them by first seen or platform.

### API

`GET /api/apps/:appId/revenue/ltv` needs read access to the app, like the rest of the revenue routes. An app outside the caller's reach answers 404.

| Parameter | Values                              | Default                                                            |
| --------- | ----------------------------------- | ------------------------------------------------------------------ |
| `group`   | `week`, `month` or `platform`       | `week`                                                             |
| `cohort`  | ID of a saved cohort of the app     | All users. An unknown ID answers 404                               |
| `from`    | First-seen date, `YYYY-MM-DD` (UTC) | 180 days before `to`. Moved back to the start of its week or month |
| `to`      | Last first-seen date, inclusive     | Today. Later dates stop at today                                   |

The window from `from` to `to` can be up to 731 days. Invalid values answer 400 with `error: "Invalid LTV query"` and a `detail` that names the first wrong field.

```sh
curl -H "Authorization: Bearer $PULSO_TOKEN" \
  "https://pulso.example.invalid/api/apps/$APP_ID/revenue/ltv?group=month&from=2026-07-01"
```

```json
{
  "group": "month",
  "from": "2026-07-01",
  "to": "2026-12-20",
  "cohort": null,
  "marks": [0, 1, 7, 14, 30, 60, 90, 180, 365],
  "computedAt": 1797804083052,
  "revenueData": { "connected": true, "productionEvents": 764, "lastEventAt": 1797791967938, "excludedBeforeFirstSeen": 0 },
  "total": {
    "key": "all",
    "users": 899,
    "payingUsers": 179,
    "payingConversion": 0.1991,
    "netRevenue": 4110.01,
    "arpu": 4.572,
    "arppu": 22.96,
    "marks": [{ "day": 7, "users": 812, "complete": false, "netRevenue": 957.59, "revenuePerUser": 1.179, "payingUsers": 41 }]
  },
  "groups": [
    {
      "key": "2026-10",
      "users": 196,
      "payingUsers": 51,
      "payingConversion": 0.2602,
      "netRevenue": 1267.36,
      "arpu": 6.466,
      "arppu": 24.85,
      "marks": [
        { "day": 7, "users": 196, "complete": true, "netRevenue": 89.94, "revenuePerUser": 0.459, "payingUsers": 6 },
        { "day": 60, "users": 120, "complete": false, "netRevenue": 1001.4, "revenuePerUser": 8.345, "payingUsers": 40 }
      ]
    }
  ]
}
```

`marks` in each row lists every day mark in order; the example is shortened. Each mark has the users who reached it (`users`, the denominator), whether that is the whole group (`complete`), their net revenue up to the mark and per user, and how many of them had paid by then. `key` is the Monday of the week (`2026-10-05`), the month (`2026-10`), the platform or `unknown`, and `all` for the total. Week and month groups are listed oldest first, platforms by size; groups with no users are left out.

On a test database with 10,000 users, 30,000 sessions, 100,000 events and 6,000 revenue events, the report takes about 15 ms.
