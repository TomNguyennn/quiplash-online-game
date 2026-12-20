'use strict';

const apiRequest = require('../../shared/api-client');

async function request(route, credentials, additionalHeaders = {}) {
    const { response, data } = await apiRequest(`player/${route}`, 'POST', credentials, additionalHeaders);
    if (typeof data.result !== 'boolean' || typeof data.msg !== 'string') {
        return { ok: false, statusCode: response.status, message: 'Invalid authentication response' };
    }
    return { ok: response.ok && data.result, statusCode: response.status, message: data.msg,
        ...(data.player ? { player: data.player } : {}) };
}

module.exports = {
    register: (credentials, idempotencyKey) => request('register', credentials,
        { 'Idempotency-Key': idempotencyKey }),
    login: (credentials) => request('login', credentials),
};

