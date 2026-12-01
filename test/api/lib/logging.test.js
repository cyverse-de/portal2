const { describe, test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const express = require('express')
const expressWinston = require('express-winston')

const {
    resolveLogLevel,
    resolveLogLabel,
    REQUEST_LOG_MSG,
    ERROR_LOG_MSG,
} = require('../../../src/api/lib/logging')

describe('resolveLogLevel', () => {
    // LOG_LEVEL wins; otherwise only explicit development is verbose.
    const cases = [
        { env: { NODE_ENV: 'development' }, level: 'debug' },
        { env: { NODE_ENV: 'production' }, level: 'info' },
        { env: {}, level: 'info' },
        { env: { NODE_ENV: 'staging' }, level: 'info' },
        { env: { LOG_LEVEL: 'warn', NODE_ENV: 'development' }, level: 'warn' },
        { env: { LOG_LEVEL: 'error', NODE_ENV: 'production' }, level: 'error' },
    ]
    for (const { env, level } of cases) {
        test(`${JSON.stringify(env)} -> ${level}`, () => {
            assert.equal(resolveLogLevel(env), level)
        })
    }
})

describe('resolveLogLabel', () => {
    const cases = [
        { env: { NODE_ENV: 'development' }, label: 'DEV' },
        { env: { NODE_ENV: 'production' }, label: 'PROD' },
        { env: {}, label: 'PROD' },
        { env: { NODE_ENV: 'staging' }, label: 'PROD' },
    ]
    for (const { env, label } of cases) {
        test(`${JSON.stringify(env)} -> ${label}`, () => {
            assert.equal(resolveLogLabel(env), label)
        })
    }
})

describe('no console.* logging bypasses in src/api (L8)', () => {
    const apiDir = path.join(__dirname, '..', '..', '..', 'src', 'api')

    function jsFiles(dir) {
        const out = []
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name)
            if (entry.isDirectory()) out.push(...jsFiles(full))
            else if (entry.name.endsWith('.js')) out.push(full)
        }
        return out
    }

    // Route/handler code must log through the redacting winston logger, not
    // console.*, which bypasses redaction and the configured level.
    const CONSOLE_RE = /console\.(log|error|warn|info)\s*\(/
    // models/index.js is the one justified exception: the logger module depends
    // on it (logging -> auth -> models), so it cannot require the logger.
    const EXEMPT = new Set(['models/index.js'])

    // Strip line comments so commented-out console.* lines don't trip the guard.
    const stripComments = src =>
        src
            .split('\n')
            .map(line => line.replace(/\/\/.*$/, ''))
            .join('\n')

    for (const file of jsFiles(apiDir)) {
        const rel = path.relative(apiDir, file)
        if (EXEMPT.has(rel)) continue
        test(`${rel} has no console.* call`, () => {
            const src = stripComments(fs.readFileSync(file, 'utf8'))
            const match = src.match(CONSOLE_RE)
            assert.equal(match, null, match && `found ${match[0]}`)
        })
    }
})

// Uses the Express request prototype so the loggableUserID getter applies.
// ip is a getter on that prototype, so it must be defined, not assigned.
function fakeReq({ ip = '10.0.0.1', url = '/services', user } = {}) {
    const req = Object.assign(Object.create(express.request), {
        method: 'GET',
        url,
        originalUrl: url,
        headers: {},
        query: {},
        kauth: user
            ? {
                  grant: {
                      access_token: { content: { preferred_username: user } },
                  },
              }
            : undefined,
    })

    return Object.defineProperty(req, 'ip', { value: ip })
}

// A stub winstonInstance records the message synchronously.
function logRequest(req) {
    let message
    const middleware = expressWinston.logger({
        msg: REQUEST_LOG_MSG,
        winstonInstance: { log: info => (message = info.message) },
    })
    const res = { statusCode: 200, end() {}, getHeader() {} }

    middleware(req, res, () => res.end())

    return message.replace(/ \d+ms$/, '')
}

function logError(req, err) {
    let message
    const middleware = expressWinston.errorLogger({
        msg: ERROR_LOG_MSG,
        winstonInstance: { log: info => (message = info.message) },
    })

    middleware(err, req, { statusCode: 500 }, () => {})

    return message
}

// Request data must appear verbatim. If the logger evaluates it as lodash
// template source, the "7*6" markers render as 42 and these cases fail.
describe('request log line', () => {
    const cases = [
        {
            name: 'ordinary request',
            req: { user: 'alice' },
            line: 'HTTP 10.0.0.1 alice GET /services 200',
        },
        {
            name: 'logged-out request',
            req: {},
            line: 'HTTP 10.0.0.1 logged-out-user GET /services 200',
        },
        {
            name: 'interpolate marker in URL',
            req: { url: '/{{7*6}}' },
            line: 'HTTP 10.0.0.1 logged-out-user GET /{{7*6}} 200',
        },
        {
            name: 'evaluate marker in URL',
            req: { url: '/{{0}}<%print(7*6)%>' },
            line: 'HTTP 10.0.0.1 logged-out-user GET /{{0}}<%print(7*6)%> 200',
        },
        {
            name: 'escape marker in URL',
            req: { url: '/{{0}}<%-7*6%>' },
            line: 'HTTP 10.0.0.1 logged-out-user GET /{{0}}<%-7*6%> 200',
        },
        {
            name: 'marker in forwarded IP',
            req: { ip: '{{7*6}}' },
            line: 'HTTP {{7*6}} logged-out-user GET /services 200',
        },
        {
            name: 'marker in username',
            req: { user: '{{7*6}}' },
            line: 'HTTP 10.0.0.1 {{7*6}} GET /services 200',
        },
    ]
    for (const { name, req, line } of cases) {
        test(name, () => {
            assert.equal(logRequest(fakeReq(req)), line)
        })
    }
})

describe('error log line', () => {
    const cases = [
        {
            name: 'ordinary error',
            req: { user: 'alice' },
            message: 'boom',
            line: 'HTTP Error 10.0.0.1 alice GET /services boom 500',
        },
        {
            name: 'marker in error message',
            req: {},
            message: '{{7*6}}',
            line: 'HTTP Error 10.0.0.1 logged-out-user GET /services {{7*6}} 500',
        },
        {
            name: 'marker in URL',
            req: { url: '/{{0}}<%print(7*6)%>' },
            message: 'boom',
            line: 'HTTP Error 10.0.0.1 logged-out-user GET /{{0}}<%print(7*6)%> boom 500',
        },
    ]
    for (const { name, req, message, line } of cases) {
        test(name, () => {
            assert.equal(logError(fakeReq(req), new Error(message)), line)
        })
    }
})
