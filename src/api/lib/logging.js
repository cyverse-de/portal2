const { createLogger, format, transports, addColors } = require('winston')
const { combine, timestamp, label, printf, colorize } = format
const express = require('express')
const expressWinston = require('express-winston')
const { getUserID } = require('./auth')

// Log level is opt-in verbose: LOG_LEVEL wins if set, otherwise only an
// explicit NODE_ENV=development gets 'debug'; everything else (production, or
// an unset/unexpected value) defaults to 'info' so production isn't verbose.
function resolveLogLevel(env = process.env) {
    return env.LOG_LEVEL || (env.NODE_ENV === 'development' ? 'debug' : 'info')
}

function resolveLogLabel(env = process.env) {
    return env.NODE_ENV === 'development' ? 'DEV' : 'PROD'
}

const logLevel = resolveLogLevel()
const logLabel = resolveLogLabel()

const formatMeta = meta => {
    const splat = meta[Symbol.for('splat')]
    if (splat && splat.length) return splat.join(' ')
    return ''
}

const logFormat = printf(
    ({ level, message, label, timestamp, ...meta }) =>
        `${timestamp} [${label}] ${level}: ${message} ${formatMeta(meta)}`
)

const logger = createLogger({
    level: logLevel,
    format: combine(
        label({ label: logLabel }),
        timestamp(),
        logFormat,
        colorize({ all: true })
    ),
    transports: [new transports.Console()],
})

addColors({
    error: 'red',
    warn: 'yellow',
    info: 'cyan',
    debug: 'green',
})

const getLoggableUserID = req => getUserID(req) || 'logged-out-user'

// The msg templates can only read req, res, and err, so this getter gives them
// the user ID. The getter runs when the log line is made, after Keycloak sets
// req.kauth.
Object.defineProperty(express.request, 'loggableUserID', {
    configurable: true,
    get() {
        return getLoggableUserID(this)
    },
})

// The msg options must be static strings. express-winston compiles the return
// value of a msg function as a lodash template, so request data in that value
// becomes executable template source (CWE-94). With a static string, lodash
// compiles only this trusted text and inserts request data as plain values.
// Never log request bodies: they can contain passwords, tokens, and other
// sensitive data.

/** Message template for each completed HTTP request. */
const REQUEST_LOG_MSG =
    'HTTP {{req.ip}} {{req.loggableUserID}} {{req.method}} {{req.url}} {{res.statusCode}} {{res.responseTime}}ms'

/** Message template for each error that reaches the error logger. */
const ERROR_LOG_MSG =
    'HTTP Error {{req.ip}} {{req.loggableUserID}} {{req.method}} {{req.url}} {{err.message}} {{res.statusCode}}'

const requestLogger = expressWinston.logger({
    transports: [new transports.Console()],
    msg: REQUEST_LOG_MSG,
    format: combine(
        label({ label: logLabel }),
        timestamp(),
        logFormat,
        colorize({ all: true })
    ),
})

const errorLogger = expressWinston.errorLogger({
    transports: [new transports.Console()],
    msg: ERROR_LOG_MSG,
    format: combine(
        label({ label: logLabel }),
        timestamp(),
        logFormat,
        colorize({ all: true })
    ),
})

module.exports = {
    logger,
    requestLogger,
    errorLogger,
    REQUEST_LOG_MSG,
    ERROR_LOG_MSG,
    resolveLogLevel,
    resolveLogLabel,
}
