import {
  doesRoomExist, isUserInARoom, getRoomUserData, isUserHost, removeSocketLatencyData,
  getJoinData, createRoom, addUserToRoom, clearSocketLatencyInterval,
  getUserRoomId, isUserInRoom, updateUserMedia, makeUserHost, updateUserPlayerState,
  getSocketPingSecret, updateSocketLatency, setSocketLatencyIntervalId, doesSocketHaveRtt,
  setIsPartyPausingEnabledInSocketRoom, updateUserSyncFlexibility, setIsAutoHostEnabledInSocketRoom,
  isPartyPausingEnabledInSocketRoom, isAutoHostEnabledInSocketRoom, initSocketLatencyData,
} from './state';

import {
  removeUserAndUpdateRoom, emitToSocket, logSocket, emitAdjustedUserDataToRoom, announceNewHost,
  emitPlayerStateUpdateToRoom, emitMediaUpdateToRoom, sendPing, emitToSocketRoom, logRoomStats,
  emitToUserRoomExcept, logSocketStats, logRoomsStats, log,
} from './actions';

import {
  ValidationError, requireObject, requireString, requireBoolean, cleanPlayerState, cleanMedia,
  cleanThumb, cleanUsername, cleanString, finiteNumberOr, MAX_ROOM_ID_LENGTH, MAX_PRODUCT_LENGTH,
  MAX_MESSAGE_LENGTH, MAX_SOCKET_ID_LENGTH,
} from './validation';

const join = ({ server, socket, data }) => {
  if (!doesSocketHaveRtt(socket.id)) {
    // Ignore join if we don't have rtt yet.
    // Client should never do this so this just exists for bad actors
    logSocket({ socketId: socket.id, message: 'Socket tried to join without finishing initial ping/pong' });
    socket.disconnect(true);
    return;
  }

  requireObject(data);
  const roomId = requireString(data.roomId, MAX_ROOM_ID_LENGTH);
  const desiredUsername = cleanUsername(data.desiredUsername);
  const desiredPartyPausingEnabled = data.desiredPartyPausingEnabled === true;
  const desiredAutoHostEnabled = data.desiredAutoHostEnabled === true;
  const thumb = cleanThumb(data.thumb);
  const playerProduct = cleanString(data.playerProduct, MAX_PRODUCT_LENGTH);
  const {
    state, time, duration, playbackRate,
  } = cleanPlayerState(data);
  const media = cleanMedia(data.media);
  const syncFlexibility = finiteNumberOr(data.syncFlexibility, 0);

  if (isUserInARoom(socket.id)) {
    removeUserAndUpdateRoom({ server, socketId: socket.id });
  }

  if (!doesRoomExist(roomId)) {
    log('Creating room:', roomId);

    createRoom({
      id: roomId,
      isPartyPausingEnabled: desiredPartyPausingEnabled,
      isAutoHostEnabled: desiredAutoHostEnabled,
      hostId: socket.id,
    });

    logRoomsStats();
  }

  addUserToRoom({
    socketId: socket.id,
    roomId,
    desiredUsername,
    thumb,
    playerProduct,
  });

  logSocket({ socketId: socket.id, message: `join "${roomId}"` });

  updateUserPlayerState({
    socketId: socket.id, state, time, duration, playbackRate,
  });

  updateUserSyncFlexibility({
    socketId: socket.id,
    syncFlexibility,
  });

  updateUserMedia({
    socketId: socket.id,
    media,
  });

  // Broadcast user joined to everyone but this
  emitAdjustedUserDataToRoom({
    server,
    exceptSocketId: socket.id,
    eventName: 'userJoined',
    userData: getRoomUserData(socket.id),
  });

  emitToSocket({
    server,
    socketId: socket.id,
    eventName: 'joinResult',
    data: {
      success: true,
      ...getJoinData({ roomId, socketId: socket.id }),
    },
  });

  logSocketStats();
  logRoomStats(roomId);
};

const disconnect = ({ server, socket }) => {
  logSocket({ socketId: socket.id, message: 'disconnect' });

  if (isUserInARoom(socket.id)) {
    const roomId = removeUserAndUpdateRoom({ server, socketId: socket.id });
    if (roomId != null) {
      logRoomStats(roomId);
    }
  }

  clearSocketLatencyInterval(socket.id);
  removeSocketLatencyData(socket.id);

  logSocketStats();
};

