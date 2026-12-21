# Pilot plan and daily review

For the pilot lead, the admin team and the pilot departments' staff. The pilot proves that tickets reach the right department and are owned and worked, before more departments join. It follows plan Phase 10.

## Scope

| Item            | Plan                                                                               | Agreed |
| --------------- | ---------------------------------------------------------------------------------- | ------ |
| Departments     | IT plus one or two other service departments                                       |        |
| Employees       | 30–50, across clinical and non-clinical units (wards, OPD, lab, pharmacy, offices) |        |
| Length          | 2–3 weeks                                                                          |        |
| Dates           |                                                                                    |        |
| Pilot lead      | Runs the daily review; owns the defect log                                         |        |
| Triage admin(s) | Route triage tickets during working hours, at least twice a day                    |        |
| IT support      | First line for sign-in, phone and browser problems                                 |        |

## Before day 1 (entry criteria)

- [ ] UAT signed off with no critical failure open ([uat.md](uat.md)).
- [ ] [Deployment checklist](deployment-checklist.md) complete for production, including backups and the `ops-status` cron.
- [ ] Each pilot department has active staff (its own employees, or the HR departments ticked for it on the Departments page). Its categories and keywords have been reviewed with its staff. **Exceptions** shows nothing for them.
- [ ] Pilot employees are imported, know the default password and have signed in once (and chosen their own password) with IT present.
- [ ] Routing mode is **SUGGEST**: every ticket waits in triage with the rules' suggestion, and an admin confirms it. This builds the corpus of real examples. Switching to **AUTO** is a decision for the end of week 1 (below).
- [ ] The release thresholds in the last section are agreed with the pilot owners and written in.

## Daily review (15 minutes, same time each day)

1. **Pilot report.** On the server:

   ```sh
   dc run --rm --no-deps -e PILOT_FROM=<first pilot day> server node src/pilot-report.js > pilot-$(date +%F).md
   ```

   It lists figures and ticket numbers only, never issue text or names. The exit code is 2 when the gate fails.

2. **Unowned cases (gate).** The report's first section, and **Exceptions → Tickets nobody is working on**, must be empty. For each ticket listed, route it, ask the department to pick it up, or fix the department's staff set-up today. A triage ticket counts once it has waited more than 4 hours.
3. **Misroutes.** For each ticket in the misroute table, open it and decide:
   - **A rule problem** (a missing keyword, a word that belongs to another department, a Tamil spelling): change the category keywords or routing settings in the admin pages, **with a reason**. Every change publishes a new routing version; the report lists versions by day. Before saving, score the draft against the **Test corpus** on the Routing page to see what the change does to past examples.
   - **A one-off** (the employee described two things, or the wrong words): no rule change. Note it in the log.
4. **Review sample.** In the Routing page's **Review sample**, mark a few of yesterday's automatic or suggested decisions correct or wrong. These feed the accuracy figures.
5. **Feedback.** Read every rating of 1 or 2 and every comment. The department follows up with the employee where needed.
6. **Defects.** New problems go into the [defect log](defect-log.md) with an owner and a due date. Check the due dates of open ones.
7. **Health.** **Settings → System status** says "All queues are moving". Look at voice failures on the **Voice** page.

Keep a line per day:

| Date | Opened | Triage waiting > 4 h | Unowned | Misroutes (rule / one-off) | Rule versions | Ratings ≤ 2 | New defects | Actions and owners |
| ---- | ------ | -------------------- | ------- | -------------------------- | ------------- | ----------- | ----------- | ------------------ |
|      |        |                      |         |                            |               |             |             |                    |

## Weekly

- Run the pilot report for the whole pilot so far, and share it with the pilot departments.
- **Switch to AUTO** (end of week 1 or later) only when the triage admins agreed with the rules' suggestion on at least the agreed share of tickets (Routing page, **Metrics**: "Triage agreed with the suggestion"), and scoring the **Test corpus** shows few wrong automatic assignments. Unclear tickets still go to triage in AUTO mode.
- Run the staff speech test set (`speech-eval`, see `server/speech-samples/README.md`) if new recordings were collected, to judge Tamil recognition.
- 10-minute check-in with each pilot department: workload, alerts, anything confusing.

## Feedback

- **In the app:** when employees confirm a fix, they can rate it from 1 to 5 and add a comment. The department sees it on the ticket. The pilot report shows the average and the comments, except on restricted tickets and comments that look like they contain patient details.
- **End of week 1 and end of pilot:** a short survey, on paper or a form, for employees and department staff.

  Employees:
  1. Did you use voice, typing, or both? Why?
  2. Did the text match what you said? (Tamil / English / mixed)
  3. Was anything on the screen hard to understand?
  4. Did you know what was happening with your issue?
  5. Would you rather use this or phone/paper? Why?

  Department staff:
  1. Did tickets reach you that belonged elsewhere? How many?
  2. Were tickets described well enough to act on?
  3. Were the alerts useful, too many, or too few?
  4. Are the SLA targets realistic for your department?
  5. What would stop you using this every day?

## Exit and expansion (gates)

Expansion to more departments, and the go-live decision ([go-live-decision.md](go-live-decision.md)), need:

| Gate                                                | Threshold (agree before the pilot) | Result |
| --------------------------------------------------- | ---------------------------------- | ------ |
| Unowned cases at the end of the pilot               | 0 (plan gate)                      |        |
| Critical defects open                               | 0                                  |        |
| Open issues with an owner and a due date            | all (plan gate)                    |        |
| Routing accuracy (reviewed and overridden, AUTO)    |                                    |        |
| Suggestion agreement (SUGGEST)                      |                                    |        |
| Median first response time                          |                                    |        |
| SLA met                                             |                                    |        |
| Voice transcription success rate                    |                                    |        |
| Average employee rating                             |                                    |        |
| Support staffing confirmed for the next departments | yes / no                           |        |

There is deliberately no universal confidence threshold in the routing engine (plan rule). The thresholds above are business decisions for the pilot owners.
