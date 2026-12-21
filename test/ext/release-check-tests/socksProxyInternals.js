// Copyright (c) 2026, Oracle and/or its affiliates.

//-----------------------------------------------------------------------------
//
// This software is dual-licensed to you under the Universal Permissive License
// (UPL) 1.0 as shown at https://oss.oracle.com/licenses/upl and Apache License
// 2.0 as shown at http://www.apache.org/licenses/LICENSE-2.0. You may choose
// either license.
//
// If you elect to accept the software under the Apache License, Version 2.0,
// the following applies:
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//    https://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.
//
//-----------------------------------------------------------------------------

// Database-free Mocha checks. TLS cases require OpenSSL.
// npx mocha --no-config test/ext/release-check-tests/socksProxyInternals.js
'use strict';

const assert = require('assert');
const net = require('net');
const tls = require('tls');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { once, EventEmitter } = require('events');
const { negotiateSocksProxy } = require('../../../lib/thin/sqlnet/socksProxy.js');
const NTTCP = require('../../../lib/thin/sqlnet/ntTcp.js');
const constants = require('../../../lib/thin/sqlnet/constants.js');
const oracledb = require('../../../');
const ThinPool = require('../../../lib/thin/pool.js');
const ThinConnection = require('../../../lib/thin/connection.js');
const SessionAtts = require('../../../lib/thin/sqlnet/sessionAtts.js');
const { NetworkSession } = require('../../../lib/thin/sqlnet/networkSession.js');
const { SOLE_INST_DHCACHE: downHostCache, ERR_ALL_OPTIONS_TRIED } =
  require('../../../lib/thin/sqlnet/connStrategy.js');
const { ObfuscatedValue } = require('../../../lib/obfuscation.js');

async function read(socket, length) {
  for (;;) {
    const bytes = socket.read(length);
    if (bytes) return bytes;
    if (socket.destroyed) throw new Error('Socket closed');
    await once(socket, 'readable');
  }
}

