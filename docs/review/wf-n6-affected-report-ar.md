# WF-N6 — تقرير المعاملات القديمة المتأثرة (قراءة فقط)

السكربت: `scripts/wf-n6-affected.mjs` (SELECT فقط داخل معاملة READ ONLY، ثم ROLLBACK). الأرقام المرجعية والأعداد فقط، دون أسماء أو مبالغ. الخلاصة والقرار في `docs/roadmap/wf-n6-design-ar.md` القسم 8.

---


- قاعدة البيانات: `labbio_restored` — 2026-12-27T12:04:37.493Z
- نُفِّذت عبارات SELECT فقط داخل معاملة READ ONLY، ثم ROLLBACK. لم يتغير أي سجل.
- طلبات لها ترسية أو جزء (حي أو ملغى): 25.
- الحالات: published 30، draft 16، completed 11، in_progress 7، awarded 6، closed 4، pending_approval 2، partially_awarded 1.

| القسم | الوصف | العدد |
|---|---|---|
| N6-A | بنود إلزامية باقية والطلب تجاوز «مرسّى جزئياً» | 0 |
| N6-B | بنود باقية في طلب لا يسمح بالترسية الجزئية | 1 |
| N6-C | طلبات «مكتملة» ببنود إلزامية لم تُحسم | 1 |
| N6-D | نزاع على جزء أوقف طلباً بأكثر من جزء | 0 |
| N6-E | طلبات «مغلقة» ولها ترسية حية | 0 |
| N6-F | أجزاء ملغاة وأجزاء حية في الطلب نفسه | 0 |

### N6-A: بنود إلزامية باقية والطلب تجاوز «مرسّى جزئياً»

حسب القاعدة المعتمدة تكون حالته partially_awarded. التصحيح لا يعيد فتح استقبال العروض؛ يسمح فقط بترسية الباقي من العروض الحية.

لا شيء.

### N6-B: بنود باقية في طلب لا يسمح بالترسية الجزئية

بيانات غير متوقعة: الترسية في هذه الطلبات كلها أو لا شيء. تُراجع يدوياً قبل أي قرار.

| ref | status | mode | type | mandatoryLines | leftMandatory | leftOptional | liveParts | partsRunning | partsCompleted | partsDisputed | cancelledParts | liveAwards | cancelledAwards | openOffers |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| LAB-REQ-2026-000005 | completed | rfq | service | 1 | 1 | 0 | 1 | 0 | 1 | 0 | 0 | 1 | 0 | 0 |

### N6-C: طلبات «مكتملة» ببنود إلزامية لم تُحسم

اكتمل الطلب لأن الأجزاء الموجودة اكتملت (deals.ts:809)، والبنود الباقية لم تُرسَ ولم تُنهَ.

| ref | status | mode | type | mandatoryLines | leftMandatory | leftOptional | liveParts | partsRunning | partsCompleted | partsDisputed | cancelledParts | liveAwards | cancelledAwards | openOffers |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| LAB-REQ-2026-000005 | completed | rfq | service | 1 | 1 | 0 | 1 | 0 | 1 | 0 | 0 | 1 | 0 | 0 |

### N6-D: نزاع على جزء أوقف طلباً بأكثر من جزء

disputes.ts:100 نقل الطلب كله إلى disputed. حسب التصميم يبقى النزاع على الجزء وحده.

لا شيء.

### N6-E: طلبات «مغلقة» ولها ترسية حية

award.cancel (deals.ts:346) أغلق الطلب رغم بقاء جزء حي.

لا شيء.

### N6-F: أجزاء ملغاة وأجزاء حية في الطلب نفسه

للعلم: يتحقق من أن الملغى لا يُحسب في «مكتمل» ولا يمنعه.

لا شيء.


---


- قاعدة البيانات: `labbio_ui` — 2026-12-27T12:04:23.121Z
- نُفِّذت عبارات SELECT فقط داخل معاملة READ ONLY، ثم ROLLBACK. لم يتغير أي سجل.
- طلبات لها ترسية أو جزء (حي أو ملغى): 25.
- الحالات: published 27، draft 16، completed 11، closed 7، in_progress 7، awarded 6، pending_approval 2، partially_awarded 1.

| القسم | الوصف | العدد |
|---|---|---|
| N6-A | بنود إلزامية باقية والطلب تجاوز «مرسّى جزئياً» | 0 |
| N6-B | بنود باقية في طلب لا يسمح بالترسية الجزئية | 1 |
| N6-C | طلبات «مكتملة» ببنود إلزامية لم تُحسم | 1 |
| N6-D | نزاع على جزء أوقف طلباً بأكثر من جزء | 0 |
| N6-E | طلبات «مغلقة» ولها ترسية حية | 0 |
| N6-F | أجزاء ملغاة وأجزاء حية في الطلب نفسه | 0 |

### N6-A: بنود إلزامية باقية والطلب تجاوز «مرسّى جزئياً»

حسب القاعدة المعتمدة تكون حالته partially_awarded. التصحيح لا يعيد فتح استقبال العروض؛ يسمح فقط بترسية الباقي من العروض الحية.

لا شيء.

