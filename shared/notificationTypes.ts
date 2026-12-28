/**
 * R5 (A6): every notification type the platform sends, in one place.
 * `notify()` accepts only these, so a new kind of notice is added here first, and a misspelt type fails the build
 * instead of reaching nobody's filters. The domain (the part before the first dot) is what the email categories,
 * the notification filters and the account scoping already read.
 * Generated from the code on 27 Dec 2026 (every `notify`/`notifySides`/`notifyMatched` call).
 */
export const NOTIFICATION_TYPES = [
  // account
  "account.status",
  // admin
  "admin.broadcast",
  // approval
  "approval.approved",
  "approval.delegated",
  "approval.needed",
  "approval.rejected",
  // auction
  "auction.bid",
  "auction.ended",
  "auction.extended",
  "auction.rank_changed",
  "auction.started",
  "auction.withdrawal_approved",
  "auction.withdrawal_decided",
  "auction.withdrawal_rejected",
  // auth
  "auth.new_device",
  // award
  "award.cancelled",
  "award.created",
  "award.lapsed",
  "award.won",
  // building
  "building.joined",
  "building.manager",
  "building.note",
  "building.request",
  // change
  "change.decided",
  "change.proposed",
  // contract
  "contract.active",
  "contract.sign_reminder",
  // delivery
  "delivery.dispatched",
  "delivery.partial_accepted",
  "delivery.partial_submitted",
  "delivery.rejected",
  "delivery.submitted",
  // dispute
  "dispute.opened",
  "dispute.opened.staff",
  "dispute.resolved",
  // error
  "error.new",
  // group
  "group.autoPublishFailed",
  "group.autoPublished",
  "group.joined",
  "group.left",
  "group.published",
  "group.unitsChanged",
  // hood
  "hood.answer",
  "hood.booked",
  "hood.offerCancelled",
  "hood.reached",
  // invite
  "invite.joined",
  // invoice
  "invoice.credit_note",
  "invoice.due_soon",
  "invoice.issued",
  "invoice.overdue",
  // maintenance
  "maintenance.accepted",
  "maintenance.callout",
  "maintenance.declined",
  "maintenance.ended",
  "maintenance.proposed",
  "maintenance.renewal",
  "maintenance.visit_done",
  "maintenance.visit_due",
  "maintenance.visit_missed",
  "maintenance.visit_returned",
  // message
  "message.new",
  // milestone
  "milestone.accepted",
  "milestone.completed",
  "milestone.rejected",
  // moderation
  "moderation.warn",
  // org
  "org.licence_expired",
  "org.licence_expiring",
  // organization
  "organization.product_archived",
  "organization.status",
  // payment
  "payment.confirmed",
  "payment.failed",
  "payment.reported",
  // payment_stage
  "payment_stage.due",
  // project
  "project.completed",
  "project.owner_assigned",
  "project.started",
  // quote
  "quote.expired",
  "quote.extended",
  "quote.extension_requested",
  "quote.final_offer",
  "quote.final_round",
  "quote.final_round_cancelled",
  "quote.final_round_closed",
  "quote.new",
  "quote.not_selected",
  "quote.restored",
  "quote.revised",
  "quote.revision_requested",
  "quote.withdrawn",
  // refund
  "refund.confirmed",
  "refund.rejected",
  "refund.requested",
  // request
  "request.alert",
  "request.cancelled",
  "request.changed",
  "request.clarification",
  "request.closed",
  "request.deadline",
  "request.emergency",
  "request.extended",
  "request.invited",
  "request.matched",
  "request.matched_reminder",
  "request.moderated",
  "request.no_offers",
  "request.no_offers.staff",
  "request.no_offers_yet",
  "request.question",
  "request.quote_reminder",
  "request.recategorized",
  "request.results_ready",
  // return
  "return.approved",
  "return.rejected",
  "return.requested",
  // review
  "review.new",
  "review.reply",
  "review.request",
  // support
  "support.sla_overdue",
  // tender
  "tender.addendum",
  "tender.application",
  "tender.bond.accepted",
  "tender.bond.rejected",
  "tender.bond.released",
  "tender.cancelled",
  "tender.coi.conflict",
  "tender.committee",
  "tender.prequal.approved",
  "tender.prequal.rejected",
  "tender.reminder.addendum",
  "tender.reminder.bond",
  "tender.reminder.coi",
  "tender.reminder.prequal",
  "tender.reminder.score",
  "tender.technical.failed",
  "tender.technical.passed",
  // ticket
  "ticket.created",
  "ticket.status",
  // verification
  "verification.document_expired",
  "verification.document_expiring",
  "verification.expired",
  "verification.expiring",
  "verification.late",
  "verification.reminder",
  "verification.renewal_reminder",
  "verification.reviewed",
  "verification.submitted",
  // visit
  "visit.booked",
  "visit.cancelled",
  "visit.released",
  "visit.reminder",
  // warranty
  "warranty.claim_accepted",
  "warranty.claim_closed",
  "warranty.claim_declined",
  "warranty.claim_fixed",
  "warranty.claim_opened",
  "warranty.claim_reopened",
  "warranty.ending",
] as const;

export type NotificationType = (typeof NOTIFICATION_TYPES)[number];
export type NotificationDomain = NotificationType extends `${infer D}.${string}` ? D : never;

const KNOWN = new Set<string>(NOTIFICATION_TYPES);
export const isNotificationType = (t: string): t is NotificationType => KNOWN.has(t);

/** The domain of a type: "invoice.overdue" → "invoice". */
export const notificationDomain = (t: NotificationType): NotificationDomain => t.slice(0, t.indexOf(".")) as NotificationDomain;
