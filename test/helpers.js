/* eslint-disable max-classes-per-file */
// Test helpers: fake socket.io server and sockets for driving the event handlers directly.
// Tests run against the built code in dist/, so run `npm run build` before `npm test`.

const { EventEmitter } = require('node:events');

// dist/ only exists after a build, so the import plugin cannot resolve it at lint time
// eslint-disable-next-line import/no-unresolved, import/extensions
const { default: attachEventHandlers } = require('../dist/socketserver/handlers');

let nextId = 0;

// Like socket.io v4, deliver events on process.nextTick. That way an exception thrown by a
// handler is a real uncaught exception (which fails the test), just as it would crash the server.
const tick = () => new Promise((resolve) => { setImmediate(resolve); });

class FakeSocket extends EventEmitter {
  constructor(server) {
    super();
    nextId += 1;
    this.id = `socket${nextId}`;
    this.server = server;
    this.handshake = { headers: {} };
    this.conn = { remoteAddress: '127.0.0.1' };
    this.received = [];
    this.disconnected = false;
  }

  // Client -> server event
  async send(eventName, data) {
    process.nextTick(() => this.emit(eventName, data));
    await tick();
  }

  disconnect() {
    if (this.disconnected) {
      return;
    }

    this.disconnected = true;
    this.server.sockets.sockets.delete(this.id);
    process.nextTick(() => this.emit('disconnect', 'server namespace disconnect'));
  }

  lastReceived(eventName) {
    const events = this.received.filter((e) => e.eventName === eventName);
    return events[events.length - 1];
  }

  receivedEvents(eventName) {
    return this.received.filter((e) => e.eventName === eventName);
  }
}

class FakeServer extends EventEmitter {
  constructor() {
    super();
    this.sockets = { sockets: new Map() };
    attachEventHandlers({ server: this, pingInterval: 60 * 60 * 1000 });
  }

  // Server -> client event
  to(socketId) {
    return {
      emit: (eventName, data) => {
        this.sockets.sockets.get(socketId)?.received.push({ eventName, data });
      },
    };
  }

  // Connect a socket without answering the initial ping
  connectWithoutPong() {
    const socket = new FakeSocket(this);
    this.sockets.sockets.set(socket.id, socket);
    this.emit('connection', socket);
    return socket;
  }

  // Connect a socket and complete the initial ping/pong, as the web client does
  async connect() {
    const socket = this.connectWithoutPong();
    await socket.send('slPong', socket.lastReceived('slPing').data);
    return socket;
  }

  async connectAndJoin(roomId, extra = {}) {
    const socket = await this.connect();
    await socket.send('join', {
      roomId,
      desiredUsername: 'user',
      thumb: 'https://plex.tv/users/abc/avatar?c=1',
      state: 'paused',
      time: 0,
      duration: 1000,
      playbackRate: 1,
      ...extra,
    });
    return socket;
  }

  // Disconnect everything so pending ping timers are cleared
  async closeAll() {
    [...this.sockets.sockets.values()].forEach((socket) => socket.disconnect());
    await tick();
  }
}

let roomCounter = 0;
const uniqueRoom = () => {
  roomCounter += 1;
  return `room-${roomCounter}`;
};

module.exports = { FakeServer, uniqueRoom, tick };
