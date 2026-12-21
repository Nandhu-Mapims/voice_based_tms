# Deployment checklist

For each production deployment (and the first staging one). Tick every line, and keep the completed list with the change record. Commands are in [operations.md](operations.md); the first production installation follows [deploy-production.md](deploy-production.md).

## Before the first deployment

- [ ] The decisions in [security.md](security.md#decisions-needed-before-go-live) are recorded: retention periods, disk encryption, virus check, off-site backups and passphrase holder, Sarvam audio retention, alert recipients.
- [ ] The VPS disk holding Docker volumes is encrypted (or the accepted risk is recorded).
- [ ] Host firewall allows only 22 (from the admin network), 80 and 443, plus 1009 if Caddy serves HTTPS on it directly. The API (2009) and MongoDB (3009) answer on `127.0.0.1` only.
- [ ] The host's port inventory confirms 1009, 2009 and 3009 (on staging: `HTTP_PORT` and `HTTPS_PORT`) do not clash with other services.
- [ ] Docker Engine and Compose are current. The host has at least 3 GB of free memory for the default limits (about 5 GB with ClamAV).
- [ ] A DNS name and a certificate are ready: Let's Encrypt (email in `CADDY_TLS`), or the hospital's certificate in `deploy/certs/`. Do not use `internal` in production.

## Secrets and configuration

- [ ] `.env` is created with `deploy/scripts/init-env.sh` (on staging: from `.env.example`). Every password and `JWT_SECRET` is a fresh random hex value, not reused from staging. The file is `chmod 600` and owned by the deployment account.
- [ ] `ADMIN_MFA_REQUIRED` is unset or `true`. `SESSION_HOURS` is at most 8 unless agreed otherwise.
- [ ] `APP_PUBLIC_URL` is the HTTPS address staff will use.
- [ ] `DEFAULT_PASSWORD` is new, not the development one, and staff will be told it in person or in a closed channel.
- [ ] Sarvam: `SARVAM_API_KEY` is the production key, and the cost rate matches the current plan.
- [ ] WATI, if used: `WATI_API_URL`, `WATI_API_TOKEN`, and a `WATI_WEBHOOK_TOKEN` of 32+ random characters. The webhook URL is set in WATI.
- [ ] Virus check: `CLAMAV_HOST=clamav` and `--profile scan`, or the decision not to run it is recorded.
- [ ] The backup passphrase file exists (`/etc/vts/backup.pass`, root, 0400), and a copy is in the hospital's password vault.
- [ ] No secret is in Git, in the image, or in a ticket, chat or email.

## Deploy

- [ ] Backup taken (`deploy/scripts/backup.sh`) if the database holds data, with `backup ok` in the output.
- [ ] `git log -1` shows the reviewed commit, and CI passed for it.
- [ ] `dc up -d --build`. `dc ps` shows `migrate` exited 0, `server` healthy, and `worker`, `web` and `mongo` running.
- [ ] `dc logs migrate` lists the applied migrations without errors.
- [ ] First deployment only: the admin is created with `bootstrap-admin`, signs in, and sets up two-step sign-in. A second admin is created and sets up two-step too, so a lost phone can be reset.
- [ ] The database started empty (not copied from development), so it holds no demo or test accounts.
- [ ] In this order: the HR import is previewed and committed, `seeds/example.json` is applied, `seeds/mapims-staff.json` is applied.
- [ ] Exceptions shows no service department without staff (HIS / LIS support has to be staffed by hand).

## Verify

- [ ] `https://<host>/` loads with a valid certificate. The response headers include `Strict-Transport-Security` and `Content-Security-Policy` (`curl -sI`).
- [ ] `https://<host>/health/ready` returns 404 (not exposed).
- [ ] An admin's password alone does not open admin pages: the code step appears.
- [ ] A test employee can sign in, record a short issue (voice) and submit a typed issue. The ticket appears with the right department suggestion.
- [ ] The patient-identifier warning appears when typing "UHID 12345678".
- [ ] A photo attaches (and, with the virus check on, the System status panel says "On").
- [ ] Admin **Settings → System status** says "All queues are moving", and "Worker last seen" is under a minute old.
- [ ] `dc run --rm --no-deps server node src/ops-status.js` exits 0.
- [ ] `docker stats --no-stream` shows every container under its memory limit.
- [ ] Test data created during verification is cancelled or redacted.

## Operations in place

- [ ] The nightly backup cron is installed. The first scheduled run has written `backup ok` to `/var/log/vts-backup.log`.
- [ ] Off-site copy of `/var/backups/vts` is scheduled and checked once by hand.
- [ ] The restore test (`deploy/scripts/restore-test.sh`) has passed on a backup from this server. The report is filed.
- [ ] Log monitoring (or a daily manual check) covers `"alert":` lines: `queue`, `sarvam`, `wati`, `clamav`, `malware`, `routing`, `sla`, `notifications`, `retention`. Named people receive them.
- [ ] `ops-status` runs from cron or the monitoring agent every 5 minutes and alerts on exit code 2.
- [ ] The runbook's "Stuck queue" section has been walked through once by the person on call.
- [ ] Secret rotation dates are in the operations calendar (JWT secret yearly; WATI and Sarvam keys as the vendors require; on staff changes).

## After a release

- [ ] Watch `dc logs -f server worker` for 15 minutes, and check the System status panel.
- [ ] Rollback plan known: previous tag, plus the backup taken before this deployment if a migration changed data.
