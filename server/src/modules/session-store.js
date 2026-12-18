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
    async reserveRoomCreation(id) {
      const item = container.item(id, id);
      const { resource: session } = await item.read();
      if (session.createdRoomId) return false;
      session.createdRoomId = `pending:${id}`;
      try {
        await item.replace(session, { ifMatch: session._etag });
        return true;
      } catch (error) {
        if (error.code === 412) return false;
        throw error;
      }
    },
    async setCreatedRoom(id, roomCode) {
      const item = container.item(id, id);
      const { resource: session } = await item.read();
      if (session.createdRoomId !== `pending:${id}`) return false;
      session.createdRoomId = roomCode;
      try {
        await item.replace(session, { ifMatch: session._etag });
        return true;
      } catch (error) {
        if (error.code === 412) return false;
        throw error;
      }
    },
  };
}

module.exports = { createSessionStore };
