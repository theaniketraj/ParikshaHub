import { z } from 'zod';

export const BaseServiceEnvSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
  DATABASE_URL: z.string().min(1),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  RABBITMQ_URL: z.string().default('amqp://parikshahub:parikshahub@localhost:5672'),
  JWT_SECRET: z.string().min(16).default('parikshahub-dev-jwt-secret-change-in-prod'),
  JWT_ISSUER: z.string().default('parikshahub-application-service'),
  JWT_EXPIRES_IN: z.string().default('8h'),
});

export type BaseServiceEnv = z.infer<typeof BaseServiceEnvSchema>;

export function loadEnv<T extends z.ZodRawShape>(extraShape?: T): BaseServiceEnv & z.infer<z.ZodObject<T>> {
  const schema = extraShape ? BaseServiceEnvSchema.extend(extraShape) : BaseServiceEnvSchema;
  const result = schema.safeParse(process.env);
  if (!result.success) {
    const formatted = result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment configuration: ${formatted}`);
  }
  return result.data as BaseServiceEnv & z.infer<z.ZodObject<T>>;
}
