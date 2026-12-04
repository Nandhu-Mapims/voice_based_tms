# Phase 10 evidence: automated tests, browser tests and recovery drill

Recorded on 2026-12-04 against commit `9c0e210` plus the Phase 10 changes, on the same machine as [Phase 9](phase9-evidence.md): a 4-core Intel i3-8100 with 20 GB of memory, Windows 11 and Docker Desktop, running MongoDB 8.0, Node 24 and Microsoft Edge (Chromium) for the browser tests. The people-run parts of Phase 10 (UAT, pilot, go-live) use [uat.md](uat.md), [pilot.md](pilot.md), [defect-log.md](defect-log.md) and [go-live-decision.md](go-live-decision.md).

## Acceptance gate

| Gate (plan Phase 10)                            | Status                    | Evidence                                                                                                                             |
| ----------------------------------------------- | ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| All critical scenarios pass                     | **Automated part passed** | Every plan test layer is covered below; 171/171 server, 11/11 shared and 9/9 browser tests pass. UAT by people is still to run.      |
| Pilot tickets have no unowned cases             | **Check in place**        | `unownedTickets` lists them on **Exceptions** and as the pilot report's gate (exit code 2 when it fails). Measured during the pilot. |
| Open issues have an explicit owner and due date | **Template in place**     | [defect-log.md](defect-log.md), including the known limitations carried into the pilot. Filled in during UAT and the pilot.          |

## Test layers: coverage matrix

Every minimum scenario in the plan, and the tests that cover it. Server tests are in `server/test/` (`*.integration.test.js` need MongoDB); browser tests are in `e2e/tests/`.

