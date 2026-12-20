import { randomBytes, randomUUID, scrypt } from 'node:crypto';
import { promisify } from 'node:util';
import type { UserRole } from '@parikshahub/shared-types';

const scryptAsync = promisify(scrypt);

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString('hex');
  const derived = (await scryptAsync(password, salt, 64)) as Buffer;
  return `${salt}:${derived.toString('hex')}`;
}

export interface DemoAccountSpec {
  email: string;
  password: string;
  role: UserRole;
  fullName: string;
}

export const DEMO_ACCOUNTS: DemoAccountSpec[] = [
  { email: 'candidate@parikshahub.local', password: 'DemoPassword!2026', role: 'CANDIDATE', fullName: 'Aarav Demo Candidate' },
  { email: 'admin@parikshahub.local', password: 'DemoPassword!2026', role: 'BOARD_ADMIN', fullName: 'Board Administrator' },
  { email: 'controller@parikshahub.local', password: 'DemoPassword!2026', role: 'CONTROLLER_OF_EXAMS', fullName: 'Controller of Examinations' },
  { email: 'finance@parikshahub.local', password: 'DemoPassword!2026', role: 'FINANCE', fullName: 'Finance Officer' },
  { email: 'expert@parikshahub.local', password: 'DemoPassword!2026', role: 'SUBJECT_EXPERT', fullName: 'Subject Expert' },
  { email: 'scanhub@parikshahub.local', password: 'DemoPassword!2026', role: 'SCAN_HUB_OPERATOR', fullName: 'Scanning Hub Operator' },
  { email: 'itops@parikshahub.local', password: 'DemoPassword!2026', role: 'IT_OPERATOR', fullName: 'IT & Notification Operator' },
  { email: 'department@parikshahub.local', password: 'DemoPassword!2026', role: 'RECRUITING_DEPARTMENT', fullName: 'Recruiting Department Nodal' },
  { email: 'helpdesk@parikshahub.local', password: 'DemoPassword!2026', role: 'CANDIDATE_HELPDESK', fullName: 'Candidate Helpdesk' },
];

const SYNTHETIC_CANDIDATES = [
  { email: 'meera.sharma@parikshahub.local', fullName: 'Meera Sharma', dob: '1998-03-18', groundFloor: true, scribe: false, waived: false, paymentStatus: 'PAID', status: 'CONFIRMED' },
  { email: 'rohan.verma@parikshahub.local', fullName: 'Rohan Verma', dob: '1999-07-22', groundFloor: false, scribe: true, waived: true, paymentStatus: 'WAIVED', status: 'CONFIRMED' },
  { email: 'ananya.iyer@parikshahub.local', fullName: 'Ananya Iyer', dob: '1997-11-05', groundFloor: false, scribe: false, waived: false, paymentStatus: 'PENDING', status: 'SUBMITTED' },
  { email: 'kabir.patel@parikshahub.local', fullName: 'Kabir Patel', dob: '2000-01-12', groundFloor: true, scribe: true, waived: false, paymentStatus: 'PAID', status: 'CONFIRMED' },
];

