# استضافة labbio المستقلة: Railway + AWS (بدون Manus)

| الجزء | الخدمة | السبب |
|---|---|---|
| التطبيق | Railway (من GitHub، فرع العمل) | نشر تلقائي، فصل بيئة تجريبية عن الإنتاج، فحص صحة قبل التبديل |
| قاعدة البيانات | Amazon RDS for MySQL 8.0، منطقة الإمارات `me-central-1` | نسخ احتياطية يومية تلقائية، استعادة لأي دقيقة (PITR)، تشفير، البيانات داخل الإمارات |
| الملفات (رخص، شعارات، مرفقات) | Amazon S3، نفس المنطقة، حاوية خاصة | لا شيء عام: كل ملف يُقرأ برابط موقّع قصير العمر بعد فحص الصلاحية في التطبيق |
| البريد (رموز الدخول والإشعارات) | Amazon SES (SMTP)، نفس المنطقة | دخول بالبريد برمز لمرة واحدة، دون كلمات مرور |
| SMS (اختياري) | Twilio مع اسم مرسل مسجّل لدى TDRA | الدخول برقم الموبايل |

> **ملاحظة:** هل يكفي وجود البيانات داخل الإمارات قانونياً (قانون حماية البيانات الشخصية)؟ هذا قرار يؤكده محامٍ، وهذه الوثيقة لا تدّعي الاعتماد القانوني.

## ما تغيّر في الكود (مُختبر)
- **التخزين:** عند ضبط `S3_BUCKET` يرفع التطبيق الملفات إلى حاويتك مباشرة، ويقرؤها بروابط موقّعة. المفاتيح بنفس الشكل (`public/…`, `private/…`).
- **الدخول:** يدخل المستخدم ببريده الإلكتروني برمز من 6 أرقام، بنفس حماية رموز الموبايل:
  - تُخزَّن بصمة مشفّرة (HMAC) للرمز فقط، لا الرمز نفسه.
  - 5 محاولات خلال 5 دقائق، والرمز صالح لاستخدام واحد.
  - حدود للطلبات لكل بريد ولكل شبكة ولكل يوم.
  - إذا كان البريد موجوداً على حساب سابق، يدخل إلى نفس الحساب ولا يُنشأ حساب مكرر.
- **أول مدير:** يُنشأ أول مدير عبر `LABBIO_ADMIN_EMAILS`، ويُسجَّل ذلك في سجل التدقيق.
- **الترحيلات قبل كل نشر:** `node scripts/migrate.mjs` يرفض أي ترحيل خطِر، ثم يطبّق الترحيلات والبذرة الأساسية (إدخال فقط). جُرّب على قاعدة فارغة، ثم مرة ثانية للتأكد أنه لا يكرر شيئاً.
- **Manus اختياري:** إذا بقيت متغيرات Manus يعمل كما كان.

## الخطوات

### 1) AWS (حوالي 45 دقيقة، من حسابك أنت)
1. **فعّل المنطقة:** أنشئ حساب AWS وفعّل التحقق الثنائي (MFA) للحساب الرئيسي. منطقة الإمارات `me-central-1` تحتاج تفعيلاً من *Account → AWS Regions*.
2. **أنشئ قاعدة RDS** (*RDS → Create database*):
   - MySQL 8.0، فئة `db.t4g.small` كبداية، تخزين gp3 بحجم 20 GB مع تكبير تلقائي.
   - Encryption: on، وBackup retention: 14 يوماً على الأقل، وDeletion protection: on.
   - اسم القاعدة `labbio`. مستخدم رئيسي لا يُستخدم في التطبيق.
3. **اسمح لـ Railway بالوصول إلى القاعدة:**
   - الأفضل: فعّل *Static Outbound IPs* في Railway (خطة Pro)، واسمح في Security Group بعناوين Railway فقط على المنفذ 3306، وعنوانك أنت للإدارة.
   - البديل المؤقت: Publicly accessible مع كلمة مرور قوية وTLS إجباري، وهو أضعف.
4. **اجعل التشفير إجبارياً:** في *Parameter group* ضع `require_secure_transport = ON`.
5. **أنشئ مستخدماً للتطبيق** (من عميل MySQL على جهازك):
   ```sql
   CREATE USER 'labbio_app'@'%' IDENTIFIED BY '<كلمة مرور طويلة>' REQUIRE SSL;
   GRANT SELECT, INSERT, UPDATE, DELETE, CREATE, ALTER, INDEX, REFERENCES ON labbio.* TO 'labbio_app'@'%';
   ```
6. **أنشئ حاوية S3** باسم مثل `labbio-files-prod` في `me-central-1`:
   - Block all public access: on، وVersioning: on، وDefault encryption: SSE-S3.
7. **أنشئ مستخدم IAM باسم `labbio-app`** بصلاحية واحدة فقط: `s3:PutObject` و`s3:GetObject` على `arn:aws:s3:::labbio-files-prod/*`. خذ مفتاح الوصول الخاص به.
8. **فعّل SES** (*SES → Verified identities*):
   - وثّق الدومين، وأضف سجلات DKIM وSPF وDMARC في DNS.
   - اطلب الخروج من الـ sandbox.
   - أنشئ بيانات SMTP من *SMTP settings*.

