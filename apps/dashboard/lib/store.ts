import { Redis } from "@upstash/redis";
import { Store } from "@upstash/box-gateway";

export function getStore(): Store {
  return new Store(Redis.fromEnv() as unknown as ConstructorParameters<typeof Store>[0]);
}
