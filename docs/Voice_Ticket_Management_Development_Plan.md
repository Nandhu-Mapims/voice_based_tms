# Voice-Based Ticket Management System — Phase-by-Phase Development Plan

**Organization:** MAPIMS / Adhiparasakthi Hospitals  
**Version:** 1.0 · 03 December 2026  
**Target:** Employee support tickets for a 1000+ bed hospital and medical college  
**Starting point:** `Voice_Ticket_System_Starter.zip` (prototype source, not deployed)

> **Change, December 2026: there are no heads of department (HoDs) and no assigning.** A ticket goes to its department's queue. Every member of the department's staff (its own employees, plus those of the HR departments an admin ticks for it) sees it; any of them picks it up and resolves it, or hands it back. Transfers are accepted or declined by the receiving department's staff. A department can receive tickets only while it has at least one active staff member. Wherever this plan says HoD, backup HoD or delegate, read "the department's staff" (or "whoever picked the ticket up"). Migration `010-department-queues` applied the change to existing data.

## 1. Project outcome and scope

An employee signs in with an employee account, records a short Tamil or English issue, reviews the transcription, and submits it. The application identifies the responsible **service department from the issue**, assigns it to that department's current HoD, tracks the work, and informs the employee. Ambiguous issues enter an admin triage queue. The employee's own department identifies the requester; it does **not** decide the receiving department.

Examples:

| Issue spoken by employee | Responsible service department | Important distinction |
| --- | --- | --- |
| “Emergency lab printer is not working” | IT | “Emergency” and “lab” are the location, not the ticket owner. |
| “Nurse call button in ward 4 is faulty” | Biomedical / Maintenance, as approved in the category master | Final owner is an administrative mapping decision. |
| “Salary deduction is incorrect” | HR / Payroll | Private ticket; visibility must be restricted. |
| “Power is off and the computer is also down” | Admin triage if ambiguous | Do not silently choose one department. |

**Initial functional scope:** employee master, department and HoD master, category/routing master, account login, voice transcription, text fallback, ticket creation, routing, HoD work queue, admin triage, status updates, notifications, reports, audit history, and deployment. The first production launch can be limited to selected nonclinical service departments and expanded after measured routing accuracy.

**Separate application boundary:** this is an employee service desk. It does not replace the clinical Incident Reporting System, patient feedback, or HIS vendor tickets. A category may create a linked external/vendor reference later, but the workflow and access rules remain separate.

## 2. Decisions to close before production

These do not block coding of the core workflow. Record the selected values in project configuration and the deployment runbook.

| Decision | Proposed default | Owner / evidence needed |
| --- | --- | --- |
| Employee source | HR employee export, keyed by employee ID | HR data owner confirms file/API, update frequency, active/left status, phone availability. |
| Employee login | Existing identity/SSO if available; otherwise a controlled password activation process | IT confirms identity source and password-reset channel. Never distribute one common password. |
| Receiving departments | IT, Maintenance, Biomedical, Housekeeping, HR, Stores, etc., only after ownership sign-off | Each department HoD approves categories and backup HoD. |
| HoD alert channel | In-app and email first; WATI WhatsApp if approved and numbers are verified | IT/management confirms WATI template and recipient consent/process. |
| Routing model | Rules and synonyms first; optional AI suggestion when rules are uncertain | Service desk owner signs off confidence and triage policy. |
| Ticket sensitivity | General vs restricted (e.g., HR) | HR/management approves visibility and retention. |
| SLA | Configurable by category and priority | Each service department supplies realistic response/resolution targets and hours. |
| Hosting | New isolated Docker Compose stack; assign actual ports and domain after inventory | IT verifies server capacity, port availability, backups, and DNS. |

## 3. Proposed architecture

```mermaid
flowchart TD
    A["Employee web app"] --> B["React interface"]
    B --> C["Express API"]
    C --> D["MongoDB"]
    C --> E["Sarvam speech-to-text"]
    C --> F["Routing service"]
    F --> G["Department / HoD master"]
    C --> H["Notification worker"]
    H --> I["In-app / approved WATI channel"]
```

