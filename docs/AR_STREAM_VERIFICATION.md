# مخطط التحقق من عمل بث AR (الفحص/المكياج المباشر)

> **تحديث (الوضع الحالي):** شاشة AR في التطبيق تعمل الآن **بالكامل على الهاتف** (MediaPipe face_landmark
> عبر fast-tflite + رسم Skia) بدون سيرفر. هذا المخطط يصف مسار السيرفر (Phoenix في `ml_backend`) الذي
> يبقى متاحاً للاختبار المخبري؛ لاختبار وضع الهاتف: شاشة AR Stream → ابدأ AR → راقب العدّاد والتراكب.

كيف نعرف أن مسار AR Stream يعمل فعلاً؟ الوثيقة تعرّف التدفق الكامل، ونقاط تحقق مرقّمة (C0-C8)،
وطريقة اختبار كل نقطة وما يدل على فشلها.

## 1) مخطط تدفق البيانات

> **أين يعيش السيرفر؟** تطبيق Phoenix داخل `ml_backend` نفسه (منفذ 4005 من `config/config.exs`):
> `lib/ml_backend_web/user_socket.ex` (توجيه القناة)، `lib/ml_backend_web/channels/ar_makeup_channel.ex`
> (`join "ar_makeup:lobby"`، `handle_in "frame"`)، و`lib/ml_backend/ar_makeup.ex` (إدارة عامل Python).
> التشغيل من `ml_backend`: `mix phx.server` (يحتاج Postgres على 5432).

```
 [هاتف] ARStreamScreen.tsx
   كاميرا أمامية (vision-camera)
        │  capturePhoto كل 600ms (FHD 4:3, JPEG q=0.3)
        ▼
   ملف مؤقت → base64 (react-native-fs)
        │  channel.push('frame', {data})
        ▼
 [شبكة Wi-Fi]  ws://<PC-IP>:4005/ws/websocket   (Phoenix Socket)
        │  channel: ar_makeup:lobby
        ▼
 [سيرفر Phoenix على الحاسب]
        │  stdin: 4-byte big-endian length + JPEG
        ▼
 [عامل Python] ml_backend/priv/scripts/ar_makeup.py
   - MediaPipe FaceLandmarker (face_landmarker.task)
   - OpenCV: شفاه/عينان/فاونديشن/بلاش + نقاط landmarks (DRAW_LANDMARKS=True)
        │  stdout: 4-byte length + JPEG معالج
        ▼
 [سيرفر Phoenix]  channel push('frame', {data: base64})
        ▼
 [هاتف] استقبال الحدث 'frame' → عرضه كـ Image فوق معاينة الكاميرا
        └── عدّادات الإحصائيات:  →sent  ←received
```

```mermaid
flowchart LR
  A[Front camera<br/>capturePhoto 600ms] --> B[base64 JPEG]
  B --> C[Phoenix Socket<br/>ws://IP:4005/ws/websocket]
  C --> D[channel ar_makeup:lobby]
  D --> E[ar_makeup.py stdin<br/>4B len + JPEG]
  E --> F[MediaPipe FaceLandmarker]
  F --> G[OpenCV makeup overlay]
  G --> H[stdout 4B len + JPEG]
  H --> D
  D --> I[Phone overlay Image]
  I --> J[Stats sent/received]
```

## 2) نقاط التحقق (كل نقطة لها دليل واضح)

| # | المرحلة | كيف نتحقق | النتيجة السليمة | علامة الفشل |
|---|---------|-----------|------------------|-------------|
| C0 | السيرفر يعمل | من الحاسب: `Test-NetConnection 192.168.1.106 -Port 4005` أو فتح الصفحة/اللوج | المنفذ مفتوح | Connection refused → شغّل سيرفر Phoenix |
| C1 | نفس الشبكة والصلاحية | الهاتف على نفس Wi-Fi؛ شاشة AR Stream تطلب صلاحية الكاميرا تلقائياً | معاينة الكاميرا الأمامية ظاهرة | شاشة سوداء / "Camera access required" / "No front camera" |
| C2 | اتصال Socket | اضغط **Test AR Server**؛ راقب النقطة الملوّنة والأدوات | النقطة صفراء (connecting) ثم خضراء (connected) | حمراء (error) أو رمادية (disconnected) — تحقق من عنوان `ws://...` |
| C3 | انضمام القناة (join) | السجل يعرض `ok` وليس `timeout` أو `join timeout` | join ok | "join timeout" → السيرفر لا يعرّف `ar_makeup:lobby` |
| C4 | إرسال الإطارات | عدّاد `→` بازدياد كل 600ms | 1.5-1.6 إطار/ثانية تقريباً | `→0` → الكاميرا لا تلتقط أو streamRef متوقف |
| C5 | معالجة العامل | سجل السيرفر يظهر تشغيل `ar_makeup.py`؛ الوجه يُكتشف | نقاط خضراء + وسوم L-EYE / R-EYE / LIPS فوق الصورة المستلمة | العامل يفشل (مثلاً تعارض numpy/mediapipe) → لا إطارات عائدة |
| C6 | استقبال الإطارات | عدّاد `←` بازدياد | `←` يلاحق `→` بتأخر 1-2 إطار | `←0` مع `→>0` → مشكلة في السيرفر أو العامل |
| C7 | العرض البصري | تراكب الشفاه/العيون/الفاونديشن يتحرك مع الوجه | محاذاة معقولة وتحيث مستمر | صورة مجمّدة أو غير محاذاة (`resizeMode="contain"` قد يُضيف حدوداً) |
| C8 | الاستقرار | ترك الشاشة، إيقاف السيرفر، إعادة المحاولة | فصل تلقائي عند الخروج؛ حالة error واضحة لا تعليق | التطبيق يعلق أو يكرر "Capture error" |

