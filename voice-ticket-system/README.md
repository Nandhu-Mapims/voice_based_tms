# MAPIMS Voice-Based Ticket Management System

Employee service desk: an employee records or types an issue, reviews the transcript, and submits it. The ticket is routed to the responsible department's HoD, or to admin triage when the owner is unclear. The full plan is in `../Voice_Ticket_Management_Development_Plan.md`.

## Flow

Employee records or types issue → Sarvam transcription → employee reviews text → category keyword routing → department HoD, or admin triage if ambiguous → HoD updates ticket → employee closes.

## Layout

An npm workspace with one lockfile:

| Folder    | What it is                                                                            |
| --------- | ------------------------------------------------------------------------------------- |
| `server/` | Express API, migrations, seed files, admin scripts                                    |
| `client/` | React app (Vite)                                                                      |
| `worker/` | Background process; notifications and SLA reminders arrive in Phase 7                 |
| `shared/` | Configuration loading/validation and the structured logger, used by server and worker |
| `deploy/` | Caddy reverse-proxy config and the MongoDB first-start script                         |

## Local development

Requires Node 22+ and Docker (for MongoDB).

```sh
npm install                       # once, at this folder; installs every workspace

cp .env.example .env              # set MONGO_ROOT_PASSWORD and MONGO_APP_PASSWORD
docker compose up -d              # MongoDB on 127.0.0.1:27017, with a limited app user

cp server/.env.example server/.env
# In server/.env set:
#   MONGO_URI=mongodb://vts_app:<MONGO_APP_PASSWORD>@localhost:27017/voice_tickets
#   JWT_SECRET=<32+ random characters>
#   SARVAM_API_KEY=<key>          (optional; text tickets work without it)

npm run migrate -w server         # create indexes
npm run seed -w server -- seeds/example.json   # optional example departments/categories
```

Create the first admin once. In PowerShell:

```powershell
$env:BOOTSTRAP_ADMIN_ID = "ADMIN001"; $env:BOOTSTRAP_ADMIN_PASSWORD = "<unique 12+ characters>"
npm run bootstrap-admin -w server
Remove-Item Env:BOOTSTRAP_ADMIN_ID, Env:BOOTSTRAP_ADMIN_PASSWORD
```

Then run the API and client in two terminals:

```sh
npm run dev:server                # http://localhost:2005
npm run dev:client                # http://localhost:5173 (proxies /api to the server)
```

Master data (departments, HoDs, categories) is set up through the admin API for now. The UI only exposes triage. Supply `Authorization: Bearer <admin token>` on each request:

- `POST /api/departments` with `{ "name": "IT", "code": "IT" }`
- `POST /api/employees` with `{ "employeeId": "12345", "name": "Example HoD", "role": "HOD", "password": "unique-temporary-password" }`
- `PATCH /api/departments/:id` with `{ "hod": "<employee _id>", "active": true }`
- `POST /api/categories` with `{ "code": "IT-EQUIPMENT", "name": "IT equipment", "keywords": ["printer", "computer"], "department": "<department _id>" }`

## Checks

```sh
npm run check                     # lint, format check, tests, client build (what CI runs)
npm run lint
npm run format                    # rewrite files with Prettier
npm test                          # all workspaces
npm test -w server
node --test test/app.test.js      # one file (run inside server/)
node --test --test-name-pattern="rate limited" test/app.test.js
```

Database tests in `server/test/database.integration.test.js` are skipped unless `TEST_MONGO_URI` points at a MongoDB account that can create and drop databases (CI uses a throwaway service). With the dev container you can use the root account: `mongodb://vts_root:<MONGO_ROOT_PASSWORD>@localhost:27017/?authSource=admin`.

## Configuration

Every variable is documented in `server/.env.example` (API and scripts), `worker/.env.example`, `client/.env.example`, and `.env.example` (Docker Compose). The API refuses to start with a missing or example `JWT_SECRET` and reports every invalid setting at once.

## Database changes

- Indexes and data changes go in `server/migrations/NNN-description.js`. Each exports `description` and `async up(db)`.
- Run them with `npm run migrate -w server`, and see what has run with `npm run migrate:status -w server`.
- Migrations only run forward and must be safe to run twice. Never edit one that has already run; add a new one.
- Development builds indexes from the Mongoose models automatically. Production uses the migrations only, so keep `server/src/models.js` and the migrations in step.

## Staging

`compose.staging.yaml` runs MongoDB, a one-off migration job, the API and Caddy, which provides HTTPS and serves the client. See [docs/operations.md](docs/operations.md) for deployment, backup/restore and secret rotation.

## Milestone boundaries

- Routing is deterministic keyword matching. Ambiguous and unmatched requests reach the admin triage queue.
- There are no WhatsApp notifications and no HR Excel importer until the master source and notification channel are confirmed.
- Accounts are created by an admin with unique passwords. There is no public self-registration.
- Voice audio is passed to Sarvam for transcription and is not stored. Staff can edit the transcript before submitting. Avoid patient identifiers in tickets.
- Not yet done: password reset or SSO, audit and report pages, attachments, the notification worker, the 30-second recording cap, and testing with real Tamil/English examples.
