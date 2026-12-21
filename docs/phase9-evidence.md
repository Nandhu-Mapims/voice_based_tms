# Phase 9 evidence: access tests, backup and restore, load, operations

Recorded on 2026-12-04 against commit `5481ce4` plus the Phase 9 changes. The test machine was a 4-core Intel i3-8100 with 20 GB of memory, Windows 11 and Docker Desktop, running MongoDB 8.0 and Node 24. The threat review is in [security.md](security.md).

> This is the record as of 2026-12-04, kept unchanged. Since then HoDs were removed (migration 010): `PUT /departments/:id/hod` and `/tickets/:id/assignees` no longer exist, and the load test creates a staff member per department instead of a HoD.

## Acceptance gate

| Gate (plan Phase 9)                               | Result     | Evidence                                                                                                                                                               |
| ------------------------------------------------- | ---------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Critical access and data-leak tests pass          | **Passed** | Access test report below; full suite 165/165 server tests and 11/11 shared tests with MongoDB                                                                          |
| Restore test succeeds                             | **Passed** | Encrypted backup of the hardened staging stack restored into an isolated container; all 19 collections match. A wrong passphrase and a modified file are both refused. |
| Vendor outages degrade to text and in-app work    | **Passed** | Sarvam and WATI failure tests listed below; a ClamAV outage refuses only the upload                                                                                    |
| Operations can identify and resolve a stuck queue | **Passed** | Stuck-queue drill on staging; `ops.integration`                                                                                                                        |

## 1. Access test report

**Method.** `server/test/access.integration.test.js` walks the Express app and finds every API route: **87** at the time of the test. It calls each one three ways and checks the answer against the policy written in the test:

- without a session: every route except sign-in and the WATI webhook must answer 401
- as an ordinary employee: only the listed employee routes may answer anything but 403/404
- as an admin who has not passed two-step sign-in: only "who am I", setup and password change may answer anything but 403 `MFA_SETUP_REQUIRED`

A route added later is covered automatically, and fails the test if it is not protected. The test also checks the two-step flow: codes cannot be reused, the password-step token is not a session, admins cannot turn it off or reset their own, and wrong codes lock the account.

**Result:** 6/6 tests passed. In the matrix below, 401 means no session, 403 means role refused, 404 means the object is not visible, and 400/409 means a role that is allowed sent an empty or invalid request. Empty cells are public routes.