const transferHost = ({ server, socket, data }) => {
  const desiredHostId = requireString(data, MAX_SOCKET_ID_LENGTH);

  if (!isUserInARoom(socket.id) || !isUserHost(socket.id)) {
    socket.disconnect(true);
    return;
  }

  const roomId = getUserRoomId(socket.id);
  if (!isUserInRoom({ roomId, socketId: desiredHostId })) {
    socket.disconnect(true);
    return;
  }

  logSocket({
    socketId: socket.id,
    message: `Transferring host to: [${desiredHostId}] ${getRoomUserData(desiredHostId).username}`,
  });
  makeUserHost(desiredHostId);
  announceNewHost({
    server,
    roomId,
    hostId: desiredHostId,
  });
};

const playerStateUpdate = ({ server, socket, data }) => {
  if (!isUserInARoom(socket.id)) {
    socket.disconnect(true);
    return;
  }

  const {
    state, time, duration, playbackRate,
  } = cleanPlayerState(requireObject(data));

  updateUserPlayerState({
    socketId: socket.id, state, time, duration, playbackRate,
  });

  emitPlayerStateUpdateToRoom({ server, socketId: socket.id });
};

const mediaUpdate = ({ server, socket, data }) => {
  if (!isUserInARoom(socket.id)) {
    socket.disconnect(true);
    return;
  }

  requireObject(data);
  const {
    state, time, duration, playbackRate,
  } = cleanPlayerState(data);
  const media = cleanMedia(data.media);
  const userInitiated = data.userInitiated === true;

  updateUserPlayerState({
    socketId: socket.id, state, time, duration, playbackRate,
  });

  updateUserMedia({
    socketId: socket.id,
    media,
  });

  const makeHost = userInitiated && !isUserHost(socket.id)
    && isAutoHostEnabledInSocketRoom(socket.id);

  if (makeHost) {
    // Emit to user that they are host now
    makeUserHost(socket.id);
    emitToSocket({
      server,
      socketId: socket.id,
      eventName: 'newHost',
      data: socket.id,
    });

    logSocket({
      socketId: socket.id,
      message: 'Making host because user initiated media change',
    });
  }

  emitMediaUpdateToRoom({ server, socketId: socket.id, makeHost });
};

const slPong = ({
  server, pingInterval, socket, data: secret,
}) => {
  const expectedSecret = getSocketPingSecret(socket.id);
  if (expectedSecret === null || secret !== expectedSecret) {
    logSocket({
      socketId: socket.id,
      message: 'Incorrect ping secret',
    });

    socket.disconnect(true);
    return;
  }

  updateSocketLatency(socket.id);

  setSocketLatencyIntervalId({
    socketId: socket.id,
    intervalId: setTimeout(() => {
      sendPing({ server, socketId: socket.id });
    }, pingInterval),
  });
};

const sendMessage = ({ server, socket, data }) => {
  if (!isUserInARoom(socket.id)) {
    socket.disconnect(true);
    return;
  }

  if (typeof data !== 'string') {
    throw new ValidationError('Expected a string');
  }

  const text = data.slice(0, MAX_MESSAGE_LENGTH);
  if (text.trim().length === 0) {
    return;
  }

  emitToUserRoomExcept({
    server,
    eventName: 'newMessage',
    data: {
      text,
      senderId: socket.id,
    },
    exceptSocketId: socket.id,
  });
};

const setPartyPausingEnabled = ({ server, socket, data }) => {
  const isPartyPausingEnabled = requireBoolean(data);

  if (!isUserInARoom(socket.id) || !isUserHost(socket.id)) {
    socket.disconnect(true);
    return;
  }

  logSocket({
    socketId: socket.id,
    message: `set party pausing to: ${isPartyPausingEnabled}`,
  });

  setIsPartyPausingEnabledInSocketRoom({ socketId: socket.id, isPartyPausingEnabled });

  // Emitting to everyone including sender as an ack that it went through
  emitToSocketRoom({
    server,
    socketId: socket.id,
    eventName: 'setPartyPausingEnabled',
    data: isPartyPausingEnabled,
  });
};

const setAutoHostEnabled = ({ server, socket, data }) => {
  const isAutoHostEnabled = requireBoolean(data);

  if (!isUserInARoom(socket.id) || !isUserHost(socket.id)) {
    socket.disconnect(true);
    return;
  }

  logSocket({
    socketId: socket.id,
    message: `set auto host to: ${isAutoHostEnabled}`,
  });

  setIsAutoHostEnabledInSocketRoom({ socketId: socket.id, isAutoHostEnabled });

  // Emitting to everyone including sender as an ack that it went through
  emitToSocketRoom({
    server,
    socketId: socket.id,
    eventName: 'setAutoHostEnabled',
    data: isAutoHostEnabled,
  });
};

