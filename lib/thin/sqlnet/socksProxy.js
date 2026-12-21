// Copyright (c) 2026, Oracle and/or its affiliates.

//-----------------------------------------------------------------------------
//
// This software is dual-licensed to you under the Universal Permissive License
// (UPL) 1.0 as shown at https://oss.oracle.com/licenses/upl and Apache License
// 2.0 as shown at http://www.apache.org/licenses/LICENSE-2.0. You may choose
// either license.
//
// If you elect to accept the software under the Apache License, Version 2.0,
// the following applies:
//
// Licensed under the Apache License, Version 2.0 (the "License");
// you may not use this file except in compliance with the License.
// You may obtain a copy of the License at
//
//    https://www.apache.org/licenses/LICENSE-2.0
//
// Unless required by applicable law or agreed to in writing, software
// distributed under the License is distributed on an "AS IS" BASIS,
// WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
// See the License for the specific language governing permissions and
// limitations under the License.
//
//-----------------------------------------------------------------------------

'use strict';

const net = require('net');
const { Buffer } = require('buffer');
const { domainToASCII } = require('url');

const SOCKS_VERSION = 5;
const SOCKS_CONNECT = 1;
const AUTH_NONE = 0;
const AUTH_PASSWORD = 2;
const AUTH_VERSION = 1;
const ATYP_IPV4 = 1;
const ATYP_DOMAIN = 3;
const ATYP_IPV6 = 4;

const replyDescriptions = [
  'succeeded',
  'general SOCKS server failure',
  'connection not allowed by proxy rules',
  'network unreachable',
  'host unreachable',
  'connection refused',
  'TTL expired',
  'command not supported',
  'address type not supported'
];