| Route                                            | No session | Employee | Admin before two-step |
| ------------------------------------------------ | ---------- | -------- | --------------------- |
| `GET /audit`                                     | 401        | 403      | 403                   |
| `GET /audit-report`                              | 401        | 403      | 403                   |
| `GET /audit-report/export`                       | 401        | 403      | 403                   |
| `GET /categories`                                | 401        | 403      | 403                   |
| `GET /departments`                               | 401        | 403      | 403                   |
| `GET /departments/:id/history`                   | 401        | 403      | 403                   |
| `GET /employees`                                 | 401        | 403      | 403                   |
| `GET /employees/:id`                             | 401        | 403      | 403                   |
| `GET /imports`                                   | 401        | 403      | 403                   |
| `GET /imports/:id`                               | 401        | 403      | 403                   |
| `GET /imports/:id/issues.csv`                    | 401        | 403      | 403                   |
| `GET /imports/fields`                            | 401        | 403      | 403                   |
| `GET /masters/exceptions`                        | 401        | 403      | 403                   |
| `GET /me`                                        | 401        | 200      | 200                   |
| `GET /me/notifications`                          | 401        | 200      | 403                   |
| `GET /notifications`                             | 401        | 200      | 403                   |
| `GET /notifications/admin/contacts`              | 401        | 403      | 403                   |
| `GET /notifications/admin/deliveries`            | 401        | 403      | 403                   |
| `GET /notifications/admin/overview`              | 401        | 403      | 403                   |
| `GET /notifications/summary`                     | 401        | 200      | 403                   |
| `GET /reports/export`                            | 401        | 403      | 403                   |
| `GET /reports/options`                           | 401        | 403      | 403                   |
| `GET /reports/summary`                           | 401        | 403      | 403                   |
| `GET /reports/tickets`                           | 401        | 403      | 403                   |
| `GET /routing`                                   | 401        | 403      | 403                   |
| `GET /routing/examples`                          | 401        | 403      | 403                   |
| `GET /routing/examples.csv`                      | 401        | 403      | 403                   |
| `GET /routing/metrics`                           | 401        | 403      | 403                   |
| `GET /routing/review`                            | 401        | 403      | 403                   |
| `GET /routing/versions/:version`                 | 401        | 403      | 403                   |
| `GET /settings/history`                          | 401        | 403      | 403                   |
| `GET /settings/retention`                        | 401        | 403      | 403                   |
| `GET /settings/status`                           | 401        | 403      | 403                   |
| `GET /sla/policy`                                | 401        | 403      | 403                   |
| `GET /tickets`                                   | 401        | 200      | 403                   |
| `GET /tickets/:id`                               | 401        | 404      | 403                   |
| `GET /tickets/:id/assignees`                     | 401        | 404      | 403                   |
| `GET /tickets/:id/attachments/:fileId`           | 401        | 404      | 403                   |
| `GET /tickets/:id/transfer-targets`              | 401        | 404      | 403                   |
| `GET /tickets/queue-summary`                     | 401        | 200      | 403                   |
| `GET /transcribe/status`                         | 401        | 200      | 403                   |
| `GET /voice/settings`                            | 401        | 403      | 403                   |
| `GET /voice/usage`                               | 401        | 403      | 403                   |
| `PATCH /categories/:id`                          | 401        | 403      | 403                   |
| `PATCH /departments/:id`                         | 401        | 403      | 403                   |
| `PATCH /employees/:id`                           | 401        | 403      | 403                   |
| `PATCH /me/notifications`                        | 401        | 200      | 403                   |
| `PATCH /routing/examples/:id`                    | 401        | 403      | 403                   |
| `PATCH /tickets/:id/route`                       | 401        | 403      | 403                   |
| `POST /auth/activate`                            | 400        |          |                       |
| `POST /auth/change-password`                     | 401        | 400      | 400                   |
| `POST /auth/login`                               | 400        |          |                       |
| `POST /auth/mfa`                                 | 401        |          |                       |
| `POST /auth/mfa/disable`                         | 401        | 409      | 403                   |
| `POST /auth/mfa/enable`                          | 401        | 400      | 400                   |
| `POST /auth/mfa/setup`                           | 401        | 200      | 200                   |
| `POST /categories`                               | 401        | 403      | 403                   |
| `POST /departments`                              | 401        | 403      | 403                   |
| `POST /employees`                                | 401        | 403      | 403                   |
| `POST /employees/:id/access-code`                | 401        | 403      | 403                   |
| `POST /employees/:id/reset-mfa`                  | 401        | 403      | 403                   |
| `POST /employees/:id/unlock`                     | 401        | 403      | 403                   |
| `POST /employees/access-codes`                   | 401        | 403      | 403                   |
| `POST /imports/:id/commit`                       | 401        | 403      | 403                   |
| `POST /imports/:id/discard`                      | 401        | 403      | 403                   |
| `POST /imports/:id/preview`                      | 401        | 403      | 403                   |
| `POST /imports/employees`                        | 401        | 403      | 403                   |
| `POST /notifications/admin/deliveries/:id/retry` | 401        | 403      | 403                   |
| `POST /notifications/read`                       | 401        | 400      | 403                   |
| `POST /routing/evaluate`                         | 401        | 403      | 403                   |
| `POST /routing/examples`                         | 401        | 403      | 403                   |
| `POST /routing/examples/import`                  | 401        | 403      | 403                   |
| `POST /routing/review/:ticketId`                 | 401        | 403      | 403                   |
| `POST /routing/test`                             | 401        | 403      | 403                   |
| `POST /tickets`                                  | 401        | 400      | 403                   |
| `POST /tickets/:id/actions`                      | 401        | 404      | 403                   |
| `POST /tickets/:id/attachments`                  | 401        | 404      | 403                   |
| `POST /tickets/suggest`                          | 401        | 200      | 403                   |
| `POST /transcribe`                               | 401        | 400      | 403                   |
| `POST /voice/resume`                             | 401        | 403      | 403                   |
| `POST /webhooks/wati/:token`                     | 404        |          |                       |
| `PUT /departments/:id/hod`                       | 401        | 403      | 403                   |
| `PUT /notifications/admin/settings`              | 401        | 403      | 403                   |
| `PUT /routing/settings`                          | 401        | 403      | 403                   |
| `PUT /settings/retention`                        | 401        | 403      | 403                   |
| `PUT /sla/policy`                                | 401        | 403      | 403                   |
| `PUT /voice/settings`                            | 401        | 403      | 403                   |

