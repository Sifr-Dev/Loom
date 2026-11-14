<div dir="rtl" align="right">

[English](../SDK.md) | **العربية**

# حزمة SDK لـ Loom (`@sifr-dev/loom`)

Loom حزمة SDK بـ TypeScript تحوّل مستودعات GitHub العامة إلى لقطات حتمية
وفروق تغيير دقيقة وبيانات موقع محدَّدة الأنواع. وأداة سطر الأوامر مستهلك رفيع
للحزمة نفسها؛ أما التطبيق فيضمّن `Loom` مباشرة.

```
GitHub (public reads, token optional)
        │  ETag / conditional requests, bounded retries
        ▼
   GitHubClient ──► collector ──► canonical snapshot (content addressed)
                                      │
                    ┌─────────────────┼──────────────────┐
                    ▼                 ▼                  ▼
              diff engine      site record        typed site module
             (entity events)   loom/site@1        PROJECTS + enrich()
                    │
                    ▼
        durable outbox ──► triggers (Vercel / GitHub dispatch / webhook)
```

## التثبيت

```bash
bun add @sifr-dev/loom
# or
npm install @sifr-dev/loom
```

| الجزء | بيئة التشغيل |
| --- | --- |
| `@sifr-dev/loom` | Bun 1.1 أو أحدث، وNode 20 أو أحدث |
| `@sifr-dev/loom/browser` | أي بيئة تشغيل تتوفر فيها `fetch`: صفحة أو عامل أو دالة طرفية أو Bun أو Node |
| `@sifr-dev/loom/schema/site@1.json` | أي مستهلك JSON |
| أمر `loom` | Bun 1.1 أو أحدث |

تشحن الحزمة `dist/index.js` (ESM) و`dist/browser.js` و`dist/cli.js` والتعريفات
في `dist/types`. وقراءة ملف الإعداد عبر `Loom.open("loom.config.json")` تستخدم
واجهة ملفات Bun، ويستخدم `loom serve` واجهة HTTP في Bun. أما في Node، فمرّر كائن
إعداد إلى `Loom.open` وشغّل مستقبل الخطّافات على Bun.

## مداخل الحزمة

| المحدِّد | المحتويات |
| --- | --- |
| `@sifr-dev/loom` | `Loom`، و`runSync`، و`SnapshotStore`، والإعداد، والخطّافات، والمشغّلات، والمقاييس |
| `@sifr-dev/loom/browser` | تحليل الإعداد، و`GitHubClient`، والذاكرات المؤقتة، والجمع، والفرق، وسجل الموقع، وعارض الوحدة |
| `@sifr-dev/loom/schema/site@1.json` | مخطط JSON للسجل `loom/site@1` |

يمكن استيراد `@sifr-dev/loom/browser` بأمان في صفحة أو عامل أو دالة طرفية:
فمخطط وحداته لا يحوي أي وحدة مدمجة من `node:` ولا أي متغيّر عام في Bun ولا أي
وصول إلى `Buffer` أو `process`. ويقرأ عبر `fetch` ويستنبط السجل في الذاكرة. أما
الاستمرارية والخطّافات الموقَّعة ومشغّلات النشر فتبقى في المدخل الجذري لأنها
تحتاج إلى نظام ملفات وإلى تنفيذ HMAC.

## البدء السريع

```ts
import { Loom } from "@sifr-dev/loom";

const loom = await Loom.open({ repos: ["Sifr-Dev/Loom"], store: ".loom" });
const outcome = await loom.sync();
console.log(outcome.status, outcome.snapshot.id);
await loom.close();
```

يقبل `Loom.open` مسار إعداد أو كائن `LoomConfig` مُحلَّلًا أو كائن إعداد خامًا.
ويُتحقق من الكائن الخام بالمخطط والقيم الافتراضية نفسها التي يخضع لها
`loom.config.json`. واستخدم `Loom.attach(config, store)` لإعادة استخدام مخزن
مفتوح مسبقًا.

يقرأ الكائن الحالة العامة ويقارنها باللقطة المثبَّتة، ولا يثبّت إلا عندما يكون
فرق الكيانات غير فارغ. والتشغيل الثاني على حالة لم تتغير يطبع `unchanged` ولا
يكتب شيئًا.

