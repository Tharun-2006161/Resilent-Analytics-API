'use strict';

require('dotenv').config();

const express = require('express');
const config = require('./config');
const logger = require('./config/logger');
const requestLogger = require('./api/middleware/requestLogger');
const errorHandler = require('./api/middleware/errorHandler');
const healthRouter = require('./api/routes/health');
const metricsRouter = require('./api/routes/metrics');

const app = express();

// ── Middleware ───────────────────────────────────────────────────────────────
app.use(express.json());
app.use(express.urlencoded({ extended: false }));
app.use(requestLogger);

// Trust proxy so req.ip reflects actual client IP behind Docker/load balancer
app.set('trust proxy', 1);

// ── Routes ───────────────────────────────────────────────────────────────────
app.use('/health', healthRouter);
app.use('/api/metrics', metricsRouter);

// 404 handler
app.use((req, res) => {
    res.status(404).json({ error: 'Not Found', path: req.originalUrl });
});

// Global error handler (must be last)
app.use(errorHandler);

// ── Server startup ────────────────────────────────────────────────────────────
let server;

async function start() {
    const port = config.app.port;
    server = app.listen(port, '0.0.0.0', () => {
        logger.info(`Resilient Analytics API started`, {
            port,
            env: config.app.nodeEnv,
            rateLimit: `${config.rateLimit.maxRequests} req / ${config.rateLimit.windowSeconds}s`,
            cacheTtl: `${config.cache.ttlSeconds}s`,
            circuitBreaker: `threshold=${config.circuitBreaker.failureThreshold}, timeout=${config.circuitBreaker.resetTimeoutSeconds}s`,
        });
    });
}

async function stop() {
    if (server) {
        server.close(() => logger.info('HTTP server closed'));
    }
    const { disconnectRedis } = require('./services/redisService');
    await disconnectRedis();
}

// Graceful shutdown
process.on('SIGTERM', async () => {
    logger.info('SIGTERM received, shutting down gracefully');
    await stop();
    process.exit(0);
});

process.on('SIGINT', async () => {
    logger.info('SIGINT received, shutting down gracefully');
    await stop();
    process.exit(0);
});

// Start server only when this file is the entry point, not when imported by tests
if (require.main === module) {
    start();
}

module.exports = { app, start, stop };
