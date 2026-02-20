'use strict';

const { CircuitBreaker, CircuitState } = require('../../src/services/circuitBreakerService');

/** Build a successfull async function */
const success = jest.fn().mockResolvedValue({ data: 'ok' });

/** Build an always-failing async function */
const failure = jest.fn().mockRejectedValue(new Error('Service down'));

const fallback = { data: 'fallback', _circuitOpen: true };

describe('CircuitBreaker', () => {
    beforeEach(() => {
        success.mockClear();
        failure.mockClear();
    });

    // ── Initial State ───────────────────────────────────────────────────────────
    describe('initial state', () => {
        it('starts in CLOSED state', () => {
            const cb = new CircuitBreaker({ failureThreshold: 3, resetTimeoutSeconds: 30 });
            expect(cb.state).toBe(CircuitState.CLOSED);
        });

        it('has zero failure count initially', () => {
            const cb = new CircuitBreaker({ failureThreshold: 3, resetTimeoutSeconds: 30 });
            expect(cb.failureCount).toBe(0);
        });
    });

    // ── CLOSED state ────────────────────────────────────────────────────────────
    describe('CLOSED state', () => {
        it('allows requests to pass through', async () => {
            const cb = new CircuitBreaker({ failureThreshold: 3, resetTimeoutSeconds: 30 });
            const result = await cb.call(success, fallback);
            expect(result).toEqual({ data: 'ok' });
        });

        it('increments failure count on each failure', async () => {
            const cb = new CircuitBreaker({ failureThreshold: 3, resetTimeoutSeconds: 30 });
            await expect(cb.call(failure, fallback)).rejects.toThrow('Service down');
            expect(cb.failureCount).toBe(1);
            await expect(cb.call(failure, fallback)).rejects.toThrow('Service down');
            expect(cb.failureCount).toBe(2);
        });

        it('resets failure count after a success', async () => {
            const cb = new CircuitBreaker({ failureThreshold: 3, resetTimeoutSeconds: 30 });
            await expect(cb.call(failure, fallback)).rejects.toThrow();
            expect(cb.failureCount).toBe(1);
            await cb.call(success, fallback);
            expect(cb.failureCount).toBe(0);
        });

        it('transitions to OPEN when failure threshold is reached', async () => {
            const cb = new CircuitBreaker({ failureThreshold: 3, resetTimeoutSeconds: 30 });
            for (let i = 0; i < 3; i++) {
                try { await cb.call(failure, fallback); } catch (_) { /* expected */ }
            }
            expect(cb.state).toBe(CircuitState.OPEN);
        });

        it('does NOT open before the threshold', async () => {
            const cb = new CircuitBreaker({ failureThreshold: 3, resetTimeoutSeconds: 30 });
            for (let i = 0; i < 2; i++) {
                try { await cb.call(failure, fallback); } catch (_) { /* expected */ }
            }
            expect(cb.state).toBe(CircuitState.CLOSED);
        });
    });

    // ── OPEN state ──────────────────────────────────────────────────────────────
    describe('OPEN state', () => {
        async function openCircuit(threshold = 3) {
            const cb = new CircuitBreaker({ failureThreshold: threshold, resetTimeoutSeconds: 30 });
            for (let i = 0; i < threshold; i++) {
                try { await cb.call(failure, fallback); } catch (_) { /* expected */ }
            }
            return cb;
        }

        it('returns fallback immediately without calling the function', async () => {
            const cb = await openCircuit();
            const fn = jest.fn().mockResolvedValue({ real: true });

            const result = await cb.call(fn, fallback);

            expect(fn).not.toHaveBeenCalled();
            expect(result).toMatchObject({ _circuitOpen: true });
        });

        it('transitions to HALF_OPEN after resetTimeout elapses', async () => {
            const cb = new CircuitBreaker({ failureThreshold: 2, resetTimeoutSeconds: 0 }); // 0s timeout
            for (let i = 0; i < 2; i++) {
                try { await cb.call(failure, fallback); } catch (_) { /* expected */ }
            }
            expect(cb.state).toBe(CircuitState.OPEN);

            // Force time to elapse by calling — timeout is 0ms so it should immediately half-open
            const fn = jest.fn().mockResolvedValue({ ok: true });
            await cb.call(fn, fallback);
            // Either HALF_OPEN test ran or CLOSED if it succeeded
            expect([CircuitState.CLOSED, CircuitState.HALF_OPEN].includes(cb.state) ||
                cb.state === CircuitState.CLOSED).toBe(true);
        });
    });

    // ── HALF_OPEN state ─────────────────────────────────────────────────────────
    describe('HALF_OPEN transitions', () => {
        function createHalfOpenBreaker() {
            const cb = new CircuitBreaker({ failureThreshold: 1, resetTimeoutSeconds: 0 });
            // Manually set state for determinism
            cb._state = CircuitState.HALF_OPEN;
            cb._lastFailureTime = Date.now() - 5000; // past the timeout
            return cb;
        }

        it('transitions to CLOSED on a successful test request', async () => {
            const cb = createHalfOpenBreaker();
            const fn = jest.fn().mockResolvedValue({ ok: true });

            await cb.call(fn, fallback);
            expect(cb.state).toBe(CircuitState.CLOSED);
        });

        it('returns fallback and transitions to OPEN on a failed test request', async () => {
            const cb = createHalfOpenBreaker();
            const fn = jest.fn().mockRejectedValue(new Error('still failing'));

            const result = await cb.call(fn, fallback);
            expect(cb.state).toBe(CircuitState.OPEN);
            expect(result).toMatchObject({ _circuitOpen: true });
        });
    });

    // ── Manual reset ────────────────────────────────────────────────────────────
    describe('reset()', () => {
        it('resets to CLOSED state from OPEN', async () => {
            const cb = new CircuitBreaker({ failureThreshold: 1, resetTimeoutSeconds: 30 });
            try { await cb.call(failure, fallback); } catch (_) { /* expected */ }
            expect(cb.state).toBe(CircuitState.OPEN);

            cb.reset();
            expect(cb.state).toBe(CircuitState.CLOSED);
            expect(cb.failureCount).toBe(0);
        });
    });

    // ── getStatus ───────────────────────────────────────────────────────────────
    describe('getStatus()', () => {
        it('returns a correct status object', () => {
            const cb = new CircuitBreaker({ failureThreshold: 3, resetTimeoutSeconds: 30, name: 'test' });
            const status = cb.getStatus();
            expect(status).toMatchObject({
                name: 'test',
                state: CircuitState.CLOSED,
                failureCount: 0,
                threshold: 3,
                resetTimeoutSeconds: 30,
            });
        });
    });
});