## 3) اختبار سريع على الهاتف (الترتيب العملي)

1. شغّل سيرفر AR على الحاسب (منفذ 4005).
2. تأكد أن الهاتف والشبكة نفسها.
3. افتح شاشة **AR Stream Test** في التطبيق.
4. اسمح بالكاميرا.
5. اضغط **Test AR Server**.
6. راقب بالترتيب: النقطة الخضراء (C2/C3) → عدّاد `→` (C4) → عدّاد `←` (C6) → التراكب يتحرك (C7).

## 4) اختبار العامل وحده (بدون الهاتف)

للتأكد أن المعالجة نفسها تعمل (بعيداً عن الشبكة):

```powershell
# 1) حضّر صورة وجه: face.jpg
# 2) أرسلها للعامل بتنسيق 4-byte length + JPEG ثم استخرج الناتج
& .\ml_backend\ml_venv\Scripts\python.exe -c "import struct,sys; b=open('face.jpg','rb').read(); sys.stdout.buffer.write(struct.pack('>I',len(b))+b)" | & .\ml_backend\ml_venv\Scripts\python.exe .\ml_backend\priv\scripts\ar_makeup.py | & .\ml_backend\ml_venv\Scripts\python.exe -c "import struct,sys; b=sys.stdin.buffer.read(); n=struct.unpack('>I',b[:4])[0]; open('out.jpg','wb').write(b[4:4+n]); print('out.jpg bytes:', n)"
```

إن لم يُنتج `out.jpg` → العامل لا يعمل (C5 فاشل) قبل أي اختبار شبكة.

> **تحذير معروف:** بيئة `ml_backend/ml_venv` الحالية فيها `numpy 2.2.6` بينما `mediapipe 0.10.18`
> يتطلب `numpy<2`؛ إن فشل العامل فوراً فهذا أحد الأسباب المرجحة. الحل: بيئة افتراضية منفصلة للعامل.

## 5) مؤشرات كمّية للتقييم

- **المعدل:** السقف ~1.6 إطار/ثانية (فاصل 600ms + زمن الاستدلال).
- **زمن الاستجابة:** الفرق بين إرسال الإطار واستقبال نسخته المعالجة.
- **نسبة الفقد:** إطارات أُرسلت ولم تُستقبل (المتوقع ~1-2 إطار تأخر، لا فقد متراكم).
- **مهلة الانشغال:** `busyRef` يُفكّ بعد 3 ثوانٍ كحد أقصى حتى لو تجمّد السيرفر.

## 6) قيود معروفة (مهمة عند التقييم)

- الإرسال يعتمد على عدّاد `frameSent`/`frameRcvd` داخلي فقط — لا قياس زمن دقيق لكل إطار بعد.
- التراكب يُعرض بـ`resizeMode="contain"` فوق معاينة 4:3، فقد لا ينطبق الإطار المعالج بكسل-بكسل على المعاينة.
- لا مصادقة على القناة ولا تشفير خارج Wi-Fi المحلي.
- معالجة الوجه تتم على السيرفر (الحاسب) وليس على الهاتف في هذا المسار.

## 7) سجل إصلاحات موثقة

- **2026-12-13** — كان `MlBackend.ARMakeup.handle_info/2` يحمل الشرط `when is_pid(caller)` بينما
  `caller` هو `{pid, ref}` من `GenServer.call`؛ فكان الـGenServer ينهار عند أول إطار معالج ويظهر
  `phx_error` في التطبيق بدون أي مكياج. أُصلح الشرط إلى `when not is_nil(caller)`، وتحقّق الاختبار
  الكامل (join → frame → استقبال الإطار المعالج) على المنفذ 4005 بنجاح.
- نُقل منفذ Phoenix من 4001 إلى 4005 (`ml_backend/config/config.exs`) وعنوان التطبيق
  الافتراضي في `src/screens/ARStreamScreen.tsx`؛ ومنفذ API الثانوي صار قابلاً للتجاوز عبر
  `ML_API_PORT` (الافتراضي 4000) من `lib/ml_backend/application.ex`.
