export const API_VERSION = 'v1' as const

export type ApiVersion = typeof API_VERSION

/** How far back the automatic/enable "catch up on overdue items" pass looks
 * (PLAN_38_PHASE_OVERDUE_NOTIFICATION_CATCHUP.md). Older overdue items are
 * left to the explicit "Send overdue reminders" action so a long-forgotten
 * backlog can't produce a notification storm. Shared so the server-driven
 * (Web Push) and on-device (native/Electron) catch-up paths agree. */
export const DEADLINE_CATCH_UP_MAX_AGE_DAYS = 7
