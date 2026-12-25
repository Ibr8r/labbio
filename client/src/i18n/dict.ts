/** Central bilingual dictionary. Keys use dot notation; pages may use L(ar, en) for one-off strings. */
type Row = readonly [string, string];
const R: Row[] = [
  // app / nav
  ["app.tagline", "اطلب ما تحتاجه، ودع المحترفين يتنافسون لخدمتك"],
  ["app.taglineEn", "Tell us what you need. Let professionals compete for your business."],
  ["app.name", "LabiBid"],
  ["nav.home", "الرئيسية"], ["nav.categories", "الخدمات"], ["nav.howItWorks", "كيف تعمل"], ["nav.forBusiness", "للشركات"], ["nav.forProviders", "للمزودين"], ["nav.help", "المساعدة"], ["nav.faq", "الأسئلة الشائعة"],
  ["nav.login", "تسجيل الدخول"], ["nav.logout", "تسجيل الخروج"], ["nav.postRequest", "اطلب خدمة"], ["nav.myAccount", "حسابي"], ["nav.workspaces", "المساحات"],
  ["ws.buyer", "مشتري"], ["ws.provider", "مزود خدمة"], ["ws.company", "شركة"], ["ws.admin", "الإدارة"],
  ["ws.supplier", "التاجر والمورّد"],
  ["nav.dashboard", "لوحة التحكم"], ["nav.neighbourhood", "حارتي"], ["nav.campaigns", "حملات المواسم"], ["nav.requests", "طلباتي"], ["nav.opportunities", "الفرص"], ["nav.offers", "العروض"], ["nav.auctions", "المزادات"], ["nav.quotes", "عروضي"], ["nav.sourcing", "التوريد والتعاقد من الباطن"], ["nav.pending", "بانتظارك"], ["nav.pendingShort", "بانتظارك"], ["nav.requestsShortCo", "الطلبات"], ["nav.ordersShort", "الطلبات"], ["nav.catalogShort", "المنتجات"], ["nav.forSuppliers", "للموردين والتجار"], ["nav.dashboardShort", "الرئيسية"], ["nav.opportunitiesShort", "الفرص"], ["nav.projects", "المشاريع"], ["nav.warranties", "ضماناتي"], ["nav.sites", "مواقعي"], ["nav.packages", "باقاتي"], ["nav.packagesBrowse", "باقات بسعر ثابت"], ["nav.contracts", "العقود"], ["nav.contractsLpo", "العقود وأوامر الشراء"], ["nav.invoices", "الفواتير"], ["nav.spendReport", "تقرير الإنفاق"], ["nav.tenders", "المناقصات"], ["nav.messages", "الرسائل"], ["nav.aiAdmin", "الذكاء الاصطناعي"], ["nav.notifications", "الإشعارات"], ["nav.disputes", "النزاعات"], ["nav.support", "الدعم"], ["nav.profile", "الملف الشخصي"], ["nav.specialties", "التخصصات والتغطية"], ["nav.companyProfile", "ملف المنشأة والتوثيق"], ["nav.verification", "التوثيق"], ["nav.newAccounts", "الحسابات الجديدة"], ["nav.accountSettings", "الملف والإعدادات"], ["nav.moneyHub", "العقود والفواتير"], ["nav.money", "المال"], ["nav.oppsHub", "الفرص والمزادات"], ["nav.teamHub", "الفريق والموافقات"], ["nav.quotesHub", "عروضي ومشاريعي"], ["nav.store", "المتجر"], ["nav.ordersHub", "الطلبات والمرتجعات"], ["nav.helpHub", "المساعدة والدعم"], ["nav.settingsAll", "الإعدادات"], ["e.org.openLimit", "المنشآت غير الموثّقة يمكنها إبقاء {n} طلبات مفتوحة كحد أقصى في وقت واحد. وثّق المنشأة لإزالة هذا الحد، أو احفظ الطلب مسودة."], ["e.org.renewFirst", "توثيق المنشأة منتهٍ أو مرفوض. جدّده من صفحة «التوثيق» قبل النشر باسم المنشأة، أو احفظ الطلب مسودة."], ["e.org.suspended", "المنشأة موقوفة. تواصل مع الدعم."], ["e.verifyToQuote", "يجب توثيق حسابك قبل تقديم العروض. ارفع المستندات من صفحة «التوثيق»."], ["e.pickSubcategory", "التصنيف المختار عام جداً. اختر تصنيفاً فرعياً أو خدمة محددة من «تصنيف آخر»."],
  ["nav.organization", "الشركة"], ["nav.members", "الأعضاء"], ["nav.branches", "الفروع"], ["nav.branchesCost", "الفروع ومراكز التكلفة"], ["nav.approvals", "الموافقات"], ["nav.reports", "التقارير"], ["nav.supplierCatalog", "المنتجات والأسعار"], ["nav.inventory", "المخزون والمستودعات"], ["nav.orders", "الطلبات والتسليم"], ["nav.returns", "المرتجعات"], ["nav.staff", "الموظفون والصلاحيات"], ["nav.addAccount", "إضافة نوع حساب"],
  ["nav.users", "المستخدمون"], ["nav.catalog", "الكتالوج"], ["nav.moderation", "الإشراف"], ["nav.tickets", "تذاكر الدعم"], ["nav.audit", "سجل التدقيق"], ["nav.flags", "أعلام الميزات"], ["nav.settings", "الإعدادات"], ["nav.staffSecurity", "أمان الموظف"], ["nav.cms", "المحتوى"],
  ["nav.adminRequests", "الطلبات والمزادات"], ["nav.organizations", "الشركات والموردون"], ["nav.operations", "العمليات والسوق"],
  ["nav.broadcast", "الإشعارات الجماعية"], ["nav.errors", "أخطاء المستخدمين"],
  ["nav.more", "المزيد"],
  // common actions
  ["a.save", "حفظ"], ["a.cancel", "إلغاء"], ["a.close", "إغلاق"], ["a.confirm", "تأكيد"], ["a.delete", "حذف"], ["a.edit", "تعديل"], ["a.back", "رجوع"], ["a.next", "التالي"], ["a.prev", "السابق"], ["a.submit", "إرسال"], ["a.search", "بحث"], ["a.filter", "تصفية"], ["a.reset", "إعادة"], ["a.export", "تصدير CSV"], ["a.retry", "إعادة المحاولة"], ["a.view", "عرض"], ["a.details", "التفاصيل"], ["a.continue", "متابعة"], ["a.yes", "نعم"], ["a.no", "لا"], ["a.loading", "جارٍ التحميل…"], ["a.optional", "اختياري"], ["a.required", "مطلوب"], ["a.all", "الكل"], ["a.none", "لا شيء"], ["a.download", "تنزيل"], ["a.upload", "رفع ملف"], ["a.send", "إرسال"], ["a.open", "فتح"], ["a.copy", "نسخ"], ["a.total", "الإجمالي"], ["a.status", "الحالة"], ["a.date", "التاريخ"], ["a.actions", "إجراءات"], ["a.noData", "لا توجد بيانات بعد"], ["a.showing", "عرض"], ["a.of", "من"], ["a.results", "نتيجة"], ["a.saved", "تم الحفظ"], ["a.done", "تم"], ["a.readMore", "اقرأ المزيد"], ["a.apply", "تطبيق"], ["a.approve", "موافقة"], ["a.reject", "رفض"], ["a.sign", "توقيع"], ["a.print", "طباعة / PDF"], ["a.invite", "دعوة"], ["a.remove", "إزالة"], ["a.learnMore", "اعرف المزيد"], ["a.page", "صفحة"], ["a.award", "ترسية العرض"], ["a.description", "الوصف"],
  // errors / states
  ["e.generic", "حدث خطأ غير متوقع. حاول مرة أخرى."], ["e.notFound", "لم نجد هذه الصفحة."], ["e.notFoundTitle", "الصفحة غير موجودة"], ["e.forbidden", "لا تملك صلاحية لهذا الإجراء."], ["e.loginRequired", "سجّل الدخول للمتابعة."], ["e.emptyTitle", "لا يوجد شيء هنا بعد"], ["e.emptyHint", "ستظهر المحتويات هنا عند توفرها."],
  ["e.tooMany", "محاولات كثيرة، انتظر قليلاً."], ["e.fields", "أكمل الحقول المطلوبة."], ["e.server", "تعذر الاتصال بالخادم."], ["e.loadFailed", "تعذر تحميل البيانات."],
  // auth / onboarding
  ["auth.title", "سجّل الدخول إلى لبيبد"], ["auth.subtitle", "ادخل إلى لبيبد برمز لمرة واحدة، دون كلمة مرور."], ["auth.providersNote", "Google وApple وUAE PASS معطلة: تتطلب مزودي هوية ومفاتيح وتكاملات قانونية خارجية."], ["auth.demo", "تسجيل دخول تجريبي (بيئة التطوير فقط)"],
  ["onb.buyerTitle", "أخبرنا عن نفسك"], ["onb.providerTitle", "أنشئ ملف مزود الخدمة"],
  // request statuses
  ["st.request.draft", "مسودة"], ["st.request.pending_approval", "بانتظار الموافقة"], ["st.request.published", "منشور"], ["st.request.closed", "مغلق للعروض"], ["st.request.awarded", "تمت الترسية"], ["st.request.partially_awarded", "ترسية جزئية"], ["st.request.no_award", "بدون ترسية"], ["st.request.in_progress", "قيد التنفيذ"], ["st.request.completed", "مكتمل"], ["st.request.cancelled", "ملغى"], ["st.request.expired", "منتهي"], ["st.request.disputed", "نزاع"],
  // quote statuses
  ["st.quote.draft", "مسودة"], ["st.quote.submitted", "مُقدَّم"], ["st.quote.revised", "معدّل"], ["st.quote.withdrawn", "مسحوب"], ["st.quote.shortlisted", "في القائمة المختصرة"], ["st.quote.accepted", "مقبول"], ["st.quote.rejected", "غير مختار"], ["st.quote.expired", "منتهي الصلاحية"],
  // project statuses
  ["st.project.awaiting_confirmation", "بانتظار التأكيد"], ["st.project.scheduled", "مجدول"], ["st.project.in_progress", "قيد التنفيذ"], ["st.project.awaiting_acceptance", "بانتظار القبول"], ["st.project.completed", "مكتمل"], ["st.project.cancelled", "ملغى"], ["st.project.disputed", "نزاع"],
  // contract / invoice
  ["st.contract.draft", "مسودة"], ["st.contract.issued", "صادر"], ["st.contract.signed_buyer", "وقّع العميل"], ["st.contract.signed_provider", "وقّع المزود"], ["st.contract.active", "نشط"], ["st.contract.completed", "مكتمل"], ["st.contract.cancelled", "ملغى"], ["st.contract.disputed", "نزاع"],
  ["st.invoice.draft", "مسودة"], ["st.invoice.issued", "صادرة"], ["st.invoice.pending", "معلّقة"], ["st.invoice.partially_paid", "مدفوعة جزئياً"], ["st.invoice.paid", "مدفوعة"], ["st.invoice.overdue", "متأخرة"], ["st.invoice.failed", "فشلت"], ["st.invoice.refunded", "مستردة"], ["st.invoice.cancelled", "ملغاة"],
  ["st.payment.reported", "مُبلَّغ عنها"], ["st.payment.pending_confirmation", "بانتظار التأكيد"], ["st.payment.confirmed", "مؤكدة"], ["st.refund.pending", "بانتظار تأكيد العميل"], ["st.refund.processed", "مؤكد من العميل"], ["st.refund.rejected", "رفضه العميل"], ["st.payment.failed", "لم تؤكد"], ["st.payment.refunded", "مستردة"],
  ["st.verif.not_submitted", "لم يُقدَّم"], ["st.verif.pending", "قيد المراجعة"], ["st.verif.needs_information", "مطلوب معلومات"], ["st.verif.verified", "موثّق"], ["st.verif.rejected", "مرفوض"], ["st.verif.suspended", "موقوف"], ["st.verif.expired", "منتهي"],
  ["st.dispute.open", "مفتوح"], ["st.dispute.under_review", "قيد المراجعة"], ["st.dispute.awaiting_response", "بانتظار الرد"], ["st.dispute.resolved_buyer", "حُلّ لصالح العميل"], ["st.dispute.resolved_provider", "حُلّ لصالح المزود"], ["st.dispute.resolved_split", "حُلّ بالتسوية"], ["st.dispute.cancelled", "ملغى"], ["st.dispute.escalated", "مُصعَّد"],
  ["st.ticket.open", "مفتوحة"], ["st.ticket.in_progress", "قيد المعالجة"], ["st.ticket.pending_user", "بانتظار المستخدم"], ["st.ticket.resolved", "محلولة"], ["st.ticket.closed", "مغلقة"],
  ["st.auction.scheduled", "مجدول"], ["st.auction.running", "جارٍ"], ["st.auction.closed", "منتهٍ"], ["st.auction.cancelled", "ملغى"],
  // enums
  ["type.service", "خدمة"], ["type.recurring", "خدمة دورية"], ["type.supply", "توريد"], ["type.rental", "إيجار"], ["type.multiphase", "متعدد المراحل"], ["type.tender", "منافسة"], ["type.rfi", "طلب معلومات"], ["type.rfq", "طلب عرض سعر"], ["type.rfp", "طلب عرض فني/مالي"],
  ["mode.rfq", "عروض أسعار"], ["mode.auction", "مزاد عكسي"], ["mode.sealed", "مزايدة مغلقة"],
  ["urg.low", "منخفضة"], ["urg.normal", "عادية"], ["urg.high", "عاجلة"],
  ["exec.onsite", "في الموقع"], ["exec.remote", "عن بُعد"], ["exec.hybrid", "مختلط"],
  ["vis.public", "عام"], ["vis.invited", "بالدعوة"], ["vis.approved_suppliers", "موردون معتمدون"],
  // privacy
  ["p.sealed", "مزايدة مغلقة: الأسعار والتفاصيل مخفية حتى الإغلاق الرسمي."], ["p.anonymous", "هوية مقدم الخدمة مخفية حتى الترسية."], ["p.contactFilter", "لأمانك، تُحذف أرقام الهواتف والبريد والروابط قبل الترسية."], ["p.notCheapest", "لا يلزمك اختيار الأرخص؛ اختر ما يناسبك."],
  ["p.identityRevealed", "تم كشف الهوية بعد الترسية بين الطرفين فقط."],
  // money
  ["m.total", "الإجمالي"], ["m.subtotal", "المجموع قبل الضريبة"], ["m.tax", "الضريبة"], ["m.discount", "الخصم"], ["m.transport", "النقل"], ["m.installation", "التركيب"], ["m.vat", "ضريبة القيمة المضافة"], ["m.taxExcl", "السعر لا يشمل الضريبة"], ["m.taxIncl", "السعر شامل الضريبة"], ["m.currency", "العملة"], ["m.budget", "الميزانية"], ["m.taxNote", "يُحسب من قواعد الضريبة المُهيأة (5% للإمارات) ويُعدّ للبنود."],
  ["m.noFunds", "لا تحتفظ لبيبد بالأموال ولا تعالج المدفوعات. ادفع للمزود مباشرة."], ["m.noTaxInvoice", "لبيبد لا تُصدر فاتورة ضريبية؛ الفاتورة الضريبية الرسمية يصدرها الطرف المسؤول قانونياً."],
  // units
  ["u.perDay", "يوم"], ["u.month", "شهر"], ["u.year", "سنة"], ["u.days", "أيام"], ["u.hours", "ساعات"], ["u.min", "دقيقة"],
  ["t.now", "الآن"], ["t.today", "اليوم"], ["t.tomorrow", "غداً"],
  // flags
  ["flags.off", "معطلة"], ["flags.on", "مفعّلة"], ["flags.free", "المنصة مجانية عند الإطلاق: لا عمولة إلزامية ولا رسوم خفية."],
  ["legal.draft", "نص قانوني مبدئي يحتاج مراجعة مختص قبل النشر."],
  ["legal.reviewed", "تمت المراجعة"],
  // data table
  ["dt.searchPlaceholder", "ابحث…"], ["dt.noMatch", "لا توجد نتائج مطابقة"], ["dt.rows", "صفوف"], ["dt.exported", "تم تصدير الملف"], ["dt.perPage", "لكل صفحة"],
  // support/disputes
  ["d.open", "فتح نزاع"], ["d.respond", "رد"], ["d.evidence", "الأدلة"], ["d.reason", "السبب"], ["d.description", "الوصف"],
  ["r.rating", "التقييم"], ["r.reviews", "التقييمات"], ["r.completed", "مشاريع مكتملة"], ["r.experience", "سنوات الخبرة"], ["r.noReviews", "لا تقييمات بعد"], ["r.reply", "رد"],
  // provider
  ["pv.verifiedOnly", "المزودون الموثّقون فقط يمكنهم تقديم العروض."], ["pv.quoteCta", "قدّم عرضك"], ["pv.download", "تنزيل العرض PDF"],
  // admin
  ["ad.liveData", "كل الأرقام محسوبة مباشرة من قاعدة البيانات."], ["ad.reason", "سبب الإجراء (إلزامي للتدقيق)"], ["ad.externalReq", "متطلبات خارجية"],
  // footer
  ["f.rights", "جميع الحقوق محفوظة"], ["f.langs", "اللغة"], ["f.theme", "المظهر"], ["f.legal", "الشروط والخصوصية"], ["f.noClaims", "لا توجد ادعاءات عن ملكية النطاق أو العلامة التجارية."],
  ["f.disclaimer", "لبيبد منصة وساطة رقمية: لا طرف في العقود ولا تحتفظ بالأموال ولا تُصدر فواتير ضريبية."],
];

