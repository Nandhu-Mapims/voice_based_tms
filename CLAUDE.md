# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Repository layout

- [docs/Voice_Ticket_Management_Development_Plan.md](docs/Voice_Ticket_Management_Development_Plan.md) is the source of truth for scope, roles, workflow, phases (0–11), and the acceptance gates for each phase. Read the relevant phase before starting a feature. Phases 1 (foundation), 2 (masters: HR import, departments and their staff, categories), 3 (sign-in and ticket intake UI), 4 (Sarvam voice integration), 5 (classification and department routing), 6 (department work queue, collaboration and SLA) 7 (notifications: in-app alerts and WhatsApp through WATI), 8 (reports, exports, audit report, settings history and retention), 9 (security, privacy, reliability and backup) and the automated and tooling part of 10 (browser tests, recovery drill, pilot report, UAT/pilot/go-live documents) are done. **There are no HoDs** (user decision, December 2026; migration 010): a ticket goes to its department's queue, every member of the department's staff sees it, any of them picks it up and resolves it, and nobody assigns tickets; where the plan says HoD, read "the department's staff". UAT, the pilot itself and the go-live decision are run by people with `docs/uat.md`, `pilot.md`, `defect-log.md` and `go-live-decision.md`.
- This folder is both the Git root (branch `main`) and the app; all paths below are relative to it. CI is defined in `.github/workflows/ci.yml`.
- `archive/Voice_Ticket_System_Starter.zip` is the original prototype, kept for reference and ignored by Git (the whole `archive/` folder is).

## Commands