```ts
const loom = await Loom.open("loom.config.json", {
  token: process.env.GITHUB_TOKEN, // read by name, never stored or logged
});

loom.subscribe((event) => {
  if (event.type === "sync" && event.outcome.diff.changed) {
    console.log("committed", event.outcome.snapshot.id);
  }
});

const outcome = await loom.sync({ dispatch: true });
console.log(outcome.status, outcome.diff.summary);

const record = await loom.siteRecord();      // loom/site@1
await loom.close();                          // abort in-flight work, release the lock
```

## داخل موقع

```ts
import { collectSite, renderSiteModule } from "@sifr-dev/loom/browser";

const record = await collectSite({
  repos: ["Ada/portfolio", "Ada/notes"],
  releases: 3,
  collect: { readme: true },
});

for (const project of record.projects) {
  console.log(project.fullName, project.stars, project.release?.tag, project.head?.message);
}

const module = renderSiteModule(record, { packageName: "none" });
```

يتحقق `collectSite` من الإعداد بقواعد سطر الأوامر، ويقرأ حالة GitHub العامة،
ويعيد سجل `loom/site@1`. ويقبل كل حقل في `SourceOptions` عدا `config`: `token`
و`fetch` و`cache` (`MemoryCache` افتراضيًا) و`now` و`logger` و`tolerateErrors`
و`previous` و`concurrency` و`signal`. ومرّر `fixture: { transport, baseUrl }` من
`createFixtureTransport` للتشغيل على استجابات مسجَّلة دون شبكة.

ويصدّر المدخل نفسه الطبقات: `GitHubClient` و`computeSnapshot` و`buildSiteRecord`
و`diffSnapshots` و`renderSiteModule` و`siteDigest` و`MemoryCache` و`parseConfig`
و`sha256Hex` وأنواع اللقطة.

## واجهة API

| العضو | الغرض |
| --- | --- |
| `Loom.open(input, options)` / `createLoom(...)` | يحلّ الإعداد ويفتح المخزن. |
| `loom.sync(options)` | يقرأ، ويحسب الفرق، ويثبّت عند التغيير، ويُرسل صندوق الصادر. |
| `loom.snapshot()` | يحسب اللقطة الحالية دون تثبيت. |
| `loom.diff({ from, to })` | فرق الكيانات بين لقطتين. |
| `loom.siteRecord(snapshot?)` | يبني سجل `loom/site@1`. |
| `loom.siteModule(options?)` | يعرض وحدة TypeScript محدَّدة الأنواع. |
| `loom.siteDigest()` | العنوان المعنون بالمحتوى لسجل الموقع. |
| `loom.discover()` | اكتشاف المالكين العامّين دون تثبيت. |
| `loom.subscribe(listener)` | أحداث دورة حياة المزامنة؛ ويعيد دالة لإلغاء الاشتراك. |
| `loom.use(plugin)` | يضيف إضافة بعد الإنشاء. |
| `loom.verifyWebhook(input, { secret })` | يتحقق من خطّاف خام (HMAC). |
| `loom.receiver()` | مستقبل خطّافات موقَّعة قابل لإعادة الاستخدام. |
| `loom.close()` / `loom.drain()` | يجهض العمل الجاري ويحرر القفل. |

ويصدّر المدخل الجذري أيضًا الطبقات الواقعة تحت الصنف: `GitHubClient`
و`discoverRepositories` و`diffSnapshots` و`buildSiteRecord` و`renderSiteModule`
و`SnapshotStore` و`WebhookReceiver` و`runSync`. وتتوفر المجموعة الخالية من
البيئة من `@sifr-dev/loom/browser`.

### أنماط وحدة الموقع

```ts
await loom.siteModule();                         // imports SiteProject from the SDK
await loom.siteModule({ packageName: "none" });  // self-contained types
```

والمكافئ في سطر الأوامر هو `loom export --format ts --package none`. والنمط
المكتفي بذاته يُضمّن `SiteProject` و`SiteRecord` في الملف المولَّد، فلا يحتاج
الموقع المنشور إلى تثبيت `@sifr-dev/loom`. ويبقى نمط استيراد الحزمة الافتراضي
لمستهلكي SDK. والنمطان حتميان ويعملان مع `--check`.

### الإضافات

