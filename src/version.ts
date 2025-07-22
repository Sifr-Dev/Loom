/**
 * One source of truth for the version string. `package.json` is the release
 * artifact; this constant is what `loom --version` prints. A test keeps them
 * equal so a release cannot ship a lying binary.
 */
export const VERSION = "0.2.0";
export const USER_AGENT = `loom-sync/${VERSION} (+https://github.com/Sifr-Dev/Loom)`;
