/* Copyright (c) 2026, Oracle and/or its affiliates. */

/******************************************************************************
 *
 * This software is dual-licensed to you under the Universal Permissive License
 * (UPL) 1.0 as shown at https://oss.oracle.com/licenses/upl and Apache License
 * 2.0 as shown at https://www.apache.org/licenses/LICENSE-2.0. You may choose
 * either license.
 *
 * If you elect to accept the software under the Apache License, Version 2.0,
 * the following applies:
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *    https://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 *
 * NAME
 *   1. poolDNSRefreshLive.js
 *
 * DESCRIPTION
 *   Verifies that a Thin pool resolves a hostname again when creating a new
 *   physical connection after the hostname's address changes. Requires a
 *   reachable database listener and the environment variables documented
 *   below.
 *
 *****************************************************************************/

'use strict';

// Set NODE_ORACLEDB_DNS_TEST_IP to the database listener's IP address,
// NODE_ORACLEDB_DNS_TEST_PORT and NODE_ORACLEDB_DNS_TEST_SERVICE to its port
// and service, and NODE_ORACLEDB_USER/PASSWORD to database credentials.
// Set NODE_ORACLEDB_DNS_TEST_OLD_IP to an IP with no listener on that port.
// Run from the repository root in Thin mode.
// ./node_modules/.bin/mocha --timeout 10000 test/ext/poolDnsRefreshLive.js
const assert = require('assert');
const dns = require('dns');
const net = require('net');
const oracledb = require('../..');

describe('Thin pool DNS refresh with a database', function() {
  it('connects after DNS changes to the database listener', async function() {
    const target = process.env.NODE_ORACLEDB_DNS_TEST_IP;
    const oldAddress = process.env.NODE_ORACLEDB_DNS_TEST_OLD_IP;
    const port = Number(process.env.NODE_ORACLEDB_DNS_TEST_PORT);
    const service = process.env.NODE_ORACLEDB_DNS_TEST_SERVICE;
    const user = process.env.NODE_ORACLEDB_USER;
    const password = process.env.NODE_ORACLEDB_PASSWORD;
    if (!oracledb.thin || !net.isIP(target) || !net.isIP(oldAddress) ||
        target === oldAddress || !port || !service ||
        !user || !password) {
      this.skip();
    }
    const hostname = 'pool-dns-live.invalid';
    const originalLookup = dns.promises.lookup;
    let address = oldAddress;
    dns.promises.lookup = (host, options) => host === hostname ?
      Promise.resolve([{ address, family: net.isIP(address) }]) :
      originalLookup(host, options);
    let pool;
    try {
      pool = await oracledb.createPool({ user, password, poolMin: 0,
        poolMax: 1, poolIncrement: 1,
        connectString: `${hostname}:${port}/${service}` });
      await assert.rejects(pool.getConnection(), err =>
        err.message.includes(oldAddress));
      address = target;
      const connection = await pool.getConnection();
      try {
        const result = await connection.execute('select 1 from dual');
        assert.deepStrictEqual(result.rows, [[1]]);
      } finally {
        await connection.close();
      }
    } finally {
      try {
        if (pool) {
          await pool.close(0);
        }
      } finally {
        dns.promises.lookup = originalLookup;
      }
    }
  });
});
