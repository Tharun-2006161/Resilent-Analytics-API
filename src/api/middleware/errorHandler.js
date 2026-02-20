'use strict';

const logger = require('../../config/logger');

/**
 * Centralized error handling middleware.
 * Maps known error types to appropriate HTTP responses.
 */
// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
    const requestId = req.id || 'unknown';

    // Validation errors (from our manual validation)
    if (err.status === 400) {
        return res.status(400).json({
            error: 'Bad Request',
            message: err.message,
            requestId,
        });
    }

    // Rate limit errors
    if (err.status === 429) {
        res.setHeader('Retry-After', err.retryAfter || 60);
        return res.status(429).json({
            error: 'Too Many Requests',
            message: err.message || 'Rate limit exceeded. Try again later.',
            retryAfter: err.retryAfter || 60,
            requestId,
        });
    }

    // Service unavailable (circuit open)
    if (err.status === 503) {
        return res.status(503).json({
            error: 'Service Unavailable',
            message: err.message || 'External service is temporarily unavailable.',
            requestId,
        });
    }

    // Generic 500 fallback
    logger.error('Unhandled error', {
        requestId,
        error: err.message,
        stack: err.stack,
    });

    return res.status(500).json({
        error: 'Internal Server Error',
        message: 'An unexpected error occurred.',
        requestId,
    });
}

module.exports = errorHandler;
