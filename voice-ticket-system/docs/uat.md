# User acceptance test (UAT)

For the pilot HoDs, HR, IT and the admin team. Each person runs the scenarios for their role on the **staging** system, marks each one Pass or Fail, and signs the sheet at the end. A failed scenario goes into the [defect log](defect-log.md) with an owner and a due date.

Scenarios marked **C** are critical. The plan's acceptance gate is that **every critical scenario passes**. A non-critical failure can be accepted with a recorded workaround.

## Before you start

- Use staging, never production. The admin team gives each tester an account, activated with a one-time code, and a phone with the browser they normally use.
- Do not type real patient details. Use made-up text such as "printer in ward 3 not printing".
- Write the ticket number in the Notes column for every ticket you create, so the admin team can clean up afterwards.
- If something is unclear or slow, write it down even when the scenario passes.

## Employees (ward and office staff)

| ID  | C   | Scenario                                                                                                                                                                     | Expected                                                                                                                    | Pass / Fail | Notes |
| --- | --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- | ----------- | ----- |
| E1  | C   | Activate the account with the code from the admin, choose a password, sign in.                                                                                               | The "Report an issue" screen opens with your name and employee ID.                                                          |             |       |
| E2  | C   | Choose Tamil, press **Record issue**, describe a fault in Tamil, press **Stop**.                                                                                             | The text appears in the box within a few seconds. You can correct it.                                                       |             |       |
| E3  | C   | Do the same in English, and once in "Tamil with English words".                                                                                                              | The text is close to what you said. Note any words it gets wrong.                                                           |             |       |
| E4  | C   | Correct a word in the text, add the location, press **Submit issue**.                                                                                                        | A receipt with the ticket number and the department it went to (or "under review").                                         |             |       |
| E5  | C   | Refuse the microphone when the phone asks (or switch it off in the browser settings) and type the issue instead.                                                             | A message says the microphone was refused. Typing and submitting still work.                                                |             |       |
| E6  |     | Keep talking past 28 seconds.                                                                                                                                                | Recording stops by itself at 28 seconds and the text appears.                                                               |             |       |
| E7  |     | Type "UHID 12345678" in the issue.                                                                                                                                           | A warning asks you not to include patient details. You can still submit.                                                    |             |       |
| E8  |     | Attach a photo of the fault.                                                                                                                                                 | The photo is listed on the ticket.                                                                                          |             |       |
| E9  | C   | Turn on flight mode, press **Submit issue**, turn flight mode off, press **Submit issue** again.                                                                             | First a "could not reach the server" message, with your text kept. Then one receipt, and only one ticket in **My tickets**. |             |       |
| E10 |     | Type an issue, close the browser, open it again and sign in.                                                                                                                 | The unsent text is still there.                                                                                             |             |       |
| E11 | C   | Open **My tickets** and the ticket. When the department asks a question, answer it.                                                                                          | You see the status and the department's replies, never their internal notes.                                                |             |       |
| E12 | C   | When the ticket says "Resolved – please confirm", choose a rating and press **Yes, it is fixed – close ticket**. On another ticket, choose **Not fixed? Reopen the ticket**. | The first ticket is Closed. The second goes back to the department with your reason.                                        |             |       |
| E13 |     | (If WhatsApp is on) Confirm your mobile number on the Account page. Submit an issue.                                                                                         | A WhatsApp receipt arrives with the ticket number and a link, never the issue text.                                         |             |       |
| E14 |     | Switch the language to Tamil and go through the screens.                                                                                                                     | Tamil text is correct and natural. Note every phrase to change.                                                             |             |       |

## Heads of department and their staff

