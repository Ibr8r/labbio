# تطبيق labbio للجوال (iOS وAndroid)

تطبيق واحد أصلي (React Native + Expo SDK 58 + TypeScript) على خادم الموقع وقاعدته وصلاحياته نفسها.
المشروع مستقل عن الموقع (له `pnpm-lock.yaml` خاص)، ويستورد من الموقع الأنواع والدوال النقية المسموحة فقط (القائمة في `metro.config.js`).

## التشغيل على هاتفك
1. ثبّت **Expo Go** من متجر هاتفك (يدعم إصدار Expo واحداً في كل وقت؛ إن طلب إصداراً غير 58 فاستخدم نسخة تطوير، أدناه).
2. على حاسوب فيه Node 22 وpnpm:
   ```bash
   pnpm install                 # في جذر المستودع (للأنواع)
   cd mobile && pnpm install
   cp .env.example .env         # وضع عنوان الخادم
   pnpm start                   # ثم امسح رمز QR بالهاتف
   ```
3. الهاتف والحاسوب على شبكة Wi‑Fi نفسها. إن كان الخادم على حاسوبك فاستخدم عنوانه في الشبكة، لا `localhost`.

الخادم يجب أن يحتوي إضافة `sessionToken` للتطبيق، وإلا ظهرت رسالة «هذا الخادم لا يدعم التطبيق بعد».

خادم محلي كامل ببيانات تجريبية (Docker)، من جذر المستودع: `docker compose -f docker-compose.demo.yml up --build` ثم `EXPO_PUBLIC_API_URL=http://<عنوان الحاسوب>:3000`.

**Face ID** والإشعارات على Android لا تعمل داخل Expo Go؛ تحتاج نسخة تطوير: `eas build --profile development` (حساب Expo، وحساب Apple Developer للآيفون).

## كيف يعمل التطبيق
- **شاشات أصلية:** الدخول، الطلبات والفرص، تفاصيل الطلب ومرفقاته، «بانتظارك»، الرسائل، الإشعارات، تبديل الحساب، الإعدادات وقفل البصمة.
- **بقية الأقسام** (إنشاء الطلب، تقديم العرض، المقارنة والترسية، العقود، المشاريع، الفواتير…) تُفتح من الموقع داخل التطبيق (`src/native/SitePage.tsx`) بالحساب واللغة والمظهر نفسها. كل تحديث للموقع يظهر فيها دون تحديث التطبيق.
- **الجلسة:** `/api/app/open` على الخادم يحوّل رمز التطبيق إلى Cookie للصفحة نفسها. الخروج من أي منهما ينهي الاثنين.
- لا يُعرض داخل التطبيق إلا موقعنا؛ أي عنوان آخر يُفتح في متصفح الهاتف (`src/lib/site.ts`).

## بناء ملف APK للتجربة
يحتاج Android SDK وJava 21:
```bash
APP_VARIANT=preview npx expo prebuild --platform android --no-install
cd android && APP_VARIANT=preview EXPO_PUBLIC_DEMO=1 EXPO_PUBLIC_API_URL=https://labbio-demo.up.railway.app ./gradlew assembleRelease
```
الناتج `android/app/build/outputs/apk/release/`، موقّع بمفتاح تجريبي: للتجربة فقط، ولا يصلح لمتجر Google Play. مجلد `android/` مولّد ولا يُرفع.

## الفحوص
`pnpm check` · `pnpm test` · `pnpm bundle:check` · `pnpm run doctor`

## قواعد
- رمز الجلسة في Keychain/Keystore فقط، ولا يُرسل إلى خادم التخزين (`?link=1`).
- `EXPO_PUBLIC_*` قيم علنية تدخل التطبيق: لا أسرار فيها.
- نسخ التثبيت ترفض عنوان `http`.
- `app.labbio.mobile` معرّف مبدئي: يُثبَّت قبل أول رفع للمتاجر ولا يتغير بعده.

### ملاحظات بناء APK (28 ديسمبر 2026)
- يلزم Java 17 مع Android SDK (platform 37.0، build-tools 37.0.0، NDK 27.1.12297006).
- عند تغيير `EXPO_PUBLIC_API_URL` احذف `/tmp/metro-cache` قبل البناء، وإلا بقي العنوان القديم داخل الملف.
- إن كان `repo.reactnative.dev` محجوباً: `RCT_REACT_NATIVE_MAVEN_MIRROR_ENABLED=0` ومرآة Google الرسمية لـ Maven Central.
- جُرّب على محاكي Android 14 (محاكاة برمجية بلا KVM): الدخول، العربية، الرئيسية، الشريط السفلي، الرجوع، بقاء الجلسة. لم يُثبت بعد: عرض صفحات الموقع داخل التطبيق (محرك WebView توقف عند إقلاعه في ذلك المحاكي)، ولا جهاز حقيقي.
