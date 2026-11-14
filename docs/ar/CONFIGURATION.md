<div dir="rtl" align="right">

[English](../CONFIGURATION.md) | **العربية**

# الإعداد

يقرأ Loom الملف `loom.config.json` من دليل العمل. لا تُحفظ الأسرار في هذا الملف
أبدًا: كل سرّ يُسمّى باسم متغيّر البيئة الذي يحمله. المخطط هو `loom/config@1`.
وغياب الملف يعطي القيم الافتراضية، وهي لا تقرأ أي مستودع حتى يُضبط `repos` أو
`discovery.owners`.

ملف كامل:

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
    "exclude": ["acme/legacy-site", "acme/archive"],
    "includeArchived": false,
    "includeForks": false
  },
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
  "githubBaseUrl": "https://api.github.com",
  "triggers": [
    { "kind": "vercel", "urlEnv": "VERCEL_DEPLOY_HOOK_URL" },
    {
      "kind": "github-dispatch",
      "repo": "Sifr-Dev/site",
      "eventType": "loom-sync",
      "tokenEnv": "SITE_DISPATCH_TOKEN"
    },
    { "kind": "webhook", "urlEnv": "SINK_URL", "secretEnv": "SINK_SECRET" }
  ],
  "webhook": {
    "path": "/webhook",
    "secretEnv": "LOOM_WEBHOOK_SECRET",
    "toleranceSeconds": 300,
    "maxBodyBytes": 1048576
  },
  "watch": { "intervalSeconds": 60 },
  "serve": {
    "pollIntervalSeconds": 300,
    "queueDepth": 32,
    "shutdownTimeoutSeconds": 30,
    "syncTimeoutSeconds": 120
  }
}
```

## المفاتيح العليا

| المفتاح | النوع | الافتراضي | المعنى |
| --- | --- | --- | --- |
| `schema` | string | `loom/config@1` | يُرفض إذا حمل أي قيمة أخرى. |
| `repos` | string[] | `[]` | مستودعات عامة صريحة بصيغة `owner/name`. |
| `branches` | string[] | `["main"]` | الفروع التي تُعدّ دفعاتها ذات صلة بالنشر من أجل الخطّافات. |
| `releases` | integer 0 to 100 | `5` | أقصى عدد إصدارات يُصدَّر لكل مستودع، الأحدث أولًا. |
| `includeLatestCommit` | boolean | `true` | قراءة آخر التزام على الفرع الافتراضي. |
| `aliases` | object | `{}` | معرّف المستودع القديم إلى المعرّف الحالي، لأجل إعادة التسمية. |
| `ownerAliases` | object | `{}` | اسم دخول المالك القديم إلى اسم الدخول الحالي، لأجل إعادة تسمية الحساب. |
| `discovery` | object | انظر أدناه | اكتشاف المستودعات العامة للمالكين. |
| `collect` | object | انظر أدناه | إثراء اختياري محدَّد السقف. |
| `store` | string | `.loom` | دليل المخزن، نسبي إلى المشروع. |
| `githubBaseUrl` | string | `https://api.github.com` | قاعدة API للاختبارات أو الوسائط أو GitHub Enterprise. |
| `triggers` | array | `[]` | أهداف النشر التي تُبلَّغ بعد تغيير مثبَّت. |
| `webhook` | object | انظر أدناه | إعدادات الخطّافات الواردة من GitHub. |
| `watch` | object | `{ "intervalSeconds": 60 }` | فترة الاستطلاع في `loom watch`. |
| `serve` | object | انظر أدناه | طابور خادم الخطّافات ودورة حياته. |

## المستودعات والتحقق

يجب أن تكون مدخلات `repos` بصيغة `owner/name`. وتُرفض الأسماء الأطول من 140
حرفًا، والأسماء التي تحتوي `..` أو `//`، والأسماء التي تحمل محرف تحكم. ويُسقَط
المدخل المكرر دون اعتبار لحالة الأحرف، مع الإبقاء على أول صياغة ظهر بها.

يجب أن يكون `store` مسارًا نسبيًا داخل المشروع. ويُرفض المسار المطلق أو المسار
الذي يحتوي `..`.

