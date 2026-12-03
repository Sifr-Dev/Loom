<div dir="rtl" align="right">

[English](../DEPLOYMENT.md) | **العربية**

# النشر

تغطي هذه الصفحة تشغيل Loom منتِجًا للبيانات من أجل موقع: نواتج البناء التي
ينشرها، ومهمة التكامل المستمر التي تنتجها، وخادم الخطّافات، وخطوات الاستعادة بعد
نشر فاشل. أما صيغة التبادل نفسها فموصوفة في [SITE_CONTRACT.md](SITE_CONTRACT.md).

## نواتج البناء

يحتاج النشر ملفين حتميين، كلاهما مشتق من اللقطة المثبَّتة:

| ناتج البناء | الأمر | المحتوى |
| --- | --- | --- |
| `site.json` | `loom export --out site.json` | JSON معياري، `loom/site@1` |
| `projects.ts` | `loom export --format ts --package none --out projects.ts` | وحدة TypeScript مكتفية بذاتها |

لا يحوي الملفان طابعًا زمنيًا ولا معرّف تشغيل ولا قيمة عشوائية. واللقطة نفسها تنتج
البايتات نفسها دائمًا. ويستطيع البناء نشرها على مضيف ثابت أو كأصل إصدار أو على
CDN أو في فرع بيانات. ولا يحتاج المستهلك إلا عنوان URL مستقرًا.

يخرج `loom export --check` بـ `7` عندما يكون الملف على القرص قديمًا. ويمكن لمهمة
CI أن تستخدم ذلك لرفض إعادة النشر دون مقارنة JSON نفسه.

المخزن هو الحالة الوحيدة التي يجب أن تبقى بين التشغيلات. ويحوي البيان، والكائنات
المعنونة بالمحتوى، وذاكرة ETag المؤقتة، وسجل الخطّافات، وصندوق الصادر:

```
.loom/
  manifest.json            # schema, snapshot id, createdAt, stats, source
  objects/ab/cdef....json  # canonical JSON named by sha256 of those bytes
  cache/http.json          # ETag to body, so 304s replay without a payload
  webhook-state.json       # processed delivery ids and signed payload hashes
  outbox.json              # pending diff whose triggers have not all acknowledged
  loom.lock                # single-writer lock
```

خزّن الدليل كاملًا في ذاكرة CI المؤقتة بمفتاح الفرع، واستعده بمطابقة السابقة.
وبدون الذاكرة المؤقتة يظل التشغيل يعمل، لكن كل طلب بارد.

## البناء والتجميع

```bash
bun install --frozen-lockfile
bun run verify
bun pm pack
```

يشغّل `bun run verify` فحص الأنواع، ومجموعة الاختبارات كاملة، والبناء، ومزامنة
على تسجيلات، وإثبات الحتمية. وتحمل حزمة tarball المجمّعة `dist` و`schema`
والمستندات الخمسة للمستهلك والرخصة وسجل التغييرات. ولا تحوي مصدرًا ولا اختبارات
ولا تسجيلات ولا أمثلة.

لتثبيت ناتج البناء المجمّع في مشروع نظيف:

```bash
bun add ./sifr-dev-loom-1.0.0.tgz
```

اسم الحزمة في السجل هو `@sifr-dev/loom`. ويعمل سير عمل الإصدار في
`.github/workflows/release.yml` عند وسم `v*`، ويتحقق من مطابقة الوسم لـ
`package.json`، ويشغّل `bun run verify`، ويجمّع، ويثبّت حزمة tarball في دليل
نظيف، ويشهد على البناء، وينشر مع إثبات المنشأ، ويعلّق tarball و`SHA256SUMS` على
إصدار GitHub. ودفع وسم بلا `NPM_TOKEN` يفشل بدلًا من الإيهام بنشر إصدار.

## تكامل مستمر ينشر موقعًا

لمهمة المنتِج خمس خطوات:

1. استعادة ذاكرة `.loom` المؤقتة؛
2. تشغيل `loom sync --json` والتوقف عند أي خروج غير صفري؛
3. تصدير `site.json` و`projects.ts`؛
4. نشر الملفين فقط عندما تتغير بايتاتهما؛
5. إرسال الموقع مرة واحدة عندما تكون `status == "created"`.

مهمة كاملة داخل نسخة من Loom، تستخدم فرع بيانات هدفًا للنشر:

