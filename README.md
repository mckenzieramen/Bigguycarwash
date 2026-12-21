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