### N6-B: بنود باقية في طلب لا يسمح بالترسية الجزئية

بيانات غير متوقعة: الترسية في هذه الطلبات كلها أو لا شيء. تُراجع يدوياً قبل أي قرار.

| ref | status | mode | type | mandatoryLines | leftMandatory | leftOptional | liveParts | partsRunning | partsCompleted | partsDisputed | cancelledParts | liveAwards | cancelledAwards | openOffers |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| LAB-REQ-2026-000005 | completed | rfq | service | 1 | 1 | 0 | 1 | 0 | 1 | 0 | 0 | 1 | 0 | 0 |

### N6-C: طلبات «مكتملة» ببنود إلزامية لم تُحسم

اكتمل الطلب لأن الأجزاء الموجودة اكتملت (deals.ts:809)، والبنود الباقية لم تُرسَ ولم تُنهَ.

| ref | status | mode | type | mandatoryLines | leftMandatory | leftOptional | liveParts | partsRunning | partsCompleted | partsDisputed | cancelledParts | liveAwards | cancelledAwards | openOffers |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| LAB-REQ-2026-000005 | completed | rfq | service | 1 | 1 | 0 | 1 | 0 | 1 | 0 | 0 | 1 | 0 | 0 |

### N6-D: نزاع على جزء أوقف طلباً بأكثر من جزء

disputes.ts:100 نقل الطلب كله إلى disputed. حسب التصميم يبقى النزاع على الجزء وحده.

لا شيء.

### N6-E: طلبات «مغلقة» ولها ترسية حية

award.cancel (deals.ts:346) أغلق الطلب رغم بقاء جزء حي.

لا شيء.

### N6-F: أجزاء ملغاة وأجزاء حية في الطلب نفسه

للعلم: يتحقق من أن الملغى لا يُحسب في «مكتمل» ولا يمنعه.

لا شيء.


---


- قاعدة البيانات: `labbio_rehearsal_wf3` — 2026-12-27T12:04:23.333Z
- نُفِّذت عبارات SELECT فقط داخل معاملة READ ONLY، ثم ROLLBACK. لم يتغير أي سجل.
- طلبات لها ترسية أو جزء (حي أو ملغى): 27.
- الحالات: published 28، draft 16، completed 11، in_progress 8، closed 7، awarded 7، pending_approval 2، partially_awarded 1.

| القسم | الوصف | العدد |
|---|---|---|
| N6-A | بنود إلزامية باقية والطلب تجاوز «مرسّى جزئياً» | 0 |
| N6-B | بنود باقية في طلب لا يسمح بالترسية الجزئية | 1 |
| N6-C | طلبات «مكتملة» ببنود إلزامية لم تُحسم | 1 |
| N6-D | نزاع على جزء أوقف طلباً بأكثر من جزء | 0 |
| N6-E | طلبات «مغلقة» ولها ترسية حية | 0 |
| N6-F | أجزاء ملغاة وأجزاء حية في الطلب نفسه | 0 |

### N6-A: بنود إلزامية باقية والطلب تجاوز «مرسّى جزئياً»

حسب القاعدة المعتمدة تكون حالته partially_awarded. التصحيح لا يعيد فتح استقبال العروض؛ يسمح فقط بترسية الباقي من العروض الحية.

لا شيء.

### N6-B: بنود باقية في طلب لا يسمح بالترسية الجزئية

بيانات غير متوقعة: الترسية في هذه الطلبات كلها أو لا شيء. تُراجع يدوياً قبل أي قرار.

| ref | status | mode | type | mandatoryLines | leftMandatory | leftOptional | liveParts | partsRunning | partsCompleted | partsDisputed | cancelledParts | liveAwards | cancelledAwards | openOffers |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| LAB-REQ-2026-000005 | completed | rfq | service | 1 | 1 | 0 | 1 | 0 | 1 | 0 | 0 | 1 | 0 | 0 |

### N6-C: طلبات «مكتملة» ببنود إلزامية لم تُحسم

اكتمل الطلب لأن الأجزاء الموجودة اكتملت (deals.ts:809)، والبنود الباقية لم تُرسَ ولم تُنهَ.

| ref | status | mode | type | mandatoryLines | leftMandatory | leftOptional | liveParts | partsRunning | partsCompleted | partsDisputed | cancelledParts | liveAwards | cancelledAwards | openOffers |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| LAB-REQ-2026-000005 | completed | rfq | service | 1 | 1 | 0 | 1 | 0 | 1 | 0 | 0 | 1 | 0 | 0 |

### N6-D: نزاع على جزء أوقف طلباً بأكثر من جزء

disputes.ts:100 نقل الطلب كله إلى disputed. حسب التصميم يبقى النزاع على الجزء وحده.

لا شيء.

### N6-E: طلبات «مغلقة» ولها ترسية حية

award.cancel (deals.ts:346) أغلق الطلب رغم بقاء جزء حي.

لا شيء.

### N6-F: أجزاء ملغاة وأجزاء حية في الطلب نفسه

للعلم: يتحقق من أن الملغى لا يُحسب في «مكتمل» ولا يمنعه.

لا شيء.

