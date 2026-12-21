# Operations: deployment, backup and restore, secrets, monitoring

The deployment checklist is [deployment-checklist.md](deployment-checklist.md); the threat review and retention table are in [security.md](security.md).

**First production installation:** follow [deploy-production.md](deploy-production.md) (ports 1009, 2009 and 3009). There `.env` selects `compose.production.yaml`, so use `alias dc='docker compose'`.

All commands run from the repository folder on the server (for example `/opt/voice-ticket-system`). For staging, define a shell alias first:

```sh
alias dc='docker compose -f compose.staging.yaml'
```

## Deploy or update

1. Copy `.env.example` to `.env` and fill in every value. Generate passwords and `JWT_SECRET` as random hex, because characters such as `@` or `:` break the MongoDB URI. The file must be readable only by the deployment account (`chmod 600 .env`).
2. Choose TLS with `CADDY_TLS`:
   - `internal`: Caddy's own CA, which browsers warn about.
   - An email address: Let's Encrypt, which needs public DNS for `SITE_ADDRESS` and inbound ports 80/443.
   - `/certs/cert.pem /certs/key.pem`: the hospital's certificate, placed in `deploy/certs/`.
3. Take a backup if the database already holds data (see below).
4. Start the stack with `dc up -d --build`. The `migrate` service applies pending migrations and exits, and the API starts only if it succeeded. Check with `dc ps` and `dc logs migrate server`.
5. On the very first deployment, create the admin. Run this in a shell that has `BOOTSTRAP_ADMIN_ID` and `BOOTSTRAP_ADMIN_PASSWORD` set, then clear them:

   ```sh
   dc run --rm --no-deps -e BOOTSTRAP_ADMIN_ID -e BOOTSTRAP_ADMIN_PASSWORD server node src/bootstrap-admin.js
   ```

   At the first sign-in the admin is asked to set up two-step sign-in (see below) before anything else.

6. Apply reviewed master data, if any. Place the file in `server/seeds/` before building, then:

   ```sh
   dc run --rm --no-deps server node src/seed.js seeds/<file>.json
   ```

**Notes**

- **Ports:** on staging only Caddy publishes ports (`HTTP_PORT`, `HTTPS_PORT`), and MongoDB is on an internal network with no route to the host or the internet. Production publishes the frontend on 1009, and the API (2009) and MongoDB (3009) on `127.0.0.1` only. `/health/live` and `/health/ready` are not routed by Caddy; the container health checks use them.
- **Redirect:** if `HTTPS_PORT` is not 443, Caddy's HTTP→HTTPS redirect still points to 443. Open the HTTPS port directly, or put the stack behind the server's existing reverse proxy.
- **Log rotation:** logs are JSON on stdout (`dc logs -f server`). Each container keeps at most five 10 MB files (`x-logging` in the compose file).
- **Resource limits:** every container has CPU, memory and process limits so this stack cannot starve others on a shared VPS. The defaults (MongoDB 1.5 GB with a 0.5 GB cache, API 512 MB, worker 256 MB, web 128 MB) held under the Phase 9 load test. Change them in `.env` (`MONGO_MEMORY`, `MONGO_CACHE_GB`, `MONGO_CPUS`, `SERVER_MEMORY`, `SERVER_CPUS`), keeping the cache well below the MongoDB limit. `docker stats` shows use against the limits.
- **Hardening:** the API, worker and migrate containers run as a non-root user with a read-only filesystem, no capabilities and `no-new-privileges`.

## HR employee import

Run imports from the admin **HR import** tab. Every committed run is kept with its file checksum, column mapping, counts and who committed it.

1. Take a backup before the first import and before any import that deactivates employees.
2. Upload the HR export as .xlsx or .csv. Check the suggested column mapping; the Employee ID column must be formatted as text in Excel so leading zeros survive.
3. Read the preview, especially rows with problems, deactivations and the picked-up open tickets that will go back to their departments' queues. Download the problem rows for HR to correct at the source.
4. Tick “Deactivate employees missing from this file” only for a complete staff export, never a partial one.
5. Commit. If anything changed after the preview, the commit is refused with a fresh preview to review.
6. Afterwards, open **Exceptions** and fix any service department left without staff (tick another HR department for it on the Departments page, or route its tickets elsewhere).

A failed commit can be previewed and committed again, because each step is matched on employee ID or department code.

## First sign-in and password resets

New and imported employees have no password of their own. They sign in with the shared default password and must choose their own before anything else.

