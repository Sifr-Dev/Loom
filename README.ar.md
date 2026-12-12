<div dir="rtl" align="right">

# Loom

<p align="center"><img src="assets/brand/product.svg" alt="Loom" width="64" height="64"></p>

[English](README.md) | **العربية**

Loom حزمة تطوير بـ TypeScript تحوّل مستودعات GitHub العامة إلى لقطات حتمية
وسجل موقع واحد محدّد الأنواع. وجّهها إلى مالك على GitHub أو إلى قائمة مستودعات
صريحة؛ فتقرأ البيانات الوصفية واللغات والإصدارات وحالة README والفروع وآخر
التزام، ثم تشتق مستند `loom/site@1` مقنَّنًا يعرضه الموقع دون عميل GitHub. الحالة
نفسها في GitHub تُنتج البايتات نفسها دائمًا، فيستطيع الموقع تخزين السجل ومقارنته
بالنسخة المنشورة، ولا ينشر إلا عند التغيير.

الاسم هو النول: تُسحب خيوط عامة كثيرة إلى الداخل، ويخرج قماش واحد.

## لمن هذه الحزمة

- لمن ينشر عدة مستودعات عامة ويريد صفحة أعمال أو فهرس مشاريع يتحدّث تلقائيًا
  عند إضافة مستودع أو إعادة تسميته أو أرشفته أو إصدار نسخة منه.
- لمن يريد أن تعمل خطّافات النشر عند تغيّر محتوى حقيقي، لا عند كل استقصاء أو
  كل دفعة إلى فرع لا يعني الموقع.
- للفرق التي تحتاج بيانات مستودعات عامة داخل موقع ثابت أو عامل ويب أو دالة
  طرفية، دون تمرير رمز GitHub إلى المتصفح.
- لمن يريد ملفًا قابلًا لإعادة الإنتاج بدل قائمة مشاريع يحرّرها بيده.

## التثبيت

```bash
bun add @sifr-dev/loom
# أو
npm install @sifr-dev/loom
```

| الجزء | بيئة التشغيل |
| --- | --- |
| `@sifr-dev/loom` | Bun 1.1 أو أحدث، وNode 20 أو أحدث |
| `@sifr-dev/loom/browser` | أي بيئة توفّر `fetch`: صفحة، عامل ويب، دالة طرفية، Bun، Node |
| أمر `loom` | Bun 1.1 أو أحدث |

ويبني مجلد الاستنساخ الحزمة نفسها كملف مضغوط:

```bash
bun install
bun run build
bun pm pack
bun add ./sifr-dev-loom-1.0.0.tgz
```

## البدء السريع

أنشئ الملف `sync.ts`:

```ts
import { Loom } from "@sifr-dev/loom";

const loom = await Loom.open({ repos: ["Sifr-Dev/Loom"], store: ".loom" });
const outcome = await loom.sync();
console.log(outcome.status, outcome.snapshot.id);
await loom.close();
```

شغّله مرتين على GitHub العام:

```console
$ bun sync.ts
created sha256:2eb282178c14a02b8499e33f38bcc7c4e13d324aaafe78338a6fc7931383d33e
$ bun sync.ts
unchanged sha256:2eb282178c14a02b8499e33f38bcc7c4e13d324aaafe78338a6fc7931383d33e
```

التشغيل الأول يثبّت لقطة. والثاني يرسل طلبات شرطية، ويرى الحالة نفسها، فلا يثبّت
شيئًا. المعرّف هو عنوان المحتوى للحالة المرصودة، لذلك يتغيّر عندما يتغيّر GitHub
لا عندما تتغيّر الساعة. والأمر `GITHUB_TOKEN=... bun sync.ts` يرفع حدّ 60 طلبًا
في الساعة المخصّص للقراءات المجهولة، ولا يوسّع أبدًا ما يخزّنه Loom.

ويعمل المسار نفسه من مجلد الاستنساخ على ملف استجابات مسجّل، بلا شبكة وبلا رمز:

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

