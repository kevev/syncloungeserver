const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const { FakeServer, uniqueRoom } = require('./helpers');

// The server logs every event; keep test output readable unless debugging
if (!process.env.DEBUG) {
  console.log = () => {};
}

const server = new FakeServer();
after(() => server.closeAll());

describe('join', () => {
  it('creates a room and makes the first user host', async () => {
    const roomId = uniqueRoom();
    const socket = await server.connectAndJoin(roomId);

    const { data } = socket.lastReceived('joinResult');
    assert.equal(data.success, true);
    assert.equal(data.hostId, socket.id);
    assert.equal(data.user.id, socket.id);
    assert.deepEqual(data.users, {});
  });

  it('tells existing users about a new user, and the new user about existing ones', async () => {
    const roomId = uniqueRoom();
    const alice = await server.connectAndJoin(roomId, { desiredUsername: 'alice' });
    const bob = await server.connectAndJoin(roomId, { desiredUsername: 'bob' });

    assert.equal(alice.lastReceived('userJoined').data.username, 'bob');
    assert.equal(bob.lastReceived('joinResult').data.users[alice.id].username, 'alice');
  });

  it('makes duplicate usernames unique', async () => {
    const roomId = uniqueRoom();
    await server.connectAndJoin(roomId, { desiredUsername: 'bob' });
    const second = await server.connectAndJoin(roomId, { desiredUsername: 'bob' });
    const third = await server.connectAndJoin(roomId, { desiredUsername: 'bob(x' });
    const fourth = await server.connectAndJoin(roomId, { desiredUsername: 'bob' });

    const names = [second, third, fourth]
      .map((s) => s.lastReceived('joinResult').data.user.username);
    assert.notEqual(names[0], 'bob');
    assert.equal(new Set(['bob', ...names]).size, 4);
  });

  it('uses "Guest" for missing or non-string usernames', async () => {
    const roomId = uniqueRoom();
    const numeric = await server.connectAndJoin(roomId, { desiredUsername: 12345 });
    const blank = await server.connectAndJoin(roomId, { desiredUsername: '   ' });

    assert.match(numeric.lastReceived('joinResult').data.user.username, /^Guest/);
    assert.match(blank.lastReceived('joinResult').data.user.username, /^Guest/);
  });

  it('disconnects a socket that sends join with no data, without crashing', async () => {
    const socket = await server.connect();
    await socket.send('join');
    assert.equal(socket.disconnected, true);
  });

  it('disconnects a socket that joins before the initial ping/pong', async () => {
    const socket = server.connectWithoutPong();
    await socket.send('join', { roomId: uniqueRoom() });
    assert.equal(socket.disconnected, true);
    assert.equal(socket.lastReceived('joinResult'), undefined);
  });

  it('strips control characters from usernames', async () => {
    const socket = await server.connectAndJoin(uniqueRoom(), { desiredUsername: 'ev\nil\u0000' });
    assert.equal(socket.lastReceived('joinResult').data.user.username, 'evil');
  });
});

describe('avatar (thumb) URLs', () => {
  const joinWithThumb = async (thumb) => {
    const roomId = uniqueRoom();
    const watcher = await server.connectAndJoin(roomId);
    await server.connectAndJoin(roomId, { thumb });
    return watcher.lastReceived('userJoined').data.thumb;
  };

  it('keeps plex.tv avatar URLs', async () => {
    assert.equal(
      await joinWithThumb('https://plex.tv/users/abc123/avatar?c=1700000000'),
      'https://plex.tv/users/abc123/avatar?c=1700000000',
    );
    assert.equal(
      await joinWithThumb('https://assets.plex.tv/images/avatar.png'),
      'https://assets.plex.tv/images/avatar.png',
    );
  });

  it('drops avatar URLs on other hosts, to avoid IP logging', async () => {
    assert.equal(await joinWithThumb('https://evil.example/track.png'), null);
    assert.equal(await joinWithThumb('https://plex.tv.evil.example/a.png'), null);
    assert.equal(await joinWithThumb('https://evilplex.tv/a.png'), null);
    assert.equal(await joinWithThumb('https://plex.tv@evil.example/a.png'), null);
    assert.equal(await joinWithThumb('https://user:pw@plex.tv/a.png'), null);
    assert.equal(await joinWithThumb('https://plex.tv:8443/a.png'), null);
  });

  it('drops non-https and non-URL values', async () => {
    assert.equal(await joinWithThumb('http://plex.tv/users/abc/avatar'), null);
    // eslint-disable-next-line no-script-url
    assert.equal(await joinWithThumb('javascript:alert(1)'), null);
    assert.equal(await joinWithThumb('not a url'), null);
    assert.equal(await joinWithThumb(42), null);
    assert.equal(await joinWithThumb(undefined), null);
  });
});

