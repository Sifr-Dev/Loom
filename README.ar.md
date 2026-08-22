<div dir="rtl" align="right">

# Loom

<img src="assets/mark.svg" alt="Sifr" width="64" height="64">

[English](README.md) | **العربية**

يحوّل Loom مستودعات GitHub العامة إلى بيانات المشاريع التي يعرضها موقع
شخصي. أشِر إليه بمالك أو بقائمة مستودعات صريحة؛ فيقرأ البيانات الوصفية واللغات
والإصدارات ومقتطفات README والفروع وآخر التزام، ثم يشتق سجل `loom/site@1`
واحدًا حتميًا. الحالة نفسها في GitHub تُنتج البايتات نفسها دائمًا، فيستطيع الموقع
تخزين السجل ومقارنته بالنسخة المنشورة ولا ينشر إلا عند التغيير.

[![CI](https://github.com/Sifr-Dev/Loom/actions/workflows/ci.yml/badge.svg)](https://github.com/Sifr-Dev/Loom/actions/workflows/ci.yml)
[![Bun](https://img.shields.io/badge/Bun-1.4-black)](https://bun.sh)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![Version](https://img.shields.io/badge/version-0.3.0-black)](CHANGELOG.md)

والاسم هو النول: تُسحَب خيوط عامة كثيرة إلى الداخل، ويخرج قماش واحد.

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
- **فروق بمعرّفات ثابتة.** الكيانات هي `repo:owner/name`، و
  `release:owner/name@tag`، و `head:owner/name`. والفرق قائمة مرتّبة من أحداث
  `added` و `updated` و `removed` مع أسماء الحقول المتغيّرة.
- **يصمد أمام إعادة التسمية.** يربط جدول أسماء بديلة معرّف المستودع القديم بمعرّفه
  الجديد، فتكون إعادة التسمية حدث `updated` واحدًا فيه `previousId`، لا حذفًا
  وإضافة. وإعادة تسمية الحساب تُعالَج بالطريقة نفسها عبر `ownerAliases`.
- **يُصدر سجل الموقع.** يشتق `loom export` سجل `loom/site@1` حتميًا من لقطة، فلا
  يحتاج الموقع إلى عميل GitHub ولا إلى ملف تعريفي مكتوب بيد. انظر
  [docs/SITE_CONTRACT.md](docs/SITE_CONTRACT.md).
  ويشرح [docs/SITE_INTEGRATION.md](docs/SITE_INTEGRATION.md) خطوات إضافة السجل
  إلى موقع، مع مثال ثابت يعمل في المتصفح.
- **لا يُضيّع نشرًا.** اللقطة المتغيّرة تكتب صندوق صادر متينًا، ثم تُثبّت، ثم
  تُشغّل الخطّافات؛ ولا يُفرَّغ الصندوق إلا بعد الإقرار. والانهيار أو فشل خطّاف
  يُعيد المحاولة في الاستقصاء التالي.
- **يُسلسل خطّافات الويب.** يتحقّق `loom serve` من تواقيع HMAC، ويزيل تكرار
  معرّفات التسليم، ويشغّل المزامنات عبر طابور واحد محدود مع ضغط خلفي صريح `503`
  بدل تزامن غير محدود.

## التثبيت

يعمل Loom على Bun 1.1 أو أحدث. ويعمل SDK أيضًا على Node 20 أو أحدث؛ أما سطر
الأوامر و`loom serve` فيحتاجان Bun. الحزمة جاهزة للنشر على npm لكنها ليست على
السجل بعد، فثبّتها من المستودع:

```sh
git clone https://github.com/Sifr-Dev/Loom.git
cd Loom
bun install
bun run build
```

من مشروع آخر، اعتمد على مجلد الاستنساخ أو على حزمة مضغوطة:

```sh
# اعتمد على مجلد الاستنساخ
bun add ../Loom

# أو اضغطها واعتمد على الملف
(cd ../Loom && bun pm pack)
bun add ../Loom/sifr-dev-loom-0.3.0.tgz
```

يكتب `bun run build` الملف `dist/index.js` (مدخل Bun و Node)، و `dist/browser.js`
(مدخل البيانات الخالي من أي بيئة)، و `dist/cli.js`، وتعريفات الأنواع في
`dist/types`. ويشغّل `bun run verify` فحص الأنواع والاختبارات والبناء ومزامنة
تجريبية دون اتصال وإثبات الحتمية.

## البدء السريع

الملف `sync.ts`، خمسة أسطر، بلا رمز للقراءات العامة:

```ts
import { Loom } from "@sifr-dev/loom";
const loom = await Loom.open({ repos: ["Sifr-Dev/Loom"], store: ".loom" });
const outcome = await loom.sync();
console.log(outcome.status, outcome.snapshot.id);
await loom.close();
```

```console
$ bun sync.ts
created sha256:1e539bf4af57b419f56d1a7c521aaa6c7eb2dd751dde933cdf3d5d9866aaf006
$ bun sync.ts
unchanged sha256:1e539bf4af57b419f56d1a7c521aaa6c7eb2dd751dde933cdf3d5d9866aaf006
```

التشغيل الأول يثبّت لقطة؛ والثاني يقرأ GitHub بطلبات شرطية، ويرى الحالة نفسها،
فلا يثبّت شيئًا. و `GITHUB_TOKEN=... bun sync.ts` يرفع حدّ 60 طلبًا في الساعة
المخصّص للقراءات المجهولة؛ ولا يوسّع أبدًا ما يُخزَّن.

وسطر الأوامر يفعل الشيء نفسه من مجلد الاستنساخ، دون اتصال، على ملف استجابات
مُسجَّل:

```bash
bun src/cli.ts sync --config fixtures/demo.config.json --fixture fixtures/github --store .loom-demo
bun src/cli.ts export --store .loom-demo --out site.json
bun src/cli.ts verify --store .loom-demo
```

```console
$ bun src/cli.ts sync --config fixtures/demo.config.json --fixture fixtures/github --store .loom-demo
loom sync: created sha256:8aa70586ead8f545f40b88c1c50edfcda4684ba37cc2080da672a1fad0fd74ad (2 repos, 4 releases, 0 not-modified, 22ms)
  added   head:sifr-dev/loom
  added   head:sifr-dev/stele
  added   release:sifr-dev/loom@v0.1.0
  added   release:sifr-dev/stele@v0.1.0
  added   release:sifr-dev/stele@v0.2.0
  added   release:sifr-dev/stele@v0.3.0-rc.1
  added   repo:sifr-dev/loom
  added   repo:sifr-dev/stele

$ bun src/cli.ts export --store .loom-demo --out site.json
loom export: wrote site.json from sha256:8aa70586ead8f545f40b88c1c50edfcda4684ba37cc2080da672a1fad0fd74ad (sha256:f28846551d82d7357cae43572328b2d82c6681910a44c252b5ba5a033f36fee2)
```

## ماذا يحتوي سجل الموقع

يكتب `loom export` JSON مقنَّنًا، فيه `snapshot` بمعرّف اللقطة، و `schema` بالقيمة
`loom/site@1`. وللسجل سبعة مفاتيح عليا:

```ts
type SiteRecord = {
  schema: "loom/site@1";
  snapshot: string;              // "sha256:<64 hex>"، اللقطة المثبَّتة
  complete: boolean;             // false عندما يخلو مستودع من البيانات ومن نسخة سابقة
  projects: SiteProject[];       // مرتّبة بالمعرّف
  aliases: { from: string; to: string }[];        // معرّف المستودع القديم -> الحالي
  ownerAliases: { from: string; to: string }[];   // تسجيل الدخول القديم -> الحالي
  errors: { repo: string; code: string; message: string; retained?: true }[];
};
```

وكل مشروع يحمل البيانات الوصفية التي يعرضها GitHub مع النشاط الذي تحتاجه البطاقة،
و `null` والمصفوفات الفارغة هي قيمة الغياب الصريحة:

```ts
type SiteProject = {
  id: string;                    // "owner/name" بأحرف صغيرة، المفتاح الثابت
  slug: string;                  // اسم صالح لعنوان URL
  owner: string;
  name: string;
  fullName: string;              // كتابة GitHub الأصلية
  description: string | null;
  homepage: string | null;
  topics: string[];              // مرتّبة
  language: string | null;
  languages: { name: string; bytes: number }[];  // تنازليًا بالبايتات، ثم بالاسم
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
  release: SiteRelease | null;   // أحدث إصدار غير مسوّدة
  releases: SiteRelease[];       // الأحدث أولًا، غير المسوّدة فقط
  head: SiteHead | null;         // آخر التزام على الفرع الافتراضي

  // تظهر فقط عند تشغيل علم الجمع المطابق:
  readme?: SiteReadme | null;    // path و sha و size و htmlUrl ومقتطف محدود
  branches?: SiteBranch[];
  commitComments?: SiteComment[];
  issueComments?: SiteComment[];
  workflows?: SiteWorkflow[];
  ci?: SiteCi | null;
};
```

أحد المشاريع من تصدير حقيقي، كما كُتب إلى القرص تمامًا:

```json
{
  "id": "sifr-dev/stele",
  "slug": "stele",
  "owner": "Sifr-Dev",
  "name": "Stele",
  "fullName": "Sifr-Dev/Stele",
  "description": "Docs-as-code static site builder with link, anchor, and contract checks",
  "homepage": "https://sifr.is-a.dev/stele",
  "topics": ["bun", "documentation", "static-site"],
  "language": "TypeScript",
  "languages": [{ "bytes": 184320, "name": "TypeScript" }, { "bytes": 9216, "name": "JavaScript" }],
  "license": "MIT",
  "stars": 41,
  "forks": 8,
  "watchers": 4,
  "openIssues": 3,
  "archived": false,
  "fork": false,
  "defaultBranch": "main",
  "htmlUrl": "https://github.com/Sifr-Dev/Stele",
  "createdAt": "2025-01-06T09:00:00Z",
  "updatedAt": "2025-01-06T18:42:00Z",
  "pushedAt": "2025-01-06T18:42:00Z",
  "release": {
    "tag": "v0.3.0-rc.1",
    "name": "Stele 0.3.0 rc1",
    "publishedAt": "2025-01-06T09:00:00Z",
    "prerelease": true,
    "url": "https://github.com/Sifr-Dev/Stele/releases/tag/v0.3.0-rc.1"
  },
  "releases": [
    { "tag": "v0.3.0-rc.1", "name": "Stele 0.3.0 rc1", "publishedAt": "2025-01-06T09:00:00Z", "prerelease": true, "url": "https://github.com/Sifr-Dev/Stele/releases/tag/v0.3.0-rc.1" },
    { "tag": "v0.2.0", "name": "Stele 0.2.0", "publishedAt": "2025-01-06T10:00:00Z", "prerelease": false, "url": "https://github.com/Sifr-Dev/Stele/releases/tag/v0.2.0" },
    { "tag": "v0.1.0", "name": "Stele 0.1.0", "publishedAt": "2025-01-06T16:30:00Z", "prerelease": false, "url": "https://github.com/Sifr-Dev/Stele/releases/tag/v0.1.0" }
  ],
  "head": {
    "sha": "423548f2a1c4c9d0e5b6a7f8091a2b3c4d5e6f70",
    "shortSha": "423548f2a1c4",
    "message": "docs: describe Stele as a Bun program rather than a binary",
    "author": "Mohamed Salahy",
    "committedAt": "2025-01-06T18:41:00Z",
    "url": "https://github.com/Sifr-Dev/Stele/commit/423548f2a1c4c9d0e5b6a7f8091a2b3c4d5e6f70"
  }
}
```

القوائم مرتّبة سلفًا: المشاريع بالمعرّف، والإصدارات بالأحدث أولًا، والمواضيع
أبجديًا. ولا يرتّب الموقع شيئًا. وتظهر `readme` و `branches` و `commitComments`
و `issueComments` و `workflows` و `ci` فقط عندما يشغّلها `collect`. ومخطط JSON
المنشور في [`schema/site@1.json`](schema/site@1.json)، والاختبارات تتحقق من
تصدير حقيقي مطابقته.

والإثراء عمل الموقع: العنوان القصير والتصنيف والسرد وبقية الحقول المكتوبة بيد
تبقى في مستودع الموقع وتُدمج بالـ `project.id`. والمستودع المكتشَف حديثًا يعرض
بطاقة عامة في التصدير التالي دون تعديل مصدر الموقع.

## استخدامه كوحدة داخل موقع

`@sifr-dev/loom/browser` هو النصف الخالي من أي بيئة في الحزمة. لا يحتوي رسم
وحداته على أي وحدة `node:` ولا على متغيّر Bun عام ولا على `Buffer` أو `process`،
لذا يعمل الاستيراد نفسه في صفحة وعامل (worker) ودالة طرفية وفي Bun و Node. يقرأ
الحالة العامة عبر `fetch` ويشتق السجل في الذاكرة:

```ts
import { collectSite } from "@sifr-dev/loom/browser";
const record = await collectSite({ repos: ["Sifr-Dev/Loom"], releases: 3 });
console.log(record.projects.map((p) => p.id), record.projects[0]?.stars);
```

```console
$ bun site.ts
[ "sifr-dev/loom" ] 0
```

ويُصدّر المدخل نفسه `GitHubClient` و `computeSnapshot` و `diffSnapshots` و
`buildSiteRecord` و `renderSiteModule` و `siteDigest` و `MemoryCache` وناقل ملف
الاستجابات، فيستطيع الموقع استخدام طبقة واحدة بدل النداء الكامل. مرّر `token` لرفع حدّ المعدّل، و `fetch` لتوجيه الطلبات عبر وسيط.

والموقع المنشور يقرأ عادةً السجل الذي نشرته CI مسبقًا ويستورد الأنواع فقط:

```ts
import type { SiteRecord } from "@sifr-dev/loom/browser";

const record = (await (await fetch("/data/site.json")).json()) as SiteRecord;
if (record.schema !== "loom/site@1") throw new Error(`unsupported ${record.schema}`);
if (!record.complete) throw new Error("refusing to render an incomplete record");
const active = record.projects.filter((project) => !project.archived);
```

ولموقع TypeScript، يكتب الأمر
`loom export --format ts --package none --out projects.ts` وحدة مكتفية بذاتها فيها
`PROJECTS` و `CURATED` و `SNAPSHOT` و `enrich()`، فلا يحتاج الموقع إلى تثبيت
الحزمة وقت البناء. والملف المولَّد يستخدم السجل نفسه، و `loom export --check`
يخرج بالرمز `7` عندما يصبح قديمًا.

وللحزمة ثلاثة مداخل:

| المحدِّد | بيئة التشغيل | المحتوى |
| --- | --- | --- |
| `@sifr-dev/loom` | Bun أو Node | `Loom` و `runSync` و `SnapshotStore` وخطّافات الويب والخطّافات والمقاييس |
| `@sifr-dev/loom/browser` | أي بيئة | الأنواع والعميل والذواكر والفرق وسجل الموقع ومولّد الوحدة |
| `@sifr-dev/loom/schema/site@1.json` | أي بيئة | مخطط JSON للسجل |

ويعمل المدخل الجذري والمخزن أيضًا في Node 20 أو أحدث؛ أما قراءة ملف الإعداد عبر
`Loom.open("loom.config.json")` وأمر `serve` فتستخدمان واجهات Bun، فمرّر كائن
إعداد إلى `Loom.open` في Node وشغّل مستقبل HTTP على Bun.

و `examples/portfolio-sync` مستهلك قابل للتشغيل يعتمد على الحزمة المبنية باسمها.
وواجهة API الكاملة في [docs/SDK.md](docs/SDK.md).

## ما لا يفعله

- **لا نشر على npm بعد.** الحزمة تُبنى وتُضغط وتُثبَّت بنجاح؛ والنشر خطوة إصدار
  منفصلة برمز سجل.
- **استعلام دوري، لا بثّ.** لا يملك GitHub قناة دفع للبيانات الوصفية للمستودعات؛
  ويستخدم `watch` طلبات شرطية، لكن التشغيل يكلّف طلبًا لكل نقطة نهاية مُهيَّأة.
  واستجابات `304` لا تستهلك حدّ المعدّل.
- **لا GitHub App ولا OAuth.** المصادقة رمز حامل من البيئة. والقراءات العامة تعمل
  مجهولةً بحدّ 60 طلبًا في الساعة.
- **لا مستودعات خاصة.** أي استجابة خاصة أو داخلية تُرفض بالسياسة قبل تخزينها.
- **عملية واحدة تملك المخزن.** قفل `loom.lock` يرفض كاتبًا ثانيًا (الخروج 8)،
  ويُستولى على قفل قديم بعد عشر دقائق. والقفل محلي على المضيف، لا موزَّع.
- **تسليم الخطّافات مرة واحدة على الأقل.** صندوق الصادر وترويسة
  `X-Loom-Delivery: <snapshot>` يجعلان إعادة المحاولة خاملة؛ ولا يُدَّعى "مرة
  واحدة بالضبط" عبر انقطاع شبكة اعتباطي.
- **مزامنة كاملة لكل خطّاف.** الدفع يُطلق مزامنة كل مستودع مُهيَّأ، لا المستودع
  المدفوع فقط.
- **الإصدارات محدودة بالإعداد.** `releases` يسقف المداخل المُصدَّرة عند 100.
- **الأسماء البديلة يدوية للمستودعات.** يجب إضافة إعادة تسمية المستودع إلى
  `aliases`؛ ولا تُتبَع بيانات إعادة التوجيه من GitHub تلقائيًا. والاكتشاف محدود
  بالمالك، فالمستودع المنقول إلى مالك آخر يحتاج مدخلًا صريحًا أو مالك اكتشاف
  مضافًا.
- **فحص الأسرار قائم على الأنماط.** يلتقط أشكال GitHub و Slack و OpenAI و AWS
  و JWT والمفاتيح الخاصة وخطّافات Vercel، ويرفض تخزينها. وهو حاجز، لا ضمان.
- **اللقطات غير موقَّعة.** هي معنونة بالمحتوى، لا منسوبة. وفحوص السلامة تكشف
  التلف، لا كاتبًا خبيثًا.
- **مدخل المتصفح لا يحفظ شيئًا.** يقرأ ويشتق فقط. المخزن وخطّافات الويب
  والخطّافات وسطر الأوامر تحتاج Bun؛ والمتصفح يُبقي السجل في الذاكرة أو في
  التخزين الذي يستخدمه الموقع أصلًا.

## الأوامر

| الأمر | ما يفعله | الخروج |
| --- | --- | --- |
| `loom sync` | يجلب، ويقارن بـ HEAD، ويثبّت عند التغيير فقط، ويُطلق الخطّافات اختياريًا | 0، 1، 6 جزئي، 8 مشغول |
| `loom watch` | يكرّر `sync` على فترة زمنية بطلبات شرطية | 0، 1، 6 |
| `loom serve` | مستقبل خطّافات ويب؛ يتحقّق، ويصفّ، ويزامن، ويُطلق، ويُصرّف عند الإشارة | 0 عند إيقاف نظيف |
| `loom export` | يُصدر `loom/site@1` كـ JSON أو وحدةً مطبوعة الأنواع (`--format ts`)؛ و `--check` يحكم إعادة النشر | 0، 7 قديم |
| `loom diff` | يقارن `--from` (الافتراضي `HEAD`) مع `--to` (الافتراضي `remote`) | 0 متغيّر، 7 بلا تغيير |
| `loom verify` | يعيد تجزئة كل blob، ويعيد فحص البيان والترتيب، ويفحص بحثًا عن أسرار | 0، 3 عند الفشل |
| `loom snapshot` | يقرأ المصدر ويطبع اللقطة أو يكتبها دون تثبيت | 0 |
| `loom doctor` | تشخيص دون شبكة للإعداد والمخزن والذاكرة والأسرار والخطّافات؛ و `--fix` يستعيد | 0، 3 عند فشل فحص |
| `loom migrate` | يرقّي مخطط المخزن على القرص | 0، 2 مخطط غير مدعوم |

الرايات العامة: `--help` و `--version`. وكل أمر يقبل `--config <path>` و
`--store <path>` و `--fixture <dir>` و `--json` حيث ينطبق. وتقبل أوامر البيانات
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
حسّاسة لحالة الأحرف، وتُتبَع السلاسل مع حماية من الدوران. و `branches` قائمة
سماح لدفعات خطّافات الويب؛ ويُقرأ الرأس دائمًا من الفرع الافتراضي في GitHub، فلا
يفوت مستودع فرعه `master`.

`discovery.owners` يجعل المستودعات العامة الجديدة تظهر دون تعديل إعداد Loom أو
مصدر الموقع، وفق سياسة تضمين واستبعاد حتمية. ويُبقي `ownerAliases` إعادة تسمية
الحساب قانونية: يُعاد كتابة تسجيل الدخول القديم إلى الحالي قبل كل طلب.
و `collect` اختياري ومحدود، فلا يستطيع مستودع كثير النشاط أن ينفخ اللقطة بلا حدّ.

كل مفتاح، وقواعد الأسماء البديلة والاكتشاف، وحدود الخصوصية، وحدود الجمع،
ونطاقات المصادقة موثّقة في [docs/CONFIGURATION.md](docs/CONFIGURATION.md). وعقد
الموقع في [docs/SITE_CONTRACT.md](docs/SITE_CONTRACT.md).

## تخطيط المخزن

```text
.loom/
  manifest.json            # المؤشر الوحيد: المخطط، ومعرّف اللقطة، وcreatedAt، والإحصاءات، والمصدر
  objects/ab/cdef….json    # بايتات JSON قياسية مسمّاة بـ sha256 لتلك البايتات
  cache/http.json          # من ETag إلى الجسم، فتُجاب 304 دون حمولة
  webhook-state.json       # معرّفات التسليم المعالَجة وبصمات الحمولات الموقَّعة
  outbox.json              # فرق معلّق لم تُقرّه كل خطّافاته بعد
  loom.lock                # قفل كاتب واحد (O_EXCL ذرّي، ويُعدّ قديمًا بعد 10 دقائق)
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

## كيف يعمل

```text
src/
  index.ts                   المدخل العام (تصديرات مطبوعة الأنواع، Bun وNode)
  browser.ts                 مدخل بلا بيئة: العميل، والفرق، وسجل الموقع
  sdk.ts                     صنف Loom: المزامنة، والإضافات، والأحداث، وخطّاف الويب، ودورة الحياة
  cli.ts, args.ts            توزيع الأوامر وتحليل صارم للرايات
  config.ts                  التحقق من المخطط، والافتراضيات، وجدول الأسماء البديلة، وسياسة الجمع
  canonical.ts, digest.ts    JSON القياسي وعناوين المحتوى
  sha256.ts                  SHA-256 بلا اعتماديات لكل بيئة تشغيل
  concurrency.ts             تفرّع محدود مرتّب مع إلغاء
  secrets.ts                 فاحص أنماط بيانات الاعتماد، وتنقيح السجلات
  log.ts, metrics.ts         سجلات مُهيكلة؛ وعدّادات ومقاييس Prometheus
  queue.ts                   طابور مزامنة خطّافات تسلسلي يزيل التكرار ومحدود
  site.ts                    سجل المستهلك loom/site@1 الحتمي
  site-module.ts             وحدة PROJECTS/CURATED مطبوعة الأنواع مع enrich()
  migrate.ts                 ترحيل مخطط القرص
  compute.ts                 قراءة لقطة وتقنينها وعنونتها دون مخزن
  github/
    client.ts                طلبات GET شرطية، وتصفيح Link، وإعادة محاولة بتذبذب، وميزانية معدّل
    discovery.ts             اكتشاف المالك العام مُصفَّحًا مع سياسة التضمين والاستبعاد
    guard.ts                 تأكيد أن المستودع عام فقط
    collect.ts               جمع مستودعات محدود، مع الاحتفاظ عند الفشل
    cache.ts                 مخزن ETag مع استعادة؛ وmemory-cache.ts هو النقي
  snapshot.ts, entities.ts   التقنين، والمعرّفات الثابتة، والبصمات
  diff.ts                    أحداث الإضافة والتحديث والحذف وإعادة التسمية
  store.ts                   كائنات معنونة بالمحتوى، والبيان، وصندوق الصادر، والقفل، والتحقق
  webhook/
    signature.ts             HMAC-SHA256، ومقارنة زمن ثابت، وطوابع زمنية
    delivery.ts              سجل متين لمعرّفات التسليم وبصمات الحمولات
    receiver.ts              التحقق وتصنيف الأحداث واكتشاف الفروع
  triggers.ts                Vercel وrepository_dispatch وخطّاف ويب موقَّع
  pipeline.ts                الحساب ثم الفرق ثم التثبيت ثم صندوق الصادر ثم الإطلاق
  serve-handler.ts           /healthz و/readyz و/state و/metrics وPOST للخطّاف
```

تدفّق البيانات: `GitHubClient` (شرطي، مُخزَّن) -> `collectSnapshot` ->
`normalizeSnapshot` -> `digestOf` -> `SnapshotStore.put` -> `diffSnapshots` ->
`SnapshotStore.commit` -> صندوق الصادر -> `dispatchTriggers` -> تفريغ الصندوق.
ويشتق `buildSiteRecord` سجل `loom/site@1` من اللقطة المثبَّتة.

معرّفات الأحداث: `repo:owner/name` يغطّي البيانات الوصفية والمواضيع واللغات
والترخيص والعدّادات والأرشفة والفرع الافتراضي والطوابع الزمنية؛
و `release:owner/name@tag` يغطّي الوسم والاسم ووقت النشر وعلم الإصدار المبدئي
وعنوان الإصدار؛ و `head:owner/name` يغطّي SHA والرسالة والمؤلف وتاريخ الالتزام. وتسرد
أحداث `updated` الحقول العليا المتغيّرة. والأحداث مرتّبة بالمعرّف والنوع، فيطبع
تشغيلان على الزوج نفسه من اللقطات مخرجات متطابقة.

## خطّافات الويب

يربط `loom serve` العنوان `127.0.0.1:8787` افتراضيًا:

| المسار | السلوك |
| --- | --- |
| `GET /healthz` | الحياكة مع معرّف اللقطة الحالي وعمق الطابور |
| `GET /readyz` | 503 أثناء التصريف أو عندما يتعذّر قراءة المخزن |
| `GET /state` | البيان، أو `null` قبل أول مزامنة |
| `GET /metrics` | عدّادات ومقاييس Prometheus للـ HTTP والمزامنة والخطّافات والطابور |
| `POST /webhook` | خطّاف ويب GitHub: تحقّق -> إزالة تكرار -> إدراج في الطابور -> مزامنة تسلسلية -> إطلاق |

أحداث النشر ذات الصلة: `push` إلى فرع مُراقَب أو الفرع الافتراضي للمستودع،
و `repository_dispatch`، و `release` (`published`/`released`/`prereleased`)،
و `repository` (`renamed`/`deleted`/`archived`/`unarchived`). ويُقرّ `ping` دون
مزامنة. أما دفع الوسوم، والفروع الأخرى، و `workflow_run`، وتحريرات الإصدارات فتُقرّ
وتُتجاهل.

خصائص الأمان، المُختبَرة:

- `X-Hub-Signature-256` هو HMAC على **البايتات الخام**؛ ويجب أن تكون خوارزمية
  الترويسة `sha256`، وأن يكون الملخّص 64 محرفًا سادسيًا، والمقارنة زمن ثابت.
- لا يُثبَّت معرّف تسليم إلا بعد نجاح المزامنة، فالمزامنة الفاشلة يمكن أن يعيدها
  GitHub؛ والناجحة لا يمكن إعادة تشغيلها.
- وضع `signed-timestamp` يوقّع `<unix-seconds>.<body>` ويرفض الطلبات خارج
  `toleranceSeconds`.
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
bun run typecheck      # tsc --noEmit، صارم مع noUncheckedIndexedAccess
bun test               # 244 اختبارًا، 27 ملفًا
bun run build          # dist/index.js، dist/browser.js، dist/cli.js، dist/types
bun run demo:determinism
bun run verify         # كل ما سبق مع مزامنة تجريبية
```

الحتمية على عتاد القياس:

```console
$ bun run demo:determinism
loom determinism: ok sha256:8aa70586ead8f545f40b88c1c50edfcda4684ba37cc2080da672a1fad0fd74ad (2 repos, 4 releases)
  store A: created, then unchanged (8 conditional 304s)
  store B: created independently, 1 identical objects in 1 prefix dir(s)
  verify: A 20 checks ok, B 20 checks ok
```

ويغطّي الاختبار عقد الموقع، والتحقق من المخطط، وبناء مدخل البيانات للمتصفح،
وسلامة اللقطة والمخزن، وحالات fuzz، ونقعًا من 50 دورة. وقائمة التغطية وأرقام
المزامنة المقيسة في [docs/VERIFICATION.md](docs/VERIFICATION.md)، والتفاصيل
التشغيلية وخطوات الاستعادة في [docs/OPERATIONS.md](docs/OPERATIONS.md).

## الترخيص

MIT © Mohamed Salahy

[النسخة الإنجليزية](README.md)

</div>