**Object-level and data-leak tests** (existing suites, all passing in this run):

| Area                     | Test file                                                             | What it proves                                                                                                                                                                                   |
| ------------------------ | --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Ticket visibility (IDOR) | `intake.integration`, `workqueue.integration`                         | Another employee, another department's HoD and an unrelated delegate get 404 for tickets, attachments and actions; the requester never sees internal notes, files, priority, SLA or routing data |
| Restricted categories    | `workqueue.integration`, `reports.integration`, `routing.integration` | HR/payroll tickets are masked for general admins, excluded from other HoDs' queues, reports, charts, exports and the routing review sample                                                       |
| Exports                  | `reports.integration`                                                 | Counts reconcile with the list; no issue text, requester or phone columns; exports audited and rate limited                                                                                      |
| Upload abuse             | `intake.integration`, `scan.integration`, `speech.test`               | Fake types refused by content; size and count limits; virus check fail-closed; audio over 30 s or unreadable refused before Sarvam                                                               |
| Brute force              | `intake.integration`, `access.integration`                            | Lockout after wrong passwords or codes; admin unlock audited                                                                                                                                     |
| Session ending           | `intake.integration`, `access.integration`                            | Password change, reset, deactivation and two-step changes end other sessions                                                                                                                     |
| Secrets in logs          | `app.test`                                                            | Webhook token cut from logged URLs; request IDs only                                                                                                                                             |
| Patient identifiers      | `privacy.test`, `scan.integration`                                    | Detection of UHID/MRN/IP numbers and patient names; ordinary facility text not flagged; the flag is stored; redaction removes text and files and is audited                                      |

## 2. Backup and restore

**Backup** of the hardened staging stack (`compose.staging.yaml`, project `vts-p9-smoke`), holding an admin with two-step sign-in, 5 employees, 3 tickets (one flagged for a patient identifier) and a photo:

```text
2026-12-04T05:17:42Z backup ok: backups/vts-20261204T051732Z.archive.gz.gpg (7296 bytes)
```

The file starts with a GnuPG symmetric-encryption packet (`8c 0d 04 09`), and none of the ticket text is readable in it (`grep` found 0 matches).

**Restore test** (`deploy/scripts/restore-test.sh`, throwaway `mongo:8.0` container with `--network none`):

```text
Restore test of vts-20261204T051732Z.archive.gz.gpg on 2026-12-04T05:17:43Z
checksum: ok
restore: ok in 7 s into mongo:8.0 (network: none)
database: voice_tickets, backup taken 2026-12-04T05:17:41.497Z
ok   access_codes                 expected       0, restored       0, indexes 3
ok   attachments.chunks           expected       1, restored       1, indexes 2
ok   attachments.files            expected       1, restored       1, indexes 2
ok   audit_events                 expected       6, restored       6, indexes 4
ok   categories                   expected       6, restored       6, indexes 4
ok   departments                  expected       5, restored       5, indexes 3
ok   employees                    expected       6, restored       6, indexes 3
ok   hod_assignments              expected       0, restored       0, indexes 3
ok   import_runs                  expected       0, restored       0, indexes 3
ok   notifications                expected       0, restored       0, indexes 6
ok   routing_examples             expected       0, restored       0, indexes 3
ok   routing_rulesets             expected       1, restored       1, indexes 2
ok   schema_migrations            expected       8, restored       8, indexes 1
ok   schema_migrations_lock       expected       0, restored       0, indexes 1
ok   setting_versions             expected       0, restored       0, indexes 2
ok   settings                     expected       1, restored       1, indexes 1
ok   tickets                      expected       3, restored       3, indexes 14
ok   transcription_logs           expected       0, restored       0, indexes 3
ok   webhook_events               expected       0, restored       0, indexes 2
latest migration: 008-reports-and-settings-history
RESULT: PASSED
```