const AR = new Map<string, string>();
const EN = new Map<string, string>();
for (const [k, ar] of R) AR.set(k, ar);
const EN_ROWS: Record<string, string> = {
  "app.tagline": "Tell us what you need. Let professionals compete for your business.",
  "app.taglineEn": "Tell us what you need. Let professionals compete for your business.",
  "app.name": "LabiBid",
  "nav.home": "Home", "nav.categories": "Services", "nav.howItWorks": "How it works", "nav.forBusiness": "For business", "nav.forProviders": "For providers", "nav.help": "Help", "nav.faq": "FAQ",
  "nav.login": "Sign in", "nav.logout": "Sign out", "nav.postRequest": "Post a request", "nav.myAccount": "My account", "nav.workspaces": "Workspaces",
  "ws.buyer": "Buyer", "ws.provider": "Provider", "ws.company": "Company", "ws.admin": "Admin",
  "ws.supplier": "Merchant & Supplier",
  "nav.dashboard": "Dashboard", "nav.neighbourhood": "My neighbourhood", "nav.campaigns": "Seasonal campaigns", "nav.requests": "My requests", "nav.opportunities": "Opportunities", "nav.offers": "Offers", "nav.auctions": "Auctions", "nav.quotes": "My quotes", "nav.sourcing": "Sourcing & subcontracting", "nav.pending": "Waiting for you", "nav.pendingShort": "To do", "nav.requestsShortCo": "Requests", "nav.ordersShort": "Orders", "nav.catalogShort": "Products", "nav.forSuppliers": "For suppliers & traders", "nav.dashboardShort": "Home", "nav.opportunitiesShort": "Jobs", "nav.projects": "Projects", "nav.warranties": "My warranties", "nav.sites": "My sites", "nav.packages": "My packages", "nav.packagesBrowse": "Fixed-price packages", "nav.contracts": "Contracts", "nav.contractsLpo": "Contracts & LPOs", "nav.invoices": "Invoices", "nav.spendReport": "Spend report", "nav.tenders": "Tenders", "nav.messages": "Messages", "nav.aiAdmin": "AI features", "nav.notifications": "Notifications", "nav.disputes": "Disputes", "nav.support": "Support", "nav.profile": "Profile", "nav.specialties": "Specialties & coverage", "nav.companyProfile": "Company profile & verification", "nav.verification": "Verification", "nav.newAccounts": "New accounts", "nav.accountSettings": "Profile & settings", "nav.moneyHub": "Contracts & invoices", "nav.money": "Money", "nav.oppsHub": "Opportunities & auctions", "nav.teamHub": "Team & approvals", "nav.quotesHub": "Quotes & projects", "nav.store": "Store", "nav.ordersHub": "Orders & returns", "nav.helpHub": "Help & support", "nav.settingsAll": "Settings", "e.org.openLimit": "Unverified companies can keep up to {n} requests open at a time. Verify the company to remove this limit, or save the request as a draft.", "e.org.renewFirst": "The company's verification has expired or was rejected. Renew it on the Verification page before publishing in the company's name, or save the request as a draft.", "e.org.suspended": "This company is suspended. Contact support.", "e.verifyToQuote": "Your account must be verified before you can submit offers. Upload your documents on the Verification page.", "e.pickSubcategory": "The chosen category is too broad. Pick a subcategory or a specific service under «Another category».",
  "nav.organization": "Organization", "nav.members": "Members", "nav.branches": "Branches", "nav.branchesCost": "Branches & cost centers", "nav.approvals": "Approvals", "nav.reports": "Reports", "nav.supplierCatalog": "Products & prices", "nav.inventory": "Inventory & warehouses", "nav.orders": "Orders & delivery", "nav.returns": "Returns", "nav.staff": "Staff & permissions", "nav.addAccount": "Add an account type",
  "nav.errors": "User errors", "nav.users": "Users", "nav.catalog": "Catalog", "nav.moderation": "Moderation", "nav.tickets": "Support tickets", "nav.audit": "Audit log", "nav.flags": "Feature flags", "nav.settings": "Settings", "nav.staffSecurity": "Staff security", "nav.cms": "Content",
  "nav.adminRequests": "Requests & auctions", "nav.organizations": "Companies & suppliers", "nav.operations": "Operations & market",
  "nav.broadcast": "Broadcast & banners",
  "nav.more": "More",
  "a.save": "Save", "a.cancel": "Cancel", "a.close": "Close", "a.confirm": "Confirm", "a.delete": "Delete", "a.edit": "Edit", "a.back": "Back", "a.next": "Next", "a.prev": "Previous", "a.submit": "Submit", "a.search": "Search", "a.filter": "Filter", "a.reset": "Reset", "a.export": "Export CSV", "a.retry": "Retry", "a.view": "View", "a.details": "Details", "a.continue": "Continue", "a.yes": "Yes", "a.no": "No", "a.loading": "Loading…", "a.optional": "Optional", "a.required": "Required", "a.all": "All", "a.none": "None", "a.download": "Download", "a.upload": "Upload file", "a.send": "Send", "a.open": "Open", "a.copy": "Copy", "a.total": "Total", "a.status": "Status", "a.date": "Date", "a.actions": "Actions", "a.noData": "Nothing here yet", "a.showing": "Showing", "a.of": "of", "a.results": "results", "a.saved": "Saved", "a.done": "Done", "a.readMore": "Read more", "a.apply": "Apply", "a.approve": "Approve", "a.reject": "Reject", "a.sign": "Sign", "a.print": "Print / PDF", "a.invite": "Invite", "a.remove": "Remove", "a.learnMore": "Learn more", "a.page": "Page", "a.award": "Award offer", "a.description": "Description",
  "e.generic": "Something went wrong. Please try again.", "e.notFound": "We couldn't find that page.", "e.notFoundTitle": "Page not found", "e.forbidden": "You do not have permission for this action.", "e.loginRequired": "Sign in to continue.", "e.emptyTitle": "Nothing here yet", "e.emptyHint": "Content will appear here when available.",
  "e.tooMany": "Too many attempts, please wait.", "e.fields": "Please fill the required fields.", "e.server": "Could not reach the server.", "e.loadFailed": "Could not load data.",
  "auth.title": "Sign in to LabiBid", "auth.subtitle": "Sign in to LabiBid with a one-time code — no password.", "auth.providersNote": "Google, Apple and UAE PASS are disabled: they require identity providers, keys and external legal integrations.", "auth.demo": "Demo sign-in (development only)",
  "onb.buyerTitle": "Tell us about you", "onb.providerTitle": "Create your provider profile",
  "st.request.draft": "Draft", "st.request.pending_approval": "Pending approval", "st.request.published": "Published", "st.request.closed": "Closed for offers", "st.request.awarded": "Awarded", "st.request.partially_awarded": "Partially awarded", "st.request.no_award": "No award", "st.request.in_progress": "In progress", "st.request.completed": "Completed", "st.request.cancelled": "Cancelled", "st.request.expired": "Expired", "st.request.disputed": "Disputed",
  "st.quote.draft": "Draft", "st.quote.submitted": "Submitted", "st.quote.revised": "Revised", "st.quote.withdrawn": "Withdrawn", "st.quote.shortlisted": "Shortlisted", "st.quote.accepted": "Accepted", "st.quote.rejected": "Not selected", "st.quote.expired": "Expired",
  "st.project.awaiting_confirmation": "Awaiting confirmation", "st.project.scheduled": "Scheduled", "st.project.in_progress": "In progress", "st.project.awaiting_acceptance": "Awaiting acceptance", "st.project.completed": "Completed", "st.project.cancelled": "Cancelled", "st.project.disputed": "Disputed",
  "st.contract.draft": "Draft", "st.contract.issued": "Issued", "st.contract.signed_buyer": "Signed by client", "st.contract.signed_provider": "Signed by provider", "st.contract.active": "Active", "st.contract.completed": "Completed", "st.contract.cancelled": "Cancelled", "st.contract.disputed": "Disputed",
  "st.invoice.draft": "Draft", "st.invoice.issued": "Issued", "st.invoice.pending": "Pending", "st.invoice.partially_paid": "Partially paid", "st.invoice.paid": "Paid", "st.invoice.overdue": "Overdue", "st.invoice.failed": "Failed", "st.invoice.refunded": "Refunded", "st.invoice.cancelled": "Cancelled",
  "st.payment.reported": "Reported", "st.payment.pending_confirmation": "Pending confirmation", "st.payment.confirmed": "Confirmed", "st.refund.pending": "Awaiting buyer confirmation", "st.refund.processed": "Confirmed by buyer", "st.refund.rejected": "Rejected by buyer", "st.payment.failed": "Not confirmed", "st.payment.refunded": "Refunded",
  "st.verif.not_submitted": "Not submitted", "st.verif.pending": "Pending review", "st.verif.needs_information": "Needs information", "st.verif.verified": "Verified", "st.verif.rejected": "Rejected", "st.verif.suspended": "Suspended", "st.verif.expired": "Expired",
  "st.dispute.open": "Open", "st.dispute.under_review": "Under review", "st.dispute.awaiting_response": "Awaiting response", "st.dispute.resolved_buyer": "Resolved for client", "st.dispute.resolved_provider": "Resolved for provider", "st.dispute.resolved_split": "Resolved by settlement", "st.dispute.cancelled": "Cancelled", "st.dispute.escalated": "Escalated",
  "st.ticket.open": "Open", "st.ticket.in_progress": "In progress", "st.ticket.pending_user": "Pending user", "st.ticket.resolved": "Resolved", "st.ticket.closed": "Closed",
  "st.auction.scheduled": "Scheduled", "st.auction.running": "Running", "st.auction.closed": "Ended", "st.auction.cancelled": "Cancelled",
  "type.service": "Service", "type.recurring": "Recurring service", "type.supply": "Supply", "type.rental": "Rental", "type.multiphase": "Multiphase", "type.tender": "Tender", "type.rfi": "RFI", "type.rfq": "RFQ", "type.rfp": "RFP",
  "mode.rfq": "Price quotes", "mode.auction": "Reverse auction", "mode.sealed": "Sealed bids", "urg.low": "Low", "urg.normal": "Normal", "urg.high": "Urgent",
  "exec.onsite": "On-site", "exec.remote": "Remote", "exec.hybrid": "Hybrid", "vis.public": "Public", "vis.invited": "Invited", "vis.approved_suppliers": "Approved suppliers",
  "p.sealed": "Sealed bidding: prices and details are hidden until the official close.", "p.anonymous": "The provider's identity is hidden until award.", "p.contactFilter": "For your safety, phone numbers, emails and links are removed before award.", "p.notCheapest": "You are not obliged to pick the cheapest offer; choose what suits you.", "p.identityRevealed": "Identities are revealed after award, to the two parties only.",
  "m.total": "Total", "m.subtotal": "Subtotal", "m.tax": "Tax", "m.discount": "Discount", "m.transport": "Transport", "m.installation": "Installation", "m.vat": "VAT", "m.taxExcl": "Excl. tax", "m.taxIncl": "Incl. tax", "m.currency": "Currency", "m.budget": "Budget", "m.taxNote": "Computed from configured tax rules (5% UAE), rounded per line.", "m.noFunds": "LabiBid does not hold funds or process payments. Pay the provider directly.", "m.noTaxInvoice": "LabiBid issues no tax invoice; the legally responsible party issues it.",
  "u.perDay": "day", "u.month": "month", "u.year": "year", "u.days": "days", "u.hours": "hours", "u.min": "min", "t.now": "just now", "t.today": "today", "t.tomorrow": "tomorrow",
  "flags.off": "Off", "flags.on": "On", "flags.free": "Free at launch: no mandatory commission, no hidden fees.", "legal.draft": "Draft legal text; needs professional review before launch.", "legal.reviewed": "Reviewed",
  "dt.searchPlaceholder": "Search…", "dt.noMatch": "No matching rows", "dt.rows": "rows", "dt.exported": "File exported", "dt.perPage": "per page",
  "d.open": "Open dispute", "d.respond": "Respond", "d.evidence": "Evidence", "d.reason": "Reason", "d.description": "Description",
  "r.rating": "Rating", "r.reviews": "Reviews", "r.completed": "Completed projects", "r.experience": "Years of experience", "r.noReviews": "No reviews yet", "r.reply": "Reply",
  "pv.verifiedOnly": "Only verified providers can submit offers.", "pv.quoteCta": "Submit your offer", "pv.download": "Download quotation PDF",
  "ad.liveData": "All numbers are computed live from the database.", "ad.reason": "Reason for the action (required for audit)", "ad.externalReq": "External requirements",
  "f.rights": "All rights reserved", "f.langs": "Language", "f.theme": "Theme", "f.legal": "Terms & privacy", "f.noClaims": "No claims about domain or trademark ownership.", "f.disclaimer": "LabiBid is a digital marketplace: it is not a party to contracts, holds no funds and issues no tax invoices.",
};
for (const [k, en] of Object.entries(EN_ROWS)) EN.set(k, en);
for (const [k, ar] of R) if (!EN.has(k)) EN.set(k, ar); // last resort: show the Arabic text only when no translation exists

export const dict = { ar: AR, en: EN } as const;
export type DictKey = string;