| ID  | C   | Scenario                                                                                                            | Expected                                                                                          | Pass / Fail | Notes |
| --- | --- | ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------- | ----------- | ----- |
| H1  | C   | Open **Queue** after an employee reports an issue for your department.                                              | The ticket is there, with priority and due times. Tickets of other departments are not.           |             |       |
| H2  | C   | Press **Acknowledge and start work**, send a reply, then resolve with a summary.                                    | The employee sees the reply and the resolution. The status is "Resolved – awaiting confirmation". |             |       |
| H3  | C   | Ask the employee a question.                                                                                        | The status is "Waiting for employee" and the resolution clock pauses until they answer.           |             |       |
| H4  |     | Delegate a ticket to a member of your staff.                                                                        | The staff member sees it in their queue and can work on it.                                       |             |       |
| H5  | C   | Request a transfer of a ticket that belongs elsewhere. The receiving HoD accepts one transfer and declines another. | An accepted ticket moves with its history. A declined one stays with you, with the reason.        |             |       |
| H6  |     | Add an internal note.                                                                                               | The employee does not see it.                                                                     |             |       |
| H7  |     | Leave a test ticket untouched past its response target (the admin team can set a short target on staging).          | A warning alert, then an escalation to the backup HoD.                                            |             |       |
| H8  |     | Open **Reports** for your department and export the list.                                                           | Only your department's tickets. The export has no issue text, names or phone numbers.             |             |       |
| H9  | C   | (HR) An employee reports a salary problem.                                                                          | Only HR sees the text. Other HoDs cannot open it, and admins see "restricted" without the text.   |             |       |

## Admin team (IT)

| ID  | C   | Scenario                                                                                  | Expected                                                                                                        | Pass / Fail | Notes |
| --- | --- | ----------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- | ----------- | ----- |
| A1  | C   | Sign in as an admin.                                                                      | After the password, the six-digit code from the authenticator app is required.                                  |             |       |
| A2  | C   | Open a ticket in triage, read the suggestion and the reason, and send it to a department. | It goes to that department's HoD. The routing history shows who decided and why.                                |             |       |
| A3  | C   | Move an automatically assigned ticket to another department, with a reason.               | It moves. It is counted as an override in Routing metrics and listed as a misroute in the pilot report.         |             |       |
| A4  | C   | **Exceptions** page.                                                                      | No service department without a HoD. "Tickets nobody is working on" is empty or explained.                      |             |       |
| A5  |     | HR import: upload the HR file, read the preview, commit. Re-import the same file.         | The preview lists problem rows before anything is written. Nothing is duplicated the second time.               |             |       |
| A6  | C   | Replace a HoD with an open ticket in the department. Deactivate a leaver.                 | The open ticket moves to the new HoD. The leaver can no longer sign in, and their history stays.                |             |       |
| A7  |     | Change a routing keyword with a reason.                                                   | A new routing version is published, and the change is in the settings history.                                  |             |       |
| A8  |     | Print activation codes for a department.                                                  | One code per employee without a password.                                                                       |             |       |
| A9  |     | **Voice**, **Notifications** and **Settings → System status** pages.                      | Usage and cost figures are plausible. "All queues are moving". The worker was last seen less than a minute ago. |             |       |
| A10 |     | **Audit** report for the test period.                                                     | Every change made during UAT is listed with who, when and why.                                                  |             |       |

## Operations (server owner)

| ID  | C   | Scenario                                                                                                        | Expected                                                                                      | Pass / Fail | Notes |
| --- | --- | --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- | ----------- | ----- |
| O1  | C   | Run the backup, then the restore test ([operations.md](operations.md)).                                         | `backup ok`, then a restore report where every collection count matches.                      |             |       |
| O2  | C   | Restart MongoDB, then the worker, while a tester submits issues (`dc restart mongo`, then `dc restart worker`). | Submissions resume within a minute without duplicates. Alerts catch up. `ops-status` exits 0. |             |       |
| O3  |     | Remove patient details from a test ticket with `redact-ticket`.                                                 | The text and files are gone. The ticket records that a redaction happened and why.            |             |       |
| O4  |     | Run `ops-status` from cron and stop the worker for 5 minutes.                                                   | Exit code 2 and an alert to the named person.                                                 |             |       |

## Sign-off

UAT is accepted when every critical scenario has passed, and every open defect has an owner and a due date in the [defect log](defect-log.md).

| Role                            | Name | Scenarios run | Critical failures open | Decision (Accept / Accept with conditions / Reject) | Conditions | Date | Signature |
| ------------------------------- | ---- | ------------- | ---------------------- | --------------------------------------------------- | ---------- | ---- | --------- |
| Pilot HoD, IT                   |      |               |                        |                                                     |            |      |           |
| Pilot HoD, ______________       |      |               |                        |                                                     |            |      |           |
| Pilot HoD, ______________       |      |               |                        |                                                     |            |      |           |
| HR                              |      |               |                        |                                                     |            |      |           |
| Admin team lead                 |      |               |                        |                                                     |            |      |           |
| Employee representative (wards) |      |               |                        |                                                     |            |      |           |
