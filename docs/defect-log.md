# Defect log

One list for everything found in UAT and the pilot. The plan's gate is that **every open issue has an explicit owner and a due date**, and no Critical defect is open at go-live. Review the list in the daily pilot meeting ([pilot.md](pilot.md)).

## Severity

| Severity | Meaning                                                                                                                                          | Expected fix                                           |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------ |
| Critical | A ticket is lost or nobody owns it; someone sees data they must not see (another department, HR, patient details); nobody can sign in or submit. | Before go-live; in the pilot, the same day.            |
| High     | A main step fails, but there is a workaround (for example voice fails, typing works); wrong routing that repeats; alerts not arriving.           | Before go-live, or an accepted workaround with a date. |
| Medium   | Wrong or confusing text, a slow screen, a report figure that needs explaining.                                                                   | Agreed date.                                           |
| Low      | Cosmetic issues and wishes.                                                                                                                      | Backlog.                                               |

## How to log

- Give the scenario ID (from [uat.md](uat.md)) or describe the steps, and the ticket number if there is one. **Never paste patient details or screenshots that show them.**
- Owner is a named person, not a team. Due date is a date, not "soon".
- Status: Open → In progress → Fixed (version) → Verified (by whom) → Closed. Or: Accepted (a workaround, with who accepted it).
- A routing mistake on its own is not a defect. It goes to the daily misroute review. Log it here only when the rules cannot be fixed by a keyword or category change.

## Log

| ID    | Date found | Found by | Scenario / ticket | What happened | Severity | Owner | Due date | Status | Fixed in / verified by |
| ----- | ---------- | -------- | ----------------- | ------------- | -------- | ----- | -------- | ------ | ---------------------- |
| D-001 |            |          |                   |               |          |       |          |        |                        |
| D-002 |            |          |                   |               |          |       |          |        |                        |
| D-003 |            |          |                   |               |          |       |          |        |                        |

## Known limitations carried into the pilot

These are recorded in CLAUDE.md and [security.md](security.md). Each needs an owner and a decision date before go-live:

| Limitation                                                                                     | Owner | Decision by |
| ---------------------------------------------------------------------------------------------- | ----- | ----------- |
| Tamil recognition quality and `codemix` unproven until the staff test set is run and reviewed. |       |             |
| Sarvam's audio retention not confirmed by the vendor.                                          |       |             |
| SLA targets and working hours are placeholders; no public holidays in the clock.               |       |             |
| Retention periods for tickets, attachments and audit records not decided.                      |       |             |
| WATI templates, numbers and webhook not set up in the hospital's account.                      |       |             |
| Password resets only by admin-issued codes (no SSO or self-service yet).                       |       |             |
| Rate limits, the voice pause and the WhatsApp pause work only with one server and one worker.  |       |             |
| Triage tickets alert nobody in the app: the admin team must watch the triage queue.            |       |             |