| Layer             | Plan scenario                  | Covered by                                                                                                                                                                                                                                 |
| ----------------- | ------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Unit              | Routing ties                   | `routing.test`: "the plan examples…" (an exact HIS/IT tie goes to triage `AMBIGUOUS`), "a manual category, a missing owner and weak scores…", "a repeated word counts once"                                                                |
|                   | Tamil aliases                  | `routing.test`: "Tamil and Tanglish variants are matched, with case endings"; `imports.test`: Tamil text in UTF-16 exports                                                                                                                 |
|                   | Inactive HoD                   | `routing.test`: "ownerOf prefers an active primary, then an active backup, then nobody", "ownerOf ignores inactive departments…"                                                                                                           |
|                   | Role/status transitions        | `workqueue.test`: "the workflow offers each person only the actions they may take now", "each person sees only their part of the ticket", "transfers are decided by the receiving department…"                                             |
|                   | SLA clock                      | `workqueue.test`: working minutes skip nights, Sundays and time before opening; time waited counts only working minutes; category overrides; policy validation                                                                             |
|                   | Notification idempotency       | `notifications.test`: who is alerted for each event; `notifications.integration`: "the outbox survives a stop between saving and dispatching; dispatch is idempotent"; recovery drill part C                                               |
| API               | Employee login                 | `intake.integration`: activation with a one-time code, lockout, password change ends other sessions; `app.test`: login validation and rate limit                                                                                           |
|                   | Ticket ownership               | `workqueue.integration`: "the pilot path…"; `masters.integration`: HoD change and resignation move open tickets                                                                                                                            |
|                   | HoD scope                      | `workqueue.integration`: "another department cannot see or act on the ticket"; `reports.integration`: "a head of department sees only their departments…"                                                                                  |
|                   | Admin triage                   | `routing.integration`: suggestion accepted, override with a reason, classifier only suggests, routing failure goes to triage                                                                                                               |
|                   | Malformed input                | `intake.integration`: "malformed intake and action input is refused, never a server error" (new: 19 bad intake bodies, broken JSON, operator objects, bad ids, bad actions); `app.test`: malformed JSON; `reports.test`: filter validation |
|                   | Duplicate submission           | `intake.integration`: "duplicate taps on submit create one ticket" (three at once); browser: lost response and offline retry                                                                                                               |
|                   | Audit events                   | `masters.integration`: audit history per employee; `reports.integration`: audit report and export; `workqueue.integration`: events with old and new values                                                                                 |
| Browser           | Mobile microphone permission   | `voice.spec`: "a refused microphone leaves typing open" (Pixel 7 profile)                                                                                                                                                                  |
|                   | Stop before 30 seconds         | `voice.spec`: "recording stops by itself at 28 seconds" (fake clock), server refusal over 30 s in `speech.test`                                                                                                                            |
|                   | Edit transcript                | `voice.spec`: "record, check and edit the transcript, then submit" (the ticket is stored as VOICE with the edited text)                                                                                                                    |
|                   | Text fallback                  | `voice.spec`: "when Sarvam fails, the employee is told to type and can submit"; refused microphone                                                                                                                                         |
|                   | Slow connection                | `resilience.spec`: "a lost response on a slow connection does not create a second ticket", "offline submit keeps the draft; back online it is sent once"                                                                                   |
|                   | Refresh and session expiry     | `resilience.spec`: "a refresh keeps the unsent issue", "when the session ends, the draft waits for the next sign-in"                                                                                                                       |
|                   | (Pilot path)                   | `pilot-path.spec`: phone submission → IT HoD on a desktop starts and resolves → employee rates and confirms → Closed                                                                                                                       |
| Security          | IDOR, cross-department access  | `access.integration` (every route, three identities, see Phase 9 matrix); `intake.integration`: "ticket lists and details are limited to the people involved"; `workqueue.integration`                                                     |
|                   | Restricted HR data             | `workqueue.integration`: "a restricted ticket is read only by its department"; `pilot.integration`: restricted feedback masked                                                                                                             |
|                   | Export leakage                 | `reports.integration`: "exports are audited, limited to the scope, and carry no issue text"; `pilot.integration`: the pilot report prints no issue text or names                                                                           |
|                   | Upload abuse                   | `intake.test`: type from bytes, names cleaned; `intake.integration`: a fake PNG is refused; `scan.integration`: infected and scanner-down cases                                                                                            |
|                   | Brute-force controls           | `intake.integration`: account lockout and burnt reset codes; `access.integration`: wrong two-step codes count towards the lockout; `app.test`: rate limits                                                                                 |
| Vendor            | Sarvam invalid key             | `speech.integration`: "an invalid key pauses voice for everyone until an admin resumes it"                                                                                                                                                 |
|                   | Sarvam timeout, 429, 5xx       | `speech.test`: "maps Sarvam errors…", "retries only transient failures, with backoff and Retry-After"; `speech.integration`: "silence and vendor failures leave the employee a clear next step"; browser: Sarvam error mode                |
|                   | WATI accepted/delivered/failed | `notifications.test`: WATI outcomes; `notifications.integration`: send, retry, unknown outcome, failed deliveries                                                                                                                          |
|                   | WATI duplicate webhook         | `notifications.integration`: "delivery reports: repeats are ignored, late reports never downgrade…"; `app.test`: the webhook token                                                                                                         |
| Data              | Repeat import                  | `masters.integration`: "re-importing the same file creates no duplicates"                                                                                                                                                                  |
|                   | Employee transfer              | `masters.integration`: "a transfer to another home department keeps the account, role and session, and is audited" (new)                                                                                                                   |
|                   | Leaver                         | `masters.integration`: "a HoD who resigns loses access at once…", "when nobody is left the ticket returns to triage…"                                                                                                                      |
|                   | Missing phone                  | `masters.integration`: preview counts missing and invalid numbers; `notifications.integration`: no WhatsApp without a confirmed number                                                                                                     |
|                   | Duplicate employee ID          | `imports.test`: "every row of a duplicated employee ID is flagged"; `masters.integration`: preview errors                                                                                                                                  |
|                   | HoD replacement                | `masters.integration`: "changing the HoD while a ticket is open moves it and keeps history"                                                                                                                                                |
| Load and recovery | Concurrent tickets             | `load-test` ([Phase 9 §3](phase9-evidence.md#3-load-test): 60 users × 3 bursts, no errors); `intake.integration` concurrent duplicates                                                                                                     |
|                   | Queue backlog                  | Recovery drill part C (below); `ops.integration`                                                                                                                                                                                           |
|                   | MongoDB restart                | Recovery drill part A (below)                                                                                                                                                                                                              |
|                   | Worker restart                 | Recovery drill parts B and C (worker killed half-way through a backlog)                                                                                                                                                                    |
|                   | Backup restore                 | `deploy/scripts/restore-test.sh` ([Phase 9 §2](phase9-evidence.md#2-backup-and-restore))                                                                                                                                                   |

## 1. Automated suite

`TEST_MONGO_URI=… npm run check` (lint, Prettier, all tests, client build): **passed**. Server 171/171 and shared 11/11, with the database tests enabled. New in Phase 10:

- `pilot.integration` (4): the rating on confirmation (invalid ratings refused, the department sees it, plain confirmation still works), restricted feedback masked for uninvolved admins, "tickets nobody is working on" with each reason (triage over 4 hours, inactive owner, inactive delegate), and the pilot report's figures, misroutes and gate, with no issue text or names in the output.
- `intake.integration`: malformed input; `masters.integration`: employee transfer.

## 2. Browser tests

`E2E_CHANNEL=msedge E2E_MONGO_URI=mongodb://127.0.0.1:27117/vts_e2e npm run e2e`: **9/9 passed** in 1.1 minutes. Playwright starts the real API, the Vite client and a stand-in for Sarvam, against a throwaway database it rebuilds each run. The phone tests use the Pixel 7 profile and Chromium's fake microphone, which records real audio, so the server's duration check and the transcription path run as in production. Only Sarvam is replaced.

| Test                                                                 | Result |
| -------------------------------------------------------------------- | ------ |
| employee → IT HoD → resolved → rated, confirmed and closed           | passed |
| a refresh keeps the unsent issue                                     | passed |
| offline submit keeps the draft; back online it is sent once          | passed |
| a lost response on a slow connection does not create a second ticket | passed |
| when the session ends, the draft waits for the next sign-in          | passed |
| record, check and edit the transcript, then submit                   | passed |
| recording stops by itself at 28 seconds                              | passed |
| a refused microphone leaves typing open                              | passed |
| when Sarvam fails, the employee is told to type and can submit       | passed |

CI runs the same suite in the new `browser` job (Playwright's Chromium, MongoDB service) and keeps the report for 7 days when it fails.

## 3. Recovery drill

`RECOVERY_MONGO_URI=mongodb://127.0.0.1:27117/vts_recovery RECOVERY_MONGO_CONTAINER=vts-verify npm run recovery-drill -w server` starts the API and the worker as separate processes. It refuses any container that does not publish the URI's port. Final run:

| Check                                                                             | Result   |
| --------------------------------------------------------------------------------- | -------- |
| API process stayed up through the MongoDB restart                                 | **PASS** |
| `/health/ready` reported the outage (6.5 s) and recovered                         | **PASS** |
| Every submission stored exactly once (112 submitted, 112 stored, 0 duplicates)    | **PASS** |
| Every acknowledged ticket is in the database                                      | **PASS** |
| Every 5xx answer carried a request id                                             | **PASS** |
| The worker caught up the alerts missed during the outage                          | **PASS** |
| Every assigned ticket alerted its owner                                           | **PASS** |
| Backlog of 112 tickets drained after the worker was killed and restarted (22.6 s) | **PASS** |
| Same 84 alert rows after the backlog as before: none lost, none twice             | **PASS** |
| `ops-status` clean afterwards                                                     | **PASS** |

Observations:

- **No submission failed during the restart.** Mongoose holds operations while it reconnects, so requests were slow (longest 7.3 s), not refused. The retry-with-the-same-request-id path is covered by the browser test for a lost response and the concurrent-duplicates API test.
- In one of three runs the API missed one alert dispatch during the outage. The worker's sweep wrote it within a second. This is the case the outbox exists for.
- The worker drains about 50 tickets per 15-second sweep, so 200 per minute. Hospital volumes are far below this. A large backlog only builds up when dispatch keeps failing, and `ops-status` reports it after 5 minutes.
- **Triage tickets alert nobody in the app.** The requester's receipt is WhatsApp only, and no owner exists yet. The admin team must watch the triage queue. Admins also see triage tickets older than 4 hours under **Exceptions → Tickets nobody is working on** and in the pilot report's gate. This is in the defect log's known limitations as a pilot decision.

## 4. Defects found and fixed during Phase 10

| Found by            | Problem                                                                                                      | Fix                                                                                                    |
| ------------------- | ------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------ |
| `pilot.integration` | The triage age condition in the new unowned-tickets check replaced the caller's period filter (`createdAt`). | Conditions are combined with `$and`.                                                                   |
| Docker build review | The new `e2e` workspace's manifest was missing from the image's `npm ci` step.                               | `Dockerfile` copies `e2e/package.json`; all three images build; Playwright is not in the server image. |
