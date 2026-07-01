import type { RoutingConfig, TaskRecord } from "./types";

export interface RedisLike {
  set(k: string, v: unknown): Promise<unknown>;
  get<T>(k: string): Promise<T | null>;
  lpush(k: string, ...v: unknown[]): Promise<number>;
  lrange<T>(k: string, start: number, stop: number): Promise<T[]>;
}

export class Store {
  private readonly recordsKey: string;
  private readonly routingKey: string;

  constructor(private readonly redis: RedisLike, opts: { prefix?: string } = {}) {
    const prefix = opts.prefix ?? "box-gateway";
    this.recordsKey = `${prefix}:records`;
    this.routingKey = `${prefix}:routing`;
  }

  async saveRecord(record: TaskRecord): Promise<void> {
    // @upstash/redis serializes the object for us — do not stringify.
    await this.redis.lpush(this.recordsKey, record);
  }

  async listRecords(limit = 100): Promise<TaskRecord[]> {
    return this.redis.lrange<TaskRecord>(this.recordsKey, 0, limit - 1);
  }

  async getRouting(): Promise<RoutingConfig | null> {
    return this.redis.get<RoutingConfig>(this.routingKey);
  }

  async setRouting(config: RoutingConfig): Promise<void> {
    await this.redis.set(this.routingKey, config);
  }
}
