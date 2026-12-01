<div dir="rtl" align="right">

# Loom

<img src="assets/negative-mark.svg" alt="Negative" width="64" height="64">

[English](README.md) | **العربية**

يحتاج Loom إلى Bun 1.1 أو أحدث. هو إطار TypeScript لمزامنة مستودعات GitHub
العامة في لقطات حتمية معنونة بالمحتوى. يُصدر سجلًا ثابتًا لموقعك (JSON أو وحدةً
مطبوعة الأنواع) ولا يُطلق إعادة بناء إلا عندما تتغيّر الحالة فعلًا. استخدمه كـ
SDK أو عبر سطر الأوامر.

[![CI](https://github.com/Sifr-Dev/Loom/actions/workflows/ci.yml/badge.svg)](https://github.com/Sifr-Dev/Loom/actions/workflows/ci.yml)
[![Bun](https://img.shields.io/badge/Bun-1.4-black)](https://bun.sh)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Version](https://img.shields.io/badge/version-0.3.0-black)](CHANGELOG.md)

موقع يعرض بطاقات المستودعات والإصدارات وأسطر آخر التزام أمامه خياران: أن
يستعلم كل N دقيقة ويُعيد النشر بمؤقّت، أو أن يعرف بالضبط متى تغيّر السطح العام.
Loom هو الخيار الثاني. يخزّن ما لاحظه، ويقارن الملاحظة الجديدة بالقديمة، ولا
يُثبّت لقطة ولا يُطلق خطّافات النشر إلا حين تكون المقارنة غير فارغة.

والاسم هو النول: تُسحَب خيوط عامة كثيرة إلى الداخل، ويخرج قماش واحد.

## التثبيت

يعمل Loom على Bun 1.1 أو أحدث. ثبّته من المصدر:

```sh
git clone https://github.com/Sifr-Dev/Loom.git
cd Loom
bun install
```

شغّل سطر الأوامر من مجلد الاستنساخ بالأمر `bun src/cli.ts <command>`. يكتب
`bun run build` الحزم في `dist/`، ويشغّل `bun run verify` فحص الأنواع
والاختبارات والبناء ومزامنة تجريبية دون اتصال. اسم الحزمة
`@sifr-dev/loom` لنشر لاحق، ولست بحاجة إلى تثبيتها كاعتمادية لتشغيلها من
المصدر.

## البدء السريع

دون اتصال، من ملف الاختبار المُسجَّل، بلا رمز وبلا شبكة:

```bash
bun install
bun run demo:sync
bun src/cli.ts diff --config fixtures/demo.config.json --fixture fixtures/github --store .loom-demo
bun src/cli.ts export --store .loom-demo --out site.json
bun src/cli.ts verify --store .loom-demo
bun src/cli.ts doctor --store .loom-demo
```

على جهازي:

```console
$ bun src/cli.ts sync --config fixtures/demo.config.json --fixture fixtures/github --store .loom-demo
loom sync: created sha256:8aa70586ead8f545f40b88c1c50edfcda4684ba37cc2080da672a1fad0fd74ad (2 repos, 4 releases, 0 not-modified)
  added   head:sifr-dev/loom
  added   head:sifr-dev/stele
  added   release:sifr-dev/loom@v0.1.0
  added   release:sifr-dev/stele@v0.1.0
  added   release:sifr-dev/stele@v0.2.0
  added   release:sifr-dev/stele@v0.3.0-rc.1
  added   repo:sifr-dev/loom
  added   repo:sifr-dev/stele

$ bun src/cli.ts sync --config fixtures/demo.config.json --fixture fixtures/github --store .loom-demo
loom sync: unchanged sha256:8aa70586ead8f545f40b88c1c50edfcda4684ba37cc2080da672a1fad0fd74ad (2 repos, 4 releases, 8 not-modified)

$ bun src/cli.ts verify --store .loom-demo
loom verify: ok (1 objects, 20 checks)
  ok   manifest-present — found
  …
  ok   store-version — store v1
```

قائمة الفحوص الكاملة وبقية أدلة التحقق في
[docs/VERIFICATION.md](docs/VERIFICATION.md).

مقابل GitHub:

```bash
export GITHUB_TOKEN=...          # optional; public reads work without it
bun src/cli.ts sync --json
bun src/cli.ts sync --dispatch    # fire configured triggers if the snapshot changed
```

## ما يفعله

- **يقرأ الحالة العامة فقط.** يمكن تمرير رمز لرفع حدّ المعدّل، لكن أي استجابة
  خاصة أو `internal` أو لمستودع مختلف عن المطلوب تُرفض قبل تخزين أي شيء.
- **يكتشف المستودعات العامة الجديدة.** تُصفّح `discovery.owners` قائمة المالك
  العامة وتطبّق سياسة حتمية للمؤرشفة والشوكة والتضمين والاستبعاد، ثم توحّدها مع
  `repos` الصريحة. مستودع عام جديد لا يحتاج تعديل إعداد Loom أو مصدر الموقع، وفشل
  الاكتشاف يُجهض المزامنة بدل أن يبدو كحذف.
- **يُخزّن المُتحقِّقات، لا الأجسام فقط.** كل طلب GET إلى GitHub يخزّن ETag
  والجسم؛ ويرسل التشغيل التالي `If-None-Match` ويعيد الجسم المُخزَّن عند `304`.
  ودورة بلا تغيير زهيدة وتُثبت نفسها في الإحصاءات (`notModified`).
- **لقطات معنونة بالمحتوى.** تُقنَّن الحمولة (مفاتيح مرتّبة، ومستودعات وإصدارات
  مرتّبة) وتُسمّى بـ SHA-256 الخاص بها. وتشغيلان يريان الحالة نفسها يُنتجان
  المعرّف نفسه، بايتًا ببايت.
- **فروق بمعرّفات ثابتة.** الكيانات هي `repo:owner/name`، و`release:owner/name@tag`،
  و`head:owner/name`. والفرق قائمة مرتّبة من أحداث `added` و`updated` و`removed`
  مع أسماء الحقول المتغيّرة.
- **يصمد أمام إعادة التسمية.** يربط جدول أسماء بديلة معرّف المستودع القديم بمعرّفه
  الجديد، فتكون إعادة التسمية حدث `updated` واحدًا فيه `previousId`، لا حذفًا
  وإضافة.
- **يُصدر سجل الموقع.** يشتق `loom export` سجل `loom/site@1` حتميًا من لقطة، فلا
  يحتاج الموقع إلى عميل GitHub ولا إلى ملف تعريفي مكتوب بيد. انظر
  [docs/SITE_CONTRACT.md](docs/SITE_CONTRACT.md).
- **لا يُضيّع نشرًا.** اللقطة المتغيّرة تكتب صندوق صادر متينًا، ثم تُثبّت، ثم
  تُشغّل الخطّافات؛ ولا يُفرَّغ الصندوق إلا بعد الإقرار. والانهيار أو فشل خطّاف
  يُعيد المحاولة في الاستقصاء التالي.
- **يُسلسل خطّافات الويب.** يتحقّق `loom serve` من تواقيع HMAC، ويزيل تكرار
  معرّفات التسليم، ويشغّل المزامنات عبر طابور واحد محدود مع ضغط خلفي صريح `503`
  بدل تزامن غير محدود.
- **يُطلق فقط عند التغيير.** خطّاف نشر Vercel، أو `repository_dispatch` في GitHub،
  أو خطّاف ويب موقّع عام، مع وضع تجريبي يُظهر الخطة الدقيقة ولا يفتح مقبسًا أبدًا.

## استخدامه كـ SDK

```ts
import { Loom } from "@sifr-dev/loom";

const loom = await Loom.open("loom.config.json", { token: process.env.GITHUB_TOKEN });
loom.subscribe((event) => {
  if (event.type === "sync") console.log(event.outcome.status, event.outcome.diff.summary);
});
const outcome = await loom.sync({ dispatch: true });
const record = await loom.siteRecord();       // loom/site@1
const module = await loom.siteModule();        // PROJECTS + enrich() مطبوعة الأنواع
await loom.close();
```

تُوثّق الإضافات (plugins) ودورة الحياة و`verifyWebhook` وصلاحيات PAT والفروق بين
الاستقصاء وخطّافات الويب في [docs/SDK.md](docs/SDK.md). و`bun run examples/consumer.ts`
مستهلك قابل للتشغيل.

## الأوامر

| الأمر | ما يفعله | الخروج |
| --- | --- | --- |
| `loom sync` | يجلب، ويقارن بـ HEAD، ويثبّت عند التغيير فقط، ويُطلق الخطّافات اختياريًا | 0، 1، 6 جزئي، 8 مشغول |
| `loom watch` | يكرّر `sync` على فترة زمنية بطلبات شرطية | 0، 1، 6 |
| `loom serve` | مستقبل خطّافات ويب؛ يتحقّق، ويصفّ، ويزامن، ويُطلق، ويُصرّف عند الإشارة | 0 عند إيقاف نظيف |
| `loom export` | يُصدر `loom/site@1` كـ JSON أو وحدةً مطبوعة الأنواع (`--format ts`)؛ `--check` يحكم إعادة النشر | 0، 7 قديم |
| `loom diff` | يقارن `--from` (الافتراضي `HEAD`) مع `--to` (الافتراضي `remote`) | 0 متغيّر، 7 بلا تغيير |
| `loom verify` | يعيد تجزئة كل blob، ويعيد فحص البيان والترتيب، ويفحص بحثًا عن أسرار | 0، 3 عند الفشل |
| `loom snapshot` | يقرأ المصدر ويطبع اللقطة أو يكتبها دون تثبيت | 0 |
| `loom doctor` | تشخيص دون شبكة للإعداد والمخزن والذاكرة والأسرار والخطّافات؛ `--fix` يستعيد | 0، 3 عند فشل فحص |
| `loom migrate` | يرقّي مخطط المخزن على القرص | 0، 2 مخطط غير مدعوم |

الرايات العامة: `--help` و`--version`. وكل أمر يقبل `--config <path>` و
`--store <path>` و`--fixture <dir>` و`--json` حيث ينطبق. وتقبل أوامر البيانات
`--log-format text|json`. والرايات المجهولة والمعاملات الموضعية الإضافية أخطاء
استخدام (الخروج 2)، ولا تُتجاهَل صامتةً أبدًا.

رموز الخروج: `0` نجاح، `1` فشل، `2` استخدام، `3` فشل التحقق، `4` مستودع غير
عام، `5` خطّاف ويب غير مُصرَّح، `6` لقطة جزئية، `7` فرق بلا تغيير، `8` مخزن
مشغول.

## الإعداد

يُقرأ `loom.config.json` من مجلد العمل. لا تُوضع الأسرار فيه أبدًا: بل يُسمّي
متغيّر البيئة الذي يحمل كل سرّ.

```json
{
  "schema": "loom/config@1",
  "repos": ["Sifr-Dev/Stele", "Sifr-Dev/Loom"],
  "branches": ["main"],
  "releases": 3,
  "includeLatestCommit": true,
  "aliases": { "Sifr-Dev/OldName": "Sifr-Dev/NewName" },
  "ownerAliases": { "OldLogin": "NewLogin" },
  "discovery": {
    "owners": ["Sifr-Dev"],
    "include": [],
    "exclude": ["Sifr-Dev/Negative", "Sifr-Dev/Negative-Brand"],
    "includeArchived": false,
    "includeForks": false
  },
  "collect": {
    "readme": true, "readmeExcerptChars": 600,
    "branches": true, "branchLimit": 10, "extraBranches": [],
    "commitComments": true, "commitCommentLimit": 20,
    "issueComments": true, "issueCommentLimit": 20,
    "workflows": true, "workflowLimit": 10, "ciRuns": 5
  },
  "store": ".loom",
  "triggers": [
    { "kind": "vercel", "urlEnv": "VERCEL_DEPLOY_HOOK_URL" },
    { "kind": "github-dispatch", "repo": "Sifr-Dev/site", "eventType": "loom-sync", "tokenEnv": "SITE_DISPATCH_TOKEN" },
    { "kind": "webhook", "urlEnv": "SINK_URL", "secretEnv": "SINK_SECRET" }
  ],
  "webhook": { "path": "/webhook", "secretEnv": "LOOM_WEBHOOK_SECRET", "toleranceSeconds": 300, "maxBodyBytes": 1048576 },
  "watch": { "intervalSeconds": 60 },
  "serve": { "pollIntervalSeconds": 300, "queueDepth": 32, "shutdownTimeoutSeconds": 30, "syncTimeoutSeconds": 120 }
}
```

يجب أن تكون مدخلات `repos` بصيغة `owner/name`؛ ويُرفض `..` والشرطات المائلة
الإضافية ومحارف التحكّم. ويجب أن يبقى `store` داخل المشروع. والأسماء البديلة غير
حسّاسة لحالة الأحرف، وتُتبَع السلاسل مع حماية من الدوران.

`discovery.owners` يجعل المستودعات العامة الجديدة تظهر دون تعديل إعداد Loom أو
مصدر الموقع، وفق سياسة تضمين واستبعاد حتمية. ويُبقي `ownerAliases` إعادة تسمية
الحساب قانونية: يُعاد كتابة تسجيل الدخول القديم إلى الحالي قبل كل طلب. وتعمل
القراءات العامة مجهولةً بحدّ 60 طلبًا في الساعة؛ والرمز في `GITHUB_TOKEN` يرفع
الحدّ ولا يوسّع ما يُخزَّن. و`collect` اختياري ومحدود، فلا يستطيع مستودع كثير
النشاط أن ينفخ اللقطة بلا حدّ.

كل مفتاح، وقواعد الأسماء البديلة والاكتشاف، وحدود الخصوصية، وحدود الجمع،
ونطاقات المصادقة موثّقة في [docs/CONFIGURATION.md](docs/CONFIGURATION.md). وعقد
الموقع في [docs/SITE_CONTRACT.md](docs/SITE_CONTRACT.md).

## تخطيط المخزن

```text
.loom/
  manifest.json            # the only pointer: schema, snapshot id, createdAt, stats, source
  objects/ab/cdef….json    # canonical JSON bytes named by sha256 of those bytes
  cache/http.json          # ETag -> body, so 304s are answered without a payload
  webhook-state.json       # processed delivery ids and signed-payload hashes
  outbox.json              # pending diff whose triggers have not all acknowledged
  loom.lock                # single-writer lock (atomic O_EXCL, stale after 10 min)
```

تمرّ الكتابات عبر ملف مؤقّت شقيق، ثم `fsync`، ثم `rename`، ثم `fsync` للمجلد.
فيرى القارئ اللقطة السابقة أو التالية، لا لقطة جزئية أبدًا، ويترك الانهيار ملفًا
كاملًا. وإعادة تثبيت اللقطة التي هي `HEAD` بالفعل عملية لا أثر لها، فلا يتقلّب
`createdAt` مع كل استعلام.

ويُعزل أي ذاكرة أو سجل خطّافات أو صندوق صادر تالف باسم `*.corrupt-*` بدل إسقاط
العملية. ويزيل `loom doctor --fix` ملفات الانهيار المؤقتة أيضًا. ولا تُحذف
الكائنات المعنونة بالمحتوى أبدًا أثناء الاستعادة.

ولا تحمل حمولة اللقطة طوابع زمنية خاصة بها، فقط طوابع GitHub، لذا يكون عنوان
المحتوى دالة على الحالة الملاحَظة وحدها. ويعيش `createdAt` في البيان ويُستثنى من
البصمة عمدًا.

## البنية

```text
src/
  index.ts                   public SDK entry point (typed exports)
  sdk.ts                     Loom class: sync, plugins, events, webhook, lifecycle
  cli.ts, args.ts            command dispatch and strict flag parsing
  config.ts                  schema validation, defaults, alias table, collect policy
  canonical.ts, digest.ts    canonical JSON + sha256 content addresses
  concurrency.ts             ordered bounded fan-out with cancellation
  secrets.ts                 credential-pattern scanner, log redaction
  log.ts, metrics.ts         structured logs; Prometheus counters/gauges
  queue.ts                   serial, deduping, bounded webhook sync queue
  site.ts                    deterministic loom/site@1 consumer record
  site-module.ts             typed PROJECTS/CURATED module + enrich()
  migrate.ts                 on-disk schema migration
  github/
    client.ts                conditional GETs, Link pagination, jittered retry, rate budget
    discovery.ts             paginated public-owner discovery + include/exclude policy
    guard.ts                 public-repo-only assertion
    collect.ts               bounded repo collection, retention on failure
    cache.ts, fixture.ts     ETag store with recovery; recorded-response transport
  snapshot.ts, entities.ts   normalisation, stable ids, fingerprints
  diff.ts                    added / updated / removed / renamed events
  store.ts                   content-addressed blobs, manifest, outbox, lock, verify
  webhook/
    signature.ts             HMAC-SHA256, constant-time compare, timestamps
    delivery.ts              durable delivery-id and payload-hash log
    receiver.ts              verification + event classification + branch discovery
  triggers.ts                Vercel / repository_dispatch / signed webhook
  pipeline.ts                compute -> diff -> commit -> outbox -> dispatch
  serve-handler.ts           /healthz, /readyz, /state, /metrics, POST webhook
```

تدفّق البيانات: `GitHubClient` (شرطي، مُخزَّن) → `collectSnapshot` →
`normalizeSnapshot` → `digestOf` → `SnapshotStore.put` → `diffSnapshots` →
`SnapshotStore.commit` → صندوق الصادر → `dispatchTriggers` → تفريغ الصندوق.
ويشتق `buildSiteRecord` سجل `loom/site@1` من اللقطة المثبَّتة.

## نموذج الأحداث

| معرّف الكيان | ما تغطّيه البصمة |
| --- | --- |
| `repo:owner/name` | البيانات الوصفية، والمواضيع، واللغات، والترخيص، والعدّادات، والأرشفة، والفرع الافتراضي، والطوابع الزمنية |
| `release:owner/name@tag` | الوسم، والاسم، ووقت النشر، وعلم الإصدار المبدئي، والـ URL |
| `head:owner/name` | SHA، والرسالة، والمؤلف، وتاريخ الالتزام |

تسرد أحداث `updated` الحقول العليا المتغيّرة. وتُنتج إعادة التسمية
`kind: "updated"` و`previousId`، ومدخلًا في `renames`؛ وتحتفظ معرّفات الإصدارات
بوسمها بينما يُعاد كتابة جزء المستودع. والأحداث مرتّبة بالمعرّف والنوع، فيطبع
تشغيلان على الزوج نفسه من اللقطات مخرجات متطابقة.

## خطّافات الويب

يربط `loom serve` العنوان `127.0.0.1:8787` افتراضيًا:

| المسار | السلوك |
| --- | --- |
| `GET /healthz` | الحياكة مع معرّف اللقطة الحالي وعمق الطابور |
| `GET /readyz` | 503 أثناء التصريف أو عندما يتعذّر قراءة المخزن |
| `GET /state` | البيان، أو `null` قبل أول مزامنة |
| `GET /metrics` | عدّادات ومقاييس Prometheus للـ HTTP والمزامنة والخطّافات والطابور |
| `POST /webhook` | خطّاف ويب GitHub: تحقّق → إزالة تكرار → إدراج في الطابور → مزامنة تسلسلية → إطلاق |

أحداث النشر ذات الصلة: `push` إلى فرع مُراقَب أو الفرع الافتراضي للمستودع،
و`repository_dispatch`، و`release` (`published`/`released`/`prereleased`)،
و`repository` (`renamed`/`deleted`/`archived`/`unarchived`). ويُقرّ `ping` دون
مزامنة. أما دفع الوسوم، والفروع الأخرى، و`workflow_run`، وتحريرات الإصدارات فتُقرّ
وتُتجاهل.

تسير المزامنات عبر طابور واحد. التسليم المكرّر أثناء انتظاره يُجاب بـ
`202 duplicate`؛ والطابور الممتلئ يُجاب بـ `503` مع `Retry-After: 5`.
وSIGTERM/SIGINT يوقفان قبول العمل، ويُصرّفان المهام المقبولة خلال
`shutdownTimeoutSeconds`، ثم يُغلقان المستمع.

خصائص الأمان، المُختبَرة:

- `X-Hub-Signature-256` هو HMAC على **البايتات الخام**؛ ويجب أن تكون خوارزمية
  الترويسة `sha256`، وأن يكون الملخّص 64 محرفًا سادسيًا، والمقارنة زمن ثابت.
- لا يُثبَّت معرّف تسليم إلا **بعد** نجاح المزامنة. فالمزامنة الفاشلة يمكن أن
  يعيدها GitHub؛ والناجحة لا يمكن إعادة تشغيلها.
- وضع `signed-timestamp` يوقّع `<unix-seconds>.<body>` ويرفض الطلبات خارج
  `toleranceSeconds`، فينتهي صلاحية الطلب الملتقَط. وتجزئة الجسم نفسها داخل
  النافذة تُعدّ تكرارًا.
- يُحدَّد حجم الجسم قبل التحقق؛ ويجب أن يكون JSON كائنًا؛ وأسماء المستودعات يجب
  أن تكون `owner/name`؛ والمستودعات غير المُراقَبة تُتجاهل.

```console
$ export LOOM_WEBHOOK_SECRET="$(openssl rand -hex 32)"
$ bun src/cli.ts serve --config fixtures/demo.config.json --fixture fixtures/github --store .loom-demo --port 8787
loom serve: listening on http://127.0.0.1:8787
loom serve: webhook path /webhook, secret from LOOM_WEBHOOK_SECRET
loom serve: 2 watched repositories, 2 triggers

$ curl -s localhost:8787/healthz
{"ok":true,"service":"loom","snapshot":null,"createdAt":null}
```

## التحقق

```bash
bun run typecheck      # tsc --noEmit, strict + noUncheckedIndexedAccess
bun test               # 224 اختبارًا، 23 ملفًا
bun run build          # bundles src/cli.ts to dist/cli.js
bun run demo:determinism
bun run bench          # conditional-request and deploy measurements
bun run verify         # all of the above plus a fixture sync
```

الحتمية على جهازي:

```console
$ bun run demo:determinism
loom determinism: ok — sha256:8aa70586ead8f545f40b88c1c50edfcda4684ba37cc2080da672a1fad0fd74ad (2 repos, 4 releases)
  store A: created, then unchanged (8 conditional 304s)
  store B: created independently, 1 identical objects in 1 prefix dir(s)
  verify: A 20 checks ok, B 20 checks ok
```

قائمة تغطية الاختبارات، ومخرجات القياس، وتشغيل الاكتشاف الحيّ في
[docs/VERIFICATION.md](docs/VERIFICATION.md).

## القيود

حدود التنفيذ الحالي:

- **استعلام دوري، لا بثّ.** لا يملك GitHub قناة دفع للبيانات الوصفية للمستودعات؛
  ويستخدم `watch` طلبات شرطية، لكن التشغيل يكلّف طلبًا لكل نقطة نهاية مُهيَّأة.
  واستجابات `304` لا تستهلك حدّ المعدّل.
- **لا GitHub App / OAuth.** المصادقة رمز حامل من البيئة. والقراءات العامة تعمل
  مجهولةً بحدّ 60 طلبًا في الساعة.
- **عملية واحدة تملك المخزن.** قفل `loom.lock` يرفض كاتبًا ثانيًا (الخروج 8)،
  ويُستولى على قفل قديم بعد عشر دقائق. والقفل محلي على المضيف، لا موزَّع.
- **تسليم الخطّافات مرة واحدة على الأقل.** صندوق الصادر وترويسة
  `X-Loom-Delivery: <snapshot>` يجعلان إعادة المحاولة خاملة؛ ولا يُدَّعى "مرة
  واحدة بالضبط" عبر انقطاع شبكة اعتباطي.
- **مزامنة كاملة لكل خطّاف.** الدفع يُطلق مزامنة كل مستودع مُهيَّأ، لا المستودع
  المدفوع فقط. وهذا صحيح لكنه ليس أدنى حدّ.
- **الإصدارات محدودة بالإعداد.** `releases` يسقف المداخل المُصدَّرة عند 100؛
  ويُتبع الترقيم حتى العدد المطلوب فقط.
- **الأسماء البديلة يدوية.** يجب إضافة إعادات تسمية المستودعات إلى `aliases`؛ ولا
  تُتبَع بيانات إعادة التوجيه من GitHub تلقائيًا. والاكتشاف محدود بالمالك:
  المستودع المنقول إلى مالك آخر يحتاج مدخلًا صريحًا أو مالك اكتشاف مضافًا.
- **فحص الأسرار قائم على الأنماط.** يلتقط أشكال GitHub وSlack وOpenAI وAWS وJWT
  والمفاتيح الخاصة وخطّافات Vercel، ويرفض تخزينها. وهو حاجز، لا ضمان.
- **اللقطات غير موقَّعة.** هي معنونة بالمحتوى، لا منسوبة. وفحوص السلامة تكشف
  التلف، لا كاتبًا خبيثًا.
- **`verify` يتطلّب لقطة مثبَّتة.** المخزن الفارغ يُفشل `manifest-present` بحكم
  التصميم؛ و"لا شيء للتحقق" ليس "مُتحقَّقًا".
- **نقل ملف الاختبار نموذج.** يعيد تشغيل استجابات GitHub المُسجَّلة بدلالات ETag؛
  ولا يستطيع إنتاج كل حالة حافة في GitHub.
- **لا يُدَّعى نقع طويل المدة.** اختبار النقع يغطّي 50 دورة؛ والنقع لساعات أو
  أيام والتجاوز متعدّد المضيفين عمل تشغيلي متبقٍّ.

التفاصيل التشغيلية وخطوات الاستعادة والمقاييس في
[docs/OPERATIONS.md](docs/OPERATIONS.md)، وعقد تكامل الموقع في
[docs/SITE_CONTRACT.md](docs/SITE_CONTRACT.md).

## الترخيص

MIT © Mohamed Salahy

[النسخة الإنجليزية](README.md)

</div>