**Negative checks**

| Case                            | Result                                                                                               |
| ------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Wrong passphrase                | Exit 1, `gpg: decryption failed: Bad session key`; nothing restored                                  |
| One byte changed in the archive | Exit 1, `gpg: WARNING: encrypted message has been manipulated!`; the throwaway container was removed |
| Checksum file present           | `sha256sum -c` checked before decryption (`checksum: ok`)                                            |

An earlier run against the development database (8 migrations, seed data) also passed. The runbook says to decrypt to a file before restoring over a live database, because GnuPG reports tampering only at the end of the stream.

## 3. Load test

`npm run load-test -w server` starts the real API as its own process against a throwaway database, with automatic routing and a HoD per department. A stand-in for Sarvam replies in about 1.5 s. Half the employees record and half type, then all submit and open their ticket list at the same moment. The load generator ran on the same 4-core machine as the API and MongoDB.

**Finding fixed during the test.** With bcryptjs (pure JavaScript), every sign-in held the API's main thread for about 0.4 s. Ten simultaneous sign-ins took 4.5 s each (p50) and slowed every other request. Passwords are now hashed with scrypt from Node's crypto, which runs in the thread pool (OWASP parameters N=2^15, r=8, p=3). Existing bcrypt hashes still verify and are replaced at the next sign-in. Sign-in p50 for the same batch dropped to 0.75 s.

**60 employees, 3 bursts:**

60 employees at once, 3 bursts 5 s apart; half record (stand-in Sarvam replying in ~1500 ms) and half type, then all submit and open their ticket list. Node v24.14.0.

| Operation  | Requests |  OK | Errors | p50 ms | p95 ms | max ms |
| ---------- | -------: | --: | ------ | -----: | -----: | -----: |
| login      |       60 |  60 | none   |    913 |   1406 |   1438 |
| transcribe |       90 |  90 | none   |   2438 |   3263 |   3347 |
| submit     |      180 | 180 | none   |   1700 |   3647 |   4112 |
| my-tickets |      180 | 180 | none   |    525 |    923 |   1583 |

- Load phase: 25.9 s; tickets created: 180 (150 assigned automatically, the rest to triage); stand-in Sarvam calls: 90
- Alert outbox: empty 0.0 s after the last submission; 150 alert rows written
- MongoDB (80 samples, every 250 ms): queued operations max 0, active clients max 3, connections max 99, resident memory max 226 MB, 5426 operations in total

**150 employees, 2 bursts (stress):**

150 employees at once, 2 bursts 5 s apart; half record (stand-in Sarvam replying in ~1500 ms) and half type, then all submit and open their ticket list. Node v24.14.0.

| Operation  | Requests |  OK | Errors | p50 ms | p95 ms | max ms |
| ---------- | -------: | --: | ------ | -----: | -----: | -----: |
| login      |      150 | 150 | none   |    843 |   1449 |   1538 |
| transcribe |      150 | 150 | none   |   4011 |   5064 |   5539 |
| submit     |      300 | 300 | none   |   5445 |   7680 |   8121 |
| my-tickets |      300 | 300 | none   |   1382 |   1984 |   2889 |

- Load phase: 27.6 s; tickets created: 300 (180 assigned automatically, the rest to triage); stand-in Sarvam calls: 150
- Alert outbox: empty 0.0 s after the last submission; 180 alert rows written
- MongoDB (83 samples, every 250 ms): queued operations max 0, active clients max 5, connections max 120, resident memory max 237 MB, 8181 operations in total

**Reading.** No request failed. MongoDB never queued an operation, and its memory stayed near 230 MB, far below the 1.5 GB container limit. Alerts were written straight after each save, so the outbox was empty when the bursts ended. Latency grows with concurrency because the single API process is CPU-bound, sharing 4 cores with MongoDB and the load generator. At 60 simultaneous employees a submission took 1.7 s (p50) and 3.6 s (p95). Recording time is dominated by the vendor call. A realistic hospital peak (a shift change) is well below 60 submissions in the same second, so no change is needed for the pilot. If it is ever needed: cache the compiled routing rules for a few seconds (about 30 ms of database reads per submission), or run a second API instance once the in-memory limits move to MongoDB.

