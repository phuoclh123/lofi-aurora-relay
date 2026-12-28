/* Generate the verifier's Ed25519 signing key.
 * Prints the private key PEM to stdout ONCE — store it in a secret
 * manager / server env (AURORA_SIGNING_KEY_PEM), never in git.
 * The public key hex goes on-chain via set_server_pubkey.
 *   node tools/gen_server_key.js > /secure/path/aurora-key.pem
 */
'use strict';
const crypto = require('crypto');
const { rawPublicKey } = require('../server/verifier.js');
const { privateKey } = crypto.generateKeyPairSync('ed25519');
process.stderr.write('Server pubkey (set on-chain): ' +
  rawPublicKey(privateKey).toString('hex') + '\n');
process.stdout.write(privateKey.export({ type: 'pkcs8', format: 'pem' }));
