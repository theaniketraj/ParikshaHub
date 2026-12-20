import amqp, { type Channel, type ChannelModel, type ConfirmChannel, type ConsumeMessage } from 'amqplib';
import {
  PARIKSHAHUB_DLQ_EXCHANGE,
  PARIKSHAHUB_EVENTS_EXCHANGE,
  PARIKSHAHUB_RETRY_EXCHANGE,
  parseEventEnvelope,
  type EventEnvelope,
} from '@parikshahub/event-contracts';
import { runWithCorrelationId, type Logger } from '@parikshahub/logging';

export interface QueueBindingOptions {
  queueName: string;
  routingKeys: string[];
  prefetch?: number;
  maxRetries?: number;
  baseRetryDelayMs?: number;
  maxPriority?: number;
}

export class RabbitMqClient {
  private connection: ChannelModel | null = null;
  private publishChannel: ConfirmChannel | null = null;
  private readonly channels: Channel[] = [];

  constructor(
    private readonly url: string,
    private readonly logger: Logger,
  ) {}

  async connect(): Promise<void> {
    if (this.connection) return;
    this.connection = await amqp.connect(this.url);
    this.connection.on('error', (err) => {
      this.logger.error({ err }, 'RabbitMQ connection error');
    });
    this.connection.on('close', () => {
      this.logger.warn('RabbitMQ connection closed');
      this.connection = null;
      this.publishChannel = null;
    });

    this.publishChannel = await this.connection.createConfirmChannel();
    await this.assertCoreExchanges(this.publishChannel);
  }

  private async assertCoreExchanges(ch: Channel): Promise<void> {
    await ch.assertExchange(PARIKSHAHUB_EVENTS_EXCHANGE, 'topic', { durable: true });
    await ch.assertExchange(PARIKSHAHUB_RETRY_EXCHANGE, 'direct', { durable: true });
    await ch.assertExchange(PARIKSHAHUB_DLQ_EXCHANGE, 'direct', { durable: true });
  }

  async publish(routingKey: string, event: EventEnvelope, priority?: number): Promise<void> {
    if (!this.publishChannel) {
      await this.connect();
    }
    const ch = this.publishChannel;
    if (!ch) {
      throw new Error('RabbitMQ publish channel unavailable');
    }

    const body = Buffer.from(JSON.stringify(event), 'utf8');
    await new Promise<void>((resolve, reject) => {
      ch.publish(
        PARIKSHAHUB_EVENTS_EXCHANGE,
        routingKey,
        body,
        {
          persistent: true,
          contentType: 'application/json',
          messageId: event.eventId,
          correlationId: event.correlationId,
          type: event.eventType,
          ...(priority !== undefined ? { priority } : {}),
        },
        (err) => {
          if (err) reject(err);
          else resolve();
        },
      );
    });
  }

  async ensureQueueBinding(options: QueueBindingOptions): Promise<void> {
    if (!this.connection) {
      await this.connect();
    }
    const ch = this.publishChannel;
    if (!ch) {
      throw new Error('RabbitMQ publish channel unavailable');
    }

    await ch.assertQueue(options.queueName, {
      durable: true,
      ...(options.maxPriority ? { arguments: { 'x-max-priority': options.maxPriority } } : {}),
    });

    for (const rk of options.routingKeys) {
      await ch.bindQueue(options.queueName, PARIKSHAHUB_EVENTS_EXCHANGE, rk);
    }
  }

