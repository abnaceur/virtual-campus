const { DatabaseSync } = require('node:sqlite');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

class MeetingStore {
  constructor(filename, now = Date.now) {
    fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(filename);
    fs.chmodSync(filename, 0o600);
    this.now = now;
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS meetings (
        id TEXT PRIMARY KEY, title TEXT NOT NULL, room TEXT UNIQUE NOT NULL,
        invite TEXT UNIQUE NOT NULL, owner TEXT NOT NULL, created INTEGER NOT NULL,
        expires INTEGER NOT NULL, ended INTEGER
      );
      CREATE TABLE IF NOT EXISTS guests (
        id TEXT PRIMARY KEY, meeting TEXT NOT NULL REFERENCES meetings(id),
        name TEXT NOT NULL, secret_hash TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
        requested INTEGER NOT NULL, decided INTEGER
      );
      CREATE TABLE IF NOT EXISTS attendance (
        session TEXT PRIMARY KEY, meeting TEXT NOT NULL REFERENCES meetings(id),
        user_id TEXT NOT NULL, name TEXT NOT NULL, role TEXT NOT NULL,
        joined INTEGER NOT NULL, left_at INTEGER, last_seen INTEGER NOT NULL,
        leave_reason TEXT
      );
      CREATE INDEX IF NOT EXISTS guests_meeting ON guests(meeting);
      CREATE INDEX IF NOT EXISTS attendance_meeting ON attendance(meeting);
    `);
    this.db.exec(`CREATE TABLE IF NOT EXISTS meeting_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT, meeting TEXT NOT NULL REFERENCES meetings(id),
      user_id TEXT NOT NULL, name TEXT NOT NULL, role TEXT NOT NULL, body TEXT NOT NULL, created INTEGER NOT NULL
    ); CREATE INDEX IF NOT EXISTS messages_meeting ON meeting_messages(meeting,id);`);
    for (const column of ['presentation', 'qa_enabled']) {
      if (!this.db.prepare('PRAGMA table_info(meetings)').all().some(c => c.name === column)) this.db.exec('ALTER TABLE meetings ADD COLUMN ' + column + ' INTEGER NOT NULL DEFAULT 0');
    }
    this.db.exec(`CREATE TABLE IF NOT EXISTS coadmin_invites (
      id TEXT PRIMARY KEY, meeting TEXT NOT NULL REFERENCES meetings(id), token_hash TEXT UNIQUE NOT NULL,
      created INTEGER NOT NULL, expires INTEGER NOT NULL, used_by TEXT, used_at INTEGER, revoked_at INTEGER
    ); CREATE INDEX IF NOT EXISTS coadmin_invites_meeting ON coadmin_invites(meeting);`);
    if (!this.db.prepare('PRAGMA table_info(guests)').all().some(c => c.name === 'role')) this.db.exec("ALTER TABLE guests ADD COLUMN role TEXT NOT NULL DEFAULT 'participant'");
    if (!this.db.prepare('PRAGMA table_info(meetings)').all().some(c => c.name === 'note')) this.db.exec("ALTER TABLE meetings ADD COLUMN note TEXT NOT NULL DEFAULT ''");
    // Additive migration preserves existing meetings and attendance.
    if (!this.db.prepare('PRAGMA table_info(meetings)').all().some(c => c.name === 'check_in')) this.db.exec('ALTER TABLE meetings ADD COLUMN check_in INTEGER NOT NULL DEFAULT 0');
    if (!this.db.prepare('PRAGMA table_info(meetings)').all().some(c => c.name === 'starts')) {
      this.db.exec('ALTER TABLE meetings ADD COLUMN starts INTEGER NOT NULL DEFAULT 0; UPDATE meetings SET starts=created');
    }
    if (!this.db.prepare('PRAGMA table_info(guests)').all().some(c => c.name === 'email')) this.db.exec("ALTER TABLE guests ADD COLUMN email TEXT NOT NULL DEFAULT ''");
  }
  hostAvailable(meeting) { return Boolean(meeting && !meeting.ended); }
  active(meeting) { return Boolean(this.hostAvailable(meeting) && meeting.starts <= this.now() && meeting.expires > this.now()); }
  state(meeting) { return meeting.ended || meeting.expires <= this.now() ? 'Archived' : meeting.starts > this.now() ? 'Scheduled' : 'Open'; }
  paginated(owner, filter, requestedPage) {
    const clauses = {all:'',open:' AND ended IS NULL AND starts<=? AND expires>?',scheduled:' AND ended IS NULL AND starts>? AND expires>?',archived:' AND (ended IS NOT NULL OR expires<=?)'};
    filter = Object.hasOwn(clauses,filter) ? filter : 'all';
    const args=[owner]; if(filter==='open'||filter==='scheduled')args.push(this.now(),this.now()); else if(filter==='archived')args.push(this.now());
    const where=' WHERE owner=?'+clauses[filter];
    const total=this.db.prepare('SELECT COUNT(*) AS total FROM meetings'+where).get(...args).total;
    const pages=Math.max(1,Math.ceil(total/10)),page=Math.min(pages,Math.max(1,Number.isSafeInteger(Number(requestedPage))?Number(requestedPage):1));
    return {filter,total,page,pages,items:this.db.prepare('SELECT * FROM meetings'+where+' ORDER BY created DESC,id DESC LIMIT 10 OFFSET ?').all(...args,(page-1)*10)};
  }
  remove(id) {
    this.db.exec('BEGIN IMMEDIATE');
    try { for(const table of ['attendance','meeting_messages','coadmin_invites','guests'])this.db.prepare('DELETE FROM '+table+' WHERE meeting=?').run(id);
      this.db.prepare('DELETE FROM meetings WHERE id=?').run(id);this.db.exec('COMMIT');
    } catch(error) {this.db.exec('ROLLBACK');throw error;}
  }
  create(title, owner, checkIn = false, presentation = false, starts = this.now(), expires = starts + 24*60*60*1000) {
    const id = crypto.randomUUID();
    this.db.prepare('INSERT INTO meetings(id,title,room,invite,owner,created,expires,check_in,presentation,starts) VALUES (?,?,?,?,?,?,?,?,?,?)').run(id, title, 'portal-' + id, crypto.randomBytes(32).toString('hex'), owner, this.now(), expires, checkIn ? 1 : 0, presentation ? 1 : 0, starts);
    return this.meeting(id);
  }
  configure(id, presentation, qaEnabled) {
    this.db.prepare('UPDATE meetings SET presentation=?,qa_enabled=? WHERE id=?').run(presentation ? 1 : 0, qaEnabled ? 1 : 0, id);
    return this.meeting(id);
  }
  policy(meeting) { return {presentation: Boolean(meeting.presentation), qaEnabled: Boolean(meeting.qa_enabled)}; }
  policies(occupants) {
    return [...new Set(occupants.map(o => o.room))].map(room => {
      const meeting = this.byRoom(room);
      return meeting ? {room, ...this.policy(meeting)} : null;
    }).filter(Boolean);
  }
  messages(id) { return this.db.prepare('SELECT id,name,role,body,created FROM meeting_messages WHERE meeting=? ORDER BY id DESC LIMIT 100').all(id).reverse(); }
  message(meeting, user, body) {
    this.db.prepare('INSERT INTO meeting_messages(meeting,user_id,name,role,body,created) VALUES(?,?,?,?,?,?)').run(meeting.id,user.id,user.name,user.moderator?'admin':'guest',body,this.now());
    this.db.prepare('DELETE FROM meeting_messages WHERE meeting=? AND id NOT IN (SELECT id FROM meeting_messages WHERE meeting=? ORDER BY id DESC LIMIT 1000)').run(meeting.id,meeting.id);
  }
  meeting(id) { return this.db.prepare('SELECT * FROM meetings WHERE id=?').get(id); }
  byRoom(room) { return this.db.prepare('SELECT * FROM meetings WHERE room=?').get(room); }
  byInvite(invite) { return this.db.prepare('SELECT * FROM meetings WHERE invite=?').get(invite); }
  list(owner) { return this.db.prepare('SELECT * FROM meetings WHERE owner=? ORDER BY created DESC LIMIT 100').all(owner); }
  guest(id) { return this.db.prepare('SELECT * FROM guests WHERE id=?').get(id); }
  guests(id) { return this.db.prepare('SELECT id,name,email,status,role,requested,decided FROM guests WHERE meeting=? ORDER BY requested').all(id); }
  request(meeting, name, secret, email = '') {
    const id = crypto.randomUUID();
    this.db.prepare('INSERT INTO guests(id,meeting,name,secret_hash,requested,email) VALUES(?,?,?,?,?,?)').run(id, meeting.id, name, crypto.createHash('sha256').update(secret).digest('hex'), this.now(), email);
    return this.guest(id);
  }
  decide(meeting, id, decision) {
    return this.db.prepare('UPDATE guests SET status=?, decided=? WHERE meeting=? AND id=?').run(decision, this.now(), meeting, id).changes;
  }
  assignRole(meeting, id, role) {
    return this.db.prepare("UPDATE guests SET role=? WHERE meeting=? AND id=? AND status='approved'").run(role,meeting,id).changes;
  }
  createAdminInvite(meeting) {
    const id=crypto.randomUUID(),token=crypto.randomBytes(32).toString('hex');
    this.db.prepare('INSERT INTO coadmin_invites(id,meeting,token_hash,created,expires) VALUES(?,?,?,?,?)').run(id,meeting.id,crypto.createHash('sha256').update(token).digest('hex'),this.now(),meeting.expires);
    return {id,token,expires:meeting.expires};
  }
  adminInvite(token) { return this.db.prepare('SELECT * FROM coadmin_invites WHERE token_hash=?').get(crypto.createHash('sha256').update(token).digest('hex')); }
  adminInvites(id) { return this.db.prepare('SELECT id,created,expires,used_at,revoked_at FROM coadmin_invites WHERE meeting=? ORDER BY created DESC LIMIT 100').all(id); }
  revokeAdminInvite(meeting,id) { return this.db.prepare('UPDATE coadmin_invites SET revoked_at=? WHERE meeting=? AND id=? AND used_at IS NULL AND revoked_at IS NULL').run(this.now(),meeting,id).changes; }
  redeemAdminInvite(invite, meeting, name, secret, email, existing) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const row=this.db.prepare('SELECT * FROM coadmin_invites WHERE id=?').get(invite.id);
      if(!row||row.meeting!==meeting.id||row.used_at||row.revoked_at||row.expires<=this.now()||!this.hostAvailable(this.meeting(meeting.id))) { this.db.exec('ROLLBACK');return null; }
      const visitor=existing&&existing.meeting===meeting.id&&existing.status==='approved'?existing:this.request(meeting,name,secret,email);
      this.db.prepare("UPDATE guests SET status='approved',role='admin',decided=? WHERE id=?").run(this.now(),visitor.id);
      this.db.prepare('UPDATE coadmin_invites SET used_by=?,used_at=? WHERE id=?').run(visitor.id,this.now(),invite.id);
      this.db.exec('COMMIT');return this.guest(visitor.id);
    } catch(error) { this.db.exec('ROLLBACK');throw error; }
  }
  expectedModerator(room, user) {
    const meeting=this.byRoom(room);
    if(!this.hostAvailable(meeting)||user?.portal!==true)return null;
    if(user.id==='portal-admin:'+meeting.id)return true;
    const visitor=this.guest(String(user.id||'').replace(/^portal-guest:/,''));
    if(!visitor||user.id!=='portal-guest:'+visitor.id||visitor.meeting!==meeting.id||visitor.status!=='approved')return null;
    if(visitor.role==='admin'&&meeting.expires>this.now())return true;
    if(!this.active(meeting))return null;
    return visitor.role==='admin';
  }
  roles(occupants) { return occupants.map(o=>({session:o.session,moderator:this.expectedModerator(o.room,o.user)})).filter(o=>o.moderator!==null); }
  end(id) { this.db.prepare('UPDATE meetings SET ended=COALESCE(ended,?) WHERE id=?').run(this.now(), id); }
  allowed(room, user) {
    const expected=this.expectedModerator(room,user);
    return expected!==null&&user.moderator===expected;
  }
  identity(room, user) {
    const meeting = this.byRoom(room);
    if (!meeting) return null;
    if (user.id === 'portal-admin:' + meeting.id) return {meeting: meeting.id, name: meeting.owner, role: 'admin'};
    const guest = this.guest(String(user.id || '').replace(/^portal-guest:/, ''));
    if (!guest || guest.meeting !== meeting.id) return null;
    return {meeting: meeting.id, name: guest.name, role: guest.role==='admin'?'admin':'guest'};
  }
  record(item) {
    const identity = this.identity(item.room, item.user);
    if (!identity || typeof item.session !== 'string' || !Number.isSafeInteger(item.at)) return;
    const at = Math.min(item.at, this.now());
    if (item.kind === 'joined') {
      this.db.prepare('INSERT OR IGNORE INTO attendance(session,meeting,user_id,name,role,joined,last_seen) VALUES(?,?,?,?,?,?,?)').run(item.session, identity.meeting, item.user.id, identity.name, identity.role, at, at);
    } else if (item.kind === 'left') {
      this.db.prepare("UPDATE attendance SET left_at=MAX(joined,?),last_seen=MAX(last_seen,?),leave_reason='left' WHERE session=? AND left_at IS NULL").run(at, at, item.session);
    }
  }
  sync(events, occupants, at) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      for (const event of events) this.record(event);
      const sessions = new Set();
      const revoke = [];
      for (const occupant of occupants) {
        sessions.add(occupant.session);
        this.record({...occupant, kind: 'joined', at: occupant.joined});
        this.db.prepare('UPDATE attendance SET last_seen=MAX(last_seen,?) WHERE session=? AND left_at IS NULL').run(at, occupant.session);
        if (this.expectedModerator(occupant.room, occupant.user)===null) revoke.push(occupant.session);
      }
      for (const row of this.db.prepare('SELECT session,joined FROM attendance WHERE left_at IS NULL').all()) {
        if (!sessions.has(row.session)) {
          this.db.prepare("UPDATE attendance SET left_at=MAX(joined,MIN(?,last_seen+3000)),leave_reason='connection ended' WHERE session=?").run(at, row.session);
        }
      }
      this.db.exec('COMMIT');
      return revoke;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  attendance(id) {
    return this.db.prepare('SELECT * FROM attendance WHERE meeting=? ORDER BY joined').all(id);
  }
  close() { this.db.close(); }
}
module.exports = { MeetingStore };
