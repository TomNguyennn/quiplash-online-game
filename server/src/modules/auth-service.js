'use strict';

const apiRequest = require('../../shared/api-client');

async function request(route, credentials) {
    const { response, data } = await apiRequest(`player/${route}`, 'POST', credentials);
    if (typeof data.result !== 'boolean' || typeof data.msg !== 'string') {
        return { ok: false, statusCode: response.status, message: 'Invalid authentication response' };
    }
    return { ok: response.ok && data.result, statusCode: response.status, message: data.msg,
        ...(data.player ? { player: data.player } : {}) };
}

module.exports = {
    register: (credentials) => request('register', credentials),
    login: (credentials) => request('login', credentials),
};

