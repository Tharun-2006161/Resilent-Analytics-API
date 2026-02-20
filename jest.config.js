'use strict';

/** @type {import('jest').Config} */
module.exports = {
    testEnvironment: 'node',
    roots: ['<rootDir>/src', '<rootDir>/tests'],
    testMatch: ['<rootDir>/tests/**/*.test.js'],
    // Ensures relative requires inside src/ resolve correctly
    modulePaths: ['<rootDir>/src'],
    // Collect coverage from source files
    collectCoverageFrom: ['<rootDir>/src/**/*.js'],
    testTimeout: 30000,
    forceExit: true,
};