- **Frontend:** mobile-first React interface, microphone permission only when recording, keyboard/text path always available.
- **Backend:** Node.js/Express with separate modules for identity, masters, transcription, routing, tickets, notifications, reports, and audit.
- **Database:** MongoDB with unique identifiers and indexes. Store the final transcript and ticket metadata. Retain raw audio only if a written policy explicitly requires it.
- **Speech:** Sarvam Saaras speech-to-text. The application, not the speech API, owns ticket classification and HoD assignment.
- **Worker:** background queue for notification sending, delivery tracking, retries, and SLA reminders; user submission must succeed even if notification delivery is delayed.
- **Operations:** HTTPS reverse proxy, isolated application credentials, backups, health checks, structured logs, monitoring, and restore testing.

Sarvam's current synchronous REST speech-to-text path accepts clips up to **30 seconds**; a longer recording needs the Batch API or an explicit chunking design. The initial UI should cap a recording before the REST limit and show the remaining time. Supported formats include WebM; `saaras:v4` supports Tamil and English, and `language_code=unknown` can detect an unknown language. Prefer `ta-IN` or `en-IN` if the employee selects a known language. Verify these limits again during implementation. [Sarvam REST guide](https://docs.sarvam.ai/api/api-guides-tutorials/speech-to-text/rest-api) · [Language codes](https://docs.sarvam.ai/api/api-guides-tutorials/speech-to-text/how-to/specify-language-codes)

## 4. Roles and permissions

| Role | Create | View | Update | Master/admin actions |
| --- | --- | --- | --- | --- |
| Employee | Own tickets | Own tickets and public updates | Add information; confirm/reject resolution; reopen within policy | None |
| HoD | Own tickets | Tickets assigned to own service department; own tickets | Accept, pick up, assign to a staff member, comment, transfer request, resolve | View department reports; manage delegate only if approved |
| Department staff | Own tickets | Every ticket of their service department (staff = employees of the HR departments linked to it) | Work notes on any of them; pick up an unpicked ticket, then progress, request information and resolve it; hand it back | None |
| Triage admin | Own tickets | Triage queue and permitted tickets | Route, correct category/priority, return for information | Manage category mappings, not necessarily identity |
| System admin | Own tickets | Authorized administrative view | Correct exceptional workflow states with reason | Employee/department/HoD setup, integration settings, audit access |
| Management / auditor (later) | No | Aggregate reports or approved audit scope | No workflow edit | Read-only dashboard |

Enforce permissions in the API for every read and mutation, including attachments, exported reports, search, and notification detail. Avoid relying on hidden frontend buttons. Restricted HR tickets need explicit separation from general admin and other HoD views.

## 5. Ticket workflow and rules

```mermaid
flowchart TD
    A["Draft voice or text"] --> S["System suggests the department"]
    S --> Q{"Employee: is it correct?"}
    Q -->|Yes| B["Employee reviews and submits"]
    Q -->|No| P["Employee picks another department"] --> B
    Q -->|Not sure| B
    B --> C{"Department chosen and it has an owner?"}
    C -->|Yes| D["Assigned to HoD"]
    C -->|No| E["Admin triage"]
    E --> D
    D --> F["In progress"]
    F --> G["Resolved"]
    G --> H{"Employee confirms?"}
    H -->|Yes| I["Closed"]
    H -->|No| F
```

**Department choice (decided with the hospital, December 2026):** the employee confirms the suggested department or picks another before submitting, and the ticket goes straight to that department's HoD. "Not sure" leaves it to the routing rules and triage. The suggestion, the choice and whether the employee kept the suggestion are recorded; a ticket moved later counts as an override, and the HoD can still request a transfer.

**Additional controlled actions:** `INFO_REQUESTED` returns to the employee; `TRANSFER_REQUESTED` requires a reason and receiving department acceptance; `REOPENED` returns to the same HoD unless reassigned; `CANCELLED` needs requester/admin reason. These are recorded as events, not silent edits.

