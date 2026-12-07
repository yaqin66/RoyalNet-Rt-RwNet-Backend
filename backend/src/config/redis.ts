import IORedis from 'ioredis';
import { redisConnection } from './env';
import { createLogger } from '../utils/logger';

const log = createLogger('redis');

/**
 * Shared Redis connection used for BullMQ.
 * `maxRetriesPerRequest: null` is required by BullMQ.
 */
export const redis = new IORedis({
  host: redisConnection.host,
  port: redisConnection.port,
  password: redisConnection.password,
  db: redisConnection.db,
  maxRetriesPerRequest: null,
  enableReadyCheck: false,
});

redis.on('error', (err) => {
  log.error('Koneksi Redis bermasalah', { error: err.message });
});
