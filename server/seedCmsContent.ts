/**
 * Initial bilingual CMS content. Legal / policy pages are DRAFTS for professional legal review
 * (needsLegalReview=true) and must not be presented as verified compliance or licensing.
 * Body format: a tiny markdown subset (## headings, "- " bullets, "1. " ordered, "**bold**", blank-line paragraphs).
 */
export type CmsSeedPage = { slug: string; kind: "legal" | "help" | "faq" | "page" | "policy"; titleAr: string; titleEn: string; bodyAr: string; bodyEn: string; sortOrder: number; needsLegalReview: boolean };

export const CMS_PAGES: CmsSeedPage[] = [
  {
    slug: "about", kind: "page", sortOrder: 1, needsLegalReview: false,
    titleAr: "عن labbio", titleEn: "About labbio",
    bodyAr: "## منصة المنافسة العكسية للخدمات والمشتريات\n\nفي labbio تنشر ما تحتاجه، ويصل إليك مقدمو الخدمات والموردون المؤهلون بعروض رسمية. تقارن السعر والجودة والمدة والضمان، وتختار ما يناسبك — ولا يلزمك اختيار الأرخص.\n\n- للأفراد: خدمات منزلية وإصلاحات ومناسبات.\n- للشركات: مشتريات وطلبات عرض سعر ومناقصات وترسيات جزئية.\n- لمقدمي الخدمات: فرص مطابقة لخبراتهم دون كشف بيانات العملاء الخاصة.\n\nنحمي هوية الطرفين قبل الترسية، ونحفظ سجلاً موثقاً لكل اتفاق. استخدام المنصة مجاني عند الإطلاق.",
    bodyEn: "## A reverse marketplace for services and procurement\n\nOn labbio you post what you need and qualified providers and suppliers come to you with formal quotations. Compare price, quality, timeline and warranty, and choose what fits — you are never obliged to pick the cheapest.\n\n- Individuals: home services, repairs and events.\n- Companies: procurement, RFQs, tenders and partial awards.\n- Providers: matched opportunities without exposing buyers' private data.\n\nWe protect both parties' identities before award and keep a documented record of every agreement. Using the platform is free at launch.",
  },
  {
    slug: "how-it-works", kind: "help", sortOrder: 2, needsLegalReview: false,
    titleAr: "كيف تعمل المنصة", titleEn: "How it works",
    bodyAr: "## انشر، استقبل العروض، قارن واختر، أنجز\n\n1. **انشر طلبك**: صف احتياجك واختر التصنيف والموقع والموعد النهائي. يمكنك البدء كزائر وحفظ مسودة.\n2. **استقبل العروض**: يطابق النظام مقدمو الخدمات المؤهلين والمتحققين حسب التخصص والمنطقة. عروضك مرقمة باسم مستعار (مقدم خدمة A، B...).\n3. **قارن واختر**: مقارنة جنباً إلى جنب للسعر الإجمالي والمدة والضمان والتقييم والتوثيق. يمكنك طلب توضيح أو تفاوض.\n4. **أنجز**: بعد قبولك يصبح العقد أو أمر العمل جاهزاً، وتُكشف هوية الطرفين المصرح بها، ثم المتابعة والتسليم والتقييم.\n\n### طرق المنافسة\n- **طلب عرض سعر (RFQ)**: عروض تصل إليك فوراً ويمكنك طلب تعديل.\n- **المزاد العكسي**: يتنافس المزودون لتخفيض إجمالي عروضهم ضمن قواعد معلنة قبل البدء.\n- **العروض المغلقة**: لا تُفتح الأسعار قبل الموعد الرسمي وفق القواعد.\n\n**أمانة**: انتهاء المزاد لا يعني ترسية تلقائية؛ القرار للمشتري خلال صلاحية العروض.",
    bodyEn: "## Post, receive offers, compare and choose, deliver\n\n1. **Post your need**: describe it, pick the category, location and deadline. Start as a guest and keep a draft.\n2. **Receive offers**: the system matches verified, qualified providers by specialty and area. Offers appear under per-request aliases (Provider A, B...).\n3. **Compare and choose**: side-by-side total price, timeline, warranty, rating and verification. Ask for clarification or negotiate.\n4. **Deliver**: on acceptance the contract or purchase order is created, authorized identities are revealed, then tracking, delivery and reviews.\n\n### Competition modes\n- **RFQ**: offers arrive as they are submitted; you can request revisions.\n- **Reverse auction**: providers compete to lower their total offers under rules announced before the start.\n- **Sealed bidding**: prices stay sealed until the official close according to the rules.\n\n**Honesty note**: the end of an auction is not an automatic award; the buyer decides within the offer validity.",
  },
  {
    slug: "help-center", kind: "help", sortOrder: 3, needsLegalReview: false,
    titleAr: "مركز المساعدة", titleEn: "Help center",
    bodyAr: "## مركز المساعدة\n\nاختر موضوعاً: البدء كعميل، بدء التسجيل كمقدم خدمة، التحقق من الحساب، العروض والمزادات، الفواتير والمدفوعات، الخصوصية والأمان، النزاعات.\n\nهل تحتاج مساعدة؟ افتح تذكرة من **الدعم** داخل حسابك. نوثق كل محادثة على طلبك.\n\n> الدخول برمز لمرة واحدة يصلك على بريدك الإلكتروني (أو موبايلك حيث يتوفر الدخول بالرسائل)، دون كلمة مرور. خيارات Google وApple وUAE PASS والتحقق الثنائي تظهر معطلة لأنها تحتاج مزودين خارجيين لم يُربطوا بعد.",
    bodyEn: "## Help center\n\nPick a topic: getting started as a buyer, becoming a provider, account verification, offers and auctions, invoices and payments, privacy and security, disputes.\n\nNeed help? Open a ticket from **Support** in your account. Every conversation is documented on your request.\n\n> Sign in with a one-time code sent to your email (or your mobile, where SMS sign-in is available) — no password. Google, Apple, UAE PASS and two-factor sign-in are shown as unavailable because they need outside providers that are not connected yet.",
  },
  {
    slug: "contact", kind: "page", sortOrder: 4, needsLegalReview: false,
    titleAr: "اتصل بنا", titleEn: "Contact us",
    bodyAr: "## اتصل بنا\n\nأسرع طريقة هي تذكرة دعم من داخل حسابك؛ تُربط بالتذكرة الطلبات والمحادثات ذات الصلة. لا تشارك بيانات حساسة أو كلمات مرور في الرسائل.\n\n> لم يُحدَّد عنوان بريد دعم رسمي بعد؛ يُضاف من إعدادات العلامة في لوحة الإدارة.",
    bodyEn: "## Contact us\n\nThe fastest route is a support ticket from your account; related requests and conversations are linked to it. Never share sensitive data or passwords in messages.\n\n> No official support address has been configured yet; it is added in the admin brand settings.",
  },
  {
    slug: "business-solutions", kind: "page", sortOrder: 5, needsLegalReview: false,
    titleAr: "حلول الشركات", titleEn: "Business solutions",
    bodyAr: "## مشتريات منظمة دون تعقيد\n\n- طلبات شراء داخلية وموافقات متعددة المستويات حسب الحدود المالية.\n- RFQ/RFP ومناقصات وبنود BOQ واستيراد Excel.\n- ترسية جزئية لكل بند، أوامر شراء LPO وعقود وإيصالات تسليم وفواتير.\n- فروع وأقسام ومراكز تكلفة وصلاحيات وتقارير إنفاق.\n- قوائم موردين معتمدين ودعوات مغلقة.\n\n> نماذج الربح (اشتراكات، عمولات، ترويج) معطلة افتراضياً؛ استخدام المنصة مجاني عند الإطلاق.",
    bodyEn: "## Structured procurement without complexity\n\n- Internal purchase requests and multi-level approvals by financial threshold.\n- RFQ/RFP, tenders, BOQ items and Excel import.\n- Partial awards per item, LPOs, contracts, delivery receipts and invoices.\n- Branches, departments, cost centers, roles and reports.\n- Approved supplier lists and private invitations.\n\n> Revenue models (subscriptions, commissions, promotion) are disabled by default; using the platform is free at launch.",
  },
  {
    slug: "terms", kind: "legal", sortOrder: 10, needsLegalReview: true,
    titleAr: "الشروط والأحكام", titleEn: "Terms and Conditions",
    bodyAr: "## الشروط والأحكام\n\n1. **المنصة وسيط**: labbio منصة ربط ومقارنة؛ العقد قائم بين المشتري ومقدم الخدمة الفائز. لا نضمن تنفيذ الخدمة.\n2. **المستخدم مسؤول**: عن صحة بياناته ووثائقه وصلاحياته، وعن الالتزام بالقوانين والتراخيص في الإمارات.\n3. **الأسعار والعروض**: من مقدّمي الخدمة، والإجمالي والضريبة وفق سياسة التقريب المعروضة.\n4. **المجانية**: لا توجد عمولة إجبارية أو اشتراك مدفوع عند الإطلاق؛ قد تُضاف ميزات مدفوعة لاحقاً بإشعار مسبق دون أثر رجعي.\n5. **الإجراءات الإلكترونية**: موافقات الطرفين مسجلة بالوقت والإصدار والحساب، وليست توقيعاً قانونياً معتمداً إلا بعد تكامل مناسب.\n6. **المنع**: لا يجوز عرض خدمات غير قانونية أو منظمة دون ترخيص، أو التحايل على سياسات المزاد أو التقييم.\n7. **المسؤولية** تُحدد حدودها في الشروط النهائية بعد المراجعة القانونية.\n\n_الإصدار: مسودة 2026-draft-1._",
    bodyEn: "## Terms and Conditions\n\n1. **The platform is an intermediary**: labbio connects and compares; the contract is between the buyer and the awarded provider. We do not guarantee delivery.\n2. **Users are responsible** for the accuracy of their data, documents and authority, and for complying with UAE laws and licensing.\n3. **Prices and offers** come from providers; totals and tax follow the rounding policy shown.\n4. **Free at launch**: no mandatory commission or paid subscription. Paid features may be added later with advance notice and no retroactive effect.\n5. **Electronic actions**: approvals are recorded with time, version and account. They are not a certified legal signature unless a proper integration is in place.\n6. **Prohibited**: offering illegal services or regulated services without a license, or circumventing auction or review policies.\n7. **Liability** limits are defined in the final terms after legal review.\n\n_Version: draft 2026-draft-1._",
  },
  {
    slug: "privacy", kind: "legal", sortOrder: 11, needsLegalReview: true,
    titleAr: "سياسة الخصوصية", titleEn: "Privacy Policy",
    bodyAr: "## سياسة الخصوصية\n\n**ما نجمع**: بيانات الحساب، وبيانات الملف والتحقق، والطلبات والعروض والرسائل والمستندات، وسجلات الأمان.\n\n**كيف نستخدمها**: لتشغيل المنصة والمطابقة وحماية المنافسة والتحقق. لا نبيع بياناتك الشخصية.\n\n**الإخفاء**: هوية المزود مخفية قبل الترسية، ومعلومات اتصال العميل وعنوانه الدقيق مخفية عن المزودين. الوثائق الخاصة محفوظة في تخزين خاص.\n\n**الأمن**: دخول برمز لمرة واحدة دون كلمات مرور تُحفظ لدينا، جلسات HttpOnly، فحص الصلاحيات على الخادم، وتدقيق التغييرات الحساسة.\n\n**الاحتفاظ والحذف**: تحدد المدة في إعدادات النظام، ونحتفظ بما يلزم من السجلات القانونية والعقود. تطلب الحذف أو التصدير من صفحة الخصوصية في حسابك.\n\n**الأطراف الخارجية**: مزود الهوية والاستضافة والذكاء الاصطناعي الاختياري (مع إخفاء الهوية) ومزودو الدفع لاحقاً.",
    bodyEn: "## Privacy Policy\n\n**What we collect**: account data, profile and verification data, requests, offers, messages and documents, and security logs.\n\n**How we use it**: to run the platform, matching, fair competition and verification. We do not sell your personal data.\n\n**Masking**: provider identity is hidden before award; the buyer's contact details and exact address are hidden from providers. Private documents live in private storage.\n\n**Security**: one-time code sign-in with no stored passwords, HttpOnly sessions, server-side authorization checks, and audit of sensitive changes.\n\n**Retention and deletion**: set in system settings; we keep what legal records and contracts require. Request export or deletion from the privacy page in your account.\n\n**Third parties**: identity provider, hosting, optional AI (PII-scrubbed) and payment providers later.",
  },
  {
    slug: "cancellation-refund", kind: "legal", sortOrder: 12, needsLegalReview: true,
    titleAr: "سياسة الإلغاء والاسترداد", titleEn: "Cancellation and Refund Policy",
    bodyAr: "## سياسة الإلغاء والاسترداد\n\n- **قبل قبول العرض**: للمشتري إلغاء الطلب دون رسوم. لا توجد رسوم منصة.\n- **بعد القبول**: الإلغاء وفق شروط العقد المتفق عليها بين الطرفين؛ يُسجَّل السبب.\n- **الدفع**: عند الإطلاق بالتحويل البنكي أو الدفع المباشر الموثق. labbio لا تحتفظ بأموال العملاء ولا توفر ضماناً مالياً (Escrow).\n- **الاسترداد**: بين الطرفين أو عبر مزود دفع مرخص عند تفعيله؛ يُسجَّل في السجل المالي.\n\n> لا تتوفر عمليات استرداد إلكترونية حتى يتم ربط مزود دفع مرخص.",
    bodyEn: "## Cancellation and Refund Policy\n\n- **Before accepting an offer**: the buyer may cancel the request at no cost. There are no platform fees.\n- **After acceptance**: cancellation follows the contract terms agreed by the parties; the reason is recorded.\n- **Payment**: at launch, payments are bank transfers or documented direct payments. labbio does not hold customer funds or provide escrow.\n- **Refunds**: between the parties, or via a licensed payment provider once enabled; recorded in the financial log.\n\n> Online refunds are not available until a licensed payment provider is connected.",
  },
  {
    slug: "auction-rules", kind: "policy", sortOrder: 13, needsLegalReview: true,
    titleAr: "قواعد المزاد العكسي", titleEn: "Reverse Auction Rules",
    bodyAr: "## قواعد المزاد العكسي\n\nتُعلن القواعد قبل بدء المزاد ولا تتغير أثناءه دون إصدار واضح وإشعار وإعادة تأكيد.\n\n1. **الوقت**: كل المواعيد بتوقيت الخادم؛ لا يُقبل عرض بعد الموعد النهائي.\n2. **التحسين**: يجب أن يكون العرض الجديد أقل من عرضك المؤكد بحد أدنى من القيمة أو النسبة المعلنة. لا يمكن رفع سعر مزايدة مؤكدة؛ التصحيح عبر طلب سحب موثق.\n3. **الترتيب**: مجهول (مقدم خدمة A/B/C). يُعرض ترتيبك فقط، وقد يُعرض أفضل سعر إذا سمح إعداد المزاد. لا تُعرض أسماء المنافسين أو عروضهم.\n4. **المقارنة**: تُرتَّب المزايدات حسب مبلغ المزايدة المعتمد (يشمل النقل والتركيب إن أدرجهما المزود في المبلغ). تُحتسب الضريبة وفق القواعد السارية عند الترسية وتظهر في العرض والترسية والاتفاقية.\n5. **التمديد (anti-sniping)**: عرض صالح قرب النهاية يمدد المزاد بمدة معلنة حتى سقف التمديدات.\n6. **الترسية**: انتهاء المزاد لا يعني ترسية تلقائية؛ يختار المشتري خلال صلاحية العروض ولا يلزمه الأرخص.\n7. **الأمان**: عروض مكررة أو تواطؤ أو إساءة تُراجع بشرياً.",
    bodyEn: "## Reverse Auction Rules\n\nRules are announced before the start and do not change during the auction without a clear version, notice and re-confirmation.\n\n1. **Time**: all deadlines use the server clock; bids after the deadline are rejected.\n2. **Improvement**: a new bid must be lower than your confirmed bid by at least the announced amount or percentage. A confirmed bid cannot be raised; corrections go through a documented withdrawal request.\n3. **Ranking**: anonymous (Provider A/B/C). You see your own rank; the best price is shown only if the auction allows it. Competitors' names and offers are never shown.\n4. **Comparison**: bids are ranked by the confirmed bid amount (which includes transport and installation when the provider folds them into the amount). Tax is calculated under the tax rules in force at award and shown in the offer, award and agreement.\n5. **Anti-sniping**: a valid bid near the end extends the auction by the announced duration, up to the extension cap.\n6. **Award**: the auction ending is not an automatic award; the buyer chooses within offer validity and need not pick the cheapest.\n7. **Safety**: duplicate bids, collusion and abuse are reviewed by humans.",
  },
  {
    slug: "provider-policy", kind: "policy", sortOrder: 14, needsLegalReview: true,
    titleAr: "سياسة مقدمي الخدمات", titleEn: "Provider Policy",
    bodyAr: "## سياسة مقدمي الخدمات\n\n- أضف نوع نشاطك وتخصصاتك ومناطق الخدمة وقدراتك وساعات العمل والشهادات والتراخيص اللازمة.\n- تتطلب المشاركة في الطلبات المنظمة ترخيصاً صالحاً؛ لا يمكن تقديم عرض في فئة غير مؤهلة.\n- الوثائق الخاصة (الهوية، الرخصة، التأمين) تُحفظ في تخزين خاص ولا تُعرض للعموم. الحالة: غير مُقدَّم، قيد المراجعة، يحتاج معلومات، موثق، مرفوض، معلّق، منتهي.\n- لا تشارك وسائل اتصال خارجية مع المشتري قبل الترسية؛ تُحجب في الرسائل وتُراجع.\n- لا تعرض خدمات غير قانونية أو غير مصرح بها.\n- الشارة «موثق» لا تُشترى، ولا تعني ضمان الجودة.",
    bodyEn: "## Provider Policy\n\n- Add your business type, specialties, service areas, capacity, hours and required certifications and licenses.\n- Regulated categories require a valid license; you cannot bid in a category you are not qualified for.\n- Private documents (ID, license, insurance) are kept in private storage and never public. Statuses: not submitted, pending, needs information, verified, rejected, suspended, expired.\n- Do not share external contact details with a buyer before award; they are blocked in messages and reviewed.\n- Do not offer illegal or unauthorized services.\n- The \"Verified\" badge cannot be bought and does not guarantee quality.",
  },
  {
    slug: "reviews-policy", kind: "policy", sortOrder: 15, needsLegalReview: true,
    titleAr: "سياسة التقييمات", titleEn: "Reviews Policy",
    bodyAr: "## سياسة التقييمات\n\n- التقييم متبادل بعد معاملة مكتملة ومتحقق منها فقط، مرة واحدة لكل طرف ومعاملة.\n- نجوم 1–5 ومعايير الجودة والالتزام والسعر والتواصل. تُعرض عدد المراجعات والمتوسط.\n- لا نعطي تقييمات وهمية أو مشتراة؛ الشارات المدفوعة لا تخلط بالثقة.\n- نحجب بيانات الاتصال الشخصية في التقييمات، ونراجع المخالفات وللطرف المعني حق الاعتراض.\n- يمكن لصاحب الصفحة الرد وفق السياسة.",
    bodyEn: "## Reviews Policy\n\n- Reviews are mutual, only after a completed and verified transaction, once per party per transaction.\n- Stars 1–5 plus quality, commitment, price and communication criteria. Review count and average are shown.\n- No fake or purchased reviews; paid badges are never mixed with trust.\n- We mask personal contact data in reviews, review violations, and the affected party has a right to object.\n- The reviewed party may reply within policy.",
  },
  {
    slug: "prohibited-services", kind: "policy", sortOrder: 16, needsLegalReview: true,
    titleAr: "الخدمات المحظورة", titleEn: "Prohibited Services",
    bodyAr: "## الخدمات المحظورة\n\nلا يجوز طلب أو تقديم: خدمات غير قانونية؛ تسويق أو معالجة بيانات طبية أو مالية حساسة خارج إطار منظم؛ توظيف عمالة غير نظامية؛ أسلحة أو مواد محظورة؛ أدوية موصوفة؛ خدمات تشمل بيانات قاصرين دون موافقة ولي الأمر؛ أساليب التحايل على المزاد أو التقييم.\n\nتُراجع البلاغات بشرياً وتُتخذ إجراءات على الحساب أو المحتوى مع حفظ السجل.",
    bodyEn: "## Prohibited Services\n\nYou may not request or offer: illegal services; marketing or processing of sensitive medical or financial data outside a regulated framework; recruitment of undocumented workers; weapons or prohibited goods; prescription medicines; services involving minors' data without guardian consent; schemes to manipulate auctions or reviews.\n\nReports are reviewed by humans; actions are taken on accounts or content and logged.",
  },
  {
    slug: "dispute-resolution", kind: "policy", sortOrder: 17, needsLegalReview: true,
    titleAr: "سياسة النزاعات", titleEn: "Dispute Resolution Policy",
    bodyAr: "## سياسة النزاعات\n\n1. افتح النزاع من المشروع أو العقد واختر السبب (عدم التسليم، الجودة، نطاق العمل، التأخير، الدفع، أخرى).\n2. يُرد الطرف الآخر ويُضاف الدليل ضمن مهلة معلنة.\n3. يقيّم الدعم الحالة وفق العقد والأدلة، ويوثّق القرار.\n4. يُصعَّد إلى مشرف أو إدارة عند اللزوم. لا يعدّل الدعم مستندات مالية أو أدلة دون سجل وتفويض.\n\n> هذه المنصة لا تقدم مشورة قانونية ولا تحكم في صفة قضائية.",
    bodyEn: "## Dispute Resolution Policy\n\n1. Open a dispute from the project or contract and pick a reason (non-delivery, quality, scope, late, payment, other).\n2. The other party responds and adds evidence within the announced window.\n3. Support assesses the case against the contract and evidence, and records the decision.\n4. Escalation to a supervisor or management when needed. Support never edits financial documents or evidence without a log and authorization.\n\n> The platform does not provide legal advice or act as a court.",
  },
  {
    slug: "accessibility", kind: "policy", sortOrder: 18, needsLegalReview: false,
    titleAr: "إمكانية الوصول", titleEn: "Accessibility",
    bodyAr: "## إمكانية الوصول\n\nنستهدف مستوى WCAG 2.2 AA: تباين مناسب، تنقل بلوحة المفاتيح، أهداف لمس مريحة، حالات واضحة دون الاعتماد على اللون وحده، ودعم قارئ الشاشة عبر تسميات ARIA. الإصدار الحالي لا يزعم اجتياز تدقيق امتثال كامل.\n\nللإبلاغ عن عائق: افتح تذكرة دعم بعنوان «إمكانية الوصول».",
    bodyEn: "## Accessibility\n\nWe target WCAG 2.2 AA: adequate contrast, keyboard navigation, comfortable touch targets, states that do not rely on color alone, and screen-reader support through ARIA labels. This release does not claim a full compliance audit.\n\nTo report a barrier, open a support ticket titled \"Accessibility\".",
  },
];