| Current state | Actor | Allowed next state/action | Required data |
| --- | --- | --- | --- |
| Draft | Employee | Submit | Description; optional location/photo; transcript reviewed |
| Triage | Triage admin | Assign / request information / reject as duplicate | Category, receiving department, HoD, reason |
| Assigned | Any department staff member, or the HoD | Pick up (becomes theirs, work starts) / HoD: start, assign to a staff member, transfer request | Who picked it up or was assigned |
| In progress | Whoever picked it up (or the HoD) | Update / request information / propose resolution / hand back to the department | Work note; resolution detail when resolving |
| Resolved | Employee | Confirm close / reopen | Confirmation or reason for reopening |
| Closed | Admin by exception | Reopen within defined window | Reason and audit record |

The ticket number must be unique and human-readable. Every status, owner, priority, assignment, message, and attachment change needs actor, timestamp, old/new value, and reason. A resolved ticket is not counted as closed until employee confirmation or an approved timeout policy is applied and clearly recorded.

## Phase 0 — Discovery, workflow sign-off, and baseline

**Goal:** avoid hardcoding incorrect departmental ownership or a login process that cannot work with the employee master.

**Work:**

1. Meet IT, HR, Maintenance, Biomedical, Housekeeping, Stores, and pilot HoDs; list actual issue types and current escalation routes.
2. Collect 100–200 anonymized examples in Tamil, English, and Tanglish; include overlapping terms and unclear requests.
3. Agree ticket fields, sensitive categories, service hours, response targets, reopen window, duplicate handling, and fallback owner.
4. Inventory existing employee export/API, employee ID uniqueness, department codes, duplicate/left employees, phone coverage, and HoD changes.
5. Review existing `Voice_Ticket_System_Starter.zip` against this plan; create a Git repository, issue board, environments, and definition of done.
6. Confirm hosting and notification decisions in the table above.

**Outputs:** signed category/department matrix, sample issue dataset, role matrix, data dictionary, UAT scenarios, initial backlog, and infrastructure decision record.

**Acceptance gate:** each pilot category has exactly one primary receiving department, an active HoD, a backup path, and an escalation owner. Unclear cases explicitly route to triage.

## Phase 1 — Repository, environments, and secure foundation

**Goal:** a reproducible development setup and a small secure API foundation.

**Work:**

1. Split `client`, `server`, and `worker` with shared configuration and documented environment variables; add linting/formatting and CI for build and tests.
2. Add development and staging Compose files; run MongoDB with named volumes and a separate database user; do not publish MongoDB directly to the internet.
3. Implement `/health/live` and `/health/ready` with separate dependency checks; structured request IDs and error logs with no passwords, tokens, audio, or patient details.
4. Set up HTTPS and reverse proxy for staging; restrictive CORS, upload limits, security headers, backend rate limits, and environment-specific secrets.
5. Design indexes: unique employee ID, department code, category code, ticket number; ticket indexes on requester, receiving department/HoD, status, created time, SLA deadline.
6. Add migration/seed scripts for baseline master records; avoid editing production collections manually.
7. Implement administrative bootstrap with a unique password and documented rotation; no shared generic password for employees.

**Outputs:** runnable dev/staging environments, CI build, schema migrations, secure config template, backup and restore instructions.

**Acceptance gate:** a clean checkout starts with documented commands; staging readiness and database connectivity work; no real secrets enter Git; an unauthorized API call is rejected.

**Starter gap:** the existing starter has a basic JWT login and models, but needs rate limiting, password reset/SSO, robust validation, CI, migration scripts, and full role checks before production.

## Phase 2 — Employee, department, HoD, and category masters

**Goal:** one reliable source for staff identity and receiving department ownership.

**Suggested fields:**

| Master | Required fields | Operational fields |
| --- | --- | --- |
| Employee | Employee ID, name, active status, home department | Designation, verified phone/email, employment type, last source sync, source record ID |
| Department | Unique code, name, active status, primary HoD | Backup HoD, admin owner, service hours, escalation contact |
| Category | Code, name, receiving department, active status | Subcategory, priority default, SLA, examples, Tamil/English/Tanglish synonyms, restricted flag |

**Work:**