describe('playerStateUpdate', () => {
  it('disconnects a socket that sends no data, without crashing', async () => {
    const socket = await server.connectAndJoin(uniqueRoom());
    await socket.send('playerStateUpdate');
    assert.equal(socket.disconnected, true);
  });

  it('relays a cleaned state to other users', async () => {
    const roomId = uniqueRoom();
    const alice = await server.connectAndJoin(roomId);
    const bob = await server.connectAndJoin(roomId);

    await bob.send('playerStateUpdate', {
      state: 'bogus', time: 'NaN', duration: 5000, playbackRate: 1,
    });

    const { data } = alice.lastReceived('playerStateUpdate');
    assert.equal(data.id, bob.id);
    assert.equal(data.state, 'stopped');
    assert.equal(data.time, 0);
    assert.equal(bob.disconnected, false);
  });

  it('disconnects a socket that is not in a room', async () => {
    const socket = await server.connect();
    await socket.send('playerStateUpdate', { state: 'playing' });
    assert.equal(socket.disconnected, true);
  });
});

describe('mediaUpdate', () => {
  it('only passes on allow-listed media fields', async () => {
    const roomId = uniqueRoom();
    const alice = await server.connectAndJoin(roomId);
    const bob = await server.connectAndJoin(roomId);

    await bob.send('mediaUpdate', {
      state: 'playing',
      time: 0,
      duration: 1000,
      playbackRate: 1,
      media: {
        title: 'Movie',
        ratingKey: 123,
        mediaIndex: 0,
        machineIdentifier: 'abc',
        evil: '<script>',
        Media: [{ huge: 'x'.repeat(1000) }],
      },
    });

    const { data } = alice.lastReceived('mediaUpdate');
    assert.deepEqual(data.media, {
      title: 'Movie', ratingKey: '123', mediaIndex: 0, machineIdentifier: 'abc',
    });
  });
});

describe('sendMessage', () => {
  it('relays chat to the other users only', async () => {
    const roomId = uniqueRoom();
    const alice = await server.connectAndJoin(roomId);
    const bob = await server.connectAndJoin(roomId);

    await bob.send('sendMessage', 'hello');

    assert.deepEqual(alice.lastReceived('newMessage').data, { text: 'hello', senderId: bob.id });
    assert.equal(bob.lastReceived('newMessage'), undefined);
  });

  it('disconnects a socket that sends a non-string message', async () => {
    const socket = await server.connectAndJoin(uniqueRoom());
    await socket.send('sendMessage', { text: 'hi' });
    assert.equal(socket.disconnected, true);
  });

  it('drops chat beyond 10 messages per 10 seconds without disconnecting', async () => {
    const roomId = uniqueRoom();
    const alice = await server.connectAndJoin(roomId);
    const bob = await server.connectAndJoin(roomId);

    for (let i = 0; i < 15; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await bob.send('sendMessage', `spam ${i}`);
    }

    assert.equal(alice.receivedEvents('newMessage').length, 10);
    assert.equal(bob.disconnected, false);
  });
});

describe('host-only actions', () => {
  it('rejects a non-boolean partyPause / setPartyPausingEnabled', async () => {
    const roomId = uniqueRoom();
    const host = await server.connectAndJoin(roomId);
    const guest = await server.connectAndJoin(roomId);

    await guest.send('partyPause', 'yes');
    await host.send('setPartyPausingEnabled', 'true');

    assert.equal(guest.disconnected, true);
    assert.equal(host.disconnected, true);
  });

  it('lets the host kick a user and actually removes them', async () => {
    const roomId = uniqueRoom();
    const host = await server.connectAndJoin(roomId);
    const guest = await server.connectAndJoin(roomId);

    await host.send('kick', guest.id);

    assert.notEqual(guest.lastReceived('kicked'), undefined);
    assert.equal(guest.disconnected, true);
    assert.deepEqual(host.lastReceived('userLeft').data, { id: guest.id });
  });

  it('disconnects a guest that tries to kick', async () => {
    const roomId = uniqueRoom();
    const host = await server.connectAndJoin(roomId);
    const guest = await server.connectAndJoin(roomId);

    await guest.send('kick', host.id);

    assert.equal(guest.disconnected, true);
    assert.equal(host.disconnected, false);
  });

  it('transfers host to another user in the room', async () => {
    const roomId = uniqueRoom();
    const host = await server.connectAndJoin(roomId);
    const guest = await server.connectAndJoin(roomId);

    await host.send('transferHost', guest.id);

    assert.equal(host.lastReceived('newHost').data, guest.id);
    assert.equal(guest.lastReceived('newHost').data, guest.id);
  });

  it('picks a new host when the host leaves', async () => {
    const roomId = uniqueRoom();
    const host = await server.connectAndJoin(roomId);
    const guest = await server.connectAndJoin(roomId);

    host.disconnect();
    await guest.send('syncFlexibilityUpdate', 3000);

    assert.deepEqual(guest.lastReceived('userLeft').data, { id: host.id, newHostId: guest.id });
  });
});

describe('flood protection', () => {
  it('disconnects a socket that sends more than 100 events in 10 seconds', async () => {
    const socket = await server.connectAndJoin(uniqueRoom());

    for (let i = 0; i < 101; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await socket.send('syncFlexibilityUpdate', 3000);
    }

    assert.equal(socket.disconnected, true);
  });
});
