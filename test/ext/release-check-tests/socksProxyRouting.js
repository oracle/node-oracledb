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

// Database-free public API routing tests. Run with:
// mocha --no-config --timeout 10000 test/socksProxyRouting.js
const assert = require('assert');
const fs = require('fs');
const http = require('http');
const net = require('net');
const os = require('os');
const path = require('path');
const tls = require('tls');
const { once } = require('events');
const { execFileSync } = require('child_process');
const oracledb = require('oracledb');
const { startProxy } = require('./helpers/socksServer.js');

// Oracle Net REDIRECT/REFUSE replies, before database authentication. REFUSE
// deliberately ends each route with NJS-518 after TLS and CONNECT succeed.
// Ensure that the openssl module is accessible via the PATH environment
// variable and is unbundled.

function reply(redirect) {
  const data = Buffer.from(redirect || '(DESCRIPTION=(ERR=12514))');
  const offset = redirect ? 10 : 12;
  const packet = Buffer.alloc(offset + data.length);
  packet.writeUInt16BE(packet.length, 0);
  packet[4] = redirect ? 5 : 4;
  packet.writeUInt16BE(data.length, offset - 2);
  data.copy(packet, offset);
  return packet;
}

function address(port, proxy) {
  return '(ADDRESS=(PROTOCOL=TCPS)(HOST=localhost)' +
    `(PORT=${port})` + (proxy ? `(HTTPS_PROXY=127.0.0.1)` +
      `(HTTPS_PROXY_PORT=${proxy.port})` : '') + ')';
}

function descriptor(addresses) {
  return `(DESCRIPTION=${addresses}(CONNECT_DATA=(SERVICE_NAME=routing_test)))`;
}

async function fixture(tlsOptions, run) {
  const sockets = new Set();
  const servers = [];
  const credentials = {username: 'proxy-user', password: 'proxy-password'};
  const socks = await startProxy(credentials);
  function track(socket) {
    sockets.add(socket);
    socket.on('error', () => {});
    socket.once('close', () => sockets.delete(socket));
    return socket;
  }
  async function listen(server) {
    servers.push(server);
    server.on('connection', track);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return server.address().port;
  }
  async function httpsProxy(status = 200) {
    const requests = [];
    const server = http.createServer();
    server.on('connect', (request, client, head) => {
      requests.push(request.url);
      client.once('end', () => client.destroy());
      client.resume();
      if (status === 0) return; // Stall until the driver's transport timeout.
      if (status !== 200) {
        client.write(`HTTP/1.1 ${status} Rejected\r\n\r\n`);
        return; // Fixture teardown closes rejected HTTP sockets.
      }
      const port = Number(request.url.slice(request.url.lastIndexOf(':') + 1));
      const upstream = track(net.connect({host: '127.0.0.1', port}));
      client.once('close', () => upstream.destroy());
      upstream.once('close', () => client.destroy());
      upstream.once('connect', () => {
        if (client.destroyed) return upstream.destroy();
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length) upstream.write(head);
        client.pipe(upstream);
        upstream.pipe(client);
      });
    });
    return {port: await listen(server), requests};
  }
  async function listener(redirect) {
    let connections = 0;
    const server = tls.createServer(tlsOptions, socket => {
      connections++;
      track(socket);
      let pending = Buffer.alloc(0);
      function receive(chunk) {
        pending = Buffer.concat([pending, chunk]);
        if (pending.length < 2 || pending.length < pending.readUInt16BE(0)) return;
        socket.removeListener('data', receive);
        socket.write(reply(redirect));
      }
      socket.on('data', receive);
    });
    return {port: await listen(server),
      get connections() {
        return connections;
      }};
  }
  async function idle() {
    await socks.waitForIdle();
    const deadline = Date.now() + 2000;
    while (sockets.size && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.strictEqual(sockets.size, 0, 'Proxy and listener sockets must close');
  }
  try {
    await run({socks, credentials, httpsProxy, listener, idle});
  } finally {
    for (const socket of sockets) socket.destroy();
    await Promise.all(servers.map(server => new Promise(resolve => server.close(resolve))));
    await socks.close();
  }
}

