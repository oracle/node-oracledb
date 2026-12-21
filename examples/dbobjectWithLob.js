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
 *   dbobjectWithLob.js
 *
 * DESCRIPTION
 *   Shows the use of Oracle database objects with LOBs.
 *
 *
 *****************************************************************************/

'use strict';

Error.stackTraceLimit = 50;

const oracledb = require('oracledb');
const dbConfig = require('./dbconfig.js');

// This example runs in both node-oracledb Thin and Thick modes.
//
// Optionally run in node-oracledb Thick mode
if (process.env.NODE_ORACLEDB_DRIVER_MODE === 'thick') {

  // Thick mode requires Oracle Client or Oracle Instant Client libraries.
  // On Windows and macOS you can specify the directory containing the
  // libraries at runtime or before Node.js starts.  On other platforms (where
  // Oracle libraries are available) the system library search path must always
  // include the Oracle library path before Node.js starts.  If the search path
  // is not correct, you will get a DPI-1047 error.  See the node-oracledb
  // installation documentation.
  let clientOpts = {};
  // On Windows and macOS platforms, set the environment variable
  // NODE_ORACLEDB_CLIENT_LIB_DIR to the Oracle Client library path
  if (process.platform === 'win32' || process.platform === 'darwin') {
    clientOpts = { libDir: process.env.NODE_ORACLEDB_CLIENT_LIB_DIR };
  }
  oracledb.initOracleClient(clientOpts);  // enable node-oracledb Thick mode
}

console.log(oracledb.thin ? 'Running in thin mode' : 'Running in thick mode');

const itemType = 'NJS_DBLOB_ITEM';
const listType = 'NJS_DBLOB_LIST';

async function run() {
  let connection;
  try {
    connection = await oracledb.getConnection(dbConfig);
    await connection.execute(`CREATE OR REPLACE TYPE ${itemType} AS OBJECT (
      name VARCHAR2(30), text_value CLOB, binary_value BLOB)`);
    await connection.execute(
      `CREATE OR REPLACE TYPE ${listType} AS TABLE OF ${itemType}`);

    const result = await connection.execute(`
      SELECT ${listType}(
        ${itemType}('first', TO_CLOB('CLOB value'),
          TO_BLOB(UTL_RAW.CAST_TO_RAW('BLOB value'))),
        ${itemType}('second', TO_CLOB('another CLOB'),
          TO_BLOB(UTL_RAW.CAST_TO_RAW('another BLOB'))))
      FROM dual`);

    const objectList = result.rows[0][0];
    console.log ('objectList[0] CLOB length:', objectList[0].TEXT_VALUE.length);
    console.log ('objectList[0] BLOB length:', objectList[0].BINARY_VALUE.length);
    console.log ('objectList[1] CLOB length:', objectList[1].TEXT_VALUE.length);
    console.log ('objectList[1] BLOB length:', objectList[1].BINARY_VALUE.length);
    console.log ('objectList[0] CLOB chunkSize:', objectList[0].TEXT_VALUE.chunkSize);
    console.log ('objectList[0] BLOB chunkSize:', objectList[0].BINARY_VALUE.chunkSize);
    console.log ('objectList[1] CLOB chunkSize:', objectList[1].TEXT_VALUE.chunkSize);
    console.log ('objectList[1] BLOB chunkSize:', objectList[1].BINARY_VALUE.chunkSize);
    const pojo = await objectList.serialize();
    console.log(JSON.stringify(pojo, null, 2));
  } finally {
    if (connection) {
      try {
        await connection.execute(`DROP TYPE ${listType} FORCE`);
        await connection.execute(`DROP TYPE ${itemType} FORCE`);
      } finally {
        await connection.close();
      }
    }
  }
}

run();
