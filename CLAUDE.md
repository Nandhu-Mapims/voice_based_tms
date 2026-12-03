# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Repository layout

- [Voice_Ticket_Management_Development_Plan.md](Voice_Ticket_Management_Development_Plan.md) is the source of truth for scope, roles, workflow, phases (0–11), and the acceptance gates for each phase. Read the relevant phase before starting a feature. Phases 1 (foundation), 2 (masters: HR import, departments/HoDs, categories) 3 (sign-in and ticket intake UI), 4 (Sarvam voice integration) and 5 (classification and department routing) are done.
- `voice-ticket-system/` is the app. All paths below are relative to it unless they start with `.github/`.
- The Git root is this folder (branch `main`). CI is defined in `.github/workflows/ci.yml` and runs with `voice-ticket-system` as its working directory.
- `Voice_Ticket_System_Starter.zip` is the original prototype, kept for reference and ignored by Git.

## Commands

The app is an npm workspace (`shared`, `server`, `worker`, `client`) with **one root lockfile**. Run `npm install` in `voice-ticket-system/` only, and add dependencies with `npm install <pkg> -w <workspace>`. Requires Node 22+ and Docker for MongoDB. The README covers first-time setup: the dev MongoDB, `.env` files and admin bootstrap.

```sh
npm run check                       # lint + format:check + all tests + client build (same as CI)
npm run lint                        # ESLint, --max-warnings=0
npm run format                      # Prettier write
npm test                            # all workspaces (node:test)
npm test -w server
# single file / single test: run inside server/ (or shared/)
node --test test/app.test.js
node --test --test-name-pattern="rate limited" test/app.test.js

docker compose up -d                # dev MongoDB only, 127.0.0.1:27017; needs .env from .env.example
npm run dev:server                  # API on :2005 (node --watch)
npm run dev:client                  # Vite on :5173, proxies /api to :2005
npm run migrate -w server           # apply migrations; migrate:status to list
npm run seed -w server -- seeds/example.json
npm run bootstrap-admin -w server   # env BOOTSTRAP_ADMIN_ID / BOOTSTRAP_ADMIN_PASSWORD
npm run set-password -w server      # env SET_PASSWORD_EMPLOYEE_ID / SET_PASSWORD; ends that user's sessions
npm run speech-eval -w server -- speech-samples [--keyterms f] [--compare] [--dry-run]   # staff test set; costs Sarvam credits
```

`server/test/*.integration.test.js` are skipped unless `TEST_MONGO_URI` is set. `test/support.js` starts the real API against a fresh database, and `masters.integration.test.js` walks through the Phase 2 acceptance scenarios in order. It needs an account that can create and drop databases, so the limited app user is not enough; CI provides one. Staging is `compose.staging.yaml`, and the runbook in `docs/operations.md` covers deploy, backup and restore, and secret rotation.

## Architecture

**`shared/`**: `config.js` is the only place that reads environment variables.

- `loadConfig(env, { requireJwtSecret })` validates everything, reports all problems at once, and returns a frozen object.
- Every new setting goes here and into `server/.env.example`. Do not read `process.env` elsewhere, except in the admin scripts' own inputs.
- `logger.js` builds the pino logger with redaction.

**`server/src/`**

- `app.js`: `createApp({ config, logger })` builds the Express app **without connecting to MongoDB**. Tests use it directly. `index.js` loads config, connects, listens and shuts down gracefully.
- Middleware order:
  1. pino-http, which sets the request ID (reusing a valid `X-Request-Id`), logs only method, URL and status, and ignores `/health/*`
  2. helmet
  3. `/health/live` and `/health/ready` (the latter pings Mongo)
  4. the `/api` router: CORS (same-origin unless `CLIENT_ORIGIN` lists origins), a 100 kB JSON limit, a per-IP rate limit, then the route modules