/**
 * Sentences an older version of this content carried. Seeding replaces exactly these sentences in pages that
 * already exist (nothing else in a page changes, so any edit staff made elsewhere is kept).
 */
export const CMS_TEXT_FIXES: Array<[string, string]> = [
  ["> الحساب والدخول في هذه النسخة عبر Manus OAuth فقط. البريد وكلمة المرور و2FA وSMS تظهر معطلة لأنها تحتاج مزودين خارجيين لم يتم ربطهم بعد.", "> الدخول برمز لمرة واحدة يصلك على بريدك الإلكتروني (أو موبايلك حيث يتوفر الدخول بالرسائل)، دون كلمة مرور. خيارات Google وApple وUAE PASS والتحقق الثنائي تظهر معطلة لأنها تحتاج مزودين خارجيين لم يُربطوا بعد."],
  ["> Sign-in in this version uses Manus OAuth only. Email/password, 2FA and SMS are shown disabled because they need external providers that are not connected yet.", "> Sign in with a one-time code sent to your email (or your mobile, where SMS sign-in is available) — no password. Google, Apple, UAE PASS and two-factor sign-in are shown as unavailable because they need outside providers that are not connected yet."],
  ["**الأمن**: كلمات المرور عبر مزود الهوية (Manus OAuth)، جلسات HttpOnly،", "**الأمن**: دخول برمز لمرة واحدة دون كلمات مرور تُحفظ لدينا، جلسات HttpOnly،"],
  ["**Security**: identity via Manus OAuth, HttpOnly sessions,", "**Security**: one-time code sign-in with no stored passwords, HttpOnly sessions,"],
];
