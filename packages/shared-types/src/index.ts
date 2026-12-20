export const USER_ROLES = [
  'CANDIDATE',
  'BOARD_ADMIN',
  'CONTROLLER_OF_EXAMS',
  'FINANCE',
  'SUBJECT_EXPERT',
  'SCAN_HUB_OPERATOR',
  'IT_OPERATOR',
  'RECRUITING_DEPARTMENT',
  'CANDIDATE_HELPDESK',
] as const;

export type UserRole = (typeof USER_ROLES)[number];

export interface AuthenticatedPrincipal {
  userId: string;
  role: UserRole;
  email: string;
  candidateId?: string;
  departmentId?: string;
  hubId?: string;
}

export interface Clock {
  now(): Date;
}

export class SystemClock implements Clock {
  now(): Date {
    return new Date();
  }
}

export class ControllableClock implements Clock {
  private currentEpochMs: number;

  constructor(initialDate: Date = new Date()) {
    this.currentEpochMs = initialDate.getTime();
  }

  now(): Date {
    return new Date(this.currentEpochMs);
  }

  setNow(date: Date): void {
    this.currentEpochMs = date.getTime();
  }

  advanceByMs(ms: number): void {
    this.currentEpochMs += ms;
  }
}

export type ErrorCode =
  | 'VALIDATION_ERROR'
  | 'AUTHENTICATION_ERROR'
  | 'AUTHORIZATION_ERROR'
  | 'BUSINESS_RULE_VIOLATION'
  | 'CONCURRENCY_CONFLICT'
  | 'NOT_FOUND'
  | 'INFRASTRUCTURE_FAILURE'
  | 'EXTERNAL_PROVIDER_FAILURE'
  | 'INTERNAL_ERROR';

export class AppError extends Error {
  public readonly code: ErrorCode;
  public readonly statusCode: number;
  public readonly details?: Record<string, unknown>;
  public readonly isOperational: boolean;

  constructor(params: {
    message: string;
    code: ErrorCode;
    statusCode: number;
    details?: Record<string, unknown>;
    isOperational?: boolean;
  }) {
    super(params.message);
    this.name = new.target.name;
    this.code = params.code;
    this.statusCode = params.statusCode;
    if (params.details !== undefined) {
      this.details = params.details;
    }
    this.isOperational = params.isOperational ?? true;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export class ValidationError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) {
    super({
      message,
      code: 'VALIDATION_ERROR',
      statusCode: 400,
      ...(details !== undefined ? { details } : {}),
    });
  }
}

export class AuthenticationError extends AppError {
  constructor(message = 'Authentication required') {
    super({ message, code: 'AUTHENTICATION_ERROR', statusCode: 401 });
  }
}

export class AuthorizationError extends AppError {
  constructor(message = 'Insufficient permissions for this action') {
    super({ message, code: 'AUTHORIZATION_ERROR', statusCode: 403 });
  }
}

export class NotFoundError extends AppError {
  constructor(resource: string, identifier?: string) {
    super({
      message: identifier ? `${resource} '${identifier}' was not found` : `${resource} was not found`,
      code: 'NOT_FOUND',
      statusCode: 404,
    });
  }
}

export class BusinessRuleError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) {
    super({
      message,
      code: 'BUSINESS_RULE_VIOLATION',
      statusCode: 422,
      ...(details !== undefined ? { details } : {}),
    });
  }
}

export class ConflictError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) {
    super({
      message,
      code: 'CONCURRENCY_CONFLICT',
      statusCode: 409,
      ...(details !== undefined ? { details } : {}),
    });
  }
}

export class InfrastructureError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) {
    super({
      message,
      code: 'INFRASTRUCTURE_FAILURE',
      statusCode: 503,
      ...(details !== undefined ? { details } : {}),
    });
  }
}

export class ExternalProviderError extends AppError {
  constructor(message: string, details?: Record<string, unknown>) {
    super({
      message,
      code: 'EXTERNAL_PROVIDER_FAILURE',
      statusCode: 502,
      ...(details !== undefined ? { details } : {}),
    });
  }
}

export interface ApiSuccessResponse<T> {
  success: true;
  data: T;
  correlationId: string;
}

export interface ApiErrorResponse {
  success: false;
  error: {
    code: ErrorCode;
    message: string;
    details?: Record<string, unknown>;
  };
  correlationId: string;
}

export interface PaginatedResult<T> {
  items: T[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}
