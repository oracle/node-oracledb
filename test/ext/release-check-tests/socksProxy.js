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

// mocha --no-config --timeout 10000 test/socksProxy.js
// Live cases use NODE_ORACLEDB_USER, NODE_ORACLEDB_PASSWORD and
// NODE_ORACLEDB_CONNECTIONSTRING. TCPS additionally requires
// NODE_ORACLEDB_SOCKS_TCPS_CONNECTSTRING and the deployment's wallet settings.
const assert = require('assert');
const crypto = require('crypto');
const oracledb = require('oracledb');
const { startProxy } = require('./helpers/socksServer.js');

describe('SOCKS5 public option validation', function() {
  before(function() {
    if (!oracledb.thin) {
      this.skip();
    }
  });
  for (const method of ['getConnection', 'createPool']) {
    for (const socksProxy of [null, {}, {host: 'p', port: 65536}]) {
      it(`${method} rejects invalid proxy options`, () => assert.rejects(
        oracledb[method]({socksProxy}), /NJS-007/));
    }
    for (const key of ['username', 'password']) {
      for (const [name, value] of [
        ['missing', undefined], ['empty', ''], ['number', 1], ['null', null],
        ['buffer', Buffer.from('x')], ['256 bytes', 'x'.repeat(256)],
        ['256 UTF-8 bytes', 'é'.repeat(128)]
      ]) {
        it(`${method} rejects ${name} ${key} before proxy activity`, async () => {
          const proxy = await startProxy({username: 'u', password: 'p'});
          try {
            await assert.rejects(oracledb[method]({
              user: 'u', password: 'p',
              connectString: 'database.invalid:1521/service', poolMin: 1,
              socksProxy: {...proxy.options, username: 'u', password: 'p',
                [key]: value}
            }), /NJS-007/);
            assert.strictEqual(proxy.connections, 0);
            assert.strictEqual(proxy.authenticated, 0);
            assert.deepStrictEqual(proxy.requests, []);
            await proxy.waitForIdle();
          } finally {
            await proxy.close();
          }
        });
      }
    }
    for (const host of ['%65xample.com', 'db.invalid/path']) {
      it(`${method} rejects URL syntax in SOCKS destination ${host}`, async () => {
        const proxy = await startProxy();
        let pool;
        try {
          const options = {
            user: 'u', password: 'p', poolMin: 0,
            connectString: '(DESCRIPTION=(ADDRESS=(PROTOCOL=TCP)' +
              `(HOST=${host})(PORT=1521))(CONNECT_DATA=(SERVICE_NAME=s)))`,
            socksProxy: proxy.options
          };
          if (method === 'createPool') {
            pool = await oracledb.createPool(options);
          }
          await assert.rejects(pool ? pool.getConnection() :
            oracledb.getConnection(options),
          /NJS-504:.*Invalid SOCKS destination hostname/s);
          assert.deepStrictEqual(proxy.requests, []);
          await proxy.waitForIdle();
        } finally {
          try {
            if (pool) await pool.close(0);
          } finally {
            await proxy.close();
          }
        }
      });
    }
    it(`${method} accepts 255 UTF-8 byte credentials`, async () => {
      const credentials = {username: 'é'.repeat(127) + 'u',
        password: 'é'.repeat(127) + 'p'};
      const proxy = await startProxy(credentials);
      let pool;
      try {
        // Authentication succeeds; connecting to this reserved destination
        // fails afterward. No Oracle server is needed for this boundary check.
        const options = {
          user: 'u', password: 'p', poolMin: 0,
          connectString: 'database.invalid:1521/service',
          socksProxy: {...proxy.options, ...credentials}
        };
        if (method === 'createPool') {
          pool = await oracledb.createPool(options);
          await assert.rejects(pool.getConnection(), /NJS-504/);
        } else {
          await assert.rejects(oracledb.getConnection(options), /NJS-504/);
        }
        assert.strictEqual(proxy.authenticated, 1);
        assert.strictEqual(proxy.requests.length, 1);
        await proxy.waitForIdle();
      } finally {
        if (pool) await pool.close(0);
        await proxy.close();
      }
    });
  }
});

describe('SOCKS5 is rejected in Thick mode', function() {
  before(function() {
    if (oracledb.thin) {
      this.skip();
    }
  });
  for (const method of ['getConnection', 'createPool']) {
    it(`${method} rejects socksProxy`, async function() {
      await assert.rejects(oracledb[method]({
        socksProxy: {host: '127.0.0.1', port: 1080}
      }), /NJS-089:.*SOCKS proxy connections.*Thick/);
    });
  }
});

