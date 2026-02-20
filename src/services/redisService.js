'use strict';

const Redis = require('ioredis');
const config = require('../config');
const logger = require('../config/logger');

let redisClient = null;

/**
 * Creates and returns a singleton Redis connection using ioredis.
 * Uses a connection pool via maxRetriesPerRequest and lazyConnect=false.
 */
function getRedisClient() {
    if (redisClient) return redisClient;

    const options = {
        host: config.redis.host,
        port: config.redis.port,
        retryStrategy: config.redis.retryStrategy,
        maxRetriesPerRequest: config.redis.maxRetriesPerRequest,
        enableReadyCheck: config.redis.enableReadyCheck,
        lazyConnect: config.redis.lazyConnect,
    };

    if (config.redis.password) {
        options.password = config.redis.password;
    }

    redisClient = new Redis(options);

    redisClient.on('connect', () => logger.info('Redis client connected'));
    redisClient.on('ready', () => logger.info('Redis client ready'));
    redisClient.on('error', (err) => logger.error('Redis client error', { error: err.message }));
    redisClient.on('close', () => logger.warn('Redis connection closed'));
    redisClient.on('reconnecting', () => logger.info('Redis client reconnecting'));

    return redisClient;
}

/**
 * Ping Redis to check connection health.
 * @returns {Promise<boolean>}
 */
async function pingRedis() {
    try {
        const client = getRedisClient();
        const response = await client.ping();
        return response === 'PONG';
    } catch (err) {
        logger.error('Redis ping failed', { error: err.message });
        return false;
    }
}

/**
 * Gracefully disconnect the Redis client.
 */
async function disconnectRedis() {
    if (redisClient) {
        await redisClient.quit();
        redisClient = null;
        logger.info('Redis client disconnected');
    }
}

module.exports = { getRedisClient, pingRedis, disconnectRedis };
