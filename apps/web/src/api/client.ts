export type ServiceKey = 'app' | 'pay' | 'ops' | 'assess' | 'results' | 'integ' | 'gw' | 'sms' | 'wa' | 'hub' | 'dept';

export interface UserSession {
  token: string;
  user: {
    id: string;
    email: string;
    role: string;
    fullName: string;
    candidateId: string | null;
  };
}

export class ApiClientError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly status: number,
  ) {
    super(message);
  }
}

export async function apiRequest<T>(
  service: ServiceKey,
  path: string,
  options: { method?: string; body?: unknown; token?: string; signal?: AbortSignal } = {},
): Promise<T> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
  };
  if (options.token) {
    headers['authorization'] = `Bearer ${options.token}`;
  }

  const res = await fetch(`/svc/${service}${path}`, {
    method: options.method ?? 'GET',
    headers,
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  });

  const rawText = await res.text();
  let json: {
    success?: boolean;
    data?: T;
    error?: { code: string; message: string };
  } = {};

  if (rawText.trim().length > 0) {
    try {
      json = JSON.parse(rawText) as typeof json;
    } catch {
      throw new ApiClientError(
        'INVALID_RESPONSE',
        `Backend returned non-JSON response (${res.status})`,
        res.status,
      );
    }
  } else if (!res.ok) {
    throw new ApiClientError(
      'SERVICE_UNAVAILABLE',
      `Backend service '${service}' is unreachable (HTTP ${res.status}). Start the services with 'pnpm dev' or 'docker compose up --build'.`,
      res.status,
    );
  }

  if (!res.ok || !json.success) {
    throw new ApiClientError(
      json.error?.code ?? 'HTTP_ERROR',
      json.error?.message ?? `Request failed with status ${res.status}`,
      res.status,
    );
  }

  return json.data as T;
}

export async function rawApiRequest<T>(
  service: ServiceKey,
  path: string,
  options: { method?: string; body?: unknown; token?: string; signal?: AbortSignal } = {},
): Promise<T> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
  };
  if (options.token) {
    headers['authorization'] = `Bearer ${options.token}`;
  }

  const res = await fetch(`/svc/${service}${path}`, {
    method: options.method ?? 'GET',
    headers,
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    ...(options.signal ? { signal: options.signal } : {}),
  });

  const rawText = await res.text();
  if (!res.ok) {
    throw new ApiClientError('SIMULATOR_ERROR', rawText || `HTTP ${res.status}`, res.status);
  }
  return (rawText ? JSON.parse(rawText) : {}) as T;
}
