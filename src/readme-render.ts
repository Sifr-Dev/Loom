/**
 * Minimal, dependency-free README rendering.
 *
 * GitHub returns a README as base64 markdown. This module turns that markdown
 * into deterministic clean text, a plain-text summary, heading outline, and
 * HTML. The HTML is produced by a small block/inline parser and then passed
 * through an allowlist sanitizer, so raw HTML embedded in a README cannot
 * smuggle scripts, event handlers, or unsafe URL schemes into a site.
 *
 * Everything here is a pure string function: the same markdown always renders
 * the same bytes, which is what keeps snapshots content-addressed.
 */

export type ReadmeHeading = {
  level: number;
  text: string;
};

export type ReadmeRenderOptions = {
  /** Base URL for relative links, ending in `/` (for example a blob URL). */
  linkBaseUrl?: string;
  /** Base URL for relative images, ending in `/` (for example a raw URL). */
  imageBaseUrl?: string;
};

const ALLOWED_TAGS = new Set([
  "a", "abbr", "b", "blockquote", "br", "caption", "code", "dd", "dl", "dt", "em",
  "h1", "h2", "h3", "h4", "h5", "h6", "hr", "i", "img", "li", "ol", "p", "pre", "s",
  "span", "strong", "sub", "sup", "table", "tbody", "td", "th", "thead", "tr", "ul",
]);

const VOID_TAGS = new Set(["br", "hr", "img"]);

const CONTENT_DROP_TAGS = new Set([
  "script", "style", "iframe", "object", "embed", "form", "textarea", "title",
  "noscript", "svg", "math", "link", "meta", "base", "body", "html", "head",
]);

const ALLOWED_ATTRS: Record<string, Set<string>> = {
  a: new Set(["href", "title"]),
  img: new Set(["src", "alt", "title", "width", "height"]),
  ol: new Set(["start"]),
  td: new Set(["align"]),
  th: new Set(["align"]),
};

const COMMON_ATTRS = new Set(["class"]);
const HEADING_ATTRS = new Set(["id"]);

function escapeText(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function decodeEntities(value: string): string {
  return value
    .replace(/&#x([0-9a-fA-F]+);/g, (_m, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&#(\d+);/g, (_m, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : "";
    })
    .replace(/&colon;/g, ":")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
}

/** True for URLs a rendered README may point at: http(s), mailto, fragments, relative. */
export function isSafeUrl(raw: string): boolean {
  const value = decodeEntities(raw).replace(/[\u0000-\u0020\u007f]/g, "");
  if (value.length === 0) return false;
  if (value.startsWith("#")) return true;
  if (value.startsWith("//")) return false;
  const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(value);
  if (scheme) {
    const name = (scheme[1] as string).toLowerCase();
    return name === "https" || name === "http" || name === "mailto";
  }
  return true;
}

type ParsedTag = {
  closing: boolean;
  name: string;
  attrs: [string, string][];
  selfClosing: boolean;
  end: number;
};

function parseTagAt(source: string, start: number): ParsedTag | null {
  if (source[start] !== "<") return null;
  let index = start + 1;
  let closing = false;
  if (source[index] === "/") {
    closing = true;
    index += 1;
  }
  while (source[index] === " " || source[index] === "\t") index += 1;
  const nameMatch = /^[a-zA-Z][a-zA-Z0-9-]*/.exec(source.slice(index));
  if (!nameMatch) return null;
  const name = nameMatch[0].toLowerCase();
  index += nameMatch[0].length;
  const attrs: [string, string][] = [];
  let selfClosing = false;
  while (index < source.length) {
    while (index < source.length && /\s/.test(source[index] as string)) index += 1;
    if (source[index] === ">") {
      index += 1;
      break;
    }
    if (source[index] === "/" && source[index + 1] === ">") {
      selfClosing = true;
      index += 2;
      break;
    }
    const attrMatch = /^[^\s=/>]+/.exec(source.slice(index));
    if (!attrMatch) return null;
    const attrName = attrMatch[0].toLowerCase();
    index += attrMatch[0].length;
    while (source[index] === " ") index += 1;
    let attrValue = "";
    if (source[index] === "=") {
      index += 1;
      while (source[index] === " ") index += 1;
      const quote = source[index];
      if (quote === '"' || quote === "'") {
        const close = source.indexOf(quote, index + 1);
        if (close === -1) return null;
        attrValue = source.slice(index + 1, close);
        index = close + 1;
      } else {
        const bare = /^[^\s>]*/.exec(source.slice(index));
        attrValue = bare?.[0] ?? "";
        index += attrValue.length;
      }
    }
    attrs.push([attrName, decodeEntities(attrValue)]);
  }
  return { closing, name, attrs, selfClosing, end: index };
}

