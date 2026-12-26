# Healthcare Ticket Management System: Department and Ticket Catalogue

**Prepared for:** MAPIMS hospital employee support system  
**Version:** 1.0 · 8 December 2026  
**Purpose:** A practical starting catalogue for employee voice tickets, department routing, urgency, ownership and reporting.

> This is a proposed configuration, not an approved MAPIMS policy. Confirm local department names, on-call contacts, emergency procedures, ownership and response targets with clinical, engineering, quality and operations leads before deployment.

## 1. Scope and operating rules

- An **employee** speaks or types a complaint. The system suggests a department, reads it back, and **asks the employee to confirm or change the department before submission**.
- The ticket enters the **respective department pool**. Any eligible member of that department can take ownership, work on it and resolve it. There is no HOD assignment or administrator step in the normal ticket flow.
- A department can collaborate with another department through a linked task or notification; a single primary owner remains accountable for updating the original ticket.
- Patient safety incidents, near misses and staff safety incidents must follow the hospital's incident reporting and immediate-response processes. A service ticket can be linked when something needs repair. The service ticket is not a substitute for an incident report.
- Immediate danger requires a direct call or local emergency response **in parallel with** ticket creation. Never imply that a digital ticket alone summons an emergency response.
- Keep patient identifiers out of ticket titles, voice previews and push notifications. Use access-controlled references only when essential.

## 2. Department master catalogue

The `department_code` values are stable software identifiers. Rename the displayed departments to fit MAPIMS local ownership.

| Code    | Department pool                    | What it normally owns                                          | Typical subcategories                                             |
| ------- | ---------------------------------- | -------------------------------------------------------------- | ----------------------------------------------------------------- |
| IT      | IT Support                         | Devices, connectivity, accounts, applications and integrations | Hardware; Printer; UPS; Network; Access; HIS; Portal; Integration |
| HIS     | HIS Application Support            | HIS workflow and vendor coordination                           | Registration; OP/IP; Billing; Discharge; Reports; Configuration   |
| BME     | Biomedical Engineering             | Medical equipment lifecycle and repairs                        | Breakdown; Calibration; PM; Accessories; Safety Check             |
| ELEC    | Electrical Maintenance             | Building electrical supply and fixed power points              | Power; Lights; Sockets; Generator; Wiring                         |
| HVAC    | Mechanical and HVAC                | Air conditioning, ventilation and temperature systems          | AC; AHU; Ventilation; Chiller; Refrigeration                      |
| PLUMB   | Plumbing and Water                 | Building water, toilets and drainage                           | Leak; No Water; Drainage; Toilet; Water Pressure                  |
| MGAS    | Medical Gas                        | Pipeline oxygen, vacuum, medical air and manifold              | Oxygen; Vacuum; Medical Air; Manifold; Alarm                      |
| CIVIL   | Civil Maintenance                  | Building fabric and fixed structures                           | Door; Ceiling; Floor; Wall; Window; Furniture Repair              |
| HK      | Housekeeping                       | Cleaning and environmental service delivery                    | Cleaning; Spill; Toilet; Pest; Collection                         |
| LINEN   | Linen and Laundry                  | Clean/soiled linen movement and availability                   | Shortage; Pickup; Delivery; Damage                                |
| BMW     | Biomedical Waste                   | Waste bins, segregation supplies and waste movement            | Bin; Sharps; Collection; Segregation                              |
| SEC     | Security                           | Access, visitors, staff safety and security infrastructure     | Visitor; Access; Lost Item; CCTV; Parking                         |
| FIRE    | Fire and Safety                    | Fire protection and evacuation readiness                       | Alarm; Smoke; Extinguisher; Exit; Safety Hazard                   |
| NURS    | Nursing Administration             | Nursing service coordination and staffing requests             | Staffing; Transfer; Ward Support; Nursing Supply                  |
| PHARM   | Pharmacy                           | Medication supply and dispensing operations                    | Stock; Indent; Dispensing; Emergency Drug                         |
| STORE   | Central Stores and Procurement     | General supplies and purchases                                 | Consumables; Stationery; Purchase; Vendor Delivery                |
| LAB     | Laboratory                         | Sample and laboratory service workflow                         | Collection; Rejection; Analyzer; Result; LIS                      |
| RAD     | Radiology                          | Imaging service workflow and report availability               | Appointment; Modality; Image; PACS; Report                        |
| BLOOD   | Blood Bank                         | Component requests and blood bank workflow                     | Stock; Request; Crossmatch; System                                |
| CSSD    | Central Sterile Services           | Instrument processing and sterile-set supply                   | Set; Sterilization; Pickup; Delivery; Pack                        |
| DIET    | Dietary and Kitchen                | Meals and diet delivery                                        | Missing Meal; Wrong Diet; Delay; Order                            |
| TRANS   | Transport and Ambulance            | Patient transport vehicles and staff coordination              | Ambulance; Driver; Wheelchair; Stretcher; Vehicle                 |
| MRD     | Medical Records                    | Record retrieval, scanning and filing                          | Case Sheet; Scan; Filing; Retrieval                               |
| HR      | HR and Administration              | Employee records and administrative requests                   | Attendance; Leave; ID; Onboarding; Uniform                        |
| FRONT   | Front Office and Patient Relations | Registration guidance and patient-facing coordination          | Appointment; Navigation; Counter; Patient Query                   |
| IPC     | Infection Prevention and Control   | Infection prevention assessment and advice                     | Isolation; Exposure; Environmental Risk; Practice                 |
| QUALITY | Quality and Patient Safety         | Incident-reporting coordination and patient safety review      | Incident Link; Safety Review; CAPA Follow-up                      |