**To repeat on the VPS:** run the load test outside working hours against a separate MongoDB container (never the live database), and compare `docker stats` with the limits.

## 4. Hardened staging smoke test

`compose.staging.yaml` with the new limits, read-only containers and `ADMIN_MFA_REQUIRED=true`, behind Caddy over HTTPS:

| Check                                                                                                              | Result                                                                                          |
| ------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------- |
| All services start; `migrate` exits 0; `server` healthy                                                            | Passed                                                                                          |
| Idle use against limits                                                                                            | web 14 MiB / 128 MiB, server 43 MiB / 512 MiB, worker 32 MiB / 256 MiB, mongo 206 MiB / 1.5 GiB |
| Scripts work in read-only containers (`bootstrap-admin`, `seed`, `reset-mfa`, `ops-status`)                        | Passed                                                                                          |
| Headers: HSTS, CSP, `X-Frame-Options: DENY`, `Referrer-Policy: no-referrer`; API `Cache-Control: no-store`         | Present                                                                                         |
| New admin: admin pages answer 403 `MFA_SETUP_REQUIRED` until setup; then the password alone gives only a challenge | Passed                                                                                          |
| Ticket with "UHID 20231234" is flagged `RECORD_NUMBER`                                                             | Passed                                                                                          |
| System status after the worker's first heartbeat                                                                   | `ok: true`                                                                                      |

**Browser check** (Edge, desktop and phone sizes, over HTTPS): 11/11 passed with no page errors. It covered QR setup from My account, the code step after the password, a wrong code being refused, the patient-identifier warning while typing, a newly promoted admin seeing only the setup page, the admin tabs appearing after setup, and the System status panel.

## 5. Stuck-queue drill (staging)

The worker was stopped, the status was checked from the server, and the worker was started again:

```text
== 2026-12-04T05:24:29Z stop the worker
 Container vts-p9-smoke-worker-1 Stopped
== 2026-12-04T05:27:53Z ops-status on the server (worker stopped 200 s)
{
  "at": "2026-12-04T05:27:59.738Z",
  "ok": false,
  "problems": [
    {
      "code": "WORKER_STOPPED",
      "text": "The worker has not reported since 2026-12-04T05:24:30.512Z"
    }
  ],
  …
exit code: 2
== 2026-12-04T05:28:03Z start the worker
 Container vts-p9-smoke-worker-1 Started
== 2026-12-04T05:28:42Z ops-status after restart
{
  "at": "2026-12-04T05:28:49.744Z",
  "ok": true,
  "problems": [],
exit code: 0
```

The same `WORKER_STOPPED` problem appears on the admin System status panel. `ops.integration` also covers `OUTBOX_STUCK`, `WHATSAPP_BACKLOG` and `JOB_FAILING`, and confirms that only admins can see the status.

## 6. Vendor outages

| Outage                            | Behaviour                                                                         | Test                                                                                                  |
| --------------------------------- | --------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------- |
| Sarvam invalid key or no credits  | Voice pauses for everyone with a clear message; typing works; an admin can resume | `speech.integration` "an invalid key pauses voice…"                                                   |
| Sarvam timeout, 429, 5xx          | Bounded retries, then a "please type" message; the ticket is not affected         | `speech.test` "retries only transient failures…", `speech.integration` "silence and vendor failures…" |
| No Sarvam key                     | Record button hidden; text intake only                                            | `speech.test` "does not call Sarvam without a key"                                                    |
| WATI down or timing out           | Submission and in-app alerts unaffected; messages retried, then shown as failed   | `notifications.integration` "an unknown outcome is sent again later; a WATI outage blocks nothing"    |
| WATI token refused                | Sending pauses 10 minutes; in-app alerts continue                                 | `notifications.test` "WATI outcomes: … auth pauses"                                                   |
| ClamAV unreachable (when enabled) | Upload refused with "try again later"; the ticket, replies and status work        | `scan.integration` "with clamd unreachable…"                                                          |