يجب أن تكون `branches` مصفوفة غير فارغة. ولا يجوز أن تبدأ مدخلاتها بـ `refs/`
ولا أن تحتوي `..`. ويُقرأ آخر التزام لكل مستودع دائمًا من الفرع الذي يبلّغ GitHub
أنه الافتراضي، فلا يفوت Loom مستودعًا فرعه الافتراضي `master`. و`branches` قائمة
سماح إضافية لدفعات الخطّافات.

الأسماء البديلة لا تعتبر حالة الأحرف، وتُتبع السلاسل مع حماية من الدوران. ويبلّغ
`loom doctor` عن دورة في الأسماء البديلة بدلًا من اتباعها إلى ما لا نهاية.

## الاكتشاف

تجعل `discovery.owners` المستودعات العامة الجديدة تظهر دون تعديل الإعداد ولا
موقع الويب. وقائمة المالك تُقسَّم إلى صفحات وتُرشَّح بهذا الترتيب:

1. رفض `private: true` أو أي ظهور غير `public`؛
2. رفض الاسم الكامل الذي ليس مالكه هو المالك المضبوط؛
3. رفض المستودعات المؤرشفة ما لم تكن `includeArchived` مساوية true؛
4. رفض نسخ التفرّع (forks) ما لم تكن `includeForks` مساوية true؛
5. رفض أي مطابقة لنمط في `exclude`؛
6. عندما تكون `include` غير فارغة، اشتراط مطابقة واحدة على الأقل.

تقبل `include` و`exclude` أنماطًا بصيغة `owner/name` مع `*` و`?`، مثل
`Sifr-Dev/*` أو `Sifr-Dev/Ob?erse`. والمطابقة في `exclude` تفوز دائمًا. وتُضاف
مدخلات `repos` الصريحة بعد الاكتشاف ولا تخضع لهذه السياسة.

وفشل الاكتشاف يُجهض المزامنة قبل أي تثبيت، فلا يمكن لصفحة جزئية أن تبدو كمجموعة
عمليات حذف.

## إعادة تسمية الحساب

تُبقي `ownerAliases` إعادة تسمية الحساب معيارية: يُعاد كتابة اسم الدخول القديم
إلى اسم الدخول الحالي قبل كل طلب، فتُستخدم أسماء الدخول الجديدة في معرّفات
المستودعات والفروق وبيانات الموقع، ولا يظهر مالك قديم في بيانات المشروع.

استخدم `discovery.owners: ["me"]` لتتبّع الحساب المُصادَق عليه عبر `GET /user`.
ويُكتشف التحويل من اسم الدخول القديم تلقائيًا. أما `404` الصريح فيحتاج اسمًا
بديلًا معلنًا. ولا يستطيع Loom إعادة تسمية حساب GitHub ولا إعادة كتابة ملفات
المصدر كيفما اتفق.

## حدود الخصوصية

يقرأ الاكتشاف نقاط النهاية العامة للمالكين والمستودعات، ويُرشّح أي مدخل يحمل
`private: true` أو ظهورًا غير `public` قبل جلبه، ثم يعمل حارس العمومية مرة أخرى
على كل استجابة مستودع. والرمز يرفع حد المعدل فقط، ولا يوسّع ما يخزّنه Loom
أبدًا. وسجل الموقع سجل سطح عام، لا تفريغًا لحساب.

## البيانات المطلوبة مقابل الإثراء المُنتقى