**Implementation note:** IPC and Quality are commonly **review or notification recipients**, rather than first-line repair pools. Do not route every cleaning or equipment ticket to them.

## 3. Detailed complaint catalogue

Each line is a candidate ticket type for your master data. Priorities are starting suggestions only; actual priority depends on patient impact, location, fallback availability and current situation. `P1` means immediate safety/critical service, `P2` urgent disruption, `P3` standard and `P4` planned.

### 3.1 IT Support (`IT`)

| Ticket type                | Example employee voice complaint                       | Suggested priority | Routing detail                                                        |
| -------------------------- | ------------------------------------------------------ | ------------------ | --------------------------------------------------------------------- |
| Desktop/laptop failure     | “The OP registration computer is not turning on.”      | P2/P3              | P2 if counter service cannot continue; otherwise P3.                  |
| Printer/scanner fault      | “The discharge summary printer keeps jamming.”         | P2/P3              | Record printer asset and availability of another printer.             |
| UPS fault (any UPS)        | “The UPS in the stores is not turning on and smells.”  | P2; P1 if burning  | Identify connected loads and remaining backup (MAPIMS: IT owns UPS).  |
| Network or internet outage | “None of the systems in our ward connect to HIS.”      | P2                 | Ask whether one device or the whole area is affected.                 |
| Login/password             | “My HIS login says account locked.”                    | P3                 | Verify employee identity through approved process.                    |
| New access                 | “The new nurse needs access to the medication module.” | P4                 | Require role approval and least-privilege access.                     |
| Portal/website             | “The staff portal is showing an error.”                | P2/P3              | Record URL, error and affected users; avoid passwords in attachments. |
| Integration failure        | “Lab results are available in LIS but missing in HIS.” | P2                 | Involve LAB; record sample or order reference securely.               |
| Data/security concern      | “A report is visible under the wrong patient.”         | P1/P2              | Restrict exposure, alert clinical owner and privacy/quality process.  |

### 3.2 HIS Application Support (`HIS`)

| Ticket type        | Example                                                    | Suggested priority | Routing detail                                             |
| ------------------ | ---------------------------------------------------------- | ------------------ | ---------------------------------------------------------- |
| Registration/UHID  | “Registration is creating duplicate UHIDs.”                | P2                 | Collect limited safe references; inform registration lead. |
| OP/IP billing      | “The package amount is incorrect in the bill.”             | P2/P3              | Ask whether the patient is awaiting discharge/payment.     |
| Discharge workflow | “I cannot generate the discharge summary.”                 | P2                 | Ask if a patient is waiting and if a workaround exists.    |
| Clinical document  | “The prescription is not printing in the expected format.” | P2/P3              | Separate template/configuration from printer hardware.     |
| HIS report         | “Yesterday’s collection report is empty.”                  | P3                 | Capture report name, date and expected scope.              |
| Vendor defect      | “AOSTA shows an error when closing the IP bill.”           | P2/P3              | Attach sanitized error; log vendor case reference.         |

### 3.3 Biomedical Engineering (`BME`)

