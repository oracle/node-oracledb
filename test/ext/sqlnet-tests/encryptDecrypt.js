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
 *   encryptDecrypt.js
 *
 * DESCRIPTION
 *   Unit tests for lib/thin/protocol/encryptDecrypt.js
 *
 *****************************************************************************/
'use strict';

const assert = require('assert');
const encryptDecrypt = require('../../../lib/thin/protocol/encryptDecrypt.js');

describe('encryptDecrypt.getEncryptedJSWPData()', function() {
  it('encrypts non-block-aligned jdwpData and returns a Buffer', function() {
    const sessionKey = Buffer.alloc(32, 1);
    const jdwpData = Buffer.from('test');
    const result = encryptDecrypt.getEncryptedJSWPData(sessionKey, jdwpData);

    assert(Buffer.isBuffer(result));
    assert(result.length > 2);
    assert.strictEqual(result[result.length - 2], 0x00);
    assert.strictEqual(result[result.length - 1], 0x01);
  });
});
