'use strict';

const { v4: uuidv4 } = require('uuid');
const logger = require('../config/logger');

/**
 * In-memory metrics store.
 * Each metric has: { id, timestamp, value, type, createdAt }
 *
 * For production, swap `metricsStore` with a DB call in the methods below.
 */
let metricsStore = [];

/**
 * Validate a metric payload.
 * Returns null on success, or an error message string on failure.
 * @param {{ timestamp, value, type }} payload
 * @returns {string|null}
 */
function validateMetric({ timestamp, value, type }) {
    if (!timestamp) return 'Field "timestamp" is required.';
    const parsedDate = new Date(timestamp);
    if (isNaN(parsedDate.getTime())) return 'Field "timestamp" must be a valid ISO 8601 date string.';

    if (value === undefined || value === null) return 'Field "value" is required.';
    if (typeof value !== 'number' || !isFinite(value)) return 'Field "value" must be a finite number.';

    if (!type || typeof type !== 'string' || type.trim() === '') {
        return 'Field "type" is required and must be a non-empty string.';
    }

    return null;
}

/**
 * Store a new metric.
 * @param {{ timestamp: string, value: number, type: string }} payload
 * @returns {{ id: string, timestamp: string, value: number, type: string, createdAt: string }}
 */
function addMetric(payload) {
    const metric = {
        id: uuidv4(),
        timestamp: new Date(payload.timestamp).toISOString(),
        value: payload.value,
        type: payload.type.trim(),
        createdAt: new Date().toISOString(),
    };
    metricsStore.push(metric);
    logger.debug('Metric stored', { id: metric.id, type: metric.type });
    return metric;
}

/**
 * Compute a summary for a given type and period.
 * Periods: 'hourly' (last 1h), 'daily' (last 24h), 'weekly' (last 7d), 'all'
 * @param {string} type
 * @param {string} period
 * @returns {{ type: string, period: string, average_value: number|null, min_value: number|null, max_value: number|null, count: number, from: string, to: string }}
 */
function computeSummary(type, period) {
    const now = new Date();
    let fromTime;

    switch (period) {
        case 'hourly':
            fromTime = new Date(now.getTime() - 60 * 60 * 1000);
            break;
        case 'daily':
            fromTime = new Date(now.getTime() - 24 * 60 * 60 * 1000);
            break;
        case 'weekly':
            fromTime = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
            break;
        case 'all':
        default:
            fromTime = new Date(0);
            break;
    }

    const filtered = metricsStore.filter(
        (m) => m.type === type && new Date(m.timestamp) >= fromTime
    );

    if (filtered.length === 0) {
        return {
            type,
            period,
            average_value: null,
            min_value: null,
            max_value: null,
            count: 0,
            from: fromTime.toISOString(),
            to: now.toISOString(),
        };
    }

    const values = filtered.map((m) => m.value);
    const sum = values.reduce((acc, v) => acc + v, 0);

    return {
        type,
        period,
        average_value: parseFloat((sum / values.length).toFixed(4)),
        min_value: Math.min(...values),
        max_value: Math.max(...values),
        count: values.length,
        from: fromTime.toISOString(),
        to: now.toISOString(),
    };
}

/**
 * Return all stored metrics (useful for debugging/tests).
 * @returns {Array}
 */
function getAllMetrics() {
    return [...metricsStore];
}

/**
 * Clear all metrics (useful for test isolation).
 */
function clearMetrics() {
    metricsStore = [];
}

module.exports = { validateMetric, addMetric, computeSummary, getAllMetrics, clearMetrics };
