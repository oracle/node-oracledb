/* Copyright 2025, 2026, Oracle and/or its affiliates. */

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
 *   314. dbObject21.js
 *
 * DESCRIPTION
 *   Test different DbObject Attributes.
 *
 *****************************************************************************/
'use strict';

const oracledb = require('oracledb');
const dbConfig = require('./dbconfig.js');
const assert = require('assert');
const testsUtil = require('./testsUtil.js');

describe('314. dbObject21.js', function() {
  let connection, pool;
  const typeName = `NODB_OBJ`;
  const objAttrName = `NODB_OBJ_ATTR`;

  describe('314.1 check attribute metadata', function() {
    const objAttrSql = `
    CREATE OR REPLACE TYPE ${objAttrName} AS OBJECT (
      id NUMBER,
      name NVARCHAR2(30)
    );`;

    const createTypeSql = `CREATE OR REPLACE TYPE ${typeName} AS OBJECT (
      NUMBERVALUE NUMBER(12),
      NUMBERVALUE2 NUMBER,
      STRINGVALUE VARCHAR2(2),
      FIXEDCHARVALUE CHAR(10),
      NSTRINGVALUE NVARCHAR2(60),
      NFIXEDCHARVALUE NCHAR(10),
      RAWVALUE RAW(15),
      INTVALUE INTEGER,
      SMALLINTVALUE SMALLINT,
      REALVALUE REAL,
      DOUBLEPRECISIONVALUE DOUBLE PRECISION,
      FLOATVALUE FLOAT,
      FLOATVALUE2 FLOAT(80),
      BINARYFLOATVALUE BINARY_FLOAT,
      BINARYDOUBLEVALUE BINARY_DOUBLE,
      DATEVALUE DATE,
      TIMESTAMPVALUE TIMESTAMP,
      TIMESTAMP0VALUE TIMESTAMP(0),
      TIMESTAMP6VALUE TIMESTAMP(6),
      TIMESTAMP9VALUE TIMESTAMP(9),
      TIMESTAMPTZVALUE TIMESTAMP WITH TIME ZONE,
      TIMESTAMPLTZVALUE TIMESTAMP WITH LOCAL TIME ZONE,
      CLOBVALUE CLOB,
      NCLOBVALUE NCLOB,
      BLOBVALUE BLOB,
      OBJECTVALUE NODB_OBJ_ATTR)`;

    let expectedTypes = {
      NUMBERVALUE: { type: oracledb.DB_TYPE_NUMBER, typeName: 'NUMBER', precision: 12, scale: 0 },
      NUMBERVALUE2: { type: oracledb.DB_TYPE_NUMBER, typeName: 'NUMBER', precision: 0, scale: -127 },
      STRINGVALUE: { type: oracledb.DB_TYPE_VARCHAR, typeName: 'VARCHAR2', maxSize: 2 },
      FIXEDCHARVALUE: { type: oracledb.DB_TYPE_CHAR, typeName: 'CHAR', maxSize: 10 },
      NSTRINGVALUE: { type: oracledb.DB_TYPE_NVARCHAR, typeName: 'NVARCHAR2', maxSize: 60 * 2 },
      NFIXEDCHARVALUE: { type: oracledb.DB_TYPE_NCHAR, typeName: 'NCHAR', maxSize: 10 * 2 },
      RAWVALUE: { type: oracledb.DB_TYPE_RAW, typeName: 'RAW', maxSize: 15 },
      INTVALUE: { type: oracledb.DB_TYPE_NUMBER, typeName: 'NUMBER', precision: 38, scale: 0 },
      SMALLINTVALUE: { type: oracledb.DB_TYPE_NUMBER, typeName: 'NUMBER', precision: 38, scale: 0 },
      REALVALUE: { type: oracledb.DB_TYPE_NUMBER, typeName: 'NUMBER', precision: 63, scale: -127 },
      DOUBLEPRECISIONVALUE: {
        type: oracledb.DB_TYPE_NUMBER,
        typeName: 'NUMBER',
        precision: 126,
        scale: -127
      },
      FLOATVALUE: { type: oracledb.DB_TYPE_NUMBER, typeName: 'NUMBER', precision: 126, scale: -127 },
      FLOATVALUE2: { type: oracledb.DB_TYPE_NUMBER, typeName: 'NUMBER', precision: 80, scale: -127 },
      BINARYFLOATVALUE: {
        type: oracledb.DB_TYPE_BINARY_FLOAT,
        typeName: 'BINARY_FLOAT'
      },
      BINARYDOUBLEVALUE: {
        type: oracledb.DB_TYPE_BINARY_DOUBLE,
        typeName: 'BINARY_DOUBLE'
      },
      DATEVALUE: { type: oracledb.DB_TYPE_DATE, typeName: 'DATE' },
      TIMESTAMPVALUE: {
        type: oracledb.DB_TYPE_TIMESTAMP,
        typeName: 'TIMESTAMP',
        precision: 0,
        scale: 6
      },
      TIMESTAMP0VALUE: {
        type: oracledb.DB_TYPE_TIMESTAMP,
        typeName: 'TIMESTAMP',
        precision: 0,
        scale: 0
      },
      TIMESTAMP6VALUE: {
        type: oracledb.DB_TYPE_TIMESTAMP,
        typeName: 'TIMESTAMP',
        precision: 0,
        scale: 6
      },
      TIMESTAMP9VALUE: {
        type: oracledb.DB_TYPE_TIMESTAMP,
        typeName: 'TIMESTAMP',
        precision: 0,
        scale: 9
      },
      TIMESTAMPTZVALUE: {
        type: oracledb.DB_TYPE_TIMESTAMP_TZ,
        typeName: 'TIMESTAMP WITH TIME ZONE',
        precision: 0,
        scale: 6
      },
      TIMESTAMPLTZVALUE: {
        type: oracledb.DB_TYPE_TIMESTAMP_LTZ,
        typeName: 'TIMESTAMP WITH LOCAL TIME ZONE',
        precision: 0,
        scale: 6
      },
      CLOBVALUE: { type: oracledb.DB_TYPE_CLOB, typeName: 'CLOB' },
      NCLOBVALUE: { type: oracledb.DB_TYPE_NCLOB, typeName: 'NCLOB' },
      BLOBVALUE: { type: oracledb.DB_TYPE_BLOB, typeName: 'BLOB' },
    };

    before(async function() {
      pool = await oracledb.createPool({
        user: dbConfig.user,
        password: dbConfig.password,
        connectString: dbConfig.connectString,
        poolMin: 1});
      connection = await oracledb.getConnection(dbConfig);
      await testsUtil.createType(connection, objAttrName, objAttrSql);
      await testsUtil.createType(connection, typeName, createTypeSql);
      const objAttrType = await connection.getDbObjectClass(`${objAttrName}`);
      const OBJECTVALUE = {
        type: oracledb.DB_TYPE_OBJECT,
        typeName: objAttrType.prototype.fqn,
        typeClass: objAttrType
      };
      expectedTypes = { ...expectedTypes, OBJECTVALUE };
    });

    after(async function() {
      await testsUtil.dropType(connection, typeName);
      await testsUtil.dropType(connection, objAttrName);
      await connection.close();
      if (pool) {
        await pool.close(0);
      }
    });

    it('314.1.1 check metadata of DbObject attributes', async function() {
      const objType = await connection.getDbObjectClass(`${typeName}`);
      const types = objType.prototype.attributes;
      assert.deepStrictEqual(types, expectedTypes);
      assert.deepStrictEqual(types.OBJECTVALUE.typeClass.prototype.attributes,
        expectedTypes.OBJECTVALUE.typeClass.prototype.attributes);
    }); // 314.1.1

    it('314.1.2 LOB attributes in DbObjects', async function() {
      if (oracledb.thin) this.skip();

      const sql = `SELECT ${typeName}(
        NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
        NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
        NULL, NULL, TO_CLOB('clob value'), TO_NCLOB('nclob value'),
        TO_BLOB(UTL_RAW.CAST_TO_RAW('blob value')), NULL) FROM dual`;
      const result = await connection.execute(sql);
      const obj = result.rows[0][0];
      assert.strictEqual(obj.CLOBVALUE.length, 10);
      assert.strictEqual(obj.NCLOBVALUE.length, 11);
      assert.strictEqual(obj.BLOBVALUE.length, 10);
      assert(obj.CLOBVALUE instanceof oracledb.Lob);
      assert(obj.NCLOBVALUE instanceof oracledb.Lob);
      assert(obj.BLOBVALUE instanceof oracledb.Lob);
      assert(obj.CLOBVALUE.chunkSize > 0);
      assert(obj.CLOBVALUE.pieceSize > 0);

      const pojo = obj.toJSON();
      assert.strictEqual(await pojo.CLOBVALUE.getData(), 'clob value');
      assert.strictEqual(await pojo.NCLOBVALUE.getData(), 'nclob value');
      assert.deepStrictEqual(await pojo.BLOBVALUE.getData(), Buffer.from('blob value'));
      assert(pojo.CLOBVALUE instanceof oracledb.Lob);
      assert(pojo.BLOBVALUE instanceof oracledb.Lob);
    }); // 314.1.2

    it('314.1.3 preserves LOB access after serialization', async function() {
      if (oracledb.thin) this.skip();

      const result = await connection.execute(`
        SELECT ${typeName}(
          NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
          NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
          NULL, NULL, TO_CLOB('clob value'), TO_NCLOB('nclob value'),
          TO_BLOB(UTL_RAW.CAST_TO_RAW('blob value')), NULL) FROM dual`);
      const obj = result.rows[0][0];

      const first = obj.toJSON();
      const second = obj.toJSON();
      assert.strictEqual(await first.CLOBVALUE.getData(),
        await second.CLOBVALUE.getData());
      assert.deepStrictEqual(await first.BLOBVALUE.getData(),
        await second.BLOBVALUE.getData());
    }); // 314.1.3

    // Skipping for now as empty lob handling in dbobjects needs to be
    // improved in both the modes
    it.skip('314.1.4 handles empty and null LOB attributes', async function() {
      const result = await connection.execute(`
        SELECT ${typeName}(
          NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
          NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
          NULL, NULL, EMPTY_CLOB(), NULL, EMPTY_BLOB(), NULL) FROM dual`);
      const obj = result.rows[0][0];

      assert.deepStrictEqual(obj.toJSON(), {
        NUMBERVALUE: null,
        NUMBERVALUE2: null,
        STRINGVALUE: null,
        FIXEDCHARVALUE: null,
        NSTRINGVALUE: null,
        NFIXEDCHARVALUE: null,
        RAWVALUE: null,
        INTVALUE: null,
        SMALLINTVALUE: null,
        REALVALUE: null,
        DOUBLEPRECISIONVALUE: null,
        FLOATVALUE: null,
        FLOATVALUE2: null,
        BINARYFLOATVALUE: null,
        BINARYDOUBLEVALUE: null,
        DATEVALUE: null,
        TIMESTAMPVALUE: null,
        TIMESTAMP0VALUE: null,
        TIMESTAMP6VALUE: null,
        TIMESTAMP9VALUE: null,
        TIMESTAMPTZVALUE: null,
        TIMESTAMPLTZVALUE: null,
        CLOBVALUE: null,
        NCLOBVALUE: null,
        BLOBVALUE: null,
        OBJECTVALUE: null
      });
      assert.strictEqual(obj.CLOBVALUE.length, 0);
      assert.strictEqual(obj.BLOBVALUE.length, 0);
      assert.strictEqual(obj.NCLOBVALUE, null);
      assert.strictEqual(obj.CLOBVALUE.chunkSize, 0);
      assert.strictEqual(obj.CLOBVALUE.pieceSize, 0);
    }); // 314.1.4

    it('314.1.5 preserves LOBs with dbObjectAsPojo', async function() {
      if (oracledb.thin) this.skip();

      const result = await connection.execute(`
        SELECT ${typeName}(
          NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
          NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
          NULL, NULL, TO_CLOB('clob value'), TO_NCLOB('nclob value'),
          TO_BLOB(UTL_RAW.CAST_TO_RAW('blob value')), NULL) FROM dual`, [],
      {dbObjectAsPojo: true});
      const obj = result.rows[0][0];

      assert(obj.CLOBVALUE instanceof oracledb.Lob);
      assert(obj.BLOBVALUE instanceof oracledb.Lob);
      assert.strictEqual(await obj.CLOBVALUE.getData(), 'clob value');
    }); // 314.1.5

    it('314.1.6 serializes while another operation is queued', async function() {
      if (oracledb.thin) this.skip();

      const [objectResult, scalarResult] = await Promise.all([
        connection.execute(`SELECT ${typeName}(
          NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
          NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
          NULL, NULL, TO_CLOB('clob value'), TO_NCLOB('nclob value'),
          TO_BLOB(UTL_RAW.CAST_TO_RAW('blob value')), NULL) FROM dual`),
        connection.execute('SELECT 42 FROM dual')
      ]);
      assert.strictEqual(objectResult.rows[0][0].CLOBVALUE.length, 10);
      assert.strictEqual(scalarResult.rows[0][0], 42);
    }); // 314.1.6

    it('314.1.7 prefetches LOB metadata after pipeline responses',
      async function() {
        if (oracledb.thin ||
          !(await testsUtil.checkPrerequisites(2303000000, 2303000000)))
          this.skip();
        const pipeline = new oracledb.Pipeline();
        pipeline.addFetchOne(`SELECT ${typeName}(
          NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
          NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
          NULL, NULL, TO_CLOB('clob value'), TO_NCLOB('nclob value'),
          TO_BLOB(UTL_RAW.CAST_TO_RAW('blob value')), NULL) FROM dual`);
        pipeline.addFetchOne('SELECT 42 FROM dual');
        const results = await connection.runPipeline(pipeline);

        assert.strictEqual(results[0].rows[0][0].CLOBVALUE.length, 10);
        assert.strictEqual(results[1].rows[0][0], 42);
      }); // 314.1.7

    describe('314.1.8 check scalar timestamp collection element metadata', function() {
      const collectionTypes = [
        {
          name: 'NODB_TS0_VARRAY',
          sql: 'CREATE OR REPLACE TYPE NODB_TS0_VARRAY AS VARRAY(10) OF TIMESTAMP(0)',
          expected: {
            type: oracledb.DB_TYPE_TIMESTAMP,
            typeName: 'TIMESTAMP'
          }
        },
        {
          name: 'NODB_TS6_TABLE',
          sql: 'CREATE OR REPLACE TYPE NODB_TS6_TABLE AS TABLE OF TIMESTAMP(6)',
          expected: {
            type: oracledb.DB_TYPE_TIMESTAMP,
            typeName: 'TIMESTAMP'
          }
        },
        {
          name: 'NODB_TS9TZ_VARRAY',
          sql: `CREATE OR REPLACE TYPE NODB_TS9TZ_VARRAY AS
            VARRAY(10) OF TIMESTAMP(9) WITH TIME ZONE`,
          expected: {
            type: oracledb.DB_TYPE_TIMESTAMP_TZ,
            typeName: 'TIMESTAMP WITH TIME ZONE'
          }
        },
        {
          name: 'NODB_TSLTZ_TABLE',
          sql: `CREATE OR REPLACE TYPE NODB_TSLTZ_TABLE AS
            TABLE OF TIMESTAMP WITH LOCAL TIME ZONE`,
          expected: {
            type: oracledb.DB_TYPE_TIMESTAMP_LTZ,
            typeName: 'TIMESTAMP WITH LOCAL TIME ZONE',
          }
        }
      ];

      before(async function() {
        for (const collectionType of collectionTypes) {
          await testsUtil.createType(
            connection, collectionType.name, collectionType.sql);
        }
      });

      after(async function() {
        for (const collectionType of collectionTypes) {
          await testsUtil.dropType(connection, collectionType.name);
        }
      });

      it('314.1.8.1 checks scalar collection element metadata', async function() {
        for (const collectionType of collectionTypes) {
          const dbObjectClass = await connection.getDbObjectClass(
            collectionType.name);
          assert.deepStrictEqual(
            dbObjectClass.prototype.elementType,
            collectionType.expected.type);
          assert.deepStrictEqual(
            dbObjectClass.prototype.elementTypeName,
            collectionType.expected.typeName);
        }
      }); // 314.1.8.1
    }); // 314.1.8

  }); // 314.1

  describe('314.2 nested and collection LOB DbObjects', function() {
    const nestedTypeName = 'NODB_LOB_NESTED_OBJ';
    const parentTypeName = 'NODB_LOB_PARENT_OBJ';
    const collectionTypeName = 'NODB_LOB_OBJ_COLL';
    let nestedConnection;

    before(async function() {
      if (oracledb.thin) this.skip();

      nestedConnection = await oracledb.getConnection(dbConfig);
      await nestedConnection.execute(`CREATE OR REPLACE TYPE ${nestedTypeName} AS
        OBJECT (VALUE_TEXT CLOB)`);
      await nestedConnection.execute(`CREATE OR REPLACE TYPE ${parentTypeName} AS
        OBJECT (CHILD ${nestedTypeName})`);
      await nestedConnection.execute(`CREATE OR REPLACE TYPE ${collectionTypeName} AS
        TABLE OF ${nestedTypeName}`);
    });

    after(async function() {
      if (oracledb.thin) return;

      await nestedConnection.execute(`DROP TYPE ${collectionTypeName}`);
      await nestedConnection.execute(`DROP TYPE ${parentTypeName}`);
      await nestedConnection.execute(`DROP TYPE ${nestedTypeName}`);
      await nestedConnection.close();
    });

    it('314.2.1 serializes nested LOB DbObjects', async function() {
      const result = await nestedConnection.execute(`
        SELECT ${parentTypeName}(
          ${nestedTypeName}(TO_CLOB('nested value'))) FROM dual`);
      assert.deepStrictEqual(
        await result.rows[0][0].CHILD.VALUE_TEXT.getData(), 'nested value'
      );
    });

    it('314.2.2 serializes collections of LOB DbObjects', async function() {
      const result = await nestedConnection.execute(`
        SELECT ${collectionTypeName}(
          ${nestedTypeName}(TO_CLOB('first value')),
          ${nestedTypeName}(TO_CLOB('second value'))) FROM dual`);
      const coll = result.rows[0][0];
      assert.deepStrictEqual([
        await coll[0].VALUE_TEXT.getData(),
        await coll[1].VALUE_TEXT.getData()], [
        'first value',
        'second value'
      ]);
    });
  }); // 314.2
});
