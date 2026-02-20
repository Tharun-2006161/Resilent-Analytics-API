'use strict';

const winston = require('winston');
const config = require('../config');

const logger = winston.createLogger({
    level: config.app.nodeEnv === 'production' ? 'warn' : 'debug',
    format: winston.format.combine(
        winston.format.timestamp(),
        winston.format.errors({ stack: true }),
        winston.format.json()
    ),
    defaultMeta: { service: 'resilient-analytics-api' },
    transports: [
        new winston.transports.Console({
            format: config.app.nodeEnv === 'development'
                ? winston.format.combine(
                    winston.format.colorize(),
                    winston.format.simple()
                )
                : winston.format.json(),
        }),
    ],
});

module.exports = logger;