```yaml
name: Site sync
on:
  schedule:
    - cron: "17,47 * * * *"
  workflow_dispatch:

permissions:
  contents: write

jobs:
  sync:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
        with:
          fetch-depth: 0

      - uses: oven-sh/setup-bun@v2
        with:
          bun-version: "1.4.5"

      - run: bun install --frozen-lockfile

      - uses: actions/cache@v6
        with:
          path: .loom
          key: loom-store-${{ github.run_id }}
          restore-keys: loom-store-

      - name: Poll public state
        id: sync
        env:
          GITHUB_TOKEN: ${{ secrets.LOOM_GITHUB_TOKEN || github.token }}
        run: |
          bun src/cli.ts sync --json > sync.json
          cat sync.json
          echo "status=$(jq -r .status sync.json)" >> "$GITHUB_OUTPUT"
          echo "snapshot=$(jq -r .snapshot sync.json)" >> "$GITHUB_OUTPUT"

      - name: Export
        run: |
          bun src/cli.ts export --out site.json
          bun src/cli.ts export --format ts --package none --out projects.ts

      - name: Publish the data branch
        run: |
          worktree="$(mktemp -d)/data"
          if git ls-remote --exit-code --heads origin loom-data >/dev/null 2>&1; then
            git worktree add "$worktree" loom-data
          else
            git worktree add --detach "$worktree"
            git -C "$worktree" checkout --orphan loom-data
            git -C "$worktree" rm -rf . >/dev/null 2>&1 || true
          fi
          cp site.json projects.ts "$worktree/"
          git -C "$worktree" config user.name "Loom"
          git -C "$worktree" config user.email "loom@users.noreply.github.com"
          git -C "$worktree" add site.json projects.ts
          if git -C "$worktree" diff --cached --quiet; then
            echo "site artifacts are byte-identical"
          else
            git -C "$worktree" commit -m "data: site record for ${{ steps.sync.outputs.snapshot }}"
            git -C "$worktree" push origin HEAD:loom-data
          fi

      - name: Dispatch the site
        if: steps.sync.outputs.status == 'created' && vars.SITE_REPO != ''
        env:
          GH_TOKEN: ${{ secrets.SITE_DISPATCH_TOKEN }}
          SITE_REPO: ${{ vars.SITE_REPO }}
        run: |
          gh api "repos/${SITE_REPO}/dispatches" \
            -f event_type="loom-sync" \
            -f "client_payload[snapshot]=${{ steps.sync.outputs.snapshot }}" \
            -f "client_payload[site_record]=https://raw.githubusercontent.com/${GITHUB_REPOSITORY}/loom-data/site.json"
```

فرع البيانات خيار واحد. وأصل الإصدار أو مخزن كائنات أو مضيف ثابت يعمل بالطريقة
نفسها ما دام المستهلك يملك عنوان URL مستقرًا ويتحقق من `complete` قبل النشر.

حدث النشر هو `repository_dispatch` مع `event_type: loom-sync`:

```json
{
  "snapshot": "sha256:<64 hex>",
  "site_record": "https://example.invalid/site.json",
  "site_module": "https://example.invalid/projects.ts"
}
```

يجب على المستهلك إزالة التكرار حسب `snapshot`. ويضمن Loom التسليم مرة واحدة على
الأقل مع مفتاح مستقر؛ أما التسليم مرة واحدة بالضبط فيتطلب من المستقبل تجاهل لقطة
متكررة.

## خدمة الخطّافات

يستقبل `loom serve` خطّافات GitHub، ويتحقق من التوقيع، ويزيل تكرار معرّفات
التسليم، وينفّذ المزامنات عبر طابور واحد محدود السقف. ويرتبط بـ
`127.0.0.1:8787` افتراضيًا.

| المسار | السلوك |
| --- | --- |
| `GET /healthz` | الحياة، ومعرّف اللقطة الحالية، وعمق الطابور |
| `GET /readyz` | `503` أثناء التصريف أو عندما يكون المخزن غير قابل للقراءة |
| `GET /state` | البيان، أو `null` قبل أول مزامنة |
| `GET /metrics` | عدّادات Prometheus ومقاييس HTTP والمزامنة والمشغّلات والطابور |
| `POST /webhook` | تحقق، وإزالة تكرار، وإدراج في الطابور، ومزامنة تسلسلية، وإرسال |

الأحداث ذات الصلة بالنشر: `push` إلى فرع مُراقَب أو إلى الفرع الافتراضي
للمستودع، و`repository_dispatch`، و`release` (`published`، `released`،
`prereleased`)، و`repository` (`renamed`، `deleted`، `archived`، `unarchived`).
ويُقَرّ `ping` دون مزامنة. أما دفع الوسوم والفروع الأخرى و`workflow_run`
وتعديلات الإصدارات فتُقَر وتُتجاهل.

