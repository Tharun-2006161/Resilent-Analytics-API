'use strict';

const { v4: uuidv4 } = require('uuid');
const logger = require('../../config/logger');

/**
 * Middleware to attach a unique request ID and log incoming requests.
 */
function requestLogger(req, res, next) {
    req.id = uuidv4();
    res.setHeader('X-Request-Id', req.id);

    const start = Date.now();
    res.on('finish', () => {
        logger.info('HTTP Request', {
            requestId: req.id,
            method: req.method,
            url: req.originalUrl,
            status: res.statusCode,
            durationMs: Date.now() - start,
            ip: req.ip,
        });
    });

    next();
}

module.exports = requestLogger;