```ts
const loom = await Loom.open("loom.config.json", {
  plugins: [
    {
      name: "analytics",
      async onDiff(diff) {
        if (diff.changed) await report(diff.summary);
      },
      onDeploy(results) {
        for (const result of results) if (!result.ok) alert(result.target);
      },
    },
  ],
});
```

تُنفَّذ دوال الخطّاف بالترتيب وتُنتظر قبل أن يحلّ `sync()`. والدالة `onSnapshot`
أو `onDiff` أو `onDeploy` التي ترمي استثناءً تُجهض المزامنة؛ أما `onError` فلا
ترمي أبدًا.

### دورة الحياة والإغلاق

يجهض `close()` إشارة `AbortSignal` الخاصة بالكائن، وينتظر استقرار المزامنات
الجارية، ويمسح المشتركين، وهو عديم الأثر عند التكرار. وفي خادم:

```ts
process.on("SIGTERM", () => void loom.close());
```

وتستخدم أداة سطر الأوامر الصنف نفسه: `commands/sync.ts` يستدعي
`Loom.attach(...).sync()` ويغلق في `finally`.

## الإعداد

`loom.config.json` (المخطط `loom/config@1`):

```json
{
  "schema": "loom/config@1",
  "repos": [],
  "discovery": {
    "owners": ["Sifr-Dev"],
    "include": [],
    "exclude": ["acme/legacy-site"],
    "includeArchived": false,
    "includeForks": false
  },
  "branches": ["main"],
  "releases": 5,
  "includeLatestCommit": true,
  "aliases": {},
  "ownerAliases": {},
  "collect": {
    "readme": true,
    "readmeExcerptChars": 600,
    "branches": true,
    "branchLimit": 10,
    "extraBranches": [],
    "commitComments": true,
    "commitCommentLimit": 20,
    "issueComments": true,
    "issueCommentLimit": 20,
    "workflows": true,
    "workflowLimit": 10,
    "ciRuns": 5
  },
  "store": ".loom",
  "triggers": [
    { "kind": "webhook", "urlEnv": "DEPLOY_URL", "secretEnv": "DEPLOY_SECRET" }
  ],
  "webhook": {
    "path": "/webhook",
    "secretEnv": "LOOM_WEBHOOK_SECRET",
    "toleranceSeconds": 300,
    "maxBodyBytes": 1048576
  },
  "serve": {
    "pollIntervalSeconds": 300,
    "queueDepth": 32,
    "shutdownTimeoutSeconds": 30,
    "syncTimeoutSeconds": 120
  }
}
```

`collect` اختيارية وكل قائمة فيها محدودة السقف، فلا يستطيع مستودع مزدحم أن ينمّي
اللقطة بلا حد. وعندما تكون كل الأعلام false، تحتفظ اللقطة بالبيانات الوصفية
واللغات والإصدارات وآخر التزام فقط.

تتعامل `ownerAliases` مع إعادة تسمية حساب GitHub: تُطبَّق على كل مستودع صريح
وعلى كل مالك في الاكتشاف قبل أي طلب، فتصبح المعرّفات والفروق وسجل الموقع
معيارية ولا يتسرّب مالك قديم إلى بيانات المشروع. ويُسجَّل التحويل من اسم الدخول
القديم تلقائيًا؛ أما `404` الصريح فيحتاج اسمًا بديلًا معلنًا. وتحلّ
`discovery.owners: ["me"]` اسم الدخول المُصادَق عليه عبر `GET /user` (ويتطلب
PAT). ويفشل `loom doctor` عند وجود دورات في الأسماء البديلة.

كل مفتاح وقاعدة التحقق منه موثّقان في [CONFIGURATION.md](CONFIGURATION.md).

<a id="authentication-and-pat-scopes"></a>

## المصادقة ونطاقات PAT

تعمل القراءات العامة بلا مصادقة عند 60 طلبًا في الساعة. وينبغي للمزامنة الحيّة
أن تستخدم رمز وصول شخصيًا أو رمز تثبيت تطبيق GitHub في متغيّر بيئة أو سرّ CI.
ويقرأ Loom الرمز بالاسم (`tokenEnv`، والافتراضي `GITHUB_TOKEN`)؛ ولا يكتبه في
الإعداد أو اللقطة أو المخزن أو السجلات أبدًا، ورسائل الخطأ تُنقّح.

