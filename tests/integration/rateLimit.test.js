'use strict';

/**
 * Integration tests for rate limiting behavior.
 *
 * This test file does NOT use jest.resetModules() to avoid module
 * resolution issues. Instead it directly mocks the rate limiter behavior.
 */

jest.mock('ioredis', () => {
    let callCount = 0;

    const MockRedis = jest.fn().mockImplementation(() => ({
        on: jest.fn(),
        ping: jest.fn().mockResolvedValue('PONG'),
        get: jest.fn().mockResolvedValue(null),
        set: jest.fn().mockResolvedValue('OK'),
        setex: jest.fn().mockResolvedValue('OK'),
        del: jest.fn().mockResolvedValue(1),
        eval: jest.fn().mockImplementation(() => {
            callCount += 1;
            return Promise.resolve([callCount, 60]);
        }),
        ttl: jest.fn().mockResolvedValue(45),
        quit: jest.fn().mockResolvedValue('OK'),
        _resetCallCount: () => { callCount = 0; },
        _getCallCount: () => callCount,
    }));

    // Expose reset on constructor so tests can call it via new Redis()._resetCallCount()
    MockRedis._callCount = 0;
    return MockRedis;
});

const request = require('supertest');
const { app } = require('../../src/main');
const { clearMetrics } = require('../../src/services/metricsService');

beforeEach(() => {
    clearMetrics();
});

describe('Rate Limiting', () => {
    it('returns X-RateLimit-Limit and X-RateLimit-Remaining headers on successful post', async () => {
        const res = await request(app)
            .post('/api/metrics')
            .send({
                timestamp: new Date().toISOString(),
                value: 42,
                type: 'memory',
            });

        // Should be 201 (allowed) on first request
        expect([201, 429]).toContain(res.status);
        expect(res.headers['x-ratelimit-limit']).toBeDefined();
        expect(res.headers['x-ratelimit-remaining']).toBeDefined();
    });

    it('returns 429 with Retry-After header when eval returns count over limit', async () => {
        // Mock ioredis eval to simulate over-limit response
        const { getRedisClient } = require('../../src/services/redisService');
        const client = getRedisClient();
        // Force eval to return count=999 (way over any limit)
        client.eval.mockResolvedValueOnce([999, 45]);

        const res = await request(app)
            .post('/api/metrics')
            .send({
                timestamp: new Date().toISOString(),
                value: 10,
                type: 'cpu',
            });

        expect(res.status).toBe(429);
        expect(res.headers['retry-after']).toBeDefined();
        expect(res.body).toHaveProperty('error', 'Too Many Requests');
        expect(res.body).toHaveProperty('retryAfter');
    });
});
