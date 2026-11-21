import { Queue } from 'bullmq';
import { Redis } from 'ioredis'; // <-- Ubah baris ini (tambahkan kurung kurawal)

const redisConnection = new Redis({ 
  host: process.env.REDIS_HOST || '127.0.0.1', 
  port: Number(process.env.REDIS_PORT) || 6379,
  maxRetriesPerRequest: null // <-- Tambahan Wajib untuk BullMQ
});

// Buat antrean khusus notifikasi WhatsApp
export const waNotificationQueue = new Queue('wa-notifications', {
  connection: redisConnection,
});