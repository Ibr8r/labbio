/**
 * Readable names for audit actions ("request.publish" → «طلب · نُشر»). Exact names first, then the record
 * name + the verb, so a new action still reads in words; the code stays visible beside it for search.
 */
type L = (ar: string, en: string) => string;

const EXACT: Record<string, [string, string]> = {
  "hood.listing.create": ["إعلان جديد في سوق الحارة", "Neighbourhood market listing created"],
  "hood.listing.reserve": ["إعلان سوق الحارة: محجوز", "Market listing reserved"],
  "hood.listing.available": ["إعلان سوق الحارة: متاح مجدداً", "Market listing available again"],
  "hood.listing.done": ["إعلان سوق الحارة: تم", "Market listing done"],
  "hood.listing.renew": ["تجديد إعلان سوق الحارة", "Market listing renewed"],
  "hood.listing.remove": ["حذف إعلان سوق الحارة", "Market listing removed"],
  "hood.photo.upload": ["رفع صورة لسوق الحارة", "Market photo uploaded"],
  "hood.question.create": ["سؤال جديد للجيران", "Neighbours' question asked"],
  "hood.question.close": ["إغلاق سؤال للجيران", "Neighbours' question closed"],
  "hood.answer.create": ["ردّ على سؤال جيران", "Neighbours' question answered"],
  "hood.auto_hidden": ["إخفاء تلقائي بعد بلاغات الجيران", "Hidden automatically after neighbours' reports"],
  "hood.remove": ["إزالة منشور من حارتي", "«My neighbourhood» post removed"],
  "hood.restore": ["إعادة منشور في حارتي", "«My neighbourhood» post restored"],
  "account.data_export": ["تنزيل بيانات الحساب", "Account data downloaded"],
  "account.deletion_requested": ["طلب حذف الحساب", "Account deletion requested"],
  "account.deletion_cancelled": ["إلغاء طلب حذف الحساب", "Account deletion cancelled"],
  "account.deleted": ["حذف الحساب", "Account deleted"],
  "account.name_changed": ["تغيير الاسم", "Name changed"],
  "admin.broadcast": ["إرسال إشعار جماعي", "Broadcast sent"],
  "admin.supplier_product.archive": ["أرشفة منتج مورّد من الإدارة", "Supplier product archived by staff"],
  "auth.bootstrap_admin": ["تعيين أول مدير", "First admin set"],
  "auth.phone_linked": ["ربط رقم هاتف", "Phone linked"],
  "auth.reauth": ["تأكيد الهوية", "Identity confirmed"],
  "auth.session_revoke": ["إنهاء جلسة جهاز", "Device signed out"],
  "auth.sessions_revoke_others": ["إنهاء الجلسات الأخرى", "Other devices signed out"],
  "auth.totp_enabled": ["تفعيل التحقق الثنائي", "Two-step verification on"],
  "auth.totp_disabled": ["إيقاف التحقق الثنائي", "Two-step verification off"],
  "session.start": ["تسجيل دخول", "Signed in"],
  "user.status": ["تغيير حالة المستخدم", "User status changed"],
  "user.joined": ["انضمام مستخدم جديد", "User joined"],
  "user.staff_role": ["تغيير دور موظف", "Staff role changed"],
  "user.note": ["ملاحظة داخلية", "Internal note"],
  "user.view_as": ["عرض الحساب كما يراه صاحبه", "Viewed as user"],
  "request.publish": ["نشر طلب", "Request published"], "request.published": ["نشر طلب", "Request published"],
  "request.admin_cancel": ["إيقاف طلب من الإدارة", "Request stopped by staff"],
  "request.recategorize": ["تصحيح تصنيف طلب", "Request category corrected"],
  "staff.note_add": ["إضافة ملاحظة داخلية", "Internal note added"],
  "staff.note_remove": ["حذف ملاحظة داخلية", "Internal note removed"],
  "support.canned_create": ["إنشاء رد جاهز", "Saved reply created"],
  "support.canned_update": ["تعديل رد جاهز", "Saved reply updated"],
  "admin.broadcast_scheduled": ["جدولة رسالة جماعية", "Broadcast scheduled"],
  "admin.broadcast_cancelled": ["إلغاء رسالة جماعية مجدولة", "Scheduled broadcast cancelled"],
  "admin.digest_sent": ["إرسال ملخص الإدارة", "Staff summary sent"],
  "settings.admin_digest": ["تغيير إعداد ملخص الإدارة", "Staff summary setting changed"],
  "verification.bulk_remind": ["تذكير جماعي بالتوثيق", "Bulk verification reminder"],
  "email.template_save": ["حفظ صياغة بريد", "Email wording saved"],
  "auth.totp_verified": ["تأكيد الدخول برمز التطبيق", "Sign-in confirmed with an app code"],
  "auth.totp_recovery_used": ["استخدام رمز استرداد", "Recovery code used"],
  "auth.totp_reset": ["إعادة ضبط التحقق بخطوتين لموظف", "Staff two-step verification reset"],
  "settings.staff_totp_required": ["تغيير إلزام الموظفين بالتحقق بخطوتين", "Staff two-step requirement changed"],
  "request.admin_invite": ["دعوة مزوّدين من الإدارة", "Providers invited by staff"],
  "request.question.ask": ["سؤال على طلب", "Question asked"], "request.question.hide": ["إخفاء سؤال", "Question hidden"],
  "quote.submitted": ["إرسال عرض سعر", "Offer submitted"], "quote.withdraw": ["سحب عرض", "Offer withdrawn"],
  "quote.final_offer": ["عرض نهائي", "Final offer"], "quote.final_round.open": ["فتح جولة العرض النهائي", "Final round opened"], "quote.final_round.cancel": ["إلغاء جولة العرض النهائي", "Final round cancelled"],
  "award.create": ["ترسية", "Award"], "award.cancel": ["إلغاء ترسية", "Award cancelled"],
  "settings.save": ["حفظ إعدادات المنصة", "Platform settings saved"],
  "flag.set": ["تغيير علم ميزة", "Feature flag changed"],
  "cms.update": ["تعديل صفحة محتوى", "Content page edited"],
  "announcement.update": ["تعديل إعلان المنصة", "Announcement edited"],
  "terms.accept": ["قبول الشروط", "Terms accepted"],
  "email.unsubscribe": ["إلغاء الاشتراك في البريد", "Email unsubscribe"],
  "identity.reveal": ["كشف بيانات التواصل بعد الترسية", "Contact details revealed"],
  "message.contact_blocked": ["حجب بيانات تواصل في رسالة", "Contact details blocked in message"],
};

