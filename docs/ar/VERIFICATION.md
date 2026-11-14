<div dir="rtl" align="right">

[English](../VERIFICATION.md) | **العربية**

# التحقق

شغّل هذه الأوامر من نسخة مستودع بعد `bun install`. ولا تحتاج رمزًا ولا شبكة: فكل
استجابة GitHub تسجيل محفوظ.

```bash
bun run typecheck      # tsc --noEmit, strict and noUncheckedIndexedAccess
bun test               # 244 tests, 27 files
bun run build          # dist/index.js, dist/browser.js, dist/cli.js, dist/types
bun run demo:determinism
bun run bench          # conditional-request and deploy measurements
bun run verify         # typecheck, test, build, fixture sync, determinism
```

## مجموعة الاختبارات

```console
$ bun test
bun test v1.4.5 (a7733435c)

 244 pass
 0 fail
Ran 244 tests across 27 files. [2.78s]
```

تغطي المجموعة:

- ثبات JSON المعياري والتجزئة عبر ترتيب المفاتيح وإعادة تشغيل العمليات؛
- إعادة تشغيل ETag، وتقسيم الصفحات، ورفض دوران الصفحات، وإعادة محاولة `5xx` مع
  تشويش، و`429` مع `Retry-After` بالثواني وبصيغة تاريخ HTTP، وميزانية حد معدل
  استباقية، وحد أساسي مستنفد، وإعادات محاولة النقل، والإلغاء؛
- حارس المستودعات العامة، واكتشاف المالكين بتقسيم الصفحات، وسياسة
  الخاصة/المؤرشفة/التفرّع/التضمين/الاستبعاد، وظهور مستودع جديد، واختفاء مستودع؛
- إزالة التكرار المعنونة بالمحتوى، والكتابات الذرّية، وكشف العبث، وكائن مفقود،
  ورفض الأسرار، ومزامنات متكررة حتمية؛
- الفرق: الإضافة والتحديث والحذف وإسناد إعادة التسمية، بما في ذلك الإصدارات
  وسلاسل الأسماء البديلة؛
- تواقيع الخطّافات (صالح، وغير صالح، وsha1، ومشوَّه)، والطوابع الزمنية الموقَّعة،
  وإعادة التشغيل، وإزالة تكرار التسليم عبر إعادة التشغيل، وتنقيح المشغّلات؛
- ترتيب الطابور، وإزالة التكرار، والضغط الخلفي، واستعادة صندوق الصادر بعد
  الانهيار، وحجر الذاكرة المؤقتة وصندوق الصادر، وتنازع القفل، والترقية، وأمر
  doctor، وحتمية التصدير؛
- عمليات تصدير حقيقية مقابل `schema/site@1.json`، وبناء متصفح لمدخل البيانات،
  وفحص مخطط وحداته بحثًا عن واجهات API خاصة ببيئة، واختبار عشوائي للترتيب بـ 25
  بذرة، واختبار تحمّل من 50 دورة، ورموز خروج سطر الأوامر.

## مزامنة بلا اتصال وفحص المخزن