1. Set `DEFAULT_PASSWORD` (8–200 characters) on the server. Without it, accounts without their own password cannot sign in. Tell staff the default in person or in a closed channel, never on a notice board.
2. The employee signs in with their employee ID and the default password, and the helpdesk asks them to choose their own (at least 12 characters, not the default). Nothing else works until they have.
3. For a forgotten password, check the person's identity first, then press **Reset to default password** on their page with a reason. Their sessions end, and they choose a new password at the next sign-in. Admins with two-step sign-in still need their authenticator code.
4. Exceptions shows how many active employees are still on the default password. Anyone who knows the default and their employee ID can sign in as them, so follow up on that number, and change `DEFAULT_PASSWORD` if it leaks.
5. A locked account (too many wrong passwords) unlocks by itself after `LOGIN_LOCKOUT_MINUTES`, or from the employee's page with a reason.

Every code issued, activation, reset, lock and unlock is recorded in the employee's history.

## Two-step sign-in

- **Admins must use it** while `ADMIN_MFA_REQUIRED` is `true` (the default in production). A new admin, or an employee promoted to admin, sees only the setup page until they scan the QR code with an authenticator app (Google Authenticator, Microsoft Authenticator or similar) and type a code. Until then the API refuses their admin and ticket requests. Turning it on ends their other sessions.
- **Other staff** may turn it on from **My account**. Department staff are encouraged to.
- **Lost or replaced phone:** confirm the person's identity, then open their page in **Employees** and use **Reset two-step sign-in** with a reason. Their sessions end, and they set it up again at the next sign-in. Admins cannot reset their own. If the only admin has lost their phone:

  ```sh
  dc run --rm --no-deps -e RESET_MFA_EMPLOYEE_ID -e RESET_MFA_REASON server node src/reset-mfa.js
  ```

- **Wrong codes** count towards the same lockout as wrong passwords. A forgotten password reset with a code still asks for the authenticator code.
- **Phone clocks:** codes are accepted 30 seconds either side. If someone's codes are always refused, their phone's clock is wrong (turn on automatic time).
- **Session length** is `SESSION_HOURS` (8 by default, 12 at most).

## Backup

`deploy/scripts/backup.sh` dumps the application database inside the MongoDB container (the password never appears on a command line), encrypts the stream with GnuPG (AES-256 with an integrity check) and writes:

- `vts-<UTC time>.archive.gz.gpg`: the backup
- `.counts.json`: documents per collection, for the restore test
- `.sha256`: the checksum

It deletes local backups older than `BACKUP_KEEP_DAYS` (14). The archive includes ticket attachments (GridFS `attachments.files` and `attachments.chunks`). Nothing unencrypted is written to disk.

1. **Passphrase:** create it once, store a copy in the hospital's password vault (no backup can be restored without it), and keep the file readable by root only:

   ```sh
   sudo install -d -m 700 /etc/vts && openssl rand -base64 32 | sudo tee /etc/vts/backup.pass > /dev/null && sudo chmod 400 /etc/vts/backup.pass
   ```

2. **Schedule:** nightly at 01:15 server time, as root (crontab `sudo crontab -e`):

   ```cron
   15 1 * * * cd /opt/voice-ticket-system && BACKUP_DIR=/var/backups/vts BACKUP_PASSPHRASE_FILE=/etc/vts/backup.pass bash deploy/scripts/backup.sh >> /var/log/vts-backup.log 2>&1
   ```

   Run it by hand once and check the log line `backup ok`. Also run it before each deployment and before large HR imports.

