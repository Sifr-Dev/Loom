<div dir="rtl" align="right">

[English](../SITE_CONTRACT.md) | **العربية**

# عقد مستهلك الموقع (`loom/site@1`)

Loom هو المصدر الوحيد لبيانات المشاريع في موقع أعمال. فالموقع لا يستدعي GitHub،
ولا يملك قائمة مشاريع بنفسه، ولا يحتاج ملفًا مكتوبًا يدويًا عندما يُضاف مستودع أو
يُعاد تسميته أو يُؤرشف أو يُصدر. يقرأ مستند JSON معياريًا واحدًا ويعرضه بالترتيب
الذي يصل به.

يُنتَج ناتج البناء المستقر بالأوامر:

```bash
loom export --out site.json                   # from the committed snapshot
loom export --source remote --out site.json   # recompute without committing
loom export --check --out site.json           # exit 7 when a redeploy is due
```

`loom export` حتمي: اللقطة نفسها تنتج البايتات نفسها على كل جهاز. ولا يحوي طابعًا
زمنيًا للبناء ولا معرّف تشغيل ولا معرّفًا عشوائيًا. و`siteDigest(record)` هو
`sha256:<hex>` على JSON المعياري، وهو مفتاح ذاكرة مؤقتة آمن أو رمز لإزالة تكرار
النشر.

## المخطط

```ts
type SiteRecord = {
  schema: "loom/site@1";
  /** Content address of the snapshot this record was derived from. */
  snapshot: string;              // "sha256:<64 hex>"
  /** False when a configured repository had no data and no previous copy. */
  complete: boolean;
  projects: SiteProject[];       // sorted by id
  /** Old repository id to current id, resolved through alias chains. */
  aliases: { from: string; to: string }[];
  /** Old owner login to current login, applied before repository aliases. */
  ownerAliases: { from: string; to: string }[];
  errors: SnapshotError[];       // metadata only; never rendered as projects
};

type SiteProject = {
  id: string;                    // "owner/name" lowercased, the stable key
  slug: string;                  // URL-safe leaf name from GitHub
  owner: string;
  name: string;
  fullName: string;              // display casing from GitHub
  description: string | null;
  homepage: string | null;
  topics: string[];              // sorted
  language: string | null;       // GitHub's primary language
  languages: { name: string; bytes: number }[]; // bytes desc, then name
  license: string | null;        // SPDX id
  stars: number;
  forks: number;
  watchers: number;
  openIssues: number;
  archived: boolean;
  fork: boolean;
  defaultBranch: string;         // "main", "master", or whatever GitHub says
  htmlUrl: string;
  createdAt: string | null;
  updatedAt: string | null;
  pushedAt: string | null;
  release: SiteRelease | null;   // newest non-draft release
  releases: SiteRelease[];       // newest first, non-draft only
  head: SiteHead | null;         // latest commit on defaultBranch

  // Optional, present only when the snapshot enabled the matching collect flag:
  readme?: SiteReadme | null;    // path, sha, size, htmlUrl, bounded excerpt
  branches?: SiteBranch[];       // default branch first, then by name
  commitComments?: SiteComment[];// newest first, bounded
  issueComments?: SiteComment[]; // newest first, bounded
  workflows?: SiteWorkflow[];    // id, name, path, state
  ci?: SiteCi | null;            // latest run on the default branch
};

type SiteRelease = {
  tag: string;
  name: string | null;
  publishedAt: string | null;
  prerelease: boolean;
  url: string | null;
};

type SiteHead = {
  sha: string;
  shortSha: string;              // first 12 characters
  message: string;
  author: string | null;
  committedAt: string | null;
  url: string;
};

type SiteReadme = {
  path: string;
  sha: string;
  size: number;
  htmlUrl: string | null;
  downloadUrl: string | null;
  excerpt: string | null;
};

type SiteBranch = {
  name: string;
  sha: string;
  shortSha: string;
  protected: boolean;
  default: boolean;
};

type SiteComment = {
  id: number | string;
  body: string;
  author: string | null;
  createdAt: string | null;
  url: string | null;
};

type SiteWorkflow = {
  id: number | string;
  name: string;
  path: string;
  state: string;
};

type SiteCi = {
  workflow: string | null;
  runId: number | string;
  status: string | null;
  conclusion: string | null;
  branch: string | null;
  sha: string | null;
  shortSha: string | null;
  url: string | null;
  updatedAt: string | null;
};

type SnapshotError = {
  repo: string;                  // lowercased owner/name
  code: string;
  message: string;
  retained?: true;               // previous good copy kept; not a deletion
};
```