```console
$ bun src/cli.ts sync --config fixtures/demo.config.json --fixture fixtures/github --store .loom-doc
loom sync: created sha256:8aa70586ead8f545f40b88c1c50edfcda4684ba37cc2080da672a1fad0fd74ad (2 repos, 4 releases, 0 not-modified, 23ms)
  added   head:sifr-dev/loom
  added   head:sifr-dev/stele
  added   release:sifr-dev/loom@v0.1.0
  added   release:sifr-dev/stele@v0.1.0
  added   release:sifr-dev/stele@v0.2.0
  added   release:sifr-dev/stele@v0.3.0-rc.1
  added   repo:sifr-dev/loom
  added   repo:sifr-dev/stele

$ bun src/cli.ts sync --config fixtures/demo.config.json --fixture fixtures/github --store .loom-doc
loom sync: unchanged sha256:8aa70586ead8f545f40b88c1c50edfcda4684ba37cc2080da672a1fad0fd74ad (2 repos, 4 releases, 8 not-modified, 13ms)

$ bun src/cli.ts export --store .loom-doc --out site.json
loom export: wrote site.json from sha256:8aa70586ead8f545f40b88c1c50edfcda4684ba37cc2080da672a1fad0fd74ad (sha256:f28846551d82d7357cae43572328b2d82c6681910a44c252b5ba5a033f36fee2)

$ bun src/cli.ts verify --store .loom-doc
loom verify: ok (1 objects, 20 checks)
  ok   manifest-present - found
  ok   manifest-schema - schema=loom/manifest@1
  ok   manifest-snapshot-id - sha256:8aa70586ead8f545f40b88c1c50edfcda4684ba37cc2080da672a1fad0fd74ad
  ok   snapshot-present - found
  ok   snapshot-bytes - bytes hash to their name
  ok   snapshot-json - parses
  ok   snapshot-canonical - byte-identical to canonical form
  ok   snapshot-schema - schema=loom/snapshot@1
  ok   snapshot-id - sha256:8aa70586ead8f545f40b88c1c50edfcda4684ba37cc2080da672a1fad0fd74ad
  ok   manifest-stats - expected {"repos":2,"releases":4,"languages":2,"errors":0,"readmes":0,"branches":0,"commitComments":0,"issueComments":0,"workflows":0}
  ok   snapshot-order - repositories sorted by id
  ok   snapshot-releases - releases are non-draft and newest first
  ok   no-secrets - no credential patterns
  ok   objects-addressed - 1 objects verified
  ok   objects-secret-free - clean
  ok   store-version - store v1
  ok   outbox-valid - absent
  ok   outbox-target - absent
  ok   site-record - absent
  ok   site-record-snapshot - absent
```

تُبلّغ المزامنة الثانية عن `8 not-modified`: فكل طلب شرطي أعاد `304` ولم يتغير
معرّف اللقطة.

## الحتمية

```console
$ bun run demo:determinism
loom determinism: ok sha256:8aa70586ead8f545f40b88c1c50edfcda4684ba37cc2080da672a1fad0fd74ad (2 repos, 4 releases)
  store A: created, then unchanged (8 conditional 304s)
  store B: created independently, 1 identical objects in 1 prefix dir(s)
  verify: A 20 checks ok, B 20 checks ok
```

المخزن A والمخزن B دليلان مستقلان. وكلاهما يقرأ التسجيل نفسه وينتج كائنًا واحدًا
بالاسم نفسه والبايتات نفسها.

## تكلفة المزامنة المقيسة

```console
$ bun run bench
{"schema":"loom/bench@1","cycles":100,"cold":{"ms":28.69,"status":"created","requests":8,"notModified":0},"warm":{"totalMs":94.87,"perPollMs":0.95,"requests":800,"notModified":800,"commits":0,"triggerCalls":1,"conditionalHitRate":1},"maxRssKb":76640}
```

المرحلة الدافئة 100 استطلاع على حالة لم تتغير: 800 طلب شرطي، و800 استجابة `304`،
وصفر عمليات تثبيت، واستدعاء مشغّل واحد للتغيير الوحيد الذي افتتح المرحلة. وتكلفة
الاستطلاع الواحد هي الطلب الأول مع إعادة التشغيل المخزنة، لا جلبًا كاملًا.

## ما لا تثبته الفحوص

- التسجيلات تحاكي GitHub. ولا تستطيع إعادة إنتاج كل حالة حدّية في API الحيّة.
- اللقطة معنونة بالمحتوى وليست موقَّعة. ويكشف `loom verify` التلف، لا كاتبًا
  خبيثًا يملك وصولًا إلى المخزن.
- فحص الأسرار قائم على الأنماط. يلتقط الأشكال المذكورة في دليل SDK، لا كل سرّ
  ممكن.
- قفل المخزن محلي لجهاز واحد. وكتابة جهازين الدليل نفسه خارج الضمان.

</div>