- Route modules in `routes/` each export `xRoutes({ config, requireAuth, ... })`:
  - `identity.js` (login, `/auth/activate` with a one-time code, `/auth/change-password`, `/me`; login and activate share per-account+IP and per-IP limiters on failures)
  - `transcription.js` (`POST /transcribe` with a per-employee limit, `GET /transcribe/status`, and admin `/voice/usage`, `/voice/settings` for keyterms, `/voice/resume`)
  - `tickets.js`
  - `masters.js` (admin only: employees including access codes and unlock, departments and HoDs, categories, exceptions, audit)
  - `imports.js` (admin only: HR employee import)
- Throw `HttpError(status, message, code?)` (`http.js`) from route or service code for a safe 4xx; the error handler returns its message, plus `code` when given (the client maps codes such as `NO_SPEECH` or `VOICE_BUSY` to translated text).
- Error handler: it maps `HttpError`, multer, bad-JSON, oversize, `CastError`, `ValidationError` and duplicate-key errors to 4xx. Anything else becomes a 500, and the error is attached to `res.err` so pino-http logs it once. Responses include `requestId`.
- `auth.js`: JWTs are HS256, 8 h, with payload `{ sub, sv }`. `requireAuth` reloads the employee and rejects the token if the account is inactive or `sv` no longer matches `Employee.sessionVersion`. Incrementing `sessionVersion` ends all of that user's sessions.
- `accounts.js` holds sign-in policy: `attemptLogin` (lockout after `LOGIN_LOCKOUT_THRESHOLD` wrong passwords, a dummy bcrypt check for unknown IDs), one-time codes (`issueAccessCode`, `redeemAccessCode`: 8 characters, scrypt-hashed, one live code per employee in `AccessCode`, 5 tries, TTL-deleted), `changePassword` and `unlockAccount`. Every password change goes through `setPassword`, which also bumps `sessionVersion`. There is no email/SMS reset: admins issue codes (plan Phase 3 fallback until SSO or another channel is approved).
- `models.js`: Mongoose models `Department`, `Employee`, `Category` (unique `code`), `Ticket`, `HodAssignment`, `ImportRun`, and `AuditEvent`.
  - **Departments:** one collection holds HR home departments and service departments. Only `receivesTickets: true` departments can have HoDs or categories. `Department.hod` and `backupHod` are the current holders; `HodAssignment` keeps the dated history.
  - **Employees:** `passwordHash` is optional, and an account without one cannot sign in until activated with a code. `failedLogins`/`lockedUntil` drive the lockout. `phone` is stored as `+91XXXXXXXXXX` with `phoneSource` and `phoneVerified`; `source` records the last HR import.
  - Roles are `EMPLOYEE | HOD | ADMIN`. `HOD` is kept in step with HoD posts automatically; admins set only `EMPLOYEE` or `ADMIN`.
  - Ticket statuses are `TRIAGE | ASSIGNED | IN_PROGRESS | RESOLVED | CLOSED` (`OPEN_TICKET_STATUSES` are the middle three).
  - Ticket history is an embedded `events[]` array; `REASSIGNED` events carry `from` and `to`.
  - Intake fields: `location`, `startedWhen`, `serviceStopped`, `source` (VOICE/TEXT), and `clientRequestId` with a partial unique index on `{requester, clientRequestId}`: a repeated submit returns the existing ticket (200) instead of creating another.
  - Attachments (JPEG/PNG/WebP/PDF, type sniffed from bytes, 5 MB, 3 per ticket, requester only) are stored in the GridFS bucket `attachments`; `ticket.attachments[]` indexes them.
  - `ticket.voice` lists the `TranscriptionLog` ids the employee used, and `languageCode` is Sarvam's detection on the last of them. The server only accepts the employee's own successful, unused recordings from the last 24 h; the client's language claim is ignored. `voice.editedPercent` (sent by the client) is how much of the transcript was changed.
  - `TranscriptionLog` (`transcription_logs`) is one row per transcription request with metadata only (duration, outcome, latency, vendor status/code); never audio or transcript text. `Setting` holds admin settings such as `speech.keyterms`.
