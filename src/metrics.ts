/**
 * A tiny, dependency-free metrics registry with Prometheus text output.
 * Counters and gauges only: Loom is a batch/polling sync engine, so a
 * histogram would add ceremony without answering an operational question.
 */
export type Labels = Record<string, string | number | boolean | null | undefined>;

function labelKey(labels: Labels | undefined): string {
  if (!labels) return "";
  const pairs = Object.entries(labels)
    .filter(([, value]) => value !== undefined && value !== null)
    .map(([key, value]) => `${key}="${escape(String(value))}"`)
    .sort();
  return pairs.join(",");
}

function escape(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n");
}

type Sample = { labels: Labels; value: number };

export class Metrics {
  readonly #counters = new Map<string, Map<string, { labels: Labels; value: number }>>();
  readonly #gauges = new Map<string, Map<string, { labels: Labels; value: number }>>();

  increment(name: string, labels?: Labels, by = 1): void {
    const bucket = this.#counters.get(name) ?? new Map();
    const key = labelKey(labels);
    const current = bucket.get(key);
    bucket.set(key, { labels: labels ?? {}, value: (current?.value ?? 0) + by });
    this.#counters.set(name, bucket);
  }

  gauge(name: string, value: number, labels?: Labels): void {
    const bucket = this.#gauges.get(name) ?? new Map();
    bucket.set(labelKey(labels), { labels: labels ?? {}, value });
    this.#gauges.set(name, bucket);
  }

  observeDuration(name: string, startMs: number, labels?: Labels): void {
    this.#gauges.set(`${name}_milliseconds`, new Map([
      [labelKey(labels), { labels: labels ?? {}, value: Math.max(0, Date.now() - startMs) }],
    ]));
  }

  snapshot(): Record<string, Sample[]> {
    const out: Record<string, Sample[]> = {};
    for (const [name, bucket] of this.#counters) out[name] = [...bucket.values()];
    for (const [name, bucket] of this.#gauges) out[name] = [...bucket.values()];
    return out;
  }

  render(): string {
    const lines: string[] = [];
    const emit = (name: string, type: "counter" | "gauge"): void => {
      const bucket = (type === "counter" ? this.#counters : this.#gauges).get(name);
      if (!bucket) return;
      lines.push(`# TYPE ${name} ${type}`);
      for (const sample of bucket.values()) {
        const labels = labelKey(sample.labels);
        lines.push(`${name}${labels ? `{${labels}}` : ""} ${sample.value}`);
      }
    };
    for (const name of [...this.#counters.keys()].sort()) emit(name, "counter");
    for (const name of [...this.#gauges.keys()].sort()) emit(name, "gauge");
    return `${lines.join("\n")}\n`;
  }
}

/** Prometheus text accepts double-quoted label values; keep them valid. */
export function prometheusLabel(value: string): string {
  return `"${escape(value)}"`;
}
