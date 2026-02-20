'use strict';

/**
 * Simulates an unreliable external data service.
 * The failure rate is configurable via EXTERNAL_SERVICE_FAILURE_RATE env var.
 *
 * This module exports a factory function so tests can inject their own
 * failure rates without modifying environment variables.
 */

/**
 * @param {number} [failureRate] - Override failure rate (0.0 – 1.0). Reads from env if not specified.
 * @returns {Function} async function that simulates an external data fetch
 */
function createExternalDataFetcher(failureRate) {
    return async function fetchExternalData() {
        const rate = failureRate !== undefined
            ? failureRate
            : parseFloat(process.env.EXTERNAL_SERVICE_FAILURE_RATE || '0.3');

        // Simulate network latency (50ms)
        await new Promise((resolve) => setTimeout(resolve, 50));

        if (Math.random() < rate) {
            throw new Error(`Simulated external service failure (failure_rate=${rate.toFixed(2)})`);
        }

        return {
            external_source: 'ok',
            value: Math.floor(Math.random() * 101) + 100, // random 100–200
            fetchedAt: new Date().toISOString(),
        };
    };
}

// Default instance using env-configured failure rate
const fetchExternalData = createExternalDataFetcher();

module.exports = { fetchExternalData, createExternalDataFetcher };
