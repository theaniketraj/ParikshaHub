import type { OutboxRecord, OutboxStore } from '@parikshahub/configuration';
import { Prisma, type PrismaClient } from '../generated/prisma/index.js';

interface RawOutboxRow {
  id: string;
  event_id: string;
  event_type: string;
  event_version: number;
  routing_key: string;
  aggregate_id: string;
  correlation_id: string;
  causation_id: string | null;
  payload: unknown;
  occurred_at: Date;
  priority: number | null;
}

export class PrismaOutboxStore implements OutboxStore {
  constructor(private readonly prisma: PrismaClient) {}

  async claimPendingBatch(limit: number): Promise<OutboxRecord[]> {
    const rows = await this.prisma.$queryRaw<RawOutboxRow[]>(Prisma.sql`
      SELECT id, event_id, event_type, event_version, routing_key, aggregate_id,
             correlation_id, causation_id, payload, occurred_at, priority
      FROM outbox_events
      WHERE status IN ('PENDING', 'FAILED')
        AND next_attempt_at <= NOW()
      ORDER BY occurred_at ASC
      LIMIT ${limit}
      FOR UPDATE SKIP LOCKED
    `);

    return rows.map((row) => ({
      id: row.id,
      eventId: row.event_id,
      eventType: row.event_type,
      eventVersion: row.event_version,
      routingKey: row.routing_key,
      aggregateId: row.aggregate_id,
      correlationId: row.correlation_id,
      causationId: row.causation_id,
      payload: row.payload as Record<string, unknown>,
      occurredAt: new Date(row.occurred_at),
      priority: row.priority,
    }));
  }

  async markPublished(id: string): Promise<void> {
    await this.prisma.outboxEvent.update({
      where: { id },
      data: {
        status: 'PUBLISHED',
        publishedAt: new Date(),
      },
    });
  }

  async markFailed(id: string, errorMessage: string, nextAttemptAt: Date): Promise<void> {
    await this.prisma.outboxEvent.update({
      where: { id },
      data: {
        status: 'FAILED',
        attempts: { increment: 1 },
        errorMessage,
        nextAttemptAt,
      },
    });
  }
}
