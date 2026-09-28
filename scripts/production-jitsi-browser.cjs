#!/usr/bin/env node
// Operator-only diagnostic tokens; never substitutes for Gateway identity verification.
// Supply Playwright through NODE_PATH or install it outside the repository.
const { chromium } = require('playwright');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const assert = require('node:assert/strict');
const remote = process.env.JITSI_DIAGNOSTIC_TOKEN_FILE
  ? JSON.parse(fs.readFileSync(process.env.JITSI_DIAGNOSTIC_TOKEN_FILE, 'utf8')) : null;
const values = remote ? {} : Object.fromEntries(fs.readFileSync(path.join(__dirname, '../contrib/docker/.env.production'), 'utf8')
  .split('\n').filter(line => line && !line.startsWith('#')).map(line => {
    const index = line.indexOf('='); return [line.slice(0, index), line.slice(index + 1)];
  }));
const room = remote?.room || `deployment-check-${crypto.randomBytes(8).toString('hex')}`;
function token(moderator) {
  if (remote) return remote.tokens[moderator ? 0 : 1];
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const body = encode({ alg: 'HS256', typ: 'JWT' }) + '.' + encode({
    iss: '1122-virtual-campus', aud: 'jitsi', sub: 'meet.1122.academy', room,
    iat: now, exp: now + 300, moderator,
    context: { user: { id: moderator ? 'diagnostic-host' : 'diagnostic-learner',
      name: moderator ? 'Deployment Host' : 'Deployment Learner', moderator } }
  });
  return body + '.' + crypto.createHmac('sha256', values.SECRET_JITSI_KEY).update(body).digest('base64url');
}
if (process.env.JITSI_DIAGNOSTIC_EXPORT_FILE) {
  const destination = path.resolve(process.env.JITSI_DIAGNOSTIC_EXPORT_FILE);
  const repository = path.resolve(__dirname, '..') + path.sep;
  if (destination.startsWith(repository)) throw new Error('Export diagnostic tokens outside the repository');
  fs.writeFileSync(destination, JSON.stringify({ room, tokens: [token(true), token(false)] }), { mode: 0o600, flag: 'wx' });
  console.log('Short-lived diagnostic tokens exported privately. No signing secret exported.');
  process.exit(0);
}
(async () => {
  const browser = await chromium.launch({ headless: true,
    args: ['--no-sandbox', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] });
  try {
    const pages = [];
    for (const moderator of [true, false]) {
      const context = await browser.newContext({ permissions: ['microphone', 'camera'] });
      const page = await context.newPage(); pages.push(page);
      await page.goto(`https://meet.1122.academy/${room}?jwt=${token(moderator)}#config.prejoinConfig.enabled=false`,
        { waitUntil: 'domcontentloaded' });
    }
    for (const [index, page] of pages.entries()) {
      await page.waitForFunction(() => window.APP?.conference?.isJoined(), {}, { timeout: 45000 });
      await page.waitForFunction(() => APP.store.getState()['features/base/participants'].remote.size === 1);
      const role = await page.evaluate(() => APP.store.getState()['features/base/participants'].local.role);
      assert.equal(role, index === 0 ? 'moderator' : 'participant');
      console.log(`Diagnostic session ${index}: joined; role=${role}; one remote participant`);
    }
    // Explicit synthetic sources make headless media verification reproducible.
    for (const page of pages) {
      await page.evaluate(async () => {
        const tracks = await JitsiMeetJS.createLocalTracks({ devices: ['audio', 'video'] });
        for (const track of tracks) await APP.conference._room.addTrack(track);
      });
    }
    await pages[0].waitForTimeout(20000);
    for (const [index, page] of pages.entries()) {
      const media = await page.evaluate(async () => {
        let inboundBytes = 0; const pairs = [];
        for (const connection of APP.conference._room.rtc.peerConnections.values()) {
          const stats = await connection.peerconnection.getStats();
          for (const report of stats.values()) {
            if (report.type === 'inbound-rtp') inboundBytes += report.bytesReceived || 0;
            if (report.type === 'candidate-pair' && report.state === 'succeeded' && report.nominated) {
              const remote = stats.get(report.remoteCandidateId);
              pairs.push({ protocol: remote?.protocol, address: remote?.address, port: remote?.port });
            }
          }
        }
        return { inboundBytes, pairs };
      });
      assert.ok(media.inboundBytes > 0, 'No media received');
      assert.ok(media.pairs.some(pair => pair.protocol === 'udp' && pair.port === 10000), 'JVB UDP not selected');
      if (process.env.JITSI_EXPECTED_MEDIA_IP) {
        assert.ok(media.pairs.some(pair => pair.address === process.env.JITSI_EXPECTED_MEDIA_IP
          && pair.protocol === 'udp' && pair.port === 10000), 'Expected public JVB endpoint not selected');
      }
      console.log(JSON.stringify({ session: index, ...media }));
    }
    const guest = await browser.newPage();
    await guest.goto(`https://meet.1122.academy/${room}#config.prejoinConfig.enabled=false`);
    await guest.waitForTimeout(10000);
    assert.equal(await guest.evaluate(() => Boolean(window.APP?.conference?.isJoined())), false);
    console.log('Tokenless guest did not join. Diagnostic identities and synthetic media; real Gateway host controls and hardware still require verification.');
  } finally { await browser.close(); }
})().catch(() => {
  // Browser errors can embed the JWT-bearing URL. Never print their raw message.
  console.error('Jitsi diagnostic failed; detailed errors suppressed to protect tokens.');
  process.exitCode = 1;
});