async function main(): Promise<void> {
  const prismaModule = await import('../../../services/application-service/generated/prisma/index.js');
  const prisma = new prismaModule.PrismaClient();
  await prisma.$connect();

  const defaultCycleId = '11111111-1111-4111-8111-111111111111';

  for (const account of DEMO_ACCOUNTS) {
    const existing = await prisma.user.findUnique({ where: { email: account.email } });
    if (existing) continue;

    const passwordHash = await hashPassword(account.password);
    const user = await prisma.user.create({
      data: {
        email: account.email,
        passwordHash,
        role: account.role,
        fullName: account.fullName,
      },
    });

    if (account.role === 'CANDIDATE') {
      await prisma.candidateProfile.create({
        data: {
          userId: user.id,
          dateOfBirth: new Date('1999-05-14'),
          requiresGroundFloor: false,
          requiresScribe: false,
          feeWaiverEligible: false,
        },
      });
    }
  }

  let seq = 100;
  for (const cand of SYNTHETIC_CANDIDATES) {
    seq += 1;
    const existing = await prisma.user.findUnique({ where: { email: cand.email } });
    if (existing) continue;

    const passwordHash = await hashPassword('DemoPassword!2026');
    const user = await prisma.user.create({
      data: {
        email: cand.email,
        passwordHash,
        role: 'CANDIDATE',
        fullName: cand.fullName,
      },
    });

    const profile = await prisma.candidateProfile.create({
      data: {
        userId: user.id,
        dateOfBirth: new Date(cand.dob),
        requiresGroundFloor: cand.groundFloor,
        requiresScribe: cand.scribe,
        feeWaiverEligible: cand.waived,
      },
    });

    await prisma.examApplication.create({
      data: {
        candidateId: profile.id,
        examCycleId: defaultCycleId,
        applicationNumber: `PH-2026-SEED-${seq}`,
        districtPref1: 'DIST-01',
        districtPref2: 'DIST-02',
        districtPref3: 'DIST-03',
        feeAmountInPaise: cand.waived ? 0 : 50_000,
        paymentStatus: cand.paymentStatus,
        status: cand.status,
        appliedAt: new Date(Date.now() - seq * 60_000),
      },
    });
  }

  // Seed default districts & centres in exam_ops_db if EXAM_OPS_DATABASE_URL is available
  try {
    const opsUrl =
      process.env['EXAM_OPS_DATABASE_URL'] ??
      process.env['DATABASE_URL']?.replace('/application_db', '/exam_ops_db');
    if (opsUrl) {
      const opsMod = await import('../../../services/exam-operations-service/generated/prisma/index.js');
      const opsPrisma = new opsMod.PrismaClient({ datasources: { db: { url: opsUrl } } });
      await opsPrisma.$connect();

      const districts = [
        { code: 'DIST-01', name: 'Central Capital District' },
        { code: 'DIST-02', name: 'North Industrial District' },
        { code: 'DIST-03', name: 'South Coastal District' },
      ];
      for (const d of districts) {
        await opsPrisma.district.upsert({
          where: { code: d.code },
          update: { name: d.name },
          create: d,
        });
      }

      const d1 = await opsPrisma.district.findUnique({ where: { code: 'DIST-01' } });
      const d2 = await opsPrisma.district.findUnique({ where: { code: 'DIST-02' } });
      if (d1 && d2) {
        const centres = [
          { code: 'CTR-101', name: 'Govt Model Science College', districtId: d1.id, hasGroundFloor: true, supportsScribe: true, cap: 120 },
          { code: 'CTR-102', name: 'City Polytechnic Institute', districtId: d1.id, hasGroundFloor: false, supportsScribe: false, cap: 90 },
          { code: 'CTR-201', name: 'North District Engineering Hub', districtId: d2.id, hasGroundFloor: true, supportsScribe: false, cap: 150 },
        ];
        for (const c of centres) {
          const existing = await opsPrisma.examCentre.findUnique({ where: { code: c.code } });
          if (!existing) {
            await opsPrisma.examCentre.create({
              data: {
                code: c.code,
                name: c.name,
                districtId: c.districtId,
                hasGroundFloor: c.hasGroundFloor,
                supportsScribe: c.supportsScribe,
                shifts: {
                  create: [
                    { shiftCode: 'S1', examDate: '2026-12-20', totalCapacity: c.cap },
                    { shiftCode: 'S2', examDate: '2026-12-20', totalCapacity: c.cap },
                  ],
                },
              },
            });
          }
        }
      }
      await opsPrisma.$disconnect();
    }
  } catch (err) {
    console.warn('Skipping exam_ops_db seed:', err instanceof Error ? err.message : err);
  }

  console.log(`Seeded ${DEMO_ACCOUNTS.length} demo accounts + ${SYNTHETIC_CANDIDATES.length} synthetic candidates + districts/centres (idempotent).`);
  void randomUUID;
  await prisma.$disconnect();
}

void main();
