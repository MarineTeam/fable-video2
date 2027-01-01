import { Redis } from '@upstash/redis';
import { monitorEnabled, recordQuery } from './monitor';

let client = null;
let rawClientForBackup = null;

// Query Monitor instrumentation: a transparent pass-through Proxy that times
// every Redis command and reports it via lib/monitor.js. Disabled (the
// default), this adds one cheap env-var check per call and nothing else —
// every existing `redis().foo(...)` call site across the app is untouched.
function instrument(rawClient) {
  return new Proxy(rawClient, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== 'function') return value;
      return function (...args) {
        if (!monitorEnabled()) return value.apply(target, args);
        const start = process.hrtime.bigint();
        const finish = () =>
          recordQuery(String(prop), Number(process.hrtime.bigint() - start) / 1e6);
        const result = value.apply(target, args);
        if (result && typeof result.then === 'function') {
          return result.finally(finish);
        }
        finish();
        return result;
      };
    },
  });
}

// Lazy so importing this module never requires env vars at build time.
// Supports both the Vercel Marketplace (KV_*) and native Upstash (UPSTASH_*)
// env var names.
export function redis() {
  if (!client) {
    const rawClient = new Redis({
      url: process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL,
      token: process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN,
    });
    client = instrument(rawClient);
  }
  return client;
}

// A second client that hands values back exactly as stored. The one above parses
// JSON and turns digit strings into numbers, which is right for the app and
// wrong for a backup: '007' must come back as '007'. Used only by
// lib/features/backup.js.
export function rawRedis() {
  if (!rawClientForBackup) {
    rawClientForBackup = new Redis({
      url: process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL,
      token: process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN,
      automaticDeserialization: false,
    });
  }
  return rawClientForBackup;
}

// Every key this app touches is namespaced under pvp:
export const k = (name) => `fable2:${name}`;
