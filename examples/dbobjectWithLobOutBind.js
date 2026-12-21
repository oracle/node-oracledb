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
 *   dbobjectWithLobOutBind.js
 *
 * DESCRIPTION
 *   Shows the use of Oracle database objects with LOB in OUT binds.
 *
 *
 *****************************************************************************/

'use strict';

const oracledb = require('oracledb');
const dbConfig = require('./dbconfig.js');

if (process.env.NODE_ORACLEDB_DRIVER_MODE === 'thick') {
  let clientOpts = {};
  if (process.platform === 'win32' || process.platform === 'darwin') {
    clientOpts = {libDir: process.env.NODE_ORACLEDB_CLIENT_LIB_DIR};
  }
  oracledb.initOracleClient(clientOpts);
}

console.log(oracledb.thin ? 'Running in thin mode' : 'Running in thick mode');

const objectType = 'NJS_DBLOB_OUT_ITEM';

async function dropType(connection) {
  try {
    await connection.execute(`DROP TYPE ${objectType} FORCE`);
  } catch (err) {
    if (err.errorNum !== 4043)
      throw err;
  }
}

async function run() {
  let connection;
  try {
    connection = await oracledb.getConnection(dbConfig);
    await dropType(connection);
    await connection.execute(`CREATE TYPE ${objectType} AS OBJECT (
      name VARCHAR2(30), text_value CLOB, binary_value BLOB)`);

    const objClass = await connection.getDbObjectClass(objectType);
    const result = await connection.execute(`
      BEGIN
        :out := ${objectType}(
          'first',
          TO_CLOB('CLOB value'),
          TO_BLOB(UTL_RAW.CAST_TO_RAW('BLOB value')));
      END;`, {
      out: {dir: oracledb.BIND_OUT, type: objClass}
    });
    const obj = result.outBinds.out;
    console.log ('obj CLOB length:', obj.TEXT_VALUE.length);
    console.log ('obj BLOB length:', obj.BINARY_VALUE.length);
    console.log ('obj CLOB chunkSize:', obj.TEXT_VALUE.chunkSize);
    console.log ('obj BLOB chunkSize:', obj.BINARY_VALUE.chunkSize);
    const pojo = await result.outBinds.out.serialize();
    console.log(JSON.stringify(pojo, null, 2));
  } finally {
    if (connection) {
      try {
        await dropType(connection);
      } finally {
        await connection.close();
      }
    }
  }
}

run();
