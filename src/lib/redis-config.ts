/** Select one credential pair, never a URL from one integration and a token from another. */
export function redisRestCredentials(env: Record<string, string | undefined> = process.env) {
  if (env.UPSTASH_REDIS_REST_URL !== undefined || env.UPSTASH_REDIS_REST_TOKEN !== undefined) {
    return { address: env.UPSTASH_REDIS_REST_URL, token: env.UPSTASH_REDIS_REST_TOKEN?.trim() };
  }
  return { address: env.KV_REST_API_URL, token: env.KV_REST_API_TOKEN?.trim() };
}