const partyPause = ({ server, socket, data }) => {
  const isPause = requireBoolean(data);

  if (!isUserInARoom(socket.id) || !isPartyPausingEnabledInSocketRoom(socket.id)) {
    socket.disconnect(true);
    return;
  }

  emitToSocketRoom({
    server,
    socketId: socket.id,
    eventName: 'partyPause',
    data: {
      senderId: socket.id,
      isPause,
    },
  });
};

const syncFlexibilityUpdate = ({ server, socket, data }) => {
  const syncFlexibility = finiteNumberOr(data, 0);

  if (!isUserInARoom(socket.id)) {
    socket.disconnect(true);
    return;
  }

  updateUserSyncFlexibility({
    socketId: socket.id,
    syncFlexibility,
  });

  emitToUserRoomExcept({
    server,
    eventName: 'syncFlexibilityUpdate',
    data: {
      syncFlexibility,
      id: socket.id,
    },
    exceptSocketId: socket.id,
  });
};

const kick = ({ server, socket, data }) => {
  const id = requireString(data, MAX_SOCKET_ID_LENGTH);

  if (!isUserInARoom(socket.id) || !isUserHost(socket.id)) {
    socket.disconnect(true);
    return;
  }

  const roomId = getUserRoomId(socket.id);
  if (!isUserInRoom({ roomId, socketId: id })) {
    socket.disconnect(true);
    return;
  }

  logSocket({
    socketId: socket.id,
    message: `Kicking: [${id}] ${getRoomUserData(id).username}`,
  });

  emitToSocket({
    server,
    socketId: id,
    eventName: 'kicked',
    data: null,
  });

  // Actually remove the kicked user. Previously the server only asked the client to leave, so a
  // modified client could ignore the kick and stay in the room.
  // Disconnecting triggers the normal disconnect handler, which removes them from the room.
  server.sockets.sockets.get(id)?.disconnect(true);
};

const eventHandlers = {
  join,
  slPong,
  playerStateUpdate,
  mediaUpdate,
  syncFlexibilityUpdate,
  transferHost,
  sendMessage,
  setPartyPausingEnabled,
  setAutoHostEnabled,
  partyPause,
  disconnect,
  kick,
};

// Per-socket flood protection
const RATE_LIMIT_WINDOW_MS = 10000;
const MAX_EVENTS_PER_WINDOW = 100;
const MAX_MESSAGES_PER_WINDOW = 10;

const attachEventHandlers = ({ server, pingInterval }) => {
  server.on('connection', (socket) => {
    const forwardedHeader = socket.handshake.headers['x-forwarded-for'];
    const addressInfo = forwardedHeader
      ? `${forwardedHeader} (${socket.conn.remoteAddress})`
      : socket.conn.remoteAddress;

    logSocket({ socketId: socket.id, message: `connection: ${addressInfo}` });
    initSocketLatencyData(socket.id);
    sendPing({ server, socketId: socket.id });
    logSocketStats();

    let windowStart = Date.now();
    let eventCount = 0;
    let messageCount = 0;

    Object.entries(eventHandlers).forEach(([name, handler]) => {
      socket.on(name, (data) => {
        if (name !== 'disconnect') {
          const now = Date.now();
          if (now - windowStart > RATE_LIMIT_WINDOW_MS) {
            windowStart = now;
            eventCount = 0;
            messageCount = 0;
          }

          eventCount += 1;
          if (eventCount > MAX_EVENTS_PER_WINDOW) {
            logSocket({ socketId: socket.id, message: 'Too many events, disconnecting' });
            socket.disconnect(true);
            return;
          }

          if (name === 'sendMessage') {
            messageCount += 1;
            if (messageCount > MAX_MESSAGES_PER_WINDOW) {
              // Silently drop chat spam rather than disconnecting
              return;
            }
          }
        }

        // An exception thrown here would otherwise be uncaught and crash the whole server, so
        // any bad input only ever affects the socket that sent it.
        try {
          // TODO: eventually pass in state to everything rather than having it all global
          // TODO: move ping interval into state too
          handler({
            server, pingInterval, socket, data,
          });
        } catch (e) {
          const reason = e instanceof ValidationError ? 'Invalid data' : 'Error';
          logSocket({
            socketId: socket.id,
            message: `${reason} handling "${name}": ${e.message}`,
          });

          if (name !== 'disconnect') {
            socket.disconnect(true);
          } else {
            console.error(e);
          }
        }
      });
    });
  });
};

export default attachEventHandlers;