- **`masters/hod.js` is the only code that may change `Department.hod` or `backupHod`, or deactivate an employee.** `setHod` and `deactivateEmployee` keep the assignment history, the HoD role, sessions and open tickets consistent, and write audit events. Do not edit those fields directly anywhere else.
- `speech/`: the voice path.
  - `audio.js` decides the container from the file's bytes and measures the real duration with `music-metadata` (`duration: true`, needed because browser WebM has no duration header). It refuses over 30 s, under 0.5 s, or unreadable audio before Sarvam is called.
  - `sarvam.js` is the only code that calls Sarvam (`SARVAM_URL` may point at a localhost stand-in for tests only). It maps documented errors to kinds, retries only 429/5xx/timeouts/network with backoff and `Retry-After` inside a fixed budget, and never retries 400/402/403.
  - `service.js` (created once in `createApp`; tests pass a fake `speechClient`) applies the pause after `AUTH`/`QUOTA` (in memory, per instance), logs an `alert: 'sarvam'` error line, sends keyterms, treats transcripts without two letters as `NO_SPEECH`, and writes the usage log.
  - `usage.js` aggregates the log for the admin Voice page; `metrics.js` scores the test set (CER/WER).
- `audit.js`: call `recordAudit` for every master-data change, with a `changes` map of `{ field: { from, to } }` (see `diffFields`).
- `imports/`: the HR employee import, in four steps.
  1. `parse.js` turns .xlsx or .csv into text cells and remembers each row's line number.
  2. `mapping.js` (pure) suggests and validates the column mapping and checks each row.
  3. `employees.js` `planImport` computes the full effect without writing, and returns the preview plus a fingerprint.
  4. Commit re-plans the import, refuses with 409 if the fingerprint changed, then applies it with `bulkWrite` and runs leavers through `deactivateEmployee`.
  - Imports never touch role, password or sessions, and a blank cell never erases a value.
- **Indexes are declared twice**, in `models.js` for development auto-indexing and in `migrations/` for production, where `MONGO_AUTO_INDEX` is false. Change both, and use Mongoose's default index names.
- Migrations: `migrations.js` is the runner and `migrate.js` the CLI. Files are named `migrations/NNN-name.js` and export `description` and `up(db)`.
  - They run forward only, behind a lock document, and the file checksum is recorded.
  - MongoDB is standalone with no transactions, so every `up` must be safe to re-run.
  - Never edit a migration that has already been applied.
