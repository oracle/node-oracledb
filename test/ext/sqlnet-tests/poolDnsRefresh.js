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
 *   1. poolDnsRefresh.js
 *
 * DESCRIPTION
 *   Verifies that Thin pools resolve the hostname again for each new physical
 *   connection after the DNS result changes.
 *
 *****************************************************************************/

'use strict';

const assert = require('assert');
const dns = require('dns');
const net = require('net');
const oracledb = require('oracledb');

describe('Thin pool DNS refresh', () => {
  it('uses a changed DNS address for a new physical connection', async function() {
    // Always runs Thin mode
    const originalLookup = dns.promises.lookup;
    const hostname = 'pool-dns-refresh.invalid';
    let resolvedAddress = '127.0.0.1';
    const server = net.createServer();
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '0.0.0.0', resolve);
    });
    const port = server.address().port;
    await new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
    dns.promises.lookup = (host, options) => {
      if (host === hostname) {
        return Promise.resolve([{ address: resolvedAddress,
          family: net.isIP(resolvedAddress) }]);
      }
      return originalLookup(host, options);
    };
    let pool;
    try {
      pool = await oracledb.createPool({
        user: 'test', password: 'test', poolMin: 0, poolMax: 1,
        poolIncrement: 1,
        connectString: `${hostname}:${port}/service`
      });
      await assert.rejects(pool.getConnection(), /127\.0\.0\.1/);
      resolvedAddress = '::1';
      await assert.rejects(pool.getConnection(), /::1/);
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
