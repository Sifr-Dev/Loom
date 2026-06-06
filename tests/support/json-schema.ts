/**
 * A small JSON Schema (2020-12 subset) validator used by the tests.
 *
 * It supports exactly the keywords `schema/site@1.json` uses: `$ref` into
 * `$defs`, `type`, `const`, `required`, `properties`, `additionalProperties:
 * false`, `items`, `oneOf`, `pattern`, `maxLength`, and `minimum`. Keeping it in
 * the test suite means the published schema is checked against the emitted
 * record on every run without adding a runtime dependency.
 */

export type ValidationIssue = { path: string; message: string };

type Schema = Record<string, unknown>;

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function resolveRef(root: Schema, ref: string): Schema {
  if (!ref.startsWith("#/")) throw new Error(`unsupported $ref: ${ref}`);
  let node: unknown = root;
  for (const raw of ref.slice(2).split("/")) {
    const key = decodeURIComponent(raw).replace(/~1/g, "/").replace(/~0/g, "~");
    if (!isObject(node) || !(key in node)) throw new Error(`unresolvable $ref: ${ref}`);
    node = node[key];
  }
  if (!isObject(node)) throw new Error(`$ref does not point at a schema: ${ref}`);
  return node;
}

function matchesType(value: unknown, type: string): boolean {
  switch (type) {
    case "object":
      return isObject(value);
    case "array":
      return Array.isArray(value);
    case "string":
      return typeof value === "string";
    case "boolean":
      return typeof value === "boolean";
    case "null":
      return value === null;
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    default:
      throw new Error(`unsupported type: ${type}`);
  }
}

function check(value: unknown, schema: Schema, path: string, root: Schema, issues: ValidationIssue[]): void {
  if (typeof schema["$ref"] === "string") {
    check(value, resolveRef(root, schema["$ref"]), path, root, issues);
    return;
  }

  if (schema["oneOf"] !== undefined) {
    const branches = schema["oneOf"] as Schema[];
    const passes = branches.filter((branch) => {
      const nested: ValidationIssue[] = [];
      check(value, branch, path, root, nested);
      return nested.length === 0;
    }).length;
    if (passes !== 1) issues.push({ path, message: `matched ${passes} of ${branches.length} oneOf branches` });
    return;
  }

  if (schema["const"] !== undefined && value !== schema["const"]) {
    issues.push({ path, message: `expected const ${JSON.stringify(schema["const"])}` });
  }

  if (schema["type"] !== undefined) {
    const types = Array.isArray(schema["type"]) ? (schema["type"] as string[]) : [schema["type"] as string];
    if (!types.some((type) => matchesType(value, type))) {
      issues.push({ path, message: `expected ${types.join(" | ")}, got ${describe(value)}` });
      return;
    }
  }

  if (typeof value === "string") {
    if (typeof schema["pattern"] === "string" && !new RegExp(schema["pattern"]).test(value)) {
      issues.push({ path, message: `does not match ${String(schema["pattern"])}` });
    }
    if (typeof schema["maxLength"] === "number" && value.length > schema["maxLength"]) {
      issues.push({ path, message: `longer than ${schema["maxLength"]} characters` });
    }
  }

  if (typeof value === "number" && typeof schema["minimum"] === "number" && value < schema["minimum"]) {
    issues.push({ path, message: `less than minimum ${schema["minimum"]}` });
  }

  if (Array.isArray(value)) {
    const items = schema["items"];
    if (isObject(items)) {
      value.forEach((entry, index) => check(entry, items, `${path}[${index}]`, root, issues));
    }
    return;
  }

  if (isObject(value)) {
    const properties = isObject(schema["properties"]) ? schema["properties"] : {};
    for (const key of (schema["required"] as string[] | undefined) ?? []) {
      if (!(key in value)) issues.push({ path, message: `missing required property ${key}` });
    }
    for (const [key, entry] of Object.entries(value)) {
      const property = properties[key];
      if (isObject(property)) {
        check(entry, property, `${path}.${key}`, root, issues);
      } else if (schema["additionalProperties"] === false) {
        issues.push({ path, message: `unexpected property ${key}` });
      }
    }
  }
}

function describe(value: unknown): string {
  if (value === null) return "null";
  if (Array.isArray(value)) return "array";
  return typeof value;
}

/** Return every violation of `schema` by `value`, or an empty array. */
export function validate(value: unknown, schema: Schema): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  check(value, schema, "$", schema, issues);
  return issues;
}
