# قائمة الكود المرشح للحذف (لم يُحذف شيء)

بحسب التعليمات: «لا تحذف ميزة أو ملفاً لمجرد أن أداة التحليل تعتبره غير مستخدم». هذه قائمة مستقلة للمراجعة فقط.

**الطريقة:** عدّ كل الكلمات في `server` و`shared` و`client/src` و`scripts` (بما فيها الاختبارات)، ثم إظهار كل `export` لا يظهر اسمه إلا مرة واحدة (في تعريفه). الطريقة لا ترى الاستدعاء الديناميكي ولا الاستخدام من خارج المستودع، فكل بند يحتاج تحققاً يدوياً قبل حذفه.

**النتيجة:** 56 تصديراً. لا ملف صفحة كامل يتيم (كل الصفحات مربوطة في `App.tsx`).

| الملف | الاسم | ملاحظة |
|---|---|---|
| `client/src/_core/hooks/useAuth.ts` | `useAuth` | مكوّن أو دالة مساعدة غير مستدعاة. مرشح بعد التحقق. |
| `client/src/components/app/Dashboard.tsx` | `SmartBox` | مكوّن أو دالة مساعدة غير مستدعاة. مرشح بعد التحقق. |
| `client/src/components/app/NextActions.tsx` | `NextActions` | مكوّن أو دالة مساعدة غير مستدعاة. مرشح بعد التحقق. |
| `client/src/components/app/ui.tsx` | `LogoMark` | مكوّن أو دالة مساعدة غير مستدعاة. مرشح بعد التحقق. |
| `client/src/const.ts` | `isSafeNext` | مكوّن أو دالة مساعدة غير مستدعاة. مرشح بعد التحقق. |
| `client/src/i18n/index.tsx` | `useL` | مكوّن أو دالة مساعدة غير مستدعاة. مرشح بعد التحقق. |
| `client/src/lib/format.ts` | `fmtPct` | مكوّن أو دالة مساعدة غير مستدعاة. مرشح بعد التحقق. |
| `client/src/lib/format.ts` | `shortId` | مكوّن أو دالة مساعدة غير مستدعاة. مرشح بعد التحقق. |
| `client/src/lib/orgName.ts` | `useOrgName` | مكوّن أو دالة مساعدة غير مستدعاة. مرشح بعد التحقق. |
| `client/src/pages/admin/_shared.tsx` | `StaffNote` | مكوّن أو دالة مساعدة غير مستدعاة. مرشح بعد التحقق. |
| `client/src/pages/admin/_shared.tsx` | `PageBusy` | مكوّن أو دالة مساعدة غير مستدعاة. مرشح بعد التحقق. |
| `client/src/pages/admin/_shared.tsx` | `shortDate` | مكوّن أو دالة مساعدة غير مستدعاة. مرشح بعد التحقق. |
| `client/src/pages/buyer/_shared.tsx` | `InfoPair` | مكوّن أو دالة مساعدة غير مستدعاة. مرشح بعد التحقق. |
| `client/src/pages/company/_shared.tsx` | `CompanyLink` | مكوّن أو دالة مساعدة غير مستدعاة. مرشح بعد التحقق. |
| `client/src/pages/provider/_shared.tsx` | `DocumentStatusBadge` | مكوّن أو دالة مساعدة غير مستدعاة. مرشح بعد التحقق. |
| `client/src/pages/public/_shared.tsx` | `CategoryGrid` | مكوّن أو دالة مساعدة غير مستدعاة. مرشح بعد التحقق. |
| `client/src/pages/shared/TransactionHub.tsx` | `HeaderAction` | مكوّن أو دالة مساعدة غير مستدعاة. مرشح بعد التحقق. |
| `client/src/pages/shared/TransactionHub.tsx` | `DocumentsList` | مكوّن أو دالة مساعدة غير مستدعاة. مرشح بعد التحقق. |
| `client/src/pages/shared/common.tsx` | `positiveDecimal` | مكوّن أو دالة مساعدة غير مستدعاة. مرشح بعد التحقق. |
| `server/_core/rasterLayers.ts` | `readRasterPng` | مكوّن أو دالة مساعدة غير مستدعاة. مرشح بعد التحقق. |
| `server/_core/trpc.ts` | `adminProcedure` | إجراء tRPC للإدارة غير مستخدم (الإدارة تستخدم إجراءات بصلاحيات أدق). مرشح. |
| `server/domain/constants.ts` | `REQUEST_NO_PREFIX` | بادئات أرقام قديمة؛ الأرقام تُولَّد الآن من مكان آخر. راجع قبل الحذف أن لا نصوص خارج الكود تعتمد عليها. |
| `server/domain/constants.ts` | `QUOTE_NO_PREFIX` | بادئات أرقام قديمة؛ الأرقام تُولَّد الآن من مكان آخر. راجع قبل الحذف أن لا نصوص خارج الكود تعتمد عليها. |
| `server/domain/constants.ts` | `AWARD_NO_PREFIX` | بادئات أرقام قديمة؛ الأرقام تُولَّد الآن من مكان آخر. راجع قبل الحذف أن لا نصوص خارج الكود تعتمد عليها. |
| `server/domain/constants.ts` | `CONTRACT_NO_PREFIX` | بادئات أرقام قديمة؛ الأرقام تُولَّد الآن من مكان آخر. راجع قبل الحذف أن لا نصوص خارج الكود تعتمد عليها. |
| `server/domain/constants.ts` | `PO_NO_PREFIX` | بادئات أرقام قديمة؛ الأرقام تُولَّد الآن من مكان آخر. راجع قبل الحذف أن لا نصوص خارج الكود تعتمد عليها. |
| `server/domain/constants.ts` | `PROJECT_NO_PREFIX` | بادئات أرقام قديمة؛ الأرقام تُولَّد الآن من مكان آخر. راجع قبل الحذف أن لا نصوص خارج الكود تعتمد عليها. |
| `server/domain/constants.ts` | `INVOICE_NO_PREFIX` | بادئات أرقام قديمة؛ الأرقام تُولَّد الآن من مكان آخر. راجع قبل الحذف أن لا نصوص خارج الكود تعتمد عليها. |
| `server/domain/constants.ts` | `PAYMENT_NO_PREFIX` | بادئات أرقام قديمة؛ الأرقام تُولَّد الآن من مكان آخر. راجع قبل الحذف أن لا نصوص خارج الكود تعتمد عليها. |
| `server/domain/constants.ts` | `DISPUTE_NO_PREFIX` | بادئات أرقام قديمة؛ الأرقام تُولَّد الآن من مكان آخر. راجع قبل الحذف أن لا نصوص خارج الكود تعتمد عليها. |
| `server/domain/constants.ts` | `TICKET_NO_PREFIX` | بادئات أرقام قديمة؛ الأرقام تُولَّد الآن من مكان آخر. راجع قبل الحذف أن لا نصوص خارج الكود تعتمد عليها. |
| `server/domain/constants.ts` | `RECEIPT_NO_PREFIX` | بادئات أرقام قديمة؛ الأرقام تُولَّد الآن من مكان آخر. راجع قبل الحذف أن لا نصوص خارج الكود تعتمد عليها. |
| `server/domain/permissions.ts` | `ADMIN_APP_ROLES` | مكوّن أو دالة مساعدة غير مستدعاة. مرشح بعد التحقق. |
| `server/services/admin.ts` | `staffAudit` | مكوّن أو دالة مساعدة غير مستدعاة. مرشح بعد التحقق. |
| `server/services/ai/prompt.ts` | `LABBIO_AI_PROMPT_VERSION` | مكوّن أو دالة مساعدة غير مستدعاة. مرشح بعد التحقق. |
| `server/services/ai/provider.ts` | `setAiProviderForTests` | خطاف اختبارات؛ قد يُستخدم في اختبار مستقبلي. يُبقى. |
| `server/services/catalog.ts` | `invalidateGroups` | مكوّن أو دالة مساعدة غير مستدعاة. مرشح بعد التحقق. |
| `server/services/catalog.ts` | `meRouterFactory` | مكوّن أو دالة مساعدة غير مستدعاة. مرشح بعد التحقق. |
| `server/services/catalog.ts` | `optionalActor` | مكوّن أو دالة مساعدة غير مستدعاة. مرشح بعد التحقق. |
| `server/services/companyProfile.ts` | `orgDisplayName` | مكوّن أو دالة مساعدة غير مستدعاة. مرشح بعد التحقق. |
| `server/services/core.ts` | `assertActive` | مكوّن أو دالة مساعدة غير مستدعاة. مرشح بعد التحقق. |
| `server/services/core.ts` | `pageOf` | مكوّن أو دالة مساعدة غير مستدعاة. مرشح بعد التحقق. |
| `server/services/core.ts` | `paginateSql` | مكوّن أو دالة مساعدة غير مستدعاة. مرشح بعد التحقق. |
| `server/services/email/send.ts` | `hashLink` | مكوّن أو دالة مساعدة غير مستدعاة. مرشح بعد التحقق. |
| `server/services/emergency.ts` | `EMERGENCY_HOURS` | مكوّن أو دالة مساعدة غير مستدعاة. مرشح بعد التحقق. |
| `server/services/funnel.ts` | `FUNNEL_PERIODS` | مكوّن أو دالة مساعدة غير مستدعاة. مرشح بعد التحقق. |
| `server/services/marketIndex/userView.ts` | `visibleFromDate` | مكوّن أو دالة مساعدة غير مستدعاة. مرشح بعد التحقق. |
| `server/services/requestQa.ts` | `openQuestionCounts` | مكوّن أو دالة مساعدة غير مستدعاة. مرشح بعد التحقق. |
| `server/services/sites.ts` | `siteSummary` | مكوّن أو دالة مساعدة غير مستدعاة. مرشح بعد التحقق. |
| `server/services/sms/send.ts` | `setWhatsAppSenderForTests` | خطاف اختبارات؛ يُبقى. |
| `server/services/taxonomy.ts` | `resolveOldCategorySlug` | تحويل روابط تصنيفات قديمة؛ قد تلزم لروابط خارجية محفوظة. يُبقى. |
| `server/services/workers.ts` | `stopWorkers` | إيقاف العمال عند الإغلاق؛ غير مستدعى. يُراجع: الأفضل ربطه بإشارة الإغلاق بدلاً من حذفه. |
| `server/storage.ts` | `storageGet` | دالة قراءة تخزين غير مستدعاة؛ التنزيل يمر بمسار آخر. مرشح بعد فحص S3. |
| `shared/_core/errors.ts` | `BadRequestError` | مكوّن أو دالة مساعدة غير مستدعاة. مرشح بعد التحقق. |
| `shared/_core/errors.ts` | `UnauthorizedError` | مكوّن أو دالة مساعدة غير مستدعاة. مرشح بعد التحقق. |
| `shared/requestTypes.ts` | `LEGACY_REQUEST_TYPES` | خريطة أنواع قديمة؛ قد تلزم لقراءة سجلات قديمة. يُبقى حتى تأكيد عدم وجود سجلات بها. |

**التوصية:** حذف دفعة أولى صغيرة (المكونات والدوال المساعدة في الواجهة) بموافقتك وفي Commit مستقل، مع تشغيل الفحص والاختبارات والبناء. الخطافات الخاصة بالاختبارات وخرائط التوافق مع البيانات القديمة تبقى.
