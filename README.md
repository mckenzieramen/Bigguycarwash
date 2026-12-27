Big Guy's Carwash DTR/Admin - V89

Schedule workflow fix:
- Create Schedule starts blank.
- Unsaved selections become an active draft only after the user selects them.
- Draft survives navigation and reload.
- Saved schedules are never shown in Create Schedule.
- Scheduled -> Edit loads the selected saved week only.
- Update saves the edited week and returns to Scheduled.

No attendance, sales, payroll, employee, or face records are deleted or reset by this change.

## Attendance incentives and 13th month pay (V97)
- Admin > Incentives: select any month; early/on-time DTR +₱100, late −₱300, and confirmed unexcused absence −₱500. Excused absences are exempt. Incentive-only balance is floored at zero.
- Admin > DTR / Attendance: Record Absence Form records receipt of an externally submitted form in the existing attendance record. Confirm Absence resolves scheduled or older unverified automatic absences. No new employee-facing absence submission form is introduced.
- Automatically marked absences now require an explicit saved work schedule. Unverified legacy automatic absences or missing scheduled DTR entries are flagged for review instead of charged.
- Admin > 13th Month Pay: select a year and employee. Each day's assigned sales × 40%, total across January–December, divide by 12. The comparison column shows recorded regular payroll divided by 12. Incentives do not enter either calculation. All results are estimates for review, not payment transactions; confirm full-year statutory basic earnings before release, particularly for earlier periods not represented in DTR.
- Existing regular payroll rates, minimums, sales, schedules, and employee records are retained. Historical months are previews, not retroactive automatic deductions.

Run tests: `node --test tests/*.test.cjs`.

## Face Scan → Employee Sales → Admin Approval
- After verified Face Scan and assigned-site check, employees may select Enter Sales. Automatic Time In and manual Time Out still work as before. The entry is linked to the verified employee, the current day and assigned site; employees enter amount, remittance, expenses and service category.
- The separate pending inbox is on the admin Overview, with a shortcut beside the live Face Scan sidebar. Only approved requests enter the existing Daily Sales Log; rejection records a status but no sale. Recent decisions remain visible; requests are not included in commission, payroll or reports until approved.
- Approval uses one Firestore transaction with a deterministic sale ID per submission. Retrying the same request/decision does not add another official sales row. Different legitimate sales can be submitted separately.
- **Required Firebase deployment:** publish the updated `firebase/firestore.rules` in the project's Firestore Rules tab (or merge its new `bigguys_sales_submissions` match into the active rules if they differ). Do not replace production-specific rules blindly. No existing data migration is necessary. Until published, the sales approval inbox will report permission errors; existing DTR and Sales continue independently.
- The existing shared-kiosk face recognition and location verification are browser-side; the security rules enforce pending-only employee writes, receipt ownership, and admin-only approval. A shared anonymous kiosk session is not cryptographic proof of an employee's identity, so admin must verify the submitted employee and amounts. No new biometric storage is introduced.

## Two duty shifts (December 27, 2026)
- Employee setup / Edit Shift: default duty shifts are 08:00–18:00 and 09:00–19:00. Employment type and wage/commission formulas remain unchanged.
- Schedules: each shift has its own weekly site boards; Day Off is shared. Assign an employee to at most one site and shift per day. The daily saved shift overrides the employee default. Reusing a week copies its site and shift assignments.
- Existing site-only schedules remain readable. Legacy start times before 09:00 default to the 08:00 shift; times at/after 09:00 default to the 09:00 shift. Review affected employees and save explicit shifts on the roster as needed. Existing punch records retain their recorded schedule.
- Face recognition reads the current assigned shift automatically. No employee shift picker. No assignment/OFF means no clock-in; early or late clock-ins still use the assigned shift. The kiosk snapshots the shift/start/end and Firebase rechecks the roster before creating a Time In record. Actual Time Out remains manual.
- Shift metadata is stored as day-specific sibling keys (e.g. MondayShift) in each existing weekly schedule map, retaining original day/site fields. No separate collection or rules deployment is required for these fields.
