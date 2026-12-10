import vine from '@vinejs/vine'

export const catchUpPushValidator = vine.create({
  // Limit the catch-up to one of the caller's own subscriptions — the device
  // that asked — rather than buzzing every device they own. Ownership is
  // checked in the controller; an unknown/foreign id is a 404.
  subscriptionId: vine.number().positive().optional(),
  // The explicit "Send overdue reminders" action: ignore the send log and the
  // automatic age window.
  force: vine.boolean().optional(),
})
