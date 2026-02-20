'use strict';

const logger = require('../config/logger');

/**
 * Circuit breaker states.
 */
const CircuitState = {
    CLOSED: 'CLOSED',
    OPEN: 'OPEN',
    HALF_OPEN: 'HALF_OPEN',
};

/**
 * Error thrown when the circuit is open and a call is rejected.
 */
class CircuitBreakerOpenError extends Error {
    constructor(message) {
        super(message);
        this.name = 'CircuitBreakerOpenError';
        this.status = 503;
    }
}

/**
 * Circuit Breaker pattern implementation.
 *
 * State machine:
 *  CLOSED  -> tracks failures. If failureCount >= failureThreshold => OPEN
 *  OPEN    -> rejects all calls immediately (fallback). After resetTimeout => HALF_OPEN
 *  HALF_OPEN -> allows exactly one test call.
 *               success => CLOSED
 *               failure => OPEN
 *
 * Thread-safety: uses a simple flag (_halfOpenTestInProgress) to ensure only
 * one probe call is made when in HALF_OPEN state.
 */
class CircuitBreaker {
    /**
     * @param {object} options
     * @param {number} options.failureThreshold - Failures before opening
     * @param {number} options.resetTimeoutSeconds - Seconds before attempting half-open
     * @param {string} [options.name] - Optional name for logging
     */
    constructor({ failureThreshold = 3, resetTimeoutSeconds = 30, name = 'default' } = {}) {
        this._state = CircuitState.CLOSED;
        this._failureCount = 0;
        this._successCount = 0;
        this._lastFailureTime = null;
        this._threshold = failureThreshold;
        this._resetTimeout = resetTimeoutSeconds * 1000; // convert to ms
        this._name = name;
        this._halfOpenTestInProgress = false;
    }

    /** Current state of the circuit. */
    get state() {
        return this._state;
    }

    /** Number of consecutive failures (resets to 0 on success). */
    get failureCount() {
        return this._failureCount;
    }

    /**
     * Execute a function through the circuit breaker.
     * @param {Function} fn - async function to call
     * @param {any} fallback - value to return when circuit is open
     * @returns {Promise<any>} result or fallback
     */
    async call(fn, fallback = null) {
        // Check if OPEN circuit should transition to HALF_OPEN
        if (this._state === CircuitState.OPEN) {
            const now = Date.now();
            if (this._lastFailureTime && now - this._lastFailureTime >= this._resetTimeout) {
                this._transitionTo(CircuitState.HALF_OPEN);
            } else {
                // Circuit is open - return fallback immediately
                logger.warn('Circuit breaker OPEN - returning fallback', { circuit: this._name });
                return { ...fallback, _circuitOpen: true };
            }
        }

        // HALF_OPEN: Only allow one test request at a time
        if (this._state === CircuitState.HALF_OPEN) {
            if (this._halfOpenTestInProgress) {
                logger.warn('Circuit breaker HALF_OPEN - test in progress, returning fallback', { circuit: this._name });
                return { ...fallback, _circuitOpen: true };
            }
            this._halfOpenTestInProgress = true;
            try {
                const result = await fn();
                this._recordSuccess();
                this._transitionTo(CircuitState.CLOSED);
                return result;
            } catch (err) {
                this._recordFailure();
                this._transitionTo(CircuitState.OPEN);
                logger.error('Circuit breaker HALF_OPEN test failed - circuit reopened', {
                    circuit: this._name,
                    error: err.message,
                });
                return { ...fallback, _circuitOpen: true };
            } finally {
                this._halfOpenTestInProgress = false;
            }
        }

        // CLOSED: normal operation
        try {
            const result = await fn();
            this._recordSuccess();
            return result;
        } catch (err) {
            this._recordFailure();
            if (this._failureCount >= this._threshold) {
                this._transitionTo(CircuitState.OPEN);
            }
            throw err;
        }
    }

    _recordFailure() {
        this._failureCount += 1;
        this._successCount = 0;
        this._lastFailureTime = Date.now();
    }

    _recordSuccess() {
        this._failureCount = 0;
        this._successCount += 1;
        this._lastFailureTime = null;
    }

    _transitionTo(newState) {
        const prev = this._state;
        this._state = newState;
        logger.info(`Circuit breaker state transition`, {
            circuit: this._name,
            from: prev,
            to: newState,
        });
    }

    /**
     * Force-reset the circuit to CLOSED state (useful in tests).
     */
    reset() {
        this._state = CircuitState.CLOSED;
        this._failureCount = 0;
        this._successCount = 0;
        this._lastFailureTime = null;
        this._halfOpenTestInProgress = false;
        logger.info('Circuit breaker manually reset', { circuit: this._name });
    }

    /**
     * Get a summary of the circuit state.
     * @returns {object}
     */
    getStatus() {
        return {
            name: this._name,
            state: this._state,
            failureCount: this._failureCount,
            successCount: this._successCount,
            lastFailureTime: this._lastFailureTime
                ? new Date(this._lastFailureTime).toISOString()
                : null,
            threshold: this._threshold,
            resetTimeoutSeconds: this._resetTimeout / 1000,
        };
    }
}

module.exports = { CircuitBreaker, CircuitBreakerOpenError, CircuitState };
