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
 *   327. securityContext.js
 *
 * DESCRIPTION
 *   Tests for Connection#setEndUserSecurityContext() in Thin and Thick modes.
 *   Thick mode requires Oracle Client 26.1 or later, Oracle AI Database 26ai,
 *   and a TCPS test connection. Thin protocol tests are skipped in Thick mode.
 *
 *****************************************************************************/
"use strict";

const oracledb = require("oracledb");
const assert = require("assert");
const crypto = require("crypto");
const fs = require("fs");
const dbConfig = require('../../dbconfig.js');
const ConnectionImpl = require("../../../lib/impl/connection.js");
const Message = require("../../../lib/thin/protocol/messages/base.js");
const Protocol = require("../../../lib/thin/protocol/protocol.js");

const itThin = oracledb.thin ? it : it.skip;
const itThick = oracledb.thin ? it.skip : it;

describe("327. securityContext.js", () => {
  let connection;
  let connectionProto;
  let protocolDescriptor;

  before(async () => {
    connection = await oracledb.getConnection(dbConfig);
    assert(connection);
    connectionProto = Object.getPrototypeOf(connection);
    protocolDescriptor = Object.getOwnPropertyDescriptor(
      connectionProto,
      "protocol",
    );

    if (oracledb.thin) {
      // Force TCPS for Thin tests that interact with the real connection.
      Object.defineProperty(connectionProto, "protocol", {
        configurable: true,
        get: () => "TCPS",
      });
    }
  });

  after(async () => {
    if (connection) {
      await connection.close();
      connection = null;
    }

    // Clean up the stubbed protocol accessor.
    if (connectionProto) {
      if (protocolDescriptor) {
        Object.defineProperty(connectionProto, "protocol", protocolDescriptor);
      } else {
        delete connectionProto.protocol;
      }
    }
    connectionProto = null;
    protocolDescriptor = null;
  });

  function createStubConnection({
    protocol = "TCPS",
    osonFieldNameSize = 65535,
  } = {}) {
    assert(connectionProto);
    const stub = Object.create(connectionProto);
    Object.defineProperty(stub, "protocol", {
      configurable: true,
      get: () => protocol,
    });
    stub._impl = {
      _osonMaxFieldNameSize: osonFieldNameSize,
      _setEndUserSecurityContext:
        ConnectionImpl.prototype._setEndUserSecurityContext,
      setEndUserSecurityContext() {},
      clearEndUserSecurityContext() {},
    };
    return stub;
  }

  function createInvalidStubConnection() {
    assert(connectionProto);
    const stub = Object.create(connectionProto);
    stub._impl = null;
    return stub;
  }

  function makeSecurityContext(options) {
    return new oracledb.EndUserSecurityContext(options);
  }

  function decodeContextPayload(context) {
    const encoded = Buffer.isBuffer(context)
      ? context
      : context._getDeobfuscatedFullPayload();
    if (!encoded) {
      return null;
    }
    assert(Buffer.isBuffer(encoded));
    try {
      const decoded = connection.decodeOSON(encoded);
      if (!decoded) {
        return decoded;
      }
      if (Array.isArray(decoded.data_roles)) {
        Object.freeze(decoded.data_roles);
      }
      if (Array.isArray(decoded.attributes)) {
        for (const attribute of decoded.attributes) {
          Object.freeze(attribute);
        }
        Object.freeze(decoded.attributes);
      }
      return Object.freeze(decoded);
    } finally {
      encoded.fill(0);
    }
  }

  function payloadForWire(context) {
    const decoded = decodeContextPayload(context);
    if (!decoded) {
      return null;
    }
    const clone = JSON.parse(JSON.stringify(decoded));
    if (Array.isArray(clone.data_roles)) {
      Object.freeze(clone.data_roles);
    }
    if (Array.isArray(clone.attributes)) {
      for (const attribute of clone.attributes) {
        Object.freeze(attribute);
      }
      Object.freeze(clone.attributes);
    }
    return Object.freeze(clone);
  }

  function captureArgs(args) {
    return args.map((arg) => Buffer.isBuffer(arg) ? Buffer.from(arg) : arg);
  }

  function wrapImplMethod(impl, methodName, wrapper, restorations) {
    const originalDescriptor = Object.getOwnPropertyDescriptor(
      impl,
      methodName,
    );
    Object.defineProperty(impl, methodName, {
      configurable: true,
      writable: true,
      value: wrapper,
    });
    restorations.push(() => {
      if (originalDescriptor) {
        Object.defineProperty(impl, methodName, originalDescriptor);
      } else {
        delete impl[methodName];
      }
    });
  }

  function createSecurityContextPiggybackWriter(securityContext,
    supportsEndUserSecurityContextHash = true, connectionImpl) {
    const impl = connectionImpl ?? {
      pipelineMode: 0,
      securityContext,
      _sendFullSecurityContext: true,
      _protocol: {
        caps: {
          supportsEndUserSecurityContextHash,
        },
      },
    };
    const message = new Message(impl);
    // The test captures only the KVAL pairs; header encoding is tested by the
    // common message suite.
    message.writePiggybackHeader = () => {};
    const writePiggyback = (pairs) => {
      const buf = {
        writeUB4() {},
        writeUInt8() {},
        writeStrKeywordValuePair(key, valueBytes, flags, text) {
          pairs.push({
            key,
            valueBytes: valueBytes && Buffer.from(valueBytes),
            flags,
            text,
          });
        },
      };
      message._writeEndUserSecurityContextPiggyback(buf);
    };
    writePiggyback.confirm = () => message._confirmEndUserSecurityContext();
    writePiggyback.impl = impl;
    return writePiggyback;
  }

  let driverSupportsSecurityContextCache = null;
  function driverSupportsSecurityContext() {
    if (driverSupportsSecurityContextCache !== null) {
      return driverSupportsSecurityContextCache;
    }
    if (!connection || !connection._impl ||
        typeof connection.setEndUserSecurityContext !== "function") {
      driverSupportsSecurityContextCache = false;
      return driverSupportsSecurityContextCache;
    }
    const probeContext = new oracledb.EndUserSecurityContext({
      databaseAccessToken: "probe-db-token",
      endUserToken: "probe-user-token",
    });
    try {
      connection.setEndUserSecurityContext(probeContext);
      connection.clearEndUserSecurityContext();
      driverSupportsSecurityContextCache = true;
    } catch {
      driverSupportsSecurityContextCache = false;
    }
    return driverSupportsSecurityContextCache;
  }

  describe("327.1 setEndUserSecurityContext()", () => {
    it("327.1.1 Security context from EndUserSecurityContext instance", () => {
      const stub = createStubConnection();
      let captured;
      stub._impl.setEndUserSecurityContext = (...args) => {
        captured = captureArgs(args);
      };

      const context = {
        databaseAccessToken: "db-token-plain",
        endUserToken: "user-token-plain",
        dataRoles: ["role1", "role2"],
        attributes: {
          region: ["us", "uk"],
          department: "finance",
        },
      };

      const securityContext = makeSecurityContext(context);
      stub.setEndUserSecurityContext(securityContext);

      assert(captured);
      assert.strictEqual(captured.length, 1);
      const capturedContext = captured[0];
      const payload = payloadForWire(capturedContext);
      assert.deepStrictEqual(
        payload, payloadForWire(securityContext),
      );

      assert.deepStrictEqual(payload, {
        ver: "1.0",
        database_access_token: "db-token-plain",
        end_user_token: "user-token-plain",
        data_roles: ["role1", "role2"],
        attributes: [
          { name: "region", values: ["us", "uk"] },
          { name: "department", values: "finance" },
        ],
      });
    });

    it("327.1.2 Case and embedded quotes in endUserName", () => {
      const stub = createStubConnection();
      let captured;
      stub._impl.setEndUserSecurityContext = (...args) => {
        captured = captureArgs(args);
      };

      const quotedName = 'User "CaseSensitive" Name';
      const context = {
        databaseAccessToken: "db-token-quotes",
        endUserName: quotedName,
        key: "quotes-key",
      };

      const securityContext = makeSecurityContext(context);
      stub.setEndUserSecurityContext(securityContext);

      assert(captured);
      const [capturedContext] = captured;
      const payload = payloadForWire(capturedContext);
      assert.strictEqual(payload.end_user_name, quotedName);
      assert.notStrictEqual(payload.end_user_name, quotedName.toLowerCase());
    });

    it("327.1.3 Encoded security context larger than 252 bytes", () => {
      const stub = createStubConnection();
      const largeValue = "x".repeat(260);
      const context = {
        databaseAccessToken: "db-token-large",
        endUserToken: "user-token-large",
        attributes: {
          region: largeValue,
        },
      };

      let captured;
      stub._impl.setEndUserSecurityContext = (...args) => {
        captured = captureArgs(args);
      };

      stub.setEndUserSecurityContext(makeSecurityContext(context));

      assert(captured);
      assert.strictEqual(captured.length, 1);
      const [capturedContext] = captured;
      assert(Buffer.isBuffer(capturedContext) ||
        capturedContext instanceof oracledb.EndUserSecurityContext);
      const encoded = Buffer.isBuffer(capturedContext)
        ? Buffer.from(capturedContext)
        : capturedContext._getDeobfuscatedFullPayload();
      assert(Buffer.isBuffer(encoded));
      assert(encoded.length > 252);
      encoded.fill(0);
      const decoded = payloadForWire(capturedContext);
      const expected = payloadForWire(makeSecurityContext(context));
      assert.deepStrictEqual(decoded, expected);
    });

    it("327.1.4 EndUserSecurityContext instance input", () => {
      const stub = createStubConnection();
      let captured;
      stub._impl.setEndUserSecurityContext = (...args) => {
        captured = captureArgs(args);
      };

      const securityContext = new oracledb.EndUserSecurityContext({
        databaseAccessToken: "db-token-instance",
        endUserToken: "user-token-instance",
      });

      stub.setEndUserSecurityContext(securityContext);

      assert(captured);
      const [capturedContext] = captured;
      const payload = payloadForWire(capturedContext);
      assert.deepStrictEqual(payload, payloadForWire(securityContext));
      assert.deepStrictEqual(payload, {
        ver: "1.0",
        database_access_token: "db-token-instance",
        end_user_token: "user-token-instance",
      });
    });

    it("327.1.5 Missing parameter", () => {
      assert.throws(() => connection.setEndUserSecurityContext(), /NJS-009:/);
    });

    it("327.1.6 Application-direct context is valid", () => {
      const securityContext = makeSecurityContext({
        databaseAccessToken: "db-token-direct-application",
      });
      assert.deepStrictEqual(payloadForWire(securityContext), {
        ver: "1.0",
        database_access_token: "db-token-direct-application",
      });
    });

    it("327.1.7 Explicit null security context is rejected", () => {
      assert.throws(() => connection.setEndUserSecurityContext(null), /NJS-005:/);
    });

    it("327.1.8 Encoded security context exceeding the supported size", () => {
      assert.throws(
        () => makeSecurityContext({
          databaseAccessToken: "db-token-oversized",
          endUserToken: "user-token-oversized",
          attributes: {
            massive: "x".repeat(70000),
          },
        }),
        /NJS-189: Specified .* exceeds the maximum supported size \d+/,
      );
    });

    itThin("327.1.9 Non-TCPS protocol with security context", () => {
      const stub = createStubConnection({ protocol: "TCP" });

      assert.throws(
        () =>
          stub.setEndUserSecurityContext(makeSecurityContext({
            databaseAccessToken: "db-token-tcp",
            endUserToken: "user-token-tcp",
          })),
        /NJS-190:/,
      );
    });

    it("327.1.10 Context with endUserName and dataRoles but without key", () => {
      const context = {
        databaseAccessToken: "db-token-name-only",
        endUserName: "name-only-user",
        dataRoles: ["role-one", "role-two"],
      };

      const payload = payloadForWire(makeSecurityContext(context));
      assert.deepStrictEqual(payload, {
        ver: "1.0",
        database_access_token: "db-token-name-only",
        end_user_name: "name-only-user",
        data_roles: ["role-one", "role-two"],
      });
      assert.strictEqual(
        Object.hasOwn(payload, "end_user_contextid"),
        false,
      );
    });

    it("327.1.11 Context with only endUserToken", () => {
      const context = {
        databaseAccessToken: "db-token-token-only",
        endUserToken: "user-token-only",
      };

      const stub = createStubConnection();
      let captured;
      stub._impl.setEndUserSecurityContext = (...args) => {
        captured = captureArgs(args);
      };

      stub.setEndUserSecurityContext(makeSecurityContext(context));

      assert(captured);
      const [capturedContext] = captured;
      const payload = payloadForWire(capturedContext);
      assert.deepStrictEqual(payload, {
        ver: "1.0",
        database_access_token: "db-token-token-only",
        end_user_token: "user-token-only",
      });
      assert.strictEqual(
        Object.hasOwn(payload, "end_user_name"),
        false,
      );
      assert.strictEqual(
        Object.hasOwn(payload, "end_user_contextid"),
        false,
      );
    });

    it("327.1.12 Context with endUserName and key but without endUserToken", () => {
      const context = {
        databaseAccessToken: "db-token-name-key",
        endUserName: "named-user",
        key: "named-key",
      };

      const stub = createStubConnection();
      let captured;
      stub._impl.setEndUserSecurityContext = (...args) => {
        captured = captureArgs(args);
      };

      stub.setEndUserSecurityContext(makeSecurityContext(context));

      assert(captured);
      assert.strictEqual(captured.length, 1);
      const capturedContext = captured[0];
      assert(Buffer.isBuffer(capturedContext) ||
        capturedContext instanceof oracledb.EndUserSecurityContext);
      const decoded = decodeContextPayload(capturedContext);
      assert.deepStrictEqual(decoded, {
        ver: "1.0",
        database_access_token: "db-token-name-key",
        end_user_name: "named-user",
        end_user_contextid: "named-key",
      });
      assert.strictEqual(
        Object.hasOwn(decoded, "end_user_token"),
        false,
      );
    });

    it("327.1.13 Extra parameters to setEndUserSecurityContext", () => {
      assert.throws(
        () =>
          connection.setEndUserSecurityContext(
            {
              databaseAccessToken: "db-token-extra-arg",
              endUserToken: "user-token-extra-arg",
            },
            "extra",
          ),
        /NJS-009:/,
      );
    });

    it("327.1.14 Non-object parameter values", () => {
      assert.throws(
        () => connection.setEndUserSecurityContext("not-an-object"),
        /NJS-005:/,
      );

      assert.throws(
        () => connection.setEndUserSecurityContext([]),
        /NJS-005:/,
      );
    });

    it("327.1.15 Invalid connection for setEndUserSecurityContext", () => {
      const stub = createInvalidStubConnection();

      assert.throws(
        () =>
          stub.setEndUserSecurityContext(makeSecurityContext({
            databaseAccessToken: "db-token-invalid-conn",
            endUserToken: "user-token-invalid-conn",
          })),
        /NJS-003:/,
      );
    });

    it("327.1.16 Extra parameters to setEndUserSecurityContext", () => {
      assert.throws(
        () =>
          connection.setEndUserSecurityContext(
            makeSecurityContext({
              databaseAccessToken: "db-token-extra-arg",
              endUserToken: "user-token-extra-arg",
            }),
            "extra",
          ),
        /NJS-009:/,
      );
    });

    itThick("327.1.17 Thick mode sends and clears the encoded context", () => {
      const stub = createStubConnection();
      Object.defineProperty(stub, "thin", {
        configurable: true,
        get: () => false,
      });
      Object.defineProperty(stub, "protocol", {
        configurable: true,
        get: () => {
          throw new Error("Thick mode must not read the protocol property");
        },
      });
      let payloadBuffer;
      let encodedPayload;
      stub._impl.setEndUserSecurityContext = (payload) => {
        payloadBuffer = payload;
        encodedPayload = Buffer.from(payload);
      };

      const context = makeSecurityContext({
        databaseAccessToken: "db-token-thick",
        endUserToken: "user-token-thick",
      });
      stub.setEndUserSecurityContext(context);

      assert.deepStrictEqual(
        stub.decodeOSON(encodedPayload),
        payloadForWire(context),
      );
      assert(payloadBuffer.every((byte) => byte === 0));
      encodedPayload.fill(0);
    });

    itThick("327.1.18 Thick mode clears the encoded context when the native setter fails", () => {
      const stub = createStubConnection();
      Object.defineProperty(stub, "thin", {
        configurable: true,
        get: () => false,
      });
      Object.defineProperty(stub, "protocol", {
        configurable: true,
        get: () => {
          throw new Error("Thick mode must not read the protocol property");
        },
      });
      const nativeError = new Error("DPI-1010: not connected");
      let payloadBuffer;
      let encodedPayload;
      stub._impl.setEndUserSecurityContext = (payload) => {
        payloadBuffer = payload;
        encodedPayload = Buffer.from(payload);
        throw nativeError;
      };

      const context = makeSecurityContext({
        databaseAccessToken: "db-token-thick-error",
        endUserToken: "user-token-thick-error",
      });

      assert.throws(
        () => stub.setEndUserSecurityContext(context),
        (error) => error === nativeError,
      );
      assert.deepStrictEqual(
        connection.decodeOSON(encodedPayload),
        payloadForWire(context),
      );
      assert(Buffer.isBuffer(payloadBuffer));
      assert(payloadBuffer.every((byte) => byte === 0));
    });

    it("327.1.19 Passing undefined is not allowed", () => {
      const stub = createStubConnection();
      const callArgs = [];
      stub._impl.setEndUserSecurityContext = (...args) => {
        callArgs.push(captureArgs(args));
      };
      stub._impl.clearEndUserSecurityContext = (...args) => {
        callArgs.push(captureArgs(args));
      };

      const securityContext = makeSecurityContext({
        databaseAccessToken: "db-token-undefined",
        endUserToken: "user-token-undefined",
      });

      stub.setEndUserSecurityContext(securityContext);
      assert.throws(
        () => stub.setEndUserSecurityContext(undefined),
        /NJS-005:/,
      );

      assert.strictEqual(callArgs.length, 1);
      assert.strictEqual(callArgs[0].length, 1);
      assert.deepStrictEqual(
        payloadForWire(callArgs[0][0]), payloadForWire(securityContext),
      );
    });

    itThin("327.1.20 Replacing thin security context keeps a direct reference", () => {
      const impl = Object.create(Object.getPrototypeOf(connection._impl));
      impl._protocol = {
        caps: {
          supportsEndUserSecurityContext: true,
        },
      };

      const firstSecurityContext = makeSecurityContext({
        databaseAccessToken: "db-token-replace-one",
        endUserToken: "user-token-replace-one",
      });
      const secondSecurityContext = makeSecurityContext({
        databaseAccessToken: "db-token-replace-two",
        endUserToken: "user-token-replace-two",
      });

      impl.setEndUserSecurityContext(firstSecurityContext);
      const firstPayload = payloadForWire(firstSecurityContext);
      impl.setEndUserSecurityContext(secondSecurityContext);

      assert.strictEqual(impl.securityContext, secondSecurityContext);
      assert.deepStrictEqual(payloadForWire(firstSecurityContext), firstPayload);
      assert(Buffer.isBuffer(
        secondSecurityContext._getDeobfuscatedFullPayload()));
      assert.deepStrictEqual(
        payloadForWire(impl.securityContext),
        payloadForWire(secondSecurityContext),
      );
    });

    itThin("327.1.21 Hash piggybacks reuse token contexts and send changed attributes", () => {
      const securityContext = makeSecurityContext({
        databaseAccessToken: "db-token-hash",
        endUserToken: "user-token-hash",
        dataRoles: ["role-b", "role-a"],
        attributes: { region: "us" },
      });
      const expectedHash = crypto.createHash("sha256").update(
        "user-token-hashdb-token-hash6:role-a6:role-b",
        "utf8",
      ).digest("base64");
      assert.strictEqual(securityContext._getDeobfuscatedHash(), expectedHash);

      const writePiggyback = createSecurityContextPiggybackWriter(securityContext);
      const firstPairs = [];
      writePiggyback(firstPairs);
      assert.deepStrictEqual(firstPairs.map((pair) => pair.key), [
        "ORCL_XS_AUTHZ_CONTEXT",
        "ORCL_XS_AUTH_HASH",
      ]);
      assert.deepStrictEqual(
        connection.decodeOSON(firstPairs[0].valueBytes),
        payloadForWire(securityContext),
      );
      assert.strictEqual(firstPairs[1].valueBytes, null);
      assert.strictEqual(firstPairs[1].text, expectedHash);
      // A second write before a successful response must still be complete.
      // This mirrors a protocol retry after an uncertain first write.
      assert.strictEqual(writePiggyback.impl._sendFullSecurityContext, true);

      const retryPairs = [];
      writePiggyback(retryPairs);
      assert.deepStrictEqual(retryPairs.map((pair) => pair.key), [
        "ORCL_XS_AUTHZ_CONTEXT",
        "ORCL_XS_AUTH_HASH",
      ]);
      assert.deepStrictEqual(
        connection.decodeOSON(retryPairs[0].valueBytes),
        payloadForWire(securityContext),
      );
      writePiggyback.confirm();
      assert.strictEqual(writePiggyback.impl._sendFullSecurityContext, false);

      const secondPairs = [];
      writePiggyback(secondPairs);
      assert.deepStrictEqual(secondPairs.map((pair) => pair.key), [
        "ORCL_XS_AUTHZ_CONTEXT",
        "ORCL_XS_AUTH_HASH",
      ]);
      assert.deepStrictEqual(connection.decodeOSON(secondPairs[0].valueBytes), {
        attributes: [{ name: "region", values: "us" }],
      });
      assert.strictEqual(secondPairs[1].valueBytes, null);
      assert.strictEqual(secondPairs[1].text, expectedHash);

      firstPairs[0].valueBytes.fill(0);
      retryPairs[0].valueBytes.fill(0);
      secondPairs[0].valueBytes.fill(0);
    });

    itThin("327.1.22 Keeps the full payload after an execute write fails before a response", async () => {
      const securityContext = makeSecurityContext({
        databaseAccessToken: "db-token-write-failure",
        endUserToken: "user-token-write-failure",
        attributes: { region: "us" },
      });
      const connectionImpl = {
        pipelineMode: 0,
        securityContext,
        _sendFullSecurityContext: true,
      };
      const protocol = Object.create(Protocol.prototype);
      protocol.callTimeout = 0;
      // Do not run transport recovery in this isolated test. The first
      // failure models a message that was encoded but did not reach a server
      // response; a later execute-message is then allowed to complete.
      protocol.connInProgress = true;
      protocol.caps = { supportsEndUserSecurityContextHash: true };
      connectionImpl._protocol = protocol;

      const createExecuteMessage = () => {
        const message = new Message(connectionImpl);
        message.writePiggybackHeader = () => {};
        return message;
      };
      const encodePiggyback = (message, pairs) => {
        message._writeEndUserSecurityContextPiggyback({
          writeUB4() {},
          writeUInt8() {},
          writeStrKeywordValuePair(key, valueBytes, flags, text) {
            pairs.push({
              key,
              valueBytes: valueBytes && Buffer.from(valueBytes),
              flags,
              text,
            });
          },
        });
      };

      const firstMessage = createExecuteMessage();
      const firstPairs = [];
      const writeFailure = new Error("simulated transport write failure");
      protocol._encodeMessage = (message) => {
        encodePiggyback(message, firstPairs);
        throw writeFailure;
      };
      await assert.rejects(protocol._processMessage(firstMessage),
        (error) => error === writeFailure);
      assert.deepStrictEqual(firstPairs.map((pair) => pair.key), [
        "ORCL_XS_AUTHZ_CONTEXT",
        "ORCL_XS_AUTH_HASH",
      ]);
      assert.strictEqual(connectionImpl._sendFullSecurityContext, true);

      const successfulMessage = createExecuteMessage();
      const successfulPairs = [];
      protocol._encodeMessage = (message) => {
        encodePiggyback(message, successfulPairs);
      };
      protocol._decodeMessage = () => {};
      protocol._processCallStatus = () => {};
      await protocol._processMessage(successfulMessage);
      assert.deepStrictEqual(successfulPairs.map((pair) => pair.key), [
        "ORCL_XS_AUTHZ_CONTEXT",
        "ORCL_XS_AUTH_HASH",
      ]);
      // _processMessage() confirms only after _decodeMessage(), which models
      // the successful server response to this later execute.
      assert.strictEqual(connectionImpl._sendFullSecurityContext, false);

      const laterMessage = createExecuteMessage();
      const laterPairs = [];
      encodePiggyback(laterMessage, laterPairs);
      assert.deepStrictEqual(laterPairs.map((pair) => pair.key), [
        "ORCL_XS_AUTHZ_CONTEXT",
        "ORCL_XS_AUTH_HASH",
      ]);
      assert.deepStrictEqual(connection.decodeOSON(laterPairs[0].valueBytes), {
        attributes: [{ name: "region", values: "us" }],
      });

      firstPairs[0].valueBytes.fill(0);
      successfulPairs[0].valueBytes.fill(0);
      laterPairs[0].valueBytes.fill(0);
    });

    itThin("327.1.23 Named contexts always use the full payload", () => {
      const securityContext = makeSecurityContext({
        databaseAccessToken: "db-token-named-hash",
        endUserName: "named-user",
        key: "named-key",
        attributes: { region: "us" },
      });
      assert.strictEqual(securityContext._getDeobfuscatedHash(), null);

      const writePiggyback = createSecurityContextPiggybackWriter(securityContext);
      const firstPairs = [];
      writePiggyback(firstPairs);
      const secondPairs = [];
      writePiggyback(secondPairs);
      assert.deepStrictEqual(firstPairs.map((pair) => pair.key), [
        "ORCL_XS_AUTHZ_CONTEXT",
      ]);
      assert.deepStrictEqual(secondPairs.map((pair) => pair.key), [
        "ORCL_XS_AUTHZ_CONTEXT",
      ]);
      assert.deepStrictEqual(
        connection.decodeOSON(secondPairs[0].valueBytes),
        payloadForWire(securityContext),
      );

      firstPairs[0].valueBytes.fill(0);
      secondPairs[0].valueBytes.fill(0);
    });

    itThin("327.1.24 Hash piggybacks fall back to full payloads when unsupported", () => {
      const securityContext = makeSecurityContext({
        databaseAccessToken: "db-token-no-hash",
        endUserToken: "user-token-no-hash",
        attributes: { region: "us" },
      });
      const writePiggyback = createSecurityContextPiggybackWriter(
        securityContext,
        false,
      );
      const firstPairs = [];
      const secondPairs = [];
      writePiggyback(firstPairs);
      writePiggyback(secondPairs);
      assert.deepStrictEqual(firstPairs.map((pair) => pair.key), [
        "ORCL_XS_AUTHZ_CONTEXT",
      ]);
      assert.deepStrictEqual(secondPairs.map((pair) => pair.key), [
        "ORCL_XS_AUTHZ_CONTEXT",
      ]);
      assert.deepStrictEqual(
        connection.decodeOSON(secondPairs[0].valueBytes),
        payloadForWire(securityContext),
      );

      firstPairs[0].valueBytes.fill(0);
      secondPairs[0].valueBytes.fill(0);
    });

    itThin("327.1.25 Hashes data roles using Unicode code-point order", () => {
      const securityContext = makeSecurityContext({
        databaseAccessToken: "db-token-unicode-hash",
        dataRoles: ["😀", "\uE000"],
      });
      const expectedHash = crypto.createHash("sha256").update(
        "db-token-unicode-hash1:\uE0001:😀",
        "utf8",
      ).digest("base64");
      assert.strictEqual(securityContext._getDeobfuscatedHash(), expectedHash);
    });

    itThin("327.1.26 Preserves OSON role order but hashes roles as a set", () => {
      const firstSecurityContext = makeSecurityContext({
        databaseAccessToken: "db-token-role-order",
        endUserToken: "user-token-role-order",
        dataRoles: ["role-writer", "role-reader"],
      });
      const secondSecurityContext = makeSecurityContext({
        databaseAccessToken: "db-token-role-order",
        endUserToken: "user-token-role-order",
        dataRoles: ["role-reader", "role-writer"],
      });

      // OSON retains application order, while the hash canonicalizes roles.
      assert.deepStrictEqual(
        payloadForWire(firstSecurityContext).data_roles,
        ["role-writer", "role-reader"],
      );
      assert.deepStrictEqual(
        payloadForWire(secondSecurityContext).data_roles,
        ["role-reader", "role-writer"],
      );
      assert.strictEqual(
        firstSecurityContext._getDeobfuscatedHash(),
        secondSecurityContext._getDeobfuscatedHash(),
      );
    });

    itThin("327.1.27 A refreshed database token resends the full OSON payload", () => {
      const impl = Object.create(Object.getPrototypeOf(connection._impl));
      impl.pipelineMode = 0;
      impl._protocol = {
        caps: {
          supportsEndUserSecurityContext: true,
          supportsEndUserSecurityContextHash: true,
        },
      };
      const originalContext = makeSecurityContext({
        databaseAccessToken: "database-token-before-refresh",
        endUserToken: "end-user-token",
      });
      const refreshedContext = makeSecurityContext({
        databaseAccessToken: "database-token-after-refresh",
        endUserToken: "end-user-token",
      });

      impl.setEndUserSecurityContext(originalContext);
      const writePiggyback = createSecurityContextPiggybackWriter(
        originalContext,
        true,
        impl,
      );
      const initialPairs = [];
      writePiggyback(initialPairs);
      writePiggyback.confirm();
      assert.strictEqual(impl._sendFullSecurityContext, false);

      // Operation resolution installs a new EUSC when its token provider
      // refreshes the database token. The Thin setter resets this marker.
      impl.setEndUserSecurityContext(refreshedContext);
      assert.strictEqual(impl._sendFullSecurityContext, true);
      const refreshedPairs = [];
      writePiggyback(refreshedPairs);
      assert.deepStrictEqual(refreshedPairs.map((pair) => pair.key), [
        "ORCL_XS_AUTHZ_CONTEXT",
        "ORCL_XS_AUTH_HASH",
      ]);
      assert.deepStrictEqual(
        connection.decodeOSON(refreshedPairs[0].valueBytes),
        payloadForWire(refreshedContext),
      );

      initialPairs[0].valueBytes.fill(0);
      refreshedPairs[0].valueBytes.fill(0);
    });
  });

  describe("327.2 clearEndUserSecurityContext()", () => {
    it("327.2.1 Security context clearing on the driver implementation", () => {
      const context = {
        databaseAccessToken: "db-token-clear",
        endUserToken: "user-token-clear",
      };

      const callArgs = [];
      const stub = createStubConnection();
      stub._impl.setEndUserSecurityContext = (...args) => {
        callArgs.push(captureArgs(args));
      };
      stub._impl.clearEndUserSecurityContext = (...args) => {
        callArgs.push(captureArgs(args));
      };

      const securityContext = makeSecurityContext(context);
      stub.setEndUserSecurityContext(securityContext);
      stub.clearEndUserSecurityContext();

      assert.strictEqual(callArgs.length, 2);
      assert.strictEqual(callArgs[0].length, 1);
      assert.deepStrictEqual(
        payloadForWire(callArgs[0][0]), payloadForWire(securityContext),
      );
      assert.strictEqual(callArgs[1].length, 0);
    });

    it("327.2.2 New security context after clearing", () => {
      const stub = createStubConnection();
      const callArgs = [];

      stub._impl.setEndUserSecurityContext = (...args) => {
        callArgs.push(captureArgs(args));
      };
      stub._impl.clearEndUserSecurityContext = (...args) => {
        callArgs.push(captureArgs(args));
      };

      const firstContext = {
        databaseAccessToken: "db-token-one",
        endUserToken: "token-one",
      };

      const secondContext = {
        databaseAccessToken: "db-token-two",
        endUserName: "user-two",
        key: "key-two",
      };

      const firstSecurityContext = makeSecurityContext(firstContext);
      const secondSecurityContext = makeSecurityContext(secondContext);

      stub.setEndUserSecurityContext(firstSecurityContext);
      stub.clearEndUserSecurityContext();
      stub.setEndUserSecurityContext(secondSecurityContext);

      assert.strictEqual(callArgs.length, 3);
      assert.strictEqual(callArgs[0].length, 1);
      const firstContextArg = callArgs[0][0];
      assert.deepStrictEqual(
        payloadForWire(firstContextArg), payloadForWire(firstSecurityContext),
      );
      assert.strictEqual(callArgs[1].length, 0);
      assert.strictEqual(callArgs[2].length, 1);
      const secondContextArg = callArgs[2][0];
      assert.deepStrictEqual(
        payloadForWire(secondContextArg), payloadForWire(secondSecurityContext),
      );

      const secondPayload = payloadForWire(secondSecurityContext);
      assert.strictEqual(secondPayload.end_user_name, "user-two");
      assert.strictEqual(secondPayload.end_user_contextid, "key-two");
      assert.strictEqual(secondPayload.database_access_token, "db-token-two");
    });

    it("327.2.3 Extra parameters to clearEndUserSecurityContext", () => {
      assert.throws(
        () => connection.clearEndUserSecurityContext("extra"),
        /NJS-009:/,
      );
    });

    it("327.2.4 Invalid connection for clearEndUserSecurityContext", () => {
      const stub = createInvalidStubConnection();

      assert.throws(
        () => stub.clearEndUserSecurityContext(),
        /NJS-003:/,
      );
    });

    itThin("327.2.5 Clearing thin security context preserves caller-owned payload", () => {
      const impl = Object.create(Object.getPrototypeOf(connection._impl));
      impl._protocol = {
        caps: {
          supportsEndUserSecurityContext: true,
        },
      };

      const securityContext = makeSecurityContext({
        databaseAccessToken: "db-token-clear-preserve",
        endUserToken: "user-token-clear-preserve",
      });

      const originalPayload = payloadForWire(securityContext);

      impl.setEndUserSecurityContext(securityContext);
      impl.clearEndUserSecurityContext();

      assert.deepStrictEqual(payloadForWire(securityContext), originalPayload);
      assert.strictEqual(impl.securityContext, null);
    });

    it("327.2.6 Clearing without a previously set security context", () => {
      const stub = createStubConnection();
      const callArgs = [];
      stub._impl.clearEndUserSecurityContext = (...args) => {
        callArgs.push(captureArgs(args));
      };

      stub.clearEndUserSecurityContext();

      assert.strictEqual(callArgs.length, 1);
      assert.strictEqual(callArgs[0].length, 0);
    });
  });

  describe("327.3 EndUserSecurityContext attributes normalization", () => {
    it("327.3.1 Scalar and array attribute values", () => {
      const securityContext = new oracledb.EndUserSecurityContext({
        databaseAccessToken: "db-token-attrs",
        endUserToken: "user-token-attrs",
        attributes: {
          region: "us",
          departments: ["finance", "hr"],
        },
      });

      const payload = decodeContextPayload(securityContext);
      assert.deepStrictEqual(payload.attributes, [
        { name: "region", values: "us" },
        { name: "departments", values: ["finance", "hr"] },
      ]);
    });

    it("327.3.2 Null and undefined attribute values", () => {
      const securityContext = new oracledb.EndUserSecurityContext({
        databaseAccessToken: "db-token-attrs-filter",
        endUserName: "user-attrs-filter",
        key: "attrs-key",
        attributes: {
          keep: "value",
          dropNull: null,
          dropUndefined: undefined,
        },
      });

      const payload = decodeContextPayload(securityContext);
      assert.deepStrictEqual(payload.attributes, [
        { name: "keep", values: "value" },
        { name: "dropNull", values: null },
        { name: "dropUndefined", values: null },
      ]);
    });

    it("327.3.3 Non-object attribute containers", () => {
      assert.throws(
        () =>
          new oracledb.EndUserSecurityContext({
            databaseAccessToken: "db-token-invalid-attrs",
            endUserToken: "user-invalid-attrs",
            attributes: ["not-an-object"],
          }),
        /NJS-005:/,
      );
    });

    it("327.3.4 Data role entries and array copy", () => {
      const roles = ["role-one", "role-two"];
      const securityContext = new oracledb.EndUserSecurityContext({
        databaseAccessToken: "db-token-roles",
        endUserToken: "user-token-roles",
        dataRoles: roles,
      });

      const payload = decodeContextPayload(securityContext);
      assert.deepStrictEqual(payload.data_roles, ["role-one", "role-two"]);
      assert.notStrictEqual(payload.data_roles, roles);
    });

    it("327.3.5 Source dataRoles mutation after constructor", () => {
      const roles = ["role-one"];
      const securityContext = new oracledb.EndUserSecurityContext({
        databaseAccessToken: "db-token-role-mutation",
        endUserToken: "user-token-role-mutation",
        dataRoles: roles,
      });

      roles.push("role-two");

      assert.deepStrictEqual(
        decodeContextPayload(securityContext).data_roles,
        ["role-one"],
      );
    });
  });

  describe("327.4 pooled connections", () => {
    let pool;
    let connectionsToClose;
    let implRestorations;

    before(async function() {
      if (!driverSupportsSecurityContext()) {
        this.skip();
        return;
      }
      pool = await oracledb.createPool({
        ...dbConfig,
        poolMin: 0,
        poolMax: 1,
        poolIncrement: 1,
      });
    });

    beforeEach(() => {
      connectionsToClose = [];
      implRestorations = [];
    });

    afterEach(async () => {
      while (connectionsToClose.length > 0) {
        const conn = connectionsToClose.pop();
        await conn.close();
      }

      while (implRestorations.length > 0) {
        const restore = implRestorations.pop();
        restore();
      }
    });

    after(async () => {
      if (pool) {
        await pool.close(0);
        pool = null;
      }
    });

    it("327.4.1 Set and clear on pooled connections", async () => {
      const context = {
        databaseAccessToken: "db-token-pool",
        endUserToken: "user-token-pool",
        attributes: {
          region: "emea",
        },
      };

      const callArgs = [];
      const pooledConn = await pool.getConnection();
      connectionsToClose.push(pooledConn);
      assert(pooledConn);

      const impl = pooledConn._impl;
      assert(impl);

      const originalSet = impl.setEndUserSecurityContext
        ? impl.setEndUserSecurityContext.bind(impl)
        : undefined;
      const originalClear = impl.clearEndUserSecurityContext
        ? impl.clearEndUserSecurityContext.bind(impl)
        : undefined;
      wrapImplMethod(impl, "setEndUserSecurityContext", (...args) => {
        callArgs.push(captureArgs(args));
        return originalSet ? originalSet(...args) : undefined;
      }, implRestorations);
      wrapImplMethod(impl, "clearEndUserSecurityContext", (...args) => {
        callArgs.push(captureArgs(args));
        return originalClear ? originalClear(...args) : undefined;
      }, implRestorations);

      pooledConn.setEndUserSecurityContext(makeSecurityContext(context));
      assert(callArgs.length >= 1);
      assert.strictEqual(callArgs[0].length, 1);
      const pooledContextArg = callArgs[0][0];
      assert(Buffer.isBuffer(pooledContextArg) ||
        pooledContextArg instanceof oracledb.EndUserSecurityContext);

      const decoded = decodeContextPayload(pooledContextArg);
      const expected = decodeContextPayload(makeSecurityContext(context));
      assert.deepStrictEqual(decoded, expected);

      pooledConn.clearEndUserSecurityContext();
      const clearCall = callArgs.find((args) => args.length === 0);
      assert(clearCall);
    });

    it("327.4.2 Pooled connection close and reuse with security context", async () => {
      const firstContext = {
        databaseAccessToken: "db-token-first",
        endUserToken: "user-token-first",
      };

      const firstSetCalls = [];
      const firstClearCalls = [];
      const firstConn = await pool.getConnection();
      connectionsToClose.push(firstConn);
      const firstImpl = firstConn._impl;
      assert(firstImpl);

      const firstOriginalSet = firstImpl.setEndUserSecurityContext
        ? firstImpl.setEndUserSecurityContext.bind(firstImpl)
        : undefined;
      const firstOriginalClear = firstImpl.clearEndUserSecurityContext
        ? firstImpl.clearEndUserSecurityContext.bind(firstImpl)
        : undefined;

      wrapImplMethod(firstImpl, "setEndUserSecurityContext", (...args) => {
        firstSetCalls.push(captureArgs(args));
        return firstOriginalSet ? firstOriginalSet(...args) : undefined;
      }, implRestorations);
      wrapImplMethod(firstImpl, "clearEndUserSecurityContext", (...args) => {
        firstClearCalls.push(captureArgs(args));
        return firstOriginalClear ? firstOriginalClear(...args) : undefined;
      }, implRestorations);

      firstConn.setEndUserSecurityContext(makeSecurityContext(firstContext));
      assert(firstSetCalls.length >= 1);
      const firstCapturedContext = firstSetCalls[0][0];
      assert(Buffer.isBuffer(firstCapturedContext) ||
        firstCapturedContext instanceof oracledb.EndUserSecurityContext);
      assert.deepStrictEqual(
        payloadForWire(firstCapturedContext),
        payloadForWire(makeSecurityContext(firstContext)),
      );

      await firstConn.close();
      connectionsToClose.pop();

      if (oracledb.thin && firstClearCalls.length > 0) {
        assert.strictEqual(firstClearCalls[0].length, 0);
      }

      const secondContext = {
        databaseAccessToken: "db-token-second",
        endUserToken: "user-token-second",
      };

      const reusedSetCalls = [];
      const reusedClearCalls = [];
      const reusedConn = await pool.getConnection();
      connectionsToClose.push(reusedConn);
      const reusedImpl = reusedConn._impl;
      assert(reusedImpl);

      const reusedOriginalSet = reusedImpl.setEndUserSecurityContext
        ? reusedImpl.setEndUserSecurityContext.bind(reusedImpl)
        : undefined;
      const reusedOriginalClear = reusedImpl.clearEndUserSecurityContext
        ? reusedImpl.clearEndUserSecurityContext.bind(reusedImpl)
        : undefined;

      wrapImplMethod(reusedImpl, "setEndUserSecurityContext", (...args) => {
        reusedSetCalls.push(captureArgs(args));
        return reusedOriginalSet ? reusedOriginalSet(...args) : undefined;
      }, implRestorations);
      wrapImplMethod(reusedImpl, "clearEndUserSecurityContext", (...args) => {
        reusedClearCalls.push(captureArgs(args));
        return reusedOriginalClear ? reusedOriginalClear(...args) : undefined;
      }, implRestorations);

      reusedConn.setEndUserSecurityContext(makeSecurityContext(secondContext));
      assert(reusedSetCalls.length >= 1);
      const reusedCapturedContext = reusedSetCalls[0][0];
      assert(Buffer.isBuffer(reusedCapturedContext) ||
        reusedCapturedContext instanceof oracledb.EndUserSecurityContext);
      assert.deepStrictEqual(
        payloadForWire(reusedCapturedContext),
        payloadForWire(makeSecurityContext(secondContext)),
      );

      await reusedConn.close();
      connectionsToClose.pop();

      if (oracledb.thin) {
        assert(reusedClearCalls.length >= 1);
        assert.strictEqual(reusedClearCalls[0].length, 0);
      }
    });
  });

  describe("327.5 EndUserSecurityContext constructor", () => {
    it("327.5.1 Non-object constructor input", () => {
      assert.throws(
        () => new oracledb.EndUserSecurityContext("not-an-object"),
        /NJS-005:/,
      );

      assert.throws(
        () => new oracledb.EndUserSecurityContext(["not-an-object"]),
        /NJS-005:/,
      );
    });

    it("327.5.2 Missing or empty databaseAccessToken", () => {
      assert.throws(
        () =>
          new oracledb.EndUserSecurityContext({
            endUserToken: "user-token-no-db-token",
          }),
        /NJS-005:/,
      );

      assert.throws(
        () =>
          new oracledb.EndUserSecurityContext({
            databaseAccessToken: "",
            endUserToken: "user-token-empty-db-token",
          }),
        /NJS-005:/,
      );
    });

    it("327.5.3 Non-string endUserToken values", () => {
      assert.throws(
        () =>
          new oracledb.EndUserSecurityContext({
            databaseAccessToken: "db-token-invalid-end-user-token",
            endUserToken: 42,
          }),
        /NJS-005:/,
      );
    });

    it("327.5.4 Non-string endUserName values", () => {
      assert.throws(
        () =>
          new oracledb.EndUserSecurityContext({
            databaseAccessToken: "db-token-invalid-end-user-name",
            endUserName: 42,
            key: "name-key",
          }),
        /NJS-005:/,
      );
    });

    it("327.5.5 Non-string key values", () => {
      assert.throws(
        () =>
          new oracledb.EndUserSecurityContext({
            databaseAccessToken: "db-token-invalid-key",
            endUserName: "named-user",
            key: 42,
          }),
        /NJS-005:/,
      );
    });

    it("327.5.6 endUserToken with endUserName is rejected", () => {
      assert.throws(
        () =>
          new oracledb.EndUserSecurityContext({
            databaseAccessToken: "db-token-mixed",
            endUserToken: "user-token-mixed",
            endUserName: "named-user",
            key: "named-key",
          }),
        /NJS-005:/,
      );
    });

    it("327.5.7 key with endUserToken is rejected", () => {
      assert.throws(
        () =>
          new oracledb.EndUserSecurityContext({
            databaseAccessToken: "db-token-token-key",
            endUserToken: "user-token-token-key",
            key: "contextid",
          }),
        /NJS-005:/,
      );
    });

    it("327.5.8 Non-array dataRoles", () => {
      assert.throws(
        () =>
          new oracledb.EndUserSecurityContext({
            databaseAccessToken: "db-token-invalid-roles",
            endUserToken: "user-token-invalid-roles",
            dataRoles: "role-one",
          }),
        /NJS-005:/,
      );
    });

    it("327.5.9 Invalid dataRoles entries are rejected", () => {
      const invalideRoles = [
        42,
        { role: "role-one"},
        null,
        undefined,
        "",
        "  \t\n",
      ];

      for (const invalidRole of invalideRoles) {
        assert.throws(
          () =>
            new oracledb.EndUserSecurityContext({
              databaseAccessToken: "db-token-invalid-role-entry",
              endUserToken: "user-token-invalid-role-entry",
              dataRoles: ["role-one", invalidRole],
            }),
          /NJS-005:/,
        );
      }
    });

    it("327.5.10 Optional fields omitted in payloadForWire", () => {
      const securityContext = new oracledb.EndUserSecurityContext({
        databaseAccessToken: "db-token-minimal",
        endUserToken: "user-token-minimal",
      });

      assert.deepStrictEqual(decodeContextPayload(securityContext), {
        ver: "1.0",
        database_access_token: "db-token-minimal",
        end_user_token: "user-token-minimal",
      });
    });

    it("327.5.11 Repeated payloadForWire calls", () => {
      const securityContext = new oracledb.EndUserSecurityContext({
        databaseAccessToken: "db-token-repeat-payload",
        endUserToken: "user-token-repeat-payload",
      });

      const firstPayload = decodeContextPayload(securityContext);
      const secondPayload = decodeContextPayload(securityContext);

      assert.notStrictEqual(firstPayload, secondPayload);
      assert.deepStrictEqual(secondPayload, {
        ver: "1.0",
        database_access_token: "db-token-repeat-payload",
        end_user_token: "user-token-repeat-payload",
      });
    });

    it("327.5.12 Non-string databaseAccessToken values", () => {
      assert.throws(
        () =>
          new oracledb.EndUserSecurityContext({
            databaseAccessToken: 42,
            endUserToken: "user-token-non-string-db-token",
          }),
        /NJS-005:/,
      );
    });

    it("327.5.13 Missing both endUserToken and endUserName is application direct", () => {
      const securityContext = new oracledb.EndUserSecurityContext({
        databaseAccessToken: "db-token-direct-application",
      });
      assert.deepStrictEqual(decodeContextPayload(securityContext), {
        ver: "1.0",
        database_access_token: "db-token-direct-application",
      });
      assert.ok(securityContext._getDeobfuscatedHash());
    });

    it("327.5.14 Empty endUserToken", () => {
      assert.throws(
        () =>
          new oracledb.EndUserSecurityContext({
            databaseAccessToken: "db-token-empty-end-user-token",
            endUserToken: "",
          }),
        /NJS-005:/,
      );
    });

    it("327.5.15 Whitespace-only token strings", () => {
      assert.throws(
        () =>
          new oracledb.EndUserSecurityContext({
            databaseAccessToken: "   \t\n",
            endUserToken: "user-token-valid",
          }),
        /NJS-005:/,
      );

      assert.throws(
        () =>
          new oracledb.EndUserSecurityContext({
            databaseAccessToken: "db-token-valid",
            endUserToken: "   \t\n",
          }),
        /NJS-005:/,
      );
    });

    it("327.5.16 Null-valued endUserToken is application direct", () => {
      const securityContext = new oracledb.EndUserSecurityContext({
        databaseAccessToken: "db-token-null-token",
        endUserToken: null,
      });
      assert.deepStrictEqual(decodeContextPayload(securityContext), {
        ver: "1.0",
        database_access_token: "db-token-null-token",
      });
    });

    it("327.5.17 Null-valued endUserName is rejected", () => {
      assert.throws(
        () =>
          new oracledb.EndUserSecurityContext({
            databaseAccessToken: "db-token-null-name",
            endUserName: null,
            key: "contextid",
          }),
        /NJS-005:/,
      );
    });

    it("327.5.18 Empty key is rejected", () => {
      assert.throws(
        () =>
          new oracledb.EndUserSecurityContext({
            databaseAccessToken: "db-token-empty-key",
            endUserName: "named-user",
            key: "",
          }),
        /NJS-005:/,
      );
    });

    it("327.5.19 Whitespace-only key is rejected", () => {
      assert.throws(
        () =>
          new oracledb.EndUserSecurityContext({
            databaseAccessToken: "db-token-whitespace-key",
            endUserName: "named-user",
            key: "   \t\n",
          }),
        /NJS-005:/,
      );
    });
  });

  describe("327.6 token-backed security contexts", () => {
    let pool;
    let midtierToken;
    let userToken1;
    let userToken2;
    let userToken3;
    let connectionsToClose;
    let implRestorations;

    function readTokenFromEnv(name) {
      return fs.readFileSync(process.env[name], "utf8").trim();
    }

    function getSessionXsUser(sessionContext) {
      if (sessionContext.SESSION_XS_USER &&
          sessionContext.SESSION_XS_USER !== "XS$NULL") {
        return sessionContext.SESSION_XS_USER;
      }
      if (sessionContext.CURRENT_XS_USER &&
          sessionContext.CURRENT_XS_USER !== "XS$NULL") {
        return sessionContext.CURRENT_XS_USER;
      }
      return null;
    }

    function assertSchemaUserContext(sessionContext) {
      const expectedUser = dbConfig.user.toUpperCase();
      assert.strictEqual(getSessionXsUser(sessionContext), null);
      assert.strictEqual(sessionContext.CURRENT_USER.toUpperCase(), expectedUser);
      assert.strictEqual(sessionContext.SESSION_USER.toUpperCase(), expectedUser);
    }

    async function getXsSessionContext(conn) {
      const result = await conn.execute(
        `SELECT XS_SYS_CONTEXT('XS$SESSION', 'SESSION_XS_USER') AS session_xs_user,
                  XS_SYS_CONTEXT('XS$SESSION', 'CURRENT_XS_USER') AS current_xs_user,
                  SYS_CONTEXT('USERENV', 'CURRENT_USER') AS current_user,
                  SYS_CONTEXT('USERENV', 'SESSION_USER') AS session_user
           FROM dual`,
        [],
        { outFormat: oracledb.OUT_FORMAT_OBJECT },
      );
      return result.rows[0];
    }

    before(async function() {
      if (!driverSupportsSecurityContext()) {
        this.skip();
        return;
      }
      midtierToken = "midtier-token-sample";
      userToken1 = "user-token-sample-1";
      userToken2 = "user-token-sample-2";
      userToken3 = "user-token-sample-3";

      pool = await oracledb.createPool({
        ...dbConfig,
        poolMin: 0,
        poolMax: 1,
        poolIncrement: 1,
      });
    });

    beforeEach(() => {
      connectionsToClose = [];
      implRestorations = [];
    });

    afterEach(async () => {
      while (connectionsToClose.length > 0) {
        const conn = connectionsToClose.pop();
        await conn.close();
      }

      while (implRestorations.length > 0) {
        const restore = implRestorations.pop();
        restore();
      }
    });

    after(async () => {
      if (pool) {
        await pool.close(0);
        pool = null;
      }
    });

    it("327.6.1 Configured tokens across pooled connection close and reuse", async () => {
      const firstSetCalls = [];
      const firstClearCalls = [];
      const firstConn = await pool.getConnection();
      connectionsToClose.push(firstConn);
      const firstImpl = firstConn._impl;
      const firstOriginalSet = firstImpl.setEndUserSecurityContext
        ? firstImpl.setEndUserSecurityContext.bind(firstImpl)
        : undefined;
      const firstOriginalClear = firstImpl.clearEndUserSecurityContext
        ? firstImpl.clearEndUserSecurityContext.bind(firstImpl)
        : undefined;

      wrapImplMethod(firstImpl, "setEndUserSecurityContext", (...args) => {
        firstSetCalls.push(captureArgs(args));
        return firstOriginalSet ? firstOriginalSet(...args) : undefined;
      }, implRestorations);
      wrapImplMethod(firstImpl, "clearEndUserSecurityContext", (...args) => {
        firstClearCalls.push(captureArgs(args));
        return firstOriginalClear ? firstOriginalClear(...args) : undefined;
      }, implRestorations);

      const firstSecurityContext = makeSecurityContext({
        databaseAccessToken: midtierToken,
        endUserToken: userToken1,
        attributes: {
          region: "emea",
        },
      });
      firstConn.setEndUserSecurityContext(firstSecurityContext);

      assert.strictEqual(firstSetCalls.length, 1);
      const firstCapturedContext = firstSetCalls[0][0];
      const firstDecoded = decodeContextPayload(firstCapturedContext);
      assert.deepStrictEqual(firstDecoded, payloadForWire(firstSecurityContext));

      await firstConn.close();
      connectionsToClose.pop();

      if (oracledb.thin) {
        assert(firstClearCalls.length >= 1);
        assert.strictEqual(firstClearCalls[0].length, 0);
      }

      const reusedSetCalls = [];
      const reusedClearCalls = [];
      const reusedConn = await pool.getConnection();
      connectionsToClose.push(reusedConn);
      const reusedImpl = reusedConn._impl;
      const reusedOriginalSet = reusedImpl.setEndUserSecurityContext
        ? reusedImpl.setEndUserSecurityContext.bind(reusedImpl)
        : undefined;
      const reusedOriginalClear = reusedImpl.clearEndUserSecurityContext
        ? reusedImpl.clearEndUserSecurityContext.bind(reusedImpl)
        : undefined;

      wrapImplMethod(reusedImpl, "setEndUserSecurityContext", (...args) => {
        reusedSetCalls.push(captureArgs(args));
        return reusedOriginalSet ? reusedOriginalSet(...args) : undefined;
      }, implRestorations);
      wrapImplMethod(reusedImpl, "clearEndUserSecurityContext", (...args) => {
        reusedClearCalls.push(captureArgs(args));
        return reusedOriginalClear ? reusedOriginalClear(...args) : undefined;
      }, implRestorations);

      reusedConn.setEndUserSecurityContext(makeSecurityContext({
        databaseAccessToken: midtierToken,
        endUserToken: userToken2,
        attributes: {
          region: "apac",
        },
      }));

      const reusedCapturedContext = reusedSetCalls[0][0];
      assert(Buffer.isBuffer(reusedCapturedContext) ||
        reusedCapturedContext instanceof oracledb.EndUserSecurityContext);
      const reusedDecoded = decodeContextPayload(reusedCapturedContext);
      assert.deepStrictEqual(reusedDecoded, payloadForWire(makeSecurityContext({
        databaseAccessToken: midtierToken,
        endUserToken: userToken2,
        attributes: {
          region: "apac",
        },
      })));
      assert.strictEqual(firstDecoded.end_user_token, userToken1);
      assert.strictEqual(reusedDecoded.end_user_token, userToken2);
      assert.deepStrictEqual(firstDecoded.attributes, [
        { name: "region", values: "emea" },
      ]);
      assert.deepStrictEqual(reusedDecoded.attributes, [
        { name: "region", values: "apac" },
      ]);
      assert.strictEqual(reusedClearCalls.length, 0);
    });

    it("327.6.2 Configured tokens, attributes, and dataRoles across pooled reuse", async () => {
      const firstConn = await pool.getConnection();
      connectionsToClose.push(firstConn);
      const firstImpl = firstConn._impl;
      const firstOriginalSet = firstImpl.setEndUserSecurityContext
        ? firstImpl.setEndUserSecurityContext.bind(firstImpl)
        : undefined;
      const firstSetCalls = [];

      wrapImplMethod(firstImpl, "setEndUserSecurityContext", (...args) => {
        firstSetCalls.push(captureArgs(args));
        return firstOriginalSet ? firstOriginalSet(...args) : undefined;
      }, implRestorations);

      const firstSecurityContext = makeSecurityContext({
        databaseAccessToken: midtierToken,
        endUserToken: userToken2,
        dataRoles: ["role-two"],
        attributes: {
          department: "finance",
        },
      });
      firstConn.setEndUserSecurityContext(firstSecurityContext);

      const firstCaptured = firstSetCalls[0][0];
      const firstDecoded = decodeContextPayload(firstCaptured);
      assert.deepStrictEqual(firstDecoded, payloadForWire(firstSecurityContext));

      await firstConn.close();
      connectionsToClose.pop();

      const secondConn = await pool.getConnection();
      connectionsToClose.push(secondConn);
      const secondImpl = secondConn._impl;
      const secondOriginalSet = secondImpl.setEndUserSecurityContext
        ? secondImpl.setEndUserSecurityContext.bind(secondImpl)
        : undefined;
      const secondSetCalls = [];

      wrapImplMethod(secondImpl, "setEndUserSecurityContext", (...args) => {
        secondSetCalls.push(captureArgs(args));
        return secondOriginalSet ? secondOriginalSet(...args) : undefined;
      }, implRestorations);

      const secondSecurityContext = makeSecurityContext({
        databaseAccessToken: midtierToken,
        endUserToken: userToken3,
        dataRoles: ["role-three"],
        attributes: {
          department: "support",
        },
      });
      secondConn.setEndUserSecurityContext(secondSecurityContext);

      const secondCaptured = secondSetCalls[0][0];
      const secondDecoded = decodeContextPayload(secondCaptured);
      assert.deepStrictEqual(secondDecoded, payloadForWire(secondSecurityContext));
      assert.deepStrictEqual(firstDecoded.data_roles, ["role-two"]);
      assert.deepStrictEqual(secondDecoded.data_roles, ["role-three"]);
      assert.deepStrictEqual(firstDecoded.attributes, [
        { name: "department", values: "finance" },
      ]);
      assert.deepStrictEqual(secondDecoded.attributes, [
        { name: "department", values: "support" },
      ]);
      assert.notDeepStrictEqual(firstDecoded, secondDecoded);
    });

    it("327.6.3 Token-backed context visible in the database session", async function() {
      if (!process.env.NODE_ORACLEDB_MIDTIER_TOKEN ||
            !process.env.NODE_ORACLEDB_USER_TOKEN) {
        this.skip();
      }
      const midtierToken = readTokenFromEnv("NODE_ORACLEDB_MIDTIER_TOKEN");
      const userToken1 = readTokenFromEnv("NODE_ORACLEDB_USER_TOKEN");

      const pooledConn = await pool.getConnection();
      connectionsToClose.push(pooledConn);

      pooledConn.setEndUserSecurityContext(makeSecurityContext({
        databaseAccessToken: midtierToken,
        endUserToken: userToken1,
      }));

      const sessionContext = await getXsSessionContext(pooledConn);
      assert(getSessionXsUser(sessionContext));
      assert.strictEqual(sessionContext.CURRENT_USER, "XS$NULL");
      assert.strictEqual(sessionContext.SESSION_USER, "XS$NULL");
    });

    it("327.6.4 Different user tokens in database session users", async function() {
      if (!process.env.NODE_ORACLEDB_MIDTIER_TOKEN ||
            !process.env.NODE_ORACLEDB_USER_TOKEN ||
            !process.env.NODE_ORACLEDB_USER_TOKEN2) {
        this.skip();
      }
      const midtierToken = readTokenFromEnv("NODE_ORACLEDB_MIDTIER_TOKEN");
      const userToken1 = readTokenFromEnv("NODE_ORACLEDB_USER_TOKEN");
      const userToken2 = readTokenFromEnv("NODE_ORACLEDB_USER_TOKEN2");

      const pooledConn = await pool.getConnection();
      connectionsToClose.push(pooledConn);

      pooledConn.setEndUserSecurityContext(makeSecurityContext({
        databaseAccessToken: midtierToken,
        endUserToken: userToken1,
      }));
      const firstSessionContext = await getXsSessionContext(pooledConn);

      pooledConn.clearEndUserSecurityContext();
      pooledConn.setEndUserSecurityContext(makeSecurityContext({
        databaseAccessToken: midtierToken,
        endUserToken: userToken2,
      }));
      const secondSessionContext = await getXsSessionContext(pooledConn);

      const firstSessionUser = getSessionXsUser(firstSessionContext);
      const secondSessionUser = getSessionXsUser(secondSessionContext);

      assert(firstSessionUser);
      assert(secondSessionUser);
      assert.notStrictEqual(firstSessionUser, secondSessionUser);
      assert.strictEqual(firstSessionContext.CURRENT_USER, "XS$NULL");
      assert.strictEqual(secondSessionContext.CURRENT_USER, "XS$NULL");
    });

    it("327.6.5 clearEndUserSecurityContext and schema user in the database session", async function() {
      if (!process.env.NODE_ORACLEDB_MIDTIER_TOKEN ||
            !process.env.NODE_ORACLEDB_USER_TOKEN) {
        this.skip();
      }
      const midtierToken = readTokenFromEnv("NODE_ORACLEDB_MIDTIER_TOKEN");
      const userToken = readTokenFromEnv("NODE_ORACLEDB_USER_TOKEN");

      const pooledConn = await pool.getConnection();
      connectionsToClose.push(pooledConn);

      const baseSessionContext = await getXsSessionContext(pooledConn);
      assertSchemaUserContext(baseSessionContext);

      pooledConn.setEndUserSecurityContext(makeSecurityContext({
        databaseAccessToken: midtierToken,
        endUserToken: userToken,
      }));

      const securedSessionContext = await getXsSessionContext(pooledConn);
      assert(getSessionXsUser(securedSessionContext));
      assert.strictEqual(securedSessionContext.CURRENT_USER, "XS$NULL");
      assert.strictEqual(securedSessionContext.SESSION_USER, "XS$NULL");

      pooledConn.clearEndUserSecurityContext();

      const clearedSessionContext = await getXsSessionContext(pooledConn);
      assertSchemaUserContext(clearedSessionContext);
    });

    it("327.6.6 Token switching and clearEndUserSecurityContext in live XS session", async function() {
      if (!process.env.NODE_ORACLEDB_MIDTIER_TOKEN ||
            !process.env.NODE_ORACLEDB_USER_TOKEN ||
            !process.env.NODE_ORACLEDB_USER_TOKEN2) {
        this.skip();
      }
      const midtierToken = readTokenFromEnv("NODE_ORACLEDB_MIDTIER_TOKEN");
      const userToken1 = readTokenFromEnv("NODE_ORACLEDB_USER_TOKEN");
      const userToken2 = readTokenFromEnv("NODE_ORACLEDB_USER_TOKEN2");

      const pooledConn = await pool.getConnection();
      connectionsToClose.push(pooledConn);

      pooledConn.setEndUserSecurityContext(makeSecurityContext({
        databaseAccessToken: midtierToken,
        endUserToken: userToken1,
      }));
      const firstSessionContext = await getXsSessionContext(pooledConn);

      pooledConn.setEndUserSecurityContext(makeSecurityContext({
        databaseAccessToken: midtierToken,
        endUserToken: userToken2,
      }));
      const secondSessionContext = await getXsSessionContext(pooledConn);

      const firstSessionUser = getSessionXsUser(firstSessionContext);
      const secondSessionUser = getSessionXsUser(secondSessionContext);

      assert(firstSessionUser);
      assert(secondSessionUser);
      assert.notStrictEqual(firstSessionUser, secondSessionUser);
      assert.strictEqual(secondSessionContext.CURRENT_USER, "XS$NULL");

      pooledConn.clearEndUserSecurityContext();

      const clearedSessionContext = await getXsSessionContext(pooledConn);
      assertSchemaUserContext(clearedSessionContext);

      pooledConn.setEndUserSecurityContext(makeSecurityContext({
        databaseAccessToken: midtierToken,
        endUserToken: userToken1,
      }));
      const restoredSessionContext = await getXsSessionContext(pooledConn);
      assert.strictEqual(
        getSessionXsUser(restoredSessionContext),
        firstSessionUser,
      );
    });

    it("327.6.7 Security context across pooled connection close and reacquire", async function() {
      if (!process.env.NODE_ORACLEDB_MIDTIER_TOKEN ||
            !process.env.NODE_ORACLEDB_USER_TOKEN) {
        this.skip();
      }
      const midtierToken = readTokenFromEnv("NODE_ORACLEDB_MIDTIER_TOKEN");
      const userToken = readTokenFromEnv("NODE_ORACLEDB_USER_TOKEN");

      const firstConn = await pool.getConnection();
      connectionsToClose.push(firstConn);

      firstConn.setEndUserSecurityContext(makeSecurityContext({
        databaseAccessToken: midtierToken,
        endUserToken: userToken,
      }));

      const securedSessionContext = await getXsSessionContext(firstConn);
      assert(getSessionXsUser(securedSessionContext));
      assert.strictEqual(securedSessionContext.CURRENT_USER, "XS$NULL");

      await firstConn.close();
      connectionsToClose.pop();

      const reusedConn = await pool.getConnection();
      connectionsToClose.push(reusedConn);

      const reusedSessionContext = await getXsSessionContext(reusedConn);
      assertSchemaUserContext(reusedSessionContext);
    });

    it("327.6.8 Multiple security contexts before the first round-trip", async function() {
      if (!process.env.NODE_ORACLEDB_MIDTIER_TOKEN ||
            !process.env.NODE_ORACLEDB_USER_TOKEN ||
            !process.env.NODE_ORACLEDB_USER_TOKEN2) {
        this.skip();
      }
      const midtierToken = readTokenFromEnv("NODE_ORACLEDB_MIDTIER_TOKEN");
      const userToken1 = readTokenFromEnv("NODE_ORACLEDB_USER_TOKEN");
      const userToken2 = readTokenFromEnv("NODE_ORACLEDB_USER_TOKEN2");

      const pendingConn = await oracledb.getConnection(dbConfig);
      const token1Conn = await oracledb.getConnection(dbConfig);
      const token2Conn = await oracledb.getConnection(dbConfig);
      connectionsToClose.push(pendingConn, token1Conn, token2Conn);

      pendingConn.setEndUserSecurityContext(makeSecurityContext({
        databaseAccessToken: midtierToken,
        endUserToken: userToken1,
      }));
      pendingConn.setEndUserSecurityContext(makeSecurityContext({
        databaseAccessToken: midtierToken,
        endUserToken: userToken2,
      }));

      token1Conn.setEndUserSecurityContext(makeSecurityContext({
        databaseAccessToken: midtierToken,
        endUserToken: userToken1,
      }));
      token2Conn.setEndUserSecurityContext(makeSecurityContext({
        databaseAccessToken: midtierToken,
        endUserToken: userToken2,
      }));

      const [pendingSessionContext, token1SessionContext, token2SessionContext] =
        await Promise.all([
          getXsSessionContext(pendingConn),
          getXsSessionContext(token1Conn),
          getXsSessionContext(token2Conn),
        ]);

      const pendingSessionUser = getSessionXsUser(pendingSessionContext);
      const token1SessionUser = getSessionXsUser(token1SessionContext);
      const token2SessionUser = getSessionXsUser(token2SessionContext);

      assert(pendingSessionUser);
      assert(token1SessionUser);
      assert(token2SessionUser);
      assert.strictEqual(pendingSessionUser, token2SessionUser);
      assert.notStrictEqual(pendingSessionUser, token1SessionUser);
      assert.strictEqual(pendingSessionContext.CURRENT_USER, "XS$NULL");
    });

    it("327.6.9 clearEndUserSecurityContext before the first round-trip", async function() {
      if (!process.env.NODE_ORACLEDB_MIDTIER_TOKEN ||
            !process.env.NODE_ORACLEDB_USER_TOKEN) {
        this.skip();
      }
      const midtierToken = readTokenFromEnv("NODE_ORACLEDB_MIDTIER_TOKEN");
      const userToken = readTokenFromEnv("NODE_ORACLEDB_USER_TOKEN");

      const pendingConn = await oracledb.getConnection(dbConfig);
      connectionsToClose.push(pendingConn);

      pendingConn.setEndUserSecurityContext(makeSecurityContext({
        databaseAccessToken: midtierToken,
        endUserToken: userToken,
      }));
      pendingConn.clearEndUserSecurityContext();

      const sessionContext = await getXsSessionContext(pendingConn);
      assertSchemaUserContext(sessionContext);
    });

    it("327.6.10 Simultaneous live sessions with different user tokens", async function() {
      if (!process.env.NODE_ORACLEDB_MIDTIER_TOKEN ||
            !process.env.NODE_ORACLEDB_USER_TOKEN ||
            !process.env.NODE_ORACLEDB_USER_TOKEN2) {
        this.skip();
      }
      const midtierToken = readTokenFromEnv("NODE_ORACLEDB_MIDTIER_TOKEN");
      const userToken1 = readTokenFromEnv("NODE_ORACLEDB_USER_TOKEN");
      const userToken2 = readTokenFromEnv("NODE_ORACLEDB_USER_TOKEN2");

      const conn1 = await oracledb.getConnection(dbConfig);
      const conn2 = await oracledb.getConnection(dbConfig);
      connectionsToClose.push(conn1, conn2);

      conn1.setEndUserSecurityContext(makeSecurityContext({
        databaseAccessToken: midtierToken,
        endUserToken: userToken1,
      }));
      conn2.setEndUserSecurityContext(makeSecurityContext({
        databaseAccessToken: midtierToken,
        endUserToken: userToken2,
      }));

      const [sessionContext1, sessionContext2] = await Promise.all([
        getXsSessionContext(conn1),
        getXsSessionContext(conn2),
      ]);

      const sessionUser1 = getSessionXsUser(sessionContext1);
      const sessionUser2 = getSessionXsUser(sessionContext2);

      assert(sessionUser1);
      assert(sessionUser2);
      assert.notStrictEqual(sessionUser1, sessionUser2);
      assert.strictEqual(sessionContext1.CURRENT_USER, "XS$NULL");
      assert.strictEqual(sessionContext2.CURRENT_USER, "XS$NULL");
    });

    it("327.6.11 Shared security context survives clear on another connection", async function() {
      if (!process.env.NODE_ORACLEDB_MIDTIER_TOKEN ||
            !process.env.NODE_ORACLEDB_USER_TOKEN) {
        this.skip();
      }
      const midtierToken = readTokenFromEnv("NODE_ORACLEDB_MIDTIER_TOKEN");
      const userToken = readTokenFromEnv("NODE_ORACLEDB_USER_TOKEN");

      const conn1 = await oracledb.getConnection(dbConfig);
      const conn2 = await oracledb.getConnection(dbConfig);
      connectionsToClose.push(conn1, conn2);

      const sharedContext = makeSecurityContext({
        databaseAccessToken: midtierToken,
        endUserToken: userToken,
      });

      conn1.setEndUserSecurityContext(sharedContext);
      conn2.setEndUserSecurityContext(sharedContext);

      const firstSessionContext = await getXsSessionContext(conn2);
      assert(getSessionXsUser(firstSessionContext));
      assert.strictEqual(firstSessionContext.CURRENT_USER, "XS$NULL");

      conn1.clearEndUserSecurityContext();

      const secondSessionContext = await getXsSessionContext(conn2);
      assert(getSessionXsUser(secondSessionContext));
      assert.strictEqual(secondSessionContext.CURRENT_USER, "XS$NULL");
    });

    it("327.6.12 Shared security context survives close on another connection", async function() {
      if (!process.env.NODE_ORACLEDB_MIDTIER_TOKEN ||
            !process.env.NODE_ORACLEDB_USER_TOKEN) {
        this.skip();
      }
      const midtierToken = readTokenFromEnv("NODE_ORACLEDB_MIDTIER_TOKEN");
      const userToken = readTokenFromEnv("NODE_ORACLEDB_USER_TOKEN");

      const conn1 = await oracledb.getConnection(dbConfig);
      const conn2 = await oracledb.getConnection(dbConfig);
      connectionsToClose.push(conn1, conn2);

      const sharedContext = makeSecurityContext({
        databaseAccessToken: midtierToken,
        endUserToken: userToken,
      });

      conn1.setEndUserSecurityContext(sharedContext);
      conn2.setEndUserSecurityContext(sharedContext);

      await conn1.close();
      connectionsToClose.splice(connectionsToClose.indexOf(conn1), 1);

      const sessionContext = await getXsSessionContext(conn2);
      assert(getSessionXsUser(sessionContext));
      assert.strictEqual(sessionContext.CURRENT_USER, "XS$NULL");
    });

    async function getManagerEmployee(conn) {
      const result = await conn.execute(
        "SELECT employee_id, phone_number FROM hr.employees " +
        "WHERE UPPER(email) = UPPER(:email)",
        { email: process.env.NODE_ORACLEDB_DEEPSEC_XS_USER1 }
      );
      assert.strictEqual(result.rows.length, 1);
      return result.rows[0];
    }

    async function updateManagerPhone(conn, employeeId, phone, options = {}) {
      const result = await conn.execute(
        "UPDATE hr.employees SET phone_number = :phone " +
        "WHERE employee_id = :employeeId",
        { phone, employeeId },
        options
      );
      assert.strictEqual(result.rowsAffected, 1);
    }

    it("327.6.13 Sessionless transaction resumes with the same DeepSec user", async function() {
      if (
        !process.env.NODE_ORACLEDB_MIDTIER_TOKEN ||
      !process.env.NODE_ORACLEDB_USER_TOKEN ||
      !process.env.NODE_ORACLEDB_DEEPSEC_XS_USER1
      ) {
        this.skip();
        return;
      }

      const midtierToken = readTokenFromEnv("NODE_ORACLEDB_MIDTIER_TOKEN");
      const userToken = readTokenFromEnv("NODE_ORACLEDB_USER_TOKEN");
      const expectedXsUser = process.env.NODE_ORACLEDB_DEEPSEC_XS_USER1;
      const securityContext = makeSecurityContext({
        databaseAccessToken: midtierToken,
        endUserToken: userToken,
      });

      const conn1 = await oracledb.getConnection(dbConfig);
      connectionsToClose.push(conn1);
      conn1.setEndUserSecurityContext(securityContext);

      async function assertSecuredContext(conn) {
        const usernameResult = await conn.execute(
          "SELECT XS_SYS_CONTEXT('XS$SESSION', 'USERNAME') FROM dual"
        );
        assert.strictEqual(usernameResult.rows[0][0], expectedXsUser);
        const sessionContext = await getXsSessionContext(conn);
        assert(
          sessionContext.SESSION_XS_USER === expectedXsUser ||
        sessionContext.CURRENT_XS_USER === expectedXsUser
        );
        assert.strictEqual(sessionContext.CURRENT_USER, "XS$NULL");
        assert.strictEqual(sessionContext.SESSION_USER, "XS$NULL");
      }

      const employee = await getManagerEmployee(conn1);
      const xid = await conn1.beginSessionlessTransaction();
      await assertSecuredContext(conn1);
      await updateManagerPhone(conn1, employee[0], employee[1]);
      await conn1.suspendSessionlessTransaction();

      const conn2 = await oracledb.getConnection(dbConfig);
      connectionsToClose.push(conn2);
      conn2.setEndUserSecurityContext(securityContext);
      await conn2.resumeSessionlessTransaction(xid);
      await assertSecuredContext(conn2);
      await updateManagerPhone(conn2, employee[0], employee[1]);
      await conn2.rollback();
    });

    function makeDeepSecSessionlessContext(tokenEnv) {
      return makeSecurityContext({
        databaseAccessToken: fs.readFileSync(
          process.env.NODE_ORACLEDB_MIDTIER_TOKEN, "utf8"
        ).trim(),
        endUserToken: fs.readFileSync(process.env[tokenEnv], "utf8").trim(),
      });
    }

    async function assertDeepSecXsUser(conn, envName) {
      const result = await conn.execute(
        "SELECT XS_SYS_CONTEXT('XS$SESSION', 'USERNAME') FROM dual"
      );
      assert.strictEqual(result.rows[0][0], process.env[envName]);
    }

    it("327.6.14 Sessionless transaction rejects a different DeepSec user", async function() {
      if (
        !process.env.NODE_ORACLEDB_MIDTIER_TOKEN ||
      !process.env.NODE_ORACLEDB_USER_TOKEN ||
      !process.env.NODE_ORACLEDB_USER_TOKEN2 ||
      !process.env.NODE_ORACLEDB_DEEPSEC_XS_USER1 ||
      !process.env.NODE_ORACLEDB_DEEPSEC_XS_USER2
      ) {
        this.skip();
        return;
      }
      const conn1 = await oracledb.getConnection(dbConfig);
      connectionsToClose.push(conn1);
      conn1.setEndUserSecurityContext(
        makeDeepSecSessionlessContext("NODE_ORACLEDB_USER_TOKEN")
      );
      await assertDeepSecXsUser(conn1, "NODE_ORACLEDB_DEEPSEC_XS_USER1");
      const employee = await getManagerEmployee(conn1);
      const xid = await conn1.beginSessionlessTransaction();
      await updateManagerPhone(conn1, employee[0], employee[1]);
      await conn1.suspendSessionlessTransaction();

      const conn2 = await oracledb.getConnection(dbConfig);
      connectionsToClose.push(conn2);
      conn2.setEndUserSecurityContext(
        makeDeepSecSessionlessContext("NODE_ORACLEDB_USER_TOKEN2")
      );
      await assertDeepSecXsUser(conn2, "NODE_ORACLEDB_DEEPSEC_XS_USER2");
      await assert.rejects(
        async () => {
          await conn2.resumeSessionlessTransaction(xid);
        },
        /ORA-24774:/
      );
      await conn1.resumeSessionlessTransaction(xid);
      await conn1.rollback();
    });

    it("327.6.15 DeepSec sessionless transaction expires after its timeout", async function() {
      if (
        !process.env.NODE_ORACLEDB_MIDTIER_TOKEN ||
      !process.env.NODE_ORACLEDB_USER_TOKEN ||
      !process.env.NODE_ORACLEDB_DEEPSEC_XS_USER1
      ) {
        this.skip();
        return;
      }
      const securityContext = makeDeepSecSessionlessContext(
        "NODE_ORACLEDB_USER_TOKEN"
      );
      const conn1 = await oracledb.getConnection(dbConfig);
      connectionsToClose.push(conn1);
      conn1.setEndUserSecurityContext(securityContext);
      await assertDeepSecXsUser(conn1, "NODE_ORACLEDB_DEEPSEC_XS_USER1");
      const employee = await getManagerEmployee(conn1);
      const originalPhone = employee[1];
      const marker = "NJS" + Date.now().toString(36).toUpperCase();
      const xid = await conn1.beginSessionlessTransaction({ timeout: 1 });
      await updateManagerPhone(conn1, employee[0], marker);
      await conn1.suspendSessionlessTransaction();
      await new Promise((resolve) => setTimeout(resolve, 6000));

      const conn2 = await oracledb.getConnection(dbConfig);
      connectionsToClose.push(conn2);
      conn2.setEndUserSecurityContext(securityContext);
      await assert.rejects(
        () => conn2.resumeSessionlessTransaction(xid),
        /ORA-26218:/
      );
      assert.strictEqual((await getManagerEmployee(conn2))[1], originalPhone);
    });

    it("327.6.16 DeepSec sessionless resume honors the resume wait timeout", async function() {
      if (
        !process.env.NODE_ORACLEDB_MIDTIER_TOKEN ||
      !process.env.NODE_ORACLEDB_USER_TOKEN ||
      !process.env.NODE_ORACLEDB_DEEPSEC_XS_USER1
      ) {
        this.skip();
        return;
      }
      const securityContext = makeDeepSecSessionlessContext(
        "NODE_ORACLEDB_USER_TOKEN"
      );
      const conn1 = await oracledb.getConnection(dbConfig);
      connectionsToClose.push(conn1);
      conn1.setEndUserSecurityContext(securityContext);
      const xid = await conn1.beginSessionlessTransaction({ timeout: 10 });

      const conn2 = await oracledb.getConnection(dbConfig);
      connectionsToClose.push(conn2);
      conn2.setEndUserSecurityContext(securityContext);
      await assert.rejects(
        async () => {
          await conn2.resumeSessionlessTransaction(xid, { timeout: 1 });
        },
        /ORA-25351:/
      );
      await conn1.suspendSessionlessTransaction();
      await conn2.resumeSessionlessTransaction(xid);
      await assertDeepSecXsUser(conn2, "NODE_ORACLEDB_DEEPSEC_XS_USER1");
      await conn2.rollback();
    });

    it("327.6.17 autoCommit completes a DeepSec sessionless transaction", async function() {
      if (
        !process.env.NODE_ORACLEDB_MIDTIER_TOKEN ||
      !process.env.NODE_ORACLEDB_USER_TOKEN ||
      !process.env.NODE_ORACLEDB_DEEPSEC_XS_USER1
      ) {
        this.skip();
        return;
      }
      const securityContext = makeDeepSecSessionlessContext(
        "NODE_ORACLEDB_USER_TOKEN"
      );
      const conn1 = await oracledb.getConnection(dbConfig);
      connectionsToClose.push(conn1);
      conn1.setEndUserSecurityContext(securityContext);
      await assertDeepSecXsUser(conn1, "NODE_ORACLEDB_DEEPSEC_XS_USER1");
      const employee = await getManagerEmployee(conn1);
      const xid = await conn1.beginSessionlessTransaction();
      const conn2 = await oracledb.getConnection(dbConfig);
      connectionsToClose.push(conn2);
      conn2.setEndUserSecurityContext(securityContext);
      await updateManagerPhone(conn1, employee[0], employee[1], {
        autoCommit: true,
      });
      assert.strictEqual((await getManagerEmployee(conn2))[1], employee[1]);
      await assert.rejects(
        () => conn2.resumeSessionlessTransaction(xid),
        /ORA-26218:/
      );
    });

    it("327.6.18 DeepSec data roles remain active after sessionless resume", async function() {
      if (
        !process.env.NODE_ORACLEDB_MIDTIER_TOKEN ||
      !process.env.NODE_ORACLEDB_USER_TOKEN ||
      !process.env.NODE_ORACLEDB_DEEPSEC_XS_USER1
      ) {
        this.skip();
        return;
      }
      const securityContext = makeDeepSecSessionlessContext(
        "NODE_ORACLEDB_USER_TOKEN"
      );
      const conn1 = await oracledb.getConnection(dbConfig);
      connectionsToClose.push(conn1);
      conn1.setEndUserSecurityContext(securityContext);
      const roleResult1 = await conn1.execute(
        "SELECT role_name FROM v$end_user_data_role ORDER BY role_name"
      );
      const rolesBefore = roleResult1.rows.map((row) => row[0]);
      assert(
        rolesBefore.includes("MANAGER_FS_ROLE") &&
      rolesBefore.includes("EMPLOYEE_FS_ROLE"),
        "The manager must have MANAGER_FS_ROLE and EMPLOYEE_FS_ROLE"
      );

      const xid = await conn1.beginSessionlessTransaction();
      await conn1.suspendSessionlessTransaction();
      const conn2 = await oracledb.getConnection(dbConfig);
      connectionsToClose.push(conn2);
      conn2.setEndUserSecurityContext(securityContext);
      await conn2.resumeSessionlessTransaction(xid);
      const roleResult2 = await conn2.execute(
        "SELECT role_name FROM v$end_user_data_role ORDER BY role_name"
      );
      assert.deepStrictEqual(roleResult2.rows.map((row) => row[0]), rolesBefore);
      await assertDeepSecXsUser(conn2, "NODE_ORACLEDB_DEEPSEC_XS_USER1");
      const employee = await getManagerEmployee(conn2);
      await updateManagerPhone(conn2, employee[0], employee[1]);
      await conn2.rollback();
    });

  });

  describe("327.7 OBO token-backed security contexts", () => {
    let pool;
    let connectionsToClose;

    function readTokenFromEnv(name) {
      return fs.readFileSync(process.env[name], "utf8").trim();
    }

    function getSessionXsUser(sessionContext) {
      if (sessionContext.SESSION_XS_USER &&
          sessionContext.SESSION_XS_USER !== "XS$NULL") {
        return sessionContext.SESSION_XS_USER;
      }
      if (sessionContext.CURRENT_XS_USER &&
          sessionContext.CURRENT_XS_USER !== "XS$NULL") {
        return sessionContext.CURRENT_XS_USER;
      }
      return null;
    }

    async function getXsSessionContext(conn) {
      const result = await conn.execute(
        `SELECT XS_SYS_CONTEXT('XS$SESSION', 'SESSION_XS_USER') AS session_xs_user,
                  XS_SYS_CONTEXT('XS$SESSION', 'CURRENT_XS_USER') AS current_xs_user,
                  SYS_CONTEXT('USERENV', 'CURRENT_USER') AS current_user,
                  SYS_CONTEXT('USERENV', 'SESSION_USER') AS session_user
           FROM dual`,
        [],
        { outFormat: oracledb.OUT_FORMAT_OBJECT },
      );
      return result.rows[0];
    }

    before(function() {
      if (!driverSupportsSecurityContext()) {
        this.skip();
      }
    });

    before(async () => {
      pool = await oracledb.createPool({
        ...dbConfig,
        poolMin: 0,
        poolMax: 2,
        poolIncrement: 1,
      });
    });

    beforeEach(() => {
      connectionsToClose = [];
    });

    afterEach(async () => {
      while (connectionsToClose.length > 0) {
        const conn = connectionsToClose.pop();
        await conn.close();
      }
    });

    after(async () => {
      if (pool) {
        await pool.close(0);
        pool = null;
      }
    });

    it("327.7.1 OBO token-backed context visible in the database session", async function() {
      if (!process.env.NODE_ORACLEDB_MIDTIER_TOKEN ||
          !process.env.NODE_ORACLEDB_OBO_MIDTIERAPP_USER1_TOKEN) {
        this.skip();
      }

      const midtierToken = readTokenFromEnv("NODE_ORACLEDB_MIDTIER_TOKEN");
      const oboUser1Token = readTokenFromEnv("NODE_ORACLEDB_OBO_MIDTIERAPP_USER1_TOKEN");

      const conn = await pool.getConnection();
      connectionsToClose.push(conn);

      conn.setEndUserSecurityContext(makeSecurityContext({
        databaseAccessToken: midtierToken,
        endUserToken: oboUser1Token,
      }));

      const sessionContext = await getXsSessionContext(conn);
      assert(getSessionXsUser(sessionContext));
      assert.strictEqual(sessionContext.CURRENT_USER, "XS$NULL");
      assert.strictEqual(sessionContext.SESSION_USER, "XS$NULL");
    });

    it("327.7.2 Different OBO user tokens map to different XS users", async function() {
      if (!process.env.NODE_ORACLEDB_MIDTIER_TOKEN ||
          !process.env.NODE_ORACLEDB_OBO_MIDTIERAPP_USER1_TOKEN ||
          !process.env.NODE_ORACLEDB_OBO_MIDTIERAPP_USER2_TOKEN) {
        this.skip();
      }

      const midtierToken = readTokenFromEnv("NODE_ORACLEDB_MIDTIER_TOKEN");
      const oboUser1Token = readTokenFromEnv("NODE_ORACLEDB_OBO_MIDTIERAPP_USER1_TOKEN");
      const oboUser2Token = readTokenFromEnv("NODE_ORACLEDB_OBO_MIDTIERAPP_USER2_TOKEN");

      const conn = await pool.getConnection();
      connectionsToClose.push(conn);

      conn.setEndUserSecurityContext(makeSecurityContext({
        databaseAccessToken: midtierToken,
        endUserToken: oboUser1Token,
      }));
      const firstSessionContext = await getXsSessionContext(conn);

      conn.clearEndUserSecurityContext();

      conn.setEndUserSecurityContext(makeSecurityContext({
        databaseAccessToken: midtierToken,
        endUserToken: oboUser2Token,
      }));
      const secondSessionContext = await getXsSessionContext(conn);

      const firstSessionUser = getSessionXsUser(firstSessionContext);
      const secondSessionUser = getSessionXsUser(secondSessionContext);

      assert(firstSessionUser);
      assert(secondSessionUser);
      assert.notStrictEqual(firstSessionUser, secondSessionUser);
      assert.strictEqual(firstSessionContext.CURRENT_USER, "XS$NULL");
      assert.strictEqual(secondSessionContext.CURRENT_USER, "XS$NULL");
    });

    it("327.7.3 OBO tokens with direct HR table access", async function() {
      if (!process.env.NODE_ORACLEDB_MIDTIER_TOKEN ||
          !process.env.NODE_ORACLEDB_OBO_MIDTIERAPP_USER1_TOKEN ||
          !process.env.NODE_ORACLEDB_OBO_MIDTIERAPP_USER2_TOKEN) {
        this.skip();
      }

      const midtierToken = readTokenFromEnv("NODE_ORACLEDB_MIDTIER_TOKEN");
      const oboTokens = [
        readTokenFromEnv("NODE_ORACLEDB_OBO_MIDTIERAPP_USER1_TOKEN"),
        readTokenFromEnv("NODE_ORACLEDB_OBO_MIDTIERAPP_USER2_TOKEN"),
      ];

      for (const oboToken of oboTokens) {
        const conn = await oracledb.getConnection(dbConfig);
        connectionsToClose.push(conn);

        conn.setEndUserSecurityContext(makeSecurityContext({
          databaseAccessToken: midtierToken,
          endUserToken: oboToken,
        }));

        const sessionContext = await getXsSessionContext(conn);
        assert(getSessionXsUser(sessionContext));
        assert.strictEqual(sessionContext.CURRENT_USER, "XS$NULL");

        await assert.rejects(
          async () => await conn.execute("SELECT COUNT(salary) FROM hr.employees"),
          /ORA-00942:/,
        );
      }
    });
    it("327.7.4 Sessionless transaction can be resumed with the same OBO user", async function() {
      if (process.env.NODE_ORACLEDB_MIDTIER_TOKEN === undefined ||
        process.env.NODE_ORACLEDB_OBO_MIDTIERAPP_USER1_TOKEN === undefined) {
        this.skip();
        return;
      }

      const midtierToken = readTokenFromEnv("NODE_ORACLEDB_MIDTIER_TOKEN");
      const userToken = readTokenFromEnv("NODE_ORACLEDB_OBO_MIDTIERAPP_USER1_TOKEN");
      const conn1 = await oracledb.getConnection(dbConfig);
      connectionsToClose.push(conn1);
      const makeContext = () => makeSecurityContext({
        databaseAccessToken: midtierToken,
        endUserToken: userToken
      });
      conn1.setEndUserSecurityContext(makeContext());

      const xid = await conn1.beginSessionlessTransaction({ timeout: 5 });
      const beforeContext = await getXsSessionContext(conn1);
      const beforeXsUser = getSessionXsUser(beforeContext);
      assert(beforeXsUser);
      assert.strictEqual(beforeContext.CURRENT_USER, "XS$NULL");
      const beforeResume = await conn1.execute("SELECT 1 FROM dual");
      assert.strictEqual(beforeResume.rows[0][0], 1);
      await conn1.suspendSessionlessTransaction();
      const conn2 = await oracledb.getConnection(dbConfig);
      connectionsToClose.push(conn2);
      conn2.setEndUserSecurityContext(makeContext());
      await conn2.resumeSessionlessTransaction(xid);
      const afterContext = await getXsSessionContext(conn2);
      assert.strictEqual(getSessionXsUser(afterContext), beforeXsUser);
      assert.strictEqual(afterContext.CURRENT_USER, "XS$NULL");
      const afterResume = await conn2.execute("SELECT 1 FROM dual");
      assert.strictEqual(afterResume.rows[0][0], 1);
      await conn2.commit();
    });

    it("327.7.5 A different OBO user cannot resume a sessionless transaction", async function() {
      if (process.env.NODE_ORACLEDB_MIDTIER_TOKEN === undefined ||
        process.env.NODE_ORACLEDB_OBO_MIDTIERAPP_USER1_TOKEN === undefined ||
        process.env.NODE_ORACLEDB_OBO_MIDTIERAPP_USER2_TOKEN === undefined) {
        this.skip();
        return;
      }

      const midtierToken = readTokenFromEnv("NODE_ORACLEDB_MIDTIER_TOKEN");
      const user1Token = readTokenFromEnv("NODE_ORACLEDB_OBO_MIDTIERAPP_USER1_TOKEN");
      const user2Token = readTokenFromEnv("NODE_ORACLEDB_OBO_MIDTIERAPP_USER2_TOKEN");
      const conn1 = await oracledb.getConnection(dbConfig);
      const conn2 = await oracledb.getConnection(dbConfig);
      connectionsToClose.push(conn1, conn2);
      conn1.setEndUserSecurityContext(makeSecurityContext({
        databaseAccessToken: midtierToken,
        endUserToken: user1Token
      }));
      conn2.setEndUserSecurityContext(makeSecurityContext({
        databaseAccessToken: midtierToken,
        endUserToken: user2Token
      }));

      const xid = await conn1.beginSessionlessTransaction({ timeout: 5 });
      await conn1.suspendSessionlessTransaction();
      await assert.rejects(
        async () => {
          await conn2.resumeSessionlessTransaction(xid);
        },
        /ORA-24774:/
      );
      await conn1.resumeSessionlessTransaction(xid);
      await conn1.rollback();
    });
  });

});
