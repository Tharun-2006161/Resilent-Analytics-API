'use strict';

/**
 * Integration tests for the circuit breaker pattern
 * in combination with the external data endpoint.
 */

jest.mock('ioredis', () => {
    const MockRedis = jest.fn().mockImplementation(() => ({
        on: jest.fn(),
        ping: jest.fn().mockResolvedValue('PONG'),
        get: jest.fn().mockResolvedValue(null),
        set: jest.fn().mockResolvedValue('OK'),
        setex: jest.fn().mockResolvedValue('OK'),
        del: jest.fn().mockResolvedValue(1),
        eval: jest.fn().mockResolvedValue([1, 60]),
        ttl: jest.fn().mockResolvedValue(60),
        quit: jest.fn().mockResolvedValue('OK'),
    }));
    return MockRedis;
});

const { CircuitBreaker, CircuitState } = require('../../src/services/circuitBreakerService');
const { createExternalDataFetcher } = require('../../src/services/externalDataSimulator');
const request = require('supertest');
const { app } = require('../../src/main');

describe('CircuitBreaker Integration - External Service', () => {
    describe('Circuit stays CLOSED on successful calls', () => {
        it('returns real data when external service succeeds', async () => {
            const fetcher = createExternalDataFetcher(0); // 0% failure rate
            const cb = new CircuitBreaker({ failureThreshold: 3, resetTimeoutSeconds: 30 });
            const fallback = { external_source: 'fallback', value: null };

            const result = await cb.call(fetcher, fallback);
            expect(result).toHaveProperty('external_source', 'ok');
            expect(cb.state).toBe(CircuitState.CLOSED);
        });
    });

    describe('Circuit opens after repeated failures', () => {
        it('transitions from CLOSED to OPEN after hitting threshold', async () => {
            const fetcher = createExternalDataFetcher(1.0); // 100% failure
            const cb = new CircuitBreaker({ failureThreshold: 3, resetTimeoutSeconds: 30 });
            const fallback = { external_source: 'fallback', value: null };

            for (let i = 0; i < 3; i++) {
                try {
                    await cb.call(fetcher, fallback);
                } catch (_) { /* expected */ }
            }

            expect(cb.state).toBe(CircuitState.OPEN);
        });

        it('returns fallback immediately when circuit is OPEN', async () => {
            const fetcher = createExternalDataFetcher(1.0);
            const cb = new CircuitBreaker({ failureThreshold: 2, resetTimeoutSeconds: 60 });
            const fallback = { external_source: 'fallback', value: null, _circuitOpen: true };

            // Open the circuit
            for (let i = 0; i < 2; i++) {
                try { await cb.call(fetcher, fallback); } catch (_) { }
            }
            expect(cb.state).toBe(CircuitState.OPEN);

            // Next call should be a fallback without calling fetcher
            const mockFetcher = jest.fn().mockResolvedValue({ real: true });
            const result = await cb.call(mockFetcher, fallback);

            expect(mockFetcher).not.toHaveBeenCalled();
            expect(result).toMatchObject({ _circuitOpen: true });
        });
    });

    describe('HALF_OPEN probe logic', () => {
        it('closes circuit on successful probe after reset timeout', async () => {
            const fetcher = createExternalDataFetcher(0); // now healthy
            const cb = new CircuitBreaker({ failureThreshold: 1, resetTimeoutSeconds: 0 });
            const fallback = { external_source: 'fallback', value: null, _circuitOpen: true };

            // Open with one failure
            try { await cb.call(createExternalDataFetcher(1.0), fallback); } catch (_) { }
            expect(cb.state).toBe(CircuitState.OPEN);

            // Timeout is 0ms, so next call triggers HALF_OPEN probe
            const result = await cb.call(fetcher, fallback);
            expect(cb.state).toBe(CircuitState.CLOSED);
            expect(result).toHaveProperty('external_source', 'ok');
        });

        it('reopens circuit on failed probe in HALF_OPEN state', async () => {
            const cb = new CircuitBreaker({ failureThreshold: 1, resetTimeoutSeconds: 0 });
            const fallback = { external_source: 'fallback', value: null, _circuitOpen: true };

            // Open with one failure
            try { await cb.call(createExternalDataFetcher(1.0), fallback); } catch (_) { }

            // Probe also fails
            const result = await cb.call(createExternalDataFetcher(1.0), fallback);
            expect(cb.state).toBe(CircuitState.OPEN);
            expect(result).toMatchObject({ _circuitOpen: true });
        });
    });

    describe('GET /api/metrics/external endpoint', () => {
        it('returns 200 with data or fallback', async () => {
            const res = await request(app).get('/api/metrics/external');
            expect(res.status).toBe(200);
            expect(res.body).toHaveProperty('data');
            expect(res.body).toHaveProperty('circuitBreaker');
            expect(res.body.circuitBreaker).toHaveProperty('state');
        });

        it('GET /api/metrics/circuit-status returns circuit breaker state', async () => {
            const res = await request(app).get('/api/metrics/circuit-status');
            expect(res.status).toBe(200);
            expect(res.body).toHaveProperty('state');
            expect(res.body).toHaveProperty('failureCount');
            expect(res.body).toHaveProperty('threshold');
        });

        it('POST /api/metrics/circuit-reset resets circuit to CLOSED', async () => {
            const res = await request(app).post('/api/metrics/circuit-reset');
            expect(res.status).toBe(200);
            expect(res.body.status.state).toBe(CircuitState.CLOSED);
        });
    });
});
