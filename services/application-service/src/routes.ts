import { randomUUID } from 'node:crypto';
import { Router, type Response } from 'express';
import {
  createAuthenticateMiddleware,
  requireRole,
  signPrincipalToken,
  type AuthenticatedRequest,
} from '@parikshahub/configuration';
import { getCorrelationId } from '@parikshahub/logging';
import {
  AuthenticationError,
  AuthorizationError,
  ConflictError,
  NotFoundError,
} from '@parikshahub/shared-types';
import { z } from 'zod';
import { type PrismaClient } from '../generated/prisma/index.js';
import {
  computeExamFeeInPaise,
  generateApplicationNumber,
  validateDistinctDistrictPreferences,
} from './application-domain.js';
import { hashPassword, verifyPassword } from './password.js';

const RegisterSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
  fullName: z.string().min(2).max(120),
  phone: z.string().min(10).max(20).optional(),
  dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  requiresGroundFloor: z.boolean().default(false),
  requiresScribe: z.boolean().default(false),
  feeWaiverEligible: z.boolean().default(false),
});

const LoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

const UpdatePhotoSchema = z.object({
  photoObjectKey: z.string().min(1),
  photoChecksum: z.string().min(16),
});

const SubmitApplicationSchema = z.object({
  examCycleId: z.string().uuid(),
  districtPreferences: z.array(z.string().min(1)).length(3),
});

function sendSuccess<T>(res: Response, data: T, statusCode = 200): void {
  res.status(statusCode).json({
    success: true,
    data,
    correlationId: getCorrelationId() ?? 'unknown',
  });
}

