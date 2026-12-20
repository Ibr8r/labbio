# تجربة labbio على جهازك (Local demo)

نسخة تجريبية كاملة بتشتغل على جهازك: قاعدة بيانات خاصة فيها، وبيانات تجريبية عربية، ودخول بضغطة بالحسابات التجريبية.
ما بتتصل بقاعدة الإنتاج، وما بتحتاج أي مفاتيح أو حسابات خارجية.

## المطلوب
- Docker Desktop (Mac أو Windows) أو Docker Engine (Linux).
- نسخة من المستودع: `git clone https://github.com/Ibr8r/labbio.git && cd labbio`

## التشغيل
```bash
docker compose -f docker-compose.demo.yml up --build
```
أول مرة بتاخد كم دقيقة (تنزيل وبناء). لما يطلع بالسجل `Server listening on port 3000` افتح:

**http://localhost:3000/dev/demo**

واختار أي حساب واضغط "دخول":
- مريم الحمادي — مشترية
- Gulf Cool — مزوّد خدمة
- حسابات الشركة (معتمِد، مالية) والإدارة والمورّد

لتجربة شكل الموبايل: افتح الرابط من متصفح الكمبيوتر وفعّل وضع الموبايل (F12 ثم أيقونة الجوال).

## الإيقاف والمسح
- إيقاف: `Ctrl+C` (أو `docker compose -f docker-compose.demo.yml down`). البيانات بتضل محفوظة للمرة الجاية.
- مسح كل البيانات التجريبية والبدء من جديد: `docker compose -f docker-compose.demo.yml down -v`

## إذا المنفذ 3000 مستخدم
```bash
LABBIO_PORT=3001 docker compose -f docker-compose.demo.yml up --build
```
وافتح http://localhost:3001/dev/demo .

## ملاحظات
- الإيميل والـ SMS معطّلين بالنسخة التجريبية، والإشعارات بتظهر داخل الموقع.
- الملفات المرفوعة محفوظة بالذاكرة وبتنمسح عند إعادة التشغيل.
- السكربت بيرفض يشتغل إذا كان `DATABASE_URL` مش قاعدة الديمو، حماية لقاعدة الإنتاج.

---

# نسخة تجريبية برابط دائم على Railway

نفس النسخة التجريبية بس على الإنترنت: رابط بتفتحه من أي جهاز، وبيتحدّث لحاله مع كل تحديث على فرع `main`.
الإعدادات جاهزة بالمستودع (`railway.json` و `Dockerfile.demo`).

1. على railway.com: **New Project → Deploy from GitHub repo** واختار `Ibr8r/labbio`
   (إذا ما ظهر، اسمح لـ Railway يوصل للمستودع الخاص من إعدادات GitHub).
2. بنفس المشروع: **Create → Database → MySQL**.
3. افتح خدمة labbio → **Variables** وضيف:
   - `DATABASE_URL` = `${{MySQL.MYSQL_URL}}`
   - `LABBIO_DEMO_DATABASE` = `yes`
   - (اختياري) `MANUS_JWT_SECRET` = نص عشوائي طويل، لتضل الجلسات محفوظة بعد إعادة التشغيل
4. خدمة labbio → **Settings → Networking → Generate Domain**.
5. استنى أول نشر يخلص (بضع دقائق) وافتح: `https://<الرابط>/dev/demo`

## مهم
- هاي نسخة تجريبية ببيانات خيالية: أي حدا معه الرابط بيقدر يدخل بالحسابات التجريبية. لا تحط فيها بيانات حقيقية.
- `LABBIO_DEMO_DATABASE=yes` بتنحط بس على قاعدة MySQL الخاصة بالديمو، أبداً مش على قاعدة الإنتاج.
- السكربت بيرفض يشتغل إذا `APP_ENV` أو `NODE_ENV` = `production`.
- الملفات المرفوعة بالذاكرة وبتنمسح مع كل نشر جديد.
- لمسح قاعدة الديمو على Railway والبدء من جديد: ضع `LABBIO_DEMO_RESET=yes` لنشر واحد فقط، ثم رجّعها `no`
  (بتشتغل بس مع `LABBIO_DEMO_DATABASE=yes`).
