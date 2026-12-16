/**
 * The stylesheet shipped as `@sifr-dev/loom/styles.css`.
 *
 * It reads the SIFR token names (`--sifr-bg`, `--sifr-ink`, ...) when a site
 * already defines them (see `assets/brand/tokens/sifr-tokens.css`) and falls
 * back to its own light values otherwise. Dark mode follows
 * `prefers-color-scheme`, or an explicit `[data-theme="dark"]` ancestor —
 * the same hook the tokens file uses. The build writes this string to
 * `dist/styles.css`, so the inline `<style>` in rendered pages and the
 * standalone file can never drift apart.
 */
export const LOOM_STYLES = `:root{
  --loom-bg:var(--sifr-bg,#F7F6F2);
  --loom-surface:var(--sifr-surface,#FFFFFF);
  --loom-surface-raised:var(--sifr-surface-raised,#EFECE6);
  --loom-frame:var(--sifr-frame,#11131A);
  --loom-border:var(--sifr-border,#D8D4CA);
  --loom-border-strong:var(--sifr-border-strong,#B5B0A3);
  --loom-ink:var(--sifr-ink,#0D0F17);
  --loom-ink-secondary:var(--sifr-ink-secondary,#3B4050);
  --loom-ink-muted:var(--sifr-ink-muted,#5F6577);
  --loom-accent:var(--sifr-ultramarine-text,#1D3FE8);
  --loom-accent-solid:var(--sifr-ultramarine-solid,#2346F5);
  --loom-ok:var(--sifr-verdigris-text,#006B6B);
  --loom-bad:var(--sifr-cinnabar-text,#C42B18);
  --loom-warn:var(--sifr-amber-text,#9A5200);
  --loom-font:var(--sifr-font-sans,"Manrope",system-ui,sans-serif);
  --loom-font-display:var(--sifr-font-display,"Bricolage Grotesque",system-ui,sans-serif);
  --loom-font-mono:var(--sifr-font-mono,"JetBrains Mono",ui-monospace,monospace);
  --loom-radius:14px;
}
@media (prefers-color-scheme:dark){
  :root{
    --loom-bg:var(--sifr-bg,#0A0C12);
    --loom-surface:var(--sifr-surface,#11141E);
    --loom-surface-raised:var(--sifr-surface-raised,#181C2A);
    --loom-frame:var(--sifr-frame,#2B3147);
    --loom-border:var(--sifr-border,#1E2333);
    --loom-border-strong:var(--sifr-border-strong,#323952);
    --loom-ink:var(--sifr-ink,#F5F4F0);
    --loom-ink-secondary:var(--sifr-ink-secondary,#B8BECE);
    --loom-ink-muted:var(--sifr-ink-muted,#858CA0);
    --loom-accent:var(--sifr-ultramarine-text,#6884FF);
    --loom-accent-solid:var(--sifr-ultramarine-solid,#2B4CFF);
    --loom-ok:var(--sifr-verdigris-text,#22C4C4);
    --loom-bad:var(--sifr-cinnabar-text,#F46452);
    --loom-warn:var(--sifr-amber-text,#FBBF24);
  }
}
[data-theme="dark"]{
  --loom-bg:var(--sifr-bg,#0A0C12);
  --loom-surface:var(--sifr-surface,#11141E);
  --loom-surface-raised:var(--sifr-surface-raised,#181C2A);
  --loom-frame:var(--sifr-frame,#2B3147);
  --loom-border:var(--sifr-border,#1E2333);
  --loom-border-strong:var(--sifr-border-strong,#323952);
  --loom-ink:var(--sifr-ink,#F5F4F0);
  --loom-ink-secondary:var(--sifr-ink-secondary,#B8BECE);
  --loom-ink-muted:var(--sifr-ink-muted,#858CA0);
  --loom-accent:var(--sifr-ultramarine-text,#6884FF);
  --loom-accent-solid:var(--sifr-ultramarine-solid,#2B4CFF);
  --loom-ok:var(--sifr-verdigris-text,#22C4C4);
  --loom-bad:var(--sifr-cinnabar-text,#F46452);
  --loom-warn:var(--sifr-amber-text,#FBBF24);
}
.loom-page{background:var(--loom-bg);color:var(--loom-ink);font-family:var(--loom-font);margin:0;line-height:1.55}
.loom-wrap{margin:0 auto;max-width:1120px;padding:2rem 1.25rem 3rem}
.loom-project-grid{display:grid;gap:1rem;grid-template-columns:repeat(auto-fill,minmax(280px,1fr))}
.loom-project-card{background:var(--loom-surface);border:1px solid var(--loom-border);border-radius:var(--loom-radius);display:flex;flex-direction:column;gap:.6rem;padding:1.1rem 1.2rem}
.loom-project-card h3{font-family:var(--loom-font-display);margin:0;font-size:1.15rem}
.loom-project-card h3 a{color:var(--loom-ink);text-decoration:none}
.loom-project-card h3 a:hover{color:var(--loom-accent);text-decoration:underline}
.loom-project-card p{color:var(--loom-ink-secondary);margin:0;flex:1}
.loom-project-window{background:var(--loom-surface);border:1px solid var(--loom-border);border-radius:var(--loom-radius);overflow:hidden}
.loom-window-header{border-bottom:1px solid var(--loom-border);padding:1.25rem 1.4rem .9rem}
.loom-window-header h2{font-family:var(--loom-font-display);margin:0 0 .3rem;font-size:1.6rem}
.loom-window-header h2 a{color:var(--loom-ink);text-decoration:none}
.loom-window-header h2 a:hover{color:var(--loom-accent)}
.loom-window-desc{color:var(--loom-ink-secondary);margin:0}
.loom-chip-row{display:flex;flex-wrap:wrap;gap:.4rem;margin-top:.7rem}
.loom-chip{background:var(--loom-surface-raised);border:1px solid var(--loom-border);border-radius:999px;color:var(--loom-ink-secondary);font-size:.78rem;padding:.14rem .6rem}
.loom-tabs{background:var(--loom-surface-raised);border-bottom:1px solid var(--loom-border);display:flex;gap:.25rem;overflow-x:auto;padding:.4rem .8rem 0}
.loom-tab{background:transparent;border:1px solid transparent;border-bottom:0;border-radius:.55rem .55rem 0 0;color:var(--loom-ink-secondary);cursor:pointer;font:inherit;font-size:.9rem;padding:.45rem .9rem}
.loom-tab:hover{color:var(--loom-ink)}
.loom-tab:focus-visible{outline:2px solid var(--loom-accent);outline-offset:-2px}
.loom-tab[aria-selected="true"]{background:var(--loom-surface);border-color:var(--loom-border);color:var(--loom-ink);font-weight:700}
.loom-panel{padding:1.2rem 1.4rem}
.loom-panel[hidden]{display:none}
.loom-cta{align-items:center;border-top:1px solid var(--loom-border);display:flex;flex-wrap:wrap;gap:.6rem;padding:1rem 1.4rem}
.loom-button{background:var(--loom-accent-solid);border-radius:.6rem;color:#fff;display:inline-block;font-weight:700;padding:.5rem 1rem;text-decoration:none}
.loom-button:hover{filter:brightness(1.12)}
.loom-button-ghost{background:transparent;border:1px solid var(--loom-border-strong);color:var(--loom-ink)}
.loom-stats{display:grid;gap:.8rem;grid-template-columns:repeat(auto-fit,minmax(120px,1fr));margin:0 0 1rem}
.loom-stat{background:var(--loom-surface-raised);border:1px solid var(--loom-border);border-radius:.7rem;padding:.7rem .9rem}
.loom-stat dt{color:var(--loom-ink-muted);font-size:.75rem;letter-spacing:.04em;text-transform:uppercase}
.loom-stat dd{font-family:var(--loom-font-display);font-size:1.3rem;margin:.1rem 0 0}
.loom-lang-bar{display:flex;height:.55rem;overflow:hidden;border-radius:999px;background:var(--loom-surface-raised)}
.loom-lang-bar span{display:block;height:100%}
.loom-lang-list{color:var(--loom-ink-secondary);font-size:.88rem;margin:.5rem 0 0;padding-left:1.1rem}
.loom-badge{border:1px solid var(--loom-border-strong);border-radius:999px;font-size:.78rem;font-weight:700;padding:.1rem .6rem}
.loom-badge-success{border-color:var(--loom-ok);color:var(--loom-ok)}
.loom-badge-failure,.loom-badge-timed_out{border-color:var(--loom-bad);color:var(--loom-bad)}
.loom-badge-in_progress,.loom-badge-queued,.loom-badge-cancelled{border-color:var(--loom-warn);color:var(--loom-warn)}
.loom-commit-list,.loom-pr-list{list-style:none;margin:0;padding:0}
.loom-commit-list li,.loom-pr-list li{border-bottom:1px solid var(--loom-border);padding:.65rem 0}
.loom-commit-list li:last-child,.loom-pr-list li:last-child{border-bottom:0}
.loom-item-title{font-weight:700}
.loom-item-meta{color:var(--loom-ink-muted);font-size:.83rem}
.loom-item-meta code{font-family:var(--loom-font-mono);font-size:.8rem}
.loom-empty{border:1px dashed var(--loom-border-strong);border-radius:.7rem;color:var(--loom-ink-muted);padding:1rem;text-align:center}
.loom-readme{color:var(--loom-ink-secondary);overflow-wrap:anywhere}
.loom-readme h1,.loom-readme h2,.loom-readme h3{color:var(--loom-ink);font-family:var(--loom-font-display)}
.loom-readme a{color:var(--loom-accent)}
.loom-readme pre{background:var(--loom-frame);border-radius:.6rem;color:#fff;overflow-x:auto;padding:.9rem 1rem}
.loom-readme code{font-family:var(--loom-font-mono);font-size:.88em}
.loom-readme img{max-width:100%}
.loom-readme table{border-collapse:collapse}
.loom-readme th,.loom-readme td{border:1px solid var(--loom-border);padding:.35rem .6rem}
.loom-slide{align-items:flex-start;background:var(--loom-surface);border:1px solid var(--loom-border);border-radius:var(--loom-radius);display:flex;flex-direction:column;gap:1rem;justify-content:center;min-height:70vh;padding:2.5rem}
.loom-slide h2{font-family:var(--loom-font-display);font-size:clamp(2rem,6vw,3.4rem);margin:0}
.loom-slide .loom-window-desc{font-size:1.15rem;max-width:44rem}
@media (max-width:640px){.loom-wrap{padding:1rem .8rem 2rem}.loom-panel{padding:1rem}.loom-cta,.loom-window-header{padding-left:1rem;padding-right:1rem}}
`;