يحتاج المستقبل سرًّا لا يقل عن 16 حرفًا في متغيّر البيئة المسمّى بـ
`webhook.secretEnv`، والافتراضي `LOOM_WEBHOOK_SECRET`. ومع تسجيل محفوظ، تبدأ
الخدمة وتبلّغ حالتها:

```console
$ LOOM_WEBHOOK_SECRET=0123456789abcdef0123456789abcdef \
    bun src/cli.ts serve --config fixtures/demo.config.json \
    --fixture fixtures/github --store .loom-doc --port 8791
loom serve: listening on http://127.0.0.1:8791
loom serve: webhook path /webhook, secret from LOOM_WEBHOOK_SECRET
loom serve: 2 watched repositories, 0 triggers, queue depth 32

$ curl -sS localhost:8791/healthz
{"ok":true,"service":"loom","closing":false,"snapshot":"sha256:8aa70586ead8f545f40b88c1c50edfcda4684ba37cc2080da672a1fad0fd74ad","createdAt":"2026-12-02T04:14:06.706Z","queue":{"depth":0,"active":0,"enqueued":0,"completed":0,"failed":0,"rejectedFull":0,"deduped":0,"closed":false}}
```

شغّل كاتبًا واحدًا. فـ `loom sync` و`loom watch` و`loom serve` كلها تكتب المخزن.
ويُرفض الكاتب الثاني برمز الخروج `8` ما دام القفل ممسوكًا؛ والقفل الأقدم من عشر
دقائق يُعدّ راكدًا ويُستولى عليه. والقفل محلي لجهاز واحد، وليس موزّعًا.

## البيئة

| المتغيّر | يستخدمه | مطلوب |
| --- | --- | --- |
| `GITHUB_TOKEN` (أو `--token-env NAME`) | `sync`, `serve`, `export --source remote` | لا؛ القراءة المجهولة 60 طلبًا في الساعة |
| `LOOM_WEBHOOK_SECRET` (أو `webhook.secretEnv`) | `serve` | نعم، 16 حرفًا على الأقل |
| `VERCEL_DEPLOY_HOOK_URL` | مشغّل Vercel | عند ضبطه |
| `LOOM_WEBHOOK_URL`, `LOOM_WEBHOOK_SECRET` | مشغّل موقَّع عام | عند ضبطه |
| `SITE_DISPATCH_TOKEN` | مهمة إرسال الموقع | من أجل الإرسال التلقائي |
| `SITE_REPO` | مهمة إرسال الموقع | من أجل الإرسال التلقائي |

تُسمّى الأسرار في الإعداد ولا تُحفظ فيه أبدًا. وتُنقّح الرموز والنصوص الشبيهة
ببيانات الاعتماد من الأخطاء وخطط المشغّلات وسجلات JSON والمخزن.

## رموز الخروج

| الرمز | المعنى | الإجراء |
| --- | --- | --- |
| 0 | نجاح | تابع |
| 1 | فشل | اقرأ الرسالة؛ أعد المحاولة فقط عند فشل عابر |
| 2 | خطأ استخدام أو إعداد | صحّح الأعلام أو `loom.config.json` |
| 3 | فشل التحقق | لا تنشر؛ استعد أو أعد المزامنة |
| 4 | مستودع غير عام | أزله من `repos` |
| 5 | خطّاف غير مصرّح | تحقق من السرّ ومن الجسم الخام |
| 6 | لقطة جزئية | مستودع بلا بيانات وبلا نسخة سابقة؛ أصلح الوصول |
| 7 | بلا تغيير | لا حاجة لإعادة النشر |
| 8 | المخزن مشغول | كاتب آخر يملك القفل؛ أعد المحاولة |

## حالات الفشل الجزئي

- `sync` (الافتراضي): أي فشل مستودع يُجهض قبل التثبيت. فلا يُنشر شيء وتبقى
  اللقطة السابقة هي الحالية.
- `sync --tolerate-errors`: المستودع الفاشل الذي له نسخة سابقة يُحتفظ به؛ ويُضبط
  `errors[].retained`، ويكون الفرق فارغًا، ولا يُثبَّت شيء.
- المستودع الفاشل الذي لا نسخة سابقة له يُغلق عند الفشل: لا تثبّت المزامنة، ولا
  ترسل، وتحتفظ بآخر التزام سابق، وتخرج بـ `6`. وتصدير بعيد لتلك الحالة يحمل
  `complete: false`. لا تنشره.

## الاستعادة

