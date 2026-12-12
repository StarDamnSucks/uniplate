export const DEFAULT_E2E_DATABASE_URL: string;
export const DEFAULT_E2E_REDIS_URL: string;

export function resolveE2eDatabaseUrl(
  env?: Record<string, string | undefined>,
): string;

export function resolveE2eRedisUrl(
  env?: Record<string, string | undefined>,
): string;

export function assertTestDatabaseUrl(
  url: string,
  env?: Record<string, string | undefined>,
): { databaseUrl: string; databaseName: string };

export function assertTestRedisUrl(
  url: string,
  env?: Record<string, string | undefined>,
): string;

export function maskUrl(value?: string): string;