export function createApplicationRouter(
  prisma: PrismaClient,
  jwtConfig: { secret: string; issuer: string; expiresIn: string },
): Router {
  const router = Router();
  const authenticate = createAuthenticateMiddleware(jwtConfig.secret, jwtConfig.issuer);

  router.post('/auth/register', async (req, res, next) => {
    try {
      const input = RegisterSchema.parse(req.body);
      const existing = await prisma.user.findUnique({ where: { email: input.email.toLowerCase() } });
      if (existing) {
        throw new ConflictError('An account with this email already exists');
      }

      const passwordHash = await hashPassword(input.password);
      const created = await prisma.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: {
            email: input.email.toLowerCase(),
            passwordHash,
            role: 'CANDIDATE',
            fullName: input.fullName,
            phone: input.phone ?? null,
          },
        });
        const profile = await tx.candidateProfile.create({
          data: {
            userId: user.id,
            dateOfBirth: new Date(input.dateOfBirth),
            requiresGroundFloor: input.requiresGroundFloor,
            requiresScribe: input.requiresScribe,
            feeWaiverEligible: input.feeWaiverEligible,
          },
        });
        return { user, profile };
      });

      const token = signPrincipalToken(
        {
          userId: created.user.id,
          role: 'CANDIDATE',
          email: created.user.email,
          candidateId: created.profile.id,
        },
        jwtConfig.secret,
        { issuer: jwtConfig.issuer, expiresIn: jwtConfig.expiresIn },
      );

      sendSuccess(
        res,
        {
          token,
          user: {
            id: created.user.id,
            email: created.user.email,
            role: created.user.role,
            fullName: created.user.fullName,
            candidateId: created.profile.id,
          },
        },
        201,
      );
    } catch (err) {
      next(err);
    }
  });

  router.post('/auth/login', async (req, res, next) => {
    try {
      const input = LoginSchema.parse(req.body);
      const user = await prisma.user.findUnique({
        where: { email: input.email.toLowerCase() },
        include: { profile: true },
      });

      if (!user) {
        throw new AuthenticationError('Invalid email or password');
      }

      const valid = await verifyPassword(input.password, user.passwordHash);
      if (!valid) {
        throw new AuthenticationError('Invalid email or password');
      }

      const token = signPrincipalToken(
        {
          userId: user.id,
          role: user.role as Parameters<typeof signPrincipalToken>[0]['role'],
          email: user.email,
          ...(user.profile ? { candidateId: user.profile.id } : {}),
          ...(user.departmentId ? { departmentId: user.departmentId } : {}),
          ...(user.hubId ? { hubId: user.hubId } : {}),
        },
        jwtConfig.secret,
        { issuer: jwtConfig.issuer, expiresIn: jwtConfig.expiresIn },
      );

      sendSuccess(res, {
        token,
        user: {
          id: user.id,
          email: user.email,
          role: user.role,
          fullName: user.fullName,
          candidateId: user.profile?.id ?? null,
        },
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/auth/me', authenticate, async (req: AuthenticatedRequest, res, next) => {
    try {
      sendSuccess(res, { principal: req.principal });
    } catch (err) {
      next(err);
    }
  });

  router.get(
    '/candidates/me',
    authenticate,
    requireRole('CANDIDATE'),
    async (req: AuthenticatedRequest, res, next) => {
      try {
        const candidateId = req.principal?.candidateId;
        if (!candidateId) throw new AuthorizationError('Candidate profile required');
        const profile = await prisma.candidateProfile.findUnique({
          where: { id: candidateId },
          include: { user: { select: { id: true, email: true, fullName: true, phone: true } } },
        });
        if (!profile) throw new NotFoundError('CandidateProfile', candidateId);
        sendSuccess(res, profile);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get(
    '/candidates',
    authenticate,
    requireRole('BOARD_ADMIN', 'CONTROLLER_OF_EXAMS', 'CANDIDATE_HELPDESK', 'FINANCE'),
    async (_req, res, next) => {
      try {
        const items = await prisma.candidateProfile.findMany({
          include: {
            user: { select: { id: true, email: true, fullName: true, phone: true } },
            applications: { orderBy: { appliedAt: 'desc' }, take: 1 },
          },
          orderBy: { createdAt: 'desc' },
          take: 100,
        });
        sendSuccess(res, { items });
      } catch (err) {
        next(err);
      }
    },
  );

  router.put(
    '/candidates/photo',
    authenticate,
    requireRole('CANDIDATE'),
    async (req: AuthenticatedRequest, res, next) => {
      try {
        const input = UpdatePhotoSchema.parse(req.body);
        const candidateId = req.principal?.candidateId;
        if (!candidateId) {
          throw new AuthorizationError('Candidate profile required');
        }

        const correlationId = getCorrelationId() ?? randomUUID();
        const now = new Date();

        const updated = await prisma.$transaction(async (tx) => {
          const profile = await tx.candidateProfile.update({
            where: { id: candidateId },
            data: {
              photoObjectKey: input.photoObjectKey,
              photoChecksum: input.photoChecksum,
            },
          });

          const activeApplications = await tx.examApplication.findMany({
            where: { candidateId },
            select: { id: true },
          });

          for (const app of activeApplications) {
            await tx.outboxEvent.create({
              data: {
                eventId: randomUUID(),
                eventType: 'application.photo_updated',
                eventVersion: 1,
                routingKey: 'application.photo_updated',
                aggregateId: app.id,
                correlationId,
                payload: {
                  applicationId: app.id,
                  candidateId,
                  photoObjectKey: input.photoObjectKey,
                  updatedAt: now.toISOString(),
                },
                priority: 10,
                occurredAt: now,
              },
            });
          }

          return profile;
        });

        sendSuccess(res, {
          candidateId: updated.id,
          photoObjectKey: updated.photoObjectKey,
          photoChecksum: updated.photoChecksum,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  router.post(
    '/applications',
    authenticate,
    requireRole('CANDIDATE'),
    async (req: AuthenticatedRequest, res, next) => {
      try {
        const input = SubmitApplicationSchema.parse(req.body);
        const candidateId = req.principal?.candidateId;
        if (!candidateId) {
          throw new AuthorizationError('Candidate profile required');
        }

        const [pref1, pref2, pref3] = validateDistinctDistrictPreferences(input.districtPreferences);
        const profile = await prisma.candidateProfile.findUnique({ where: { id: candidateId } });
        if (!profile) {
          throw new NotFoundError('CandidateProfile', candidateId);
        }

        const existingApp = await prisma.examApplication.findUnique({
          where: {
            candidateId_examCycleId: {
              candidateId,
              examCycleId: input.examCycleId,
            },
          },
        });
        if (existingApp) {
          throw new ConflictError('Candidate has already submitted an application for this exam cycle');
        }

        const feeAmountInPaise = computeExamFeeInPaise(profile.feeWaiverEligible);
        const paymentStatus = profile.feeWaiverEligible ? 'WAIVED' : 'PENDING';
        const status = profile.feeWaiverEligible ? 'CONFIRMED' : 'SUBMITTED';
        const appliedAt = new Date();
        const correlationId = getCorrelationId() ?? randomUUID();

        const application = await prisma.$transaction(async (tx) => {
          const count = await tx.examApplication.count();
          const created = await tx.examApplication.create({
            data: {
              candidateId,
              examCycleId: input.examCycleId,
              applicationNumber: generateApplicationNumber(count + 1),
              districtPref1: pref1,
              districtPref2: pref2,
              districtPref3: pref3,
              feeAmountInPaise,
              paymentStatus,
              status,
              appliedAt,
            },
          });

          await tx.outboxEvent.create({
            data: {
              eventId: randomUUID(),
              eventType: 'application.submitted',
              eventVersion: 1,
              routingKey: 'application.submitted',
              aggregateId: created.id,
              correlationId,
              payload: {
                applicationId: created.id,
                candidateId,
                examCycleId: input.examCycleId,
                feeWaiverEligible: profile.feeWaiverEligible,
                feeAmountInPaise,
                districtPreferences: [pref1, pref2, pref3],
                requiresGroundFloor: profile.requiresGroundFloor,
                requiresScribe: profile.requiresScribe,
                appliedAt: appliedAt.toISOString(),
              },
              occurredAt: appliedAt,
            },
          });

          return created;
        });

        sendSuccess(res, application, 201);
      } catch (err) {
        next(err);
      }
    },
  );

  router.get('/applications', authenticate, async (req: AuthenticatedRequest, res, next) => {
    try {
      const principal = req.principal!;
      const page = Math.max(1, Number(req.query['page'] ?? 1));
      const pageSize = Math.min(100, Math.max(1, Number(req.query['pageSize'] ?? 20)));

      const where =
        principal.role === 'CANDIDATE'
          ? { candidateId: principal.candidateId ?? '__none__' }
          : {};

      const [items, total] = await Promise.all([
        prisma.examApplication.findMany({
          where,
          orderBy: { appliedAt: 'desc' },
          skip: (page - 1) * pageSize,
          take: pageSize,
        }),
        prisma.examApplication.count({ where }),
      ]);

      sendSuccess(res, {
        items,
        total,
        page,
        pageSize,
        totalPages: Math.ceil(total / pageSize),
      });
    } catch (err) {
      next(err);
    }
  });

  router.get('/applications/:id', authenticate, async (req: AuthenticatedRequest, res, next) => {
    try {
      const id = String(req.params['id']);
      const application = await prisma.examApplication.findUnique({ where: { id } });
      if (!application) {
        throw new NotFoundError('ExamApplication', id);
      }

      if (req.principal?.role === 'CANDIDATE' && application.candidateId !== req.principal.candidateId) {
        throw new AuthorizationError('Cannot access another candidate application');
      }

      sendSuccess(res, application);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
