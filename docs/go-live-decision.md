# Go-live decision

Fill in at the end of the pilot, in a meeting of the pilot lead, the pilot departments' staff, HR, IT and the sponsor. Keep the completed page with the change record. The outcome is one of **Go**, **Go with conditions** or **No-go**.

| Item         | Value                         |
| ------------ | ----------------------------- |
| Meeting date |                               |
| Present      |                               |
| Pilot period |                               |
| Release      | Commit `________` (CI passed) |

## Evidence

| Document                                                                             | Location / date |
| ------------------------------------------------------------------------------------ | --------------- |
| UAT sign-off ([uat.md](uat.md))                                                      |                 |
| Defect log ([defect-log.md](defect-log.md))                                          |                 |
| Final pilot report (`pilot-report`, whole pilot period)                              |                 |
| Routing evaluation: Routing page Metrics, Test corpus score, exported corpus         |                 |
| Automated test evidence ([phase10-evidence.md](phase10-evidence.md))                 |                 |
| Security and operations evidence ([phase9-evidence.md](phase9-evidence.md))          |                 |
| Production deployment checklist ([deployment-checklist.md](deployment-checklist.md)) |                 |
| Pilot survey results                                                                 |                 |

## Gates

| #   | Gate                                                                                                    | Required  | Result | Met? |
| --- | ------------------------------------------------------------------------------------------------------- | --------- | ------ | ---- |
| 1   | All critical UAT scenarios pass                                                                         | all       |        |      |
| 2   | Pilot tickets have no unowned cases (pilot report gate)                                                 | 0         |        |      |
| 3   | Every open issue has an owner and a due date                                                            | all       |        |      |
| 4   | No Critical defect open                                                                                 | 0         |        |      |
| 5   | Routing accuracy, response time and support staffing meet the thresholds agreed in [pilot.md](pilot.md) | as agreed |        |      |
| 6   | Phase 9 open decisions recorded ([security.md](security.md#decisions-needed-before-go-live))            | all       |        |      |
| 7   | Backup restore test passed on production within the last 7 days                                         | yes       |        |      |
| 8   | Routing mode for launch decided (SUGGEST or AUTO) and recorded                                          | decided   |        |      |

## Decision

| Outcome (Go / Go with conditions / No-go) |     |
| ----------------------------------------- | --- |
| Departments and employees in the launch   |     |
| Conditions, each with an owner and a date |     |
| Next review date                          |     |

**Rollback plan.** Previous release tag, and the backup taken before the deployment (restore steps in [operations.md](operations.md)). Paper or phone reporting stays available to staff until the review date.

## Signatures

| Role       | Name | Decision | Date | Signature |
| ---------- | ---- | -------- | ---- | --------- |
| Sponsor    |      |          |      |           |
| Pilot lead |      |          |      |           |
| IT         |      |          |      |           |
| HR         |      |          |      |           |
| Pilot dept |      |          |      |           |
| Pilot dept |      |          |      |           |
