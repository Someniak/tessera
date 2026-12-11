#!/usr/bin/env node
/**
 * Fails the build if the shipped bundle could load anything over the network.
 *
 * This is the static half of the offline guarantee: the runtime half is
 * scripts/verify-offline.sh, which runs the real browser suite inside a
 * network namespace with no route out.
 *
 * Run after `npm run build` (or via `npm run check:bundle`).
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const HTML = path.join(DIST, 'index.html');

const EXPECTED_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; " +
  "img-src data: blob:; font-src data:; worker-src blob:; connect-src 'none'; " +
  "form-action 'none'; object-src 'none'; base-uri 'none'";

const failures = [];
const fail = (message) => failures.push(message);

if (!fs.existsSync(HTML)) {
  console.error('dist/index.html is missing; run `npm run build` first.');
  process.exit(1);
}

const html = fs.readFileSync(HTML, 'utf8');

/** A reference that cannot leave the artifact: fragment, data:, blob: or relative. */
function isLocalReference(value) {
  const ref = value.trim();
  if (ref === '') return true;
  if (ref.startsWith('#')) return true;
  if (/^(?:data|blob):/i.test(ref)) return true;
  // Protocol-relative //host and root-absolute /path both escape a file:// page.
  if (ref.startsWith('/')) return false;
  // Any other scheme (http:, https:, ws:, wss:, ftp:, file: …) is off-artifact.
  if (/^[a-z][a-z0-9+.-]*:/i.test(ref)) return false;
  return true; // ./asset, ../asset, bare-asset
}

// Check src/href on real markup only: strip script and style *contents* so
// bundled strings such as license URLs are not mistaken for attributes.
const markup = html
  .replace(/(<script\b[^>]*>)[\s\S]*?(<\/script>)/gi, '$1$2')
  .replace(/(<style\b[^>]*>)[\s\S]*?(<\/style>)/gi, '$1$2');

for (const [, name, doubleQuoted, singleQuoted] of markup.matchAll(
  /\b(src|href|action|formaction|poster)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi,
)) {
  const value = doubleQuoted ?? singleQuoted ?? '';
  if (!isLocalReference(value)) {
    fail(`off-origin ${name}="${value}"`);
  }
}

// Inline CSS may only point at data:, blob:, fragments or relative files.
const styleText = [...html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)]
  .map((match) => match[1])
  .join('\n');
const styleAttributes = [...markup.matchAll(/\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')/gi)]
  .map((match) => match[1] ?? match[2] ?? '')
  .join('\n');
const css = `${styleText}\n${styleAttributes}`;
for (const [, , value] of css.matchAll(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi)) {
  if (!isLocalReference(value)) fail(`off-origin css url(${value})`);
}
for (const [, value] of css.matchAll(/@import\s+(?:url\(\s*)?['"]?([^'");\s]+)/gi)) {
  if (!isLocalReference(value)) fail(`off-origin css @import ${value}`);
}

// Network-capable globals must not survive bundling. The modulepreload
// polyfill is disabled in vite.config.ts so `fetch(` stays at zero.
const scripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)]
  .map((match) => match[1])
  .join('\n');

const banned = [
  { pattern: /\bfetch\s*\(/, label: 'fetch(' },
  { pattern: /\bXMLHttpRequest\b/, label: 'XMLHttpRequest' },
  { pattern: /\bWebSocket\b/, label: 'WebSocket' },
  { pattern: /\bEventSource\b/, label: 'EventSource' },
  { pattern: /\bsendBeacon\b/, label: 'sendBeacon' },
  { pattern: /\bnavigator\s*\.\s*serviceWorker\b/, label: 'navigator.serviceWorker' },
  { pattern: /\bimportScripts\s*\(/, label: 'importScripts(' },
];
for (const { pattern, label } of banned) {
  if (pattern.test(scripts)) fail(`network API present in bundle: ${label}`);
}

// The exact policy must survive into the artifact (minifiers may touch
// whitespace, so compare on normalised text).
const cspMeta = [...markup.matchAll(/<meta\b[^>]*>/gi)]
  .map((match) => match[0])
  .find((tag) => /http-equiv\s*=\s*["']Content-Security-Policy["']/i.test(tag));
if (!cspMeta) {
  fail('missing Content-Security-Policy meta tag');
} else {
  const contentMatch = cspMeta.match(/content\s*=\s*(?:"([^"]*)"|'([^']*)')/i);
  const content = contentMatch?.[1] ?? contentMatch?.[2] ?? '';
  const normalise = (value) => value.replace(/\s+/g, ' ').trim();
  if (normalise(content) !== normalise(EXPECTED_CSP)) {
    fail(`unexpected CSP: ${content}`);
  }
}

// Keep the artifact a single file so `file://` keeps working.
if (fs.existsSync(path.join(DIST, 'assets'))) {
  fail('dist/assets exists; the bundle is not self-contained');
}
const extra = fs.readdirSync(DIST).filter((name) => name !== 'index.html');
if (extra.length > 0) {
  fail(`unexpected files in dist: ${extra.join(', ')}`);
}

if (failures.length > 0) {
  console.error('Bundle violates the no-network guarantee:');
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}

console.log(
  `PASS no network access in dist/index.html ` +
    `(${(fs.statSync(HTML).size / 1024).toFixed(0)} KB, CSP exact, no fetch/WebSocket/XHR)`,
);