/**
 * Allowlist HTML sanitizer. Only known-safe tags and attributes survive;
 * `script`-like elements lose their content, other unknown tags are unwrapped,
 * event handlers and unsafe URLs are dropped, and the output is balanced.
 */
export function sanitizeHtml(html: string): string {
  const out: string[] = [];
  const stack: string[] = [];
  let index = 0;
  while (index < html.length) {
    const lt = html.indexOf("<", index);
    if (lt === -1) {
      out.push(escapeTextKeepEntities(html.slice(index)));
      break;
    }
    if (lt > index) out.push(escapeTextKeepEntities(html.slice(index, lt)));
    if (html.startsWith("<!--", lt)) {
      const endComment = html.indexOf("-->", lt + 4);
      index = endComment === -1 ? html.length : endComment + 3;
      continue;
    }
    const tag = parseTagAt(html, lt);
    if (!tag) {
      out.push("&lt;");
      index = lt + 1;
      continue;
    }
    index = tag.end;
    if (tag.closing) {
      if (ALLOWED_TAGS.has(tag.name) && !VOID_TAGS.has(tag.name)) {
        const at = stack.lastIndexOf(tag.name);
        if (at !== -1) {
          while (stack.length > at) {
            const popped = stack.pop() as string;
            out.push(`</${popped}>`);
          }
        }
      }
      continue;
    }
    if (CONTENT_DROP_TAGS.has(tag.name)) {
      if (!tag.selfClosing && !VOID_TAGS.has(tag.name)) {
        const close = new RegExp(`</${tag.name}\\s*>`, "i").exec(html.slice(index));
        index = close ? index + close.index + close[0].length : html.length;
      }
      continue;
    }
    if (!ALLOWED_TAGS.has(tag.name)) continue;
    const allowed = new Set<string>([...(ALLOWED_ATTRS[tag.name] ?? []), ...COMMON_ATTRS]);
    if (/^h[1-6]$/.test(tag.name)) for (const attr of HEADING_ATTRS) allowed.add(attr);
    const kept: [string, string][] = [];
    const seen = new Set<string>();
    for (const [name, value] of tag.attrs) {
      if (seen.has(name) || !allowed.has(name)) continue;
      seen.add(name);
      if ((name === "href" || name === "src") && !isSafeUrl(value)) continue;
      if (name === "class" && !/^[A-Za-z0-9 _-]+$/.test(value)) continue;
      if (name === "id" && !/^[A-Za-z0-9_-]+$/.test(value)) continue;
      kept.push([name, value]);
    }
    kept.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    const attrText = kept.map(([name, value]) => ` ${name}="${escapeAttr(value)}"`).join("");
    out.push(`<${tag.name}${attrText}>`);
    if (!VOID_TAGS.has(tag.name) && !tag.selfClosing) stack.push(tag.name);
  }
  while (stack.length > 0) out.push(`</${stack.pop() as string}>`);
  return out.join("");
}

