'use strict';

function createSessionStore(container) {
  return {
    async create(session) {
      await container.items.create(session);
    },
    async find(id) {
      try {
        const { resource } = await container.item(id, id).read();
        return resource;
      } catch (error) {
        if (error.code === 404) return undefined;
        throw error;
      }
    },
    async revoke(id) {
      await container.item(id, id).patch([{ op: 'add', path: '/revoked', value: true }]);
    },
  };
}

module.exports = { createSessionStore };
