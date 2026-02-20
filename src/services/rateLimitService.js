'use strict';

const logger = require('../config/logger');

/**
 * Redis-backed fixed window rate limiter.
 *
 * Uses INCR + EXPIRE to count requests per client key within a time window.
 * - First request in a window: sets counter to 1 and applies an EXPIRE.
 * - Subsequent requests: atomically increments + returns TTL.
 * - When counter > maxRequests: returns retryAfter seconds.
 *
 * Atomicity is achieved via a Lua script to prevent race conditions
 * between INCR and EXPIRE.
 */
class RateLimiter {
    /**
     * @param {import('ioredis').Redis} redisClient
     * @param {object} options
     * @param {number} options.windowSeconds - Time window in seconds
     * @param {number} options.maxRequests - Max allowed requests per window
     */
    constructor(redisClient, { windowSeconds = 60, maxRequests = 5 } = {}) {
        this.redis = redisClient;
        this.windowSeconds = windowSeconds;
        this.maxRequests = maxRequests;

        // Lua script for atomic increment + set TTL if first request
        // Returns [count, ttl]
        this.luaScript = `
      local key = KEYS[1]
      local window = tonumber(ARGV[1])
      local count = redis.call('INCR', key)
      if count == 1 then
        redis.call('EXPIRE', key, window)
      end
      local ttl = redis.call('TTL', key)
      return {count, ttl}
    `;
    }

    /**
     * Build the Redis key for a client identifier.
     * @param {string} clientKey - e.g. IP address
     * @returns {string}
     */
    _buildKey(clientKey) {
        return `rate_limit:${clientKey}`;
    }

    /**
     * Check whether a request from clientKey is allowed.
     * @param {string} clientKey
     * @returns {Promise<{ allowed: boolean, retryAfter: number, remaining: number, limit: number }>}
     */
    async checkLimit(clientKey) {
        const key = this._buildKey(clientKey);

        try {
            const [count, ttl] = await this.redis.eval(
                this.luaScript,
                1,
                key,
                String(this.windowSeconds)
            );

            const currentCount = parseInt(count, 10);
            const currentTtl = parseInt(ttl, 10);
            const allowed = currentCount <= this.maxRequests;
            const remaining = Math.max(0, this.maxRequests - currentCount);

            logger.debug('Rate limit check', {
                clientKey,
                count: currentCount,
                maxRequests: this.maxRequests,
                ttl: currentTtl,
                allowed,
            });

            return {
                allowed,
                retryAfter: allowed ? 0 : currentTtl,
                remaining,
                limit: this.maxRequests,
            };
        } catch (err) {
            // On Redis failure, fail open (allow request) to prevent service outage
            logger.error('Rate limiter Redis error - failing open', { error: err.message });
            return { allowed: true, retryAfter: 0, remaining: this.maxRequests, limit: this.maxRequests };
        }
    }

    /**
     * Get the time remaining (seconds) until the rate limit window resets.
     * @param {string} clientKey
     * @returns {Promise<number>}
     */
    async getRetryAfter(clientKey) {
        const key = this._buildKey(clientKey);
        try {
            const ttl = await this.redis.ttl(key);
            return Math.max(0, ttl);
        } catch (err) {
            logger.error('Rate limiter getRetryAfter error', { error: err.message });
            return this.windowSeconds;
        }
    }

    /**
     * Reset the rate limit counter for a specific client (useful in tests).
     * @param {string} clientKey
     */
    async reset(clientKey) {
        const key = this._buildKey(clientKey);
        await this.redis.del(key);
    }
}

module.exports = RateLimiter;
