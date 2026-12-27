/* Copyright (c) 2026, Oracle and/or its affiliates. */

/******************************************************************************
 *
 * This software is dual-licensed to you under the Universal Permissive License
 * (UPL) 1.0 as shown at https://oss.oracle.com/licenses/upl and Apache License
 * 2.0 as shown at https://www.apache.org/licenses/LICENSE-2.0. You may choose
 * either license.
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 *
 *  * NAME
 *   1. navNodes.js
 *
 * DESCRIPTION
 * Testing the ordering helpers in lib/thin/sqlnet/navNodes.js.
 * No database connection is needed.
 *
 *****************************************************************************/

const assert = require('assert');
const { NavDescriptionList } = require('../../../lib/thin/sqlnet/navNodes.js');

describe('1. NavDescriptionList.setActiveChildren', function() {

  const makeChildren = (size) => Array.from({ length: size }, (_, i) => ({ index: i }));

  it('returns every child once with failover and load balance for more than 10 children', function() {
    const children = makeChildren(15);
    const result = NavDescriptionList.setActiveChildren(children, true, true);

    assert.strictEqual(result.length, children.length);
    const seen = new Set(result);
    assert.strictEqual(seen.size, children.length);
    for (const child of children) {
      assert.ok(seen.has(child));
    }
  });

  it('shuffles a large child list with failover and load balance', function() {
    const children = makeChildren(50);
    const result = NavDescriptionList.setActiveChildren(children, true, true);

    assert.strictEqual(result.length, children.length);
    assert.deepStrictEqual([...result].sort((a, b) => a.index - b.index), children);
  });

  it('picks any child index with load balance and no failover', function() {
    const children = makeChildren(15);
    const originalRandom = Math.random;
    try {
      Math.random = () => 0.95;
      const result = NavDescriptionList.setActiveChildren(children, false, true);
      assert.strictEqual(result.length, 1);
      assert.strictEqual(result[0], children[14]);
    } finally {
      Math.random = originalRandom;
    }
  });

  it('keeps the child order with failover only', function() {
    const children = makeChildren(12);
    assert.deepStrictEqual(NavDescriptionList.setActiveChildren(children, true, false), children);
  });

  it('returns the first child with no failover and no load balance', function() {
    const children = makeChildren(12);
    assert.deepStrictEqual(NavDescriptionList.setActiveChildren(children, false, false), [children[0]]);
  });

});