| البيانات | نقطة النهاية | نطاق الرمز للبيانات العامة |
| --- | --- | --- |
| البيانات الوصفية للمستودع، واللغات | `/repos/{o}/{r}` | لا شيء (حد المعدل فقط) |
| آخر التزام، والفروع | `/commits`, `/branches` | لا شيء |
| الإصدارات | `/releases` | لا شيء |
| README، وتعليقات الالتزامات والمسائل | `/readme`, `/comments`, `/issues/comments` | لا شيء |
| سير العمل، وتشغيلات CI | `/actions/workflows`, `/actions/runs` | لا شيء لـ Actions العامة |
| الهوية المُصادَق عليها (`owners: ["me"]`) | `/user` | أي رمز صالح |

ويكفي PAT دقيق النطاق يملك قراءة المستودع العام. ولا يقبل Loom إلا المستودعات
التي ظهورها `public`؛ والاستجابة الخاصة أو الداخلية خرق للحارس. وينتظر Loom
إعادة ضبط حد المعدل المعلنة عندما تقع داخل `maxRateLimitWaitMs`، ويبلّغ
`rate_limit_exhausted` بدلًا من النوم ساعة.

## الاستطلاع والخطّافات

| المشغّل | المسار | ملاحظات |
| --- | --- | --- |
| `loom sync` / `loom watch` | استطلاع بـ ETags | الاستطلاعات غير المتغيرة استجابات `304` رخيصة |
| مطابقة `loom serve` | `serve.pollIntervalSeconds` | تغطي الخطّافات الفائتة |
| خطّاف GitHub | `POST /webhook` | HMAC موقَّع، مع إزالة التكرار بمعرّف التسليم |
| الإصدار، والدفع، وrepository_dispatch | مستقبل الخطّافات | `release.published`، ودفع فرع مُراقَب، و`repository_dispatch` |

الخطّاف مُسرِّع لا شرط: فالتسليم الفائت يُصلَح في الاستطلاع التالي. ويحدث النشر
مرة واحدة لكل لقطة مثبَّتة لأن صندوق الصادر مفتاحه معرّف اللقطة.

## الأمان والتنقيح

- تُقرأ الأسرار من البيئة بالاسم؛ وتكشف الخطط عن عناوين URL منقّحة.
- تُفحص حمولات اللقطة بحثًا عن قيم تشبه بيانات الاعتماد عند التجميع والتحقق.
- تُنقّح سجلات JSON الحقول `token` و`authorization` و`secret` ومعلومات المستخدم
  في URL.
- يبلّغ `loom doctor` عمّا إذا كان كل متغيّر بيئة مطلوب مضبوطًا، ولا يكشف قيمته
  أبدًا.
- المخزن معنون بالمحتوى؛ ويعيد `loom verify` حساب التجزئة لكل كتلة.

## الحدود

- المستودعات العامة فقط، بحكم التصميم.
- تاريخ التعليقات والفروع وسير العمل محدود بـ `collect.*Limit`.
- تسليم المشغّل مرة واحدة على الأقل مع مفتاح إعادة تنفيذ، لا مرة واحدة بالضبط
  عبر انقسام شبكة كيفما اتفق.
- قفل المخزن لجهاز واحد؛ ولا يوجد قفل موزّع.
- مدخل المتصفح لا يحفظ شيئًا. يقرأ ويستنبط في الذاكرة.

## مثال: مستودع مطوّر منفصل

```ts
// app/sync.ts: any Bun service
import { Loom } from "@sifr-dev/loom";

const loom = await Loom.open(
  {
    schema: "loom/config@1",
    repos: [],
    discovery: {
      owners: ["octocat"],
      include: [],
      exclude: [],
      includeArchived: false,
      includeForks: false,
    },
    store: ".loom",
    triggers: [
      {
        kind: "github-dispatch",
        repo: "octocat/site",
        eventType: "loom-sync",
        tokenEnv: "DISPATCH_TOKEN",
      },
    ],
  },
  { token: process.env.GITHUB_TOKEN },
);

const outcome = await loom.sync({ dispatch: true });
console.log(outcome.status, outcome.diff.summary);
await loom.close();
```

انظر `examples/consumer.ts` لمستهلك أدنى قابل للتشغيل.

</div>