مخطط JSON المشحون هو [`../../schema/site@1.json`](../../schema/site@1.json).
وتتحقق مجموعة الاختبارات من مخرجات `loom export` الحقيقية مقابله.

## الضمانات

1. **الحالة العامة فقط.** تُرفض الاستجابة الخاصة أو الداخلية قبل إنتاج أي سجل.
   والظهور دائمًا `"public"`. ويرشّح اكتشاف المالكين القوائم الخاصة والداخلية
   قبل الجلب؛ ويعمل الحارس مرة أخرى على كل استجابة مستودع.
2. **إضافة مستودع تغيير بيانات.** إذا كان مالكه ضمن `discovery.owners`، تُصدر
   المزامنة التالية لقطة جديدة وحدث إضافة `repo:` ومدخل مشروع دون أي تعديل في
   إعداد Loom أو مصدر الموقع. وتبقى مدخلات `repos` الصريحة مدعومة للتثبيت.
3. **إعادة التسمية تحديث، لا مشروع جديد.** بمجرد دخول المستودع جدول الأسماء
   البديلة، يحتفظ المشروع بإصداراته وآخر التزام تحت `id` الجديد. ويحمل الفرق
   `previousId`، وتُسند `aliases` المعرّف القديم إلى الجديد فيستطيع المستهلك
   الحفاظ على هويته.
4. **إعادة تسمية الحساب تجعل كل مستودع معياريًا.** تُسند `ownerAliases` اسم
   دخول المالك القديم إلى الحالي قبل أي طلب. وتنتقل الكيانات (المستودع، وآخر
   التزام، والإصدارات، والفروع، والتعليقات، وسير العمل، وCI) إلى معرّف المالك
   الجديد في حدث `updated` واحد مع `previousId`. ويسرد السجل `ownerAliases`،
   وتستخدم `owner` و`fullName` و`htmlUrl` وكل رابط مُصدَّر اسم الدخول المعياري.
   ولا تظهر سلاسل المالك القديم في بيانات المشروع. ويُكتشف التحويل من اسم الدخول
   القديم تلقائيًا؛ أما `404` الصريح فيحتاج مدخل `ownerAliases` معلنًا، ويبلّغ
   `loom doctor` عن الدورات.
5. **فشل الجلب ليس حذفًا.** مع تسامح الأخطاء ووجود لقطة سابقة، يحتفظ Loom بآخر
   نسخة سليمة من المشروع ويضبط `retained: true` على الخطأ. ويبقى السجل كاملًا ولا
   يُطلق الخطأ أي نشر. أما بدون نسخة سابقة فالمزامنة مغلقة عند الفشل: لا تثبّت
   ولا ترسل، وتحتفظ بآخر التزام سابق، وتخرج بـ `6` (`partial`). وسجل مرشح بعيد
   لتلك الحالة يحمل `complete: false`؛ لا تنشره.
6. **لا نشر إلا عند التغيير.** لا يثبّت `loom sync` إلا عندما يكون الفرق غير
   فارغ. ويكون `site.json` متطابق البايتات عند استطلاع لم يتغير، ولا يُرسل سير
   عمل الموقع إلا عندما تكون `status == "created"`.
7. **مشغّل واحد لكل تغيير مثبَّت.** يعمل كل محوّل مشغّل مرة واحدة لكل تغيير.
   وتحمل طلبات المشغّل `X-Loom-Delivery: <snapshot>` (أو `client_payload.delivery`)،
   فيستطيع المستقبل جعل إعادة المحاولة عديمة التكرار. والانهيار بعد التثبيت
   يُصلَح بصندوق الصادر الدائم في التشغيل التالي، لا بنشر ثانٍ للقطة نفسها.
