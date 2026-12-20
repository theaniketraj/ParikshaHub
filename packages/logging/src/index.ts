import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import pino, { type Logger as PinoLogger } from 'pino';

export type Logger = PinoLogger;

interface LogContext {
  correlationId: string;
}

const correlationStorage = new AsyncLocalStorage<LogContext>();

export function getCorrelationId(): string | undefined {
  return correlationStorage.getStore()?.correlationId;
}

export function runWithCorrelationId<T>(correlationId: string, fn: () => T): T {
  return correlationStorage.run({ correlationId }, fn);
}

export function generateCorrelationId(): string {
  return randomUUID();
}

const REDACTED_PATHS = [
  'password',
  'passwordHash',
  'token',
  'accessToken',
  'refreshToken',
  'authorization',
  'headers.authorization',
  '*.password',
  '*.passwordHash',
  '*.token',
  '*.aadhaarNumber',
  '*.phone',
  '*.email',
  '*.dateOfBirth',
];

export function createLogger(serviceName: string, level = process.env['LOG_LEVEL'] ?? 'info'): Logger {
  return pino({
    name: serviceName,
    level,
    redact: {
      paths: REDACTED_PATHS,
      censor: '[REDACTED]',
    },
    mixin() {
      const correlationId = getCorrelationId();
      return correlationId ? { correlationId } : {};
    },
    timestamp: pino.stdTimeFunctions.isoTime,
    formatters: {
      level(label) {
        return { level: label };
      },
    },
  });
}
