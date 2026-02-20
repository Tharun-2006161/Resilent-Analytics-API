'use strict';

const logger = require('../config/logger');

/**
 * Read-through caching service backed by Redis.
 * Provides get/set and get-or-set (cache-aside) operations.
 */
class CacheService {
    /**
     * @param {import('ioredis').Redis} redisClient
     * @param {number} defaultTtlSeconds
     */
    constructor(redisClient, defaultTtlSeconds = 300) {
        this.redis = redisClient;
        this.defaultTtl = defaultTtlSeconds;
    }

    /**
     * Get a cached value by key. Returns parsed JSON or null if not found.
     * @param {string} key
     * @returns {Promise<any|null>}
     */
    async get(key) {
        try {
            const value = await this.redis.get(key);
            if (value === null) return null;
            return JSON.parse(value);
        } catch (err) {
            logger.warn('Cache get failed', { key, error: err.message });
            return null;
        }
    }

    /**
     * Store a value in cache with a TTL.
     * @param {string} key
     * @param {any} data
     * @param {number} [ttlSeconds]
     */
    async set(key, data, ttlSeconds) {
        try {
            const ttl = ttlSeconds || this.defaultTtl;
            await this.redis.setex(key, ttl, JSON.stringify(data));
            logger.debug('Cache set', { key, ttlSeconds: ttl });
        } catch (err) {
            logger.warn('Cache set failed', { key, error: err.message });
        }
    }

    /**
     * Delete a cache entry.
     * @param {string} key
     */
    async del(key) {
        try {
            await this.redis.del(key);
            logger.debug('Cache invalidated', { key });
        } catch (err) {
            logger.warn('Cache del failed', { key, error: err.message });
        }
    }

    /**
     * Read-through pattern: return cached data if present;
     * otherwise call dataFetchFn, store result, and return it.
     * @param {string} key
     * @param {Function} dataFetchFn - async function returning the fresh data
     * @param {number} [ttlSeconds]
     * @returns {Promise<{ data: any, fromCache: boolean }>}
     */
    async getOrSet(key, dataFetchFn, ttlSeconds) {
        const cached = await this.get(key);
        if (cached !== null) {
            logger.debug('Cache hit', { key });
            return { data: cached, fromCache: true };
        }

        logger.debug('Cache miss', { key });
        const data = await dataFetchFn();
        await this.set(key, data, ttlSeconds);
        return { data, fromCache: false };
    }
}

module.exports = CacheService;