| Ticket type                 | Example                                                | Suggested priority | Routing detail                                                                     |
| --------------------------- | ------------------------------------------------------ | ------------------ | ---------------------------------------------------------------------------------- |
| Life-support device failure | “The ventilator has failed during use.”                | P1                 | Activate immediate clinical response and safe backup procedure; notify Biomedical. |
| Patient monitor/alarm       | “The ICU monitor is not displaying oxygen saturation.” | P1/P2              | Ask if a patient is connected and whether backup monitoring is available.          |
| Infusion/syringe pump       | “The syringe pump shows an occlusion error.”           | P1/P2              | Clinical staff assess ongoing therapy; log device asset ID.                        |
| Defibrillator fault         | “The defibrillator self-test failed.”                  | P1/P2              | Remove from service per local protocol and arrange replacement.                    |
| OT equipment                | “The cautery machine is not working before surgery.”   | P2                 | Escalate with OT team; identify case timing and spare device.                      |
| Suction machine             | “The portable suction is not starting.”                | P1/P2              | Urgency depends on current patient use and availability of backup.                 |
| Imaging or lab device       | “The analyzer has stopped processing samples.”         | P2                 | Coordinate with LAB/RAD and vendor as applicable.                                  |
| Calibration/PM              | “The BP monitor is due for calibration.”               | P4                 | Planned work order with asset and due date.                                        |

### 3.4 Electrical Maintenance (`ELEC`)

| Ticket type                | Example                                    | Suggested priority            | Routing detail                                                           |
| -------------------------- | ------------------------------------------ | ----------------------------- | ------------------------------------------------------------------------ |
| Critical-area power outage | “There is no power at ICU beds 10 to 14.”  | P1                            | Call local emergency response; identify affected circuits and equipment. |
| Socket failure             | “The bed-head socket is not working.”      | P2/P3                         | Mark patient care impact; notify BME if equipment was affected.          |
| Exposed wire/sparks        | “The switchboard is sparking.”             | P1                            | Restrict access and call electrical/fire safety response.                |
| Lighting                   | “The corridor light is not working.”       | P3; P2 for critical task area | Record location and whether safe movement is affected.                   |
| Generator                  | “The backup generator is showing a fault.” | P1/P2                         | Assess whether emergency power is available.                             |

### 3.5 Mechanical and HVAC (`HVAC`)

| Ticket type                         | Example                                               | Suggested priority | Routing detail                                            |
| ----------------------------------- | ----------------------------------------------------- | ------------------ | --------------------------------------------------------- |
| OT air conditioning/ventilation     | “The OT temperature is high and a case is scheduled.” | P1/P2              | Alert OT duty team; involve IPC per local requirements.   |
| Isolation room airflow              | “The isolation room airflow alarm has gone off.”      | P1/P2              | Clinical and IPC assessment alongside HVAC.               |
| Ward AC                             | “The ward AC is not cooling.”                         | P2/P3              | Record room conditions and vulnerable patient impact.     |
| Exhaust failure                     | “The lab exhaust fan is not working.”                 | P2                 | Evaluate process/safety impact with LAB.                  |
| Refrigerator/chiller facility issue | “The cold room temperature keeps rising.”             | P1/P2              | Notify owner of stored medicines/specimens as applicable. |

### 3.6 Plumbing and Water (`PLUMB`)

| Ticket type           | Example                                          | Suggested priority | Routing detail                                                  |
| --------------------- | ------------------------------------------------ | ------------------ | --------------------------------------------------------------- |
| Water interruption    | “There is no water in the dialysis area.”        | P1/P2              | Alert clinical owner and duty facilities team.                  |
| Leak near equipment   | “Water is leaking onto an electrical socket.”    | P1                 | Electrical responds to immediate hazard; plumbing fixes source. |
| Toilet/drain blockage | “The ward toilet is overflowing.”                | P2                 | Add Housekeeping after safe repair.                             |
| Sink/tap failure      | “The handwashing sink is not working.”           | P2/P3              | Raise priority in clinical procedure/hand hygiene area.         |
| Low pressure          | “There is barely any water on the second floor.” | P2                 | Determine area-wide extent.                                     |

### 3.7 Medical Gas (`MGAS`)

| Ticket type               | Example                                        | Suggested priority | Routing detail                                                           |
| ------------------------- | ---------------------------------------------- | ------------------ | ------------------------------------------------------------------------ |
| Low oxygen pressure       | “The oxygen outlets in ICU have low pressure.” | P1                 | Immediate clinical and medical-gas response; do not wait for assignment. |
| Oxygen outlet issue       | “The oxygen point at Bed 6 is leaking.”        | P1/P2              | Record precise outlet and affected patient care.                         |
| Vacuum failure            | “Wall suction is not working in emergency.”    | P1/P2              | Arrange clinical fallback and engineering response.                      |
| Medical air issue         | “The medical air alarm is active in OT.”       | P1                 | Notify clinical users and medical gas team immediately.                  |
| Cylinder/manifold request | “The backup cylinder supply is low.”           | P2                 | Capture remaining stock and affected area.                               |

