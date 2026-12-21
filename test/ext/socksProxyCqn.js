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

// Run: mocha --no-config --timeout 60000 test/ext/socksProxyCqn.js
// Requires Thin mode, Oracle Database 19.4+, CREATE TABLE and CHANGE NOTIFICATION.
// Set NODE_ORACLEDB_USER, NODE_ORACLEDB_PASSWORD, NODE_ORACLEDB_CONNECTIONSTRING.
// TCP and TCPS CQN cases are skipped pending notification timeout investigation.
const assert = require('assert');
const crypto = require('crypto');
const oracledb = require('../../');
const { startProxy } = require('./release-check-tests/helpers/socksServer.js');

function notificationWaiter(table) {
  let resolve;
  const promise = new Promise(done => {
    resolve = done;
  });
  return {
    callback(message) {
      if (message.tables?.some(item => item.name.endsWith(`.${table}`))) {
        resolve(message);
      }
    },
    async wait() {
      let timer;
      try {
        return await Promise.race([promise, new Promise((done, reject) => {
          timer = setTimeout(() => reject(new Error('CQN notification timed out')),
            15000);
        })]);
      } finally {
        clearTimeout(timer);
      }
    }
  };
}

describe.skip('Live CQN through SOCKS5', function() {
  this.timeout(60000);
  let dbOptions;
  before(function() {
    if (!oracledb.thin || !process.env.NODE_ORACLEDB_CONNECTIONSTRING) {
      this.skip();
    }
    assert(process.env.NODE_ORACLEDB_USER && process.env.NODE_ORACLEDB_PASSWORD,
      'Set database credentials for live CQN testing');
    dbOptions = {
      user: process.env.NODE_ORACLEDB_USER,
      password: process.env.NODE_ORACLEDB_PASSWORD,
      connectString: process.env.NODE_ORACLEDB_CONNECTIONSTRING,
      transportConnectTimeout: 5,
      connectTimeout: 10,
      walletLocation: process.env.NODE_ORACLEDB_WALLET_LOCATION,
      walletPassword: process.env.NODE_ORACLEDB_WALLET_PASSWORD
    };
  });

  for (const pooled of [false, true]) {
    for (const authenticated of [false, true]) {
      it(`${pooled ? 'pooled' : 'standalone'}, ${authenticated ? 'password' : 'no'} proxy authentication`, async () => {
        const credentials = authenticated ? {username: 'cqn-test',
          password: crypto.randomBytes(16).toString('hex')} : undefined;
        const proxy = await startProxy(credentials);
        const options = {...dbOptions,
          socksProxy: {...proxy.options, ...credentials}};
        const suffix = crypto.randomBytes(5).toString('hex').toUpperCase();
        const table = `NODB_SOCKSCQN_${suffix}`;
        let pool, connection, subscription;
        let tableCreated = false;
        const acquire = () => pool ? pool.getConnection() :
          oracledb.getConnection(options);
        try {
          if (pooled) {
            pool = await oracledb.createPool({...options,
              poolMin: 0, poolMax: 1, poolIncrement: 1});
          }
          connection = await acquire();
          assert(connection.oracleServerVersion >= 1904000000,
            'Client-initiated CQN requires Oracle Database 19.4+');
          await connection.execute(`CREATE TABLE ${table} (id NUMBER)`);
          tableCreated = true;
          await connection.execute(`INSERT INTO ${table} VALUES (1)`, [],
            {autoCommit: true});

          // Subscribe again after release/reacquisition to verify that the
          // reusable physical connection retains its notification credentials.
          for (let round = 0; round < 2; round++) {
            const name = `socks_cqn_${suffix}_${round}`;
            const waiter = notificationWaiter(table);
            const tunnels = proxy.requests.length;
            const authCount = proxy.authenticated;
            await connection.subscribe(name, {
              sql: `SELECT id FROM ${table}`,
              callback: waiter.callback,
              clientInitiated: true,
              qos: oracledb.SUBSCR_QOS_ROWIDS,
              timeout: 120
            });
            subscription = name;
            assert(proxy.requests.length > tunnels,
              'The dedicated notification connection must use SOCKS');
            if (authenticated) {
              assert(proxy.authenticated > authCount,
                'The notification connection must authenticate to the proxy');
            }
            await connection.close();
            connection = null;
            connection = await acquire();
            await connection.execute(`UPDATE ${table} SET id = id + 1`, [],
              {autoCommit: true});
            await waiter.wait();
            await connection.unsubscribe(name);
            subscription = null;
          }
        } finally {
          try {
            if (subscription) {
              if (!connection) {
                connection = await acquire();
              }
              await connection.unsubscribe(subscription);
            }
          } finally {
            try {
              if (tableCreated) {
                if (!connection) {
                  connection = await acquire();
                }
                await connection.execute(`DROP TABLE ${table} PURGE`);
              }
            } finally {
              try {
                try {
                  if (connection) {
                    await connection.close();
                  }
                } finally {
                  if (pool) {
                    await pool.close(0);
                  }
                }
                await proxy.waitForIdle();
              } finally {
                await proxy.close();
              }
            }
          }
        }
      });
    }
  }
});