1. Build an import preview with column mapping for HR Excel/CSV; show row counts, missing IDs, duplicate IDs, inactive staff, missing HoDs, and changed departments **before** committing.
2. Upsert on employee ID. Preserve local ticket history, account ID, and role overrides; never create a duplicate user when the employee's name changes.
3. Make imports idempotent, versioned, and auditable. Maintain import run ID, source checksum, inserted/updated/skipped/error counts, and downloadable error rows.
4. Set a clear policy for leavers: disable login, preserve past tickets, reassign unresolved HoD work to a backup or triage queue.
5. Provide admin screens for employee search, department mappings, category synonyms, HoD assignment, and a “missing owner” exception list.
6. Add active/backup HoD effective dates and test a change of HoD while tickets are open.
7. Reconcile employee mobile numbers from an approved source; an HR report with no numbers must not be treated as complete WATI contact data.

**Outputs:** import tool, validated pilot master, admin master screens, reconciliation report.

**Acceptance gate:** repeated import produces no duplicate employees; every pilot service department has a valid HoD; deactivated employees cannot log in; historical tickets remain readable to authorized users.

**Starter gap:** only manual admin endpoints exist; no bulk import, reconciliation, or master-management UI exists yet.

## Phase 3 — Employee login and ticket intake UI

**Goal:** an employee can create a clear ticket quickly on a mobile phone or desktop.

**Work:**

1. Implement approved identity flow: SSO if available, otherwise secure account activation, password reset, session expiry, and account lockout/rate limit.
2. Show employee ID/name/home department from master as read-only identity context. Allow location/unit, issue category suggestion, description, and optional image/document attachment.
3. Build short guided prompts: “What happened?”, “Where?”, “When?”, and “Is service completely stopped?”; keep only issue description mandatory initially.
4. Provide both **Record issue** and **Type issue**. Disable duplicate submits, show upload/transcription progress, and preserve draft text locally on recoverable errors.
5. Show transcription for edit before submission. Make it clear that the employee is responsible for checking names, room numbers, and technical terms.
6. Confirm submission with ticket number, assigned department or triage status, timestamp, and next expected update.
7. Add an accessible, Tamil-friendly mobile layout with readable labels, large controls, keyboard navigation, and clear error states.

**Outputs:** login, ticket form, ticket receipt, employee ticket list/detail screens.

**Acceptance gate:** a pilot employee completes a typed or voice ticket on mobile in under two minutes without help; an audio failure still allows text submission; duplicate taps do not create duplicate tickets.

## Phase 4 — Sarvam voice integration

**Goal:** reliable speech-to-text for hospital issue descriptions in Tamil, English, and mixed usage.

**Work:**

1. Keep the Sarvam key on the backend only. Accept a supported audio type, verify actual format/duration/size, and cap the browser recording below 30 seconds with a visible timer.
2. Call the current Sarvam STT endpoint from the backend, selecting `ta-IN` or `en-IN` if known, otherwise language auto-detection. Store detected language with the ticket after employee confirmation.
3. Test technical terms and local department names. Use supported keyterm prompting where it improves real samples; do not assume every Tamil or Tanglish word will be correct.
4. Handle no microphone permission, empty audio, network timeout, invalid key, rate limit, service outage, and transcription without meaningful words. Keep the text path available.
5. Prevent unbounded retries. Apply limited retries with backoff only for transient errors, and alert on quota/authentication failures.
6. Decide audio retention and vendor data handling with the organization. Default to transient processing with no stored raw recording; log only safe operational metadata.
7. For an approved longer-voice requirement, evaluate the Batch API separately; do not send over-30-second clips to the synchronous endpoint.

**Outputs:** hardened transcription endpoint, recording UI, vendor error mapping, real-language test set, cost/usage dashboard.

**Acceptance gate:** Tamil, English, and mixed examples are reviewed by staff; transcription is editable; no raw audio is inadvertently logged or retained; the application remains usable when Sarvam is unavailable.

**Starter gap:** the current prototype sends WebM audio but does not enforce the 30-second limit or production retry/monitoring policy.

## Phase 5 — Classification and department routing