$ bun src/cli.ts export --store .loom-doc --out site.json
loom export: wrote site.json from sha256:8aa70586ead8f545f40b88c1c50edfcda4684ba37cc2080da672a1fad0fd74ad (sha256:f28846551d82d7357cae43572328b2d82c6681910a44c252b5ba5a033f36fee2)
```

## سجل الموقع

يكتب `loom export` ملف JSON مقنَّنًا بسبعة مفاتيح في المستوى الأعلى:

```ts
type SiteRecord = {
  schema: "loom/site@1";
  snapshot: string;              // "sha256:<64 hex>"، اللقطة المثبّتة
  complete: boolean;             // false عندما لا يملك مستودع بيانات ولا نسخة سابقة
  projects: SiteProject[];       // مرتبة حسب id
  aliases: { from: string; to: string }[];
  ownerAliases: { from: string; to: string }[];
  errors: { repo: string; code: string; message: string; retained?: true }[];
};
```

وكل مشروع يحمل البيانات الوصفية العامة والنشاط الذي تحتاجه البطاقة. والقيمة
الغائبة تكون `null` أو مصفوفة فارغة، ولا تكون قيمة افتراضية مخترعة:

```ts
type SiteProject = {
  id: string;                    // "owner/name" بأحرف صغيرة، المفتاح الثابت
  slug: string;
  owner: string;
  name: string;
  fullName: string;              // كتابة الاسم كما يعرضها GitHub
  description: string | null;
  homepage: string | null;
  topics: string[];              // مرتبة
  language: string | null;
  languages: { name: string; bytes: number }[];
  license: string | null;        // معرّف SPDX
  stars: number;
  forks: number;
  watchers: number;
  openIssues: number;
  archived: boolean;
  fork: boolean;
  defaultBranch: string;
  htmlUrl: string;
  createdAt: string | null;
  updatedAt: string | null;
  pushedAt: string | null;
  release: SiteRelease | null;   // أحدث إصدار غير مسودة
  releases: SiteRelease[];       // الأحدث أولًا، غير المسودات فقط
  head: SiteHead | null;         // آخر التزام على الفرع الافتراضي

  readme?: SiteReadme | null;    // فقط عندما يكون collect.readme مفعّلًا
  branches?: SiteBranch[];       // فقط عندما يكون collect.branches مفعّلًا
  commitComments?: SiteComment[];
  issueComments?: SiteComment[];
  workflows?: SiteWorkflow[];
  ci?: SiteCi | null;
};
```

مشروع واحد من تصدير فعلي، بحقول مختارة:

```json
{
  "id": "sifr-dev/loom",
  "slug": "loom",
  "fullName": "Sifr-Dev/Loom",
  "description": "Public-repository synchronization engine: deterministic GitHub snapshots, change-only rebuilds, signed webhooks",
  "topics": ["github", "portfolio", "sdk", "sync", "typescript", "webhooks", "zero-dependencies"],
  "language": "TypeScript",
  "license": "MIT",
  "stars": 0,
  "forks": 0,
  "openIssues": 0,
  "defaultBranch": "main",
  "htmlUrl": "https://github.com/Sifr-Dev/Loom",
  "release": null,
  "head": {
    "shortSha": "2486d5bad9e4",
    "committedAt": "2025-07-03T03:53:21Z"
  }
}
```

القوائم مرتبة سلفًا: المشاريع حسب `id`، والإصدارات الأحدث أولًا، والموضوعات
أبجديًا. والصفحة لا تفرز شيئًا. وتظهر `readme` و`branches` و`commitComments`
و`issueComments` و`workflows` و`ci` فقط عندما يفعّلها `collect`. ومخطط JSON
المنشور هو [`schema/site@1.json`](schema/site@1.json)، والاختبارات تتحقق من
تصديرات حقيقية بمطابقته.

ويبقى الإثراء في الموقع: العنوان التسويقي والتصنيف والسرد والحقول المكتوبة بيد
تُدمج حسب `project.id`. والمستودع المكتشف حديثًا يعرض بطاقة عامة في التصدير
التالي دون تعديل مصدر الموقع.

## كيف يعمل

- **الحالة العامة فقط.** الرمز يرفع حدّ المعدّل، ولا يمنح إذنًا بقراءة المستودعات
  الخاصة أو الداخلية. تلك الاستجابة تُرفض قبل تخزينها.
- **طلبات شرطية.** كل طلب GET إلى GitHub يخزّن ETag والجسم. ويرسل التشغيل التالي
  `If-None-Match`، ويعيد الجسم المخزّن عند `304`، فيكون الاستقصاء بلا تغيير
  زهيدًا ولا يستهلك من حدّ المعدّل الأساسي.
- **لقطات معنونة بالمحتوى.** تُقنَّن الحمولة وتُسمّى بـ SHA-256 الخاص بها. ويُنتج
  تشغيلان على الحالة نفسها المعرّف نفسه والبايتات نفسها.
- **فروق كيانات بمعرّفات ثابتة.** الكيانات هي `repo:owner/name` و
  `release:owner/name@tag` و `head:owner/name`. والفرق قائمة مرتبة بأحداث
  الإضافة والتحديث والحذف مع أسماء الحقول المتغيّرة. وإعادة التسمية تحديث واحد
  يحمل `previousId`، لا حذف يتبعه إضافة.
- **صندوق صادر متين.** اللقطة المتغيّرة تكتب الصندوق، ثم تثبّت، ثم تشغّل
  الخطّافات. ولا يُفرَّغ الصندوق إلا بعد الإقرار، فيعيد التشغيل التالي المحاولة
  بعد انهيار أو فشل خطّاف.
- **سجل واحد للموقع.** يشتق `loom export` السجل `loom/site@1` من اللقطة المثبّتة.
  ويستطيع مدخل المتصفح اشتقاق السجل نفسه في الذاكرة عبر `fetch`، ويكتب
  `--format ts --package none` وحدة أنواع لا تحتاج الحزمة وقت البناء.

## الأوامر

| الأمر | ما يفعله | رمز الخروج |
| --- | --- | --- |
| `loom sync` | يجلب، ويقارن بـ HEAD، ويثبّت عند التغيير فقط، ويشغّل الخطّافات اختياريًا | 0، 1، 6 جزئي، 8 مشغول |
| `loom watch` | يعيد `sync` على فاصل زمني بطلبات شرطية | 0، 1، 6 |
| `loom serve` | مستقبل خطّافات HTTP؛ يتحقق ويصفّ ويزامن ويشغّل ويصرّف عند الإشارة | 0 عند إغلاق نظيف |
| `loom export` | يصدر `loom/site@1` بصيغة JSON أو وحدة أنواع؛ و`--check` يحكم إعادة النشر | 0، 7 قديم |
| `loom diff` | يقارن `--from` (الافتراضي `HEAD`) مع `--to` (الافتراضي `remote`) | 0 تغيّر، 7 بلا تغيّر |
| `loom verify` | يعيد حساب كل كتلة، ويتحقق من البيان، ويفحص الأسرار | 0، 3 فشل |
| `loom snapshot` | يقرأ المصدر ويطبع لقطة أو يكتبها دون تثبيت | 0 |
| `loom doctor` | تشخيص دون اتصال للإعداد والمخزن والذاكرة والأسرار والخطّافات | 0، 3 فشل |
| `loom migrate` | يرفع مخطط المخزن على القرص | 0، 2 غير مدعوم |

رموز الخروج: `0` نجاح، `1` فشل، `2` خطأ استخدام، `3` فشل التحقق، `4` مستودع
غير عام، `5` خطّاف غير مصرّح، `6` لقطة جزئية، `7` بلا تغيير، `8` المخزن مشغول.

## التوثيق

| المستند | المحتوى |
| --- | --- |
| [docs/SDK.md](docs/SDK.md) | التثبيت، ومداخل الحزمة، وواجهة `Loom`، والإضافات، والمصادقة، والحدود. |
| [docs/SITE_CONTRACT.md](docs/SITE_CONTRACT.md) | مخطط `loom/site@1`، والضمانات، وسياسة الاكتشاف، ووحدة الأنواع، والإصدارات. |
| [docs/CONFIGURATION.md](docs/CONFIGURATION.md) | كل مفتاح إعداد وقيمته الافتراضية والتحقق منه، والخطّافات وإعدادات الخادم. |
| [docs/VERIFICATION.md](docs/VERIFICATION.md) | طريقة تشغيل الفحوص، والمخرجات المقيسة، وما لا تثبته. |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | الملفات، والتكامل المستمر، وخادم الخطّافات، والبيئة، والاستعادة، والمراقبة. |
| [docs/ar/](docs/ar/) | النسخ العربية للمستندات الخمسة، صفحة لكل صفحة إنجليزية. |

## ما لا يفعله

- **استقصاء، لا بثًا.** لا يوفّر GitHub قناة دفع لبيانات المستودعات الوصفية.
  يستخدم `watch` و`serve` طلبات شرطية، لكن التشغيل البارد يكلّف طلبًا لكل نقطة
  نهاية.
- **لا مستودعات خاصة.** الاستجابات الخاصة والداخلية تُرفض بالسياسة. والمصادقة
  برمز حامل، لا بتطبيق GitHub ولا بمسار OAuth.
- **كاتب واحد لكل مخزن.** القفل محلي لجهاز واحد، وليس قفلًا موزعًا بين أجهزة.
- **تسليم خطّافات مرة على الأقل.** الصندوق الصادر ومفتاح اللقطة يجعلان إعادة
  المحاولة آمنة، لكن التسليم مرة واحدة بالضبط غير مضمون عبر انقطاع شبكة عشوائي.
- **مدخل المتصفح لا يخزّن.** يقرأ ويشتق فقط. ويحتفظ المتصفح بالسجل في الذاكرة أو
  في التخزين الذي يستخدمه الموقع أصلًا.

<p align="center"><picture><source media="(prefers-color-scheme: light)" srcset="assets/brand/lockup-horizontal-light.svg"><img src="assets/brand/lockup-horizontal-dark.svg" alt="Sifr" width="240"></picture><br><sub><a href="https://sifr.is-a.dev/p/loom/">Loom</a> · part of <a href="https://sifr.is-a.dev">Sifr</a> · <a href="assets/brand/README.md">Brand assets</a></sub></p>

## الترخيص

MIT، حقوق النشر 2026 Mohamed Salahy. انظر [LICENSE](LICENSE).

</div>