8. **الإغلاق عند الفشل.** فشل المشغّل يترك اللقطة مثبَّتة وصندوق الصادر معلَّقًا.
   ويعيد التشغيل التالي المحاولة بتراجع أُسّي. والنشر الفاشل لا يُبلَّغ عنه كناجح
   أبدًا.

<a id="required-data-versus-curated-enrichment"></a>

## البيانات المطلوبة مقابل الإثراء المُنتقى

يملك Loom السجل العام المطلوب لكل مستودع مختار. وهذه الحقول تُصدر دائمًا، وتكون
`null` أو مصفوفة فارغة قيمةَ الغياب الصريحة:

- الهوية: `id` و`slug` و`owner` و`name` و`fullName` و`htmlUrl`؛
- بيانات وصفية عامة آمنة للعرض: `description` و`homepage` و`topics` و`language`
  و`languages` و`license`؛
- الحالة: `stars` و`forks` و`watchers` و`openIssues` و`archived` و`fork`
  و`defaultBranch` والطوابع الزمنية؛
- النشاط: `release` و`releases` و`head`.

ويملك الموقع الإثراء المنتقى: الشعار النصي، والفئة، والنضج، ووضع مشروع الواجهة،
والبنية، والسرد، والقدرات، وقياسات الأداء، والمشاريع ذات الصلة، وأي ادعاءات
مكتوبة يدويًا. ولا يصدر Loom هذه الحقول ولا يطلبها أبدًا. ويضيف الموقع الإثراء
بالتراكب عبر `project.id` (أو `slug` المستقر)، ويرجع إلى بطاقة عامة عندما لا يملك
مشروع مكتشف حديثًا ملفًا تعريفيًا.

وهذا ما يجعل المستودع العام الجديد حدث بيانات فقط: لا إعداد Loom، ولا تعديل في
مصدر الموقع، ولا حقول ملف تعريفي مختلقة.

## سياسة الاكتشاف

`discovery.owners` هي المصدر الافتراضي للموقع. ولكل مالك يحلّ Loom نوع الحساب،
ويقسّم قائمة المستودعات العامة إلى صفحات، ويطبّق هذا الترتيب الحتمي:

1. رفض `private: true` أو أي ظهور غير `public`؛
2. رفض الاسم الكامل الذي ليس مالكه هو المالك المضبوط؛
3. رفض المستودعات المؤرشفة ما لم تكن `includeArchived` مساوية true؛
4. رفض نسخ التفرّع (forks) ما لم تكن `includeForks` مساوية true؛
5. رفض أي مطابقة لنمط في `exclude`؛
6. عندما تكون `include` غير فارغة، اشتراط مطابقة واحدة على الأقل.

وقد تحتوي `discovery.owners` على `me`: يحلّها Loom عبر `GET /user` بالـ PAT
المضبوط، ثم يسرد مستودعات اسم الدخول ذلك. واسم الدخول القديم المضبوط يُحلّ عبر
`ownerAliases` قبل أي طلب؛ وإذا كان `/users/{old}` يحوّل بدلًا من ذلك إلى اسم
الدخول الحالي، سجّل Loom اسم المالك البديل من القديم إلى الجديد تلقائيًا. و`404`
الصريح بلا اسم بديل مغلق عند الفشل ويطلب من المشغّل إضافة اسم. نطاق PAT المطلوب:
قراءة المستودعات العامة مع `GET /user` (أي رمز صالح)؛ ولا يمكن حلّ `me` بلا
مصادقة.

وتُضاف مدخلات `repos` الصريحة بعد الاكتشاف ولا تخضع للسياسة. وتُزال تكرارات
النتائج دون اعتبار لحالة الأحرف وتُفرز، فتُنتج حالة GitHub نفسها السجل نفسه. وفشل
الاكتشاف أو API يُجهض المزامنة قبل التثبيت؛ ولا تُفسَّر صفحة جزئية كعملية حذف
أبدًا.

## استهلاك الموقع

يكتب النشر المرجعي السجل والوحدة محدَّدة الأنواع، ثم يطلب من الموقع إعادة النشر.
ويجب على الموقع أن:

1. يتحقق من `schema === "loom/site@1"` ومن `complete === true`؛
2. يستخدم `snapshot` أو تجزئة السجل مفتاحًا للذاكرة المؤقتة والنشر؛
3. لا يفرز شيئًا بنفسه، لأن `projects` و`releases` مرتبتان مسبقًا؛
4. يعامل مخطط `@2` المجهول على أنه «حدّث الموقع»، لا على أنه تحليل بأفضل جهد
   لـ `@1`.

مستهلك أدنى:

```ts
const response = await fetch(process.env.LOOM_SITE_RECORD_URL!);
const record = (await response.json()) as import("@sifr-dev/loom/browser").SiteRecord;

if (record.schema !== "loom/site@1") throw new Error(`unsupported ${record.schema}`);
if (!record.complete) throw new Error("refusing to deploy an incomplete record");

const projects = record.projects.filter((project) => !project.archived);
```

وعندما يبني الموقع السجل بنفسه، ينفّذ `@sifr-dev/loom/browser` القراءة نفسها في
صفحة أو عامل أو دالة طرفية، دون نظام ملفات ودون وحدة Node مدمجة:

```ts
import { collectSite } from "@sifr-dev/loom/browser";

const record = await collectSite({ repos: ["Sifr-Dev/Loom"], releases: 3 });
```

## وحدة الموقع محدَّدة الأنواع

لموقع TypeScript، صدّر البيانات نفسها كوحدة محدَّدة الأنواع بدلًا من JSON:

```bash
loom export --format ts --out src/generated/projects.ts
loom export --format ts --out src/generated/projects.ts --check   # exit 7 when stale

# A deployed site can use the self-contained mode and skip the SDK install:
loom export --format ts --package none --out src/generated/projects.ts
```

يُصدر `--package none` النوعين `SiteProject` و`SiteRecord` (وأنواعهما المتداخلة)
داخل الملف المولَّد بدلًا من استيراد `@sifr-dev/loom`، فيستطيع الموقع استهلاك
ناتج البناء دون وجود SDK في شجرة اعتماداته. والنمط الافتراضي يستورد أنواع الحزمة
لمستهلكي SDK. والنمطان حتميان ومدعومان بـ `--check`.

الوحدة حتمية وواصفة لنفسها:

```ts
export const SNAPSHOT = "sha256:...";
export const COMPLETE = true;
export type ProjectId = "sifr-dev/loom" | "sifr-dev/stele";
export const PROJECTS: readonly SiteProject[] = [];       // generic, sorted by id
export const CURATED: Partial<Record<ProjectId, CuratedProject>> = {};
export function enrich(curated = CURATED): EnrichedProject[];
```

تحمل `PROJECTS` بيانات الاكتشاف العامة فقط. و`CURATED` إثراء اختياري مفتاحه
معرّف المشروع المعياري بحروف صغيرة؛ ومرّر `--curated curated.json` لدمج ملف إثراء
مملوك للموقع داخل الوحدة. ويظهر المستودع المكتشف حديثًا في `PROJECTS` عند
التصدير التالي دون تعديل في مصدر الموقع. ويضيف الموقع الإثراء بالتراكب حسب
المعرّف ويرجع إلى بطاقة عامة.

يعيد `loom export --check` رمز الخروج `7` عندما يختلف سجل JSON أو الوحدة محدَّدة
الأنواع عمّا في القرص، فيستطيع التكامل المستمر تعليق إعادة النشر على ناتج البناء
المولَّد.

## سياسة الإصدارات

- تُسمح الحقول الاختيارية الإضافية داخل `@1`.
- إعادة تسمية حقل أو حذفه أو تغيير معناه تتطلب `@2`.
- يرقّي `loom migrate` المخزن على القرص؛ ولا يخمّن مخططًا مستقبليًا أبدًا.
- السجل معنون بالمحتوى، فيستطيع المستهلك المقارنة بايتًا ببايت قبل النشر.
- الإصدار 1.0.0 يجمّد الأسماء المصدَّرة وشكل `loom/site@1`.

مسار النشر الذي ينشر السجل ويُرسل الموقع موصوف في [DEPLOYMENT.md](DEPLOYMENT.md).

</div>