### 3.8 Civil Maintenance (`CIVIL`)

| Ticket type      | Example                                                 | Suggested priority | Routing detail                                      |
| ---------------- | ------------------------------------------------------- | ------------------ | --------------------------------------------------- |
| Door/lock        | “The treatment room door cannot be locked.”             | P2/P3              | Security added if controlled access is affected.    |
| Ceiling damage   | “A ceiling panel is about to fall in the ward.”         | P1/P2              | Isolate area; assess water/electrical involvement.  |
| Flooring         | “There is a broken tile at the patient transfer route.” | P2                 | Prevent falls while awaiting repair.                |
| Window/furniture | “The ward window will not close.”                       | P3                 | Increase urgency if isolation/security is affected. |
| Wall seepage     | “There is dampness behind the ICU wall.”                | P2                 | Coordinate with plumbing and IPC if needed.         |

### 3.9 Housekeeping (`HK`), Linen (`LINEN`) and Biomedical Waste (`BMW`)

| Primary pool | Ticket type                  | Example                                             | Suggested priority | Routing detail                                                    |
| ------------ | ---------------------------- | --------------------------------------------------- | ------------------ | ----------------------------------------------------------------- |
| HK           | Blood/body-fluid spill       | “Blood has spilled in the procedure room.”          | P2                 | Follow local spill procedure; possible IPC notification.          |
| HK           | Routine room/toilet cleaning | “Ward toilet needs cleaning.”                       | P3                 | Capture room and last service time if useful.                     |
| HK           | Pest sighting                | “We saw a rat near the kitchen.”                    | P2                 | Notify Dietary/IPC according to location.                         |
| HK           | Post-discharge cleaning      | “Bed 18 is vacant and needs cleaning.”              | P2/P3              | Link to bed turnaround where integrated.                          |
| LINEN        | Clean linen shortage         | “No clean bed sheets are available for admissions.” | P2                 | Capture affected beds and quantity.                               |
| LINEN        | Soiled linen pickup          | “Soiled linen bags have not been collected.”        | P3                 | Raise urgency if infection-control concern.                       |
| LINEN        | Damaged OT linen             | “Sterile OT drapes have torn packaging.”            | P2                 | CSSD/OT may need involvement.                                     |
| BMW          | Full sharps container        | “The sharps box is overflowing.”                    | P1/P2              | Immediate safe handling according to local procedure.             |
| BMW          | Missed waste pickup          | “Biomedical waste bags were not collected.”         | P2/P3              | Record waste type and location; alert IPC if exposure risk.       |
| BMW          | Missing segregation bin      | “The injection room has no designated waste bin.”   | P2                 | Supply appropriate bin; do not guess waste colour in AI response. |

### 3.10 Security (`SEC`) and Fire & Safety (`FIRE`)

| Primary pool | Ticket type                  | Example                                             | Suggested priority | Routing detail                                         |
| ------------ | ---------------------------- | --------------------------------------------------- | ------------------ | ------------------------------------------------------ |
| SEC          | Threat/violence              | “A visitor is threatening the staff.”               | P1                 | Call local security/emergency team immediately.        |
| SEC          | Restricted access            | “Someone entered the OT restricted area.”           | P1/P2              | Notify OT duty team.                                   |
| SEC          | CCTV fault                   | “The emergency entrance camera is offline.”         | P2/P3              | IT added if connectivity/storage fault.                |
| SEC          | Missing property             | “A patient’s bag is missing from the ward.”         | P2/P3              | Follow security documentation protocol.                |
| SEC          | Access badge                 | “My staff access card is not working.”              | P3                 | Check employee identity and role.                      |
| FIRE         | Smoke/fire                   | “Smoke is coming from the electrical room.”         | P1                 | Activate local fire response before creating a ticket. |
| FIRE         | Blocked exit                 | “Boxes are blocking the emergency exit.”            | P1/P2              | Clear or isolate as directed by local procedure.       |
| FIRE         | Fire alarm fault             | “The alarm panel shows a fault.”                    | P2                 | Record panel location and fault code.                  |
| FIRE         | Expired/missing extinguisher | “There is no extinguisher in the designated place.” | P2/P3              | Assess location and temporary coverage.                |

### 3.11 Nursing (`NURS`), Pharmacy (`PHARM`) and Stores (`STORE`)

