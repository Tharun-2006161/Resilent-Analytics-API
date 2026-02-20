'use strict';

const express = require('express');
const config = require('../../config');
const logger = require('../../config/logger');
const { getRedisClient } = require('../../services/redisService');
const CacheService = require('../../services/cacheService');
const RateLimiter = require('../../services/rateLimitService');
const { CircuitBreaker } = require('../../services/circuitBreakerService');
const { fetchExternalData } = require('../../services/externalDataSimulator');
const {
    validateMetric,
    addMetric,
    computeSummary,
} = require('../../services/metricsService');

const router = express.Router();

// ── Lazy-initialized singletons ──────────────────────────────────────────────
let cacheService = null;
let rateLimiter = null;
let circuitBreaker = null;

function getCacheService() {
    if (!cacheService) {
        cacheService = new CacheService(getRedisClient(), config.cache.ttlSeconds);
    }
    return cacheService;
}

function getRateLimiter() {
    if (!rateLimiter) {
        rateLimiter = new RateLimiter(getRedisClient(), {
            windowSeconds: config.rateLimit.windowSeconds,
            maxRequests: config.rateLimit.maxRequests,
        });
    }
    return rateLimiter;
}

function getCircuitBreaker() {
    if (!circuitBreaker) {
        circuitBreaker = new CircuitBreaker({
            failureThreshold: config.circuitBreaker.failureThreshold,
            resetTimeoutSeconds: config.circuitBreaker.resetTimeoutSeconds,
            name: 'external-data-service',
        });
    }
    return circuitBreaker;
}

// ── Rate Limiting Middleware ─────────────────────────────────────────────────
async function rateLimitMiddleware(req, res, next) {
    const clientKey = req.ip || 'unknown';
    const limiter = getRateLimiter();

    const { allowed, retryAfter, remaining, limit } = await limiter.checkLimit(clientKey);

    // Always set rate limit headers
    res.setHeader('X-RateLimit-Limit', limit);
    res.setHeader('X-RateLimit-Remaining', remaining);

    if (!allowed) {
        res.setHeader('Retry-After', retryAfter);
        logger.warn('Rate limit exceeded', { clientKey, retryAfter });
        return res.status(429).json({
            error: 'Too Many Requests',
            message: `Rate limit of ${limit} requests per ${config.rateLimit.windowSeconds}s exceeded.`,
            retryAfter,
            requestId: req.id,
        });
    }

    return next();
}

// ── Routes ───────────────────────────────────────────────────────────────────

/**
 * POST /api/metrics
 * Ingest a new metric data point.
 * Rate limited per client IP.
 *
 * Body: { timestamp: string (ISO), value: number, type: string }
 * Returns: 201 Created
 */
router.post('/', rateLimitMiddleware, async (req, res, next) => {
    try {
        const { timestamp, value, type } = req.body;
        const validationError = validateMetric({ timestamp, value, type });

        if (validationError) {
            return res.status(400).json({
                error: 'Bad Request',
                message: validationError,
                requestId: req.id,
            });
        }

        const metric = addMetric({ timestamp, value, type });

        // Invalidate summary cache since data has changed
        const cache = getCacheService();
        // Invalidate all possible summary keys for this type
        const periods = ['hourly', 'daily', 'weekly', 'all'];
        await Promise.all(periods.map((p) => cache.del(`metrics:summary:${type}:${p}`)));

        logger.info('Metric ingested', { id: metric.id, type: metric.type, requestId: req.id });

        return res.status(201).json({
            message: 'Metric received',
            metric,
        });
    } catch (err) {
        return next(err);
    }
});

/**
 * GET /api/metrics/summary
 * Retrieve aggregated metrics summary with Redis caching.
 *
 * Query params:
 *   - type (required): metric type string
 *   - period (optional): 'hourly' | 'daily' | 'weekly' | 'all' (default: 'daily')
 * Returns: 200 OK
 */
router.get('/summary', async (req, res, next) => {
    try {
        const { type, period = 'daily' } = req.query;

        if (!type || typeof type !== 'string' || type.trim() === '') {
            return res.status(400).json({
                error: 'Bad Request',
                message: 'Query parameter "type" is required.',
                requestId: req.id,
            });
        }

        const validPeriods = ['hourly', 'daily', 'weekly', 'all'];
        if (!validPeriods.includes(period)) {
            return res.status(400).json({
                error: 'Bad Request',
                message: `Query parameter "period" must be one of: ${validPeriods.join(', ')}.`,
                requestId: req.id,
            });
        }

        const cacheKey = `metrics:summary:${type.trim()}:${period}`;
        const cache = getCacheService();

        const { data: summary, fromCache } = await cache.getOrSet(
            cacheKey,
            () => computeSummary(type.trim(), period),
            config.cache.ttlSeconds
        );

        res.setHeader('X-Cache', fromCache ? 'HIT' : 'MISS');

        return res.status(200).json({
            ...summary,
            cached: fromCache,
        });
    } catch (err) {
        return next(err);
    }
});

/**
 * GET /api/metrics/external
 * Fetch data from a simulated external service, protected by circuit breaker.
 * Returns: 200 OK (with external data or fallback if circuit is open)
 */
router.get('/external', async (req, res, next) => {
    try {
        const cb = getCircuitBreaker();
        const fallback = {
            external_source: 'fallback',
            value: null,
            message: 'External service unavailable. Using fallback data.',
            fetchedAt: new Date().toISOString(),
        };

        const data = await cb.call(fetchExternalData, fallback);

        const circuitStatus = cb.getStatus();
        return res.status(200).json({
            data,
            circuitBreaker: {
                state: circuitStatus.state,
                failureCount: circuitStatus.failureCount,
            },
        });
    } catch (err) {
        // CLOSED circuit – actual error from external service propagated
        logger.error('External service error (circuit CLOSED)', {
            error: err.message,
            requestId: req.id,
        });
        return res.status(502).json({
            error: 'Bad Gateway',
            message: 'External service returned an error.',
            requestId: req.id,
        });
    }
});

/**
 * GET /api/metrics/circuit-status
 * Returns the current status of the circuit breaker.
 */
router.get('/circuit-status', (req, res) => {
    const cb = getCircuitBreaker();
    return res.status(200).json(cb.getStatus());
});

/**
 * POST /api/metrics/circuit-reset
 * Manually reset the circuit breaker (admin / testing endpoint).
 */
router.post('/circuit-reset', (req, res) => {
    const cb = getCircuitBreaker();
    cb.reset();
    return res.status(200).json({
        message: 'Circuit breaker reset to CLOSED state.',
        status: cb.getStatus(),
    });
});

// Export singletons getter for test access
module.exports = router;
module.exports._getCircuitBreaker = getCircuitBreaker;
module.exports._getRateLimiter = getRateLimiter;
module.exports._getCacheService = getCacheService;