/** Escape text while keeping already-escaped entities intact (from our renderer). */
function escapeTextKeepEntities(text: string): string {
  return text
    .replace(/&(?!(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/g, "&amp;")
    .replace(/<(?![a-zA-Z/!])/g, "&lt;");
}

/** Normalise line endings and trailing whitespace. Content is otherwise kept. */
export function cleanMarkdown(markdown: string): string {
  const normalized = markdown.replace(/\r\n?/g, "\n").replace(/\u0000/g, "");
  const lines = normalized.split("\n").map((line) => line.replace(/[ \t]+$/g, ""));
  while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines.join("\n");
}

function slugify(text: string): string {
  const slug = text
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .trim()
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-");
  return slug.length > 0 ? slug : "section";
}

/** Plain text of an inline markdown fragment (links keep text, code keeps content). */
export function inlinePlainText(text: string): string {
  return decodeEntities(
    text
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
      .replace(/<[^>]+>/g, "")
      .replace(/(\*\*|__|\*|_|~~|`)/g, "")
      .replace(/\s+/g, " ")
      .trim(),
  );
}

/** Heading outline in document order. Fenced code is ignored. */
export function extractHeadings(markdown: string): ReadmeHeading[] {
  const headings: ReadmeHeading[] = [];
  let inFence = false;
  let fenceMarker = "";
  for (const line of cleanMarkdown(markdown).split("\n")) {
    const fence = /^\s*(```+|~~~+)/.exec(line);
    if (fence) {
      const marker = (fence[1] as string).slice(0, 3);
      if (!inFence) {
        inFence = true;
        fenceMarker = marker;
      } else if (marker === fenceMarker) inFence = false;
      continue;
    }
    if (inFence) continue;
    const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (heading) headings.push({ level: (heading[1] as string).length, text: inlinePlainText(heading[2] as string) });
  }
  return headings;
}

/** First paragraph as plain text, bounded; falls back to the first heading. */
export function summarizeMarkdown(markdown: string, maxChars = 280): string | null {
  const lines = cleanMarkdown(markdown).split("\n");
  let inFence = false;
  let fenceMarker = "";
  const paragraph: string[] = [];
  for (const line of lines) {
    const fence = /^\s*(```+|~~~+)/.exec(line);
    if (fence) {
      const marker = (fence[1] as string).slice(0, 3);
      if (!inFence) {
        inFence = true;
        fenceMarker = marker;
      } else if (marker === fenceMarker) {
        inFence = false;
        if (paragraph.length > 0) break;
      }
      continue;
    }
    if (inFence) continue;
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      if (paragraph.length > 0) break;
      continue;
    }
    if (/^#{1,6}\s/.test(trimmed)) {
      if (paragraph.length > 0) break;
      continue;
    }
    if (/^(-|\*|\+|\d+[.)])\s/.test(trimmed) || trimmed.startsWith(">") || trimmed.startsWith("|") || trimmed.startsWith("<")) {
      if (paragraph.length > 0) break;
      continue;
    }
    paragraph.push(trimmed);
  }
  let summary = paragraph.length > 0 ? inlinePlainText(paragraph.join(" ")) : null;
  if (summary === null || summary.length === 0) {
    summary = extractHeadings(markdown)[0]?.text ?? null;
  }
  if (summary === null || summary.length === 0) return null;
  if (summary.length <= maxChars) return summary;
  const cut = summary.slice(0, maxChars);
  const word = cut.lastIndexOf(" ");
  return `${(word > maxChars * 0.5 ? cut.slice(0, word) : cut).trimEnd()}...`;
}

function resolveUrl(url: string, base: string | undefined): string {
  if (!base || url.length === 0) return url;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(url) || url.startsWith("#") || url.startsWith("//")) return url;
  const clean = url.startsWith("./") ? url.slice(2) : url.replace(/^\//, "");
  return `${base.endsWith("/") ? base : `${base}/`}${clean}`;
}

function parseInlineLink(source: string, start: number): { text: string; url: string; title: string | null; end: number } | null {
  const closeBracket = source.indexOf("]", start);
  if (closeBracket === -1 || source[closeBracket + 1] !== "(") return null;
  let closeParen = -1;
  let depth = 0;
  for (let i = closeBracket + 1; i < source.length; i += 1) {
    if (source[i] === "(") depth += 1;
    else if (source[i] === ")") {
      depth -= 1;
      if (depth === 0) {
        closeParen = i;
        break;
      }
    }
  }
  if (closeParen === -1) return null;
  const inner = source.slice(closeBracket + 2, closeParen).trim();
  const titleMatch = /^(\S+)\s+["']([^"']*)["']$/.exec(inner);
  return {
    text: source.slice(start, closeBracket),
    url: titleMatch ? (titleMatch[1] as string) : inner,
    title: titleMatch ? (titleMatch[2] as string) : null,
    end: closeParen + 1,
  };
}

function renderInline(text: string, options: ReadmeRenderOptions, depth = 0): string {
  const out: string[] = [];
  let index = 0;
  while (index < text.length) {
    const ch = text[index] as string;
    if (ch === "`") {
      const tickCount = text.startsWith("``", index) ? 2 : 1;
      const marker = "`".repeat(tickCount);
      const close = text.indexOf(marker, index + tickCount);
      if (close !== -1) {
        out.push(`<code>${escapeText(text.slice(index + tickCount, close))}</code>`);
        index = close + tickCount;
        continue;
      }
    }
    if (ch === "!" && text[index + 1] === "[") {
      const link = parseInlineLink(text, index + 2);
      if (link) {
        const src = resolveUrl(link.url, options.imageBaseUrl);
        const title = link.title === null ? "" : ` title="${escapeAttr(link.title)}"`;
        out.push(`<img alt="${escapeAttr(link.text)}" src="${escapeAttr(src)}"${title}>`);
        index = link.end;
        continue;
      }
    }
    if (ch === "[") {
      const link = parseInlineLink(text, index + 1);
      if (link) {
        const href = resolveUrl(link.url, options.linkBaseUrl);
        const title = link.title === null ? "" : ` title="${escapeAttr(link.title)}"`;
        const inner = depth < 3 ? renderInline(link.text, options, depth + 1) : escapeText(link.text);
        out.push(`<a href="${escapeAttr(href)}"${title}>${inner}</a>`);
        index = link.end;
        continue;
      }
    }
    if (ch === "<") {
      const autolink = /^<((?:https?|mailto):[^>)\s]+)>/.exec(text.slice(index));
      if (autolink) {
        const url = autolink[1] as string;
        out.push(`<a href="${escapeAttr(url)}">${escapeText(url)}</a>`);
        index += autolink[0].length;
        continue;
      }
      const tag = parseTagAt(text, index);
      if (tag) {
        // Raw HTML passes through; the final sanitizeHtml call decides its fate.
        out.push(text.slice(index, tag.end));
        index = tag.end;
        continue;
      }
      out.push("&lt;");
      index += 1;
      continue;
    }
    if ((text.startsWith("**", index) || text.startsWith("__", index)) && depth < 3) {
      const marker = text.slice(index, index + 2);
      const close = text.indexOf(marker, index + 2);
      if (close > index + 2) {
        out.push(`<strong>${renderInline(text.slice(index + 2, close), options, depth + 1)}</strong>`);
        index = close + 2;
        continue;
      }
    }
    if (text.startsWith("~~", index) && depth < 3) {
      const close = text.indexOf("~~", index + 2);
      if (close > index + 2) {
        out.push(`<s>${renderInline(text.slice(index + 2, close), options, depth + 1)}</s>`);
        index = close + 2;
        continue;
      }
    }
    if ((ch === "*" || ch === "_") && depth < 3) {
      const close = text.indexOf(ch, index + 1);
      if (close > index + 1) {
        out.push(`<em>${renderInline(text.slice(index + 1, close), options, depth + 1)}</em>`);
        index = close + 1;
        continue;
      }
    }
    out.push(escapeText(ch));
    index += 1;
  }
  return out.join("");
}

function splitTableRow(line: string): string[] {
  let trimmed = line.trim();
  if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
  if (trimmed.endsWith("|")) trimmed = trimmed.slice(0, -1);
  return trimmed.split("|").map((cell) => cell.trim());
}

function isTableSeparator(line: string): string[] | null {
  if (!line.includes("|") && !/^-+$/.test(line.trim())) return null;
  const cells = splitTableRow(line);
  if (cells.length === 0) return null;
  const aligns: string[] = [];
  for (const cell of cells) {
    if (!/^:?-{3,}:?$/.test(cell)) return null;
    aligns.push(cell.startsWith(":") && cell.endsWith(":") ? "center" : cell.endsWith(":") ? "right" : cell.startsWith(":") ? "left" : "left");
  }
  return aligns;
}

/** Render markdown to sanitized HTML (headings get slug ids, relative URLs resolve). */
export function markdownToHtml(markdown: string, options: ReadmeRenderOptions = {}): string {
  const lines = cleanMarkdown(markdown).split("\n");
  const out: string[] = [];
  const slugCounts = new Map<string, number>();
  let index = 0;
  const headingId = (text: string): string => {
    const base = slugify(inlinePlainText(text));
    const seen = slugCounts.get(base) ?? 0;
    slugCounts.set(base, seen + 1);
    return seen === 0 ? base : `${base}-${seen + 1}`;
  };
  while (index < lines.length) {
    const line = lines[index] as string;
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      index += 1;
      continue;
    }
    const fence = /^\s*(```+|~~~+)\s*([A-Za-z0-9+._-]*)\s*$/.exec(line);
    if (fence) {
      const marker = (fence[1] as string).slice(0, 3);
      const lang = (fence[2] as string).replace(/[^A-Za-z0-9+._-]/g, "");
      const body: string[] = [];
      index += 1;
      while (index < lines.length) {
        const current = lines[index] as string;
        if (new RegExp(`^\\s*${marker === "```" ? "```" : "~~~+"}`).test(current)) {
          index += 1;
          break;
        }
        body.push(current);
        index += 1;
      }
      const cls = lang.length > 0 ? ` class="language-${lang.toLowerCase()}"` : "";
      out.push(`<pre><code${cls}>${escapeText(body.join("\n"))}</code></pre>`);
      continue;
    }
    const heading = /^(#{1,6})\s+(.+?)\s*#*\s*$/.exec(trimmed);
    if (heading) {
      const level = (heading[1] as string).length;
      const text = heading[2] as string;
      out.push(`<h${level} id="${headingId(text)}">${renderInline(text, options)}</h${level}>`);
      index += 1;
      continue;
    }
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      out.push("<hr>");
      index += 1;
      continue;
    }
    if (trimmed.startsWith(">")) {
      const quoteLines: string[] = [];
      while (index < lines.length && (lines[index] as string).trim().startsWith(">")) {
        quoteLines.push((lines[index] as string).trim().replace(/^>\s?/, ""));
        index += 1;
      }
      out.push(`<blockquote><p>${renderInline(quoteLines.join("\n"), options)}</p></blockquote>`);
      continue;
    }
    const aligns = index + 1 < lines.length ? isTableSeparator(lines[index + 1] as string) : null;
    if (aligns && trimmed.includes("|")) {
      const headers = splitTableRow(trimmed);
      index += 2;
      const rows: string[][] = [];
      while (index < lines.length && (lines[index] as string).includes("|") && (lines[index] as string).trim().length > 0) {
        rows.push(splitTableRow(lines[index] as string));
        index += 1;
      }
      const headCells = headers.map((cell, i) => `<th align="${aligns[i] ?? "left"}">${renderInline(cell, options)}</th>`).join("");
      const bodyRows = rows
        .map((row) => `<tr>${headers.map((_cell, i) => `<td align="${aligns[i] ?? "left"}">${renderInline(row[i] ?? "", options)}</td>`).join("")}</tr>`)
        .join("");
      out.push(`<table><thead><tr>${headCells}</tr></thead><tbody>${bodyRows}</tbody></table>`);
      continue;
    }
    if (/^(-|\*|\+)\s+/.test(trimmed) || /^\d+[.)]\s+/.test(trimmed)) {
      const ordered = /^\d+[.)]\s+/.test(trimmed);
      const startMatch = /^(\d+)[.)]\s+/.exec(trimmed);
      const items: string[] = [];
      while (index < lines.length) {
        const current = (lines[index] as string).trim();
        const item = /^(?:-|\*|\+|\d+[.)])\s+(.*)$/.exec(current);
        if (!item) break;
        items.push(item[1] as string);
        index += 1;
      }
      const startAttr = ordered && startMatch && Number.parseInt(startMatch[1] as string, 10) !== 1 ? ` start="${startMatch[1]}"` : "";
      const tagName = ordered ? "ol" : "ul";
      out.push(`<${tagName}${startAttr}>${items.map((item) => `<li>${renderInline(item, options)}</li>`).join("")}</${tagName}>`);
      continue;
    }
    if (trimmed.startsWith("<") && /^<\/?[a-zA-Z]/.test(trimmed)) {
      const htmlLines: string[] = [];
      while (index < lines.length && (lines[index] as string).trim().length > 0) {
        htmlLines.push(lines[index] as string);
        index += 1;
      }
      out.push(htmlLines.join("\n"));
      continue;
    }
    const paragraph: string[] = [];
    while (index < lines.length) {
      const current = lines[index] as string;
      const currentTrimmed = current.trim();
      if (currentTrimmed.length === 0) break;
      if (paragraph.length > 0 && (/^(#{1,6})\s/.test(currentTrimmed) || /^\s*(```|~~~)/.test(current) || currentTrimmed.startsWith(">") || /^(-|\*|\+|\d+[.)])\s/.test(currentTrimmed) || /^(-{3,}|\*{3,}|_{3,})$/.test(currentTrimmed) || (currentTrimmed.startsWith("<") && /^<\/?[a-zA-Z]/.test(currentTrimmed)))) break;
      paragraph.push(currentTrimmed);
      index += 1;
    }
    out.push(`<p>${renderInline(paragraph.join("\n"), options)}</p>`);
  }
  return sanitizeHtml(out.join("\n"));
}

/** All rendered README artefacts for one markdown source, in one pass. */
export function renderReadme(markdown: string, options: ReadmeRenderOptions = {}): {
  markdown: string;
  html: string;
  headings: ReadmeHeading[];
  summary: string | null;
} {
  const cleaned = cleanMarkdown(markdown);
  return {
    markdown: cleaned,
    html: markdownToHtml(cleaned, options),
    headings: extractHeadings(cleaned),
    summary: summarizeMarkdown(cleaned),
  };
}
