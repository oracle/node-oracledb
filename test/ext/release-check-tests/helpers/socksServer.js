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

'use strict';

// A loopback-only SOCKS5 server for public API integration tests. It forwards
// real database traffic and does not import or stub any driver implementation.
const net = require('net');
const { once } = require('events');

function readExactly(socket, length) {
  return new Promise((resolve, reject) => {
    function cleanup() {
      socket.removeListener('readable', ready);
      socket.removeListener('close', closed);
      socket.removeListener('error', failed);
    }
    function ready() {
      const data = socket.read(length);
      if (data !== null) {
        cleanup();
        resolve(data);
      }
    }
    function closed() {
      cleanup();
      reject(new Error('Proxy client closed during negotiation'));
    }
    function failed(err) {
      cleanup();
      reject(err);
    }
    socket.on('readable', ready);
    socket.once('close', closed);
    socket.once('error', failed);
    ready();
  });
}

async function startProxy(credentials) {
  const sockets = new Set();
  const idleWaiters = new Set();
  const requests = [];
  let authenticated = 0;
  let connections = 0;
  function track(socket) {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.once('close', () => {
      sockets.delete(socket);
      if (sockets.size === 0) {
        for (const notify of idleWaiters) {
          notify();
        }
      }
    });
    socket.setTimeout(60000, () => socket.destroy());
    return socket;
  }
  async function serve(client) {
    const greeting = await readExactly(client, 2);
    if (greeting[0] !== 5) {
      throw new Error('Expected SOCKS5');
    }
    const methods = await readExactly(client, greeting[1]);
    const method = credentials ? 2 : 0;
    if (!methods.includes(method)) {
      client.end(Buffer.from([5, 255]));
      return;
    }
    client.write(Buffer.from([5, method]));
    if (credentials) {
      const header = await readExactly(client, 2);
      const username = await readExactly(client, header[1]);
      const passwordLength = await readExactly(client, 1);
      const password = await readExactly(client, passwordLength[0]);
      const valid = header[0] === 1 &&
        username.toString() === credentials.username &&
        password.toString() === credentials.password;
      password.fill(0);
      if (!valid) {
        client.end(Buffer.from([1, 1]));
        return;
      }
      authenticated++;
      client.write(Buffer.from([1, 0]));
    }
    const header = await readExactly(client, 4);
    if (header[0] !== 5 || header[1] !== 1 || header[2] !== 0) {
      throw new Error('Expected SOCKS5 CONNECT');
    }
    let host;
    if (header[3] === 3) {
      const length = await readExactly(client, 1);
      host = (await readExactly(client, length[0])).toString();
    } else if (header[3] === 1) {
      host = Array.from(await readExactly(client, 4)).join('.');
    } else if (header[3] === 4) {
      const address = await readExactly(client, 16);
      const groups = [];
      for (let i = 0; i < 16; i += 2) {
        groups.push(address.readUInt16BE(i).toString(16));
      }
      host = groups.join(':');
    } else {
      throw new Error('Unsupported SOCKS address type');
    }
    const port = (await readExactly(client, 2)).readUInt16BE();
    requests.push({host, port});
    const upstream = track(net.connect({host, port}));
    client.once('close', () => upstream.destroy());
    upstream.once('close', () => client.destroy());
    try {
      await once(upstream, 'connect');
      if (client.destroyed) {
        upstream.destroy();
        return;
      }
      client.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]));
      client.pipe(upstream);
      upstream.pipe(client);
    } catch {
      client.destroy();
      upstream.destroy();
    }
  }
  const server = net.createServer(client => {
    connections++;
    track(client);
    serve(client).catch(() => client.destroy());
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {
    options: {host: '127.0.0.1', port: server.address().port},
    requests,
    get connections() {
      return connections;
    },
    get authenticated() {
      return authenticated;
    },
    waitForIdle() {
      if (sockets.size === 0) {
        return Promise.resolve();
      }
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          idleWaiters.delete(done);
          reject(new Error('Proxy sockets were not released'));
        }, 5000);
        function done() {
          clearTimeout(timer);
          idleWaiters.delete(done);
          resolve();
        }
        idleWaiters.add(done);
      });
    },
    async close() {
      const closed = new Promise(resolve => server.close(resolve));
      for (const socket of sockets) {
        socket.destroy();
      }
      await closed;
    }
  };
}

module.exports = { startProxy };