| Primary pool | Ticket type                  | Example                                              | Suggested priority | Routing detail                                                           |
| ------------ | ---------------------------- | ---------------------------------------------------- | ------------------ | ------------------------------------------------------------------------ |
| NURS         | Staffing support             | “We need one more nurse for the night shift.”        | P2/P3              | Capture shift and care-area need.                                        |
| NURS         | Transfer coordination        | “We need support to transfer a monitored patient.”   | P2                 | Clinical coordination first; add Transport as needed.                    |
| NURS         | Ward support request         | “A nurse needs help with multiple admissions.”       | P2/P3              | Route to nursing duty pool, not a named HOD.                             |
| PHARM        | Emergency drug unavailable   | “The emergency trolley medication is out of stock.”  | P1/P2              | Immediate clinical/pharmacy action; record stock and location.           |
| PHARM        | Ward indent delay            | “The requested injection has not arrived.”           | P2/P3              | Capture order reference and clinical timing.                             |
| PHARM        | Dispensing discrepancy       | “The delivered medicine does not match the request.” | P1/P2              | Clinical verification; incident report if patient safety event occurred. |
| STORE        | Consumable stockout          | “The OP counter has no barcode labels.”              | P2/P3              | Capture quantity and expected use.                                       |
| STORE        | Stationery/equipment request | “We need two new office chairs.”                     | P4                 | Approval/purchase workflow if required.                                  |
| STORE        | Vendor delivery delay        | “The ordered gloves have not arrived.”               | P2/P3              | Record purchase/indent reference.                                        |

### 3.12 Laboratory (`LAB`), Radiology (`RAD`), Blood Bank (`BLOOD`) and CSSD (`CSSD`)

| Primary pool | Ticket type                    | Example                                             | Suggested priority | Routing detail                                                  |
| ------------ | ------------------------------ | --------------------------------------------------- | ------------------ | --------------------------------------------------------------- |
| LAB          | Sample pickup delay            | “The urgent blood sample has not been collected.”   | P2                 | Ask about patient-care deadline.                                |
| LAB          | Sample rejection clarification | “The sample was rejected and no reason is visible.” | P2/P3              | Prevent unsafe assumptions about recollection.                  |
| LAB          | Analyzer down                  | “The chemistry analyzer stopped.”                   | P2                 | BME/vendor added for hardware fault.                            |
| LAB          | Result missing                 | “The result is in LIS but not in HIS.”              | P2                 | IT/HIS Integration may be primary if interface fault confirmed. |
| RAD          | Imaging delay                  | “The urgent CT slot has not been assigned.”         | P2                 | Clarify clinical priority through radiology duty team.          |
| RAD          | Modality unavailable           | “The MRI machine stopped.”                          | P2                 | BME/vendor linked for equipment repair.                         |
| RAD          | PACS image unavailable         | “The doctor cannot see the CT images.”              | P2                 | IT/PACS linked; capture modality and study reference securely.  |
| RAD          | Report delay                   | “The ultrasound report has not been released.”      | P2/P3              | Capture expected turnaround.                                    |
| BLOOD        | Component request              | “The requested blood component status is unknown.”  | P2                 | Blood bank team handles clinical stock workflow.                |
| BLOOD        | System issue                   | “The crossmatch screen does not open.”              | P2                 | IT/HIS linked.                                                  |
| CSSD         | Sterile set shortage           | “OT has not received the required instrument set.”  | P2                 | Record procedure timing and set name.                           |
| CSSD         | Damaged sterile pack           | “The pack seal is broken.”                          | P2                 | Replace per local sterile-supply procedure.                     |
| CSSD         | Sterilizer failure             | “The autoclave is not completing the cycle.”        | P2                 | BME/facilities linked according to device ownership.            |

### 3.13 Dietary (`DIET`), Transport (`TRANS`), MRD (`MRD`), HR (`HR`) and Front Office (`FRONT`)

