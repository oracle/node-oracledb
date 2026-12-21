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

      const pojo = await obj.serialize();
      assert.strictEqual(pojo.CLOBVALUE, 'clob value');
      assert.strictEqual(pojo.NCLOBVALUE, 'nclob value');
      assert.deepStrictEqual(pojo.BLOBVALUE, Buffer.from('blob value'));
      assert(!(pojo.CLOBVALUE instanceof oracledb.Lob));
      assert(!(pojo.BLOBVALUE instanceof oracledb.Lob));
    }); // 314.1.2

    it('314.1.3 preserves LOB access after serialization', async function() {
      const result = await connection.execute(`
        SELECT ${typeName}(
          NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
          NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
          NULL, NULL, TO_CLOB('clob value'), TO_NCLOB('nclob value'),
          TO_BLOB(UTL_RAW.CAST_TO_RAW('blob value')), NULL) FROM dual`);
      const obj = result.rows[0][0];

      const first = await obj.serialize();
      const second = await obj.serialize();
      assert.deepStrictEqual(second, first);
      assert.strictEqual(await obj.CLOBVALUE.getData(), 'clob value');
      assert.deepStrictEqual(await obj.BLOBVALUE.getData(),
        Buffer.from('blob value'));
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

      assert.deepStrictEqual(await obj.serialize(), {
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

    it('314.1.4.1 handles zero-length CLOB and BLOB attributes',
      async function() {
        const objClass = await connection.getDbObjectClass(typeName);
        const result = await connection.execute(`
          DECLARE
            obj ${typeName};
          BEGIN
            obj := ${typeName}(
              NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
              NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
              NULL, NULL, TO_CLOB('value'), NULL,
              TO_BLOB(UTL_RAW.CAST_TO_RAW('value')), NULL);
            DBMS_LOB.TRIM(obj.CLOBVALUE, 0);
            DBMS_LOB.TRIM(obj.BLOBVALUE, 0);
            :out := obj;
          END;`, {
          out: {dir: oracledb.BIND_OUT, type: objClass}
        });
        const obj = result.outBinds.out;

        try {
          assert.strictEqual(obj.CLOBVALUE.length, 0);
          assert.strictEqual(obj.BLOBVALUE.length, 0);
          assert.strictEqual(obj.NCLOBVALUE, null);
        } finally {
          await obj.CLOBVALUE.close();
          await obj.BLOBVALUE.close();
        }
      }); // 314.1.4.1

    it('314.1.5 preserves LOBs with dbObjectAsPojo', async function() {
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
        if (!(await testsUtil.checkPrerequisites(2303000000, 2303000000)))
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
    const documentTypeName = 'NODB_DOCUMENT_LOB';
    const documentTableName = 'NODB_DOCUMENT_LOB_TAB';
    let nestedConnection;

    before(async function() {
      nestedConnection = await oracledb.getConnection(dbConfig);
      await nestedConnection.execute(`CREATE OR REPLACE TYPE ${nestedTypeName} AS
        OBJECT (VALUE_TEXT CLOB)`);
      await nestedConnection.execute(`CREATE OR REPLACE TYPE ${parentTypeName} AS
        OBJECT (CHILD ${nestedTypeName})`);
      await nestedConnection.execute(`CREATE OR REPLACE TYPE ${collectionTypeName} AS
        TABLE OF ${nestedTypeName}`);
      await nestedConnection.execute(`CREATE OR REPLACE TYPE ${documentTypeName} AS
        OBJECT (ID NUMBER, CONTENT CLOB, BINARY_CONTENT BLOB)`);
      await nestedConnection.execute(`CREATE TABLE ${documentTableName} (
        OBJ ${documentTypeName})`);
      await nestedConnection.execute(`INSERT INTO ${documentTableName}
        VALUES (${documentTypeName}(
          1,
          TO_CLOB('Hello CLOB'),
          TO_BLOB(HEXTORAW('48656C6C6F20424C4F42'))))`);
      await nestedConnection.commit();
    });

    after(async function() {
      await nestedConnection.execute(`DROP TABLE ${documentTableName}`);
      await nestedConnection.execute(`DROP TYPE ${collectionTypeName}`);
      await nestedConnection.execute(`DROP TYPE ${parentTypeName}`);
      await nestedConnection.execute(`DROP TYPE ${nestedTypeName}`);
      await nestedConnection.execute(`DROP TYPE ${documentTypeName}`);
      await nestedConnection.close();
    });

    it('314.2.1 serializes nested LOB DbObjects', async function() {
      const result = await nestedConnection.execute(`
        SELECT ${parentTypeName}(
          ${nestedTypeName}(TO_CLOB('nested value'))) FROM dual`);
      assert.deepStrictEqual(await result.rows[0][0].serialize(), {
        CHILD: {VALUE_TEXT: 'nested value'}
      });
    });

    it('314.2.2 serializes collections of LOB DbObjects', async function() {
      const result = await nestedConnection.execute(`
        SELECT ${collectionTypeName}(
          ${nestedTypeName}(TO_CLOB('first value')),
          ${nestedTypeName}(TO_CLOB('second value'))) FROM dual`);
      assert.deepStrictEqual(await result.rows[0][0].serialize(), [
        {VALUE_TEXT: 'first value'},
        {VALUE_TEXT: 'second value'}
      ]);
    });

    it('314.2.3 copies a DbObject containing a string CLOB attribute',
      async function() {
        const ObjClass = await nestedConnection.getDbObjectClass(documentTypeName);
        const str = 'Hello World';
        const obj = new ObjClass({ ID: 1, CONTENT: str });

        const copy = obj.copy();
        const getContent = value =>
          value instanceof oracledb.Lob ? value.getData() : value;

        assert.strictEqual(await getContent(copy.CONTENT), str);
        assert.strictEqual(obj.CONTENT.length, copy.CONTENT.length);
        assert.strictEqual(obj.CONTENT.chunkSize, copy.CONTENT.chunkSize);
        assert.strictEqual(obj.CONTENT.pieceSize, copy.CONTENT.pieceSize);

        copy.CONTENT = 'Modified';

        assert.strictEqual(await getContent(obj.CONTENT), str);
        assert.strictEqual(await getContent(copy.CONTENT), 'Modified');
        assert.strictEqual(obj.CONTENT.length, str.length);
        assert.strictEqual(copy.CONTENT.length, 8);

        if (obj.CONTENT instanceof oracledb.Lob)
          await obj.CONTENT.close();
        if (copy.CONTENT instanceof oracledb.Lob)
          await copy.CONTENT.close();
      });

    it('314.2.4 copies RAW attributes', async function() {
      const typeName = 'NODB_LOB_RAW_COPY_OBJ';

      await nestedConnection.execute(`
        CREATE TYPE ${typeName} AS OBJECT (
          CONTENT CLOB,
          RAW_DATA RAW(100)
        )`);

      try {
        const Obj = await nestedConnection.getDbObjectClass(typeName);
        const obj = new Obj({
          CONTENT: 'Hello World',
          RAW_DATA: Buffer.from([1, 2, 3])
        });
        const copiedObj = obj.copy();
        const copiedRaw = copiedObj.RAW_DATA;

        copiedRaw[0] = 99;

        assert.deepStrictEqual(obj.RAW_DATA, Buffer.from([1, 2, 3]));
        assert.deepStrictEqual(copiedRaw, Buffer.from([99, 2, 3]));

        copiedObj.RAW_DATA = copiedRaw;

        assert.deepStrictEqual(copiedObj.RAW_DATA,
          Buffer.from([99, 2, 3]));
        assert.deepStrictEqual(obj.RAW_DATA, Buffer.from([1, 2, 3]));
      } finally {
        await nestedConnection.execute(`DROP TYPE ${typeName}`);
      }
    });

    it('314.2.5 copies date and timestamp attributes', async function() {
      const typeName = 'NODB_LOB_DATE_COPY_OBJ';

      await nestedConnection.execute(`
        CREATE TYPE ${typeName} AS OBJECT (
          CONTENT CLOB,
          DATE_DATA DATE,
          TIMESTAMP_DATA TIMESTAMP
        )`);

      try {
        const Obj = await nestedConnection.getDbObjectClass(typeName);
        const date = new Date('2025-01-02T03:04:05.000Z');
        const timestamp = new Date('2025-06-07T08:09:10.000Z');
        const obj = new Obj({
          CONTENT: 'Hello World',
          DATE_DATA: date,
          TIMESTAMP_DATA: timestamp
        });
        const copiedObj = obj.copy();

        assert.notStrictEqual(copiedObj.DATE_DATA, obj.DATE_DATA);
        assert.notStrictEqual(copiedObj.TIMESTAMP_DATA,
          obj.TIMESTAMP_DATA);
        assert.deepStrictEqual(copiedObj.DATE_DATA, obj.DATE_DATA);
        assert.deepStrictEqual(copiedObj.TIMESTAMP_DATA,
          obj.TIMESTAMP_DATA);

        const copiedDate = copiedObj.DATE_DATA;
        const copiedTimestamp = copiedObj.TIMESTAMP_DATA;
        copiedDate.setTime(copiedDate.getTime() + 86400000);
        copiedTimestamp.setTime(copiedTimestamp.getTime() + 86400000);
        copiedObj.DATE_DATA = copiedDate;
        copiedObj.TIMESTAMP_DATA = copiedTimestamp;

        assert.deepStrictEqual(obj.DATE_DATA, date);
        assert.deepStrictEqual(obj.TIMESTAMP_DATA, timestamp);
        assert.notDeepStrictEqual(copiedObj.DATE_DATA, obj.DATE_DATA);
        assert.notDeepStrictEqual(copiedObj.TIMESTAMP_DATA,
          obj.TIMESTAMP_DATA);
      } finally {
        await nestedConnection.execute(`DROP TYPE ${typeName}`);
      }
    });

    it('314.2.6 copies a DbObject containing a Lob CLOB attribute',
      async function() {
        const result = await nestedConnection.execute(`
          SELECT OBJ FROM ${documentTableName} FOR UPDATE`);
        const obj = result.rows[0][0];
        const copy = obj.copy();

        try {
          assert.notStrictEqual(copy.CONTENT, obj.CONTENT);
          assert.strictEqual(await copy.CONTENT.getData(),
            await obj.CONTENT.getData());
          assert.strictEqual(copy.CONTENT.length, obj.CONTENT.length);
          assert.strictEqual(copy.CONTENT.chunkSize, obj.CONTENT.chunkSize);
          assert.strictEqual(copy.CONTENT.pieceSize, obj.CONTENT.pieceSize);
        } finally {
          await obj.CONTENT.close();
          await copy.CONTENT.close();
        }
      });

    it('314.2.7 writes DbObject LOB attributes and updates length',
      async function() {
        const result = await nestedConnection.execute(`
          SELECT OBJ FROM ${documentTableName} FOR UPDATE`);
        const obj = result.rows[0][0];
        const clob = obj.CONTENT;
        const blob = obj.BINARY_CONTENT;

        try {
          const clobLength = clob.length;
          const blobLength = blob.length;
          const initialClobData = await clob.getData();

          await clob.writeData(' tail', clobLength + 1);
          await blob.writeData(Buffer.from([1, 2, 3]), blobLength + 1);

          assert.strictEqual(clob.length, clobLength + 5);
          assert.strictEqual(blob.length, blobLength + 3);
          assert.strictEqual(await clob.getData(), `${initialClobData} tail`);
          assert.deepStrictEqual(await blob.getData(),
            Buffer.concat([Buffer.from('Hello BLOB'), Buffer.from([1, 2, 3])]));
        } finally {
          await clob.close();
          await blob.close();
        }
      });

    it('314.2.8 fetches nested DbObjects with LOBs without prior type discovery',
      async function() {
        const innerType = 'NODB_LOB_COLD_INNER';
        const outerType = 'NODB_LOB_COLD_OUTER';
        const conn = await oracledb.getConnection(dbConfig);

        try {
          await conn.execute(`CREATE TYPE ${innerType} AS OBJECT (
            ID NUMBER, CONTENT CLOB)`);
          await conn.execute(`CREATE TYPE ${outerType} AS OBJECT (
            ID NUMBER, DOCUMENT ${innerType}, DESCRIPTION CLOB)`);

          const result = await conn.execute(`
            SELECT ${outerType}(
              1,
              ${innerType}(2, TO_CLOB('Nested content')),
              TO_CLOB('Outer content'))
            FROM dual`);
          const obj = result.rows[0][0];
          const nestedLob = obj.DOCUMENT.CONTENT;
          const outerLob = obj.DESCRIPTION;

          try {
            assert.strictEqual(obj.ID, 1);
            assert.strictEqual(obj.DOCUMENT.ID, 2);
            assert(nestedLob instanceof oracledb.Lob);
            assert(outerLob instanceof oracledb.Lob);
            assert.strictEqual(nestedLob.length, 14);
            assert.strictEqual(outerLob.length, 13);
            assert(nestedLob.chunkSize > 0);
            assert(nestedLob.pieceSize > 0);
            assert(outerLob.chunkSize > 0);
            assert(outerLob.pieceSize > 0);
            assert.strictEqual(await nestedLob.getData(), 'Nested content');
            assert.strictEqual(await outerLob.getData(), 'Outer content');
          } finally {
            await nestedLob.close();
            await outerLob.close();
          }

          const check = await conn.execute(`SELECT 42 FROM dual`);
          assert.strictEqual(check.rows[0][0], 42);
        } finally {
          await conn.execute(`DROP TYPE ${outerType}`);
          await conn.execute(`DROP TYPE ${innerType}`);
          await conn.close();
        }
      });

    it('314.2.9 fetches DbObject LOB metadata across multiple fetches',
      async function() {
        const typeName = 'NODB_LOB_FETCH_OBJ';
        const conn = await oracledb.getConnection(dbConfig);

        try {
          await conn.execute(`CREATE TYPE ${typeName} AS OBJECT (ID NUMBER,
            CONTENT CLOB)`);

          const result = await conn.execute(`
            SELECT ${typeName}(LEVEL, TO_CLOB('Document ' || LEVEL)) FROM dual
            CONNECT BY LEVEL <= 5`, [], {
            resultSet: true,
            prefetchRows: 0,
            fetchArraySize: 1
          });
          const rs = result.resultSet;

          try {
            for (let i = 1; i <= 5; i++) {
              const row = await rs.getRow();
              assert(row);

              const obj = row[0];
              const lob = obj.CONTENT;
              const expected = `Document ${i}`;

              try {
                assert.strictEqual(obj.ID, i);
                assert.strictEqual(lob.length, expected.length);
                assert(lob.chunkSize > 0);
                assert(lob.pieceSize > 0);
                assert.strictEqual(await lob.getData(), expected);
              } finally {
                await lob.close();
              }
            }
            assert.strictEqual(await rs.getRow(), undefined);
          } finally {
            await rs.close();
          }

          const check = await conn.execute(`SELECT 42 FROM dual`);
          assert.strictEqual(check.rows[0][0], 42);
        } finally {
          await conn.execute(`DROP TYPE ${typeName}`);
          await conn.close();
        }
      });

    it('314.2.10 fetches DbObject LOBs through REF CURSOR', async function() {
      const typeName = 'NODB_LOB_REF_CURSOR_OBJ';
      const conn = await oracledb.getConnection(dbConfig);
      let resultSet, obj;

      try {
        await conn.execute(`CREATE TYPE ${typeName} AS OBJECT (
          ID NUMBER, CONTENT CLOB)`);
        const result = await conn.execute(`
          BEGIN
            OPEN :cursor FOR
              SELECT ${typeName}(1, TO_CLOB('REF cursor content'))
              FROM dual;
          END;`, {
          cursor: {dir: oracledb.BIND_OUT, type: oracledb.CURSOR}
        });
        resultSet = result.outBinds.cursor;
        const row = await resultSet.getRow();
        obj = row[0];
        assert.strictEqual(obj.ID, 1);
        assert.strictEqual(obj.CONTENT.length, 18);
        assert(obj.CONTENT.chunkSize > 0);
        assert(obj.CONTENT.pieceSize > 0);
        assert.strictEqual(await obj.CONTENT.getData(),
          'REF cursor content');
      } finally {
        if (resultSet)
          await resultSet.close();
        if (obj)
          await obj.CONTENT.close();
        await conn.execute(`DROP TYPE ${typeName}`);
        await conn.close();
      }
    });

    it('314.2.11 fetches DbObject LOBs through implicit results',
      async function() {
        const typeName = 'NODB_LOB_IMPLICIT_OBJ';
        const conn = await oracledb.getConnection(dbConfig);
        let resultSet;

        try {
          await conn.execute(`CREATE TYPE ${typeName} AS OBJECT (
            ID NUMBER, CONTENT CLOB)`);
          const result = await conn.execute(`
            DECLARE
              c SYS_REFCURSOR;
            BEGIN
              OPEN c FOR
                SELECT ${typeName}(1, TO_CLOB('Implicit content'))
                FROM dual;
              DBMS_SQL.RETURN_RESULT(c);
            END;`, [], {resultSet: true});
          resultSet = result.implicitResults[0];
          const row = await resultSet.getRow();
          const obj = row[0];

          try {
            assert.strictEqual(obj.ID, 1);
            assert.strictEqual(obj.CONTENT.length, 16);
            assert(obj.CONTENT.chunkSize > 0);
            assert(obj.CONTENT.pieceSize > 0);
            assert.strictEqual(await obj.CONTENT.getData(),
              'Implicit content');
          } finally {
            await obj.CONTENT.close();
          }
        } finally {
          if (resultSet)
            await resultSet.close();
          await conn.execute(`DROP TYPE ${typeName}`);
          await conn.close();
        }
      });

    it('314.2.12 prefetches LOBs in DML RETURNING DbObject arrays',
      async function() {
        const Obj = await nestedConnection.getDbObjectClass(documentTypeName);
        const result = await nestedConnection.execute(`
          INSERT INTO ${documentTableName}
          VALUES (${documentTypeName}(
            10,
            TO_CLOB('Returning CLOB'),
            TO_BLOB(HEXTORAW('48656C6C6F2052455455524E'))))
          RETURNING OBJ INTO :out`, {
          out: {dir: oracledb.BIND_OUT, type: Obj}
        });
        const obj = result.outBinds.out[0];

        try {
          assert.strictEqual(obj.CONTENT.length, 14);
          assert(obj.CONTENT.chunkSize > 0);
          assert(obj.CONTENT.pieceSize > 0);
          assert.strictEqual(await obj.CONTENT.getData(), 'Returning CLOB');
        } finally {
          await obj.CONTENT.close();
          await nestedConnection.rollback();
        }
      });

    it('314.2.13 serializes concurrent execute and DbObject LOB write',
      async function() {
        await nestedConnection.execute(`
          INSERT INTO ${documentTableName} VALUES (${documentTypeName}(
            11,
            TO_CLOB('Concurrent CLOB'),
            TO_BLOB(HEXTORAW('436F6E63757272656E74'))))`);
        await nestedConnection.commit();

        const result = await nestedConnection.execute(`
          SELECT t.OBJ FROM ${documentTableName} t
          WHERE t.OBJ.ID = 11 FOR UPDATE`);
        const obj = result.rows[0][0];
        const clob = obj.CONTENT;
        const initialData = await clob.getData();

        try {
          const write = clob.writeData('!', clob.length + 1);
          const scalar = nestedConnection.execute('SELECT 42 FROM dual');
          const [, scalarResult] = await Promise.all([write, scalar]);

          assert.strictEqual(await clob.getData(), `${initialData}!`);
          assert.strictEqual(scalarResult.rows[0][0], 42);
        } finally {
          await clob.close();
          await obj.BINARY_CONTENT.close();
          await nestedConnection.execute(`
            DELETE FROM ${documentTableName} t WHERE t.OBJ.ID = 11`);
          await nestedConnection.commit();
        }
      });

    it('314.2.14 copies nested values independently when LOBs are null',
      async function() {
        if (!oracledb.thin) {
          this.skip();
        }
        const typeName = 'NODB_NULL_LOB_COPY_OBJ';
        await nestedConnection.execute(`CREATE TYPE ${typeName} AS OBJECT (
          content CLOB, raw_data RAW(8), date_data DATE, float_data BINARY_FLOAT,
          items ${collectionTypeName})`);
        try {
          const Obj = await nestedConnection.getDbObjectClass(typeName);
          const date = require('node:vm').runInNewContext('new Date(123)');
          const obj = new Obj({CONTENT: null, RAW_DATA: Buffer.from([1]),
            DATE_DATA: date, FLOAT_DATA: 0.1, ITEMS: [{VALUE_TEXT: null}, null]});
          const copy = obj.copy();

          assert.strictEqual(copy.CONTENT, null);
          assert.strictEqual(copy.DATE_DATA.getTime(), 123);
          assert.strictEqual(copy.FLOAT_DATA, obj.FLOAT_DATA);
          assert.strictEqual(copy.ITEMS[0].VALUE_TEXT, null);
          assert.strictEqual(copy.ITEMS.getElement(1), null);
          copy.DATE_DATA.setTime(456);
          copy.RAW_DATA[0] = 2;
          copy.ITEMS[0].VALUE_TEXT = 'changed';
          assert.strictEqual(obj.DATE_DATA.getTime(), 123);
          assert.strictEqual(obj.RAW_DATA[0], 1);
          assert.strictEqual(obj.ITEMS[0].VALUE_TEXT, null);
        } finally {
          await nestedConnection.execute(`DROP TYPE ${typeName}`);
        }
      });
  }); // 314.2
});