- `seeds.js` upserts departments and categories by code and writes only when something changed. HoDs are not seeded.
- Scripts (`migrate`, `seed`, `bootstrap-admin`, `set-password`) use `cli.js`'s `runScript`, which connects with `autoIndex: false`.
- `routing/`: department routing.
  - `owner.js`: `ownerOf(department)` returns the active primary HoD, else the active backup, else `null`. The department must be populated with `DEPARTMENT_OWNER_POPULATE`, because an unpopulated reference counts as no owner.
  - `engine.js` is pure: `compileRules({ settings, categories })` then `routeText(compiled, text, { serviceStopped })`. It normalises text (NFKC, lower case, `a/c`→`ac`), replaces spelling/transliteration variants, matches keywords on whole words (English plurals; a Tamil term also matches words that start with it, for case endings), lets a longer phrase claim its words, and ignores single-word keywords that are place words. Department score = sum of matched phrase lengths, each term counted once. It returns `decision` (`AUTO` or `TRIAGE` with a reason from `TRIAGE_REASONS`), `suggestion`, `candidates` with matched terms, `location`, `priority` and `priorityReasons`. Order of reasons: `NO_MATCH`, `MULTIPLE_ISSUES` (clauses split at punctuation and "and/also" point to different departments), `LOW_SCORE`, `AMBIGUOUS` (lead below `minLead`; a tie always), `MANUAL_CATEGORY` (`Category.autoRoute: false`), `NO_OWNER`. Urgent words and `serviceStopped=YES` only raise the priority.
  - `settings.js`: defaults and validation for the admin settings (`mode` SUGGEST|AUTO, default SUGGEST; `minScore`, `minLead`, place words, urgent words, variants, `classifier.enabled`), stored in `Setting` `routing.settings`.
  - `service.js`: `currentRules({ actor, reason })` loads settings and active categories and publishes a new `RoutingRuleset` version whenever their hash changed (so seeds and direct edits are versioned too; admin routes pass the actor). `routeTicket` applies the mode (`SUGGEST` turns an `AUTO` decision into triage reason `SUGGEST_MODE`) and returns ticket fields including `routingDetail`. `POST /tickets` falls back to `failedRouting` (triage, reason `ERROR`) if routing throws.
  - `classifier.js`: the optional AI adapter (`createApp({ routingClassifier })`, none wired in). It is asked only for `NO_MATCH`/`LOW_SCORE`/`AMBIGUOUS` when `classifier.enabled`; its answer is validated against active categories and becomes a triage suggestion only, never an assignment.
  - `metrics.js`: live metrics, corpus evaluation and the review sample. `routes/routing.js` (admin) exposes settings, versions, test, metrics, review, the `RoutingExample` corpus (CSV import/export) and evaluation.

**Ticket lifecycle**

1. `POST /api/tickets` routes the ticket and stores the owner in `ticket.hod` (`AUTO` + `ASSIGNED`, `firstAssignedAt`), or sends it to `TRIAGE`; either way it records `priority` and `routingDetail` (ruleset version, reason, suggestion, candidates). When a HoD changes or leaves, `masters/hod.js` moves that person's open tickets in the department to the new owner, or to `TRIAGE`.
   `POST /tickets/suggest` returns the likely department as a hint (POST keeps issue text out of URLs and logs).
2. `PATCH /tickets/:id/route` (admin) assigns a department (optionally a category; the suggested category is kept when the department matches). Moving an `AUTO` assignment is an override: it needs a reason and sets `routingDetail.overridden`. Every routing decision and review upserts one `RoutingExample` per ticket (the corpus).
3. `PATCH /tickets/:id/status` allows these transitions:
   - HoD/admin: `ASSIGNED→IN_PROGRESS→RESOLVED`, and `RESOLVED→IN_PROGRESS`
   - requester: `RESOLVED→CLOSED`
4. `priority` and `routingInfo` are returned only to the ticket's HoD and admins.
5. Visibility: `GET /tickets` filters by role (`scope=mine` own tickets, `scope=queue` the HoD's or, for admins, all). Single-ticket routes and attachments use `visibleTicket` (requester, the ticket's current HoD, or admin) and answer 404 otherwise.

**`client/src/`**

- `main.jsx` is the shell: sign-in (`#/activate` for codes), then the page chosen by `#/<page>[/<param>]`: `new` (intake, default), `mine`, `ticket/<id>`, `queue` (HoD/admin), `account`. Admins also get a second row of tabs for the `admin/*Page.jsx` pages.
- Every page receives `{ api, user, t, notify }`. `api` is `createApi(token, onUnauthorized)` from `api.js`; a 401 ends the session with a "session ended" notice, and a failed connection is `ApiError` status 0. `t` is the translator from `i18n.js` (English/Tamil for employee screens; admin screens are English only; the Tamil needs native review).
- `drafts.js` keeps the unsent ticket in localStorage per employee, with its `clientRequestId`. It survives an expired session and is cleared after a successful submit or an explicit sign-out.
- `routing.jsx` holds the triage reason texts, priority badge and candidate list shared by the ticket pages and `admin/RoutingPage.jsx`.
- `style.css` takes every colour from the CSS variables at its top (light theme; `data-theme="dark"` on `<html>` switches to dark, but nothing sets it yet).
- `pages/Recorder.jsx` caps recording at 28 s, checks `/transcribe/status` (disabled while voice is paused), offers Tamil, English, auto-detect and mixed (`ta-IN` + Sarvam `codemix`), and always leaves typing available. The draft keeps the transcription ids and texts so the ticket can carry them and the edit percentage.
- Data loads in `useEffect` keyed on a `version` counter that each page increments to reload.
- The JWT is kept in `sessionStorage`.
- It uses the automatic JSX runtime (`vite.config.js`), so files do not import `React`.
- It calls same-origin `/api`: Vite proxies it in development, and Caddy routes it in staging.