| Primary pool | Ticket type             | Example                                             | Suggested priority | Routing detail                                                            |
| ------------ | ----------------------- | --------------------------------------------------- | ------------------ | ------------------------------------------------------------------------- |
| DIET         | Missed meal             | “The patient’s lunch has not arrived.”              | P2/P3              | Capture ward, bed and diet order securely.                                |
| DIET         | Wrong diet              | “The delivered diet does not match the diet order.” | P2                 | Clinical staff verify before serving; incident process if harm/near miss. |
| DIET         | Late meal               | “Meals are late for the entire ward.”               | P3                 | Raise if clinical timing is affected.                                     |
| TRANS        | Ambulance request       | “We need an ambulance for transfer.”                | P2/P3              | Clinical team defines required level of transport.                        |
| TRANS        | Wheelchair/stretcher    | “There is no wheelchair at the OP entrance.”        | P3                 | Record quantity and location.                                             |
| TRANS        | Vehicle breakdown       | “The ambulance has broken down.”                    | P2                 | Arrange alternate transport.                                              |
| MRD          | Case sheet unavailable  | “The old case sheet has not reached clinic.”        | P2/P3              | Time-sensitive appointment raises urgency.                                |
| MRD          | Scanning/filing         | “The discharge file has not been scanned.”          | P3                 | Use restricted record references.                                         |
| HR           | Attendance correction   | “My night shift attendance is missing.”             | P3                 | Capture employee and date.                                                |
| HR           | ID/onboarding           | “The new employee ID card is pending.”              | P4                 | HR may request documents through a secure channel.                        |
| FRONT        | Registration assistance | “The patient is unable to complete registration.”   | P2/P3              | If software failure, link HIS/IT.                                         |
| FRONT        | Appointment/navigation  | “The patient was sent to the wrong department.”     | P3                 | Correct current patient journey promptly.                                 |

## 4. Routing rules for ambiguous complaints

| Employee says                               | Primary owner                                                        | Secondary action                                                            |
| ------------------------------------------- | -------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| “The ECG machine does not start.”           | BME                                                                  | Check power only if there is evidence of socket failure.                    |
| “The ECG room socket has no power.”         | ELEC                                                                 | BME checks device if affected.                                              |
| “The ECG report did not upload.”            | IT/HIS                                                               | Notify ECG/clinical unit and BME if device interface is suspect.            |
| “The nurse-call button does not work.”      | Locally designated nurse-call maintenance owner, usually BME/ELEC/IT | Alert nursing immediately and establish a patient call alternative.         |
| “Oxygen is not coming from the wall point.” | MGAS                                                                 | Immediate clinical response and BME only if a device/accessory is involved. |
| “The oxygen concentrator is faulty.”        | BME                                                                  | Clinical team arranges safe alternative oxygen source.                      |
| “Water is falling onto a light fitting.”    | ELEC for immediate hazard                                            | PLUMB fixes the leak; HK cleans when safe.                                  |
| “CT image missing in PACS.”                 | IT/PACS                                                              | RAD verifies acquisition and transmission; BME if modality fault.           |
| “The CT machine cannot scan.”               | BME/RAD, per local equipment ownership                               | IT added only if software/network cause identified.                         |
| “Medical waste has not been collected.”     | BMW                                                                  | HK/IPC notified according to site procedure.                                |
| “A patient fell because the floor was wet.” | Immediate clinical response and incident process                     | HK service ticket for cleanup; CIVIL/PLUMB if the cause remains.            |

**Routing decision order:** immediate danger → current clinical impact → type of failed asset/service → primary owner → employee confirmation. The system should support “I am not sure” and show the employee two likely departments plus a department search.

## 5. Priority and escalation design

| Priority                              | Proposed definition                                                      | Typical examples                                                                  | Suggested application action                                                                                                   |
| ------------------------------------- | ------------------------------------------------------------------------ | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| P1: Immediate safety/critical service | Immediate danger or interruption of essential patient care               | Oxygen pipeline failure; smoke; critical power failure; ventilator failure in use | Display local emergency instruction, offer one-tap call, alert on-call pool and duty clinical lead, create ticket in parallel. |
| P2: Urgent                            | Patient care or essential operations affected; safe workaround may exist | HIS outage in emergency registration; OT cooling failure; lab analyzer down       | Notify department pool and duty owner; require impact and workaround update.                                                   |
| P3: Standard                          | Local operational disruption with available workaround                   | Single printer down; routine AC problem; nonurgent repair                         | Normal pool notification and ownership tracking.                                                                               |
| P4: Planned request                   | Scheduled work, provisioning or purchase                                 | Account access; furniture; PM/calibration scheduling                              | Approval if locally required; planned due date.                                                                                |

**Do not hardcode response times without local agreement.** Configure separate acknowledgement, on-site/remote response, workaround and resolution targets by priority, location and staffed hours. Auto-escalate unacknowledged P1/P2 tickets to an on-call contact; do not assume that a push notification has been seen. Out-of-hours ownership should be explicitly configured for each department.

### Priority prompts for voice tickets

1. Is anyone in immediate danger or is a patient currently using the affected service/device?
2. Which hospital, building, floor, department, room or bed area is affected?
3. Is one item affected or the whole area/service?
4. Is there a safe alternative available, confirmed by the responsible clinical team?
5. Did an injury, near miss, medication error or other patient safety event occur? If yes, link to incident reporting and immediate local response.

