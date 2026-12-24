# Bok API

Backend تجريبي لتطبيق Bok باستخدام Node.js 18+ وExpress وFirebase Realtime Database REST API. ملف `api/index.js` و`vercel.json` يوجهان المسارات إلى Function واحدة على Vercel.

## تشغيل محلي

```bash
npm install
npm start
```

الخادم يستمع على `PORT` (الافتراضي `3000`). رابط Firebase الافتراضي مضبوط في `server.js`، ويمكن استبداله بالمتغير `FIREBASE_DATABASE_URL`. إذا كانت قواعد Firebase تتطلب مصادقة، يمكن تمرير `FIREBASE_AUTH_TOKEN` كمتغير بيئة، لا تضعه في Git أو في تطبيق العميل. ويمكن ضبط `SESSION_TTL_MS` و`ALLOWED_ORIGINS` (قائمة origins مفصولة بفواصل) عند الحاجة.

## النشر على Vercel

1. ارفع مجلد المشروع إلى مستودع GitHub خاص أو مناسب لك. تأكد أن الملفات `server.js` و`package.json` و`package-lock.json` و`api/index.js` و`vercel.json` موجودة في جذر المشروع.
2. سجل الدخول إلى Vercel، ثم افتح **Add New → Project**، واستورد المستودع.
3. اترك **Root Directory** على جذر المشروع. لا يحتاج المشروع إلى أمر build أو output directory خاص.
4. في **Environment Variables** أضف المتغيرات المطلوبة. `FIREBASE_DATABASE_URL` اختياري لأن له قيمة افتراضية داخل التطبيق. أضف `FIREBASE_AUTH_TOKEN` فقط إذا كان لديك رمز صالح متوافق مع قواعد Firebase، وأضف `ALLOWED_ORIGINS` إذا كان متصفح الواجهة الأمامية يحتاج CORS (مثال: `https://bok.example`).
5. اضغط **Deploy**. بعد اكتماله اختبر `https://<اسم-المشروع>.vercel.app/health`؛ المتوقع `{ "ok": true }`.
6. لاستعمال CLI بدل ربط GitHub: ثبّت Node.js 20+ وVercel CLI، ثم من جذر المشروع نفذ `npx vercel login` وبعده `npx vercel`. بعد اختبار Preview، انشر للإنتاج بأمر `npx vercel --prod`.

Vercel يشغّل Express كـ Function، لذلك لا تُنشئ listener عامًّا عند استيراد التطبيق إلى `api/index.js`. `server.js` يستدعي `app.listen()` محليًا فقط عندما يُشغّل مباشرة.

## شكل بيانات Firebase المفترض

```json
{
  "users": {
    "AC123": {
      "password": "كلمة المرور المخزنة حاليًا",
      "device_id": "device-registered-for-this-user",
      "blocked": false,
      "displayName": "اسم العميل",
      "accountNumber": "12345678",
      "balance": 2500.00,
      "currency": "EGP",
      "beneficiaries": {},
      "transactions": {}
    }
  },
  "sessions": {}
}
```

رمز الجهاز يجب أن يطابق `device_id` (أو `deviceId`) المسجل للمستخدم. الحساب المحظور يُرفض إذا كانت `blocked` تساوي `true` أو `"true"` أو كان `status` يساوي `"blocked"`. العملة الافتراضية `EGP` إن لم يوجد حقل `currency`.

## المسارات

- `GET /health` — يعيد `{ "ok": true }`.
- `POST /api/auth/login` — يستقبل `{ "account_code", "password", "device_id" }`؛ ينشئ جلسة عشوائية في `sessions/<token>` وتنتهي افتراضيًا بعد 7 أيام.
- `GET /api/wallet` — يحتاج `Authorization: Bearer <token>`؛ يعيد الرصيد والعملة وكائن `account` الذي يحتوي رقم الحساب والاسم.
- `GET /api/beneficiaries` — يعيد قائمة المستفيدين.
- `POST /api/beneficiaries` — يحتاج `{ "account_code" }` لحساب مستفيد موجود.
- `POST /api/transfer` — يحتاج `{ "to_account_code", "amount", "note?" }`؛ يقبل حتى منزلتين عشريتين.

## حدود وأمان

خطة Vercel Hobby مجانية ولها حدود شهرية على الاستدعاءات والاستخدام؛ عند تجاوزها قد تتوقف بعض الميزات حتى دورة الاستخدام التالية. راجع حدود الخطة الحالية لدى Vercel قبل النشر.

هذا نموذج بداية وليس جاهزًا لمعالجة أموال حقيقية. `password` يُقارن مع الحقل الموجود بقاعدة البيانات، لذلك لا تخزّن كلمات مرور بنص صريح في منتج حقيقي؛ استخدم Firebase Authentication أو تخزينًا مخصصًا لكلمات مرور مجزأة. لا تجعل قواعد Firebase تسمح بقراءة/كتابة عامة. كما أن القفل الذي يمنع سباق التحويلات يعمل داخل نسخة الخادم الحالية فقط، وليس مع عدة Function instances متزامنة؛ للإنتاج نفّذ التحويل كمعاملة موثوقة عبر Firebase Admin SDK/Cloud Functions أو خدمة معاملات مناسبة، مع مصادقة وصلاحيات ومراجعة أمنية.
