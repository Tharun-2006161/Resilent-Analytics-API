'use strict';

const express = require('express');
const { pingRedis } = require('../../services/redisService');

const router = express.Router();

/**
 * GET /health
 * Health check endpoint for Docker health checks and load balancers.
 * Verifies Redis connectivity.
 */
router.get('/', async (req, res) => {
    const redisOk = await pingRedis();

    const status = {
        status: redisOk ? 'ok' : 'degraded',
        timestamp: new Date().toISOString(),
        services: {
            redis: redisOk ? 'ok' : 'unavailable',
        },
    };

    res.status(redisOk ? 200 : 503).json(status);
});

module.exports = router;