**Goal:** assign the correct **receiving department and HoD**, with a safe route for uncertainty.

**Routing order:**

1. Normalize transcript: trim, retain original, normalize common spelling/transliteration variants, and extract issue and location separately.
2. Match an approved category using keywords and synonyms; reject exact-score ties and inactive/missing department mappings.
3. If rule match is uncertain, an optional AI classifier may return structured `{category_code, department_code, confidence, rationale}` from an allowed list. Treat it as a suggestion, not an authority.
4. Validate the suggested code against active masters, sensitive-category policy, and confidence threshold; never accept a model-generated department name that is absent from the master.
5. Auto-assign only when a single owner is sufficiently supported and an active HoD exists. Otherwise send to triage with candidate suggestions and the reason for uncertainty.
6. Log rule/model version, candidates, final assignment, overrides, and the human correction to improve the dataset.

**Examples that must be tested:** “printer in lab” → IT; “lab report not printing” → distinguish HIS/LIS vs hardware using context or triage; “AC in ICU not cooling” → Maintenance; two simultaneous problems → triage or split-ticket suggestion; urgent patient-care impact → prioritize/escalate without guessing owner.

**Metrics:** percentage auto-routed, accuracy of auto-routed tickets, wrong-owner rate, triage volume, time to first assignment, and rate of human overrides. Set release thresholds with the pilot owners after labeling the sample dataset; do not invent a universal confidence number.

**Outputs:** versioned routing rules, synonym editor, optional classifier adapter, test corpus, override feedback loop.

**Acceptance gate:** no ticket disappears when classification fails; the receiving HoD matches the approved master; pilot owners review a sample of auto-assigned and triaged tickets before enabling automatic routing broadly.

**Starter gap:** the prototype uses simple substring keywords. It needs phrase boundaries, multilingual normalization, scoring, category priority, explainability, and evaluation against real hospital examples.

## Phase 6 — HoD work queue and collaboration

**Goal:** receiving departments can actually complete work and leave a clear history.

**Work:**

1. Build HoD dashboard: new, overdue, in progress, waiting for employee, resolved, and assigned-to-team filters.
2. Permit acknowledgment, assignment to eligible department staff, work notes, attachments, requested information, transfers, resolution summary, and reopen handling.
3. Separate public employee updates from private department notes. Mark both explicitly in the UI and enforce visibility on the API.
4. Prevent cross-department access. A transfer records from/to owner and reason; the receiving HoD accepts or admin resolves a dispute.
5. Add priority and SLA clocks, configurable business hours, due date recalculation on permitted transitions, and escalation to backup HoD/admin.
6. Show employee timeline and confirmation/reopen controls. Define policy for silent employees and automated closure with visible notice if management approves it.

**Outputs:** HoD queue, assignment workflow, ticket detail timeline, transfer and escalation path.

**Acceptance gate:** each pilot scenario reaches closure; no unauthorized HoD can read another department's restricted tickets; all work is traceable to a person and time.

## Phase 7 — Notifications and WATI integration

**Goal:** timely updates without making ticket creation depend on a messaging provider.

**Events:** new HoD assignment, employee submission receipt, reassignment, information request, work started (optional), resolution, reopen, SLA warning, and overdue escalation.

**Work:**

1. Implement an outbox/queue record in the same ticket transaction or a reliable equivalent; a worker sends notifications asynchronously and retries transient failures with backoff.
2. Launch in-app alerts first. Add approved WATI utility templates only when employee/HoD numbers and template purpose are verified.
3. Use the configured WATI account endpoint and approved template name/parameters; store provider message ID, accepted status, final webhook delivery/failure status, and retry count.
4. Validate webhook authenticity, deduplicate callbacks, and map late/out-of-order delivery events. “Accepted by API” is not “delivered to WhatsApp.”
5. Never put sensitive HR details or patient identifiers into WhatsApp notifications; use the ticket number, generic summary where permitted, and authenticated link.
6. Provide notification preference/contact health and an admin failed-delivery view; define fallback when a number is missing or WATI is down.

**Outputs:** notification worker, approved message templates, webhook handler, delivery dashboard, reconciliation job.