The app is an npm workspace (`shared`, `server`, `worker`, `client`, `e2e`) with **one root lockfile**. Run `npm install` in this folder only, and add dependencies with `npm install <pkg> -w <workspace>`. Requires Node 22+ and Docker for MongoDB. The README covers first-time setup: the dev MongoDB, `.env` files and admin bootstrap.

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
npm run reset-mfa -w server         # env RESET_MFA_EMPLOYEE_ID / RESET_MFA_REASON (when no other admin can)
npm run redact-ticket -w server     # env REDACT_TICKET / REDACT_REASON / REDACT_DESCRIPTION / REDACT_MESSAGES / REDACT_ATTACHMENTS
npm run ops-status -w server        # queue health as JSON; exit 2 when something is stuck
LOAD_MONGO_URI=mongodb://127.0.0.1:27117/vts_load npm run load-test -w server   # db name must contain "load"; dropped
ACCESS_REPORT=matrix.md node --test test/access.integration.test.js   # (in server/, with TEST_MONGO_URI) writes the access matrix
deploy/scripts/backup.sh / restore-test.sh   # encrypted backup; restore into a --network none container (docs/operations.md)
npm run speech-eval -w server -- speech-samples [--keyterms f] [--compare] [--dry-run]   # staff test set; costs Sarvam credits
PILOT_FROM=2027-01-04 PILOT_TO=2027-01-22 PILOT_OUT=r.md npm run pilot-report -w server   # Markdown; exit 2 when a ticket is unowned
RECOVERY_MONGO_URI=mongodb://127.0.0.1:27117/vts_recovery RECOVERY_MONGO_CONTAINER=vts-verify npm run recovery-drill -w server   # restarts that container
E2E_MONGO_URI=mongodb://127.0.0.1:27117/vts_e2e npm run e2e   # Playwright; db name must contain "e2e"; E2E_CHANNEL=msedge uses installed Edge
```

`npm test` does not include the browser suite (`e2e/`, run with `npm run e2e`; CI job `browser`). Its `playwright.config.js` starts the API (2199), Vite (5199) and `support/sarvam-stub.mjs` (2198, `POST /__mode {mode:'error'}` makes it fail); `support/global-setup.js` drops and rebuilds the database with the example seed, a staff member per service department (`E2E-STAFF-<code>`, home department = the department), two IT staff (`E2E-IT1..2`) via a linked HR department, `E2E-ADMIN`, `E2E-E1..6` and AUTO routing; tests run one at a time and share it. Chromium's fake microphone records real audio, so only Sarvam is replaced. `server/test/*.integration.test.js` are skipped unless `TEST_MONGO_URI` is set. `test/support.js` starts the real API against a fresh database, and `masters.integration.test.js` walks through the Phase 2 acceptance scenarios in order. It needs an account that can create and drop databases, so the limited app user is not enough; CI provides one. Staging is `compose.staging.yaml` (resource limits, read-only hardened app containers, log rotation, optional `--profile scan` ClamAV). Production is `compose.production.yaml` (keep its services in step with staging; ports 1009 web, 2009 API and 3009 MongoDB, the last two on 127.0.0.1 only; `.env` from `deploy/scripts/init-env.sh`, which sets `COMPOSE_FILE`). Docs: `docs/deploy-production.md` (first installation), `docs/operations.md` (runbook), `docs/security.md` (threat review, retention, open decisions), `docs/deployment-checklist.md`, `docs/phase9-evidence.md`, `docs/phase10-evidence.md` (coverage matrix: every plan test layer → tests; update it when adding tests for a plan scenario), and the Phase 10 people-run documents above.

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
  4. the `/api` router: CORS (same-origin unless `CLIENT_ORIGIN` lists origins), a 100 kB JSON limit, `Cache-Control: no-store`, a per-IP rate limit, then the route modules
- **`test/access.integration.test.js` walks every route of the app** and checks it anonymously, as a plain employee and as an admin before two-step sign-in. A new route must be protected, and employee-reachable routes must be added to its `EMPLOYEE` list (public ones to `PUBLIC`).
- Route modules in `routes/` each export `xRoutes({ config, requireAuth, ... })`:
  - `identity.js` (login, `/auth/mfa` second step, `/auth/mfa/setup|enable|disable`, `/auth/change-password`, `/me/profile` for the employee's own WhatsApp number, email and designation (never name or department), `/me` with `passwordChangeRequired`, `contactNeeded` (no confirmed number) and `mfa: { enabled, required, setupNeeded }`; login and `/auth/mfa` share per-account+IP and per-IP limiters on failures)
  - `transcription.js` (`POST /transcribe` with a per-employee limit, `GET /transcribe/status`, and admin `/voice/usage`, `/voice/settings` for keyterms, `/voice/resume`)
  - `tickets.js` (intake, lists and queue views, `POST /tickets/:id/actions`, assignees, transfer targets, admin route, attachments)
  - `sla.js` (admin SLA policy)
  - `notifications.js` (own alerts and `/me/notifications` WhatsApp preferences; admin `/notifications/admin/*`: settings, overview, deliveries with retry, contacts)
  - `reports.js` (`/reports/options|summary|tickets|export` for department staff (their departments) and admins; admin `/audit-report` and `/audit-report/export`; exports are audited and rate limited per employee)
  - `settings.js` (admin `/settings/status` (queues, worker heartbeat, security switches), `/settings/retention` and `/settings/history`)
  - `webhooks.js` (`POST /webhooks/wati/:token`, mounted before the global rate limiter with its own; a wrong token is 404, and `redactUrl` keeps the token out of logs)
  - `masters.js` (admin only: employees including `reset-password` (back to the default), unlock and `reset-mfa`, departments with their staff departments and change history, categories, exceptions, audit)
  - `imports.js` (admin only: HR employee import)
- Throw `HttpError(status, message, code?)` (`http.js`) from route or service code for a safe 4xx; the error handler returns its message, plus `code` when given (the client maps codes such as `NO_SPEECH` or `VOICE_BUSY` to translated text).
- Error handler: it maps `HttpError`, multer, bad-JSON, oversize, `CastError`, `ValidationError` and duplicate-key errors to 4xx. Anything else becomes a 500, and the error is attached to `res.err` so pino-http logs it once. Responses include `requestId`.
- `auth.js`: JWTs are HS256, `SESSION_HOURS` (8, max 12), payload `{ sub, sv, mfa? }`. `requireAuth` reloads the employee and rejects the token if the account is inactive, `sv` no longer matches `Employee.sessionVersion`, or it is a `use`-typed token (the 5-minute `mfaToken` from the password step). Incrementing `sessionVersion` ends all of that user's sessions. When `ADMIN_MFA_REQUIRED` (default on in production) and the employee is ADMIN without `mfa: true` in the token, every route answers 403 `MFA_SETUP_REQUIRED` except those using `requireAuth.setup` or `.password` (`/me`, `GET /me/profile`, MFA setup/enable, change-password).
- `totp.js` (pure RFC 6238: SHA-1, 6 digits, 30 s, ±1 step; `matchCode` refuses steps ≤ `lastStep`) and `mfa.js` (setup with `mfa.pendingSecret`, enable, `verifyMfaSignIn` with a conditional `lastStep` update against replay, disable (not for required admins), `resetMfa` by another admin; all bump `sessionVersion` and audit). Wrong codes go through `recordFailedSignIn` (shared lockout); with MFA on, a correct password does not reset `failedLogins`. `Employee.mfa.{secret,pendingSecret}` are `select: false`.
- `passwords.js`: scrypt (N=2^15, r=8, p=3) in the libuv pool, never blocking the event loop; old bcrypt hashes verify and `attemptLogin` rehashes them (`needsRehash`).
- `scan.js`: optional ClamAV INSTREAM client (`CLAMAV_HOST`); `createApp` passes `fileScanner` to ticket routes. When on, attachments are stored only after a clean verdict; unreachable clamd → 503 `SCAN_UNAVAILABLE` (fail closed); a finding → 422 `FILE_INFECTED`, audit `ATTACHMENT_REFUSED`.
- `privacy.js`: `privacyFlags(text)` heuristics (`RECORD_NUMBER`, `PATIENT_NAME`, Tamil included). `/tickets/suggest` returns `privacy` for the intake warning; `POST /tickets` stores `ticket.privacyFlags` (shown on the detail). `tickets/redact.js` `redactTicket` replaces text, deletes GridFS files, adds an internal `REDACTED` event and audit `TICKET_REDACTED`.
- `ops/status.js`: `queueStatus()` (outbox older than 5 min, WhatsApp overdue 15 min, worker heartbeat in Setting `worker.status` older than 3 min, failing jobs) and `recordHeartbeat`.
- `accounts.js` holds sign-in policy: `attemptLogin` (lockout after `LOGIN_LOCKOUT_THRESHOLD` wrong passwords, a dummy password check for unknown IDs and for accounts on the default), the **default first password** (user decision, December 2026, replacing one-time activation codes; migration 011 dropped `access_codes`): an account without `passwordHash` (new, HR-imported, or reset by an admin with `resetToDefaultPassword`, which also ends its sessions) signs in with `DEFAULT_PASSWORD` (config `accounts.defaultPassword`; empty = such accounts cannot sign in), and that session carries `pc: true` in the JWT, `requireAuth` answers every route 403 `PASSWORD_CHANGE_REQUIRED` except `requireAuth.password` ones (`/me`, `GET /me/profile`, `/auth/change-password`), and `changePassword` then sets the first password without the current one (`checkNewPassword` refuses the default itself); two-step sign-in still applies first when on. Also `changePassword` and `unlockAccount`. Every password change goes through `setPassword`, which also bumps `sessionVersion`. There is no email/SMS reset: an admin resets to the default.
- `models.js`: Mongoose models `Department`, `Employee`, `Category` (unique `code`), `Ticket`, `ImportRun`, `AuditEvent`, `Notification`, `WebhookEvent` and `SettingVersion`.
  - **Departments:** one collection holds HR home departments and service departments. Only `receivesTickets: true` departments can have categories and tickets. A service department's **staff** are the active employees whose home department is the department itself or one of its `staffDepartments` (HR departments an admin ticks on the Departments page); `routing/staff.js` (`staffFilter`, `staffedDepartments`, `isStaffed`, `staffIds`) is the only definition. A department can receive tickets only while it has at least one active staff member. The old `hod_assignments` collection is kept as history, unused.
  - **Employees:** `passwordHash` is optional: an account without one (HR import, added on the Employees page with `POST /employees`, which takes no password, or reset by an admin) signs in with the default password and must choose its own. `failedLogins`/`lockedUntil` drive the lockout. `phone` is stored as `+91XXXXXXXXXX` with `phoneSource` (`HR_IMPORT | ADMIN | SELF`; an import never overwrites the last two) and `phoneVerified`; `source` records the last HR import.
  - Roles are `EMPLOYEE | ADMIN` (migration 010 turned the old `HOD` role into `EMPLOYEE`).
  - Ticket statuses are `TRIAGE`, `OPEN_TICKET_STATUSES` (`ASSIGNED | IN_PROGRESS | INFO_REQUESTED | RESOLVED`) and `CLOSED_TICKET_STATUSES` (`CLOSED | CANCELLED`).
  - Ticket history is an embedded `events[]` array with `from`/`to` (old and new value), `note` (the reason), `internal` (hidden from the requester) and `privateNote` (the note is hidden from the requester). `messages[]` holds `REPLY | NOTE | INFO_REQUEST | INFO | RESOLUTION` with `internal` for notes.
  - `feedback` `{ rating 1–5, comment, at }` is set by the requester's `CONFIRM` (`rating`, `text`; both optional); the detail returns it to everyone but masked admins.
  - Work fields: `assignee` (the staff member who picked it up; unset while it waits in the department's queue), `transfer` (`PENDING | ACCEPTED | DECLINED | WITHDRAWN`), `sla` (start, targets, due times, first response, pause, escalation level), `resolution`, `resolvedAt`, `closedAt`, `reopenCount`, `restricted` (copied from `Category.restricted`). `Department.businessHours` and `Category.sla` feed the SLA clocks. The ticket schema uses `optimisticConcurrency`; a `VersionError` becomes 409.
  - Intake fields: `location`, `startedWhen`, `serviceStopped`, `source` (VOICE/TEXT), and `clientRequestId` with a partial unique index on `{requester, clientRequestId}`: a repeated submit returns the existing ticket (200) instead of creating another.
  - Linked tickets: one report sent to several departments (at most 3) is one ticket per department, all with `group` = the first ticket's id (index `group_1`, migration 009); the others get `clientRequestId` `<id>:2`, `<id>:3`, so a retry returns them and recreates any that are missing. The recordings stay on the first ticket. The detail returns `linked` (number, department, status; `_id` only when the viewer may open it; restricted ones the viewer cannot open are left out).
  - Attachments (JPEG/PNG/WebP/PDF, type sniffed from bytes, 5 MB; 3 per requester, 10 per ticket; staff may mark theirs `internal`) are stored in the GridFS bucket `attachments`; `ticket.attachments[]` indexes them.
  - `ticket.voice` lists the `TranscriptionLog` ids the employee used, and `languageCode` is Sarvam's detection on the last of them. The server only accepts the employee's own successful, unused recordings from the last 24 h; the client's language claim is ignored. `voice.editedPercent` (sent by the client) is how much of the transcript was changed.
  - `TranscriptionLog` (`transcription_logs`) is one row per transcription request with metadata only (duration, outcome, latency, vendor status/code); never audio or transcript text. `Setting` holds admin settings such as `speech.keyterms`.
- **`masters/employees.js` is the only code that may deactivate or reactivate an employee.** `deactivateEmployee` ends sessions, hands every open ticket they picked up back to its department's queue (internal `ASSIGNEE_CHANGED` event) and audits.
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
- `seeds.js` upserts departments and categories by code and writes only when something changed. Employees are not seeded. A department may list `staffDepartments` (codes, which must exist): `seeds/mapims-staff.json` links the MAPIMS HR departments. On a new database the order is HR import, `example.json`, `mapims-staff.json`; seeding `example.json` first makes the import match HR departments to service departments by name. `seeds/example.json` follows `docs/Healthcare_Ticket_Management_Department_Catalogue.md` (the frequent pools plus Fire and Safety, mapped to MAPIMS HR departments; Electrical separate from Maintenance); a seed code that equals an HR department's code takes that department over (CSSD, MRD, SAFETY in the dev data), and the HR import matches by code first, so its staff stay.
- Scripts (`migrate`, `seed`, `bootstrap-admin`, `set-password`) use `cli.js`'s `runScript`, which connects with `autoIndex: false`.
- `routing/`: department routing.
  - `staff.js`: who a department's staff are, and whether it can receive tickets (see Departments above). The engine gets `department.staffed`; `NO_OWNER` means the department has no active staff.
  - `engine.js` is pure: `compileRules({ settings, categories })` then `routeText(compiled, text, { serviceStopped })`. It normalises text (NFKC, lower case, `a/c`→`ac`), replaces spelling/transliteration variants, matches keywords on whole words (English plurals; a Tamil term also matches words that start with it, for case endings), lets a longer phrase claim its words, and ignores single-word keywords that are place words. Department score = sum of matched phrase lengths, each term counted once. It returns `decision` (`AUTO` or `TRIAGE` with a reason from `TRIAGE_REASONS`), `suggestion`, `candidates` with matched terms, `location`, `priority` and `priorityReasons`. Order of reasons (`AI_DISAGREES` is added later by `service.js`): `NO_MATCH`, `MULTIPLE_ISSUES` (clauses split at punctuation and "and/also" point to different departments), `LOW_SCORE`, `AMBIGUOUS` (lead below `minLead`; a tie always), `MANUAL_CATEGORY` (`Category.autoRoute: false`), `NO_OWNER`. Urgent words and `serviceStopped=YES` only raise the priority.
  - `settings.js`: defaults and validation for the admin settings (`mode` SUGGEST|AUTO, default SUGGEST; `minScore`, `minLead`, place words, urgent words, emergency words, variants, `classifier.enabled`), stored in `Setting` `routing.settings`.
  - Emergency (catalogue P1): `routeText` returns `emergency` (emergency words found; Tamil only as phrases, since Tamil terms prefix-match); the classifier may add `emergency: true`. Either makes the ticket `URGENT` (never lowers it) and is kept in `routingDetail.emergency { terms, ai }` (staff only). `/tickets/suggest` returns `emergency` with the numbers from `emergency.js` (versioned Setting `emergency.settings` `{ message, contacts: [{ label, phone }] }`, admin `PUT /routing/emergency`); the intake form shows them as "call first" in addition to the ticket, never instead of it.
  - `service.js`: `currentRules({ actor, reason })` loads settings and active categories and publishes a new `RoutingRuleset` version whenever their hash changed (so seeds and direct edits are versioned too; admin routes pass the actor). `routeTicket` applies the mode (`SUGGEST` turns an `AUTO` decision into triage reason `SUGGEST_MODE`) and returns ticket fields including `routingDetail`. `POST /tickets` falls back to `failedRouting` (triage, reason `ERROR`) if routing throws.
  - `classifier.js`: the optional AI adapter (`createApp({ routingClassifier })`; without one, `gemini.js` is wired in when `GEMINI_API_KEY` is set, wrapped in `cachedClassifier`; the time limit is the adapter's `timeoutMs`, else 5 s). It is asked (`wantsClassifier`, the same test on the form and on submit, so the submit usually hits the cache) for `NO_MATCH`/`LOW_SCORE`/`AMBIGUOUS` and whenever the rules found no place in English, when `classifier.enabled` (admin Routing page), and never for text where `privacyFlags` fires (`PRIVACY`); when its valid answer names another department than the rules (`classifierDisagrees`), it becomes the suggestion on the form (`source: 'AI'`) and on the ticket (`CLASSIFIER`), and the ticket waits in triage with reason `AI_DISAGREES` even in AUTO mode; its answer `{category_code, department_code, confidence, rationale, location}` is validated against active categories. On `POST /tickets` it becomes the triage suggestion (so choosing that department counts as `agreed`), never an assignment. `/tickets/suggest` (`suggestForText`) shows it on the intake form with `source: 'AI'` and also asks it for the place when the rules found none, within `GEMINI_RATE_LIMIT_PER_EMPLOYEE` per 10 min (in memory).
  - `prompt.js` holds the instruction, category list, answer schema and `toSuggestion` used by `gemini.js`.
  - `gemini.js` is the only code that calls Gemini: Interactions API (`store: false`, JSON schema with the category codes plus `NONE`); `GEMINI_MODEL` is an ordered, comma-separated list and the next model answers after a 429 (that model is then paused, in memory), a 503, another refusal, no answer within 2.5 s or a network error, within one 6 s budget (a 401/403 stops at once); the answering model is recorded as the classifier version; errors carry only model and HTTP status, text is never logged. Use a billing-enabled key (unpaid-tier content may be used by Google and read by reviewers).
  - `metrics.js`: live metrics, corpus evaluation and the review sample (restricted tickets excluded). `routes/routing.js` (admin) exposes settings, versions, test, metrics, review, the `RoutingExample` corpus (CSV import/export) and evaluation.
- `tickets/`: the work queue.
  - `access.js` is the only place that decides visibility: `workAccess(employee)` returns `{ members }` (the departments on whose staff they are); `relationTo(ticket, employee, members)` gives `requester`, `member` (on the department's staff: sees everything, may add notes and files, pick it up, and while nobody has it change the priority or ask for a transfer), `assignee` (picked it up), `transferTarget` (on the staff of a pending transfer's department), `admin`, `staff` (may do the work: the assignee, or an admin) and `masked` (an uninvolved admin on a restricted ticket: routing data only). `visibleTicket` answers 404 to anyone else; `queueFilter` builds the queue (every ticket of the member departments, what they picked up, incoming transfers).
  - `workflow.js` (pure): `allowedActions(ticket, relation, policy)` is the action table; the API refuses anything not in it, and the detail returns it as `actions`.
  - `actions.js`: `applyAction` records the event (old/new value, reason), moves the SLA clocks and saves; `recordRoutingExample` skips restricted tickets.
  - `unowned.js`: `unownedTickets({ now, filter, limit })`: triage older than `TRIAGE_WAIT_HOURS` (4), open in a department with no active staff (`NO_STAFF`), picked up by someone inactive, a pending transfer to a department without staff. Shown in `masterExceptions().unowned` and used as the pilot gate.
  - `detail.js`: `ticketDetail` shapes the ticket per relation (the requester never gets internal events, messages, files, priority, SLA or routing data; masked admins get no text).
- `notifications/`: alerts and WhatsApp.
  - The outbox lives in the ticket: a pre-save hook marks new events/messages whose action or kind is in `NOTIFYING_EVENTS`/`NOTIFYING_MESSAGES` with `outbox: 'PENDING'`, so it is written atomically with the ticket. `ticketHooks.afterSave` (set by `createApp` and the worker) calls `dispatchSoon`.
  - `rules.js` (pure): `alertsFor(record, ticket, people)` decides kind and recipients; the actor is never alerted except for the `RECEIPT`. `WHATSAPP_ONLY` kinds get no in-app row.
  - `dispatch.js`: `dispatchTicket` writes `Notification` rows (unique `dedupeKey` `ticket:record:kind:recipient:channel`, duplicates ignored), then marks each record `DONE` with a conditional update; `dispatchPending` is the worker's sweep. A WhatsApp row is written only when the setting is on, WATI is configured and the kind has a template; otherwise none. It is `SKIPPED` (`OPTED_OUT`, `NO_NUMBER`, `NUMBER_NOT_VERIFIED`) when the person cannot receive it.
  - `wati.js` is the only code that calls WATI (V3 `/api/ext/v3/messageTemplates/send`); outcomes `ACCEPTED | RETRY | UNCERTAIN | FAILED` (`auth` on 401/403). A 200 can still fail. `webhookStatus` normalises reports.
  - `delivery.js`: `sendPending` claims one row at a time (`PENDING→SENDING`), backs off 1/5/15/60 min, pauses 10 min on `auth` (in memory); `reconcileWhatsapp` turns stale claims into `UNCERTAIN` and resends `UNCERTAIN` after 15 min without a report; `applyDeliveryReport` dedupes by a hash in `WebhookEvent` (30-day TTL), matches by `localMessageId` (the Notification id) or `whatsappMessageId`, and only moves status up the rank (`… ACCEPTED < SENT < FAILED < DELIVERED < READ`).
  - `settings.js`: Setting `notifications.settings` `{ whatsappEnabled, templates: { KIND: name }, escalationContacts: [employeeIds] }`; level-2 `ESCALATED` alerts go to the contacts, or every admin when there are none.
  - Recipients (`rules.js`): the department side of a ticket is whoever picked it up; while nobody has, every member of its staff, and those alerts are `appOnly` (in-app, never WhatsApp, so a large department is not flooded). A new ticket in a department (`ASSIGNED`), an incoming transfer and level-1 escalations go to the whole staff that way.
  - Messages carry `ticket_number`, `department` (blank for restricted tickets, sent as "Helpdesk") and `link` (`APP_PUBLIC_URL/#/ticket/<id>`), never issue text. `Employee.phoneVerified`/`phoneVerifiedBy` (`SELF`|`ADMIN`) and `whatsappOptOut` gate WhatsApp; a phone change clears the verification.
- `reports/`: `query.js` holds `reportScope` (department staff: their departments, restricted included; admin: everything except restricted tickets of departments they do not work in; others 403), `parseReportQuery` (IST dates, 366-day cap) and `dimensionFilter`/`openedFilter`/`slaExpressions`. **Every figure, list and export goes through the same filter, so counts reconcile.** `metrics.js` (`ticketReport` one `$facet` aggregation plus closed and backlog; `reportTickets` for the list and export) and `export.js` (CSV with BOM and formula neutralising, XLSX via `write-excel-file`; columns never include issue text, requester, phones or audio).
- `pilot/report.js`: `pilotReport({ from, to })` (period in IST, built on `ticketReport` with an unrestricted operator scope, plus triage reasons, misroutes = overridden / review WRONG / accepted transfer, routing versions, unowned gate, ratings, voice outcomes) and `pilotMarkdown`. Prints ticket numbers and figures only: never issue text, names or phones; feedback comments are hidden for restricted tickets and when `privacyFlags` fires. CLI `src/pilot-report.js`.
- `load/recovery-drill.js`: spawns the API and worker against a throwaway database, restarts the named MongoDB container (`docker restart`, refusing containers that do not publish the URI's port) during submissions, then kills the worker half-way through a re-created alert backlog; checks no lost or duplicate tickets and identical alert rows.
- `settings/`: `store.js` `saveSetting(id, value, { actor, reason })` is the only way to write a versioned admin setting (`VERSIONED_SETTINGS`); it also writes a numbered `SettingVersion`. `retention.js` (Setting `retention.settings`; `applyRetention` deletes old `TranscriptionLog` and `Notification` rows).
- `sla/`: `clock.js` (pure business-minute arithmetic in IST, no holidays), `policy.js` (Setting `sla.policy`: targets per priority, default hours, `autoCloseResolvedAfterDays` (null = off), `reopenWindowDays`; `targetsFor` with category overrides), `service.js` (start, respond, pause, resume, recompute, `slaView`, `overdueFilter`) and `jobs.js` (`runSlaSweep`: `SLA_WARNING` once at `sla.warnAt` (policy `warnAtPercent` of the resolution time), escalation level 1 on a missed response, level 2 on a missed resolution, once each; auto-close when the policy says so).

**Ticket lifecycle**

1. The intake form shows the department the rules suggest (`POST /tickets/suggest`, which returns its `_id` and the place words found, which fill an empty "Where?" until the employee types there; POST keeps issue text out of URLs and logs) and the departments from `GET /tickets/departments` (active, receiving, with staff, plus the category names they handle). The employee keeps the suggestion, picks another, or says "Not sure".
   `/tickets/suggest` also returns `more` (other departments for separate problems: the classifier's `also_category_codes`, then the rules' `issueDepartments` per clause; at most two; with several issues and no AI answer the first is the suggestion) and `alternative` (the keywords' department when the AI's differs). The form ticks the `more` departments, lets the employee untick them or add others, and sends `alsoDepartmentIds`; `routingDetail.also` records the suggested extras so choosing one counts as `agreed`.
   `POST /api/tickets` always runs the rules (priority, suggestion, candidates). With a `departmentId` (and `alsoDepartmentIds` for linked tickets), `routing/service.js` `employeeRouting` sends it to that department's queue (`routing: 'EMPLOYEE'`, `ASSIGNED`, nobody picked up yet, SLA clocks started) and records `routingDetail.chosen { department, agreed }`; the category is the suggested one when the employee agreed, else the department's only category; `restricted` is set if the suggestion or category is restricted or the department has only restricted categories. A chosen department without staff goes to `TRIAGE` (`NO_OWNER`) with the choice kept; an unknown/inactive/non-receiving id is 400 `BAD_DEPARTMENT`. Without a `departmentId` the rules decide as before (`AUTO` + `ASSIGNED` only in AUTO mode, else `TRIAGE`). Moving an `AUTO` or `EMPLOYEE` assignment (admin route or accepted transfer) sets `routingDetail.overridden`; reports and routing metrics count employee-chosen tickets and how often the suggestion was kept.
   When someone leaves, `masters/employees.js` hands the tickets they picked up back to their departments' queues. If a department loses all its staff its open tickets stay there and show as `NO_STAFF` on Exceptions; an admin routes them elsewhere.
2. `PATCH /tickets/:id/route` (admin) assigns a department (optionally a category; the suggested category is kept when the department matches). Moving an `AUTO` assignment is an override: it needs a reason and sets `routingDetail.overridden`. Every routing decision and review upserts one `RoutingExample` per ticket (the corpus).
   It also settles a pending transfer, and works on `ASSIGNED | IN_PROGRESS | INFO_REQUESTED` tickets.
3. Everything else is `POST /tickets/:id/actions` (`START`, `TAKE`, `RELEASE`, `NOTE`, `REPLY`, `REQUEST_INFO`, `ADD_INFO`, `RESOLVE`, `CONFIRM`, `REOPEN`, `PRIORITY`, `TRANSFER_REQUEST/WITHDRAW/ACCEPT/DECLINE`, `CANCEL`), checked against `workflow.js`. There is no `ASSIGN`: nobody hands a ticket to someone else. Every member of the department's staff sees its tickets; `TAKE` (any member, only while nobody has it) makes them the `assignee` and starts work (`ASSIGNED`→`IN_PROGRESS`, response clock stopped), `RELEASE` hands it back; only the assignee (or an admin) does the work; `START` is left for an admin working on an unpicked ticket; the response clock stops at `START`/`REPLY`/`REQUEST_INFO`/`RESOLVE`; `INFO_REQUESTED` and `RESOLVED` pause the resolution clock; only the requester confirms (`RESOLVED→CLOSED`) or reopens (from `RESOLVED`, or `CLOSED` within `reopenWindowDays`); a reopened closed ticket returns to whoever picked it up if still active, else to the department's queue, else (no staff) triage; a transfer moves only when a member of the receiving department's staff (or an admin) accepts, and then waits unpicked in that department's queue.
4. `priority`, `sla`, `assignee`, `transfer` and `routingInfo` are returned only to staff and admins.
5. Visibility: `GET /tickets` with `scope=mine` (own tickets) or `scope=queue&view=…` (`QUEUE_VIEWS`, among them `unpicked` and `mine`; filtered by `queueFilter`: picked up, the departments they are staff of, and incoming transfers; admins all); `/me` returns `departmentStaff` so the client shows the queue; `/tickets/queue-summary` counts the views. Single-ticket routes and attachments use `visibleTicket` and answer 404 otherwise.

**`client/src/`**

- `main.jsx` is the shell: sign-in (may continue to `MfaCodeStep` in `pages/TwoStep.jsx`), `WelcomePage` (`pages/Welcome.jsx`: details from HR, shown for checking, plus the new password, sent together as `details` with `/auth/change-password`) alone while `user.passwordChangeRequired`, then `MfaRequiredPage` alone while `user.mfa.setupNeeded`, then the page chosen by `#/<page>[/<param>]`: `new` (intake, default), `mine`, `ticket/<id>` (`pages/TicketDetailPage.jsx`, which renders only the `actions` the server offers), `queue` (tab shown to admins, department staff (`departmentStaff`) and anyone with `assignedOpen` work from `/me`; opens on "Not picked"), `account`. Admins also get a second row of tabs for the `admin/*Page.jsx` pages.
- Every page receives `{ api, user, t, notify }`. `api` is `createApi(token, onUnauthorized)` from `api.js`; a 401 ends the session with a "session ended" notice, and a failed connection is `ApiError` status 0. `t` is the translator from `i18n.js` (English/Tamil for employee screens; admin screens are English only; the Tamil needs native review).
- While `user.contactNeeded`, the shell shows `DetailsPopup` (`pages/Profile.jsx`: WhatsApp number, email, designation) once per sign-in, with "Later". Password boxes use `PasswordField` (eye button); the minimum length is 6 (`MIN_PASSWORD_LENGTH`), 12 for `bootstrap-admin`.
- `drafts.js` keeps the unsent ticket in localStorage per employee, with its `clientRequestId`. It survives an expired session and is cleared after a successful submit or an explicit sign-out.
- `routing.jsx` holds the triage reason texts, priority badge and candidate list shared by the ticket pages and `admin/RoutingPage.jsx`.
- `style.css` takes every colour from the CSS variables at its top (light theme; `data-theme="dark"` on `<html>` switches to dark, but nothing sets it yet).
- `#/reports` (`pages/ReportsPage.jsx`, department staff and admins): filters, tiles, an SVG daily chart drawn at its container's width (chart colours are CSS variables validated for colour-vision separation), ticket list and exports. Admin `admin/AuditPage.jsx` and `admin/SettingsPage.jsx` (retention and settings history).
- `#/alerts` (`pages/AlertsPage.jsx`) lists in-app alerts; the shell polls `/notifications/summary` for the tab's unread count. `admin/NotificationsPage.jsx` holds the WhatsApp settings and delivery dashboard; the Account page has the employee's number confirmation and opt-out.
- `pages/Recorder.jsx` records up to 2 minutes in pieces of 25 s (each a separate MediaRecorder file, so every piece stays under Sarvam's 30-second limit and is checked by the server as before), transcribes each piece as it ends, in order, and joins them (`continued`); a quiet piece is skipped. A 2-minute recording uses five transcriptions (`SARVAM_RATE_LIMIT_PER_EMPLOYEE` default 40; a ticket accepts up to 30 recording ids). It checks `/transcribe/status` (disabled while voice is paused), offers Tamil, English, auto-detect and mixed (`ta-IN` + Sarvam `codemix`), and always leaves typing available. The draft keeps the transcription ids and texts so the ticket can carry them and the edit percentage. Its recording logic is the `useVoiceRecorder` hook, also behind `VoiceInput`, the compact "Speak" control that adds a transcript to the ticket page's text boxes (`TextAction` with `voice`: staff reply/note/question/resolution, the employee's answer, added information and reopen reason; those transcripts are not linked to the ticket).
- Data loads in `useEffect` keyed on a `version` counter that each page increments to reload.
- The JWT is kept in `sessionStorage`.
- It uses the automatic JSX runtime (`vite.config.js`), so files do not import `React`.
- It calls same-origin `/api`: Vite proxies it in development, and Caddy routes it in staging.

**`worker/`**: runs `runSlaSweep` every minute and `dispatchPending`, `reconcileWhatsapp` and `sendPending` every 15 s, `recordHeartbeat` every 15 s, a queue check every 5 min (logs `alert: 'queue'`), and `applyRetention` hourly, importing from `server/src` (the Docker worker image copies it). It sets `ticketHooks.afterSave` too. Run one instance.

**Deployment (`compose.staging.yaml`, `compose.production.yaml`, `Dockerfile` targets `server | worker | web`)**

- `mongo` is on an internal network and runs `deploy/mongo-init` once, which creates a `readWrite` app user.
- `migrate` is a one-off job that must succeed before `server` starts.
- `server` uses `TRUST_PROXY=1` and is health-checked with `/health/ready`.
- `server`, `worker` and `migrate` are read-only with `cap_drop: ALL` and `no-new-privileges`; every service has CPU/memory/pids limits (env-overridable) and rotated logs; `clamav` exists only under `--profile scan`.
- `deploy/scripts/backup.sh` (mongodump inside the mongo container → GnuPG AES-256 → `.gpg`, `.counts.json`, `.sha256`) and `restore-test.sh` (decrypt into a `--network none` container, compare counts).
- `worker` runs the SLA and notification jobs; it is on the frontend network as well for outbound access to WATI. Both `server` and `worker` get `WATI_API_URL`/`WATI_API_TOKEN`; only `server` gets `WATI_WEBHOOK_TOKEN`.
- `web` is Caddy with the built client. It provides HTTPS, CSP and other headers, routes `/api` to the server, and does not expose `/health`. On staging only `web` publishes ports. `CADDY_TLS_MODE=off` (production default) serves plain HTTP on 127.0.0.1 for the host's own HTTPS proxy; `TRUSTED_PROXIES` says whose `X-Forwarded-For` counts.

## Rules from the plan to preserve when extending

**Routing**

- Route by what the issue is, never by the requester's home department or by location words. For example, "emergency lab printer" goes to IT.
- Anything uncertain goes to triage, with the candidates and the reason. Never choose one department silently: the system only suggests, and the employee confirms or changes the department on the form (agreed flow, plan §5). "Not sure" goes to the rules and triage.
- Any later AI classifier only _suggests_ `{category_code, department_code, confidence, rationale}`. Validate every suggestion against the active masters.
- Do not hardcode a universal confidence threshold.

**Speech**

- The synchronous Sarvam endpoint accepts at most 30 seconds of audio. Cap recording below that in the UI and verify duration on the server.
- Text submission must keep working whenever Sarvam fails.
- Never store or log raw audio.

**Authorization**

- Check permissions in the API on every read and mutation, including exports, search, attachments, and notification details.
- Restricted categories (such as HR/payroll) must not leak to other departments' staff, general admins, charts, or exports.

**Audit**

- Every state, department, pick-up, or priority change is recorded as an event with actor, time, old and new value, and reason.
- Resolved is not Closed until the employee confirms, or until an approved timeout policy is applied and recorded.

**Notifications**

- Use an outbox plus the worker. Submitting a ticket must never depend on WATI.
- Handle webhooks idempotently.
- Keep HR details and patient identifiers out of WhatsApp messages.

**Security (Phase 9)**

- Admin work requires a session that passed two-step sign-in when `ADMIN_MFA_REQUIRED`; never add a bypass. A password reset to the default never skips the code step, and a default-password session can do nothing but choose a password.
- No route without `requireAuth` except sign-in steps and the WATI webhook (the access test enforces it).
- Uploads: type from bytes, size/count limits, and the virus check when configured, fail closed.
- Patient identifiers: warn and flag, never block; removal is `redact-ticket`, audited.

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
- Open Phase 9 decisions (docs/security.md): retention periods for tickets/attachments/audit (then a deletion job), disk encryption on the VPS, whether to run ClamAV, the off-site backup location and passphrase holder, who receives `alert` log lines.
- TOTP secrets are stored unencrypted in MongoDB (`select: false`); protect database access and backups.
- Still to build:
  - SSO or a self-service reset channel (an admin resets to the shared default password for now; anyone who knows the default and an employee ID can sign in as an account still on it, so staff must choose their own password promptly)
  - real SLA targets and working hours from each department (placeholders now), public holidays in the clock
  - real hospital examples in the routing corpus and release thresholds agreed with pilot owners; automatic routing stays in `SUGGEST` mode until then
  - ticket, attachment and audit retention (kept indefinitely until the Phase 9 privacy decisions)
  - approved WATI templates, confirmed numbers and the webhook in the hospital's WATI account; the WhatsApp pause is in memory in the single worker
- Rate limits use the in-memory store, which only works with a single API instance.
- Triage tickets alert nobody in the app (no department yet; the receipt is WhatsApp only): admins watch the triage queue, and `unownedTickets` flags triage waiting over 4 hours.
