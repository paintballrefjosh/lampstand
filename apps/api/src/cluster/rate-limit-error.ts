/**
 * What @fastify/rate-limit throws when a limit is reached. NestJS 12 turns a thrown error into its status only when
 * it looks like an "http-errors" one (`status`, `statusCode` and `expose`); the plugin's own error has just
 * `statusCode`, and came out as a 500.
 */
export function rateLimitError(_req: unknown, context: { statusCode: number; after: string }): Error {
  return Object.assign(new Error(`Rate limit exceeded, retry in ${context.after}`), {
    statusCode: context.statusCode,
    status: context.statusCode,
    expose: true,
  });
}
