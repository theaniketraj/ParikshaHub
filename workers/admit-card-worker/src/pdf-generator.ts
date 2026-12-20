export interface AdmitCardPdfInput {
  admitCardId: string;
  candidateId: string;
  centreCode: string;
  centreName: string;
  shiftCode: string;
  examDate: string;
  seatNumber: string;
  version: number;
  qrToken: string;
}

function escapePdfText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

/**
 * Generates a compact, standards-compliant PDF 1.4 document with zero native binary dependencies.
 */
export function buildAdmitCardPdfBuffer(input: AdmitCardPdfInput): Buffer {
  const lines = [
    'PARIKSHAHUB - OFFICIAL ADMIT CARD',
    `Card ID: ${input.admitCardId} (Version ${input.version})`,
    `Candidate ID: ${input.candidateId}`,
    `Centre: ${input.centreCode} - ${input.centreName}`,
    `Shift: ${input.shiftCode} | Date: ${input.examDate}`,
    `Seat Number: ${input.seatNumber}`,
    `QR Verification Token: ${input.qrToken}`,
  ];

  const textOps = lines
    .map((line, idx) => `1 0 0 1 50 ${740 - idx * 24} Tm (${escapePdfText(line)}) Tj`)
    .join('\n');

  const streamContent = `BT\n/F1 12 Tf\n${textOps}\nET\n`;
  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${Buffer.byteLength(streamContent, 'utf8')} >>\nstream\n${streamContent}endstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }

  const xrefOffset = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i < offsets.length; i += 1) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return Buffer.from(pdf, 'utf8');
}