يُصدر Loom كل حقل عام مطلوب في المشروع: الهوية والوصف والموضوعات واللغات
والأعداد والفرع وعناوين URL والطوابع الزمنية وأحدث إصدار وآخر التزام. أما
الإثراء الخاص بالموقع (الشعار النصي والفئة والنضج ومشروع الواجهة والسرد
والقدرات وقياسات الأداء) فلا يخترعه Loom ولا يطلبه. ويضيفه الموقع بالتراكب عبر
`project.id` ويعرض بطاقة عامة عند غياب الإثراء. والعقد موصوف في
[SITE_CONTRACT.md](SITE_CONTRACT.md#required-data-versus-curated-enrichment).

## حدود الجمع

`collect` اختيارية ومحدودة. فلكل مصدر حد صريح، حتى لا يستطيع مستودع عالي النشاط
أن ينمّي اللقطة أو وحدة الموقع بلا سقف. وعندما تكون كل الأعلام false، تحتفظ
اللقطة بالبيانات الوصفية واللغات والإصدارات وآخر التزام فقط.

| المفتاح | النوع | الافتراضي | المعنى |
| --- | --- | --- | --- |
| `readme` | boolean | `false` | قراءة حالة README ومقتطف نصي صريح. |
| `readmeExcerptChars` | integer 0 to 20000 | `600` | الحد الأقصى لطول المقتطف. |
| `branches` | boolean | `false` | قراءة رؤوس الفروع. |
| `branchLimit` | integer 1 to 100 | `10` | أقصى عدد فروع يُحتفظ به. |
| `extraBranches` | string[] | `[]` | فروع تُتبَّع إضافة إلى الفرع الافتراضي. |
| `commitComments` | boolean | `false` | قراءة تعليقات الالتزامات. |
| `commitCommentLimit` | integer 1 to 100 | `20` | أقصى عدد تعليقات التزام يُحتفظ به. |
| `issueComments` | boolean | `false` | قراءة تعليقات المسائل وطلبات السحب. |
| `issueCommentLimit` | integer 1 to 100 | `20` | أقصى عدد تعليقات مسألة يُحتفظ به. |
| `workflows` | boolean | `false` | قراءة تعريفات سير العمل وأحدث تشغيل CI. |
| `workflowLimit` | integer 1 to 100 | `10` | أقصى عدد سير عمل يُحتفظ به. |
| `ciRuns` | integer 1 to 100 | `5` | عدد تشغيلات CI التي تُفحص عند اختيار الأحدث. |

## المشغّلات

| النوع | المفاتيح المطلوبة | السلوك |
| --- | --- | --- |
| `vercel` | `urlEnv` | `POST` إلى عنوان خطّاف النشر مع معرّف اللقطة في `X-Loom-Delivery`. |
| `github-dispatch` | `repo`، `eventType`، `tokenEnv` | `POST /repos/{repo}/dispatches` مع `client_payload.delivery`. |
| `webhook` | `urlEnv`، و`secretEnv` اختياري | جسم JSON موقَّع؛ ويوضع HMAC في `X-Loom-Signature`. |

والمشغّل الذي يغيب متغيّر بيئته يُسجَّل `skipped` ويُبقي صندوق الصادر معلَّقًا.
ولا يُبلَّغ عنه أبدًا كنشر ناجح.

## إعدادات الخطّاف الوارد

| المفتاح | الافتراضي | المعنى |
| --- | --- | --- |
| `path` | `/webhook` | مسار HTTP الذي يخدمه `loom serve`. |
| `secretEnv` | `LOOM_WEBHOOK_SECRET` | متغيّر البيئة الذي يحمل سرّ HMAC. ويجب ألا يقل السرّ عن 16 حرفًا. |
| `toleranceSeconds` | `300` | انحراف الساعة المقبول في نمط الطابع الزمني الموقَّع. |
| `maxBodyBytes` | `1048576` | الطلبات الأكبر من هذا الحجم تُرفض قبل التحقق. |

## إعدادات الخادم

| المفتاح | الافتراضي | المعنى |
| --- | --- | --- |
| `watch.intervalSeconds` | `60` | الثواني بين الاستطلاعات في `loom watch`. |
| `serve.pollIntervalSeconds` | `0` | فترة استطلاع المطابقة؛ و`0` تعطّل الاستطلاع. |
| `serve.queueDepth` | `32` | عدد المزامنات المسموح لها بالانتظار خلف المزامنة النشطة. |
| `serve.shutdownTimeoutSeconds` | `30` | مهلة التصريف اللطيف عند `SIGTERM` و`SIGINT`. |
| `serve.syncTimeoutSeconds` | `120` | المهلة الصارمة لمزامنة واحدة في الطابور. |

## المصادقة

تعمل القراءات العامة بلا مصادقة عند 60 طلبًا في الساعة. وينبغي للمزامنة الحيّة أن
تستخدم رمز PAT أو رمز تطبيق GitHub في `GITHUB_TOKEN`، ويُستبدل بـ `--token-env`.
ويقرأ Loom الرمز بالاسم ولا يكتبه في الإعداد ولا في اللقطات ولا في السجلات أبدًا.
ويكفي وصول قراءة دقيق إلى المستودعات العامة؛ أما المستودعات الخاصة والداخلية
فترفضها السياسة. ونطاقات PAT مذكورة في
[SDK.md](SDK.md#authentication-and-pat-scopes).

</div>
