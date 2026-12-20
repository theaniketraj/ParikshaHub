import { Router, type NextFunction, type Request, type Response } from 'express';
import {
  generateCorrelationId,
  getCorrelationId,
  runWithCorrelationId,
  type Logger,
} from '@parikshahub/logging';
import { AppError, type ApiErrorResponse } from '@parikshahub/shared-types';
import { ZodError } from 'zod';

export function correlationIdMiddleware(req: Request, res: Response, next: NextFunction): void {
  const headerVal = req.headers['x-correlation-id'];
  const correlationId =
    typeof headerVal === 'string' && headerVal.trim().length > 0 ? headerVal.trim() : generateCorrelationId();

  res.setHeader('x-correlation-id', correlationId);
  runWithCorrelationId(correlationId, () => next());
}

export function createErrorHandlerMiddleware(logger: Logger) {
  return (err: unknown, req: Request, res: Response, _next: NextFunction): void => {
    const correlationId = getCorrelationId() ?? 'unknown';

    if (err instanceof AppError) {
      if (err.statusCode >= 500) {
        logger.error({ err, path: req.path, method: req.method }, err.message);
      } else {
        logger.warn({ code: err.code, path: req.path, method: req.method }, err.message);
      }

      const body: ApiErrorResponse = {
        success: false,
        error: {
          code: err.code,
          message: err.message,
          ...(err.details ? { details: err.details } : {}),
        },
        correlationId,
      };
      res.status(err.statusCode).json(body);
      return;
    }

    if (err instanceof ZodError) {
      const body: ApiErrorResponse = {
        success: false,
        error: {
          code: 'VALIDATION_ERROR',
          message: 'Request validation failed',
          details: {
            issues: err.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
          },
        },
        correlationId,
      };
      res.status(400).json(body);
      return;
    }

    logger.error({ err, path: req.path, method: req.method }, 'Unhandled internal error');
    const body: ApiErrorResponse = {
      success: false,
      error: {
        code: 'INTERNAL_ERROR',
        message: 'An unexpected internal error occurred',
      },
      correlationId,
    };
    res.status(500).json(body);
  };
}

export interface ReadinessCheck {
  name: string;
  check: () => Promise<boolean>;
}

export function createHealthRouter(serviceName: string, checks: ReadinessCheck[] = []): Router {
  const router = Router();

  router.get('/health/live', (_req, res) => {
    res.status(200).json({
      status: 'ok',
      service: serviceName,
      timestamp: new Date().toISOString(),
    });
  });

  router.get('/health/ready', async (_req, res) => {
    const results: Record<string, 'up' | 'down'> = {};
    let allUp = true;

    for (const item of checks) {
      try {
        const ok = await item.check();
        results[item.name] = ok ? 'up' : 'down';
        if (!ok) allUp = false;
      } catch {
        results[item.name] = 'down';
        allUp = false;
      }
    }

    res.status(allUp ? 200 : 503).json({
      status: allUp ? 'ready' : 'degraded',
      service: serviceName,
      checks: results,
      timestamp: new Date().toISOString(),
    });
  });

  return router;
}