### 2) Railway (حوالي 15 دقيقة)
1. **أنشئ خدمة الإنتاج:** في مشروع جديد مثل `labbio-production`، أنشئ خدمة من GitHub ‏`Ibr8r/labbio`. في *Settings → Config-as-code* ضع المسار `railway.production.json`. هذا الملف يبني `Dockerfile` الإنتاجي ويشغّل الترحيلات قبل كل نشر.
2. **أضف المتغيرات** (*Variables*). لا تضعها في الكود ولا في المحادثة:

   | المتغير | القيمة |
   |---|---|
   | `DATABASE_URL` | `mysql://labbio_app:<كلمة المرور>@<عنوان RDS>:3306/labbio?ssl=Amazon%20RDS` (يتحقق من شهادة RDS) |
   | `SESSION_SECRET` | 64 حرفاً عشوائياً، مثلاً من `openssl rand -hex 32` |
   | `APP_BASE_URL` | `https://labibid.com` |
   | `S3_BUCKET` | `labbio-files-prod` |
   | `S3_REGION` | `me-central-1` |
   | `AWS_ACCESS_KEY_ID` و`AWS_SECRET_ACCESS_KEY` | مفاتيح مستخدم IAM ‏`labbio-app` |
   | `SMTP_URL` | `smtps://<SMTP user>:<SMTP password>@email-smtp.me-central-1.amazonaws.com:465` |
   | `SMTP_FROM` | `LabiBid <no-reply@labibid.com>` |
   | `LABBIO_ADMIN_EMAILS` | بريدك أنت. احذفه بعد أول دخول |
   | `TRUSTED_PROXY_HOPS` | `1` |
   | `SEO_INDEX` | `yes` — بدونه كل الصفحات `noindex` ولا يؤرشفها Google (هذا هو الحال على الديمو). صفحة «خدمة في إمارة» بلا مزود موثّق تبقى `noindex` حتى معه |

3. **انشر وافحص:** راقب سجل *Pre-deploy* حتى تظهر `[migrate] migrations applied` و`[seed] base data ready`. بعدها افتح `/api/health`.
4. **أول دخول:** ادخل ببريدك من `/login`. ستصبح مديراً، ويُسجَّل ذلك في سجل التدقيق. بعدها احذف `LABBIO_ADMIN_EMAILS`.
5. **من لوحة الإدارة:** فعّل علم إشعارات البريد `notifications.email_provider` إذا أردت إشعارات بالبريد.
6. **اربط الدومين:** من *Settings → Domains* أضف `labibid.com` و`www.labibid.com`، ثم سجّل ما يطلبه Railway في DNS (التفاصيل: `docs/domain-labibid-ar.md`).

### 3) البيئة التجريبية
- مشروع الديمو الحالي `labbio-demo` يبقى كما هو، ببيانات تجريبية ودخول بنقرة. هو منفصل تماماً عن الإنتاج.
- للتجربة قبل الإنتاج: أنشئ بيئة `staging` في مشروع الإنتاج، بقاعدة MySQL من Railway أو بنسخة RDS صغيرة، وبحاوية S3 أخرى.

## النسخ الاحتياطي والرجوع
- **تلقائياً:** RDS يأخذ نسخة يومية ويدعم الاستعادة لأي دقيقة خلال مدة الاحتفاظ. الاستعادة تُنشئ دائماً **قاعدة جديدة**، ثم يتغير `DATABASE_URL` إليها.
- **قبل أي إطلاق فيه ترحيلات:** خذ لقطة يدوية (*RDS → Snapshots → Take snapshot*).
- **إذا كانت في الإنتاج بيانات مهمة:** استخدم `scripts/release-production.sh` كما في `docs/release-runbook-ar.md` بدل الترحيل التلقائي، وضع `LABBIO_SKIP_BASE_SEED=1` حسب الحاجة.
- **نسخة منطقية إضافية:** `scripts/backup.sh` مع `BACKUP_MYSQL_TLS_MODE=REQUIRED`.
- **الملفات:** Versioning في S3 يحفظ النسخ السابقة من كل ملف.

## التكلفة التقريبية شهرياً (تتغير، راجع صفحات الأسعار)
| البند | التقدير |
|---|---|
| RDS db.t4g.small مع 20 GB | 35–50 دولار |
| S3 وSES | بضعة دولارات |
| Railway Pro | 20 دولار + الاستخدام |
| **المجموع** | **نحو 60–90 دولار** |

## الانتقال من Manus
لا يوجد مستخدمون حقيقيون بعد، لذلك لا حاجة لنقل بيانات. تبدأ القاعدة الجديدة بالبذرة الأساسية (647 تصنيفاً، الصفحات، الإعدادات).

إذا أردت لاحقاً نقل شيء من Manus:
1. اطلب من Manus نسخة SQL.
2. استعدها في قاعدة فارغة.
3. شغّل `release-production.sh`.
