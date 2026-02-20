# Resilient Analytics API

A production-ready backend API for a simulated real-time analytics service, built with **Node.js/Express** and featuring:

- ⚡ **Redis caching** – read-through cache for summary endpoints
- 🛡️ **Rate limiting** – atomic Lua-script based Redis fixed-window limiter
- 🔌 **Circuit breaker** – three-state (CLOSED/OPEN/HALF-OPEN) pattern protecting external calls
- 🐳 **Docker + Compose** – fully containerised with health checks

---

## Table of Contents

1. [Prerequisites](#prerequisites)
2. [Setup & Running](#setup--running)
3. [Environment Variables](#environment-variables)
4. [API Documentation](#api-documentation)
5. [Caching Implementation](#caching-implementation)
6. [Rate Limiting Implementation](#rate-limiting-implementation)
7. [Circuit Breaker Implementation](#circuit-breaker-implementation)
8. [Running Tests](#running-tests)

---

## Prerequisites

- [Docker Desktop](https://www.docker.com/products/docker-desktop/) (includes Docker Compose v2)
- Node.js ≥ 20 (for running tests locally without Docker)

---

## Setup & Running

### With Docker Compose (recommended)

```bash
# 1. Clone the repository
git clone <your-repo-url>
cd resilient-analytics-api

# 2. Create your environment file
cp .env.example .env

# 3. Build and start all services
docker compose up --build

# API is available at http://localhost:8000
# Stop with: docker compose down
```

### Without Docker (local development)

```bash
# Ensure Redis is running locally on port 6379, then:
cp .env.example .env          # set REDIS_HOST=localhost
npm install
npm run dev                   # starts with nodemon (auto-reload)
```

---

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `APP_PORT` | `8000` | Port the API server listens on |
| `NODE_ENV` | `development` | Environment mode |
| `REDIS_HOST` | `localhost` | Redis server hostname |
| `REDIS_PORT` | `6379` | Redis server port |
| `REDIS_PASSWORD` | _(empty)_ | Redis AUTH password |
| `CACHE_TTL_SECONDS` | `300` | Summary cache TTL (seconds) |
| `RATE_LIMIT_WINDOW_SECONDS` | `60` | Rate limit sliding window |
| `RATE_LIMIT_MAX_REQUESTS` | `5` | Max requests per window per IP |
| `CIRCUIT_BREAKER_FAILURE_THRESHOLD` | `3` | Failures before circuit opens |
| `CIRCUIT_BREAKER_RESET_TIMEOUT_SECONDS` | `30` | Seconds before OPEN→HALF_OPEN |
| `EXTERNAL_SERVICE_FAILURE_RATE` | `0.3` | Simulated failure rate (0.0–1.0) |

---

## API Documentation

### `GET /health`

Health check. Returns Redis connectivity status.

```bash
curl http://localhost:8000/health
```

```json
{ "status": "ok", "timestamp": "2024-01-01T00:00:00.000Z", "services": { "redis": "ok" } }
```

---

### `POST /api/metrics`

Ingest a metric data point. **Rate limited** per client IP (`RATE_LIMIT_MAX_REQUESTS` per `RATE_LIMIT_WINDOW_SECONDS`).

**Request Body**

```json
{ "timestamp": "2024-01-15T10:30:00Z", "value": 75.5, "type": "cpu_usage" }
```

| Field | Type | Description |
|---|---|---|
| `timestamp` | string (ISO 8601) | When the metric was recorded |
| `value` | number | Numeric metric value |
| `type` | string | Metric category (e.g. `cpu_usage`) |

**Responses**

| Status | Description |
|---|---|
| `201 Created` | Metric stored successfully |
| `400 Bad Request` | Validation error |
| `429 Too Many Requests` | Rate limit exceeded (includes `Retry-After` header) |

```bash
curl -X POST http://localhost:8000/api/metrics \
  -H "Content-Type: application/json" \
  -d '{"timestamp": "2024-01-15T10:30:00Z", "value": 75.5, "type": "cpu_usage"}'
```

**Rate Limit Headers**

```
X-RateLimit-Limit: 5
X-RateLimit-Remaining: 4
Retry-After: 45   (only on 429)
```

---

### `GET /api/metrics/summary`

Retrieve aggregated metrics. Responses are **cached in Redis** for `CACHE_TTL_SECONDS`.

**Query Parameters**

| Param | Required | Values | Default |
|---|---|---|---|
| `type` | ✅ | any string | — |
| `period` | ❌ | `hourly`, `daily`, `weekly`, `all` | `daily` |

**Response** `200 OK`

```json
{
  "type": "cpu_usage",
  "period": "daily",
  "average_value": 75.3,
  "min_value": 42.1,
  "max_value": 99.8,
  "count": 120,
  "from": "2024-01-14T10:30:00.000Z",
  "to": "2024-01-15T10:30:00.000Z",
  "cached": true
}
```

The `X-Cache: HIT | MISS` response header indicates whether the result came from Redis.

```bash
curl "http://localhost:8000/api/metrics/summary?type=cpu_usage&period=daily"
```

---

### `GET /api/metrics/external`

Fetch data from the simulated external service, **protected by the circuit breaker**.

```bash
curl http://localhost:8000/api/metrics/external
```

```json
{
  "data": { "external_source": "ok", "value": 142, "fetchedAt": "..." },
  "circuitBreaker": { "state": "CLOSED", "failureCount": 0 }
}
```

When the circuit is **OPEN**, returns fallback without calling the external service:

```json
{
  "data": { "external_source": "fallback", "value": null, "_circuitOpen": true, "message": "External service unavailable." },
  "circuitBreaker": { "state": "OPEN", "failureCount": 3 }
}
```

---

### `GET /api/metrics/circuit-status`

Inspect the current circuit breaker state.

```bash
curl http://localhost:8000/api/metrics/circuit-status
```

```json
{
  "name": "external-data-service",
  "state": "CLOSED",
  "failureCount": 0,
  "successCount": 5,
  "lastFailureTime": null,
  "threshold": 3,
  "resetTimeoutSeconds": 30
}
```

---

### `POST /api/metrics/circuit-reset`

Manually reset the circuit breaker to `CLOSED` (admin / testing).

```bash
curl -X POST http://localhost:8000/api/metrics/circuit-reset
```

---

## Caching Implementation

`src/services/cacheService.js` implements a **read-through** strategy:

1. On `GET /api/metrics/summary`: check Redis for key `metrics:summary:{type}:{period}`
2. **Cache HIT** → return stored JSON immediately (sets `X-Cache: HIT`)
3. **Cache MISS** → compute from in-memory store → `SETEX` in Redis with configured TTL → return (sets `X-Cache: MISS`)

Cache is **invalidated** on every successful `POST /api/metrics` for all periods of the affected metric type.

---

## Rate Limiting Implementation

`src/services/rateLimitService.js` uses a **fixed window counter** backed by Redis with an atomic Lua script to eliminate INCR/EXPIRE race conditions:

```lua
local count = redis.call('INCR', key)
if count == 1 then redis.call('EXPIRE', key, window) end
return {count, redis.call('TTL', key)}
```

- Key format: `rate_limit:{clientIP}`
- If `count > maxRequests`: returns `429` with `Retry-After` and `X-RateLimit-*` headers
- **Fail-open**: if Redis is unreachable, requests are allowed to prevent total outage

---

## Circuit Breaker Implementation

`src/services/circuitBreakerService.js` is a pure JavaScript state machine:

| State | Behaviour |
|---|---|
| **CLOSED** | Passes all calls. Tracks failures. Opens when `failureCount ≥ threshold` |
| **OPEN** | Rejects all calls immediately with fallback. After `resetTimeout` → HALF_OPEN |
| **HALF_OPEN** | Allows exactly **one** probe request. Success → CLOSED. Failure → OPEN |

Configure via: `CIRCUIT_BREAKER_FAILURE_THRESHOLD` and `CIRCUIT_BREAKER_RESET_TIMEOUT_SECONDS`.

---

## Running Tests

```bash
# All tests (unit + integration)
npm test

# Unit tests only (no Redis needed)
npm run test:unit

# Integration tests only
npm run test:integration
```

Tests mock `ioredis` so **no Redis instance is required** to run the test suite.

---

## Project Structure

```
.
├── src/
│   ├── main.js                          # App entry point
│   ├── config/
│   │   ├── index.js                     # Config from env vars
│   │   └── logger.js                    # Winston JSON logger
│   ├── api/
│   │   ├── middleware/
│   │   │   ├── errorHandler.js          # Global error handler
│   │   │   └── requestLogger.js         # Request ID + logging
│   │   └── routes/
│   │       ├── health.js                # GET /health
│   │       └── metrics.js               # All /api/metrics routes
│   └── services/
│       ├── cacheService.js              # Read-through Redis cache
│       ├── circuitBreakerService.js     # Circuit breaker state machine
│       ├── externalDataSimulator.js     # Simulated external service
│       ├── metricsService.js            # In-memory store + aggregation
│       ├── rateLimitService.js          # Lua-atomic rate limiter
│       └── redisService.js              # Redis client singleton
├── tests/
│   ├── unit/
│   │   ├── circuitBreaker.test.js
│   │   └── rateLimiter.test.js
│   └── integration/
│       ├── api.test.js
│       ├── circuitBreaker.integration.test.js
│       └── rateLimit.test.js
├── Dockerfile
├── docker-compose.yml
├── .env.example
└── package.json
```
