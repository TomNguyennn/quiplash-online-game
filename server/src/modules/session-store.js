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
    async reserveRoomCreation(id, operationId) {
      const item = container.item(id, id);
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const { resource: session } = await item.read();
        if (session.createdRoomId) {
          if (session.createdRoomId.startsWith('pending:')) {
            return { status: 'PENDING', operationId: session.roomCreationOperationId };
          }
          if (session.roomCreationOperationId !== operationId) return { status: 'ALREADY_CREATED' };
          return { status: 'CREATED', code: session.createdRoomId };
        }
        session.createdRoomId = `pending:${id}`;
        session.roomCreationOperationId = operationId;
        try {
          await item.replace(session, { ifMatch: session._etag });
          return { status: 'PENDING', operationId };
        } catch (error) {
          if (error.code !== 412 || attempt === 7) throw error;
        }
      }
      return { status: 'ALREADY_CREATED' };
    },
    async setCreatedRoom(id, operationId, roomCode) {
      const item = container.item(id, id);
      for (let attempt = 0; attempt < 8; attempt += 1) {
        const { resource: session } = await item.read();
        if (session.roomCreationOperationId !== operationId) return false;
        if (session.createdRoomId === roomCode) return true;
        if (session.createdRoomId !== `pending:${id}`) return false;
        session.createdRoomId = roomCode;
        try {
          await item.replace(session, { ifMatch: session._etag });
          return true;
        } catch (error) {
          if (error.code !== 412 || attempt === 7) throw error;
        }
      }
      return false;
    },
  };
}

module.exports = { createSessionStore };
