'use strict';

require('dotenv').config();

const config = {
  app: {
    port: parseInt(process.env.APP_PORT, 10) || 8000,
    nodeEnv: process.env.NODE_ENV || 'development',
  },
  redis: {
    host: process.env.REDIS_HOST || 'localhost',
    port: parseInt(process.env.REDIS_PORT, 10) || 6379,
    password: process.env.REDIS_PASSWORD || undefined,
    retryStrategy: (times) => Math.min(times * 50, 2000),
    maxRetriesPerRequest: 3,
    enableReadyCheck: true,
    lazyConnect: false,
  },
  cache: {
    ttlSeconds: parseInt(process.env.CACHE_TTL_SECONDS, 10) || 300,
  },
  rateLimit: {
    windowSeconds: parseInt(process.env.RATE_LIMIT_WINDOW_SECONDS, 10) || 60,
    maxRequests: parseInt(process.env.RATE_LIMIT_MAX_REQUESTS, 10) || 5,
  },
  circuitBreaker: {
    failureThreshold: parseInt(process.env.CIRCUIT_BREAKER_FAILURE_THRESHOLD, 10) || 3,
    resetTimeoutSeconds: parseInt(process.env.CIRCUIT_BREAKER_RESET_TIMEOUT_SECONDS, 10) || 30,
  },
  externalService: {
    failureRate: parseFloat(process.env.EXTERNAL_SERVICE_FAILURE_RATE) || 0.3,
  },
};

module.exports = config;