| العَرَض | الاستعادة |
| --- | --- |
| قُتل العملية في منتصف الكتابة | الإعادة التسمية الذرّية تترك الملف القديم أو الجديد، لا خليطًا؛ ويزيل `loom doctor --fix` الملفات المؤقتة المتبقية |
| قُتلت العملية بعد التثبيت وقبل الإرسال | يبقى `outbox.json`؛ ويعيد `sync --dispatch` التالي المحاولة للقطة نفسها ويمسحه |
| أعاد المشغّل 5xx | يحتفظ صندوق الصادر بـ `attempts` و`nextAttemptAt`؛ ويعيد الاستطلاع التالي المحاولة بتراجع محدود السقف |
| `cache/http.json` غير قابل للقراءة | يُحجر باسم `*.corrupt-cache-*`؛ وتستمر المزامنة بذاكرة مؤقتة باردة |
| `webhook-state.json` غير قابل للقراءة | يُحجر باسم `*.corrupt-webhook-state-*`؛ وتبدأ إزالة التكرار فارغة، فقد تعمل إعادة المحاولة مرة أخرى، وهذا آمن لأن المزامنة عديمة التكرار |
| `outbox.json` غير قابل للقراءة | يُحجر باسم `*.corrupt-outbox-*`؛ افحصه ثم شغّل `loom sync --dispatch` |
| البيان يشير إلى كائن مفقود | يفشل `loom verify` في `snapshot-present`؛ استعد الكائن من نسخة احتياطية أو أعد المزامنة |

يعمل `loom doctor` بلا اتصال ويبلّغ عن الإعداد، والتحقق من المخزن، والذاكرة
المؤقتة، وسرّ الخطّاف، والرمز، ومتغيّرات بيئة المشغّلات، وحالة صندوق الصادر.
ويحجر `loom doctor --fix` أيضًا ذاكرة مؤقتة تالفة أو سجل خطّافات تالفًا أو صندوق
صادر تالفًا، ويزيل البقايا المؤقتة. ولا يحذف كائنًا معنونًا بالمحتوى أبدًا.

## المراقبة

يكشف `GET /metrics` نص Prometheus:

| المقياس | المعنى |
| --- | --- |
| `loom_http_requests_total{route,status}` | سطح HTTP، بما فيه 401 و413 و503 |
| `loom_webhook_total{kind,event}` | مقبول، ومتجاهل، ومكرر، وغير صالح، وغير مصرّح |
| `loom_sync_total{trigger,status,changed}` | نتائج المزامنة حسب المشغّل والحالة |
| `loom_deploy_total{changed}` | إتمامات ذات صلة بالنشر |
| `loom_queue_depth`, `loom_queue_active` | حالة الضغط الخلفي |
| `loom_queue_rejected_total` | أحداث الضغط الخلفي 503 |
| `loom_sync_duration_milliseconds` | مدة آخر مزامنة |
| `loom_snapshot_repositories{snapshot}` | حجم اللقطة الحالية |

يكتب `--log-format json` كائنًا منقّحًا واحدًا في كل سطر:
`{"ts","level","component","msg",...detail}`. و`--log-format text` هو الافتراضي
محليًا. ويكتم `--quiet` السجلات، لا مخرجات الأوامر.

## النسخ الاحتياطية والترقية

انسخ دليل المخزن كاملًا احتياطيًا. فـ `manifest.json` هو المؤشر الوحيد؛ والكائنات
غير قابلة للتغيير ومسماة بـ SHA-256 الخاصة بها. ويعيد `loom verify` حساب التجزئة
لكل كائن، ويعيد جعل الحمولة الحالية معيارية، ويعيد فحص الترتيب والإحصاءات، ويفحص
أنماط بيانات الاعتماد. وفشل التحقق مانع للنشر.

يرقّي `loom migrate` المخطط `loom/manifest@0` إلى `@1` بقراءة اللقطة التي يشير
إليها. وتُتحقق حالة الذاكرة المؤقتة والخطّافات وتُعاد كتابتها أو تُحجر. والمخطط
المستقبلي المجهول يفشل بـ `schema_unsupported`؛ ولا تخمّن الأداة تخطيطًا أحدث
أبدًا.

## الحدود

- استطلاع لا بث: لا يوفّر GitHub قناة دفع لبيانات المستودعات الوصفية.
- رمز حامل، لا تطبيق GitHub؛ والقراءات العامة فقط بحكم التصميم.
- كاتب واحد لكل مخزن؛ والقفل محلي لجهاز واحد.
- تسليم المشغّل مرة واحدة على الأقل مع مفتاح إعادة تنفيذ، لا مرة واحدة بالضبط
  عبر انقسام شبكة كيفما اتفق.
- فحص الأسرار قائم على الأنماط، وهو حاجز لا برهان.
- يقارن `loom export --check` البايتات؛ والملف منسَّق الطباعة يُبلَّغ عنه كقديم
  بحكم التصميم.

</div>
