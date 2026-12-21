-- Exercise admission, rapid join/leave, retry and disk queue restoration without a live server.
local json = require 'util.json';
local serialization = require 'util.serialization';
local records, sent, hooks, recurring, logs = {}, {}, {}, nil, {};
local online = false;
local policy = {presentation=false;qaEnabled=false};
local av_hooks = {};
local end_hooks = {};
local outbound = {};
local server_roles = {};
package.loaded['core.storagemanager'] = { olddm = {
    load = function(_, _, name) return records[name]; end;
    store = function(_, _, name, data)
        -- Match the real datastore's restriction against repeated table references.
        assert(serialization.serialize(data));
        records[name] = data;
        return true;
    end;
} };
package.loaded['net.http'] = { request = function(url, request, cb)
    local payload = json.decode(request.body);
    sent[#sent + 1] = { url = url; payload = payload; };
    if url:match('/authorize$') then cb(json.encode({allowed=true;policy=policy}), 200);
    elseif online then cb(json.encode({revoke={};roles=server_roles;policies={{room='portal-test';presentation=policy.presentation;qaEnabled=policy.qaEnabled}}}), 200);
    else cb('', 503); end
end };
package.loaded['util.async'] = { waiter = function() return function() end, function() end; end };
module = {
    host = 'muc.meet.1122.academy';
    context = function() return { host='meet.1122.academy'; get_option_string = function() return string.rep('s', 48); end }; end;
    require = function() return {
        is_admin = function(jid) return jid == 'focus@auth.meet.1122.academy'; end;
        internal_room_jid_match_rewrite = function(value) return value; end;
        process_host_module = function(host, cb) cb({hook=function(_,name,fn)if host:match('^avmoderation') then av_hooks[name]=fn;else end_hooks[name]=fn;end;end}); end;
        get_room_by_name_and_subdomain = function() return _G.test_room; end;
    }; end;
    send = function(_, stanza) outbound[#outbound+1]=stanza; end;
    fire_event = function() end;
    hook = function(_, name, callback) hooks[name] = callback; end;
    add_timer = function(_, seconds, callback) if seconds == 1 then recurring = callback; end; end;
    log = function(_, level, message) logs[#logs + 1] = {level, message}; end;
};
dofile('/plugin/mod_meet_portal.lua');
local st = require 'util.stanza';
local occupants = {};
local room = { jid = 'portal-test@muc.meet.1122.academy';each_occupant=function()local n=0;return function()n=n+1;if occupants[n] then return n,occupants[n];end;end;end; };
_G.test_room=room;
local user = { id = 'portal-guest:guest'; portal = true; moderator = false; name = 'Guest'; };
local denied = false;
local event = {room = room; occupant = {nick = room.jid .. '/guest'; bare_jid = 'guest@meet.1122.academy'};
    origin = {auth_token = 'test'; jitsi_meet_context_user = user; send = function() denied = true; end};
    stanza = st.presence({from='guest@meet.1122.academy',to=room.jid});};
assert(hooks['muc-occupant-pre-join'](event) == nil);
assert(not denied);
hooks['muc-occupant-joined'](event);
hooks['muc-occupant-left'](event);
local pending = json.decode(records.meet_portal_pending.json);
assert(#pending == 2 and pending[1].kind == 'joined' and pending[2].kind == 'left');
assert(pending[1].session == pending[2].session);
assert(#logs == 0);
recurring(); -- unavailable portal retains disk queue
assert(#json.decode(records.meet_portal_pending.json) == 2);
-- Reload reads both events back from disk and delivers them exactly as a batch.
dofile('/plugin/mod_meet_portal.lua');
online = true;
recurring();
local payload = sent[#sent].payload;
assert(#payload.events == 2 and #payload.occupants == 0);
assert(#json.decode(records.meet_portal_pending.json) == 0);
-- Campus identities cannot enter a portal room even with a valid campus token.
event.origin.jitsi_meet_context_user = {id='campus-user', moderator=false};
assert(hooks['muc-occupant-pre-join'](event) == true);
assert(denied);
-- Campus rooms never invoke portal authorization.
event.room.jid = 'campus-room@muc.meet.1122.academy';
local requests = #sent;
assert(hooks['muc-occupant-pre-join'](event) == nil);
assert(#sent == requests);
print('PASS: portal authorization, rapid leave serialization, durable retry and campus isolation');

-- A presentation authorizes admission but never grants participants audio.
event.room.jid='portal-test@muc.meet.1122.academy';
event.origin.jitsi_meet_context_user=user;
policy={presentation=true;qaEnabled=false};
occupants={
 {nick=room.jid..'/admin';bare_jid='admin@meet.1122.academy';jid='admin@meet.1122.academy/a';role='moderator'};
 {nick=room.jid..'/guest';bare_jid='guest@meet.1122.academy';jid='guest@meet.1122.academy/a';role='participant'};
 {nick=room.jid..'/focus';bare_jid='focus@auth.meet.1122.academy';jid='focus@auth.meet.1122.academy/f';role='moderator'};
};
assert(hooks['muc-occupant-pre-join'](event)==nil);
assert(room.av_moderation.audio[1]==room.jid..'/admin' and #room.av_moderation.audio==1);
assert(room.jitsiMetadata.startMuted.audio==true);
assert(#outbound==6); -- state and whitelist sent to admin, guest and focus
local state=json.decode(outbound[5]:get_child_text('json-message','http://jitsi.org/jitmeet'));
assert(state.enabled==true and state.mediaType=='audio');
local command=st.message({from='admin@meet.1122.academy/a'}):tag('av_moderation',{mediaType='audio';enable='false';});
assert(av_hooks['message/host']({origin={jitsi_web_query_room='portal-test'};stanza=command})==true);
local message_event={room=room;origin=event.origin;stanza=st.message({type='groupchat'}):body('bypass chat')};
assert(hooks['muc-occupant-groupchat'](message_event)==true);
assert(hooks['muc-private-message'](message_event)==false);
message_event.stanza=st.message():tag('json-message',{xmlns='http://jitsi.org/jitmeet'}):text('{}');
assert(hooks['muc-occupant-groupchat'](message_event)==nil); -- signalling preserved
policy={presentation=false;qaEnabled=false};
assert(hooks['muc-occupant-pre-join'](event)==nil);
assert(room.av_moderation.audio==nil and room.jitsiMetadata.startMuted.audio==false);
assert(hooks['muc-occupant-groupchat'](message_event)==nil);
print('PASS: server audio whitelist excludes guests, focus notified, native overrides/chat blocked, regular rooms restored');

-- Live role updates change MUC affiliation and refresh the audio whitelist.
local affiliations = {};
room.get_affiliation=function(_,bare)return affiliations[bare] or 'member';end;
room.set_affiliation=function(_,actor,bare,value)
    assert(actor==true);affiliations[bare]=value;
    for _,occupant in ipairs(occupants) do if occupant.bare_jid==bare then occupant.role=value=='owner' and 'moderator' or 'participant';end;end;
end;
policy={presentation=true;qaEnabled=false};
assert(hooks['muc-occupant-pre-join'](event)==nil);
hooks['muc-occupant-joined'](event);
local pending_events=json.decode(records.meet_portal_pending.json);
local session=pending_events[#pending_events].session;
server_roles={{session=session;moderator=true}};
recurring();
assert(user.moderator==true and affiliations[event.occupant.bare_jid]=='owner');
assert(#room.av_moderation.audio==2);
server_roles={{session=session;moderator=false}};
recurring();
assert(user.moderator==false and affiliations[event.occupant.bare_jid]=='member');
assert(#room.av_moderation.audio==1);
local grant={room=room;actor='admin@meet.1122.academy';affiliation='owner';previous_affiliation='member'};
hooks['muc-pre-set-affiliation'](grant);assert(grant.allowed==false);
local server_grant={room=room;actor=true;affiliation='owner';previous_affiliation='member'};
hooks['muc-pre-set-affiliation'](server_grant);assert(server_grant.allowed==nil);
local native_role={room=room;actor='admin@meet.1122.academy';role='moderator';occupant={role='participant'}};
hooks['muc-pre-set-role'](native_role);assert(native_role.allowed==false);
print('PASS: live co-admin assignment/removal changes server roles and audio whitelists; native grants blocked');

local ending=st.message():tag('end_conference');
assert(end_hooks['message/host']({stanza=ending;origin={jitsi_web_query_room='portal-test';jitsi_meet_context_user={id='portal-guest:guest';portal=true;moderator=true}}})==true);
assert(end_hooks['message/host']({stanza=ending;origin={jitsi_web_query_room='portal-test';jitsi_meet_context_user={id='portal-admin:test';portal=true;moderator=true}}})==nil);
print('PASS: only the meeting creator can use native end-conference commands');
