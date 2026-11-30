/* Copyright (c) 2019, 2026, Oracle and/or its affiliates. */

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
 *   217. aq1.js
 *
 * DESCRIPTION
 *   Test Oracle Advanced Queueing (AQ).
 *   The test version of examples/aqraw.js and examples/aqoptions.js.
 *
 *****************************************************************************/
'use strict';

const oracledb  = require('oracledb');
const assert    = require('assert');
const dbConfig  = require('./dbconfig.js');
const testsUtil = require('./testsUtil.js');

describe('217. aq1.js', function() {

  let isRunnable = true;
  let conn;
  const AQ_USER = `NODB_SCHEMA_AQTEST1_${testsUtil.generateUniqueSuffix()}`;
  const AQ_USER_PWD = testsUtil.generateRandomPassword();

  const rawQueueName = "NODB_RAW_QUEUE";
  const RAW_TABLE = 'NODB_RAW_QUEUE_TAB';
  let credential;

  before(async function() {
    if (!dbConfig.test.DBA_PRIVILEGE) {
      isRunnable = false;
    }

    if (!isRunnable) {
      this.skip();
    } else {
      await testsUtil.createAQtestUser(AQ_USER, AQ_USER_PWD);
      credential = {
        user: AQ_USER,
        password: AQ_USER_PWD,
        connectString: dbConfig.connectString
      };
      conn = await oracledb.getConnection(credential);

      const plsql = `
          BEGIN
            DBMS_AQADM.CREATE_QUEUE_TABLE(
              QUEUE_TABLE        =>  '${AQ_USER}.${RAW_TABLE}',
              QUEUE_PAYLOAD_TYPE =>  'RAW'
            );
            DBMS_AQADM.CREATE_QUEUE(
              QUEUE_NAME         =>  '${AQ_USER}.${rawQueueName}',
              QUEUE_TABLE        =>  '${AQ_USER}.${RAW_TABLE}'
            );
            DBMS_AQADM.START_QUEUE(
              QUEUE_NAME         => '${AQ_USER}.${rawQueueName}'
            );
          END;
        `;
      await conn.execute(plsql);
    }

  }); // before()

  after(async function() {
    if (!isRunnable) {
      return;
    } else {
      await conn.close();
      await testsUtil.dropAQtestUser(AQ_USER);
    }
  }); // after()

  it('217.1 examples/aqraw.js', async function() {

    // Enqueue
    const queue1 = await conn.getQueue(rawQueueName);
    const messageString = 'This is my message';
    await queue1.enqOne(messageString);
    await conn.commit();

    // Dequeue
    const queue2 = await conn.getQueue(rawQueueName);
    const msg = await queue2.deqOne();
    await conn.commit();

    assert(msg);
    assert.strictEqual(msg.payload.toString(), messageString);

  }); // 217.1

  it('217.2 examples/aqoptions.js', async function() {
    /* Enqueue */
    const queue1 = await conn.getQueue(rawQueueName);

    // Send a message immediately without requiring a commit
    queue1.enqOptions.visibility = oracledb.AQ_VISIBILITY_IMMEDIATE;

    const messageString = 'This is my other message';
    const message = {
      payload: messageString, // the message itself
      expiration: 10           // seconds the message will remain in the queue if not dequeued
    };
    await queue1.enqOne(message);

    /* Dequeue */
    const queue2 = await conn.getQueue(rawQueueName);
    Object.assign(
      queue2.deqOptions,
      {
        visibility: oracledb.AQ_VISIBILITY_IMMEDIATE, // Change the visibility so that no explicit commit is required
        wait: 25                                       // seconds it will wait if there are no messages
      }
    );
    const msg = await queue2.deqOne();
    if (msg) {
      assert.strictEqual(msg.payload.toString(), messageString);
    }

  }); // 217.2

  it('217.3 examples/aqmulti.js', async function() {
    // Skipping in Thin mode due to existing server-side issue with visibility
    if (oracledb.thin) this.skip();
    /* Enqueue */
    const queue1 = await conn.getQueue(rawQueueName);
    queue1.enqOptions.visibility = oracledb.AQ_VISIBILITY_IMMEDIATE;

    const messages1 = [
      "Message 1",
      "Message 2",
      {
        expiration: 10,
        payload: "Message 3"
      },
      "Message 4"
    ];
    await queue1.enqMany(messages1);

    /* Dequeue */
    const queue2 = await conn.getQueue(rawQueueName);
    queue2.enqOptions.visibility = oracledb.AQ_VISIBILITY_IMMEDIATE;

    const messages2 = await queue2.deqMany(5);  // get at most 5 messages
    if (messages2) {
      assert.strictEqual(messages2.length, messages1.length);
      assert.strictEqual(messages2[0].payload.toString(), messages1[0]);
      assert.strictEqual(messages2[3].payload.toString(), messages1[3]);
      assert.strictEqual(messages2[2].expiration, 10);
    }
  }); // 217.3

  it('217.4 one message in enqMany/deqMany', async function() {
    /* Enqueue */
    const queue1 = await conn.getQueue(rawQueueName);
    queue1.enqOptions.visibility = oracledb.AQ_VISIBILITY_IMMEDIATE;

    const messages1 = ["Message 1"];

    await queue1.enqMany(messages1);

    /* Dequeue */
    const queue2 = await conn.getQueue(rawQueueName);
    queue2.enqOptions.visibility = oracledb.AQ_VISIBILITY_IMMEDIATE;

    const messages2 = await queue2.deqMany(1);
    if (messages2) {
      assert.strictEqual(messages2[0].payload.toString(), messages1[0]);
      assert.strictEqual(messages2.length, messages1.length);
    }
  }); // 217.4

  it('217.5 deqOne on empty queue', async function() {
    const queue2 = await conn.getQueue(rawQueueName);
    queue2.deqOptions.wait = oracledb.AQ_DEQ_NO_WAIT;
    const message = await queue2.deqOne();
    assert.strictEqual(message, undefined);
  }); // 217.5

  it('217.6 deqMany on empty queue', async function() {
    const queue2 = await conn.getQueue(rawQueueName);
    queue2.deqOptions.wait = oracledb.AQ_DEQ_NO_WAIT;
    const messages = await queue2.deqMany(1);
    assert.deepStrictEqual(messages, []);
  }); // 217.6

  it('217.7 get delay and enqtime properties', async function() {
    let result = await conn.execute('select current_timestamp from dual');
    const startTime = result.rows[0][0].setMilliseconds(0);

    /* Enqueue */
    const queue1 = await conn.getQueue(rawQueueName);

    // Send a message immediately without requiring a commit
    queue1.enqOptions.visibility = oracledb.AQ_VISIBILITY_IMMEDIATE;

    const messageString = 'This is my other message';
    const message = {
      payload: messageString, // the message itself
      delay: 5 // Delay the message by 5 seconds
    };
    const myMsg = await queue1.enqOne(message);
    assert.strictEqual(myMsg.enqTime, undefined);

    /* Dequeue */
    const queue2 = await conn.getQueue(rawQueueName);
    Object.assign(
      queue2.deqOptions,
      {
        visibility: oracledb.AQ_VISIBILITY_IMMEDIATE, // Change the visibility so that no explicit commit is required
      }
    );
    queue2.deqOptions.delay = myMsg.delay;
    const msg = await queue2.deqOne();
    result = await conn.execute('select current_timestamp from dual');
    const endTime = result.rows[0][0].setMilliseconds(0);
    if (msg) {
      assert.strictEqual(msg.payload.toString(), messageString);
      assert(msg.enqTime >= startTime && msg.enqTime <= endTime);
    }
  }); // 217.7

  it('217.8 get deliveryMode property', async function() {
    /* Enqueue */
    const queue1 = await conn.getQueue(rawQueueName);

    // Send a message immediately without requiring a commit
    queue1.enqOptions.visibility = oracledb.AQ_VISIBILITY_IMMEDIATE;
    queue1.enqOptions.deliveryMode = oracledb.AQ_MSG_DELIV_MODE_PERSISTENT; // Delivery mode when enqueuing messages

    const messageString = 'This is my other message';
    const message = {
      payload: messageString // the message itself
    };
    await queue1.enqOne(message);

    // Get the deliveryMode attribute in enqOptions
    assert.strictEqual(queue1.enqOptions.deliveryMode,
      oracledb.AQ_MSG_DELIV_MODE_PERSISTENT);

    /* Dequeue */
    const queue2 = await conn.getQueue(rawQueueName);
    Object.assign(
      queue2.deqOptions,
      {
        visibility: oracledb.AQ_VISIBILITY_IMMEDIATE, // Change the visibility so that no explicit commit is required
      }
    );
    queue2.deqOptions.deliveryMode = oracledb.AQ_MSG_DELIV_MODE_PERSISTENT;
    const msg = await queue2.deqOne();
    if (msg) {
      assert.strictEqual(msg.payload.toString(), messageString);
    }
  }); // 217.8

  it('217.9 get exceptionQueue property', async function() {
    /* Enqueue */
    const queue1 = await conn.getQueue(rawQueueName);

    // Send a message immediately without requiring a commit
    queue1.enqOptions.visibility = oracledb.AQ_VISIBILITY_IMMEDIATE;

    const messageString = 'This is my other message';
    const message = {
      payload: messageString, // the message itself
      exceptionQueue: "QueueName" // Name of the exception queue defined when the message was enqueued
    };
    const myMsg = await queue1.enqOne(message);

    /* Dequeue */
    const queue2 = await conn.getQueue(rawQueueName);
    Object.assign(
      queue2.deqOptions,
      {
        visibility: oracledb.AQ_VISIBILITY_IMMEDIATE, // Change the visibility so that no explicit commit is required
      }
    );
    queue2.deqOptions.exceptionQueue = myMsg.exceptionQueue;
    const msg = await queue2.deqOne();
    if (msg) {
      assert.strictEqual(msg.payload.toString(), messageString);
    }
  }); // 217.9

  it('217.10 set and get visibility attribute', async function() {
    /* Enqueue */
    const queue1 = await conn.getQueue(rawQueueName);

    // Send a message immediately without requiring a commit
    queue1.enqOptions.visibility = oracledb.AQ_VISIBILITY_IMMEDIATE;

    const messageString = 'This is my other message';
    const message = {
      payload: messageString, // the message itself
    };
    await queue1.enqOne(message);
    assert.strictEqual(queue1.enqOptions.visibility, oracledb.AQ_VISIBILITY_IMMEDIATE);

    /* Dequeue */
    const queue2 = await conn.getQueue(rawQueueName);
    Object.assign(
      queue2.deqOptions,
      {
        visibility: oracledb.AQ_VISIBILITY_IMMEDIATE, // Change the visibility so that no explicit commit is required
      }
    );
    const msg = await queue2.deqOne();
    assert.strictEqual(queue2.deqOptions.visibility, oracledb.AQ_VISIBILITY_IMMEDIATE);
    assert.strictEqual(msg.payload.toString(), messageString);
  }); // 217.10

  it('217.11 get numAttempts attribute', async function() {
    // Skipping in Thin mode due to existing server-side issue with visibility
    if (oracledb.thin) this.skip();
    /* Enqueue */
    const queue1 = await conn.getQueue(rawQueueName);

    // Send a message immediately without requiring a commit
    queue1.enqOptions.visibility = oracledb.AQ_VISIBILITY_IMMEDIATE;

    const messageString = 'This is my other message';
    const message = {
      payload: messageString, // the message itself
    };
    await queue1.enqOne(message);

    /* Dequeue */
    const queue2 = await conn.getQueue(rawQueueName);

    /*1st dequeue*/
    let msg = await queue2.deqOne();
    if (msg) {
      assert.strictEqual(msg.payload.toString(), messageString);
    }
    assert.strictEqual(msg.numAttempts, 0); // should be 0

    /*rollback*/
    await conn.rollback();

    /*2nd dequeue attempt*/
    msg = await queue2.deqOne();
    assert.strictEqual(msg.numAttempts, 1); // should be 1
  }); // 217.11

  it('217.12 test priority attribute in enqueue', async function() {
    // Skipping in Thin mode due to existing server-side issue with visibility
    if (oracledb.thin) this.skip();
    const q = await conn.getQueue(rawQueueName);
    q.deqOptions.visibility = oracledb.AQ_VISIBILITY_IMMEDIATE;
    q.deqOptions.wait = 0; // Don't wait if queue is empty
    q.deqOptions.mode = oracledb.AQ_DEQ_MODE_REMOVE;

    // Dequeue all remaining messages
    let msg;
    do {
      msg = await q.deqOne();
    } while (msg);

    await conn.commit();

    const queue = await conn.getQueue(rawQueueName);
    queue.enqOptions.visibility = oracledb.AQ_VISIBILITY_IMMEDIATE;

    const messages = [
      {
        payload: "High Priority Message",
        priority: 7
      },
      {
        payload: "Low Priority Message",
        priority: 1
      }
    ];

    await queue.enqMany(messages);

    // Dequeue should return high priority message first
    const deqQueue = await conn.getQueue(rawQueueName);
    deqQueue.deqOptions.visibility = oracledb.AQ_VISIBILITY_IMMEDIATE;

    const msg1 = await deqQueue.deqOne();
    const msg2 = await deqQueue.deqOne();

    assert.strictEqual(msg1.payload.toString(), "High Priority Message");
    assert.strictEqual(msg2.payload.toString(), "Low Priority Message");
  }); // 217.12

  it('217.13 test correlation and default priority', async function() {
    const queue = await conn.getQueue(rawQueueName);
    queue.enqOptions.visibility = oracledb.AQ_VISIBILITY_IMMEDIATE;

    const correlationId = "TEST_CORR_001";
    const message = {
      payload: "Correlated Message",
      correlation: correlationId
    };

    await queue.enqOne(message);

    const deqQueue = await conn.getQueue(rawQueueName);
    deqQueue.deqOptions.visibility = oracledb.AQ_VISIBILITY_IMMEDIATE;
    deqQueue.deqOptions.correlation = correlationId;

    const msg = await deqQueue.deqOne();

    // Access correlationId directly from the dequeued message object
    assert.strictEqual(msg.correlation, correlationId);
    assert.strictEqual(msg.payload.toString(), "Correlated Message");
    assert.strictEqual(msg.priority, 0); // default priority value
  }); // 217.13

  it('217.14 test message ordering in transaction group', async function() {
    const queue = await conn.getQueue(rawQueueName);
    queue.enqOptions.visibility = oracledb.AQ_VISIBILITY_ON_COMMIT;

    // Enqueue messages in a single transaction
    const messages = [
      "First Message",
      "Second Message",
      "Third Message"
    ];

    await queue.enqMany(messages);
    await conn.commit();

    // Dequeue messages - they should come in the same order
    const deqQueue = await conn.getQueue(rawQueueName);
    deqQueue.deqOptions.visibility = oracledb.AQ_VISIBILITY_ON_COMMIT;

    const msg1 = await deqQueue.deqOne();
    const msg2 = await deqQueue.deqOne();
    const msg3 = await deqQueue.deqOne();
    await conn.commit();

    assert.strictEqual(msg1.payload.toString(), "First Message");
    assert.strictEqual(msg2.payload.toString(), "Second Message");
    assert.strictEqual(msg3.payload.toString(), "Third Message");
  }); // 217.14

  it('217.15 test dequeue with wait timeout', async function() {
    const queue = await conn.getQueue(rawQueueName);
    queue.deqOptions.visibility = oracledb.AQ_VISIBILITY_IMMEDIATE;
    queue.deqOptions.wait = 2; // 2 second timeout

    const startTime = Date.now();
    const msg = await queue.deqOne();
    const endTime = Date.now();

    assert.strictEqual(msg, undefined);
    assert(endTime - startTime >= 2000, "Dequeue should wait for at least 2 seconds");
  }); // 217.15

  it('217.16 test buffer message payload - 32KB', async function() {
    const queue = await conn.getQueue(rawQueueName);
    queue.enqOptions.visibility = oracledb.AQ_VISIBILITY_IMMEDIATE;

    // Create a medium-sized message (32KB)
    const largeMessage = Buffer.alloc(32 * 1024, 'x');
    await queue.enqOne(largeMessage);

    const deqQueue = await conn.getQueue(rawQueueName);
    deqQueue.deqOptions.visibility = oracledb.AQ_VISIBILITY_IMMEDIATE;

    const msg = await deqQueue.deqOne();
    assert.strictEqual(msg.payload.length, largeMessage.length);
    assert.strictEqual(msg.payload.toString(), largeMessage.toString());
  }); // 217.16

  it('217.17 test large buffer message payload - 1MB', async function() {
    // 1 MB message does not work in Oracle Databases 19c or earlier
    if (conn.oracleServerVersion < 2304000000)
      this.skip();

    const queue = await conn.getQueue(rawQueueName);
    queue.enqOptions.visibility = oracledb.AQ_VISIBILITY_IMMEDIATE;

    // Create a large message (1MB)
    const largeMessage = Buffer.alloc(1024 * 1024, 'x');
    await queue.enqOne(largeMessage);

    const deqQueue = await conn.getQueue(rawQueueName);
    deqQueue.deqOptions.visibility = oracledb.AQ_VISIBILITY_IMMEDIATE;

    const msg = await deqQueue.deqOne();
    assert.strictEqual(msg.payload.length, largeMessage.length);
    assert.strictEqual(msg.payload.toString(), largeMessage.toString());
  }); // 217.17

  it('217.18 test enqueue/dequeue with BUFFERED delivery mode', async function() {
    const queue = await conn.getQueue(rawQueueName);
    queue.enqOptions.visibility = oracledb.AQ_VISIBILITY_IMMEDIATE;
    queue.enqOptions.deliveryMode = oracledb.AQ_MSG_DELIV_MODE_BUFFERED;

    const messageString = 'This is a buffered message';
    await queue.enqOne(messageString);

    const conn2 = await oracledb.getConnection(credential);
    const queue2 = await conn2.getQueue(rawQueueName);
    queue2.deqOptions.visibility = oracledb.AQ_VISIBILITY_IMMEDIATE;
    queue2.deqOptions.deliveryMode = oracledb.AQ_MSG_DELIV_MODE_BUFFERED;

    const msg = await queue2.deqOne();
    await conn2.close();

    assert(msg);
    assert.strictEqual(msg.payload.toString(), messageString);
    assert.strictEqual(msg.deliveryMode, oracledb.AQ_MSG_DELIV_MODE_BUFFERED);
  }); // 217.18

  it('217.19 test enqueue/dequeue with PERSISTENT delivery mode', async function() {
    const queue = await conn.getQueue(rawQueueName);
    queue.enqOptions.visibility = oracledb.AQ_VISIBILITY_IMMEDIATE;
    queue.enqOptions.deliveryMode = oracledb.AQ_MSG_DELIV_MODE_PERSISTENT;

    const messageString = 'This is a persistent message';
    await queue.enqOne(messageString);

    const conn2 = await oracledb.getConnection(credential);
    const queue2 = await conn2.getQueue(rawQueueName);
    queue2.deqOptions.visibility = oracledb.AQ_VISIBILITY_IMMEDIATE;
    queue2.deqOptions.deliveryMode = oracledb.AQ_MSG_DELIV_MODE_PERSISTENT;

    const msg = await queue2.deqOne();
    await conn2.commit();
    await conn2.close();

    assert(msg);
    assert.strictEqual(msg.payload.toString(), messageString);
    assert.strictEqual(msg.deliveryMode, oracledb.AQ_MSG_DELIV_MODE_PERSISTENT);
  }); // 217.19

  it('217.20 test enqueue/dequeue with PERSISTENT_OR_BUFFERED delivery mode', async function() {
    const queue = await conn.getQueue(rawQueueName);
    queue.enqOptions.visibility = oracledb.AQ_VISIBILITY_IMMEDIATE;
    queue.enqOptions.deliveryMode = oracledb.AQ_MSG_DELIV_MODE_PERSISTENT_OR_BUFFERED;

    const messageString = 'This is a persistent or buffered message';
    await queue.enqOne(messageString);

    const conn2 = await oracledb.getConnection(credential);
    const queue2 = await conn2.getQueue(rawQueueName);
    queue2.deqOptions.visibility = oracledb.AQ_VISIBILITY_IMMEDIATE;
    queue2.deqOptions.deliveryMode = oracledb.AQ_MSG_DELIV_MODE_PERSISTENT_OR_BUFFERED;

    const msg = await queue2.deqOne();
    await conn2.commit();
    await conn2.close();

    assert(msg);
    assert.strictEqual(msg.payload.toString(), messageString);
  }); // 217.20

  it('217.21 test enqueue/dequeue with mismatched delivery modes', async function() {
    const queue = await conn.getQueue(rawQueueName);
    // queue.deqOptions.wait = oracledb.AQ_DEQ_NO_WAIT;
    // queue.deqOptions.visibility = oracledb.AQ_VISIBILITY_IMMEDIATE;
    // queue.deqOptions.deliveryMode = oracledb.AQ_MSG_DELIV_MODE_PERSISTENT_OR_BUFFERED;
    // let myMsg = await queue.deqOne();
    // while (myMsg) {
    //   myMsg = await queue.deqOne();
    // }
    queue.enqOptions.visibility = oracledb.AQ_VISIBILITY_IMMEDIATE;
    queue.enqOptions.deliveryMode = oracledb.AQ_MSG_DELIV_MODE_BUFFERED;

    const messageString = 'This should not be dequeued with persistent mode';
    await queue.enqOne(messageString);

    const conn2 = await oracledb.getConnection(credential);
    const queue2 = await conn2.getQueue(rawQueueName);
    queue2.deqOptions.navigation = oracledb.AQ_DEQ_NAV_FIRST_MSG;
    queue2.deqOptions.visibility = oracledb.AQ_VISIBILITY_IMMEDIATE;
    queue2.deqOptions.deliveryMode = oracledb.AQ_MSG_DELIV_MODE_PERSISTENT;
    queue2.deqOptions.wait = oracledb.AQ_DEQ_NO_WAIT;

    const msg = await queue2.deqOne();
    await conn2.close();

    assert.strictEqual(msg, undefined);

    // Cleanup: dequeue properly with matching mode
    const cleanupQueue = await conn.getQueue(rawQueueName);
    cleanupQueue.deqOptions.visibility = oracledb.AQ_VISIBILITY_IMMEDIATE;
    cleanupQueue.deqOptions.deliveryMode = oracledb.AQ_MSG_DELIV_MODE_BUFFERED;
    await cleanupQueue.deqOne();
  }); // 217.21

  it('217.22 enqueue message with medium delay value', async function() {
    // Enqueue
    const queue1 = await conn.getQueue(rawQueueName);

    // Send a message immediately without requiring a commit
    queue1.enqOptions.visibility = oracledb.AQ_VISIBILITY_IMMEDIATE;

    const messageString = 'Test message with large delay';
    const message = {
      payload: messageString,
      delay: 1500 // Delay value in the range 256-65535
    };

    await queue1.enqOne(message);

    // Dequeue
    const queue2 = await conn.getQueue(rawQueueName);
    Object.assign(
      queue2.deqOptions,
      {
        visibility: oracledb.AQ_VISIBILITY_IMMEDIATE,
        wait: 1 // Don't wait long since message is delayed
      }
    );

    // Message should not be available yet due to delay
    const msg = await queue2.deqOne();
    assert.strictEqual(msg, undefined);
  }); // 217.22

  it('217.23 Test validations for AQ enqOptions/deqOptions', async function() {
    const queue = await conn.getQueue(rawQueueName);

    // deqOptions
    assert.throws(() => queue.deqOptions.consumerName = "A".repeat(129), /NJS-193:/);
    assert.throws(() => queue.deqOptions.correlation = "A".repeat(129), /NJS-193:/);
    assert.throws(() => queue.deqOptions.transformation = "A".repeat(129), /NJS-193:/);
    assert.throws(() => queue.deqOptions.deliveryMode = 0, /NJS-004:/);
    assert.throws(() => queue.deqOptions.mode = 0, /NJS-004:/);
    assert.throws(() => queue.deqOptions.navigation = 0, /NJS-004:/);
    assert.throws(() => queue.deqOptions.visibility = 0, /NJS-004:/);

    // enqOptions
    assert.throws(() => queue.enqOptions.transformation = "A".repeat(129), /NJS-193:/);
    assert.throws(() => queue.enqOptions.deliveryMode = 0, /NJS-004:/);
    assert.throws(() => queue.enqOptions.visibility = 0, /NJS-004:/);
  });

  it('217.24 Test validations for AQ message properties', async function() {
    const queue = await conn.getQueue(rawQueueName);
    await assert.rejects(async () => {
      await queue.enqOne({payload: "Testing", correlation: "A".repeat(129)});
    }, /NJS-193:/);
    await assert.rejects(async () => {
      await queue.enqOne({payload: "Testing", exceptionQueue: "A".repeat(129)});
    }, /NJS-193:/);
    await assert.rejects(async () => {
      await queue.enqOne({payload: "Testing", recipients: Array(1025)});
    }, /NJS-193:/);
    await assert.rejects(async () => {
      await queue.enqOne({payload: "Testing", recipients: ["A".repeat(129)]});
    }, /NJS-193:/);
    await assert.rejects(async () => {
      await queue.enqOne({payload: "Testing", delay: "0"});
    }, /NJS-007:/);
    await assert.rejects(async () => {
      await queue.enqOne({payload: "Testing", expiration: -2});
    }, /ORA-25209:/);
    await assert.rejects(async () => {
      await queue.enqOne({payload: "Testing", priority: "1"});
    }, /NJS-007:/);
  });
});