**`worker/`**: connects to MongoDB and does nothing else yet. The Phase 7 outbox, notifications and SLA jobs belong here.

**Deployment (`compose.staging.yaml`, `Dockerfile` targets `server | worker | web`)**

- `mongo` is on an internal network and runs `deploy/mongo-init` once, which creates a `readWrite` app user.
- `migrate` is a one-off job that must succeed before `server` starts.
- `server` uses `TRUST_PROXY=1` and is health-checked with `/health/ready`.
- `web` is Caddy with the built client. It provides HTTPS, CSP and other headers, routes `/api` to the server, and does not expose `/health`. Only `web` publishes ports.

## Rules from the plan to preserve when extending

**Routing**

- Route by what the issue is, never by the requester's home department or by location words. For example, "emergency lab printer" goes to IT.
- Anything uncertain goes to triage, with the candidates and the reason. Never choose one department silently.
- Any later AI classifier only _suggests_ `{category_code, department_code, confidence, rationale}`. Validate every suggestion against the active masters.
- Do not hardcode a universal confidence threshold.

**Speech**

- The synchronous Sarvam endpoint accepts at most 30 seconds of audio. Cap recording below that in the UI and verify duration on the server.
- Text submission must keep working whenever Sarvam fails.
- Never store or log raw audio.

**Authorization**

- Check permissions in the API on every read and mutation, including exports, search, attachments, and notification details.
- Restricted categories (such as HR/payroll) must not leak to other HoDs, general admins, charts, or exports.

**Audit**

- Every state, owner, or priority change is recorded as an event with actor, time, old and new value, and reason.
- Resolved is not Closed until the employee confirms, or until an approved timeout policy is applied and recorded.

**Notifications**

- Use an outbox plus the worker. Submitting a ticket must never depend on WATI.
- Handle webhooks idempotently.
- Keep HR details and patient identifiers out of WhatsApp messages.

**Data**

- Employee imports upsert on employee ID and show a preview before committing.
- Leavers are disabled, never deleted.
- Make production data changes through migrations and seeds only.
- Keep patient identifiers, passwords, tokens, and audio out of logs and ticket fields.

**Vendors**

- Re-check Sarvam and WATI limits and endpoints against current documentation before changing integration code (links in §8 of the plan).

## Known gaps (plan §7 backlog)

- The voice pause and the per-employee transcription limit are in memory, so they only work with a single API instance.
- Whether `codemix` or keyterms help, and how good Tamil recognition is, is unproven until the staff test set (`server/speech-samples/`) has been run and reviewed. Sarvam's audio retention is not stated in its docs and must be confirmed with the vendor.
- Still to build:
  - SSO or a self-service reset channel (codes are admin-issued for now)
  - `INFO_REQUESTED`, transfer, reopen, and assignee states; changing a ticket's priority
  - real hospital examples in the routing corpus and release thresholds agreed with pilot owners; automatic routing stays in `SUGGEST` mode until then
  - old/new values on events, and restricted tickets
  - SLA-based "next expected update" (the receipt shows department service hours only), notifications, and reports
- Rate limits use the in-memory store, which only works with a single API instance.
