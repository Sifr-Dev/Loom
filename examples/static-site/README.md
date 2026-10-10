# Loom static site example

**English** | [العربية](#العربية)

A portfolio page with no framework, no bundler, and no server code. One HTML
file maps the package's browser entry with an import map, and one ES module
calls `collectSite` and renders a `<li>` per repository.

```js
import { collectSite, createFixtureTransport } from "@sifr-dev/loom/browser";

const record = await collectSite(config, options);
```

## Run it

Build the package once, then serve the repository root as static files:

```console
$ bun run build
$ python3 -m http.server 8099 --bind 127.0.0.1
```

Open <http://127.0.0.1:8099/examples/static-site/>. The server must be started
in the repository root, because the import map points at `/dist/browser.js`.

The page has no build step of its own. `bun run build` writes the browser entry
once; after that the files are served as they are.

### Runtime

The page needs a browser and nothing else: `@sifr-dev/loom/browser` uses
`fetch`, `TextEncoder`, `atob`, and standard JavaScript. The CLI needs Bun 1.1+,
and the root SDK runs on Bun 1.1+ or Node 20+. The runtime matrix is in
[`docs/SDK.md`](../../docs/SDK.md#install), and the 1.0 stability rules are in
[`docs/SITE_CONTRACT.md`](../../docs/SITE_CONTRACT.md#versioning-policy).

### Live data

Add one or more `repo` parameters to read `api.github.com` instead of the
fixture:

```text
http://127.0.0.1:8099/examples/static-site/?repo=Sifr-Dev/Loom
```

GitHub sends `Access-Control-Allow-Origin: *` for public reads, so no proxy is
needed. Each repository costs three or four requests against the anonymous
60 requests per hour limit, which is shared by the visitor's IP address.

## Files

| File | Purpose |
| --- | --- |
| `index.html` | Markup, the import map, and the page styles. |
| `app.js` | The ES module that calls Loom and builds the DOM. |
| `data/sifr-dev.fixture.json` | 12 recorded GitHub responses for three public repositories. |

The fixture was recorded from `api.github.com` on 2 December 2026 for
`Sifr-Dev/Loom`, `Sifr-Dev/Stele`, and `Sifr-Dev/Phantom`. Fields that Loom
does not read are removed from release and commit objects to keep the file at
24 KB. The response shape is unchanged, so the same parsing code runs against
the live API.

## What each line does

### `index.html`

1. The `<script type="importmap">` block maps the bare specifier
   `@sifr-dev/loom/browser` to `/dist/browser.js`. This is the whole reason the
   page needs no bundler: the browser resolves the package name through the map
   instead of `node_modules`.
2. The map target is a URL. Publish `dist/browser.js` anywhere (a CDN, a
   `vendor/` directory, the same origin) and point the map at it.
3. `<script type="module" src="./app.js">` loads the page logic as an ES module,
   deferred by default, after the document has been parsed.
4. `<p id="status" role="status" aria-live="polite">` is the line that reports
   project count, `complete`, the snapshot id, and any failure. `aria-live`
   makes screen readers announce the result.
5. `<ul id="projects">` is empty in the HTML. Every card is created from the
   record at runtime, so the page never ships stale project data.

### `app.js`

1. The import reads `collectSite` and `createFixtureTransport` from the browser
   entry. Nothing else from the package is needed on this page.
2. `CONFIG` is the same `loom/config@1` object the CLI accepts: three pinned
   repositories, three releases each, latest commit included.
3. `source()` reads the `repo` query parameters. When they are present it
   returns the same config with those repositories and no fixture, so the call
   goes to GitHub. Otherwise it fetches `data/sifr-dev.fixture.json` and wraps
   it with `createFixtureTransport`, which replays recorded responses through
   the real HTTP client, including ETag and `304` handling.
4. `card(project)` builds one `<li>`: a link to `htmlUrl`, the description, a
   definition list with stars, forks, open issues, language, licence, and
   default branch, the topics, the newest release, and the latest commit on the
   default branch. Every value is assigned with `textContent`, so a repository
   description can never inject markup.
5. `main()` awaits `collectSite`, replaces the list with the rendered cards,
   then writes the status line and appends `errors` when the record carries
   any. `complete === false` is called out explicitly because that record must
   not be deployed.
6. The final `.catch` prints a visible failure and logs the error to the
   console. A page that cannot read GitHub does not stay on "Loading".

## Rendered output

The status line and cards, read from the DOM in Chromium 1255, with no console
errors:

```text
3 projects, 0 archived, complete=true, snapshot sha256:de7a3bde… from recorded GitHub fixture
Sifr-Dev/Loom
  Public-repository synchronization engine: deterministic GitHub snapshots, change-only rebuilds, signed webhooks
  stars 0, forks 0, open issues 1, TypeScript, MIT, main
  no published release
  latest commit b4302461c052 style(schema): restore the compact schema formatting (2025-01-06)
Sifr-Dev/Phantom
  A zero-dependency, Vulkan-native Linux application framework written from scratch in Zig.
  stars 1, forks 0, open issues 0, Zig, MIT, main
  latest release v0.3.0-rc.2 (pre-release) on 2025-01-06
  latest commit 7ba7669608c5 Merge pull request #16 from Sifr-Dev/docs/rc2-bench (2025-01-06)
Sifr-Dev/Stele
  Docs-as-code static site builder with link, anchor, and contract checks
  stars 0, forks 0, open issues 0, TypeScript, MIT, main
  no published release
  latest commit 3324cdc59c26 docs: drop the duplicate install step from the quick start (2025-01-06)
```

The order is the record's order: projects are sorted by `id`, and the page does
not sort anything.

## Use this in a real deployment

The fixture is a stand-in for the file a site actually consumes. Build
`site.json` in CI with the CLI, publish it, and replace the fixture fetch with:

```js
const record = await (await fetch("/data/site.json")).json();
```

Then the page renders a record produced by `loom export`, needs no GitHub
request, and inherits the deterministic snapshot id for caching. The browser
entry is still used here only for the live mode and for the type imports.

---

## العربية

[English](#loom-static-site-example) | **العربية**

صفحة مشاريع بلا إطار عمل وبلا أداة تجميع وبلا كود خادم. ملف HTML واحد يربط
مدخل المتصفح من الحزمة عبر خريطة استيراد (import map)، ووحدة ES واحدة تستدعي
`collectSite` وتبني عنصر `<li>` لكل مستودع.

```js
import { collectSite, createFixtureTransport } from "@sifr-dev/loom/browser";

const record = await collectSite(config, options);
```

### التشغيل

ابنِ الحزمة مرة واحدة، ثم قدّم جذر المستودع كملفات ثابتة:

```console
$ bun run build
$ python3 -m http.server 8099 --bind 127.0.0.1
```

افتح <http://127.0.0.1:8099/examples/static-site/>. يجب تشغيل الخادم من جذر
المستودع لأن خريطة الاستيراد تشير إلى `/dist/browser.js`.

لا تحتاج الصفحة إلى خطوة بناء خاصة بها. الأمر `bun run build` يكتب مدخل
المتصفح مرة واحدة، وبعدها تُقدَّم الملفات كما هي.

#### بيئة التشغيل

تحتاج الصفحة إلى متصفح فقط: يستخدم `@sifr-dev/loom/browser` الواجهات `fetch`
و`TextEncoder` و`atob` وجافاسكربت القياسية. ويحتاج سطر الأوامر إلى Bun 1.1+،
ويعمل جذر SDK على Bun 1.1+ أو Node 20+. مصفوفة بيئات التشغيل في
[`docs/SDK.md`](../../docs/SDK.md#install)، وقواعد الاستقرار في الإصدار 1.0 في
[`docs/SITE_CONTRACT.md`](../../docs/SITE_CONTRACT.md#versioning-policy).

#### بيانات حية

أضف معامل `repo` واحداً أو أكثر لقراءة `api.github.com` بدل ملف التسجيل:

```text
http://127.0.0.1:8099/examples/static-site/?repo=Sifr-Dev/Loom
```

يرسل GitHub الترويسة `Access-Control-Allow-Origin: *` للقراءات العامة، فلا
حاجة إلى وسيط. يكلّف كل مستودع ثلاثة أو أربعة طلبات من حد 60 طلباً في الساعة
للزوار غير المسجلين، وهو حد مشترك بحسب عنوان IP للزائر.

### الملفات

| الملف | الغرض |
| --- | --- |
| `index.html` | البنية وخريطة الاستيراد وتنسيقات الصفحة. |
| `app.js` | وحدة ES التي تستدعي Loom وتبني DOM. |
| `data/sifr-dev.fixture.json` | 12 استجابة GitHub مسجلة لثلاثة مستودعات عامة. |

سُجّل ملف التسجيل من `api.github.com` في 2 ديسمبر 2026 للمستودعات
`Sifr-Dev/Loom` و`Sifr-Dev/Stele` و`Sifr-Dev/Phantom`. حُذفت الحقول التي لا
يقرأها Loom من كائنات الإصدارات والتزامات git لإبقاء حجم الملف 24 كيلوبايت.
شكل الاستجابة لم يتغير، لذلك يعمل كود التحليل نفسه على واجهة GitHub الحية.

### وظيفة كل سطر

#### `index.html`

1. كتلة `<script type="importmap">` تربط الاسم المجرد
   `@sifr-dev/loom/browser` بالمسار `/dist/browser.js`. هذا هو سبب استغناء
   الصفحة عن أداة تجميع: المتصفح يحل اسم الحزمة عبر الخريطة بدل `node_modules`.
2. هدف الخريطة عنوان URL. انشر `dist/browser.js` في أي مكان (شبكة توصيل
   محتوى، مجلد `vendor/`، الأصل نفسه) ووجّه الخريطة إليه.
3. `<script type="module" src="./app.js">` يحمّل منطق الصفحة كوحدة ES مؤجلة
   افتراضياً، بعد تحليل المستند.
4. العنصر `<p id="status" role="status" aria-live="polite">` يعرض عدد
   المشاريع وقيمة `complete` ومعرّف اللقطة وأي فشل. السمة `aria-live` تجعل
   قارئ الشاشة يعلن النتيجة.
5. العنصر `<ul id="projects">` فارغ في HTML. كل بطاقة تُنشأ من السجل وقت
   التشغيل، فلا تُرسل الصفحة بيانات مشاريع قديمة.

#### `app.js`

1. سطر الاستيراد يجلب `collectSite` و`createFixtureTransport` من مدخل
   المتصفح. لا تحتاج الصفحة إلى أي تصدير آخر من الحزمة.
2. `CONFIG` هو كائن `loom/config@1` نفسه الذي يقبله سطر الأوامر: ثلاثة
   مستودعات محددة، وثلاثة إصدارات لكل مستودع، مع أحدث التزام.
3. الدالة `source()` تقرأ معاملات `repo`. عند وجودها تعيد الإعداد نفسه مع تلك
   المستودعات وبلا ملف تسجيل، فيذهب الطلب إلى GitHub. وإلا تجلب
   `data/sifr-dev.fixture.json` وتغلّفه بـ`createFixtureTransport`، الذي يعيد
   تشغيل الاستجابات المسجلة عبر عميل HTTP الحقيقي، بما في ذلك ETag ومعالجة
   `304`.
4. الدالة `card(project)` تبني عنصر `<li>`: رابط إلى `htmlUrl`، والوصف،
   وقائمة تعريف بالنجوم والتفرعات والمسائل المفتوحة واللغة والرخصة والفرع
   الافتراضي، والموضوعات، وأحدث إصدار، وأحدث التزام على الفرع الافتراضي. كل
   قيمة تُسند عبر `textContent`، فلا يستطيع وصف المستودع حقن وسوم.
5. الدالة `main()` تنتظر `collectSite`، وتستبدل القائمة بالبطاقات، ثم تكتب
   سطر الحالة وتضيف `errors` إن وُجدت. تُنبّه صراحة إلى `complete === false`
   لأن ذلك السجل لا يجوز نشره.
6. المعالج `.catch` الأخير يعرض الفشل على الصفحة ويسجّل الخطأ في وحدة التحكم.
   الصفحة التي تفشل في قراءة GitHub لا تبقى على عبارة "Loading".

### الخرج المعروض

سطر الحالة والبطاقات، مقروءة من DOM في Chromium 1255، بلا أخطاء في وحدة
التحكم:

```text
3 projects, 0 archived, complete=true, snapshot sha256:de7a3bde… from recorded GitHub fixture
Sifr-Dev/Loom
  Public-repository synchronization engine: deterministic GitHub snapshots, change-only rebuilds, signed webhooks
  stars 0, forks 0, open issues 1, TypeScript, MIT, main
  no published release
  latest commit b4302461c052 style(schema): restore the compact schema formatting (2025-01-06)
Sifr-Dev/Phantom
  A zero-dependency, Vulkan-native Linux application framework written from scratch in Zig.
  stars 1, forks 0, open issues 0, Zig, MIT, main
  latest release v0.3.0-rc.2 (pre-release) on 2025-01-06
  latest commit 7ba7669608c5 Merge pull request #16 from Sifr-Dev/docs/rc2-bench (2025-01-06)
Sifr-Dev/Stele
  Docs-as-code static site builder with link, anchor, and contract checks
  stars 0, forks 0, open issues 0, TypeScript, MIT, main
  no published release
  latest commit 3324cdc59c26 docs: drop the duplicate install step from the quick start (2025-01-06)
```

الترتيب هو ترتيب السجل: المشاريع مرتبة حسب `id`، والصفحة لا تفرز شيئاً.

### استخدامه في نشر حقيقي

ملف التسجيل بديل عن الملف الذي تستهلكه الصفحة فعلاً. ابنِ `site.json` في
التكامل المستمر عبر سطر الأوامر، وانشره، واستبدل جلب ملف التسجيل بما يلي:

```js
const record = await (await fetch("/data/site.json")).json();
```

حينها تعرض الصفحة سجلاً أنتجه `loom export`، ولا تحتاج إلى طلب GitHub، وترث
معرّف اللقطة الثابت للتخزين المؤقت. يبقى مدخل المتصفح مستخدماً هنا في الوضع
الحي وفي استيراد الأنواع فقط.