const RECORD: Record<string, [string, string]> = {
  account: ["الحساب", "Account"], admin: ["الإدارة", "Admin"], announcement: ["الإعلان", "Announcement"], approval: ["الموافقة", "Approval"],
  attachment: ["مرفق", "Attachment"], auction: ["مزاد", "Auction"], auth: ["الدخول", "Sign-in"], award: ["الترسية", "Award"], building: ["البناية", "Building"],
  catalog: ["التصنيفات", "Catalog"], change: ["طلب تغيير", "Change order"], cms: ["المحتوى", "Content"], contract: ["العقد", "Contract"],
  conversation: ["محادثة", "Conversation"], delivery: ["التسليم", "Delivery"], dispute: ["نزاع", "Dispute"], email: ["البريد", "Email"], error: ["خطأ", "Error"],
  favorite: ["المفضلة", "Favourite"], flag: ["علم ميزة", "Flag"], group: ["طلب جماعي", "Group request"], identity: ["الهوية", "Identity"], invoice: ["فاتورة", "Invoice"],
  maintenance: ["الصيانة", "Maintenance"], matching: ["المطابقة", "Matching"], message: ["رسالة", "Message"], milestone: ["مرحلة", "Milestone"],
  moderation: ["الإشراف", "Moderation"], org: ["الشركة", "Company"], organization: ["الشركة", "Company"], outbox: ["الإرسال", "Outbox"], package: ["باقة", "Package"],
  payment: ["دفعة", "Payment"], payment_stage: ["مرحلة دفع", "Payment stage"], pdf: ["ملف PDF", "PDF"], project: ["مشروع", "Project"], provider: ["المزوّد", "Provider"],
  provider_exclusion: ["قائمة الاستبعاد", "Exclusion list"], quote: ["عرض سعر", "Offer"], refund: ["استرداد", "Refund"], request: ["طلب", "Request"],
  request_template: ["قالب طلب", "Request template"], return: ["إرجاع", "Return"], review: ["تقييم", "Review"], session: ["جلسة", "Session"], settings: ["الإعدادات", "Settings"],
  supplier: ["المورّد", "Supplier"], tender: ["مناقصة", "Tender"], terms: ["الشروط", "Terms"], ticket: ["تذكرة دعم", "Ticket"], user: ["المستخدم", "User"],
  verification: ["التوثيق", "Verification"], verification_document: ["وثيقة توثيق", "Verification document"], visit: ["زيارة موقع", "Site visit"], warranty: ["الضمان", "Warranty"],
};

