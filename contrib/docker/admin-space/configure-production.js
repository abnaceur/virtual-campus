// Explicit deployment operation after verifying the actual Gateway deployment.
// Restarts never overwrite settings that an administrator has saved.
const { db, encrypt, exportOAuthConfig } = require('./db');
try {
  const required = ['OAUTH_CLIENT_ID', 'OAUTH_CLIENT_SECRET', 'OAUTH_AUTHORIZE_API_URL',
    'OAUTH_TOKEN_URL', 'OAUTH_USERINFO_URL', 'GATEWAY_BASE_URL', 'GATEWAY_CLIENT_ID',
    'GATEWAY_CLIENT_SECRET', 'SESSION_SECRET'];
  for (const key of required) if (!process.env[key]) throw new Error(`Missing ${key}`);
  for (const key of ['OAUTH_AUTHORIZE_API_URL', 'OAUTH_TOKEN_URL', 'OAUTH_USERINFO_URL', 'GATEWAY_BASE_URL']) {
    if (new URL(process.env[key]).protocol !== 'https:') throw new Error('Production Gateway endpoints require HTTPS');
  }
  db.transaction(() => {
    db.prepare(`UPDATE oauth_client_config SET enabled=1, client_id=?, client_secret_encrypted=?,
      authorization_url=?, token_url=?, user_info_url=?, redirect_uri=?, scopes='openid profile email cursus',
      token_endpoint_auth_method=?, public_domain='campus.1122.academy', session_domain='campus.1122.academy',
      session_secure=1, session_secret_encrypted=?, environment_preset='custom' WHERE id=1`)
      .run(process.env.OAUTH_CLIENT_ID, encrypt(process.env.OAUTH_CLIENT_SECRET), process.env.OAUTH_AUTHORIZE_API_URL,
        process.env.OAUTH_TOKEN_URL, process.env.OAUTH_USERINFO_URL, 'https://campus.1122.academy/oauth/callback',
        process.env.OAUTH_TOKEN_AUTH_METHOD || 'client_secret_post', encrypt(process.env.SESSION_SECRET));
    const values = {
      GATEWAY_STATUS: 'enabled', GATEWAY_BASE_URL: process.env.GATEWAY_BASE_URL,
      GATEWAY_TOKEN_URL: process.env.GATEWAY_TOKEN_URL || process.env.OAUTH_TOKEN_URL,
      GATEWAY_CLIENT_ID: process.env.GATEWAY_CLIENT_ID,
      GATEWAY_CLIENT_SECRET: encrypt(process.env.GATEWAY_CLIENT_SECRET),
      GATEWAY_SCOPES: 'cursus.read.any', GATEWAY_TOKEN_AUTH_METHOD: 'client_secret_post'
    };
    for (const [key, value] of Object.entries(values)) {
      db.prepare('UPDATE settings SET value=?, updated_at=CURRENT_TIMESTAMP WHERE key=?').run(value, key);
    }
  })();
  exportOAuthConfig();
  console.log('Production Gateway configuration published; browser login and sync tests still required.');
} catch {
  console.error('Configuration failed. Verify required Gateway variables and HTTPS endpoints.');
  process.exitCode = 1;
} finally { db.close(); }
