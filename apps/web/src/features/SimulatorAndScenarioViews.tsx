import { useEffect, useState } from 'react';
import { apiRequest, rawApiRequest, type UserSession } from '../api/client';
import { Panel, PrimaryButton, SecondaryButton, StatusBadge } from '../components/ui';

export function AssessmentAndResultsOpsView({ session }: { session: UserSession }) {
  const [batches, setBatches] = useState<Array<{ id: string; batchKey: string; shiftId: string; status: string; totalSheets: number; sheets: Array<{ status: string }> }>>([]);
  const [reviews, setReviews] = useState<Array<{ id: string; sheetKey: string; status: string; failureReason: string | null }>>([]);
  const [keys, setKeys] = useState<Array<{ id: string; shiftId: string; versionNumber: number; status: string }>>([]);
  const [runs, setRuns] = useState<Array<{ id: string; shiftId: string; status: string; processedSheets: number; totalSheets: number; answerKeyVersion: { versionNumber: number } }>>([]);
  const [revisions, setRevisions] = useState<Array<{ id: string; revisionNumber: number; reason: string; status: string }>>([]);
  const [merit, setMerit] = useState<Array<{ candidateId: string; rawMarks: string; normalisedMarks: string; meritRank: number }>>([]);
  const [msg, setMsg] = useState<string | null>(null);

  const defaultCycleId = '11111111-1111-4111-8111-111111111111';
  const [shiftId, setShiftId] = useState('22222222-2222-4222-8222-222222222222');

  async function refresh() {
    const [b, mr, k, sr, rev, m] = await Promise.all([
      apiRequest<{ items: typeof batches }>('assess', '/api/v1/scan-batches', { token: session.token }).catch(() => ({ items: [] })),
      apiRequest<{ items: typeof reviews }>('assess', '/api/v1/manual-review', { token: session.token }).catch(() => ({ items: [] })),
      apiRequest<{ items: typeof keys }>('assess', '/api/v1/answer-keys', { token: session.token }).catch(() => ({ items: [] })),
      apiRequest<{ items: typeof runs }>('assess', '/api/v1/scoring-runs', { token: session.token }).catch(() => ({ items: [] })),
      apiRequest<{ items: typeof revisions }>('results', '/api/v1/results/revisions', { token: session.token }).catch(() => ({ items: [] })),
      apiRequest<{ items: typeof merit }>('results', '/api/v1/results/merit-list').catch(() => ({ items: [] })),
    ]);
    setBatches(b.items);
    setReviews(mr.items);
    setKeys(k.items);
    setRuns(sr.items);
    setRevisions(rev.items);
    setMerit(m.items);
  }

  useEffect(() => {
    void refresh();
  }, [session.token]);

  async function uploadSyntheticBatch() {
    setMsg(null);
    const candRes = await apiRequest<{ items: Array<{ id: string }> }>('app', '/api/v1/candidates', { token: session.token }).catch(() => ({ items: [] }));
    const candidateIds = candRes.items.slice(0, 3).map((c) => c.id);
    if (candidateIds.length === 0) candidateIds.push(crypto.randomUUID());

    const sheets = candidateIds.map((cid, idx) => ({
      sheetKey: `UI-${idx + 1}`,
      candidateId: cid,
      responses: ['A', 'B', 'C'],
      corrupt: false,
    }));

    const res = await rawApiRequest<{ batchId: string; uploadedNow: number }>('hub', '/api/hub/upload-batch', {
      method: 'POST',
      body: {
        assessmentServiceUrl: 'http://assessment-service:3004',
        authToken: session.token,
        batchKey: `ui-batch-${Date.now()}`,
        examCycleId: defaultCycleId,
        shiftId,
        sheets,
      },
    });
    setMsg(`Uploaded scan batch ${res.batchId} (${res.uploadedNow} sheets).`);
    await refresh();
  }

  async function publishKey(status: 'PROVISIONAL' | 'REVISED') {
    setMsg(null);
    const q2 = status === 'PROVISIONAL' ? ['B'] : ['D'];
    await apiRequest('assess', '/api/v1/answer-keys', {
      method: 'POST',
      token: session.token,
      body: {
        examCycleId: defaultCycleId,
        shiftId,
        status,
        questions: [
          { questionNumber: 1, correctOptions: ['A'], isDropped: false },
          { questionNumber: 2, correctOptions: q2, isDropped: false },
          { questionNumber: 3, correctOptions: ['C'], isDropped: false },
        ],
      },
    });
    setMsg(`Published ${status} answer key for shift ${shiftId.slice(0, 8)}...`);
    setTimeout(() => void refresh(), 700);
  }

  async function runScoring() {
    setMsg(null);
    const key = keys.find((k) => k.shiftId === shiftId) ?? keys[0];
    if (!key) {
      setMsg('Publish an answer key first.');
      return;
    }
    const run = await apiRequest<{ id: string }>('assess', '/api/v1/scoring-runs', {
      method: 'POST',
      token: session.token,
      body: { examCycleId: defaultCycleId, shiftId: key.shiftId, answerKeyVersionId: key.id },
    });
    setMsg(`Queued scoring run ${run.id} for scoring-worker.`);
    setTimeout(() => void refresh(), 900);
  }

  async function prepareResults() {
    setMsg(null);
    const scoresRes = await apiRequest<{ items: Array<{ candidateId: string; shiftId: string; rawMarks: string; wrongCount: number }> }>(
      'assess',
      `/api/v1/scores/shift/${shiftId}`,
    );
    if (scoresRes.items.length === 0) {
      setMsg('No scored sheets found for this shift yet.');
      return;
    }
    const prep = await apiRequest<{ revision: { id: string; revisionNumber: number } }>('results', '/api/v1/results/revisions/prepare', {
      method: 'POST',
      token: session.token,
      body: {
        examCycleId: defaultCycleId,
        reason: 'Operator Result Preparation',
        scores: scoresRes.items.map((s) => ({
          candidateId: s.candidateId,
          shiftId: s.shiftId,
          rawMarks: s.rawMarks,
          wrongCount: s.wrongCount,
          dateOfBirth: '1999-01-01',
        })),
      },
    });
    setMsg(`Prepared Result Revision v${prep.revision.revisionNumber}.`);
    await refresh();
  }

  async function publishRevision(id: string) {
    setMsg(null);
    await apiRequest('results', `/api/v1/results/revisions/${id}/publish-now`, {
      method: 'POST',
      token: session.token,
    });
    setMsg(`Published Result Revision ${id.slice(0, 8)}...`);
    await refresh();
  }

  async function resolveReview(id: string, resolution: 'RESOLVED_VALID' | 'RESOLVED_INVALID') {
    await apiRequest('assess', `/api/v1/manual-review/${id}/resolve`, {
      method: 'POST',
      token: session.token,
      body: { resolution, ...(resolution === 'RESOLVED_VALID' ? { responses: ['A', 'B', 'C'] } : {}) },
    });
    await refresh();
  }

  return (
    <>
      {msg ? <div style={{ background: 'var(--ph-info-bg)', color: 'var(--ph-info-fg)', padding: '10px 14px', borderRadius: 'var(--ph-radius)', marginBottom: '12px' }}>{msg}</div> : null}

      <Panel
        title="Scanning, Scoring & Result Publication Pipeline"
        actions={<SecondaryButton onClick={() => void refresh()}>Refresh</SecondaryButton>}
      >
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center', marginBottom: '12px' }}>
          <label style={{ fontSize: '12.5px', fontWeight: 600 }}>
            Shift ID:
            <input value={shiftId} onChange={(e) => setShiftId(e.target.value)} className="ph-mono" style={{ width: '290px', marginLeft: '6px', padding: '5px 8px', border: '1px solid var(--ph-border)', borderRadius: '4px' }} />
          </label>
          <PrimaryButton onClick={() => void uploadSyntheticBatch()}>Upload Synthetic Batch</PrimaryButton>
          <SecondaryButton onClick={() => void publishKey('PROVISIONAL')}>Publish Provisional Key</SecondaryButton>
          <SecondaryButton onClick={() => void publishKey('REVISED')}>Publish Revised Key (Re-score + Refund)</SecondaryButton>
          <SecondaryButton onClick={() => void runScoring()}>Run Scoring</SecondaryButton>
          <PrimaryButton onClick={() => void prepareResults()}>Prepare Result Revision</PrimaryButton>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))', gap: '14px' }}>
          <div>
            <h3 style={{ margin: '0 0 6px', fontSize: '13.5px' }}>Scan Batches ({batches.length})</h3>
            {batches.slice(0, 5).map((b) => (
              <div key={b.id} style={{ fontSize: '12px', padding: '5px 0', borderBottom: '1px solid var(--ph-border)' }}>
                <StatusBadge status={b.status} /> <span className="ph-mono">{b.batchKey}</span> ({b.sheets.length} sheets)
              </div>
            ))}
          </div>
          <div>
            <h3 style={{ margin: '0 0 6px', fontSize: '13.5px' }}>Scoring Runs ({runs.length})</h3>
            {runs.slice(0, 5).map((r) => (
              <div key={r.id} style={{ fontSize: '12px', padding: '5px 0', borderBottom: '1px solid var(--ph-border)' }}>
                <StatusBadge status={r.status} /> v{r.answerKeyVersion.versionNumber} ({r.processedSheets}/{r.totalSheets} sheets)
              </div>
            ))}
          </div>
          <div>
            <h3 style={{ margin: '0 0 6px', fontSize: '13.5px' }}>Result Revisions ({revisions.length})</h3>
            {revisions.slice(0, 5).map((rev) => (
              <div key={rev.id} style={{ fontSize: '12px', padding: '5px 0', borderBottom: '1px solid var(--ph-border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span><StatusBadge status={rev.status} /> v{rev.revisionNumber}: {rev.reason}</span>
                {rev.status !== 'PUBLISHED' ? <SecondaryButton onClick={() => void publishRevision(rev.id)}>Publish</SecondaryButton> : null}
              </div>
            ))}
          </div>
        </div>
      </Panel>

      {reviews.length > 0 ? (
        <Panel title="Manual Review & Corrupt Sheet Queue" description="Unresolved items block final result publication.">
          {reviews.map((r) => (
            <div key={r.id} style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 0', borderBottom: '1px solid var(--ph-border)' }}>
              <span><StatusBadge status={r.status} /> <span className="ph-mono">{r.sheetKey}</span> — {r.failureReason}</span>
              <div style={{ display: 'flex', gap: '6px' }}>
                <PrimaryButton onClick={() => void resolveReview(r.id, 'RESOLVED_VALID')}>Mark Valid</PrimaryButton>
                <SecondaryButton onClick={() => void resolveReview(r.id, 'RESOLVED_INVALID')}>Mark Invalid</SecondaryButton>
              </div>
            </div>
          ))}
        </Panel>
      ) : null}

      <Panel title="Published Merit List">
        {merit.length === 0 ? (
          <p style={{ color: 'var(--ph-text-muted)' }}>No published merit list yet.</p>
        ) : (
          <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--ph-border)', fontSize: '12px', color: 'var(--ph-text-muted)' }}>
                <th style={{ padding: '6px 8px' }}>Rank</th>
                <th style={{ padding: '6px 8px' }}>Candidate ID</th>
                <th style={{ padding: '6px 8px' }}>Raw</th>
                <th style={{ padding: '6px 8px' }}>Normalised</th>
              </tr>
            </thead>
            <tbody>
              {merit.slice(0, 20).map((m) => (
                <tr key={m.candidateId} style={{ borderBottom: '1px solid var(--ph-border)' }}>
                  <td className="ph-tabular" style={{ padding: '8px', fontWeight: 700 }}>#{m.meritRank}</td>
                  <td className="ph-mono" style={{ padding: '8px' }}>{m.candidateId}</td>
                  <td className="ph-tabular" style={{ padding: '8px' }}>{m.rawMarks}</td>
                  <td className="ph-tabular" style={{ padding: '8px' }}>{m.normalisedMarks}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Panel>
    </>
  );
}

export function NotificationsAndSystemView({ session }: { session: UserSession }) {
  const [notifs, setNotifs] = useState<Array<{ id: string; channel: string; recipient: string; status: string }>>([]);
  const [depts, setDepts] = useState<Array<{ id: string; code: string; name: string; lastSequenceNumber: number; deliveries: Array<{ id: string; status: string; sequenceNumber: number; eventType: string }> }>>([]);
  const [health, setHealth] = useState<Record<string, string>>({});
  const [msg, setMsg] = useState<string | null>(null);

  async function load() {
    const [nf, dp] = await Promise.all([
      apiRequest<{ items: typeof notifs }>('integ', '/api/v1/notifications', { token: session.token }).catch(() => ({ items: [] })),
      apiRequest<{ items: typeof depts }>('integ', '/api/v1/departments', { token: session.token }).catch(() => ({ items: [] })),
    ]);
    setNotifs(nf.items);
    setDepts(dp.items);

    const services = ['app', 'pay', 'ops', 'assess', 'results', 'integ', 'gw', 'sms', 'wa', 'hub', 'dept'] as const;
    const hMap: Record<string, string> = {};
    await Promise.all(
      services.map(async (svc) => {
        try {
          const r = await rawApiRequest<{ status: string }>(svc, '/health/live');
          hMap[svc] = r.status ?? 'ok';
        } catch {
          hMap[svc] = 'DOWN';
        }
      }),
    );
    setHealth(hMap);
  }

  useEffect(() => {
    void load();
  }, [session.token]);

  async function testFallbackNotification() {
    setMsg(null);
    await rawApiRequest('sms', '/api/sms/faults', { method: 'POST', body: { silentLossRate: 1.0 } });
    const res = await apiRequest<{ primary: { status: string }; fallback: { channel: string; status: string } | null }>(
      'integ',
      '/api/v1/notifications/dispatch',
      {
        method: 'POST',
        token: session.token,
        body: {
          businessNotificationId: `ui-notif-${Date.now()}`,
          candidateId: crypto.randomUUID(),
          recipient: '+919876543210',
          messageBody: 'ParikshaHub live notification fallback test',
          preferredChannel: 'SMS',
        },
      },
    );
    await rawApiRequest('sms', '/api/sms/faults', { method: 'POST', body: { silentLossRate: 0.02 } });
    setMsg(`SMS status: ${res.primary.status} -> Fallback: ${res.fallback?.channel ?? 'None'} (${res.fallback?.status ?? '—'}).`);
    await load();
  }

  async function replayDepartment(code: string) {
    const res = await apiRequest<{ replayedAttempted: number; acknowledgedCount: number }>(
      'integ',
      `/api/v1/departments/${code}/replay`,
      { method: 'POST', token: session.token },
    );
    setMsg(`Replayed ${res.acknowledgedCount}/${res.replayedAttempted} pending deliveries for ${code}.`);
    await load();
  }

  return (
    <>
      {msg ? <div style={{ background: 'var(--ph-info-bg)', color: 'var(--ph-info-fg)', padding: '10px 14px', borderRadius: 'var(--ph-radius)', marginBottom: '12px' }}>{msg}</div> : null}

      <Panel title="Live Service & Simulator Health" actions={<SecondaryButton onClick={() => void load()}>Refresh</SecondaryButton>}>
        <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
          {Object.entries(health).map(([svc, status]) => (
            <div key={svc} style={{ padding: '6px 10px', border: '1px solid var(--ph-border)', borderRadius: '4px', fontSize: '12.5px' }}>
              <span className="ph-mono">{svc}</span>: <StatusBadge status={status === 'ok' || status === 'ready' ? 'ACTIVE' : 'FAILED'} />
            </div>
          ))}
        </div>
      </Panel>

      <Panel
        title="Notification Orchestration & Fallback"
        actions={<PrimaryButton onClick={() => void testFallbackNotification()}>Simulate SMS Loss &amp; WhatsApp Fallback</PrimaryButton>}
      >
        <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
          <thead>
            <tr style={{ borderBottom: '1px solid var(--ph-border)', fontSize: '12px', color: 'var(--ph-text-muted)' }}>
              <th style={{ padding: '6px 8px' }}>Channel</th>
              <th style={{ padding: '6px 8px' }}>Recipient</th>
              <th style={{ padding: '6px 8px' }}>Status</th>
            </tr>
          </thead>
          <tbody>
            {notifs.slice(0, 15).map((n) => (
              <tr key={n.id} style={{ borderBottom: '1px solid var(--ph-border)' }}>
                <td style={{ padding: '8px', fontWeight: 600 }}>{n.channel}</td>
                <td className="ph-mono" style={{ padding: '8px' }}>{n.recipient}</td>
                <td style={{ padding: '8px' }}><StatusBadge status={n.status} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </Panel>

      <Panel title="Recruiting Department Endpoints & Signed Replay">
        {depts.length === 0 ? (
          <p style={{ color: 'var(--ph-text-muted)' }}>No departments registered yet.</p>
        ) : (
          depts.map((d) => (
            <div key={d.id} style={{ padding: '8px 0', borderBottom: '1px solid var(--ph-border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <div>
                <strong>{d.code}</strong> — {d.name} (Seq #{d.lastSequenceNumber})
              </div>
              <SecondaryButton onClick={() => void replayDepartment(d.code)}>Replay Pending</SecondaryButton>
            </div>
          ))
        )}
      </Panel>
    </>
  );
}
