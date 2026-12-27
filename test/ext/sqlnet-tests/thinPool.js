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
 *   thinPool.js
 *
 * DESCRIPTION
 *   Unit tests for lib/thin/pool.js (ThinPoolImpl)
 *
 *****************************************************************************/
'use strict';

const assert = require('assert');
const ThinPoolImpl = require('../../../lib/thin/pool.js');
const ThinConnectionImpl = require('../../../lib/thin/connection.js');

describe('ThinPoolImpl', function() {
  let origConnect;

  beforeEach(function() {
    origConnect = ThinConnectionImpl.prototype.connect;
  });

  afterEach(function() {
    ThinConnectionImpl.prototype.connect = origConnect;
  });

  function createTestPool(opts = {}) {
    const pool = new ThinPoolImpl();
    pool._freeConnectionList = [];
    pool._usedConnectionList = new Set();
    pool._pendingRequests = [];
    pool._poolMin = opts.poolMin ?? 0;
    pool._poolMax = opts.poolMax ?? 2;
    pool._poolIncrement = opts.poolIncrement ?? 1;
    pool._poolPingInterval = -1;
    pool._getConnAttrs = async () => ({});
    pool._eventCallback = () => {};
    return pool;
  }

  it('does not return undefined to queued acquire() when another acquire() runs concurrently', async function() {
    let connectCount = 0;
    ThinConnectionImpl.prototype.connect = async function() {
      connectCount++;
      this.nscon = { forceDisconnect() {} };
      this._clearNotificationCredentials = function() {};
      await new Promise((r) => setTimeout(r, 15));
    };

    const pool = createTestPool({ poolMin: 0, poolMax: 2 });

    const bgPromise = pool.bgThreadFunc();

    const p1 = pool.acquire();
    const p2 = pool.acquire();

    const [c1, c2] = await Promise.all([p1, p2]);
    assert(c1 !== undefined, 'first acquire() should not return undefined');
    assert(c2 !== undefined, 'second acquire() should not return undefined');
    assert.notStrictEqual(c1, c2);
    assert.strictEqual(connectCount, 2);

    await new Promise((resolve) => {
      pool._poolCloseWaiter = resolve;
      if (pool.bgWaiter) pool.bgWaiter();
    });
    await bgPromise;
  });

  it('sleeps on bgWaiter instead of spinning when poolMin > 0 and connect() fails', async function() {
    let connectAttempts = 0;
    ThinConnectionImpl.prototype.connect = async function() {
      connectAttempts++;
      throw new Error('ECONNREFUSED');
    };

    const pool = createTestPool({ poolMin: 2, poolMax: 4 });

    const bgPromise = pool.bgThreadFunc();

    await new Promise((r) => setTimeout(r, 60));
    const attemptsAfterWait = connectAttempts;

    assert(attemptsAfterWait <= 3, `expected bgThreadFunc to sleep on error, got ${attemptsAfterWait} attempts`);
    assert(typeof pool.bgWaiter === 'function', 'expected bgWaiter to be set while sleeping');

    await new Promise((resolve) => {
      pool._poolCloseWaiter = resolve;
      if (pool.bgWaiter) pool.bgWaiter();
    });
    await bgPromise;
  });
});