  async consume(
    options: QueueBindingOptions,
    handler: (event: EventEnvelope, msg: ConsumeMessage) => Promise<void>,
  ): Promise<void> {
    if (!this.connection) {
      await this.connect();
    }
    const conn = this.connection;
    if (!conn) {
      throw new Error('RabbitMQ connection unavailable');
    }

    const ch = await conn.createChannel();
    this.channels.push(ch);
    await this.assertCoreExchanges(ch);

    const maxRetries = options.maxRetries ?? 5;
    const baseRetryDelayMs = options.baseRetryDelayMs ?? 1000;
    const prefetch = options.prefetch ?? 10;

    const retryQueue = `${options.queueName}.retry`;
    const dlqQueue = `${options.queueName}.dlq`;

    await ch.assertQueue(dlqQueue, { durable: true });
    await ch.bindQueue(dlqQueue, PARIKSHAHUB_DLQ_EXCHANGE, options.queueName);

    await ch.assertQueue(retryQueue, {
      durable: true,
      arguments: {
        'x-dead-letter-exchange': PARIKSHAHUB_EVENTS_EXCHANGE,
      },
    });
    await ch.bindQueue(retryQueue, PARIKSHAHUB_RETRY_EXCHANGE, options.queueName);

    await ch.assertQueue(options.queueName, {
      durable: true,
      ...(options.maxPriority ? { arguments: { 'x-max-priority': options.maxPriority } } : {}),
    });

    for (const rk of options.routingKeys) {
      await ch.bindQueue(options.queueName, PARIKSHAHUB_EVENTS_EXCHANGE, rk);
    }

    await ch.prefetch(prefetch);

    await ch.consume(options.queueName, async (msg) => {
      if (!msg) return;

      let parsedEvent: EventEnvelope;
      try {
        const raw = JSON.parse(msg.content.toString('utf8')) as unknown;
        parsedEvent = parseEventEnvelope(raw);
      } catch (err) {
        this.logger.error({ err, queue: options.queueName }, 'Malformed event payload; routing directly to DLQ');
        ch.publish(PARIKSHAHUB_DLQ_EXCHANGE, options.queueName, msg.content, {
          persistent: true,
          headers: { ...(msg.properties.headers ?? {}), 'x-dlq-reason': 'validation_failed' },
        });
        ch.ack(msg);
        return;
      }

      const retryCount = Number(msg.properties.headers?.['x-retry-count'] ?? 0);

      await runWithCorrelationId(parsedEvent.correlationId, async () => {
        try {
          await handler(parsedEvent, msg);
          ch.ack(msg);
        } catch (err) {
          this.logger.error(
            { err, eventId: parsedEvent.eventId, eventType: parsedEvent.eventType, retryCount, queue: options.queueName },
            'Consumer failed processing event',
          );

          if (retryCount >= maxRetries) {
            ch.publish(PARIKSHAHUB_DLQ_EXCHANGE, options.queueName, msg.content, {
              persistent: true,
              contentType: 'application/json',
              headers: {
                ...(msg.properties.headers ?? {}),
                'x-retry-count': retryCount,
                'x-dlq-reason': err instanceof Error ? err.message : 'max_retries_exceeded',
              },
            });
            ch.ack(msg);
            return;
          }

          const nextRetry = retryCount + 1;
          const delayMs = Math.min(baseRetryDelayMs * 2 ** retryCount, 60_000);
          ch.publish(PARIKSHAHUB_RETRY_EXCHANGE, options.queueName, msg.content, {
            persistent: true,
            contentType: 'application/json',
            expiration: String(delayMs),
            headers: {
              ...(msg.properties.headers ?? {}),
              'x-retry-count': nextRetry,
            },
          });
          ch.ack(msg);
        }
      });
    });
  }

  async isHealthy(): Promise<boolean> {
    return this.connection !== null && this.publishChannel !== null;
  }

  async close(): Promise<void> {
    for (const ch of this.channels) {
      await ch.close().catch(() => undefined);
    }
    if (this.publishChannel) {
      await this.publishChannel.close().catch(() => undefined);
    }
    if (this.connection) {
      await this.connection.close().catch(() => undefined);
    }
    this.connection = null;
    this.publishChannel = null;
  }
}

export interface OutboxRecord {
  id: string;
  eventId: string;
  eventType: string;
  eventVersion: number;
  routingKey: string;
  aggregateId: string;
  correlationId: string;
  causationId: string | null;
  payload: Record<string, unknown>;
  occurredAt: Date;
  priority: number | null;
}

export interface OutboxStore {
  claimPendingBatch(limit: number): Promise<OutboxRecord[]>;
  markPublished(id: string): Promise<void>;
  markFailed(id: string, errorMessage: string, nextAttemptAt: Date): Promise<void>;
}

export class OutboxPublisher {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly store: OutboxStore,
    private readonly broker: RabbitMqClient,
    private readonly logger: Logger,
    private readonly options: { pollIntervalMs?: number; batchSize?: number } = {},
  ) {}

  start(): void {
    if (this.timer) return;
    const interval = this.options.pollIntervalMs ?? 500;
    this.timer = setInterval(() => {
      void this.flushOnce();
    }, interval);
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  async flushOnce(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    let publishedCount = 0;

    try {
      const batch = await this.store.claimPendingBatch(this.options.batchSize ?? 50);
      for (const record of batch) {
        const envelope: EventEnvelope = {
          eventId: record.eventId,
          eventType: record.eventType,
          eventVersion: record.eventVersion,
          occurredAt: record.occurredAt.toISOString(),
          correlationId: record.correlationId,
          ...(record.causationId ? { causationId: record.causationId } : {}),
          aggregateId: record.aggregateId,
          payload: record.payload,
        };

        try {
          await this.broker.publish(record.routingKey, envelope, record.priority ?? undefined);
          await this.store.markPublished(record.id);
          publishedCount += 1;
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Unknown outbox publish error';
          const backoffMs = 2_000;
          await this.store.markFailed(record.id, msg, new Date(Date.now() + backoffMs));
          this.logger.warn({ err, outboxId: record.id, eventId: record.eventId }, 'Failed to publish outbox event');
        }
      }
    } finally {
      this.running = false;
    }

    return publishedCount;
  }
}
