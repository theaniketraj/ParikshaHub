import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { apiRequest, type UserSession } from '../api/client';
import { MetricStrip, Panel, PrimaryButton, SecondaryButton, StatusBadge } from '../components/ui';

interface CandidateProfileData {
  id: string;
  dateOfBirth: string;
  photoObjectKey: string | null;
  photoChecksum: string | null;
  requiresGroundFloor: boolean;
  requiresScribe: boolean;
  feeWaiverEligible: boolean;
  user: { email: string; fullName: string; phone: string | null };
}

interface ExamApplicationItem {
  id: string;
  applicationNumber: string;
  examCycleId: string;
  districtPref1: string;
  districtPref2: string;
  districtPref3: string;
  feeAmountInPaise: number;
  paymentStatus: string;
  status: string;
  appliedAt: string;
}

interface PaymentRecord {
  id: string;
  applicationId: string;
  purpose: string;
  amountInPaise: number;
  status: string;
  idempotencyKey: string;
  gatewayRef: string | null;
  settledAt: string | null;
  createdAt: string;
}

interface AllocationDetails {
  id: string;
  seatNumber: string;
  status: string;
  centreShift: {
    shiftCode: string;
    examDate: string;
    centre: { code: string; name: string; district: { code: string; name: string } };
  };
}

interface AdmitCardData {
  id: string;
  version: number;
  status: string;
  qrToken: string;
  generatedAt: string;
  centreCode: string;
  centreName: string;
  shiftCode: string;
  seatNumber: string;
  downloadUrl: string;
}

interface ObjectionItem {
  id: string;
  questionNumber: number;
  paymentId: string;
  claimText: string;
  status: string;
  refunded: boolean;
  createdAt: string;
}

