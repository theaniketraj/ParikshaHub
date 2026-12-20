import { spawn } from 'node:child_process';

const baseEnv = {
  ...process.env,
  RABBITMQ_URL: process.env['RABBITMQ_URL'] ?? 'amqp://parikshahub:parikshahub@localhost:5672',
  REDIS_URL: process.env['REDIS_URL'] ?? 'redis://localhost:6379',
  MINIO_ENDPOINT: process.env['MINIO_ENDPOINT'] ?? 'http://localhost:9000',
  MINIO_ROOT_USER: process.env['MINIO_ROOT_USER'] ?? 'parikshahub',
  MINIO_ROOT_PASSWORD: process.env['MINIO_ROOT_PASSWORD'] ?? 'parikshahub123',
};

const processes = [
  { name: 'payment-gateway', cmd: 'node', args: ['simulators/payment-gateway/dist/index.js'], env: { PORT: '4001', DATABASE_URL: 'unused' } },
  { name: 'sms-vendor', cmd: 'node', args: ['simulators/sms-vendor/dist/index.js'], env: { PORT: '4002', DATABASE_URL: 'unused' } },
  { name: 'whatsapp-vendor', cmd: 'node', args: ['simulators/whatsapp-vendor/dist/index.js'], env: { PORT: '4003', DATABASE_URL: 'unused' } },
  { name: 'scanning-hub', cmd: 'node', args: ['simulators/scanning-hub/dist/index.js'], env: { PORT: '4004', DATABASE_URL: 'unused' } },
  { name: 'department-endpoint', cmd: 'node', args: ['simulators/department-endpoint/dist/index.js'], env: { PORT: '4005', DATABASE_URL: 'unused' } },
  { name: 'application-service', cmd: 'node', args: ['services/application-service/dist/index.js'], env: { PORT: '3001', DATABASE_URL: 'postgresql://parikshahub:parikshahub@localhost:5432/application_db' } },
  { name: 'payment-service', cmd: 'node', args: ['services/payment-service/dist/index.js'], env: { PORT: '3002', DATABASE_URL: 'postgresql://parikshahub:parikshahub@localhost:5432/payment_db' } },
  { name: 'exam-operations-service', cmd: 'node', args: ['services/exam-operations-service/dist/index.js'], env: { PORT: '3003', DATABASE_URL: 'postgresql://parikshahub:parikshahub@localhost:5432/exam_ops_db' } },
  { name: 'assessment-service', cmd: 'node', args: ['services/assessment-service/dist/index.js'], env: { PORT: '3004', DATABASE_URL: 'postgresql://parikshahub:parikshahub@localhost:5432/assessment_db' } },
  { name: 'results-service', cmd: 'node', args: ['services/results-service/dist/index.js'], env: { PORT: '3005', DATABASE_URL: 'postgresql://parikshahub:parikshahub@localhost:5432/results_db' } },
  { name: 'integration-service', cmd: 'node', args: ['services/integration-service/dist/index.js'], env: { PORT: '3006', DATABASE_URL: 'postgresql://parikshahub:parikshahub@localhost:5432/integration_db' } },
  { name: 'admit-card-worker', cmd: 'node', args: ['workers/admit-card-worker/dist/index.js'], env: { DATABASE_URL: 'postgresql://parikshahub:parikshahub@localhost:5432/exam_ops_db' } },
  { name: 'scoring-worker', cmd: 'node', args: ['workers/scoring-worker/dist/index.js'], env: { DATABASE_URL: 'postgresql://parikshahub:parikshahub@localhost:5432/assessment_db' } },
  { name: 'web', cmd: 'pnpm', args: ['--filter', '@parikshahub/web', 'dev'], env: {} },
];

const children = processes.map((p) => {
  const child = spawn(p.cmd, p.args, {
    env: { ...baseEnv, ...p.env },
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  child.on('exit', (code) => {
    if (code !== null && code !== 0) {
      console.error(`[dev-all] ${p.name} exited with code ${code}`);
    }
  });
  return child;
});

function shutdown() {
  for (const child of children) {
    if (!child.killed) {
      child.kill('SIGTERM');
    }
  }
  process.exit(0);
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
