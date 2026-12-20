import { describe, expect, it } from 'vitest';
import { signPrincipalToken, verifyPrincipalToken } from './auth.js';

describe('JWT principal tokens', () => {
  const secret = 'test-secret-with-at-least-16-chars';

  it('signs and verifies a candidate principal', () => {
    const token = signPrincipalToken(
      {
        userId: 'user-1',
        role: 'CANDIDATE',
        email: 'candidate@example.test',
        candidateId: 'cand-1',
      },
      secret,
    );

    const decoded = verifyPrincipalToken(token, secret);
    expect(decoded.userId).toBe('user-1');
    expect(decoded.role).toBe('CANDIDATE');
    expect(decoded.candidateId).toBe('cand-1');
  });

  it('rejects tokens signed with a different secret', () => {
    const token = signPrincipalToken(
      { userId: 'user-1', role: 'FINANCE', email: 'finance@example.test' },
      secret,
    );

    expect(() => verifyPrincipalToken(token, 'wrong-secret-0000000')).toThrow();
  });
});
