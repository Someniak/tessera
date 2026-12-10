// Pin the test timezone so date formatting is deterministic on every machine,
// not just UTC CI runners. Must run before any test imports Date helpers.
declare const process: { env: Record<string, string | undefined> };
process.env.TZ = 'UTC';