describe('SOCKS5 and HTTPS proxy routing', function() {
  let directory, tlsOptions;

  before(function() {
    if (!oracledb.thin) this.skip();
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'oracledb-proxy-routing-'));
    const key = path.join(directory, 'key.pem');
    const cert = path.join(directory, 'cert.pem');
    try {
      execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes',
        '-keyout', key, '-out', cert, '-days', '1', '-subj', '/CN=localhost',
        '-addext', 'subjectAltName=DNS:localhost'], {stdio: 'ignore'});
    } catch (err) {
      if (err.code === 'ENOENT') this.skip();
      throw err;
    }
    tlsOptions = {key: fs.readFileSync(key), cert: fs.readFileSync(cert)};
    fs.writeFileSync(path.join(directory, 'ewallet.pem'),
      Buffer.concat([tlsOptions.key, tlsOptions.cert]));
  });

  after(function() {
    if (directory) fs.rmSync(directory, {recursive: true, force: true});
  });

  async function connect(method, options, expected = /NJS-518/) {
    let pool;
    const config = {user: 'u', password: 'p', poolMin: 0,
      walletLocation: directory, sslServerDNMatch: true,
      transportConnectTimeout: 2, ...options};
    try {
      if (method === 'createPool') pool = await oracledb.createPool(config);
      await assert.rejects(pool ? pool.getConnection() :
        oracledb.getConnection(config), expected);
    } finally {
      if (pool) await pool.close(0);
    }
  }

  for (const method of ['getConnection', 'createPool']) {
    for (const route of ['SOCKS redirect', 'SOCKS to HTTPS', 'HTTPS with SOCKS redirect fields',
      'both application proxies', 'address HTTPS override', 'SOCKS to HTTPS to SOCKS']) {
      it(`${method}: ${route}`, () => fixture(tlsOptions, async f => {
        const https = await f.httpsProxy();
        const unusedHttps = await f.httpsProxy(403);
        const destination = await f.listener();
        let redirect = address(destination.port,
          ['SOCKS to HTTPS', 'address HTTPS override'].includes(route) ? https : undefined);
        if (route === 'HTTPS with SOCKS redirect fields') {
          redirect = redirect.slice(0, -1) + '(SOCKS_PROXY=untrusted.invalid)(SOCKS_PROXY_PORT=1))';
        }
        if (route === 'SOCKS to HTTPS') {
          redirect = redirect.replace('(HOST=localhost)', '(HOST=redirect.invalid)');
        }
        let middle;
        if (route === 'SOCKS to HTTPS to SOCKS') {
          middle = await f.listener(redirect);
          redirect = address(middle.port, https);
        }
        const initial = await f.listener(redirect);
        const options = {
          connectString: descriptor(address(initial.port,
            route === 'address HTTPS override' ? https : undefined)),
          socksProxy: {...f.socks.options, ...f.credentials},
          sslServerCertDN: 'CN=localhost'
        };
        if (['HTTPS with SOCKS redirect fields', 'both application proxies',
          'address HTTPS override'].includes(route)) {
          options.httpsProxy = '127.0.0.1';
          options.httpsProxyPort = route === 'address HTTPS override' ? unusedHttps.port : https.port;
        }
        if (route === 'HTTPS with SOCKS redirect fields') delete options.socksProxy;
        await connect(method, options);
        const socksPorts = ['SOCKS redirect', 'SOCKS to HTTPS to SOCKS'].includes(route) ?
          [initial.port, destination.port] : route === 'SOCKS to HTTPS' ? [initial.port] : [];
        const httpsPorts = route === 'SOCKS redirect' ? [] : middle ? [middle.port] :
          route === 'SOCKS to HTTPS' ? [destination.port] : [initial.port, destination.port];
        assert.deepStrictEqual(f.socks.requests, socksPorts.map(port => ({host: 'localhost', port})));
        assert.strictEqual(f.socks.authenticated, socksPorts.length);
        const httpsHost = route === 'SOCKS to HTTPS' ? 'redirect.invalid' : 'localhost';
        assert.deepStrictEqual(https.requests, httpsPorts.map(port => `${httpsHost}:${port}`));
        assert.deepStrictEqual(unusedHttps.requests, []);
        assert.strictEqual(initial.connections, 1);
        assert.strictEqual(destination.connections, 1);
        if (middle) assert.strictEqual(middle.connections, 1);
        await f.idle();
      }));
    }

    it(`${method}: HTTP CONNECT still requires TCPS with SOCKS configured`,
      () => fixture(tlsOptions, async f => {
        const https = await f.httpsProxy();
        await connect(method, {
          connectString: 'localhost:1521/routing_test',
          httpsProxy: '127.0.0.1', httpsProxyPort: https.port,
          socksProxy: {...f.socks.options, ...f.credentials}
        }, /NJS-512:.*https proxy requires protocol as tcps/s);
        assert.deepStrictEqual(https.requests, []);
        assert.strictEqual(f.socks.connections, 0);
      }));

    for (const status of [403, 0]) {
      it(`${method}: redirected HTTPS ${status || 'timeout'} does not fall back to SOCKS`,
        () => fixture(tlsOptions, async f => {
          const https = await f.httpsProxy(status);
          const destination = await f.listener();
          const initial = await f.listener(address(destination.port, https));
          await connect(method, {
            connectString: descriptor(address(initial.port)),
            socksProxy: {...f.socks.options, ...f.credentials},
            transportConnectTimeout: 1
          }, status ? /NJS-504:.*403/s : /NJS-510/);
          assert.deepStrictEqual(f.socks.requests, [{host: 'localhost', port: initial.port}]);
          assert.deepStrictEqual(https.requests, [`localhost:${destination.port}`]);
          assert.strictEqual(destination.connections, 0);
          if (status === 0) {
            await f.idle();
          } else {
            // Rejected HTTP socket cleanup is deferred to a separate fix.
            await f.socks.waitForIdle();
          }
        }));
    }

    it(`${method}: rejected HTTPS allows failover to a different SOCKS destination`,
      () => fixture(tlsOptions, async f => {
        const https = await f.httpsProxy(403);
        const first = await f.listener();
        const second = await f.listener();
        await connect(method, {
          connectString: descriptor('(ADDRESS_LIST=(LOAD_BALANCE=OFF)(FAILOVER=ON)' +
            address(first.port, https) + address(second.port) + ')'),
          socksProxy: {...f.socks.options, ...f.credentials}
        });
        assert.deepStrictEqual(https.requests, [`localhost:${first.port}`]);
        assert.deepStrictEqual(f.socks.requests, [{host: 'localhost', port: second.port}]);
        assert.strictEqual(first.connections, 0);
        assert.strictEqual(second.connections, 1);
        // Rejected HTTP socket cleanup is deferred to a separate fix.
        await f.socks.waitForIdle();
      }));

    for (const layout of ['ADDRESS_LIST', 'DESCRIPTION_LIST']) {
      for (const httpsFirst of [true, false]) {
        it(`${method}: mixed ${layout}, HTTPS first=${httpsFirst}`,
          () => fixture(tlsOptions, async f => {
            const https = await f.httpsProxy();
            const first = await f.listener();
            const second = await f.listener();
            const addresses = [address(first.port, httpsFirst ? https : undefined),
              address(second.port, httpsFirst ? undefined : https)];
            const connectString = layout === 'ADDRESS_LIST' ?
              descriptor(`(ADDRESS_LIST=(LOAD_BALANCE=OFF)(FAILOVER=ON)${addresses.join('')})`) :
              `(DESCRIPTION_LIST=(LOAD_BALANCE=OFF)(FAILOVER=ON)${addresses.map(descriptor).join('')})`;
            await connect(method, {connectString,
              socksProxy: {...f.socks.options, ...f.credentials}});
            assert.deepStrictEqual(https.requests, [`localhost:${httpsFirst ? first.port : second.port}`]);
            assert.deepStrictEqual(f.socks.requests, [{host: 'localhost', port: httpsFirst ? second.port : first.port}]);
            assert.strictEqual(first.connections, 1);
            assert.strictEqual(second.connections, 1);
            await f.idle();
          }));
      }
    }
  }
});
