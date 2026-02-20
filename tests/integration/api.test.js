'use strict';

/**
 * Integration tests for the Resilient Analytics API.
 *
 * These tests spin up the Express app and mock the Redis client and
 * services so they can run without a real Redis instance.
 */

// ── Mocks (must come before any requires that load these modules) ──────────────

// Mock ioredis globally
jest.mock('ioredis', () => {
    const store = new Map();
    const MockRedis = jest.fn().mockImplementation(() => ({
        on: jest.fn(),
        ping: jest.fn().mockResolvedValue('PONG'),
        get: jest.fn().mockImplementation((key) => Promise.resolve(store.get(key) || null)),
        set: jest.fn().mockResolvedValue('OK'),
        setex: jest.fn().mockImplementation((key, _ttl, value) => {
            store.set(key, value);
            return Promise.resolve('OK');
        }),
        del: jest.fn().mockImplementation((key) => {
            store.delete(key);
            return Promise.resolve(1);
        }),
        eval: jest.fn().mockResolvedValue([1, 60]), // [count, ttl] - always allow by default
        ttl: jest.fn().mockResolvedValue(60),
        quit: jest.fn().mockResolvedValue('OK'),
        // Give access to store for assertions
        _store: store,
    }));
    MockRedis._store = store;
    return MockRedis;
});

const request = require('supertest');
const { app } = require('../../src/main');
const { clearMetrics } = require('../../src/services/metricsService');

const validMetric = {
    timestamp: new Date().toISOString(),
    value: 75.5,
    type: 'cpu_usage',
};

beforeEach(() => {
    clearMetrics();
    // Reset module singletons between tests
    jest.resetModules();
});

// ── POST /api/metrics ─────────────────────────────────────────────────────────
describe('POST /api/metrics', () => {
    it('returns 201 and metric data for valid payload', async () => {
        const res = await request(app)
            .post('/api/metrics')
            .send(validMetric)
            .set('Content-Type', 'application/json');

        expect(res.status).toBe(201);
        expect(res.body).toHaveProperty('metric');
        expect(res.body.metric).toMatchObject({
            type: 'cpu_usage',
            value: 75.5,
        });
        expect(res.body.metric).toHaveProperty('id');
        expect(res.body.metric).toHaveProperty('timestamp');
    });

    it('returns 400 for missing timestamp', async () => {
        const res = await request(app)
            .post('/api/metrics')
            .send({ value: 10, type: 'cpu' });

        expect(res.status).toBe(400);
        expect(res.body).toHaveProperty('error', 'Bad Request');
        expect(res.body.message).toMatch(/timestamp/i);
    });

    it('returns 400 for invalid timestamp', async () => {
        const res = await request(app)
            .post('/api/metrics')
            .send({ timestamp: 'not-a-date', value: 10, type: 'cpu' });

        expect(res.status).toBe(400);
        expect(res.body.message).toMatch(/timestamp/i);
    });

    it('returns 400 for missing value', async () => {
        const res = await request(app)
            .post('/api/metrics')
            .send({ timestamp: new Date().toISOString(), type: 'cpu' });

        expect(res.status).toBe(400);
        expect(res.body.message).toMatch(/value/i);
    });

    it('returns 400 for non-numeric value', async () => {
        const res = await request(app)
            .post('/api/metrics')
            .send({ timestamp: new Date().toISOString(), value: 'high', type: 'cpu' });

        expect(res.status).toBe(400);
        expect(res.body.message).toMatch(/value/i);
    });

    it('returns 400 for missing type', async () => {
        const res = await request(app)
            .post('/api/metrics')
            .send({ timestamp: new Date().toISOString(), value: 42 });

        expect(res.status).toBe(400);
        expect(res.body.message).toMatch(/type/i);
    });

    it('sets X-RateLimit headers on success', async () => {
        const res = await request(app)
            .post('/api/metrics')
            .send(validMetric);

        expect(res.headers).toHaveProperty('x-ratelimit-limit');
        expect(res.headers).toHaveProperty('x-ratelimit-remaining');
    });
});

// ── GET /api/metrics/summary ─────────────────────────────────────────────────
describe('GET /api/metrics/summary', () => {
    it('returns 200 with zero-count summary when no metrics exist', async () => {
        const res = await request(app)
            .get('/api/metrics/summary')
            .query({ type: 'cpu_usage', period: 'daily' });

        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({
            type: 'cpu_usage',
            period: 'daily',
            count: 0,
            average_value: null,
        });
    });

    it('returns 400 when type is missing', async () => {
        const res = await request(app).get('/api/metrics/summary');
        expect(res.status).toBe(400);
        expect(res.body.message).toMatch(/type/i);
    });

    it('returns 400 for invalid period', async () => {
        const res = await request(app)
            .get('/api/metrics/summary')
            .query({ type: 'cpu_usage', period: 'monthly' });

        expect(res.status).toBe(400);
        expect(res.body.message).toMatch(/period/i);
    });

    it('returns aggregated metrics after ingestion', async () => {
        // Ingest two metrics first
        await request(app).post('/api/metrics').send({ ...validMetric, value: 60 });
        await request(app).post('/api/metrics').send({ ...validMetric, value: 80 });

        const res = await request(app)
            .get('/api/metrics/summary')
            .query({ type: 'cpu_usage', period: 'daily' });

        expect(res.status).toBe(200);
        expect(res.body.count).toBe(2);
        expect(res.body.average_value).toBeCloseTo(70, 1);
        expect(res.body.min_value).toBe(60);
        expect(res.body.max_value).toBe(80);
    });

    it('uses the "all" period by default when period is omitted (defaults to daily)', async () => {
        const res = await request(app)
            .get('/api/metrics/summary')
            .query({ type: 'cpu_usage' });

        // daily is default
        expect(res.status).toBe(200);
        expect(res.body).toHaveProperty('period', 'daily');
    });

    it('sets X-Cache header', async () => {
        const res = await request(app)
            .get('/api/metrics/summary')
            .query({ type: 'cpu_usage', period: 'daily' });

        expect(res.headers).toHaveProperty('x-cache');
    });
});

// ── GET /health ───────────────────────────────────────────────────────────────
describe('GET /health', () => {
    it('returns 200 when Redis is available', async () => {
        const res = await request(app).get('/health');
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ status: 'ok' });
    });
});

// ── 404 handling ──────────────────────────────────────────────────────────────
describe('404 handling', () => {
    it('returns 404 for unknown routes', async () => {
        const res = await request(app).get('/api/nonexistent');
        expect(res.status).toBe(404);
    });
});
