/* Copyright (c) 2026, Oracle and/or its affiliates. */

/******************************************************************************
 *
 * This software is dual-licensed to you under the Universal Permissive License
 * (UPL) 1.0 as shown at https://oss.oracle.com/licenses/upl and Apache License
 * 2.0 as shown at https://www.apache.org/licenses/LICENSE-2.0.
 *
 ******************************************************************************/

"use strict";

const assert = require("assert");
const Module = require("module");
const AzureProvider = require(
  "../../../../plugins/configProviders/azure/index.js"
);

describe("Azure Configuration Provider Credential Chain", function() {
  it("adds a ManagedIdentityCredential for the configured client ID", function() {
    class ManagedIdentityCredentialMock {
      constructor(...args) {
        this.args = args;
      }
    }

    class EnvironmentCredentialMock {}

    class ChainedTokenCredentialMock {
      constructor(...credentials) {
        this.credentials = credentials;
      }
    }

    const identityMock = {
      ClientSecretCredential: class {},
      ClientCertificateCredential: class {},
      ChainedTokenCredential: ChainedTokenCredentialMock,
      ManagedIdentityCredential: ManagedIdentityCredentialMock,
      EnvironmentCredential: EnvironmentCredentialMock,
    };
    const originalLoad = Module._load;

    try {
      Module._load = function(request, parent, isMain) {
        if (request === "@azure/identity") {
          return identityMock;
        }
        return originalLoad.call(this, request, parent, isMain);
      };

      const provider = new AzureProvider(
        "example.azconfig.io",
        "azure_managed_identity_client_id=managed-identity-client-id"
      );
      const credential = provider.returnAzureCredential();

      assert.strictEqual(credential.credentials.length, 2);
      assert(
        credential.credentials[0] instanceof ManagedIdentityCredentialMock
      );
      assert.deepStrictEqual(
        credential.credentials[0].args,
        ["managed-identity-client-id"]
      );
      assert(credential.credentials[1] instanceof EnvironmentCredentialMock);
    } finally {
      Module._load = originalLoad;
    }
  });
});