3. **Off-site:** copy `/var/backups/vts` to the hospital's backup store after the nightly run (for example `rsync` or `rclone` from cron at 02:00). The files are already encrypted. Keep them as the hospital's backup policy says (see the decisions in security.md).
4. **Also back up** the `caddy_data` volume (certificates and Caddy's internal CA) when certificates are issued.
5. **Watch** `/var/log/vts-backup.log`: a night without `backup ok` needs attention.

## Restore test (isolated)

Run monthly, after changing the backup setup, and before go-live. Keep the printed report as evidence.

```sh
BACKUP_PASSPHRASE_FILE=/etc/vts/backup.pass bash deploy/scripts/restore-test.sh /var/backups/vts/vts-<time>.archive.gz.gpg | tee restore-test-$(date +%F).txt
```

The script checks the checksum and decrypts the backup into a throwaway `mongo:8.0` container that has no network at all, so it cannot reach the live stack or the internet. It then compares documents per collection with the counts taken at backup time, lists the indexes, shows the latest migration, and removes the container. `RESULT: PASSED` and exit code 0 mean the backup is usable. A wrong passphrase or a modified file stops at decryption.

## Restoring over the live database

Only after a failed release or data loss, with the decision recorded.

1. Run the restore test on the chosen backup first.
2. Take a fresh backup of the current state (it may be needed for comparison).
3. Decrypt to a file **before** touching the live database; GnuPG reports a modified file only at the end of the stream:

   ```sh
   gpg --batch --pinentry-mode loopback --passphrase-file /etc/vts/backup.pass --decrypt -o /root/restore.archive.gz <backup>.archive.gz.gpg && echo decrypted
   ```

4. Stop the application: `dc stop web server worker`.
5. Restore, replacing the current collections:

   ```sh
   dc exec -T mongo sh -c 'mongorestore --quiet --archive --gzip --drop -u "$MONGO_INITDB_ROOT_USERNAME" -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin' < /root/restore.archive.gz
   ```

6. Start everything with `dc up -d`, sign in, open a recent ticket and its photo, then delete `/root/restore.archive.gz` (`shred -u`).

Restore is also the only way to roll back a migration.

## Rotating secrets

| Secret                               | How                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `JWT_SECRET` (session signing key)   | Change it in `.env`, then `dc up -d server`. Everyone is signed out. Rotate yearly, and at once if it may have leaked or a server admin leaves.                                                                                                                                                                                   |
| `MONGO_APP_PASSWORD`                 | The init script only runs on an empty volume, so change it in MongoDB first: `dc exec mongo sh -c 'mongosh -u "$MONGO_INITDB_ROOT_USERNAME" -p "$MONGO_INITDB_ROOT_PASSWORD" --authenticationDatabase admin'`, then `db.getSiblingDB("voice_tickets").changeUserPassword("vts_app", "<new>")`. Then update `.env` and `dc up -d`. |
| `MONGO_ROOT_PASSWORD`                | Same, with `db.getSiblingDB("admin").changeUserPassword("<root user>", "<new>")`. Then update `.env` and `dc up -d mongo`.                                                                                                                                                                                                        |
| `SARVAM_API_KEY`                     | Change it in `.env`, then `dc up -d server`.                                                                                                                                                                                                                                                                                      |
| `WATI_API_TOKEN`                     | Generate a new token in WATI (API Docs), change it in `.env`, then `dc up -d server worker`.                                                                                                                                                                                                                                      |
| `WATI_WEBHOOK_TOKEN`                 | Change it in `.env`, `dc up -d server`, then update the webhook URL in WATI at once: reports sent to the old URL are refused (404).                                                                                                                                                                                               |
| Backup passphrase                    | Create a new passphrase file and point the cron job at it. New backups use it; keep the old passphrase in the vault until the last backup made with it has aged out.                                                                                                                                                              |
| Someone's authenticator app          | Reset two-step sign-in for that person (Employees page, or `reset-mfa` for the only admin). They set it up again at the next sign-in.                                                                                                                                                                                             |
| An account password (admin included) | `dc run --rm --no-deps -e SET_PASSWORD_EMPLOYEE_ID -e SET_PASSWORD server node src/set-password.js`. That account's existing sessions end.                                                                                                                                                                                        |

## Stuck queue

Ticket submission never waits for the background work, so a stopped worker shows up as alerts not arriving, WhatsApp messages not going out and SLA escalations not happening.

**How it is noticed**

- The worker writes a heartbeat every 15 seconds. Every 5 minutes it checks the queues and, if something is wrong, writes a log line with `"alert":"queue"` and the problems: `WORKER_STOPPED`, `OUTBOX_STUCK` (alerts waiting more than 5 minutes), `WHATSAPP_BACKLOG` (messages overdue by more than 15 minutes) or `JOB_FAILING`.
- A stopped worker cannot log anything, so also look at the admin **Settings** page: the System status panel shows the same checks, including "Worker last seen".
- On the server, `dc run --rm --no-deps server node src/ops-status.js` prints the status as JSON and exits with code 2 when something needs attention, which makes it usable from cron or a monitoring agent.

**What to do**

1. `dc ps worker`: if it is not running, `dc up -d worker`, then `dc logs --tail=100 worker` for the reason. Restarts are safe because every job can run again.
2. `JOB_FAILING`: find the job's `"alert":"<job>"` lines in `dc logs worker` (MongoDB unreachable, or a bug). Check `dc ps mongo` and the disk space.
3. `OUTBOX_STUCK` with the worker running: the dispatch is failing for those tickets; look for `"alert":"notifications"` lines.
4. `WHATSAPP_BACKLOG`: look for `"alert":"wati"` lines. A refused token pauses sending for 10 minutes (rotate the token); a WATI outage clears itself as messages are retried. Failed messages can be sent again from the Notifications page.
5. Check again from the Settings page; it should say "All queues are moving" within a minute.

## Virus check for attachments (ClamAV)

Optional and off by default, because clamd needs about 1.5 GB of memory. To switch it on:

1. Set `CLAMAV_HOST=clamav` in `.env`.
2. Start the stack with the profile: `dc --profile scan up -d`.
3. Wait for `dc ps clamav` to show healthy; the first signature download takes a few minutes.

While it is on, files are stored only after clamd reports them clean. If clamd is unreachable, uploads are refused with a "try again later" message and an `"alert":"clamav"` log line; tickets themselves keep working. A flagged file is refused, logged with `"alert":"malware"` and audited (`ATTACHMENT_REFUSED`, with the signature name). Find out which computer the file came from and have IT check it. The System status panel shows whether the check is on.

## Patient details in a ticket

Staff are warned while typing when the text looks like a patient name or record number, and such tickets carry a warning for the department. If a ticket must not keep the details (a patient identifier, a clinical photo, or a privacy request):

1. Note the ticket number and what must go: the description, message ids (from the ticket's history) or attachments.
2. Run on the server, with a reason such as the privacy request reference:

   ```sh
   dc run --rm --no-deps -e REDACT_TICKET=TKT-... -e REDACT_REASON="..." -e REDACT_DESCRIPTION=true -e REDACT_ATTACHMENTS=all server node src/redact-ticket.js
   ```

   `REDACT_MESSAGES` takes message ids separated by commas, and `REDACT_ATTACHMENTS` takes file ids or `all`.

3. The text is replaced, the files are deleted, and the ticket shows "Details removed by the administrator" to staff. An audit event `TICKET_REDACTED` records the reason. Backups keep the old version until they age out.

## Load test

`npm run load-test -w server` starts the API against a throwaway database with a stand-in for Sarvam (no credits used). Groups of employees then record and submit at the same moment while MongoDB's queue and connections are sampled; see the script header for the settings. Run it on a test machine, or on the VPS outside working hours against a separate MongoDB container, never against the live database. The script refuses a database name without "load". Phase 9 results are in phase9-evidence.md.

## Voice input (Sarvam)

- **Alerts:** an invalid key or exhausted credits write one log line with `"alert":"sarvam"` (level error) and pause voice for everyone for `SARVAM_PAUSE_MINUTES`; staff are asked to type. Point log monitoring at that field. Check `dc logs server | grep '"alert":"sarvam"'` until monitoring exists.
- **After fixing:** rotate the key (table below) or add credits in the Sarvam dashboard, then press **Resume voice input now** on the admin Voice page, or wait for the pause to end.
- **Cost:** the Voice page estimates cost from billed audio minutes at `SARVAM_COST_PER_MINUTE_INR` (₹0.49 pay-as-you-go, 2026-12). Compare it with the Sarvam invoice each month and update the rate if the plan changes.
- **Test set:** before the pilot and after changing keyterms or the model, run the staff test set (`server/speech-samples/README.md`) and keep the reviewed results with the pilot records. The recordings are personal data: keep them only on the machine that runs the script and delete them after the review.
- **Retention:** this application never stores audio. Sarvam's own retention of submitted audio must be confirmed with the vendor (an open decision in security.md).

## Routing

- **Starting point:** routing runs in "suggest only" mode: every ticket waits in triage with the rules' suggestion, and admins accept or change it. Each decision is added to the test corpus.
- **Switching on automatic routing:** load real (de-identified) examples into the corpus, score them on the admin Routing page, have the pilot owners review a sample of triaged tickets, and agree the acceptable wrong-owner rate with them. Then switch the mode with a reason; the change is audited and published as a new rules version. Keep categories such as payroll on "always triage".
- **Changing keywords or thresholds:** check the draft against the corpus first ("Check these settings against the corpus"). Seed files also publish a new version the next time a ticket is routed.
- **Monitoring:** a routing failure keeps the ticket in triage and writes a log line with `"alert":"routing"`. Watch the Routing page metrics weekly during the pilot: tickets waiting in triage, overrides and the wrong-owner rate.

## Work queue and SLA

- **Before the pilot:** each service department agrees its response and resolution targets and its working hours. Enter them on the SLA page (targets per priority, with a reason) and on Departments & staff (working hours); category targets go on the Categories page. Mark HR, payroll and similar categories as restricted.
- **Worker:** the `worker` service runs the SLA sweep every minute (and the notification jobs every 15 seconds). Run one instance only. If it stops, nothing is escalated or auto-closed, but tickets keep working; a failed sweep writes a log line with `"alert":"sla"`. Check it with `dc logs worker`.
- **Escalation:** a missed response target raises the ticket to level 1, a missed resolution target to level 2, each once, as an internal event. Level 1 alerts whoever picked the ticket up, or the whole department's staff while nobody has (in the app only); level 2 also alerts the escalation contacts, or every admin when none are set; a warning is also sent when most of the resolution time has gone (`warnAtPercent` on the SLA page, 80% by default).
- **Automatic closure** of resolved tickets stays off until management approves the number of days. Record the approval reference in the reason when switching it on.
- **Changing a target** applies to tickets as departments receive them, or when their priority or department changes; due times already set are not moved.

## Notifications and WhatsApp (WATI)

- **In-app alerts** need nothing to set up. The API writes them straight after each ticket save; the worker (every 15 seconds) writes any that were missed. A failure writes a log line with `"alert":"notifications"`.
- **Setting up WhatsApp:**
  1. In WATI, create utility templates for the alerts you want (for example the receipt, assignment, question for the employee and resolution). Each may use only the parameters `{{ticket_number}}`, `{{department}}` and `{{link}}`; never the issue text, names of patients or HR details. Wait until Meta approves them.
  2. Set `WATI_API_URL` (the tenant's API endpoint from WATI's API Docs page, including the tenant number if WATI shows one), `WATI_API_TOKEN` and `APP_PUBLIC_URL` (the helpdesk's HTTPS address, used for the link) in `.env`, and `dc up -d server worker`. Both need the WATI settings: the API decides who gets a WhatsApp message, the worker sends it.
  3. Set `WATI_WEBHOOK_TOKEN` to 32+ random characters (`openssl rand -hex 24`) and configure WATI's webhook for the message status events (sent, delivered, read, failed) to `https://<helpdesk host>/api/webhooks/wati/<WATI_WEBHOOK_TOKEN>`. The token is the only protection (WATI does not sign webhooks) and is removed from request logs.
  4. On the admin **Notifications** page, name each approved template, switch WhatsApp on and give a reason (audited).
  5. Ask department staff to confirm their number on **My account**, or confirm it with them and tick "Number verified" on the Employees page. The Contact health table shows who is still missing.
- **Monitoring:** WhatsApp problems write log lines with `"alert":"wati"`: a refused token (sending pauses 10 minutes; rotate the token), rejected messages (wrong template name or parameters, or an invalid number) and reports for unknown messages. Check the Notifications page weekly: failed deliveries (fix the cause, then **Send again**), messages accepted but never reported (check the webhook), and contact health.
- **Limits:** WATI's API answer means "accepted", not "delivered"; only the webhook reports delivery. A request that timed out is resent after 15 minutes without a report, so a rare duplicate message is possible. Webhook deduplication records are kept 30 days.
- **If WATI is down:** nothing to do. Submission, the queue and in-app alerts keep working; messages wait and are retried, and fail after `WATI_MAX_ATTEMPTS` attempts, when they appear as failed deliveries.

## Reports, exports and audit

- **Access:** A department's staff see their own departments; admins see all departments except restricted categories of departments they do not work in. Report access follows department staff membership (home department, or one ticked on the Departments page) or the admin role.
- **Exports** are recorded in the Audit log (`REPORT_EXPORTED`, `AUDIT_EXPORTED`) with the filters and row count. Review them monthly. An exported file leaves the system's access control: store it on the hospital's file server, not on personal devices.
- **Retention:** set on the admin Settings page (a reason is required and versioned). The worker deletes old transcription records and alert/delivery records hourly and logs the counts. Tickets, attachments and the audit log are not deleted yet; the proposed periods are in security.md.
- **Settings history:** every saved version of the routing settings, SLA policy, notification settings, voice keyterms and retention is on the Settings page. To undo a change, re-enter the earlier values with a reason; nothing is rolled back automatically.

## Rolling back a release

Images are rebuilt from the checked-out commit. To roll back, check out the previous tag and run `dc up -d --build`. Migrations only run forward, so a release whose migration changed data needs the backup taken before deploying.