The AI can suggest urgency, but the employee and authorised duty teams must be able to raise it. A low-confidence model output must not silently downgrade a high-risk complaint.

## 6. Voice ticket workflow

```mermaid
flowchart TD
  A["Employee speaks or types"] --> B["Transcribe and identify issue, location, asset and impact"]
  B --> C["Suggest department and priority"]
  C --> D["Employee confirms or changes department"]
  D --> E["Create ticket in department pool"]
  E --> F["Eligible member takes ownership"]
  F --> G["Resolve with action and evidence"]
  G --> H["Employee confirms or closure rule applies"]
```

**Example:** “The infusion pump in ICU Bed 12 shows an error.” The app replies: “I understood an infusion pump error in ICU, Bed 12. Suggested department: Biomedical Engineering. Is that correct?” Show an urgent call instruction if it is currently supporting a patient. After confirmation, create the department ticket and send notifications according to priority.

**Voice-specific requirements:** Support Tamil, English and mixed Tamil-English where employees use them; preserve original audio/transcript with appropriate access controls and retention; display editable transcript before submission; ask one short clarification at a time; do not invent asset numbers or clinical facts; log user corrections to improve classification. Text entry must remain available if speech recognition fails or a quiet environment is required.

## 7. Ticket data model

| Field                              | Required?                   | Example / purpose                                            |
| ---------------------------------- | --------------------------- | ------------------------------------------------------------ |
| Ticket ID                          | Automatic                   | TKT-2026-000123                                              |
| Ticket type                        | Yes                         | Fault, service request, planned maintenance                  |
| Title                              | Yes                         | “ICU infusion pump error” without patient identity           |
| Description                        | Yes                         | Employee-confirmed problem statement                         |
| Site/building/floor/area/room      | Yes, where applicable       | MAPIMS / Block B / 2 / ICU / Bed 12                          |
| Asset type and asset ID            | When applicable             | Infusion pump / BME-0421                                     |
| Category/subcategory               | Yes                         | BME / Equipment Breakdown                                    |
| Suggested department               | Automatic                   | Initial AI recommendation                                    |
| Confirmed department               | Yes                         | Employee's selection before submission                       |
| Routing confidence/reason          | Automatic/internal          | For review and model improvement                             |
| Suggested/confirmed priority       | Yes                         | P2; changes audited                                          |
| Patient care impact                | Yes for clinical-area issue | Current use; delayed service; no impact known                |
| Workaround                         | P1/P2 when known            | Backup device provided; record who confirmed it              |
| Reporter employee ID               | Yes                         | From authenticated login/employee master                     |
| Department pool and owner          | Yes                         | Pool on create; individual when taken                        |
| Status and timestamps              | Automatic                   | Created, acknowledged, taken, updated, resolved, closed      |
| Attachments/audio                  | Optional                    | Sanitised image, audio, device error screenshot              |
| Linked ticket/incident/vendor case | Conditional                 | Cross-department or safety follow-up                         |
| Resolution code and work notes     | On resolution               | Repair, replacement, configuration, training, no fault found |
| Employee confirmation              | On closure if configured    | Confirmed fixed; reopened; auto-closed after policy window   |

For equipment, retain asset identifiers, service history and inspection/maintenance information so BME can use the tickets as part of its equipment-management record.

## 8. Status and ownership rules

`Submitted → Acknowledged → Taken → In Progress → Resolved → Closed`.

- **Submitted:** Employee confirmed department; ticket visible to that department pool.
- **Acknowledged:** Department confirms receipt. This does not imply that someone has taken ownership.
- **Taken:** A specific eligible department member accepts the ticket.
- **In Progress:** Work started; log actions, ETA and any safe workaround.
- **Waiting for Parts / Vendor / Employee:** Use reason-specific waiting states, an owner and a follow-up date; waiting must not hide overdue critical issues.
- **Resolved:** Record what was done, who verified function and any service evidence.
- **Closed:** Employee confirms, or a documented closure rule applies. Permit reopening if the problem persists.
- **Transferred:** Track original and new pool, reason, time and person; notify reporter. Avoid repeated transfers between departments.
- **Cancelled / Duplicate:** Keep audit trail and link to the surviving ticket.

For P1, the application records the direct emergency contact time and who responded. For any reported harm or near miss, link to the separate incident system without copying sensitive clinical detail into routine service notifications.

## 9. Master data and access design

Minimum masters: `employees`, `departments`, `department_memberships`, `locations`, `assets`, `categories`, `subcategories`, `ticket_templates`, `priority_rules`, `on_call_roster`, `status_codes`, `resolution_codes`, `vendor_contacts`, `holiday_and_shift_calendar` and `notification_rules`.

