import { useEffect, useState, type FormEvent } from 'react';
import { apiRequest, rawApiRequest, type UserSession } from '../api/client';
import { MetricStrip, Panel, PrimaryButton, SecondaryButton, StatusBadge } from '../components/ui';

interface CandidateRow {
  id: string;
  dateOfBirth: string;
  requiresGroundFloor: boolean;
  requiresScribe: boolean;
  feeWaiverEligible: boolean;
  user: { email: string; fullName: string };
  applications: Array<{
    id: string;
    applicationNumber: string;
    districtPref1: string;
    districtPref2: string;
    districtPref3: string;
    paymentStatus: string;
    status: string;
    appliedAt: string;
  }>;
}

export function CandidatesAndApplicationsView({ session }: { session: UserSession }) {
  const [candidates, setCandidates] = useState<CandidateRow[]>([]);
  const [selectedAlloc, setSelectedAlloc] = useState<{ candidateId: string; items: Array<{ seatNumber: string; status: string; centreShift: { shiftCode: string; centre: { code: string; name: string } } }> } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  async function load() {
    const res = await apiRequest<{ items: CandidateRow[] }>('app', '/api/v1/candidates', { token: session.token });
    setCandidates(res.items);
  }

  useEffect(() => {
    void load();
  }, [session.token]);

  async function inspectAllocation(candidateId: string) {
    const res = await apiRequest<{ items: NonNullable<typeof selectedAlloc>['items'] }>(
      'ops',
      `/api/v1/allocations/candidate/${candidateId}`,
    );
    setSelectedAlloc({ candidateId, items: res.items });
  }

  async function regenerateCard(candidateId: string) {
    setMsg(null);
    await apiRequest('ops', `/api/v1/admit-cards/regenerate/${candidateId}`, {
      method: 'POST',
      token: session.token,
    });
    setMsg(`Queued priority-10 admit card regeneration for candidate ${candidateId}.`);
  }

  return (
    <>
      {msg ? <div style={{ background: 'var(--ph-info-bg)', color: 'var(--ph-info-fg)', padding: '10px 14px', borderRadius: 'var(--ph-radius)', marginBottom: '12px' }}>{msg}</div> : null}
      <Panel title="Registered Candidates & Applications" actions={<SecondaryButton onClick={() => void load()}>Refresh</SecondaryButton>}>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--ph-border)', fontSize: '12px', color: 'var(--ph-text-muted)' }}>
                <th style={{ padding: '8px 10px' }}>Candidate</th>
                <th style={{ padding: '8px 10px' }}>App #</th>
                <th style={{ padding: '8px 10px' }}>Accessibility / Waiver</th>
                <th style={{ padding: '8px 10px' }}>Payment</th>
                <th style={{ padding: '8px 10px' }}>Status</th>
                <th style={{ padding: '8px 10px' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {candidates.map((c) => {
                const app = c.applications[0];
                return (
                  <tr key={c.id} style={{ borderBottom: '1px solid var(--ph-border)' }}>
                    <td style={{ padding: '8px 10px' }}>
                      <div style={{ fontWeight: 600 }}>{c.user.fullName}</div>
                      <div className="ph-mono" style={{ fontSize: '11.5px', color: 'var(--ph-text-muted)' }}>{c.user.email}</div>
                    </td>
                    <td className="ph-mono" style={{ padding: '8px 10px' }}>{app?.applicationNumber ?? '—'}</td>
                    <td style={{ padding: '8px 10px', fontSize: '12px' }}>
                      {c.requiresGroundFloor ? 'Ground ' : ''}{c.requiresScribe ? 'Scribe ' : ''}{c.feeWaiverEligible ? 'Waived' : 'Standard'}
                    </td>
                    <td style={{ padding: '8px 10px' }}>{app ? <StatusBadge status={app.paymentStatus} /> : '—'}</td>
                    <td style={{ padding: '8px 10px' }}>{app ? <StatusBadge status={app.status} /> : 'NO_APP'}</td>
                    <td style={{ padding: '8px 10px', display: 'flex', gap: '6px' }}>
                      <SecondaryButton onClick={() => void inspectAllocation(c.id)}>Allocation</SecondaryButton>
                      <SecondaryButton onClick={() => void regenerateCard(c.id)}>Reissue Card</SecondaryButton>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </Panel>

      {selectedAlloc ? (
        <Panel title={`Individual Allocation: ${selectedAlloc.candidateId}`}>
          {selectedAlloc.items.length === 0 ? (
            <p style={{ color: 'var(--ph-text-muted)' }}>No active seat allocation found for this candidate.</p>
          ) : (
            selectedAlloc.items.map((a) => (
              <div key={a.seatNumber}>
                <StatusBadge status={a.status} /> — <strong>{a.centreShift.centre.code} ({a.centreShift.centre.name})</strong> | Shift {a.centreShift.shiftCode} | Seat <span className="ph-mono">{a.seatNumber}</span>
              </div>
            ))
          )}
        </Panel>
      ) : null}
    </>
  );
}

export function ControllerOperationsView({ session }: { session: UserSession }) {
  const [centres, setCentres] = useState<Array<{ id: string; code: string; name: string; status: string; hasGroundFloor: boolean; supportsScribe: boolean; district: { code: string }; shifts: Array<{ shiftCode: string; totalCapacity: number; allocatedCount: number }> }>>([]);
  const [runs, setRuns] = useState<Array<{ id: string; status: string; totalInput: number; allocatedCount: number; unallocated: number; createdAt: string }>>([]);
  const [jobs, setJobs] = useState<Array<{ id: string; totalCount: number; completedCount: number; failedCount: number; status: string; createdAt: string }>>([]);
  const [gate, setGate] = useState<{ canPublish: boolean; unresolvedCount: number } | null>(null);
  const [qrInput, setQrInput] = useState('');
  const [qrResult, setQrResult] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [centreCode, setCentreCode] = useState('');
  const [centreName, setCentreName] = useState('');
  const [districtCode, setDistrictCode] = useState('DIST-01');
  const [capacity, setCapacity] = useState('100');

  async function refresh() {
    const [cRes, rRes, jRes, gRes] = await Promise.all([
      apiRequest<{ items: typeof centres }>('ops', '/api/v1/centres', { token: session.token }).catch(() => ({ items: [] })),
      apiRequest<{ items: typeof runs }>('ops', '/api/v1/allocations/runs', { token: session.token }).catch(() => ({ items: [] })),
      apiRequest<{ items: typeof jobs }>('ops', '/api/v1/admit-cards/jobs', { token: session.token }).catch(() => ({ items: [] })),
      apiRequest<{ canPublish: boolean; unresolvedCount: number }>('assess', '/api/v1/assessment/publication-gate').catch(() => null),
    ]);
    setCentres(cRes.items);
    setRuns(rRes.items);
    setJobs(jRes.items);
    setGate(gRes);
  }

  useEffect(() => {
    void refresh();
  }, [session.token]);

  async function handleCreateCentre(e: FormEvent) {
    e.preventDefault();
    setMsg(null);
    await apiRequest('ops', '/api/v1/districts', {
      method: 'POST',
      token: session.token,
      body: { code: districtCode, name: `District ${districtCode}` },
    });
    await apiRequest('ops', '/api/v1/centres', {
      method: 'POST',
      token: session.token,
      body: {
        code: centreCode,
        name: centreName,
        districtCode,
        hasGroundFloor: true,
        supportsScribe: true,
        shifts: [{ shiftCode: 'S1', examDate: '2026-12-20', totalCapacity: Number(capacity) }],
      },
    });
    setCentreCode('');
    setCentreName('');
    setMsg(`Centre ${centreCode} created.`);
    await refresh();
  }

  async function handleRunAllocation() {
    setMsg(null);
    setError(null);
    try {
      const candRes = await apiRequest<{ items: CandidateRow[] }>('app', '/api/v1/candidates', { token: session.token });
      const eligible = candRes.items
        .filter((c) => c.applications[0] && (c.applications[0].paymentStatus === 'PAID' || c.applications[0].paymentStatus === 'WAIVED'))
        .map((c) => {
          const app = c.applications[0]!;
          return {
            candidateId: c.id,
            applicationId: app.id,
            appliedAt: app.appliedAt,
            districtPreferences: [app.districtPref1, app.districtPref2, app.districtPref3] as [string, string, string],
            requiresGroundFloor: c.requiresGroundFloor,
            requiresScribe: c.requiresScribe,
          };
        });

      if (eligible.length === 0) {
        setMsg('No PAID or WAIVED confirmed applications available to allocate.');
        return;
      }

      const res = await apiRequest<{ runId: string | null; allocatedCount: number; unallocatedCount: number; alreadyAllocatedCount?: number }>(
        'ops',
        '/api/v1/allocations/run',
        {
          method: 'POST',
          token: session.token,
          body: { examCycleId: '11111111-1111-4111-8111-111111111111', candidates: eligible },
        },
      );
      setMsg(
        `Allocation complete: ${res.allocatedCount} newly allocated, ${res.alreadyAllocatedCount ?? 0} already allocated, ${res.unallocatedCount} unallocated.`,
      );
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Allocation failed');
    }
  }

  async function handleCancelCentre(id: string, code: string) {
    setMsg(null);
    const res = await apiRequest<{ audit: { affectedCount: number; reallocatedCount: number } }>(
      'ops',
      `/api/v1/centres/${id}/cancel`,
      { method: 'POST', token: session.token, body: { reason: `Administrative cancellation of ${code}` } },
    );
    setMsg(`Cancelled ${code}: ${res.audit.affectedCount} affected, ${res.audit.reallocatedCount} reallocated.`);
    await refresh();
  }

  async function handleBulkAdmitCards() {
    setMsg(null);
    const job = await apiRequest<{ id: string; totalCount: number }>('ops', '/api/v1/admit-cards/generate-bulk', {
      method: 'POST',
      token: session.token,
      body: { examCycleId: '11111111-1111-4111-8111-111111111111' },
    });
    setMsg(`Admit card bulk job ${job.id} queued for ${job.totalCount} allocated candidates.`);
    setTimeout(() => void refresh(), 800);
  }

  async function handleVerifyQr(e: FormEvent) {
    e.preventDefault();
    const res = await apiRequest<{ valid: boolean; status?: string; centreCode?: string; shiftCode?: string }>(
      'ops',
      `/api/v1/admit-cards/verify?token=${encodeURIComponent(qrInput.trim())}`,
    );
    setQrResult(res.valid ? `VALID (${res.centreCode} / ${res.shiftCode})` : `INVALID (${res.status ?? 'BAD_SIGNATURE'})`);
  }

  const totalCapacity = centres.reduce((acc, c) => acc + c.shifts.reduce((s, sh) => s + sh.totalCapacity, 0), 0);
  const totalAllocated = centres.reduce((acc, c) => acc + c.shifts.reduce((s, sh) => s + sh.allocatedCount, 0), 0);

  return (
    <>
      <MetricStrip
        items={[
          { label: 'Active Centres', value: centres.filter((c) => c.status === 'ACTIVE').length },
          { label: 'Total Seat Capacity', value: totalCapacity },
          { label: 'Allocated Seats', value: totalAllocated },
          { label: 'Publication Gate', value: gate ? (gate.canPublish ? 'CLEAR' : `BLOCKED (${gate.unresolvedCount})`) : '—' },
        ]}
      />

      {msg ? <div style={{ background: 'var(--ph-info-bg)', color: 'var(--ph-info-fg)', padding: '10px 14px', borderRadius: 'var(--ph-radius)', marginBottom: '12px' }}>{msg}</div> : null}
      {error ? <div role="alert" style={{ background: 'var(--ph-error-bg)', color: 'var(--ph-error-fg)', padding: '10px 14px', borderRadius: 'var(--ph-radius)', marginBottom: '12px' }}>{error}</div> : null}

      <Panel
        title="Allocation & Admit Card Operations"
        actions={
          <>
            <PrimaryButton onClick={() => void handleRunAllocation()}>Run Deterministic Allocation</PrimaryButton>
            <SecondaryButton onClick={() => void handleBulkAdmitCards()}>Generate Bulk Admit Cards</SecondaryButton>
            <SecondaryButton onClick={() => void refresh()}>Refresh</SecondaryButton>
          </>
        }
      >
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '16px' }}>
          <div>
            <h3 style={{ margin: '0 0 8px', fontSize: '13.5px' }}>Recent Allocation Runs</h3>
            {runs.slice(0, 5).map((r) => (
              <div key={r.id} style={{ fontSize: '12.5px', padding: '6px 0', borderBottom: '1px solid var(--ph-border)' }}>
                <StatusBadge status={r.status} /> <span className="ph-tabular">Allocated {r.allocatedCount}/{r.totalInput} (Unallocated: {r.unallocated})</span>
              </div>
            ))}
          </div>
          <div>
            <h3 style={{ margin: '0 0 8px', fontSize: '13.5px' }}>Admit Card Jobs</h3>
            {jobs.slice(0, 5).map((j) => {
              const pendingCount = Math.max(0, j.totalCount - j.completedCount - j.failedCount);
              return (
                <div key={j.id} style={{ fontSize: '12.5px', padding: '6px 0', borderBottom: '1px solid var(--ph-border)' }}>
                  <StatusBadge status={j.status} />{' '}
                  <span className="ph-tabular">
                    Total: {j.totalCount} | Completed: {j.completedCount} | Pending: {pendingCount} | Failed: {j.failedCount}
                  </span>
                </div>
              );
            })}
          </div>
        </div>

        <form onSubmit={handleVerifyQr} style={{ display: 'flex', gap: '8px', marginTop: '14px', alignItems: 'center', flexWrap: 'wrap' }}>
          <input value={qrInput} onChange={(e) => setQrInput(e.target.value)} placeholder="Paste QR token to verify..." style={{ flex: 1, minWidth: '240px', padding: '7px 10px', border: '1px solid var(--ph-border)', borderRadius: '4px' }} />
          <PrimaryButton type="submit">Verify QR</PrimaryButton>
          {qrResult ? <strong style={{ fontSize: '13px' }}>{qrResult}</strong> : null}
        </form>
      </Panel>

      <Panel title="Add Examination Centre">
        <form onSubmit={handleCreateCentre} style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <label><span style={{ display: 'block', fontSize: '12px', fontWeight: 600 }}>Code</span><input required value={centreCode} onChange={(e) => setCentreCode(e.target.value)} placeholder="CTR-301" style={{ padding: '6px 10px', border: '1px solid var(--ph-border)', borderRadius: '4px' }} /></label>
          <label><span style={{ display: 'block', fontSize: '12px', fontWeight: 600 }}>Name</span><input required value={centreName} onChange={(e) => setCentreName(e.target.value)} placeholder="Central Govt School" style={{ padding: '6px 10px', border: '1px solid var(--ph-border)', borderRadius: '4px' }} /></label>
          <label><span style={{ display: 'block', fontSize: '12px', fontWeight: 600 }}>District</span><input required value={districtCode} onChange={(e) => setDistrictCode(e.target.value)} style={{ width: '100px', padding: '6px 10px', border: '1px solid var(--ph-border)', borderRadius: '4px' }} /></label>
          <label><span style={{ display: 'block', fontSize: '12px', fontWeight: 600 }}>Capacity</span><input required type="number" value={capacity} onChange={(e) => setCapacity(e.target.value)} style={{ width: '90px', padding: '6px 10px', border: '1px solid var(--ph-border)', borderRadius: '4px' }} /></label>
          <PrimaryButton type="submit">Add Centre</PrimaryButton>
        </form>
      </Panel>

      <Panel title="Examination Centres & Targeted Reallocation">
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--ph-border)', fontSize: '12px', color: 'var(--ph-text-muted)' }}>
                <th style={{ padding: '8px 10px' }}>Code</th>
                <th style={{ padding: '8px 10px' }}>Centre Name</th>
                <th style={{ padding: '8px 10px' }}>District</th>
                <th style={{ padding: '8px 10px' }}>Shift Occupancy</th>
                <th style={{ padding: '8px 10px' }}>Status</th>
                <th style={{ padding: '8px 10px' }}>Action</th>
              </tr>
            </thead>
            <tbody>
              {centres.slice(0, 25).map((c) => (
                <tr key={c.id} style={{ borderBottom: '1px solid var(--ph-border)' }}>
                  <td className="ph-mono" style={{ padding: '8px 10px' }}>{c.code}</td>
                  <td style={{ padding: '8px 10px' }}>{c.name}</td>
                  <td className="ph-mono" style={{ padding: '8px 10px' }}>{c.district.code}</td>
                  <td className="ph-tabular" style={{ padding: '8px 10px' }}>{c.shifts.map((s) => `${s.shiftCode}: ${s.allocatedCount}/${s.totalCapacity}`).join(' | ')}</td>
                  <td style={{ padding: '8px 10px' }}><StatusBadge status={c.status} /></td>
                  <td style={{ padding: '8px 10px' }}>
                    {c.status === 'ACTIVE' ? (
                      <SecondaryButton onClick={() => void handleCancelCentre(c.id, c.code)}>Cancel &amp; Reallocate</SecondaryButton>
                    ) : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
    </>
  );
}

export function FinancePaymentsView({ session }: { session: UserSession }) {
  const [payments, setPayments] = useState<Array<{ id: string; purpose: string; amountInPaise: number; status: string; gatewayRef: string | null }>>([]);
  const [faults, setFaults] = useState<{ duplicateCallbackCount: number; callbackDelayMs: number; timeoutOnInitiate: boolean; contradictStatusQuery: boolean; defaultOutcome: 'SUCCESS' | 'FAILED' } | null>(null);
  const [selectedLedger, setSelectedLedger] = useState<Array<{ id: string; eventType: string; fromStatus: string | null; toStatus: string; source: string; createdAt: string }>>([]);
  const [msg, setMsg] = useState<string | null>(null);

  async function load() {
    const [payRes, gwRes] = await Promise.all([
      apiRequest<{ items: typeof payments }>('pay', '/api/v1/payments', { token: session.token }),
      rawApiRequest<NonNullable<typeof faults>>('gw', '/api/gateway/faults').catch(() => null),
    ]);
    setPayments(payRes.items);
    setFaults(gwRes);
  }

  useEffect(() => {
    void load();
  }, [session.token]);

  async function updateFaults(patch: Partial<NonNullable<typeof faults>>) {
    const updated = await rawApiRequest<NonNullable<typeof faults>>('gw', '/api/gateway/faults', {
      method: 'POST',
      body: patch,
    });
    setFaults(updated);
    setMsg('Updated Payment Gateway Simulator fault injection config.');
  }

  async function triggerCallback(paymentId: string, status: 'SUCCESS' | 'FAILED', count: number) {
    setMsg(null);
    await rawApiRequest('gw', `/api/gateway/orders/${paymentId}/trigger-callback`, {
      method: 'POST',
      body: { status, count, delayMs: 20 },
    });
    setMsg(`Triggered ${count}x ${status} callback(s) for ${paymentId.slice(0, 8)}...`);
    setTimeout(() => void load(), 400);
  }

  async function reconcile(id: string) {
    await apiRequest('pay', `/api/v1/payments/${id}/reconcile`, { method: 'POST', token: session.token });
    await load();
  }

  async function viewLedger(id: string) {
    const res = await apiRequest<{ entries: typeof selectedLedger }>('pay', `/api/v1/payments/${id}/ledger`, { token: session.token });
    setSelectedLedger(res.entries);
  }

  return (
    <>
      {msg ? <div style={{ background: 'var(--ph-info-bg)', color: 'var(--ph-info-fg)', padding: '10px 14px', borderRadius: 'var(--ph-radius)', marginBottom: '12px' }}>{msg}</div> : null}

      <Panel title="Payment Gateway Simulator Controls" description="Configure real backend fault injection for duplicate/delayed callbacks, timeouts, and contradictory status queries.">
        {faults ? (
          <div style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'center' }}>
            <label style={{ fontSize: '13px' }}>
              Duplicate Callbacks:
              <input type="number" min={0} max={5} value={faults.duplicateCallbackCount} onChange={(e) => void updateFaults({ duplicateCallbackCount: Number(e.target.value) })} style={{ width: '60px', marginLeft: '6px', padding: '4px 6px' }} />
            </label>
            <label style={{ fontSize: '13px' }}>
              <input type="checkbox" checked={faults.timeoutOnInitiate} onChange={(e) => void updateFaults({ timeoutOnInitiate: e.target.checked })} /> Timeout on Initiate
            </label>
            <label style={{ fontSize: '13px' }}>
              <input type="checkbox" checked={faults.contradictStatusQuery} onChange={(e) => void updateFaults({ contradictStatusQuery: e.target.checked })} /> Contradict Status Query
            </label>
            <SecondaryButton onClick={() => void updateFaults({ defaultOutcome: faults.defaultOutcome === 'SUCCESS' ? 'FAILED' : 'SUCCESS' })}>
              Outcome: {faults.defaultOutcome}
            </SecondaryButton>
          </div>
        ) : (
          <p style={{ color: 'var(--ph-text-muted)' }}>Gateway simulator unreachable.</p>
        )}
      </Panel>

      <Panel title="Payment & Reconciliation Ledger" actions={<SecondaryButton onClick={() => void load()}>Refresh</SecondaryButton>}>
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--ph-border)', fontSize: '12px', color: 'var(--ph-text-muted)' }}>
                <th style={{ padding: '8px 10px' }}>Payment ID</th>
                <th style={{ padding: '8px 10px' }}>Purpose</th>
                <th style={{ padding: '8px 10px' }}>Amount</th>
                <th style={{ padding: '8px 10px' }}>Status</th>
                <th style={{ padding: '8px 10px' }}>Actions</th>
              </tr>
            </thead>
            <tbody>
              {payments.slice(0, 25).map((p) => (
                <tr key={p.id} style={{ borderBottom: '1px solid var(--ph-border)' }}>
                  <td className="ph-mono" style={{ padding: '8px 10px' }}>{p.id.slice(0, 12)}...</td>
                  <td style={{ padding: '8px 10px' }}>{p.purpose}</td>
                  <td className="ph-tabular" style={{ padding: '8px 10px' }}>₹{(p.amountInPaise / 100).toFixed(2)}</td>
                  <td style={{ padding: '8px 10px' }}><StatusBadge status={p.status} /></td>
                  <td style={{ padding: '8px 10px', display: 'flex', gap: '6px', flexWrap: 'wrap' }}>
                    <SecondaryButton onClick={() => void reconcile(p.id)}>Reconcile</SecondaryButton>
                    <SecondaryButton onClick={() => void triggerCallback(p.id, 'SUCCESS', 2)}>Send 2x Callback</SecondaryButton>
                    <SecondaryButton onClick={() => void viewLedger(p.id)}>Ledger</SecondaryButton>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>

      {selectedLedger.length > 0 ? (
        <Panel title="Financial Audit Ledger Entries">
          {selectedLedger.map((e) => (
            <div key={e.id} style={{ fontSize: '12.5px', padding: '6px 0', borderBottom: '1px solid var(--ph-border)' }}>
              <strong>{e.eventType}</strong> ({e.fromStatus ?? 'NULL'} → {e.toStatus}) via <span className="ph-mono">{e.source}</span>
            </div>
          ))}
        </Panel>
      ) : null}
    </>
  );
}