async function computeSha256Hex(file: File): Promise<string> {
  const buffer = await file.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', buffer);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function CandidateApplicationsPanel({ session }: { session: UserSession }) {
  const [profile, setProfile] = useState<CandidateProfileData | null>(null);
  const [applications, setApplications] = useState<ExamApplicationItem[]>([]);
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [allocation, setAllocation] = useState<AllocationDetails | null>(null);
  const [admitCard, setAdmitCard] = useState<AdmitCardData | null>(null);
  const [pref1, setPref1] = useState('DIST-01');
  const [pref2, setPref2] = useState('DIST-02');
  const [pref3, setPref3] = useState('DIST-03');
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  async function loadAll() {
    setLoading(true);
    try {
      const [prof, apps, pays, alloc, card] = await Promise.all([
        apiRequest<CandidateProfileData>('app', '/api/v1/candidates/me', { token: session.token }).catch(() => null),
        apiRequest<{ items: ExamApplicationItem[] }>('app', '/api/v1/applications', { token: session.token }),
        apiRequest<{ items: PaymentRecord[] }>('pay', '/api/v1/payments', { token: session.token }).catch(() => ({ items: [] })),
        apiRequest<{ allocation: AllocationDetails | null }>('ops', '/api/v1/allocations/my', { token: session.token }).catch(() => ({ allocation: null })),
        apiRequest<AdmitCardData>('ops', '/api/v1/admit-cards/my', { token: session.token }).catch(() => null),
      ]);
      setProfile(prof);
      setApplications(apps.items);
      setPayments(pays.items);
      setAllocation(alloc.allocation);
      setAdmitCard(card);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadAll();
  }, [session.token]);

  async function handlePhotoUpload(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file || !profile) return;
    setError(null);
    setMessage(null);
    try {
      const checksum = await computeSha256Hex(file);
      const objectKey = `photos/${profile.id}/${Date.now()}-${file.name}`;
      await apiRequest('app', '/api/v1/candidates/photo', {
        method: 'PUT',
        token: session.token,
        body: { photoObjectKey: objectKey, photoChecksum: checksum },
      });
      setMessage('Photograph uploaded and checksum recorded. Any existing admit card will be reissued with priority.');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Photo upload failed');
    }
  }

  async function handleSubmitApplication(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setMessage(null);
    try {
      const created = await apiRequest<ExamApplicationItem>('app', '/api/v1/applications', {
        method: 'POST',
        token: session.token,
        body: {
          examCycleId: '11111111-1111-4111-8111-111111111111',
          districtPreferences: [pref1, pref2, pref3],
        },
      });
      setMessage(`Application ${created.applicationNumber} submitted (${created.paymentStatus}).`);
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to submit application');
    }
  }

  async function handlePayFee(app: ExamApplicationItem) {
    setError(null);
    setMessage(null);
    try {
      const payment = await apiRequest<PaymentRecord>('pay', '/api/v1/payments/initiate', {
        method: 'POST',
        token: session.token,
        body: {
          applicationId: app.id,
          purpose: 'EXAM_FEE',
          amountInPaise: app.feeAmountInPaise,
          idempotencyKey: `ui-pay-${app.id}`,
        },
      });
      setMessage(`Payment ${payment.id} initiated (${payment.status}). Waiting for gateway callback...`);
      setTimeout(() => void loadAll(), 700);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Payment initiation failed');
    }
  }

  const latestApp = applications[0] ?? null;
  const examPayment = payments.find((p) => p.purpose === 'EXAM_FEE') ?? null;

  const lifecycleSteps = [
    { label: '1. Registration & Photo', status: profile?.photoObjectKey ? 'COMPLETED' : 'PENDING' },
    { label: '2. Application', status: latestApp ? 'COMPLETED' : 'PENDING' },
    {
      label: '3. Fee Payment',
      status: latestApp
        ? latestApp.paymentStatus === 'PAID' || latestApp.paymentStatus === 'WAIVED'
          ? 'COMPLETED'
          : 'PENDING'
        : 'PENDING',
    },
    { label: '4. Seat Allocation', status: allocation ? 'COMPLETED' : 'PENDING' },
    { label: '5. Admit Card', status: admitCard ? 'COMPLETED' : 'PENDING' },
  ];

  return (
    <>
      <MetricStrip
        items={lifecycleSteps.map((s) => ({
          label: s.label,
          value: s.status === 'COMPLETED' ? 'Done' : 'Pending',
        }))}
      />

      {message ? (
        <div style={{ background: 'var(--ph-info-bg)', color: 'var(--ph-info-fg)', padding: '10px 14px', borderRadius: 'var(--ph-radius)', marginBottom: '14px', fontSize: '13px' }}>
          {message}
        </div>
      ) : null}
      {error ? (
        <div role="alert" style={{ background: 'var(--ph-error-bg)', color: 'var(--ph-error-fg)', padding: '10px 14px', borderRadius: 'var(--ph-radius)', marginBottom: '14px', fontSize: '13px' }}>
          {error}
        </div>
      ) : null}

      <Panel title="Candidate Profile & Photograph" description="Accessibility accommodations and fee-waiver eligibility are enforced during allocation and fee calculation.">
        {profile ? (
          <div style={{ display: 'grid', gap: '8px' }}>
            <div><strong>{profile.user.fullName}</strong> (<span className="ph-mono">{profile.user.email}</span>)</div>
            <div className="ph-tabular" style={{ fontSize: '13px', color: 'var(--ph-text-muted)' }}>
              DOB: {profile.dateOfBirth.slice(0, 10)} | Ground Floor: <strong>{profile.requiresGroundFloor ? 'Yes' : 'No'}</strong> | Scribe: <strong>{profile.requiresScribe ? 'Yes' : 'No'}</strong> | Fee Waiver: <strong>{profile.feeWaiverEligible ? 'Eligible (₹0)' : 'Standard (₹500)'}</strong>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '12px', flexWrap: 'wrap', marginTop: '4px' }}>
              <span className="ph-mono" style={{ fontSize: '12px' }}>
                Photo: {profile.photoObjectKey ? profile.photoObjectKey : 'Not uploaded yet'}
              </span>
              <label style={{ display: 'inline-block', padding: '5px 10px', border: '1px solid var(--ph-border)', borderRadius: 'var(--ph-radius)', cursor: 'pointer', fontSize: '12.5px', fontWeight: 600 }}>
                Upload / Replace Photo
                <input type="file" accept="image/*" onChange={handlePhotoUpload} style={{ display: 'none' }} />
              </label>
            </div>
          </div>
        ) : (
          <p style={{ color: 'var(--ph-text-muted)' }}>Loading profile...</p>
        )}
      </Panel>

      <Panel title="Examination Application (State Combined Recruitment 2026)" description="Select three distinct district preferences. Fee is automatically calculated from your waiver status.">
        <form onSubmit={handleSubmitApplication} style={{ display: 'flex', gap: '12px', flexWrap: 'wrap', alignItems: 'flex-end' }}>
          <label>
            <span style={{ display: 'block', fontSize: '12px', fontWeight: 600 }}>Preference 1</span>
            <input value={pref1} onChange={(e) => setPref1(e.target.value)} style={{ padding: '7px 10px', border: '1px solid var(--ph-border)', borderRadius: '4px' }} />
          </label>
          <label>
            <span style={{ display: 'block', fontSize: '12px', fontWeight: 600 }}>Preference 2</span>
            <input value={pref2} onChange={(e) => setPref2(e.target.value)} style={{ padding: '7px 10px', border: '1px solid var(--ph-border)', borderRadius: '4px' }} />
          </label>
          <label>
            <span style={{ display: 'block', fontSize: '12px', fontWeight: 600 }}>Preference 3</span>
            <input value={pref3} onChange={(e) => setPref3(e.target.value)} style={{ padding: '7px 10px', border: '1px solid var(--ph-border)', borderRadius: '4px' }} />
          </label>
          <PrimaryButton type="submit">Submit Application</PrimaryButton>
        </form>
      </Panel>

      <Panel
        title="Application & Fee Payment Receipt"
        actions={<SecondaryButton onClick={() => void loadAll()}>Refresh</SecondaryButton>}
      >
        {loading ? (
          <p>Loading applications...</p>
        ) : applications.length === 0 ? (
          <p style={{ color: 'var(--ph-text-muted)' }}>No applications submitted yet.</p>
        ) : (
          <div style={{ display: 'grid', gap: '14px' }}>
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--ph-border)', fontSize: '12px', color: 'var(--ph-text-muted)' }}>
                    <th style={{ padding: '8px 10px' }}>App #</th>
                    <th style={{ padding: '8px 10px' }}>District Preferences</th>
                    <th style={{ padding: '8px 10px' }}>Payable</th>
                    <th style={{ padding: '8px 10px' }}>Payment</th>
                    <th style={{ padding: '8px 10px' }}>Application</th>
                    <th style={{ padding: '8px 10px' }}>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {applications.map((app) => (
                    <tr key={app.id} style={{ borderBottom: '1px solid var(--ph-border)' }}>
                      <td className="ph-mono ph-tabular" style={{ padding: '10px' }}>{app.applicationNumber}</td>
                      <td style={{ padding: '10px' }}>{`${app.districtPref1}, ${app.districtPref2}, ${app.districtPref3}`}</td>
                      <td className="ph-tabular" style={{ padding: '10px' }}>₹{(app.feeAmountInPaise / 100).toFixed(2)}</td>
                      <td style={{ padding: '10px' }}><StatusBadge status={app.paymentStatus} /></td>
                      <td style={{ padding: '10px' }}><StatusBadge status={app.status} /></td>
                      <td style={{ padding: '10px' }}>
                        {app.paymentStatus === 'PENDING' ? (
                          <PrimaryButton onClick={() => void handlePayFee(app)}>Pay ₹{(app.feeAmountInPaise / 100).toFixed(0)}</PrimaryButton>
                        ) : (
                          <span style={{ color: 'var(--ph-text-muted)', fontSize: '12px' }}>Settled</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {examPayment ? (
              <div style={{ background: 'var(--ph-surface-muted)', padding: '12px 14px', borderRadius: 'var(--ph-radius)', fontSize: '13px' }}>
                <strong>Transaction Receipt</strong> — Payment ID: <span className="ph-mono">{examPayment.id}</span> | Gateway Ref: <span className="ph-mono">{examPayment.gatewayRef ?? 'Pending'}</span> | Status: <StatusBadge status={examPayment.status} />
              </div>
            ) : null}
          </div>
        )}
      </Panel>
    </>
  );
}

export function CandidateAdmitCardAndResultPanel({ session }: { session: UserSession }) {
  const [allocation, setAllocation] = useState<AllocationDetails | null>(null);
  const [card, setCard] = useState<AdmitCardData | null>(null);
  const [cardError, setCardError] = useState<string | null>(null);
  const [qrVerifyResult, setQrVerifyResult] = useState<{ valid: boolean; status?: string; centreCode?: string; shiftCode?: string } | null>(null);
  const [objections, setObjections] = useState<ObjectionItem[]>([]);
  const [questionNumber, setQuestionNumber] = useState('1');
  const [claimText, setClaimText] = useState('');
  const [objMsg, setObjMsg] = useState<string | null>(null);
  const [resultData, setResultData] = useState<{
    revisionNumber: number;
    rawMarks: string;
    normalisedMarks: string;
    meritRank: number;
    previousMarks: string | null;
  } | null>(null);

  async function loadAll() {
    const [allocRes, cardRes, objRes] = await Promise.all([
      apiRequest<{ allocation: AllocationDetails | null }>('ops', '/api/v1/allocations/my', { token: session.token }).catch(() => ({ allocation: null })),
      apiRequest<AdmitCardData>('ops', '/api/v1/admit-cards/my', { token: session.token }).catch((err) => {
        setCardError(err instanceof Error ? err.message : 'No admit card issued yet');
        return null;
      }),
      apiRequest<{ items: ObjectionItem[] }>('assess', '/api/v1/objections', { token: session.token }).catch(() => ({ items: [] })),
    ]);
    setAllocation(allocRes.allocation);
    if (cardRes) {
      setCard(cardRes);
      setCardError(null);
    }
    setObjections(objRes.items);

    if (session.user.candidateId) {
      await apiRequest<{ result: typeof resultData }>('results', `/api/v1/results/lookup/${session.user.candidateId}`)
        .then((r) => setResultData(r.result))
        .catch(() => setResultData(null));
    }
  }

  useEffect(() => {
    void loadAll();
  }, [session.token, session.user.candidateId]);

  async function downloadPdf() {
    if (!card) return;
    const res = await fetch('/svc/ops/api/v1/admit-cards/my/pdf', {
      headers: { authorization: `Bearer ${session.token}` },
    });
    if (!res.ok) return;
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    window.open(url, '_blank', 'noopener,noreferrer');
  }

  async function verifyQr() {
    if (!card) return;
    const res = await apiRequest<{ valid: boolean; status?: string; centreCode?: string; shiftCode?: string }>(
      'ops',
      `/api/v1/admit-cards/verify?token=${encodeURIComponent(card.qrToken)}`,
    );
    setQrVerifyResult(res);
  }

  async function handleFileObjection(e: FormEvent) {
    e.preventDefault();
    setObjMsg(null);
    try {
      const payment = await apiRequest<{ id: string }>('pay', '/api/v1/payments/initiate', {
        method: 'POST',
        token: session.token,
        body: {
          applicationId: crypto.randomUUID(),
          purpose: 'OBJECTION_FEE',
          amountInPaise: 10_000,
          idempotencyKey: `ui-obj-${session.user.candidateId}-${questionNumber}-${Date.now()}`,
        },
      });
      await apiRequest('assess', '/api/v1/objections', {
        method: 'POST',
        token: session.token,
        body: {
          examCycleId: '11111111-1111-4111-8111-111111111111',
          shiftId: '22222222-2222-4222-8222-222222222222',
          questionNumber: Number(questionNumber),
          paymentId: payment.id,
          claimText,
        },
      });
      setClaimText('');
      setObjMsg('₹100 objection fee paid and objection filed.');
      await loadAll();
    } catch (err) {
      setObjMsg(err instanceof Error ? err.message : 'Failed to file objection');
    }
  }

  return (
    <>
      <Panel title="Centre & Shift Allocation" actions={<SecondaryButton onClick={() => void loadAll()}>Refresh</SecondaryButton>}>
        {allocation ? (
          <div style={{ display: 'grid', gap: '6px' }}>
            <div>Status: <StatusBadge status={allocation.status} /></div>
            <div>Centre: <strong>{allocation.centreShift.centre.code} — {allocation.centreShift.centre.name}</strong> ({allocation.centreShift.centre.district.name})</div>
            <div className="ph-tabular">Shift: <strong>{allocation.centreShift.shiftCode}</strong> | Date: <strong>{allocation.centreShift.examDate}</strong> | Seat: <span className="ph-mono">{allocation.seatNumber}</span></div>
          </div>
        ) : (
          <p style={{ color: 'var(--ph-text-muted)' }}>Seat allocation has not been run for your application yet.</p>
        )}
      </Panel>

      <Panel title="Admit Card & QR Verification" description="Generated asynchronously by admit-card-worker and stored in private MinIO storage.">
        {card ? (
          <div style={{ display: 'grid', gap: '8px' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
              <StatusBadge status={card.status} />
              <span className="ph-mono">Version {card.version}</span>
            </div>
            <div>Centre: <strong>{card.centreCode} — {card.centreName}</strong> (Shift {card.shiftCode}, Seat <span className="ph-mono">{card.seatNumber}</span>)</div>
            <div>QR Token: <span className="ph-mono">{card.qrToken}</span></div>
            <div style={{ display: 'flex', gap: '12px', alignItems: 'center', marginTop: '6px', flexWrap: 'wrap' }}>
              <PrimaryButton onClick={() => void downloadPdf()}>
                Download / Preview Official PDF
              </PrimaryButton>
              <SecondaryButton onClick={() => void verifyQr()}>Verify QR Token</SecondaryButton>
              {qrVerifyResult ? (
                <span style={{ fontSize: '13px', fontWeight: 600, color: qrVerifyResult.valid ? 'var(--ph-success-fg)' : 'var(--ph-error-fg)' }}>
                  {qrVerifyResult.valid ? `VALID (${qrVerifyResult.centreCode} / ${qrVerifyResult.shiftCode})` : `INVALID (${qrVerifyResult.status ?? 'REJECTED'})`}
                </span>
              ) : null}
            </div>
          </div>
        ) : (
          <p style={{ color: 'var(--ph-text-muted)' }}>{cardError ?? 'Not issued yet.'}</p>
        )}
      </Panel>

      <Panel title="Answer-Key Objections (₹100 Refundable if Upheld)">
        <form onSubmit={handleFileObjection} style={{ display: 'flex', gap: '10px', flexWrap: 'wrap', alignItems: 'flex-end', marginBottom: '12px' }}>
          <label>
            <span style={{ display: 'block', fontSize: '12px', fontWeight: 600 }}>Question #</span>
            <input type="number" min={1} max={150} value={questionNumber} onChange={(e) => setQuestionNumber(e.target.value)} style={{ width: '90px', padding: '7px 10px', border: '1px solid var(--ph-border)', borderRadius: '4px' }} />
          </label>
          <label style={{ flex: 1, minWidth: '220px' }}>
            <span style={{ display: 'block', fontSize: '12px', fontWeight: 600 }}>Supporting Claim</span>
            <input required minLength={5} value={claimText} onChange={(e) => setClaimText(e.target.value)} placeholder="Explain why the provisional option is incorrect" style={{ width: '100%', padding: '7px 10px', border: '1px solid var(--ph-border)', borderRadius: '4px' }} />
          </label>
          <PrimaryButton type="submit">Pay ₹100 &amp; File Objection</PrimaryButton>
        </form>
        {objMsg ? <p style={{ fontSize: '13px', color: 'var(--ph-info-fg)' }}>{objMsg}</p> : null}
        {objections.length > 0 ? (
          <table style={{ width: '100%', borderCollapse: 'collapse', textAlign: 'left' }}>
            <thead>
              <tr style={{ borderBottom: '1px solid var(--ph-border)', fontSize: '12px', color: 'var(--ph-text-muted)' }}>
                <th style={{ padding: '6px 8px' }}>Q#</th>
                <th style={{ padding: '6px 8px' }}>Claim</th>
                <th style={{ padding: '6px 8px' }}>Status</th>
                <th style={{ padding: '6px 8px' }}>₹100 Refund</th>
              </tr>
            </thead>
            <tbody>
              {objections.map((o) => (
                <tr key={o.id} style={{ borderBottom: '1px solid var(--ph-border)' }}>
                  <td className="ph-tabular" style={{ padding: '8px' }}>Q{o.questionNumber}</td>
                  <td style={{ padding: '8px' }}>{o.claimText}</td>
                  <td style={{ padding: '8px' }}><StatusBadge status={o.status} /></td>
                  <td style={{ padding: '8px' }}>{o.refunded ? 'REFUNDED' : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : null}
      </Panel>

      <Panel title="Published Examination Result" description="Served from the independent Redis/PostgreSQL result read model.">
        {resultData ? (
          <div className="ph-tabular" style={{ display: 'grid', gap: '6px' }}>
            <div>Revision: <strong>v{resultData.revisionNumber}</strong></div>
            <div>Raw Marks: <strong>{resultData.rawMarks}</strong></div>
            <div>Normalised Marks: <strong>{resultData.normalisedMarks}</strong></div>
            <div>Merit Rank: <strong>#{resultData.meritRank}</strong></div>
            {resultData.previousMarks ? (
              <div style={{ color: 'var(--ph-text-muted)' }}>Previous Revision Marks: {resultData.previousMarks} (Updated after revision)</div>
            ) : null}
          </div>
        ) : (
          <p style={{ color: 'var(--ph-text-muted)' }}>Results have not been published for your account yet.</p>
        )}
      </Panel>
    </>
  );
}
