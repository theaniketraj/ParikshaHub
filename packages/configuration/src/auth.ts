import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import {
  AuthenticationError,
  AuthorizationError,
  USER_ROLES,
  type AuthenticatedPrincipal,
  type UserRole,
} from '@parikshahub/shared-types';
import { z } from 'zod';

const JwtPayloadSchema = z.object({
  sub: z.string().min(1),
  role: z.enum(USER_ROLES),
  email: z.string().email(),
  candidateId: z.string().optional(),
  departmentId: z.string().optional(),
  hubId: z.string().optional(),
});

export interface AuthenticatedRequest extends Request {
  principal?: AuthenticatedPrincipal;
}

export function signPrincipalToken(
  principal: AuthenticatedPrincipal,
  secret: string,
  options: { issuer?: string; expiresIn?: string } = {},
): string {
  const expiresIn = options.expiresIn ?? '8h';
  const signOptions: jwt.SignOptions = {
    subject: principal.userId,
    issuer: options.issuer ?? 'parikshahub-application-service',
    expiresIn: expiresIn as NonNullable<jwt.SignOptions['expiresIn']>,
  };

  return jwt.sign(
    {
      role: principal.role,
      email: principal.email,
      ...(principal.candidateId ? { candidateId: principal.candidateId } : {}),
      ...(principal.departmentId ? { departmentId: principal.departmentId } : {}),
      ...(principal.hubId ? { hubId: principal.hubId } : {}),
    },
    secret,
    signOptions,
  );
}

export function verifyPrincipalToken(token: string, secret: string, issuer = 'parikshahub-application-service'): AuthenticatedPrincipal {
  try {
    const decoded = jwt.verify(token, secret, { issuer });
    const parsed = JwtPayloadSchema.parse(decoded);
    return {
      userId: parsed.sub,
      role: parsed.role,
      email: parsed.email,
      ...(parsed.candidateId ? { candidateId: parsed.candidateId } : {}),
      ...(parsed.departmentId ? { departmentId: parsed.departmentId } : {}),
      ...(parsed.hubId ? { hubId: parsed.hubId } : {}),
    };
  } catch {
    throw new AuthenticationError('Invalid or expired authentication token');
  }
}

export function createAuthenticateMiddleware(jwtSecret: string, issuer?: string) {
  return (req: AuthenticatedRequest, _res: Response, next: NextFunction): void => {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      next(new AuthenticationError('Missing Bearer authorization header'));
      return;
    }
    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) {
      next(new AuthenticationError('Empty Bearer token'));
      return;
    }
    try {
      req.principal = verifyPrincipalToken(token, jwtSecret, issuer);
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function requireRole(...allowedRoles: UserRole[]) {
  const allowed = new Set<UserRole>(allowedRoles);
  return (req: AuthenticatedRequest, _res: Response, next: NextFunction): void => {
    if (!req.principal) {
      next(new AuthenticationError());
      return;
    }
    if (!allowed.has(req.principal.role)) {
      next(new AuthorizationError(`Role '${req.principal.role}' is not permitted for this operation`));
      return;
    }
    next();
  };
}