async function fixture(serverWork, clientWork) {
  const sockets = new Set();
  const tasks = [];
  const server = net.createServer(socket => {
    sockets.add(socket);
    socket.on('error', () => {});
    const task = serverWork(socket);
    task.catch(() => {});
    tasks.push(task);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const proxy = {host: '127.0.0.1', port: server.address().port};
  let timer;
  try {
    await Promise.race([
      (async () => {
        await clientWork(proxy);
        await Promise.all(tasks);
      })(),
      new Promise((resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Test deadline exceeded')), 3000);
      })
    ]);
  } finally {
    clearTimeout(timer);
    for (const socket of sockets) socket.destroy();
    await new Promise(resolve => server.close(resolve));
  }
}

async function greeting(socket, method = 0) {
  assert.deepStrictEqual(await read(socket, 3), Buffer.from([5, 1, method]));
  socket.write(Buffer.from([5]));
  await new Promise(resolve => setImmediate(resolve));
  socket.write(Buffer.from([method]));
}

async function connectRequest(socket) {
  const header = await read(socket, 4);
  assert.deepStrictEqual(header.subarray(0, 3), Buffer.from([5, 1, 0]));
  let length = header[3] === 1 ? 4 : 16;
  if (header[3] === 3) length = (await read(socket, 1))[0];
  const address = await read(socket, length);
  assert.strictEqual((await read(socket, 2)).readUInt16BE(), 1521);
  return {type: header[3], address};
}

async function client(proxy, host = 'database.invalid') {
  const socket = net.connect(proxy);
  try {
    await negotiateSocksProxy(socket, host, 1521, proxy);
  } finally {
    socket.destroy();
  }
}

// Deliver exact chunks: separate TCP writes can be coalesced by the OS.
class HandshakeSocket extends EventEmitter {
  constructor() {
    super();
    this.writes = [];
    this.trailing = [];
    this.destroyed = false;
    this.paused = false;
  }

  write(data, callback) {
    this.writes.push(Buffer.from(data));
    if (callback) callback();
  }

  pause() {
    this.paused = true;
  }

  unshift(data) {
    this.trailing.push(Buffer.from(data));
  }

  destroy() {
    this.destroyed = true;
    this.emit('close');
  }
}

describe('SOCKS5 protocol and lifecycle internals', function() {
  this.timeout(5000);
  before(function() {
    if (!oracledb.thin) this.skip();
  });
  for (const [host, type, hex] of [
    ['database.invalid', 3, Buffer.from('database.invalid').toString('hex')],
    ['192.0.2.7', 1, 'c0000207'],
    ['bücher.invalid', 3, Buffer.from('xn--bcher-kva.invalid').toString('hex')],
    ['::', 4, '00000000000000000000000000000000'],
    ['::1', 4, '00000000000000000000000000000001'],
    ['2001:db8::', 4, '20010db8000000000000000000000000'],
    ['2001:db8:1:2:3:4:5:6', 4, '20010db8000100020003000400050006'],
    ['2001:db8::7', 4, '20010db8000000000000000000000007'],
    ['::ffff:192.0.2.7', 4, '00000000000000000000ffffc0000207']
  ]) {
    it(`destination ${host}`, () => fixture(async socket => {
      await greeting(socket);
      const request = await connectRequest(socket);
      assert.strictEqual(request.type, type);
      assert.strictEqual(request.address.toString('hex'), hex);
      const reply = Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]);
      for (const byte of reply) {
        socket.write(Buffer.from([byte]));
        await new Promise(resolve => setImmediate(resolve));
      }
    }, proxy => client(proxy, host)));
  }

  describe('deterministic reply framing', function() {
    const credentials = {username: 'u', password: 'p'};
    const method = Buffer.from([5, 2]);
    const auth = Buffer.from([1, 0]);
    const replies = [
      ['IPv4', Buffer.from('050000017f00000105f1', 'hex')],
      ['IPv6', Buffer.from('0500000420010db800000000000000000000000105f1', 'hex')],
      ['domain', Buffer.from([5, 0, 0, 3, 1, 120, 5, 241])],
      ['255-byte bound domain', Buffer.concat([
        Buffer.from([5, 0, 0, 3, 255]), Buffer.alloc(255, 120), Buffer.from([5, 241])
      ])]
    ];

    for (const [name, reply] of replies) {
      it(`accepts every split point in method, authentication and ${name} replies`, async () => {
        const records = [method, auth, reply];
        for (let stage = 0; stage < records.length; stage++) {
          for (let split = 1; split < records[stage].length; split++) {
            const socket = new HandshakeSocket();
            let complete = false;
            const result = negotiateSocksProxy(socket, 'database.invalid', 1521, credentials);
            result.then(() => {
              complete = true;
            }, () => {});
            socket.emit('connect');
            for (let index = 0; index < records.length; index++) {
              if (index === stage) {
                socket.emit('data', records[index].subarray(0, split));
                await Promise.resolve();
                assert.strictEqual(complete, false);
                assert.strictEqual(socket.writes.length, index + 1);
                socket.emit('data', records[index].subarray(split));
              } else {
                socket.emit('data', records[index]);
              }
            }
            await result;
            assert.deepStrictEqual(socket.writes, [
              Buffer.from([5, 1, 2]), Buffer.from([1, 1, 117, 1, 112]),
              Buffer.concat([Buffer.from([5, 1, 0, 3, 16]),
                Buffer.from('database.invalid'), Buffer.from([5, 241])])
            ]);
            assert.strictEqual(socket.paused, true);
            assert.strictEqual(socket.destroyed, false);
            assert.deepStrictEqual(socket.eventNames(), []);
          }
        }
      });

      it(`preserves a large payload coalesced with a ${name} CONNECT reply`, async () => {
        const socket = new HandshakeSocket();
        const result = negotiateSocksProxy(socket, 'database.invalid', 1521, credentials);
        socket.emit('connect');
        socket.emit('data', method);
        socket.emit('data', auth);
        const payload = Buffer.alloc(64 * 1024, 0xa5);
        socket.emit('data', Buffer.concat([reply, payload]));
        await result;
        assert.deepStrictEqual(Buffer.concat(socket.trailing), payload);
        assert.strictEqual(socket.paused, true);
        assert.deepStrictEqual(socket.eventNames(), []);
      });
    }

    for (const stage of ['method', 'authentication', 'CONNECT']) {
      for (const event of ['end', 'close', 'error']) {
        it(`cleans up after ${event} during a partial ${stage} reply`, async () => {
          const socket = new HandshakeSocket();
          const failure = new Error('Proxy socket failed');
          const result = negotiateSocksProxy(socket, 'database.invalid', 1521, credentials);
          const rejected = assert.rejects(result, event === 'error' ?
            err => err === failure : /closed the connection/);
          socket.emit('connect');
          if (stage !== 'method') socket.emit('data', method);
          if (stage === 'CONNECT') socket.emit('data', auth);
          socket.emit('data', Buffer.from([stage === 'authentication' ? 1 : 5]));
          socket.emit(event, failure);
          await rejected;
          assert.strictEqual(socket.destroyed, true);
          assert.deepStrictEqual(socket.eventNames(), []);
          // Repeated close notifications must not re-enter negotiation.
          socket.emit('end');
          socket.emit('close');
          assert.strictEqual(socket.writes.length,
            ['method', 'authentication', 'CONNECT'].indexOf(stage) + 1);
        });
      }
    }
  });

  for (const port of [1, 65535]) {
    it(`encodes a 255-byte destination and port ${port}`, async () => {
      const host = Array(4).fill('x'.repeat(63)).join('.');
      const socket = new HandshakeSocket();
      const result = negotiateSocksProxy(socket, host, port, {});
      socket.emit('connect');
      socket.emit('data', Buffer.from([5, 0]));
      assert.deepStrictEqual(socket.writes[1], Buffer.concat([
        Buffer.from([5, 1, 0, 3, 255]), Buffer.from(host),
        Buffer.from(port === 1 ? [0, 1] : [255, 255])
      ]));
      socket.emit('data', Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
      await result;
    });
  }

  for (const [name, host, port, error] of [
    ['empty hostname', '', 1521, /hostname/],
    ['NUL hostname', 'db\0.invalid', 1521, /hostname/],
    ['256-byte hostname', Array(4).fill('x'.repeat(63)).join('.') + '.', 1521, /hostname/],
    ['zero port', 'db.invalid', 0, /port/],
    ['oversized port', 'db.invalid', 65536, /port/],
    ['fractional port', 'db.invalid', 1.5, /port/]
  ]) {
    it(`rejects ${name} before writing protocol bytes`, async () => {
      const socket = new HandshakeSocket();
      await assert.rejects(negotiateSocksProxy(socket, host, port, {}), error);
      assert.deepStrictEqual(socket.writes, []);
      assert.deepStrictEqual(socket.eventNames(), []);
    });
  }
  it('password authentication', () => fixture(async socket => {
    await greeting(socket, 2);
    assert.deepStrictEqual(await read(socket, 2), Buffer.from([1, 4]));
    assert.strictEqual((await read(socket, 4)).toString(), 'user');
    assert.strictEqual((await read(socket, 1))[0], 6);
    assert.strictEqual((await read(socket, 6)).toString(), 'secret');
    socket.write(Buffer.from([1]));
    await new Promise(resolve => setImmediate(resolve));
    socket.write(Buffer.from([0]));
    await connectRequest(socket);
    socket.write(Buffer.from([5, 0, 0, 3, 1, 120, 0, 0]));
  }, proxy => client({...proxy, username: 'user', password: 'secret'})));

  it('isolates concurrent authentication, including one rejected client', async () => {
    const clients = 6;
    const destinations = new Set();
    let arrived = 0, release;
    const allAuthenticating = new Promise(resolve => {
      release = resolve;
    });
    await fixture(async socket => {
      await greeting(socket, 2);
      assert.deepStrictEqual(await read(socket, 2), Buffer.from([1, 2]));
      const username = (await read(socket, 2)).toString();
      assert.match(username, /^u[0-5]$/);
      assert.strictEqual((await read(socket, 1))[0], 2);
      assert.strictEqual((await read(socket, 2)).toString(), `p${username[1]}`);
      if (++arrived === clients) release();
      await allAuthenticating;
      if (username === 'u0') {
        socket.write(Buffer.from([1, 1]));
      } else {
        socket.write(Buffer.from([1, 0]));
        const request = await connectRequest(socket);
        assert.strictEqual(request.type, 3);
        assert.strictEqual(request.address.toString(), `db${username[1]}.invalid`);
        destinations.add(request.address.toString());
        socket.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
      }
    }, async proxy => {
      const results = await Promise.allSettled(Array.from({length: clients}, (_, i) =>
        client({...proxy, username: `u${i}`, password: `p${i}`}, `db${i}.invalid`)));
      assert.strictEqual(results[0].status, 'rejected');
      assert.match(results[0].reason.message, /authentication failed/);
      for (const result of results.slice(1)) {
        assert.strictEqual(result.status, 'fulfilled');
      }
    });
    assert.strictEqual(destinations.size, clients - 1);
  });

  for (const [name, reply, pattern] of [
    ['CONNECT rejection', [5, 5, 0, 1], /reply 5/],
    ['bad reply version', [4, 0, 0, 1], /Invalid SOCKS/],
    ['nonzero reserved byte', [5, 0, 1, 1], /Invalid SOCKS/],
    ['empty bound domain', [5, 0, 0, 3, 0], /bound hostname/],
    ['bad address type', [5, 0, 0, 9], /address type/]
  ]) {
    it(name, () => fixture(async socket => {
      await greeting(socket);
      await connectRequest(socket);
      socket.write(Buffer.from(reply));
    }, proxy => assert.rejects(client(proxy), pattern)));
  }
  it('authentication downgrade rejected', () => fixture(async socket => {
    assert.deepStrictEqual(await read(socket, 3), Buffer.from([5, 1, 2]));
    socket.write(Buffer.from([5, 0]));
  }, proxy => assert.rejects(client({...proxy, username: 'u', password: 'p'}), /authentication method/)));
  it('wrong proxy password rejected', () => fixture(async socket => {
    await greeting(socket, 2);
    assert.deepStrictEqual(await read(socket, 5), Buffer.from([1, 1, 117, 1, 112]));
    socket.write(Buffer.from([1, 1]));
  }, proxy => assert.rejects(client({...proxy, username: 'u', password: 'p'}), /authentication failed/)));
  it('no acceptable authentication method', () => fixture(async socket => {
    await read(socket, 3);
    socket.write(Buffer.from([5, 255]));
  }, proxy => assert.rejects(client(proxy), /authentication method/)));

  for (const [name, credentials, responses, error, writes] of [
    ['bad method version', {}, [[4, 0]], /authentication method/, 1],
    ['unoffered password method', {}, [[5, 2]], /authentication method/, 1],
    ['bad authentication version', {username: 'u', password: 'p'},
      [[5, 2], [5, 0]], /authentication failed/, 2]
  ]) {
    it(`rejects ${name} without sending CONNECT`, async () => {
      const socket = new HandshakeSocket();
      const rejected = assert.rejects(
        negotiateSocksProxy(socket, 'database.invalid', 1521, credentials), error);
      socket.emit('connect');
      for (const response of responses) socket.emit('data', Buffer.from(response));
      await rejected;
      assert.strictEqual(socket.writes.length, writes);
      assert.strictEqual(socket.destroyed, true);
      assert.deepStrictEqual(socket.eventNames(), []);
    });
  }

  it('truncated CONNECT reply rejected', () => fixture(async socket => {
    await greeting(socket);
    await connectRequest(socket);
    socket.end(Buffer.from([5, 0, 0, 1, 0]));
  }, proxy => assert.rejects(client(proxy), /closed/)));
  it('early close rejected', () => fixture(async socket => {
    await read(socket, 3);
    socket.end();
  }, proxy => assert.rejects(client(proxy), /closed/)));

  it('transport preserves trailing Oracle packet', () => fixture(async socket => {
    await greeting(socket);
    await connectRequest(socket);
    socket.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0,
      0, 8, 0, 0, 2, 0, 0, 0]));
  }, async proxy => {
    const transport = new NTTCP({socksProxy: proxy});
    try {
      await transport.connect({host: 'database.invalid', hostname: 'database.invalid', port: 1521, protocol: 'TCP'});
      transport.startRead();
      const packet = await transport.receive();
      assert.strictEqual(packet.type, 2);
      assert.strictEqual(packet.buf.length, 8);
    } finally {
      transport.disconnect(constants.NSFIMM);
    }
  }));

  it('direct TCP still receives Oracle packets without SOCKS', () => fixture(async socket => {
    await new Promise(resolve => {
      socket.write(Buffer.from([0, 8, 0, 0, 2, 0, 0, 0]), resolve);
    });
  }, async address => {
    const transport = new NTTCP({});
    try {
      await transport.connect({...address, hostname: address.host, protocol: 'TCP'});
      transport.startRead();
      assert.strictEqual((await transport.receive()).type, 2);
    } finally {
      transport.disconnect(constants.NSFIMM);
    }
  }));

  for (const stage of ['method', 'authentication', 'CONNECT']) {
    it(`timeout during ${stage} closes the socket and preserves NJS-510`, () => fixture(async socket => {
      if (stage === 'method') {
        await read(socket, 3);
      } else {
        await greeting(socket, 2);
        assert.deepStrictEqual(await read(socket, 5), Buffer.from([1, 1, 117, 1, 112]));
        if (stage === 'CONNECT') {
          socket.write(Buffer.from([1, 0]));
          await connectRequest(socket);
        }
      }
      const closed = once(socket, 'close');
      socket.resume();
      await closed;
    }, async proxy => {
      const host = 'socks-timeout.invalid';
      assert.strictEqual(downHostCache.isDownHostsCached({host}), false);
      try {
        await assert.rejects(oracledb.getConnection({
          user: 'u', password: 'p', connectString: `${host}:1521/service`,
          socksProxy: {...proxy, username: 'u', password: 'p'},
          transportConnectTimeout: 1
        }), /NJS-510/);
        assert.strictEqual(downHostCache.isDownHostsCached({host}), false);
      } finally {
        downHostCache.downHostsCacheMap.delete(host);
      }
    }));
  }

  it('timeout while connecting to the proxy destroys the pending socket', async () => {
    // An unconnected socket makes TCP establishment stall deterministically,
    // without depending on an external firewall dropping SYN packets.
    const originalConnect = net.connect;
    const socket = new net.Socket();
    const closed = once(socket, 'close');
    net.connect = () => socket;
    try {
      await assert.rejects(oracledb.getConnection({
        user: 'u', password: 'p',
        connectString: 'socks-connect-timeout.invalid:1521/service',
        socksProxy: {host: 'proxy.invalid', port: 1080},
        transportConnectTimeout: 1
      }), /NJS-510/);
      await closed;
      assert(socket.destroyed);
      assert(!socket.listeners('connect').some(listener => listener.name === 'onConnect'));
      assert.strictEqual(socket.listenerCount('data'), 0);
      assert.strictEqual(downHostCache.isDownHostsCached({
        host: 'socks-connect-timeout.invalid'}), false);
    } finally {
      net.connect = originalConnect;
      socket.destroy();
      downHostCache.downHostsCacheMap.delete('socks-connect-timeout.invalid');
    }
  });

  it('direct transport timeout still marks the database down', async function() {
    const host = 'direct-timeout.invalid';
    const session = new NetworkSession();
    session.sAtts = new SessionAtts();
    const transport = new NTTCP(session.sAtts.nt);
    session.ntAdapter = transport;
    // Inject the timeout at the transport boundary to avoid relying on an
    // external address that happens to drop TCP connection attempts.
    const timeoutError = new Error('NJS-510: connection timed out');
    session.connect2 = () => Promise.reject(timeoutError);
    session.getAddress = () => Promise.reject(Object.assign(
      new Error('No more addresses'), {code: ERR_ALL_OPTIONS_TRIED}));
    assert.strictEqual(downHostCache.isDownHostsCached({host}), false);
    try {
      await assert.rejects(session.connect1({host}, {}, {}), err => err === timeoutError);
      assert.strictEqual(downHostCache.isDownHostsCached({host}), true);
      assert.strictEqual(session.ntAdapter, null);
    } finally {
      downHostCache.downHostsCacheMap.delete(host);
    }
  });

  for (const failure of ['construction', 'synchronous write', 'asynchronous write']) {
    it(`clears authentication buffers on ${failure} failure`, async () => {
      const socket = new EventEmitter();
      socket.pause = () => {};
      socket.destroy = () => {};
      const proxy = {username: 'u', password: 'secret'};
      let decoded, authentication;
      const writeError = new Error('Injected authentication write failure');
      socket.write = (data, callback) => {
        if (data[0] === 1) {
          authentication = data;
          if (failure === 'synchronous write') throw writeError;
          assert.notStrictEqual(data.indexOf('secret'), -1);
          setImmediate(() => {
            callback(writeError);
            socket.emit('error', writeError);
          });
        }
      };
      const originalConcat = Buffer.concat;
      try {
        const result = negotiateSocksProxy(socket, 'database.invalid', 1521,
          proxy);
        const rejected = assert.rejects(result, /Injected authentication/);
        socket.emit('connect');
        Buffer.concat = (buffers, ...args) => {
          if (buffers.length === 4) {
            decoded = buffers[3];
            if (failure === 'construction') throw writeError;
          }
          return originalConcat(buffers, ...args);
        };
        socket.emit('data', Buffer.from([5, 2]));
        await rejected;
        assert.deepStrictEqual(decoded, Buffer.alloc(decoded.length));
        assert.strictEqual(proxy.password, 'secret');
        if (authentication) {
          assert.deepStrictEqual(authentication, Buffer.alloc(authentication.length));
        }
        assert.strictEqual(socket.listenerCount('data'), 0);
      } finally {
        Buffer.concat = originalConcat;
      }
    });
  }

  it('retains authentication bytes only until the write completes', async () => {
    const socket = new EventEmitter();
    socket.pause = () => {};
    socket.destroy = () => {};
    let authentication, written;
    socket.write = (data, callback) => {
      if (data[0] === 1) {
        authentication = data;
        written = callback;
      }
    };
    const proxy = {username: 'u', password: 'secret'};
    const result = negotiateSocksProxy(socket, 'database.invalid', 1521, proxy);
    socket.emit('connect');
    socket.emit('data', Buffer.from([5, 2]));
    assert.notStrictEqual(authentication.indexOf('secret'), -1);
    assert.strictEqual(proxy.password, 'secret');
    written();
    assert.deepStrictEqual(authentication, Buffer.alloc(authentication.length));
    socket.emit('data', Buffer.from([1, 0]));
    socket.emit('data', Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
    await result;
  });

  it('rejects scoped IPv6 even if net.isIP does not recognize it', async () => {
    const originalIsIP = net.isIP;
    net.isIP = () => 0;
    try {
      await assert.rejects(negotiateSocksProxy(new HandshakeSocket(), 'fe80::1%eth0', 1521, {}),
        /SOCKS does not support scoped IPv6/);
    } finally {
      net.isIP = originalIsIP;
    }
  });

  it('pool physical connection uses SOCKS', () => fixture(async socket => {
    await greeting(socket);
    const request = await connectRequest(socket);
    assert.strictEqual(request.address.toString(), 'database.invalid');
    socket.write(Buffer.from([5, 5, 0, 1]));
  }, async proxy => {
    const pool = await oracledb.createPool({
      user: 'u', password: 'p', connectString: 'database.invalid:1521/service',
      socksProxy: proxy, poolMin: 0, poolMax: 1
    });
    try {
      await assert.rejects(pool.getConnection(), /NJS-504/);
    } finally {
      await pool.close(0);
    }
  }));

  for (const failure of ['rejection', 'timeout']) {
    it(`listener redirect preserves proxy settings and cleans up after ${failure}`, async () => {
      const hosts = [];
      await fixture(async socket => {
        const closed = once(socket, 'close');
        await greeting(socket, 2);
        assert.deepStrictEqual(await read(socket, 5), Buffer.from([1, 1, 117, 1, 112]));
        socket.write(Buffer.from([1, 0]));
        const request = await connectRequest(socket);
        hosts.push(request.address.toString());
        if (hosts.length === 1) {
          socket.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
          const header = await read(socket, 8);
          await read(socket, header.readUInt16BE() - 8);
          const target = Buffer.from('(ADDRESS=(PROTOCOL=TCP)(HOST=redirect.invalid)(PORT=1521))');
          const packet = Buffer.alloc(constants.NSPRDDAT + target.length);
          packet.writeUInt16BE(packet.length);
          packet[4] = constants.NSPTRD;
          packet.writeUInt16BE(target.length, constants.NSPRDLEN);
          target.copy(packet, constants.NSPRDDAT);
          socket.write(packet);
        } else if (failure === 'rejection') {
          socket.write(Buffer.from([5, 5, 0, 1]));
        }
        socket.resume();
        await closed;
      }, async proxy => {
        const connection = new ThinConnection();
        await assert.rejects(connection.connect({
          user: 'u', password: 'p', connectString: 'database.invalid:1521/service',
          transportConnectTimeout: 1,
          socksProxy: {...proxy, username: 'u', password: 'p'}
        }), failure === 'rejection' ? /NJS-504/ : /NJS-510/);
        assert.strictEqual(connection._socksProxyPassword.get(), null);
        assert.strictEqual(connection.nscon.sAtts.nt.socksProxy.password, undefined);
        assert.strictEqual(downHostCache.isDownHostsCached({host: 'redirect.invalid'}), false);
      });
      assert.deepStrictEqual(hosts, ['database.invalid', 'redirect.invalid']);
    });
  }

  it('failover preserves proxy and destination hostnames', async () => {
    const hosts = [];
    await fixture(async socket => {
      await greeting(socket);
      hosts.push((await connectRequest(socket)).address.toString());
      socket.write(Buffer.from([5, 5, 0, 1]));
    }, proxy => assert.rejects(oracledb.getConnection({
      user: 'u', password: 'p', socksProxy: proxy,
      connectString: '(DESCRIPTION=(ADDRESS_LIST=(LOAD_BALANCE=OFF)(FAILOVER=ON)(ADDRESS=(PROTOCOL=TCP)(HOST=first.invalid)(PORT=1521))(ADDRESS=(PROTOCOL=TCP)(HOST=second.invalid)(PORT=1521)))(CONNECT_DATA=(SERVICE_NAME=s)))'
    }), /NJS-504/));
    assert.deepStrictEqual(hosts, ['first.invalid', 'second.invalid']);
  });

  it('retries an authenticated proxy after a stalled authentication closes', async () => {
    let attempts = 0;
    let firstClosed = false;
    await fixture(async socket => {
      const attempt = ++attempts;
      const closed = once(socket, 'close');
      await greeting(socket, 2);
      assert.deepStrictEqual(await read(socket, 5), Buffer.from([1, 1, 117, 1, 112]));
      if (attempt === 1) {
        socket.resume();
        await closed;
        firstClosed = true;
        return;
      }
      socket.write(Buffer.from([1, 0]));
      const request = await connectRequest(socket);
      assert.strictEqual(request.address.toString(), 'second.invalid');
      socket.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
      const header = await read(socket, 8);
      await read(socket, header.readUInt16BE() - 8);
      const data = Buffer.from('(DESCRIPTION=(ERR=12514))');
      const packet = Buffer.alloc(12 + data.length);
      packet.writeUInt16BE(packet.length);
      packet[4] = 4;
      packet.writeUInt16BE(data.length, 10);
      data.copy(packet, 12);
      socket.write(packet);
      socket.resume();
      await closed;
    }, async proxy => {
      await assert.rejects(oracledb.getConnection({
        user: 'u', password: 'p', transportConnectTimeout: 1,
        socksProxy: {...proxy, username: 'u', password: 'p'},
        connectString: '(DESCRIPTION=(ADDRESS_LIST=(LOAD_BALANCE=OFF)' +
          '(FAILOVER=ON)(ADDRESS=(PROTOCOL=TCP)(HOST=first.invalid)(PORT=1521))' +
          '(ADDRESS=(PROTOCOL=TCP)(HOST=second.invalid)(PORT=1521)))' +
          '(CONNECT_DATA=(SERVICE_NAME=s)))'
      }), /NJS-518/);
      assert.strictEqual(attempts, 2);
    });
    assert.strictEqual(firstClosed, true);
  });

  it('pool caches an obfuscated password and restores independent options', async function() {
    const proxy = {host: 'proxy.invalid', port: 1080, username: 'u', password: 'secret'};
    const pool = new ThinPool();
    pool._init({homogeneous: true, user: 'u', password: 'db-secret',
      connectString: 'database.invalid:1521/service', socksProxy: proxy});
    assert.strictEqual(proxy.password, 'secret');
    assert.strictEqual(pool._userConfig.socksProxy.password, null);
    assert(pool._socksProxyPassword instanceof ObfuscatedValue);
    const [first, second] = await Promise.all([pool._getConnAttrs(), pool._getConnAttrs()]);
    assert.strictEqual(first.socksProxy.password, 'secret');
    assert.strictEqual(second.socksProxy.password, 'secret');
    assert.notStrictEqual(first.socksProxy, second.socksProxy);
    first.socksProxy.password = 'changed';
    assert.strictEqual(second.socksProxy.password, 'secret');
    assert.strictEqual(pool._userConfig.socksProxy.password, null);
  });

  for (const force of [false, true]) {
    it(`closed pool clears proxy credentials, force=${force}`, async () => {
      const pool = await oracledb.createPool({
        user: 'u', password: 'p', poolMin: 0,
        connectString: 'database.invalid:1521/service',
        socksProxy: {host: 'proxy.invalid', username: 'u', password: 'secret'}
      });
      const secret = pool._impl._socksProxyPassword;
      const value = secret._valueBuffer;
      const mask = secret._maskBuffer;
      assert.strictEqual(secret.get(), 'secret');
      if (force) {
        await pool.close(0);
      } else {
        await pool.close();
      }
      assert.strictEqual(secret.get(), null);
      assert.strictEqual(secret._valueBuffer, null);
      assert.strictEqual(secret._maskBuffer, null);
      assert.deepStrictEqual(value, Buffer.alloc(value.length));
      assert.deepStrictEqual(mask, Buffer.alloc(mask.length));
    });
  }

  it('pool keeps proxy credentials until connection cleanup completes', async () => {
    const pool = await oracledb.createPool({
      user: 'u', password: 'p', poolMin: 0,
      connectString: 'database.invalid:1521/service',
      socksProxy: {host: 'proxy.invalid', username: 'u', password: 'secret'}
    });
    const impl = pool._impl;
    const originalDestroy = impl._destroy;
    let release, entered;
    const cleanupStarted = new Promise(resolve => {
      entered = resolve;
    });
    const cleanupFinished = new Promise(resolve => {
      release = resolve;
    });
    impl._freeConnectionList.push({});
    impl._destroy = async () => {
      entered();
      await cleanupFinished;
    };
    const closing = pool.close(0);
    try {
      await cleanupStarted;
      assert.strictEqual(impl._socksProxyPassword.get(), 'secret');
    } finally {
      release();
      await closing;
      impl._destroy = originalDestroy;
    }
    assert.strictEqual(impl._socksProxyPassword.get(), null);
  });

  it('notification connections restore proxy credentials without modifying cached options', async function() {
    const proxy = {host: 'proxy.invalid', port: 1080, username: 'u', password: 'secret'};
    const connection = new ThinConnection();
    connection._setNotificationConnectParams({socksProxy: proxy,
      connectString: 'database.invalid:1521/service'});
    assert.strictEqual(proxy.password, 'secret');
    assert.strictEqual(connection._connectParams.socksProxy.password, null);
    assert(connection._socksProxyPassword instanceof ObfuscatedValue);
    const first = await connection._getNotificationConnectParams();
    const second = await connection._getNotificationConnectParams();
    assert.strictEqual(first.socksProxy.password, 'secret');
    assert.notStrictEqual(first.socksProxy, second.socksProxy);
    first.socksProxy.password = 'changed';
    assert.strictEqual(second.socksProxy.password, 'secret');
    assert.strictEqual(connection._connectParams.socksProxy.password, null);
  });

  it('transport authenticates with plain session credentials', () => fixture(async socket => {
    await greeting(socket, 2);
    assert.deepStrictEqual(await read(socket, 10), Buffer.from([1, 1, 117, 6, 115, 101, 99, 114, 101, 116]));
    socket.write(Buffer.from([1]));
    await new Promise(resolve => setImmediate(resolve));
    socket.write(Buffer.from([0]));
    await connectRequest(socket);
    socket.write(Buffer.from([5, 0, 0, 1, 0, 0, 0, 0, 0, 0]));
  }, async proxy => {
    const params = {socksProxy: {...proxy, username: 'u', password: 'secret'}};
    const session = new SessionAtts();
    session.setFrom(params);
    assert.strictEqual(session.nt.socksProxy.password, 'secret');
    assert.notStrictEqual(session.nt.socksProxy, params.socksProxy);
    assert.strictEqual(params.socksProxy.password, 'secret');
    const transport = new NTTCP(session.nt);
    try {
      await transport.connect({host: 'database.invalid', hostname: 'database.invalid',
        port: 1521, protocol: 'TCP'});
      assert.strictEqual(session.nt.socksProxy.password, 'secret');
    } finally {
      transport.disconnect(constants.NSFIMM);
    }
  }));

  for (const [code, description] of [[1, 'general SOCKS server failure'], [2, 'not allowed'], [3, 'network unreachable'],
    [4, 'host unreachable'], [5, 'connection refused'], [6, 'TTL expired'],
    [7, 'command not supported'], [8, 'address type not supported'], [255, 'unknown proxy error']]) {
    it(`describes SOCKS reply ${code}`, () => fixture(async socket => {
      await greeting(socket);
      await connectRequest(socket);
      socket.write(Buffer.from([5, code, 0, 1]));
    }, proxy => assert.rejects(client(proxy), new RegExp(`${description}.*reply ${code}`))));
  }

  // A temporary certificate tests TLS over the tunnel without an Oracle server.
  // OpenSSL is required for these two checks; no key material is retained.
  describe('TLS through SOCKS', function() {
    let dir, key, cert, context;
    before(function() {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oracledb-socks-'));
      const keyPath = path.join(dir, 'key.pem');
      const certPath = path.join(dir, 'cert.pem');
      try {
        execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes',
          '-keyout', keyPath, '-out', certPath, '-days', '1', '-subj', '/CN=localhost',
          '-addext', 'subjectAltName=DNS:localhost'], {stdio: 'ignore'});
      } catch (err) {
        if (err.code === 'ENOENT') this.skip();
        throw err;
      }
      key = fs.readFileSync(keyPath);
      cert = fs.readFileSync(certPath);
      context = tls.createSecureContext({key, cert});
    });
    after(function() {
      if (dir) fs.rmSync(dir, {recursive: true, force: true});
    });
    for (const mode of ['direct', 'unauthenticated SOCKS', 'authenticated SOCKS']) {
      for (const hostname of ['localhost', 'wrong.invalid']) {
        it(`TCPS ${mode} validates database identity ${hostname}`, () => fixture(async socket => {
          if (mode !== 'direct') {
            await greeting(socket, mode === 'authenticated SOCKS' ? 2 : 0);
            if (mode === 'authenticated SOCKS') {
              assert.deepStrictEqual(await read(socket, 5), Buffer.from([1, 1, 117, 1, 112]));
              socket.write(Buffer.from([1, 0]));
            }
            await connectRequest(socket);
            socket.write(Buffer.from([5, 0, 0, 4, ...Array(18).fill(0)]));
          }
          const secure = new tls.TLSSocket(socket, {isServer: true, secureContext: context});
          secure.on('error', () => {});
          await new Promise(resolve => {
            secure.once('secure', () => {
              secure.write(Buffer.from([0, 8, 0, 0, 2, 0, 0, 0]));
              resolve();
            });
            secure.once('close', resolve);
          });
        }, async proxy => {
          const socksProxy = mode === 'direct' ? undefined : {...proxy};
          if (mode === 'authenticated SOCKS') {
            Object.assign(socksProxy, {username: 'u', password: 'p'});
          }
          const transport = new NTTCP({socksProxy, wallet: Buffer.concat([key, cert]),
            sslServerDNMatch: true});
          try {
            const connection = transport.connect({
              host: mode === 'direct' ? proxy.host : hostname, hostname,
              port: mode === 'direct' ? proxy.port : 1521, protocol: 'TCPS'});
            if (hostname === 'wrong.invalid') {
              await assert.rejects(connection, /NJS-506/);
            } else {
              await connection;
              transport.startRead();
              assert.strictEqual((await transport.receive()).type, 2);
            }
          } finally {
            transport.disconnect(constants.NSFIMM);
          }
        }));
      }
    }
  });
});
