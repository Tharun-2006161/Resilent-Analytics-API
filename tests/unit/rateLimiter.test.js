'use strict';

const RateLimiter = require('../../src/services/rateLimitService');

/**
 * Helper: Build a minimal mock Redis client.
 */
function buildMockRedis({ evalResult = [1, 60], ttlResult = 60, delOk = true } = {}) {
    return {
        eval: jest.fn().mockResolvedValue(evalResult),
        ttl: jest.fn().mockResolvedValue(ttlResult),
        del: jest.fn().mockResolvedValue(delOk ? 1 : 0),
    };
}

describe('RateLimiter', () => {
    const windowSeconds = 60;
    const maxRequests = 5;

    describe('checkLimit - allowed', () => {
        it('allows a request when count is within the limit', async () => {
            const mockRedis = buildMockRedis({ evalResult: [1, 60] });
            const limiter = new RateLimiter(mockRedis, { windowSeconds, maxRequests });

            const result = await limiter.checkLimit('127.0.0.1');

            expect(result.allowed).toBe(true);
            expect(result.retryAfter).toBe(0);
            expect(result.remaining).toBe(4);
            expect(result.limit).toBe(maxRequests);
        });

        it('allows the request exactly at the limit boundary', async () => {
            const mockRedis = buildMockRedis({ evalResult: [5, 30] });
            const limiter = new RateLimiter(mockRedis, { windowSeconds, maxRequests });

            const result = await limiter.checkLimit('127.0.0.1');
            expect(result.allowed).toBe(true);
            expect(result.remaining).toBe(0);
        });
    });

    describe('checkLimit - rate limited', () => {
        it('blocks a request when count exceeds the limit', async () => {
            const mockRedis = buildMockRedis({ evalResult: [6, 45] });
            const limiter = new RateLimiter(mockRedis, { windowSeconds, maxRequests });

            const result = await limiter.checkLimit('192.168.1.1');

            expect(result.allowed).toBe(false);
            expect(result.retryAfter).toBe(45);
            expect(result.remaining).toBe(0);
        });

        it('reports zero remaining when far over the limit', async () => {
            const mockRedis = buildMockRedis({ evalResult: [100, 10] });
            const limiter = new RateLimiter(mockRedis, { windowSeconds, maxRequests });

            const result = await limiter.checkLimit('10.0.0.1');
            expect(result.allowed).toBe(false);
            expect(result.remaining).toBe(0);
        });
    });

    describe('checkLimit - Redis failure (fail-open)', () => {
        it('fails open when Redis throws an error', async () => {
            const mockRedis = {
                eval: jest.fn().mockRejectedValue(new Error('Redis connection lost')),
                ttl: jest.fn(),
                del: jest.fn(),
            };
            const limiter = new RateLimiter(mockRedis, { windowSeconds, maxRequests });

            const result = await limiter.checkLimit('127.0.0.1');
            expect(result.allowed).toBe(true);
        });
    });

    describe('getRetryAfter', () => {
        it('returns remaining TTL from Redis', async () => {
            const mockRedis = buildMockRedis({ ttlResult: 37 });
            const limiter = new RateLimiter(mockRedis, { windowSeconds, maxRequests });

            const retryAfter = await limiter.getRetryAfter('127.0.0.1');
            expect(retryAfter).toBe(37);
        });

        it('returns windowSeconds on Redis error', async () => {
            const mockRedis = {
                eval: jest.fn(),
                ttl: jest.fn().mockRejectedValue(new Error('timeout')),
                del: jest.fn(),
            };
            const limiter = new RateLimiter(mockRedis, { windowSeconds, maxRequests });

            const retryAfter = await limiter.getRetryAfter('127.0.0.1');
            expect(retryAfter).toBe(windowSeconds);
        });
    });

    describe('reset', () => {
        it('calls Redis del with the correct key', async () => {
            const mockRedis = buildMockRedis();
            const limiter = new RateLimiter(mockRedis, { windowSeconds, maxRequests });

            await limiter.reset('99.99.99.99');
            expect(mockRedis.del).toHaveBeenCalledWith('rate_limit:99.99.99.99');
        });
    });

    describe('key isolation', () => {
        it('uses separate keys for different client IPs', async () => {
            const mockRedis = buildMockRedis({ evalResult: [1, 60] });
            const limiter = new RateLimiter(mockRedis, { windowSeconds, maxRequests });

            await limiter.checkLimit('10.0.0.1');
            await limiter.checkLimit('10.0.0.2');

            const calls = mockRedis.eval.mock.calls;
            expect(calls[0][2]).toBe('rate_limit:10.0.0.1');
            expect(calls[1][2]).toBe('rate_limit:10.0.0.2');
        });
    });
});
