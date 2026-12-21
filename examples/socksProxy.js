/* Copyright (c) 2026, Oracle and/or its affiliates. */

/******************************************************************************
 *
 * This software is dual-licensed to you under the Universal Permissive License
 * (UPL) 1.0 as shown at https://oss.oracle.com/licenses/upl and Apache License
 * 2.0 as shown at http://www.apache.org/licenses/LICENSE-2.0. You may choose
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
 *   socksProxy.js
 *
 * DESCRIPTION
 *   Connects through a SOCKS5 proxy in node-oracledb Thin mode and runs a query.
 *   The proxy must already be running and able to reach the database.
 *   Database hostnames are resolved by the proxy.
 *
 *   Set NODE_ORACLEDB_USER, NODE_ORACLEDB_PASSWORD, and
 *   NODE_ORACLEDB_CONNECTIONSTRING as described in dbconfig.js. Then run:
 *
 *     export NODE_ORACLEDB_SOCKS_PROXY_HOST=127.0.0.1
 *     export NODE_ORACLEDB_SOCKS_PROXY_PORT=1080
 *     node socksProxy.js
 *
 *   The proxy port defaults to 1080. For an authenticated proxy, also set both
 *   NODE_ORACLEDB_SOCKS_PROXY_USER and NODE_ORACLEDB_SOCKS_PROXY_PASSWORD.
 *   Leave both unset for an unauthenticated proxy, such as an SSH dynamic
 *   forwarding endpoint. Proxy credentials are separate from database and
 *   SSH credentials.
 *
 *   For TCPS, use a tcps:// connection string and set wallet environment
 *   variables as described in dbconfig.js if required by the database.
 *   Database TLS does not encrypt the preceding SOCKS password exchange;
 *   use a trusted or independently secured connection to the proxy.
 *
 *****************************************************************************/

'use strict';

const oracledb = require('oracledb');
const dbConfig = require('./dbconfig.js');

async function run() {
  let connection;

  try {
    if (process.env.NODE_ORACLEDB_DRIVER_MODE === 'thick' || !oracledb.thin) {
      throw new Error('This example requires node-oracledb Thin mode.');
    }
    if (!process.env.NODE_ORACLEDB_SOCKS_PROXY_HOST) {
      throw new Error('Set NODE_ORACLEDB_SOCKS_PROXY_HOST to the proxy hostname or IP address.');
    }

    const socksProxy = {
      host: process.env.NODE_ORACLEDB_SOCKS_PROXY_HOST,
      port: process.env.NODE_ORACLEDB_SOCKS_PROXY_PORT === undefined ?
        1080 : Number(process.env.NODE_ORACLEDB_SOCKS_PROXY_PORT),
      username: process.env.NODE_ORACLEDB_SOCKS_PROXY_USER,
      password: process.env.NODE_ORACLEDB_SOCKS_PROXY_PASSWORD
    };

    // The same socksProxy option can also be passed to oracledb.createPool().
    connection = await oracledb.getConnection({...dbConfig, socksProxy});
    const result = await connection.execute('SELECT 1 AS RESULT FROM DUAL', [], {
      outFormat: oracledb.OUT_FORMAT_OBJECT
    });
    console.log(result.rows);
  } catch (err) {
    console.error(err.message);
    process.exitCode = 1;
  } finally {
    if (connection) {
      try {
        await connection.close();
      } catch (err) {
        console.error(err.message);
        process.exitCode = 1;
      }
    }
  }
}

run();