**Acceptance gate:** duplicate webhook events do not duplicate ticket actions; failed delivery is visible; a WATI outage does not block ticket submission or HoD access in the application.

WATI's current documentation distinguishes API acceptance from final delivered/read status and recommends using webhooks to track actual outcome. Confirm the endpoint/version for the hospital's WATI tenant at implementation. [WATI template send reference](https://docs.wati.io/reference/messagetemplate_sendtemplatemessages) · [Payload guide](https://docs.wati.io/reference/template-message-payload-guide)

## Phase 8 — Reports, administration, and data quality

**Goal:** management can see workload and service quality without exposing sensitive details.

**Work:**

1. Build filters for date, location, receiving department, category, priority, status, HoD, SLA, and source (voice/text).
2. Report tickets opened/closed, backlog age, median first response, median resolution, SLA misses, reopen rate, transfer rate, routing overrides, and top issue categories.
3. Show master-data exceptions: inactive HoD, orphaned category, missing employee ID/phone, duplicate HR source row, and stale imports.
4. Provide CSV/XLSX exports with role and sensitivity rules, export limits, audit event, and no raw password/audio data.
5. Add settings pages for category aliases, SLA, escalation contacts, template mapping, and retention values; save every configuration version and editor.

**Outputs:** dashboards, export, master-data health screen, audit report.

**Acceptance gate:** report counts reconcile to ticket queries; restricted categories do not leak through charts, exports, or search.

## Phase 9 — Security, privacy, reliability, and backup

**Goal:** production readiness for staff data and operational support information.

**Checklist:**

- API authorization on every endpoint and object; role changes invalidate or appropriately refresh sessions.
- Unique passwords or SSO, short session lifetime, secure reset, login throttling, and admin MFA if supported.
- Input validation, safe file types, malware scanning/size limits if attachments are enabled, output encoding, and CSRF design if moving to cookies.
- Secrets only in a secret manager/protected environment; rotation procedure for MongoDB, Sarvam, WATI, and signing keys.
- Encryption in transit; backup encryption and controlled access; documented retention/deletion for tickets, attachments, audit, and transient recordings.
- Health checks, resource limits, queue depth alert, vendor quota alerts, database backup schedule, and tested restore into an isolated environment.
- No patient name, UHID, medical record, or clinical image in normal helpdesk fields unless an approved protected workflow is built.
- Load test with realistic simultaneous ticket submissions and transcription calls; verify no queue or MongoDB resource spike on the shared VPS.

**Outputs:** threat review, access test report, backup/restore evidence, runbook, deployment checklist.

**Acceptance gate:** critical access and data-leak tests pass; restore test succeeds; vendor outages degrade to text and in-app work; operations can identify and resolve a stuck queue.

## Phase 10 — Testing, UAT, and pilot

**Test layers:**

| Layer | Minimum scenarios |
| --- | --- |
| Unit | Routing ties, Tamil aliases, inactive HoD, role/status transitions, SLA clock, notification idempotency |
| API integration | Employee login, ticket ownership, HoD scope, admin triage, malformed input, duplicate submission, audit events |
| Browser | Mobile microphone permission, stop before 30 seconds, edit transcript, text fallback, slow connection, refresh and session expiry |
| Security | IDOR/cross-department ticket access, restricted HR data, export leakage, upload abuse, brute-force controls |
| Vendor integration | Sarvam invalid key/timeout/429/5xx; WATI accepted/delivered/failed/duplicate webhook |
| Data migration | Repeat import, employee transfer, leaver, missing phone, duplicate employee ID, HoD replacement |
| Load/recovery | Concurrent tickets, queue backlog, MongoDB restart, worker restart, backup restore |

**Pilot:** begin with IT and one or two other approved service departments, plus 30–50 employees across clinical and nonclinical units. Run for approximately 2–3 weeks. Review misroutes daily, update category mappings through versioned changes, and collect employee/HoD feedback. Expand only after accuracy, response time, and support staffing meet agreed gates.

**Outputs:** UAT sign-off by pilot HoDs/HR/IT, defect list, routing evaluation report, go-live decision.

**Acceptance gate:** all critical scenarios pass; pilot tickets have no unowned cases; open issues have an explicit owner and due date.

## Phase 11 — Production launch and handover

**Work:**

1. Back up and snapshot the chosen deployment environment; run final migrations and master import in a maintenance window.
2. Verify domain, HTTPS, reverse proxy, resource capacity, secrets, database backup, worker, webhook, and notification templates.
3. Enable feature flags for voice and auto-routing in stages; start with triage-only if routing quality is not yet signed off.
4. Train employees (record/review/submit/track), HoDs (acknowledge/delegate/resolve), and admin (masters/triage/reporting).
5. Publish a short internal user guide and escalation contact. Monitor daily during hypercare, then transfer to regular support with ownership and on-call instructions.
6. Define rollback: disable voice, auto-routing, or WATI independently; keep text ticket intake operational; revert deployment using tagged image and database-safe migration plan.

**Outputs:** production deployment, handover document, training, monitoring dashboard, 2-week hypercare log.

**Acceptance gate:** pilot tickets can be created, assigned, updated, and closed in production; backups and alerts are verified; management signs off expansion.

## 6. Proposed build order and estimate

Estimates are planning ranges for a small team with one full-stack developer, part-time QA/product owner, and IT/HR/HoD input. They assume the employee source and infrastructure access are provided promptly. Some phases overlap; do not sum the calendar ranges as if each starts after the last.

| Window | Primary phases | Concrete milestone |
| --- | --- | --- |
| Week 1 | Phase 0–1 | Scope and owner matrix signed; development/staging environment working |
| Weeks 2–3 | Phase 2–3 | Employee master and basic typed tickets, admin triage, employee tracking |
| Weeks 3–4 | Phase 4–5 | Voice input and measured department routing with human fallback |
| Weeks 4–5 | Phase 6–7 | HoD workflow, notifications, audit, and SLA foundation |
| Weeks 5–6 | Phase 8–9 | Reports, security, backup/restore, operational runbook |
| Weeks 6–8 | Phase 10–11 | UAT, pilot fixes, controlled production launch |

**Time risk:** HR data reconciliation, HoD ownership sign-off, identity integration, and WATI template approval can extend the schedule. A typed-ticket pilot can launch before WATI or advanced AI classification; voice and auto-routing should each have independent release gates.

## 7. Immediate development backlog from the existing starter

1. Put the starter source in an approved Git repository; pin dependencies, add CI, staging configuration, and issue tracking.
2. Fix the prototype's 30-second recording limit and validate audio before Sarvam upload.
3. Add employee-master Excel/CSV import preview and reconciliation; confirm source columns with HR first.
4. Build the master-management UI and maintain active/backup HoD mapping.
5. Expand status model and event history to include information request, transfer, reopen, and assignee workflow.
6. Add API-wide validation, login rate limiting, secure account activation/reset, restricted ticket rules, and access tests.
7. Replace substring-only routing with approved categories, multilingual aliases, test samples, and triage reason.
8. Add notification outbox and in-app alerts; integrate WATI after contact and template confirmation.
9. Add reports, backup/restore test, pilot UAT, and launch controls.

**First coding sprint definition of done:** an HR test file imports idempotently; an active employee can create a typed ticket; an admin can triage it; a mapped HoD can take and resolve it; an employee can close it; every transition is audited; permission tests pass. This gives a stable operational baseline before broadening AI and voice features.

## 8. External documentation to recheck during implementation

- [Sarvam REST speech-to-text and limits](https://docs.sarvam.ai/api/api-guides-tutorials/speech-to-text/rest-api)
- [Sarvam language codes and auto-detection](https://docs.sarvam.ai/api/api-guides-tutorials/speech-to-text/how-to/specify-language-codes)
- [WATI template send API](https://docs.wati.io/reference/messagetemplate_sendtemplatemessages)
- [WATI template payload and delivery guidance](https://docs.wati.io/reference/template-message-payload-guide)

The deployment engineer should check the currently applicable vendor docs and tenant settings before coding integration details; the application design should not depend on an unverified API version.
