import { execFileSync } from "node:child_process";
const out = execFileSync("node", ["src/index.js", "--version"], { encoding: "utf8" });
if (!out.includes("0.1.0-proto")) process.exit(1);
