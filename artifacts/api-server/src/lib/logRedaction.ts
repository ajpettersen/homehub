/** Never logged, even if a log line includes the request (lib/logger.ts; test/agent-auth.test.ts). */
export const LOG_REDACT_PATHS = [
  "req.headers.authorization",
  "req.headers.cookie",
  "req.body",
  "req.params.token",
  "res.headers['set-cookie']",
];