Each category record should contain a stable code, displayed name, parent category, default department, example phrases, possible secondary departments, default priority, mandatory questions, applicable locations, active flag and version. A department can own multiple categories. Do not expose internal rules or vendor credentials in employee-facing responses.

**Access:** Employees see their own tickets; department members see tickets in their pool and those assigned to them; cross-department collaborators see only what they need; quality/IPC view linked safety information according to role; audit events record every assignment, priority change, transfer and closure. Protect audio, images, patient references and employee records using retention and access rules approved by the hospital.

## 10. Example seed records

```json
[
  {
    "code": "BME_PUMP_FAULT",
    "name": "Infusion or syringe pump fault",
    "departmentCode": "BME",
    "defaultPriority": "P2",
    "highRiskTriggers": ["patient currently using pump", "therapy interrupted"],
    "requiredFields": ["location", "patientCareImpact", "assetIdOrDescription"],
    "examplePhrases": ["pump shows error", "syringe pump not working"]
  },
  {
    "code": "MGAS_OXYGEN_PRESSURE",
    "name": "Oxygen pipeline or outlet pressure problem",
    "departmentCode": "MGAS",
    "defaultPriority": "P1",
    "highRiskTriggers": ["oxygen supply interruption", "patient affected"],
    "requiredFields": ["location", "affectedOutlets", "patientCareImpact"],
    "immediateAction": "Display local emergency call instruction"
  },
  {
    "code": "IT_HIS_LIS_INTERFACE",
    "name": "Laboratory result not visible in HIS",
    "departmentCode": "IT",
    "secondaryDepartmentCodes": ["LAB", "HIS"],
    "defaultPriority": "P2",
    "requiredFields": ["location", "affectedService", "patientCareImpact"],
    "examplePhrases": ["LIS result missing in HIS", "lab report not showing"]
  }
]
```

## 11. Rollout plan

1. **Confirm department owners:** Identify the actual MAPIMS pool and on-call contact for each catalogue row, including nurse call, PACS, LIS, medical gas and lift maintenance.
2. **Launch the most frequent pools:** IT/HIS, BME, Electrical, HVAC, Plumbing, Medical Gas, Housekeeping, Security, Stores, Laboratory and Radiology.
3. **Load employee, location and asset masters:** Make site, floor and room selection quick; allow an unknown asset ID.
4. **Configure P1 handling:** Verify real local emergency numbers, on-call coverage and acknowledgement escalation with the responsible teams.
5. **Pilot voice confirmation:** Test real complaints in Tamil, English and mixed speech; review wrong department suggestions, especially life-safety phrases.
6. **Pilot with several wards and service areas:** Track transfers, unowned tickets, acknowledgement time, repeat faults and employee reopenings.
7. **Expand categories:** Add specialist departments after ownership is confirmed, then revise phrases and rules from observed tickets.

## 12. Operational reports

- Ticket count by department, category, site, floor and shift.
- P1/P2 acknowledgement time and cases where direct emergency contact was not recorded.
- Time until a department member takes ownership, time to workaround and time to resolution.
- Tickets transferred between departments, with reasons; high transfer counts reveal unclear routing.
- Repeat faults by asset and location; overdue preventive maintenance.
- Reopened tickets, vendor delays, parts delays and tickets with no update.
- Voice classification accuracy, employee overrides and low-confidence cases.
- Links between service repairs and incident reports, subject to proper access control.

## 13. Sources and rationale

- World Health Organization, [Patient safety incident reporting and learning systems](https://www.who.int/publications/i/item/9789240010338): supports a separate structured patient-safety reporting process.
- World Health Organization, [Medical equipment maintenance programme overview](https://www.who.int/publications/i/item/9789241501538): supports inspection, corrective maintenance and preventive maintenance for devices.
- World Health Organization, [Medical devices](https://www.who.int/teams/health-product-policy-and-standards/assistive-and-medical-technology/medical-devices): describes clinical engineering responsibilities for medical equipment.
- World Health Organization, [Health-care waste](https://www.who.int/news-room/fact-sheets/detail/health-care-waste): supports careful handling of sharps and infectious waste.
- US Centers for Disease Control and Prevention, [Environmental infection control recommendations](https://www.cdc.gov/infection-control/hcp/environmental-control/recommendations.html): informs cross-functional handling of HVAC and environmental issues.

**Local validation needed:** This catalogue does not define statutory requirements, NABH compliance, clinical escalation thresholds or actual MAPIMS emergency numbers. Those must come from the hospital's approved procedures.
