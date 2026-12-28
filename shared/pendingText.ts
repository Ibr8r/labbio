/**
 * What each "waiting for you" item is called and what its button says. One list for the site and the phone app.
 * Pure: no imports from the server or the page.
 */
export type PendingText = { meta?: Record<string, unknown> };
type L = (ar: string, en: string) => string;
type Entry = { label: (L: L, i: PendingText) => string; action: (L: L, i?: PendingText) => string };

export const PENDING_TEXT = {
  sign_contract: { label: (L) => L("عقد بانتظار توقيعك", "Contract awaiting your signature"), action: (L) => L("مراجعة وتوقيع", "Review & sign") },
  decide_offers: { label: (L, i) => L(`انتهى استقبال العروض — بانتظار قرارك (${i.meta?.offers ?? ""})`, `Offers closed — awaiting your decision (${i.meta?.offers ?? ""})`), action: (L) => L("مقارنة وترسية", "Compare & award") },
  award_remaining: { label: (L, i) => L(`بنود لم تُرسَ بعد (${i.meta?.items ?? ""}) — رسِّها أو أنهِها دون ترسية`, `Items not awarded yet (${i.meta?.items ?? ""}) — award or end them`), action: (L) => L("قرار البنود الباقية", "Decide the remaining items") },
  accept_delivery: { label: (L) => L("سلّم المزود العمل — راجع واقبل", "Work delivered — review and accept"), action: (L) => L("مراجعة التسليم", "Review delivery") },
  accept_milestone: { label: (L, i) => L(`أنجز المزود مرحلة من العمل — راجعها واقبلها (${i.meta?.count ?? ""})`, `The provider finished a milestone — review and accept it (${i.meta?.count ?? ""})`), action: (L) => L("مراجعة المرحلة", "Review milestone") },
  redo_milestone: { label: (L, i) => L(`أعاد العميل مرحلة لاستكمال العمل (${i.meta?.count ?? ""})`, `The client sent a milestone back for more work (${i.meta?.count ?? ""})`), action: (L) => L("عرض السبب", "See the reason") },
  submit_delivery: { label: (L) => L("قُبلت كل المراحل — قدّم مستند التسليم", "All milestones accepted — submit the delivery document"), action: (L) => L("تقديم التسليم", "Submit delivery") },
  approve_plan: { label: (L) => L("خطة صيانة بانتظار موافقتك", "Maintenance plan awaiting approval"), action: (L) => L("مراجعة الخطة", "Review plan") },
  confirm_visit: { label: (L, i) => L(`زيارة الصيانة #${i.meta?.seq ?? ""} تمت — أكّدها`, `Maintenance visit #${i.meta?.seq ?? ""} done — confirm it`), action: (L) => L("تأكيد", "Confirm") },
  // a payment claim (LAB-PAY) is not a tax invoice (LAB-INV): each is named for what it is
  pay_invoice: { label: (L, i) => i.meta?.docType === "payment_claim" ? (i.meta?.overdue ? L("مطالبة دفع متأخرة", "Overdue payment claim") : L("مطالبة دفع بانتظار السداد", "Payment claim to pay")) : i.meta?.overdue ? L("فاتورة متأخرة", "Overdue invoice") : L("فاتورة بانتظار الدفع", "Invoice to pay"), action: (L, i) => i?.meta?.docType === "payment_claim" ? L("عرض المطالبة", "View claim") : L("عرض الفاتورة", "View invoice") },
  final_offer: { label: (L) => L("دعوة لتقديم عرض نهائي", "Invited to give a final offer"), action: (L) => L("تقديم العرض النهائي", "Give final offer") },
  warranty_claim: { label: (L, i) => i.meta?.status === "accepted" ? L("طلب ضمان قبلته ينتظر المعالجة", "A warranty claim you accepted awaits the fix") : L("العميل أبلغ عن مشكلة ضمن الضمان", "The client reported a problem under warranty"), action: (L) => L("فتح طلب الضمان", "Open warranty claim") },
  confirm_warranty_fix: { label: (L) => L("المزوّد عالج مشكلة الضمان — أكّد من فضلك", "The provider fixed a warranty problem — please confirm"), action: (L) => L("تأكيد المعالجة", "Confirm the fix") },
  extend_quote: { label: (L) => L("المشتري يطلب تمديد صلاحية عرضك", "The buyer asks you to extend your offer"), action: (L) => L("تمديد العرض", "Extend offer") },
  reconfirm_quote: { label: (L) => L("تغيّر الطلب — أعد تأكيد عرضك", "Request changed — reconfirm your offer"), action: (L) => L("مراجعة العرض", "Review offer") },
  start_work: { label: (L) => L("العقد ساري — ابدأ العمل", "Contract active — start work"), action: (L) => L("فتح المشروع", "Open project") },
  visit_due: { label: (L, i) => i.meta?.returned ? L(`أعاد العميل الزيارة #${i.meta?.seq ?? ""}`, `Client sent visit #${i.meta?.seq ?? ""} back`) : i.meta?.missed ? L(`زيارة الصيانة #${i.meta?.seq ?? ""} فائتة`, `Maintenance visit #${i.meta?.seq ?? ""} missed`) : L(`زيارة صيانة #${i.meta?.seq ?? ""} قريبة`, `Maintenance visit #${i.meta?.seq ?? ""} coming up`), action: (L) => L("تسجيل الزيارة", "Record visit") },
  callout: { label: (L, i) => i.meta?.missed ? L("فات موعد الاستجابة لطلب طارئ", "Emergency call-out response missed") : L("طلب صيانة طارئ", "Emergency call-out"), action: (L) => L("الاستجابة", "Respond") },
  plan_declined: { label: (L) => L("رفض العميل خطة الصيانة — عدّلها", "Client declined the maintenance plan — adjust it"), action: (L) => L("اقتراح من جديد", "Propose again") },
  no_offers: { label: (L) => L("طلبك لم يصله عرض بعد — وسّعه", "No offers yet — widen your request"), action: (L) => L("تحسين الطلب", "Improve request") },
  propose_plan: { label: (L) => L("خدمة دورية — اقترح خطة الصيانة (الزيارات والمدة والفوترة)", "Recurring service — propose the maintenance plan (visits, term, billing)"), action: (L) => L("اقتراح الخطة", "Propose plan") },
  answer_questions: { label: (L, i) => L(`أسئلة المزوّدين بانتظار جوابك (${i.meta?.count ?? ""})`, `Provider questions awaiting your answer (${i.meta?.count ?? ""})`), action: (L) => L("الإجابة", "Answer") },
  tender_applications: { label: (L, i) => L(`طلبات تأهيل بانتظار قرارك في المناقصة (${i.meta?.count ?? ""})`, `Tender applications awaiting your decision (${i.meta?.count ?? ""})`), action: (L) => L("مراجعة الطلبات", "Review applications") },
  tender_bonds: { label: (L, i) => L(`ضمانات عطاء بانتظار المراجعة (${i.meta?.count ?? ""})`, `Bid bonds awaiting review (${i.meta?.count ?? ""})`), action: (L) => L("مراجعة الضمانات", "Review bonds") },
  tender_coi: { label: (L) => L("لجنة المناقصة: قدّم إقرار تضارب المصالح", "Tender committee: submit your conflict-of-interest declaration"), action: (L) => L("تقديم الإقرار", "Declare") },
  tender_score: { label: (L, i) => L(`عروض بانتظار تقييمك الفني (${i.meta?.count ?? ""})`, `Offers awaiting your technical score (${i.meta?.count ?? ""})`), action: (L) => L("التقييم", "Score") },
  tender_addendum: { label: (L, i) => L(`ملحق مناقصة يحتاج إقرارك بالاطلاع (${i.meta?.count ?? ""})`, `Tender addendum needs your acknowledgement (${i.meta?.count ?? ""})`), action: (L) => L("الاطلاع والإقرار", "Acknowledge") },
  tender_bond_due: { label: (L) => L("المناقصة تتطلب ضمان عطاء قبل إرسال العرض", "The tender needs a bid bond before you submit"), action: (L) => L("تسجيل الضمان", "Record bond") },
  approve_request: { label: (L) => L("طلب بانتظار موافقتك", "Request awaiting your approval"), action: (L) => L("مراجعة والموافقة", "Review & approve") },
  invoice_period: { label: (L, i) => L(`فترة الصيانة #${i.meta?.period ?? ""} جاهزة للفوترة`, `Maintenance period #${i.meta?.period ?? ""} ready to invoice`), action: (L) => L("إصدار الفاتورة", "Issue invoice") },
  approve_change: { label: (L) => L("أمر تغيير بانتظار موافقتك", "A change order awaits your approval"), action: (L) => L("مراجعة التغيير", "Review change") },
  confirm_payment: { label: (L) => L("دفعة أبلغ عنها الطرف الآخر — أكّد استلامها", "A payment was reported — confirm it"), action: (L) => L("تأكيد الدفعة", "Confirm payment") },
  leave_review: { label: (L) => L("اكتمل العمل — شاركنا تقييمك", "Work completed — leave your review"), action: (L) => L("التقييم", "Review") },
  decide_return: { label: (L) => L("طلب إرجاع بانتظار قرارك", "A return request awaits your decision"), action: (L) => L("مراجعة الإرجاع", "Review return") },
  claim_stage: { label: (L, i) => L(`الدفعة ${i.meta?.seq ?? ""} «${i.meta?.label ?? ""}» مستحقة: أصدر مطالبتها`, `Payment stage ${i.meta?.seq ?? ""} "${i.meta?.label ?? ""}" is due: claim it`), action: (L) => L("إصدار المطالبة", "Issue claim") },
} satisfies Record<string, Entry>;
