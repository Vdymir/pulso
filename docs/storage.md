# Where Pulso keeps its data, and how much fits

English · [Español](storage.es.md) · [Configuration](configuration.md) · [Deploy](https://pulso.vdymirlabs.com/docs/deploy/) · [What Pulso stores](stored-data.md)

Pulso keeps its data in two SQLite files:

| File      | In Docker                  | What it has                                                                                                                                     | Path                                                                                                    |
| --------- | -------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| Database  | `/data/pulso.db`           | Everything that the apps send, the settings, the team, the credentials and the audit log                                                        | `DATABASE_PATH`                                                                                         |
| Telemetry | `/data/pulso-telemetry.db` | Only the [traces](backend-traces.md) and [logs](backend-logs.md) of your backends. Without backends that send them, it is almost empty (100 KB) | `PULSO_TELEMETRY_PATH`. Without it, next to the database and with its name: `x.db` has `x-telemetry.db` |

Each one also has a `-wal` and a `-shm` file while Pulso runs. They belong to it: never delete, move or copy one without the others. The files of [OTA updates](ota.md) are apart.

The backends can send in a minute more than the apps in a day. With its own file and its own thread, the apps hardly notice. If the telemetry file is missing, damaged or full, the apps go on sending and the rest of the dashboard works. That part says what is wrong.

## See how much it takes

Admins open **Security**, then **System**:

- **Space**: what each file has, the free space, how much it grew each day and for how many days there is room. It needs readings of 3 days. It gives a range, from the last days and from the last two weeks, because a busy week is not a trend. The space that SQLite uses again counts as room.
- **What takes the space**: by kind of data and by app, when you choose **Work it out**. They are estimates from a sample of rows, and can be off by about 15%.

It warns when less than 20% of the volume is free or the WAL of the database is larger than 1 GiB, and reports a risk below 5% or when the WAL no longer fits in the free space. It also warns when there is room for less than 21 days, and reports a risk with less than 5. **Recommendations** has these last checks too. Scripts call `GET /api/system` and `GET /api/system/storage` with `ADMIN_TOKEN`.

For your own monitor, `GET /health?background=1` has `"disk"`: `ok`, `low` when it refuses telemetry, or `full` when the apps have to wait. The status is still 200.

## When the disk fills up

SQLite needs room even to delete. So Pulso keeps a **reserve** free, and stops first what matters least:

| Free space        | What Pulso does                                                                                                                                                        |
| ----------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Under 3 reserves  | Of the logs of the backends it stores only the errors                                                                                                                  |
| Under 2 reserves  | It takes no traces or logs. It answers 503, and backends send them again                                                                                               |
| Under the reserve | It also refuses events, feedback, surveys, RevenueCat webhooks and uploads, with a 503 before it reads them. The SDKs keep their queue and try again in 1 or 2 minutes |

The reserve is 256 MB, or 5% of the volume when that is less. Change it with `PULSO_DISK_RESERVE_MB`. With `0` Pulso only stops after a write fails. The dashboard, the flags and the survey definitions go on working from that space.

Pulso looks at the disk every 5 seconds and goes on by itself when there is 10% more than what stopped it. Nothing that it had stored is lost. **System** says since when it refuses and how many requests. The queues of the SDKs are small, though: when they are full, they drop the oldest events.

If each file is on its own disk, each one follows its own. A full disk of telemetry never stops the apps.

## Limits

| What                                             | Limit                                                                                                                              |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| Traces and logs of backends                      | [2,048 MB and 7 days](backend-traces.md#limits), and [1,024 MB and 3 days](backend-logs.md#limits), besides their rate             |
| Events of the apps                               | None, unless you set an [ingest limit](https://pulso.vdymirlabs.com/docs/deploy/#ingest-limits)                                    |
| Age of the data of the apps                      | None, unless you set the [retention](privacy.md#retention) of each app                                                             |
| Combinations of SDK, version and platform listed | 200 for each app. The rest count together as **Other combinations**, and one that is quiet for 30 days leaves its place to another |
| Platforms in the reports of releases             | The 20 most common. The report says how many are left out                                                                          |

The public key is inside your app, so anyone can invent events, names and versions with it. The reports stay small whatever comes, but only the ingest limit and the retention stop the file from growing. Set both.

## Space that comes back

What expires leaves room that SQLite uses again. The telemetry file also gives it back to the disk, little by little, after each sweep. The database gives it back only if a version with this file created it. An older one stops growing and does not shrink. To make it smaller, [make a backup and restore it](https://pulso.vdymirlabs.com/docs/deploy/#restore-a-backup) with Pulso stopped: the copy has no holes. You need free space for the copy.

## Backups

[Scheduled backups](https://pulso.vdymirlabs.com/docs/deploy/#backups) and the `create` command copy the database. **They do not include the traces and logs of the backends**, which expire in days and can take more than everything else. Set `PULSO_BACKUP_TELEMETRY=on` to include them, in a second file next to the first one: `pulso-20261221T160000Z.db` and `pulso-20261221T160000Z-telemetry.db`. Move them together.

What `restore` does with the telemetry:

| The backup                                    | What happens to the current telemetry                                                     |
| --------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Has its `-telemetry.db`                       | It is replaced, and stays next to it as `pulso-telemetry.db.before-restore-…`             |
| Does not have it                              | It stays as it is                                                                         |
| Is from before the telemetry had its own file | It is set aside in the same way, and Pulso moves the one inside the backup when it starts |
| Has one that is damaged                       | Nothing is restored. Add `--without-telemetry` to restore only the database               |

If the telemetry cannot be copied, the backup of the database is still made, and **Security** says that it is incomplete.

A backup made before you erased a person still has their data, in both files. Repeat the [erasures](privacy.md#access-portability-and-erasure-requests) after a restore. If you keep the current telemetry, what was erased from it stays erased.

## Move the telemetry to another disk

A bigger or slower disk is a good place for it. A network share is not: SQLite needs the locks and the shared memory of a local disk. In Docker, mount a folder that UID 1000 can write to, in a file such as `compose.telemetry.yml`:

```yaml
services:
  pulso:
    environment:
      PULSO_TELEMETRY_PATH: /telemetry/pulso-telemetry.db
    volumes:
      - /mnt/big-disk/pulso:/telemetry
```

Add it to `COMPOSE_FILE` in `.env`, and move the file with Pulso stopped:

```sh
docker compose stop pulso
docker compose run --rm pulso sh -c 'mv /data/pulso-telemetry.db* /telemetry/'
docker compose up -d
```

If you do not move it, Pulso begins an empty file and says so for 7 days. If the folder is not there, such as when the disk is not mounted, Pulso does not create it: it starts without the telemetry, and takes it up when the disk is back.

## If the file cannot be used

The apps are not affected. Backends get a 503 and try again. Look at **System** or at the log of the server:

| Problem               | What to do                                                                                                                             |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Its folder is missing | Mount the disk, or fix `PULSO_TELEMETRY_PATH`                                                                                          |
| It is damaged         | Stop Pulso and move the file away with its `-wal` and `-shm`. The next one begins empty. Pulso never deletes or replaces a damaged one |
| It is locked          | Close the other program that has it open                                                                                               |
| It cannot be opened   | Check that UID 1000 can write to the file and to its folder                                                                            |

While it cannot be used, erasing a person answers 503 and erases nothing, so that no half is left behind. Deleting an app works, and its traces and logs go when the file is back. **System** shows what is pending. A server that never took traces or logs erases as always.

## Upgrades and downgrades

If an earlier version kept traces and logs in the database, the first start of this one moves them in the background, the newest first. The apps can send meanwhile, searches may lack the oldest ones, and **System** says how many are left. If Pulso stops halfway, it goes on at the next start. Nothing is deleted from one file before it is safe in the other.

To go back, restore the backup from before the upgrade. If you start an older version without that, it does not see the telemetry file: it makes empty tables in the database and fills them again. When you upgrade once more, Pulso joins both.

## When Pulso is not the right place

Pulso suits the traces and logs that explain what happens to your apps, for some days. We measured it with the whole server, 1 million events, 2 million spans and 2 million logs, on a laptop with 10 cores. For 25 seconds an app sent 20 events every 20 ms, backends sent 9,600 spans and 4,800 logs a second, the most that the default limits allow, somebody searched all the time and Pulso deleted what had expired. It is the median of 3 runs, 2 without backends, which varied quite a bit:

|                                 | All in one file, as before | Two files and two threads | Without backends |
| ------------------------------- | -------------------------- | ------------------------- | ---------------- |
| Half of the requests of the app | 34 ms                      | 4 ms                      | 5 ms             |
| 95 of every 100                 | 588 ms                     | 53 ms                     | 39 ms            |
| 99 of every 100                 | 840 ms                     | 262 ms                    | 161 ms           |
| Spans and logs stored at once   | 35%                        | 73%                       |                  |

The rest got a 503, and backends send it again. A second file in the same thread, or a second thread on the same file, was not enough: at the highest rate, 5 of every 100 requests of the app waited for more than a second. On the same disk, both files still share its speed.

Consider a store made for this, such as ClickHouse with an OpenTelemetry dashboard, when one of these is true:

- You keep more than about 5,000 spans and logs per second all day. At 185 bytes a span, 7 days of that are over 500 GB.
- You want months of them, or more than about 50 GB. Searches here read by time and service, and slow down with everything else.
- You need to search by any attribute, or draw charts of them. Pulso keeps a short list on purpose.

It costs another service to run, update, protect and back up, with some gigabytes of memory for itself, and the erasure of a person has to reach it too. DuckDB or Parquet files on S3 are cheaper, but they suit data that is written in large blocks and never changes: here spans come a few at a time, are searched seconds later and have to be erased one by one. For the volumes above, SQLite does the work without any of that, so Pulso does not offer them.

You do not have to choose one: the OpenTelemetry Collector can send everything to that store and [a sample](backend-traces.md#send-only-a-part-sampling) to Pulso.