async function query(connection) {
  const result = await connection.execute('SELECT 1 FROM DUAL', [], {
    outFormat: oracledb.OUT_FORMAT_ARRAY
  });
  assert.deepStrictEqual(result.rows, [[1]]);
}

for (const protocol of ['TCP', 'TCPS']) {
  describe(`SOCKS5 public API with a live ${protocol} database`, function() {
    this.timeout(60000);
    let dbOptions;
    before(function() {
      if (!oracledb.thin) {
        this.skip();
      }
      const connectString = protocol === 'TCP' ?
        process.env.NODE_ORACLEDB_CONNECTIONSTRING :
        process.env.NODE_ORACLEDB_SOCKS_TCPS_CONNECTSTRING;
      if (!connectString) {
        this.skip();
      }
      assert(process.env.NODE_ORACLEDB_USER,
        'Set NODE_ORACLEDB_USER for live SOCKS tests');
      assert(process.env.NODE_ORACLEDB_PASSWORD,
        'Set NODE_ORACLEDB_PASSWORD for live SOCKS tests');
      if (protocol === 'TCPS') {
        assert(/tcps/i.test(connectString),
          'Supply an explicit TCPS Easy Connect string or descriptor');
      }
      dbOptions = {
        user: process.env.NODE_ORACLEDB_USER,
        password: process.env.NODE_ORACLEDB_PASSWORD,
        connectString,
        transportConnectTimeout: 10
      };
      if (process.env.NODE_ORACLEDB_WALLET_LOCATION) {
        dbOptions.walletLocation = process.env.NODE_ORACLEDB_WALLET_LOCATION;
      }
      if (process.env.NODE_ORACLEDB_WALLET_PASSWORD) {
        dbOptions.walletPassword = process.env.NODE_ORACLEDB_WALLET_PASSWORD;
      }
    });

    for (const authenticated of [false, true]) {
      it(`connects and executes SQL (${authenticated ? 'password' : 'no'} proxy authentication)`, async function() {
        const credentials = authenticated ? {
          username: 'socks-test', password: crypto.randomBytes(16).toString('hex')
        } : undefined;
        const proxy = await startProxy(credentials);
        try {
          const connection = await oracledb.getConnection({
            ...dbOptions,
            socksProxy: {...proxy.options, ...credentials}
          });
          try {
            await query(connection);
          } finally {
            await connection.close();
          }
          assert(proxy.requests.length >= 1, 'Database must be reached through SOCKS');
          if (authenticated) {
            assert(proxy.authenticated >= 1);
          }
          await proxy.waitForIdle();
        } finally {
          await proxy.close();
        }
      });
    }

    it('authenticates multiple pooled connections and reuses a released connection', async function() {
      const credentials = {
        username: 'socks-test', password: crypto.randomBytes(16).toString('hex')
      };
      const proxy = await startProxy(credentials);
      let pool;
      const connections = [];
      try {
        pool = await oracledb.createPool({
          ...dbOptions,
          socksProxy: {...proxy.options, ...credentials},
          poolMin: 0, poolMax: 2, poolIncrement: 1, poolTimeout: 0
        });
        connections.push(await pool.getConnection());
        connections.push(await pool.getConnection());
        await Promise.all(connections.map(query));
        assert.strictEqual(pool.connectionsOpen, 2);
        assert(proxy.authenticated >= 2);
        const tunnels = proxy.requests.length;
        while (connections.length) {
          await connections[connections.length - 1].close();
          connections.pop();
        }
        connections.push(await pool.getConnection());
        await query(connections[0]);
        assert.strictEqual(proxy.requests.length, tunnels,
          'Reusing a healthy pool connection must not open another tunnel');
        await connections.pop().close();
        await pool.close(0);
        pool = null;
        await proxy.waitForIdle();
      } finally {
        try {
          if (pool) {
            await pool.close(0);
          }
        } finally {
          await proxy.close();
        }
      }
    });

    it('rejects an incorrect proxy password before opening a database socket', async function() {
      const credentials = {
        username: 'socks-test', password: crypto.randomBytes(16).toString('hex')
      };
      const proxy = await startProxy(credentials);
      try {
        await assert.rejects(oracledb.getConnection({
          ...dbOptions,
          socksProxy: {...proxy.options, ...credentials, password: 'incorrect'}
        }), /NJS-504:.*[\s\S]*authentication failed/);
        assert.strictEqual(proxy.requests.length, 0);
        await proxy.waitForIdle();
      } finally {
        await proxy.close();
      }
    });
  });
}
