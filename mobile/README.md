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
