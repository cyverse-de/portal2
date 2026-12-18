const { describe, test } = require('node:test')
const assert = require('node:assert/strict')

const { stripIssuerParam } = require('../../../src/api/lib/issuerParam')

const ISS = 'iss=https%3A%2F%2Fauth.example.org%2Frealms%2FTest'

// Runs the middleware against a request double, parsing the query the way
// Express does, and reports whether it redirected or passed the request on.
function run(originalUrl, method = 'GET') {
    const query = Object.fromEntries(
        new URL(originalUrl, 'http://localhost').searchParams
    )
    const result = { redirect: null, nexted: false }
    stripIssuerParam(
        { method, originalUrl, query },
        { redirect: url => (result.redirect = url) },
        () => (result.nexted = true)
    )
    return result
}

describe('stripIssuerParam', () => {
    const redirects = [
        ['only parameter', `/login?${ISS}`, '/login'],
        ['first parameter', `/services?${ISS}&tab=mine`, '/services?tab=mine'],
        ['last parameter', `/services?tab=mine&${ISS}`, '/services?tab=mine'],
        [
            'pending SSO callback',
            `/?auth_callback=1&error=login_required&state=abc&${ISS}`,
            '/?auth_callback=1&error=login_required&state=abc',
        ],
        ['repeated parameter', `/login?${ISS}&${ISS}`, '/login'],
        ['protocol-relative URL', `//evil.example/x?${ISS}`, '/x'],
        ['backslash URL', `/\\evil.example/x?${ISS}`, '/x'],
    ]
    for (const [name, url, expected] of redirects) {
        test(`redirects without iss: ${name}`, () => {
            assert.deepEqual(run(url), { redirect: expected, nexted: false })
        })
    }

    const passes = [
        ['no query string', '/login', 'GET'],
        ['unrelated parameters', '/services?tab=mine&issue=1', 'GET'],
        ['non-GET request', `/api/users?${ISS}`, 'POST'],
    ]
    for (const [name, url, method] of passes) {
        test(`passes through: ${name}`, () => {
            assert.deepEqual(run(url, method), { redirect: null, nexted: true })
        })
    }
})