// net.isIP() has already validated this IPv6 literal.
function encodeIPv6(host) {
  // Convert an embedded IPv4 suffix into two IPv6 groups.
  host = host.replace(/\d+\.\d+\.\d+\.\d+$/, ip => {
    const [a, b, c, d] = ip.split('.').map(Number);
    return `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  });

  const [left, right = []] = host.split('::')
    .map(part => part ? part.split(':') : []);

  // Zero initialization handles the groups compressed by "::".
  const address = Buffer.alloc(17);
  address[0] = ATYP_IPV6;
  for (let i = 0; i < left.length; i++) {
    address.writeUInt16BE(parseInt(left[i], 16), 1 + i * 2);
  }

  const offset = address.length - right.length * 2;
  for (let i = 0; i < right.length; i++) {
    address.writeUInt16BE(parseInt(right[i], 16), offset + i * 2);
  }

  return address;
}

// Encode the destination without resolving it on the application host.
function destination(host, port) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('Invalid SOCKS destination port');
  }
  let address;
  // Zone identifiers cannot be represented by SOCKS5, including on Node
  // versions which do not classify scoped literals as IPv6.
  if (host.includes(':') && host.includes('%')) {
    throw new Error('SOCKS does not support scoped IPv6 destinations');
  }
  const family = net.isIP(host);
  if (family === 4) {
    address = Buffer.from([ATYP_IPV4, ...host.split('.').map(Number)]);
  } else if (family === 6) {
    address = encodeIPv6(host);
  } else {
    // Reject ASCII controls and URL syntax before IDNA conversion.
    // eslint-disable-next-line no-control-regex
    if (!host || /[\x00-\x20\x7f%/\\?#:@[\]]/.test(host)) {
      throw new Error('Invalid SOCKS destination hostname');
    }
    // A suffix prevents URL hostname processing from expanding numeric names
    // such as 127.1 into IPv4 literals before the proxy resolves them.
    const suffix = '.invalid';
    const ascii = domainToASCII(host + suffix);
    const name = Buffer.from(ascii.slice(0, -suffix.length));
    if (!ascii.endsWith(suffix) || !name.length || name.length > 255 ||
        name.includes(0)) {
      throw new Error('Invalid SOCKS destination hostname');
    }
    address = Buffer.concat([Buffer.from([ATYP_DOMAIN, name.length]), name]);
  }
  const tail = Buffer.alloc(2);
  tail.writeUInt16BE(port);
  return Buffer.concat([Buffer.from([SOCKS_VERSION, SOCKS_CONNECT, 0]), address, tail]);
}

// RFC 1928 CONNECT and RFC 1929 authentication. Only offer password
// authentication when credentials were supplied, preventing silent downgrade.
// On failure, destroy the socket; on success, hand it back paused.
function negotiateSocksProxy(socket, host, port, proxy) {
  return new Promise((resolve, reject) => {
    const request = destination(host, port);
    const method = proxy.username === undefined ? AUTH_NONE : AUTH_PASSWORD;
    let state = 'method';
    let pending = Buffer.alloc(0);
    let finished = false;

    function finish(err) {
      if (finished) return;
      finished = true;
      socket.pause();
      socket.removeListener('connect', onConnect);
      socket.removeListener('data', onData);
      socket.removeListener('error', finish);
      socket.removeListener('end', onEnd);
      socket.removeListener('close', onEnd);
      if (err) {
        reject(err);
      } else {
        if (pending.length) socket.unshift(pending);
        resolve();
      }
    }
    function onEnd() {
      finish(new Error('SOCKS proxy closed the connection during negotiation'));
    }
    function write(buffer) {
      try {
        socket.write(buffer);
        return true;
      } catch (err) {
        finish(err);
        return false;
      }
    }
    function onConnect() {
      write(Buffer.from([SOCKS_VERSION, 1, method]));
    }
    function onData(chunk) {
      pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
      if (state === 'method') {
        if (pending.length < 2) return;
        if (pending[0] !== SOCKS_VERSION || pending[1] !== method) {
          finish(new Error('SOCKS proxy rejected the requested authentication method'));
          return;
        }
        if (pending.length !== 2) {
          finish(new Error('Unexpected data after SOCKS ' + state + ' response'));
          return;
        }
        pending = pending.subarray(2);
        if (method === AUTH_PASSWORD) {
          let password, authentication;
          try {
            const user = Buffer.from(proxy.username);
            password = Buffer.from(proxy.password);
            authentication = Buffer.concat([Buffer.from([AUTH_VERSION, user.length]), user,
              Buffer.from([password.length]), password]);
            // Keep the request intact while the socket owns it, including
            // asynchronous failure. The callback releases the plaintext.
            socket.write(authentication, () => authentication.fill(0));
          } catch (err) {
            // A synchronous failure means the write did not take ownership.
            if (authentication) authentication.fill(0);
            finish(err);
            return;
          } finally {
            if (password) password.fill(0);
          }
          state = 'auth';
        } else {
          if (!write(request)) {
            return;
          }
          state = 'reply';
        }
      } else if (state === 'auth') {
        if (pending.length < 2) return;
        if (pending[0] !== AUTH_VERSION || pending[1] !== 0) {
          finish(new Error('SOCKS proxy authentication failed'));
          return;
        }
        if (pending.length !== 2) {
          finish(new Error('Unexpected data after SOCKS ' + state + ' response'));
          return;
        }
        pending = pending.subarray(2);
        if (!write(request)) {
          return;
        }
        state = 'reply';
      } else {
        if (pending.length < 4) return;
        if (pending[0] !== SOCKS_VERSION || pending[2] !== 0) {
          finish(new Error('Invalid SOCKS proxy reply'));
          return;
        }
        if (pending[1] !== 0) {
          const description = replyDescriptions[pending[1]] || 'unknown proxy error';
          finish(new Error(`SOCKS proxy CONNECT failed: ${description} (reply ${pending[1]})`));
          return;
        }
        let length;
        if (pending[3] === ATYP_IPV4) length = 10;
        else if (pending[3] === ATYP_IPV6) length = 22;
        else if (pending[3] === ATYP_DOMAIN) {
          if (pending.length < 5) return;
          if (!pending[4]) {
            finish(new Error('Invalid SOCKS proxy bound hostname'));
            return;
          }
          length = 7 + pending[4];
        } else {
          finish(new Error('Invalid SOCKS proxy address type'));
          return;
        }
        if (pending.length < length) return;
        pending = pending.subarray(length);
        finish();
      }
    }
    socket.once('connect', onConnect);
    socket.on('data', onData);
    socket.once('error', finish);
    socket.once('end', onEnd);
    socket.once('close', onEnd);
  }).catch(err => {
    socket.destroy();
    throw err;
  });
}

module.exports = { negotiateSocksProxy };
