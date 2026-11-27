import { registerAs } from '@nestjs/config';
import { validateEnv } from './env.schema';

export const appConfig = registerAs('app', () => {
  const env = validateEnv(process.env);
  return {
    nodeEnv: env.NODE_ENV,
    isProduction: env.NODE_ENV === 'production',
    isTest: env.NODE_ENV === 'test',
    port: env.PORT,
    logLevel: env.LOG_LEVEL,
    trustProxy: env.TRUST_PROXY,
    throttlePublicLimit: env.THROTTLE_PUBLIC_LIMIT,
    corsOrigins: env.CORS_ORIGINS,
    swaggerEnabled: env.SWAGGER_ENABLED ?? env.NODE_ENV !== 'production',
    webUrl: env.APP_WEB_URL,
    databaseUrl: env.DATABASE_URL,
    dbConnectTimeoutMs: env.DB_CONNECT_TIMEOUT_MS,
    redisUrl: env.REDIS_URL,
  };
});

export type AppConfig = ReturnType<typeof appConfig>;