const VERB: Record<string, [string, string]> = {
  create: ["إنشاء", "created"], update: ["تعديل", "updated"], save: ["حفظ", "saved"], delete: ["حذف", "deleted"], remove: ["إزالة", "removed"], add: ["إضافة", "added"],
  approve: ["موافقة", "approved"], approved: ["موافقة", "approved"], reject: ["رفض", "rejected"], rejected: ["رفض", "rejected"], publish: ["نشر", "published"],
  cancel: ["إلغاء", "cancelled"], close: ["إغلاق", "closed"], open: ["فتح", "opened"], submit: ["إرسال", "submitted"], submitted: ["إرسال", "submitted"],
  accept: ["قبول", "accepted"], sign: ["توقيع", "signed"], resolve: ["حل", "resolved"], resolved: ["حل", "resolved"], respond: ["رد", "responded"], report: ["بلاغ", "reported"],
  upload: ["رفع ملف", "uploaded"], access: ["فتح ملف", "opened"], document_access: ["فتح وثيقة", "document opened"], remind: ["تذكير", "reminded"], renewal_reminder: ["تذكير بالتجديد", "renewal reminder"],
  join: ["انضمام", "joined"], leave: ["مغادرة", "left"], share: ["مشاركة", "shared"], invite: ["دعوة", "invited"], book: ["حجز", "booked"], release: ["إلغاء حجز", "released"],
  extend: ["تمديد", "extended"], extension: ["تمديد", "extended"], bid: ["مزايدة", "bid"], withdraw: ["سحب", "withdrawn"], withdrawal: ["طلب انسحاب", "withdrawal"],
  merge: ["دمج", "merged"], rename: ["إعادة تسمية", "renamed"], reorder: ["إعادة ترتيب", "reordered"], link: ["ربط", "linked"], archive: ["أرشفة", "archived"], use: ["استخدام", "used"],
  status: ["تغيير الحالة", "status changed"], logo: ["الشعار", "logo"], avatar: ["الصورة", "photo"], retry: ["إعادة محاولة", "retried"], propose: ["اقتراح", "proposed"],
  complete: ["إكمال", "completed"], start: ["بدء", "started"], scheduled: ["جدولة", "scheduled"], receive: ["استلام", "received"], request: ["طلب", "requested"],
  dispatch: ["شحن", "dispatched"], set: ["تعيين", "set"], ack: ["اطلاع", "acknowledged"], issue: ["إصدار", "issued"], overdue: ["تأخر", "overdue"], due: ["استحقاق", "due"],
  credit_note: ["إشعار دائن", "credit note"], expired: ["انتهاء", "expired"], licence_expired: ["انتهاء الرخصة", "licence expired"], hide: ["إخفاء", "hidden"],
  verified: ["قبول", "approved"], needs_info: ["طلب معلومات", "info requested"], suspended: ["إيقاف", "suspended"], active: ["تفعيل", "activated"],
  dismissed: ["تجاهل", "dismissed"], escalated: ["تصعيد", "escalated"], ignored: ["تجاهل", "ignored"], fixed: ["إصلاح", "fixed"], callout: ["استدعاء طارئ", "call-out"],
  bootstrap_admin: ["تعيين أول مدير", "first admin"], rules_update: ["تعديل القواعد", "rules updated"], final_offer: ["عرض نهائي", "final offer"],
};

export function auditActionLabel(action: string, L: L): string {
  const exact = EXACT[action];
  if (exact) return L(exact[0], exact[1]);
  const parts = action.split(".");
  const rec = RECORD[parts[0]];
  const verbs = parts.slice(1).map((p) => VERB[p]).filter(Boolean) as Array<[string, string]>;
  const middle = parts.slice(1, -1).map((p) => RECORD[p] ?? null).filter(Boolean) as Array<[string, string]>;
  if (!rec && !verbs.length) return action;
  const ar = [verbs.at(-1)?.[0], ...middle.map((m) => m[0]), rec?.[0]].filter(Boolean).join(" ");
  const en = [rec?.[1], ...middle.map((m) => m[1].toLowerCase()), verbs.at(-1)?.[1]].filter(Boolean).join(" ");
  return L(ar || action, en || action);
}

export function auditRecordLabel(entityType: string, L: L): string {
  const r = RECORD[entityType] ?? RECORD[entityType.replace(/s$/, "")];
  return r ? L(r[0], r[1]) : entityType;
}
