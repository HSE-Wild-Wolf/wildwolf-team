# Private attendance readiness

GET /api/wild-wolf-ai?op=attendance-readiness is a manager-only, no-store diagnostic. It reports only whether the two expected Jibble client-credential settings exist, which private attendance tables exist, and aggregate enabled/active/PIN-present mapping counts. It makes no Jibble call and returns no secret values, names, person IDs, PIN hashes, punches or hours. PIN presence is not PIN validation; configuration presence is not provider access. Warehouse name selection permits this non-private diagnostic, not private attendance.

The existing separate attendance-kiosk/2026-12-14 branch at586df59 remains unchanged and undeployed. Its bcrypt PIN, exact enabled Team-to-Jibble mapping and short own-person session are the private identity boundary to reuse. The schema under tests/fixtures is an exact reviewed test snapshot only; this release does not migrate or populate attendance tables, enable correction writes or publish the kiosk.

lib/jibble-calendar-week.ts requires explicit verified first-day-of-week and effective member timesheet timezone settings. It calculates seven Gregorian date labels with daylight-saving-safe calendar arithmetic. It does not infer provider endDate inclusivity, schedule split-time, open-clock accumulation or the meaning of native total/worked/payroll metrics.

Use documented exact-person native requests only after bounded contract acceptance. Never omit personIds from TimesheetsSummary: that means all members. An absent/private-unverified source is unavailable, not zero. Do not answer a worked/approved-hours question with raw punch pairs or an ambiguously defined total. Keep private hours out of ordinary Ops chat/evidence/model context; no private portal link is advertised until deployed and verified.

References: https://docs.api.jibble.io/ ; https://www.jibble.io/help/timesheet-timezone ; https://www.jibble.io/help/manage-work-schedules ; https://www.jibble.io/help/difference-between-tracked-hours-and-payroll-hours .

Rollback code through the existing Git deployment workflow. Preserve the isolated branch, private attendance tables/mappings if present and all original evidence. This diagnostic creates no provider grants, credentials, private sessions, clock punches, corrections or payroll changes.
