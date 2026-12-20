import { useState, type FormEvent } from 'react';
import { ShieldCheck } from 'lucide-react';
import { apiRequest, type UserSession } from '../api/client';
import { PrimaryButton } from '../components/ui';

const DEMO_USERS = [
  { label: 'Candidate', email: 'candidate@parikshahub.local' },
  { label: 'Board Admin', email: 'admin@parikshahub.local' },
  { label: 'Controller of Exams', email: 'controller@parikshahub.local' },
  { label: 'Finance Officer', email: 'finance@parikshahub.local' },
  { label: 'Subject Expert', email: 'expert@parikshahub.local' },
  { label: 'Scan Hub Operator', email: 'scanhub@parikshahub.local' },
  { label: 'IT Operator', email: 'itops@parikshahub.local' },
  { label: 'Recruiting Department', email: 'department@parikshahub.local' },
  { label: 'Candidate Helpdesk', email: 'helpdesk@parikshahub.local' },
];

export function AuthView({ onAuthenticated }: { onAuthenticated: (session: UserSession) => void }) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('controller@parikshahub.local');
  const [password, setPassword] = useState('DemoPassword!2026');
  const [fullName, setFullName] = useState('');
  const [phone, setPhone] = useState('');
  const [dateOfBirth, setDateOfBirth] = useState('1999-05-14');
  const [requiresGroundFloor, setRequiresGroundFloor] = useState(false);
  const [requiresScribe, setRequiresScribe] = useState(false);
  const [feeWaiverEligible, setFeeWaiverEligible] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      if (mode === 'login') {
        const session = await apiRequest<UserSession>('app', '/api/v1/auth/login', {
          method: 'POST',
          body: { email, password },
        });
        onAuthenticated(session);
      } else {
        const session = await apiRequest<UserSession>('app', '/api/v1/auth/register', {
          method: 'POST',
          body: {
            email,
            password,
            fullName,
            ...(phone.trim() ? { phone: phone.trim() } : {}),
            dateOfBirth,
            requiresGroundFloor,
            requiresScribe,
            feeWaiverEligible,
          },
        });
        onAuthenticated(session);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div
      style={{
        minHeight: '100vh',
        display: 'grid',
        placeItems: 'center',
        padding: '24px',
        background: 'var(--ph-bg)',
      }}
    >
      <div
        style={{
          width: '100%',
          maxWidth: '480px',
          background: 'var(--ph-surface)',
          border: '1px solid var(--ph-border)',
          borderRadius: 'var(--ph-radius)',
          padding: '28px',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '10px', marginBottom: '6px' }}>
          <ShieldCheck size={22} color="#132a4a" />
          <h1 style={{ margin: 0, fontSize: '18px', fontWeight: 700 }}>ParikshaHub</h1>
        </div>
        <p style={{ margin: '0 0 16px', color: 'var(--ph-text-muted)', fontSize: '13px' }}>
          State Recruitment &amp; Examination Operations Portal
        </p>

        <div style={{ display: 'flex', gap: '8px', marginBottom: '18px', borderBottom: '1px solid var(--ph-border)', paddingBottom: '10px' }}>
          <button
            type="button"
            onClick={() => { setMode('login'); setError(null); }}
            style={{
              padding: '6px 12px',
              borderRadius: 'var(--ph-radius)',
              border: '1px solid var(--ph-border)',
              background: mode === 'login' ? 'var(--ph-primary)' : 'var(--ph-surface)',
              color: mode === 'login' ? '#ffffff' : 'var(--ph-text)',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Sign In
          </button>
          <button
            type="button"
            onClick={() => {
              setMode('register');
              setEmail('');
              setPassword('');
              setError(null);
            }}
            style={{
              padding: '6px 12px',
              borderRadius: 'var(--ph-radius)',
              border: '1px solid var(--ph-border)',
              background: mode === 'register' ? 'var(--ph-primary)' : 'var(--ph-surface)',
              color: mode === 'register' ? '#ffffff' : 'var(--ph-text)',
              fontWeight: 600,
              cursor: 'pointer',
            }}
          >
            Candidate Registration
          </button>
        </div>

        <form onSubmit={handleSubmit}>
          {mode === 'register' ? (
            <>
              <label style={{ display: 'block', marginBottom: '10px' }}>
                <span style={{ display: 'block', fontSize: '12.5px', fontWeight: 600, marginBottom: '4px' }}>Full Name *</span>
                <input
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="e.g. Priya Deshmukh"
                  style={{ width: '100%', padding: '8px 10px', border: '1px solid var(--ph-border)', borderRadius: 'var(--ph-radius)' }}
                />
              </label>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px', marginBottom: '10px' }}>
                <label>
                  <span style={{ display: 'block', fontSize: '12.5px', fontWeight: 600, marginBottom: '4px' }}>Date of Birth *</span>
                  <input
                    type="date"
                    required
                    value={dateOfBirth}
                    onChange={(e) => setDateOfBirth(e.target.value)}
                    style={{ width: '100%', padding: '8px 10px', border: '1px solid var(--ph-border)', borderRadius: 'var(--ph-radius)' }}
                  />
                </label>
                <label>
                  <span style={{ display: 'block', fontSize: '12.5px', fontWeight: 600, marginBottom: '4px' }}>Phone (10+ digits)</span>
                  <input
                    type="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="+919876543210"
                    style={{ width: '100%', padding: '8px 10px', border: '1px solid var(--ph-border)', borderRadius: 'var(--ph-radius)' }}
                  />
                </label>
              </div>
            </>
          ) : null}

          <label style={{ display: 'block', marginBottom: '12px' }}>
            <span style={{ display: 'block', fontSize: '12.5px', fontWeight: 600, marginBottom: '4px' }}>
              Email Address *
            </span>
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              style={{
                width: '100%',
                padding: '8px 10px',
                border: '1px solid var(--ph-border)',
                borderRadius: 'var(--ph-radius)',
              }}
            />
          </label>

          <label style={{ display: 'block', marginBottom: '14px' }}>
            <span style={{ display: 'block', fontSize: '12.5px', fontWeight: 600, marginBottom: '4px' }}>
              Password * {mode === 'register' ? '(min 8 chars)' : ''}
            </span>
            <input
              type="password"
              required
              minLength={mode === 'register' ? 8 : 1}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              style={{
                width: '100%',
                padding: '8px 10px',
                border: '1px solid var(--ph-border)',
                borderRadius: 'var(--ph-radius)',
              }}
            />
          </label>

          {mode === 'register' ? (
            <div style={{ display: 'grid', gap: '6px', marginBottom: '14px', fontSize: '13px', background: 'var(--ph-surface-muted)', padding: '10px 12px', borderRadius: 'var(--ph-radius)' }}>
              <label style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <input type="checkbox" checked={requiresGroundFloor} onChange={(e) => setRequiresGroundFloor(e.target.checked)} />
                Requires ground-floor examination room (accessibility)
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <input type="checkbox" checked={requiresScribe} onChange={(e) => setRequiresScribe(e.target.checked)} />
                Requires scribe assistance
              </label>
              <label style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                <input type="checkbox" checked={feeWaiverEligible} onChange={(e) => setFeeWaiverEligible(e.target.checked)} />
                Eligible for full examination fee waiver (₹0)
              </label>
            </div>
          ) : null}

          {error ? (
            <div
              role="alert"
              style={{
                background: 'var(--ph-error-bg)',
                color: 'var(--ph-error-fg)',
                padding: '8px 10px',
                borderRadius: 'var(--ph-radius)',
                fontSize: '12.5px',
                marginBottom: '14px',
              }}
            >
              {error}
            </div>
          ) : null}

          <PrimaryButton type="submit" disabled={loading}>
            {loading ? 'Please wait...' : mode === 'login' ? 'Sign in' : 'Create Candidate Account'}
          </PrimaryButton>
        </form>

        {mode === 'login' ? (
          <div style={{ marginTop: '22px', paddingTop: '16px', borderTop: '1px solid var(--ph-border)' }}>
            <div style={{ fontSize: '12px', fontWeight: 600, color: 'var(--ph-text-muted)', marginBottom: '8px' }}>
              Seeded Demo Role Quick-Select
            </div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px' }}>
              {DEMO_USERS.map((u) => (
                <button
                  key={u.email}
                  type="button"
                  onClick={() => {
                    setEmail(u.email);
                    setPassword('DemoPassword!2026');
                  }}
                  style={{
                    background: email === u.email ? 'var(--ph-info-bg)' : 'var(--ph-surface-muted)',
                    color: email === u.email ? 'var(--ph-info-fg)' : 'var(--ph-text)',
                    border: '1px solid var(--ph-border)',
                    borderRadius: '4px',
                    padding: '4px 8px',
                    fontSize: '11.5px',
                    cursor: 'pointer',
                  }}
                >
                  {u.label}
                </button>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
