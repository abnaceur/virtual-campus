-- Enforce portal approval and record attendance from authenticated MUC events.
-- Campus rooms are deliberately outside the portal-* namespace and unchanged.
local http = require 'net.http';
local json = require 'util.json';
local array = require 'util.array';
local hashes = require 'util.hashes';
local async = require 'util.async';
local uuid = require 'util.uuid';
-- Use the disk manager used by mod_storage_internal, not the legacy shim that
-- forwards writes back to this component's default memory storage.
local datamanager = require 'core.storagemanager'.olddm;
local jid = require 'util.jid';
local st = require 'util.stanza';
local util = module:require 'util';
local parent = module:context('meet.1122.academy');
local secret = parent:get_option_string('app_secret');
assert(secret, 'meet_portal requires JWT authentication');
local key = hashes.hmac_sha256(secret, '1122-meet-events-v1', true);
-- The MUC component uses memory storage. Explicit disk storage keeps pending
-- attendance events under the existing persistent /config/data volume.
local saved = datamanager.load(nil, module.host, 'meet_portal_pending') or {};
local queue = json.decode(saved.json or '[]') or {};
local active = {};
local in_flight = false;
local function portal(room) return jid.node(room.jid):match('^portal%-') ~= nil; end
local function timestamp() return os.time() * 1000; end
local function post(operation, data, callback)
    local body = json.encode(data);
    local time = tostring(timestamp());
    local completed = false;
    local function finish(result)
        if completed then return; end
        completed = true;
        callback(result);
    end
    http.request('http://meet-portal:3004/internal/meet/' .. operation, {
        method = 'POST'; body = body;
        headers = {
            ['Content-Type'] = 'application/json';
            ['X-Meet-Time'] = time;
            ['X-Meet-Signature'] = hashes.hmac_sha256(key, time .. '.' .. body, true);
        };
    }, function(response, code)
        finish(code == 200 and json.decode(response) or nil);
    end);
    module:add_timer(5, function() finish(nil); end);
end
-- Use the same AV moderation protocol as the bundled component. Jicofo enforces
-- the audio whitelist at the bridge, so hiding controls is only a UX measure.
local av_host = 'avmoderation.' .. parent.host;
local function notify_audio(room, enabled, whitelist, actor)
    local rewrite = util.internal_room_jid_match_rewrite;
    local room_name = rewrite(room.jid);
    for _, occupant in room:each_occupant() do
        for _, body in ipairs({
            {type='av_moderation';room=room_name;enabled=enabled;mediaType='audio';actor=rewrite(actor)};
            {type='av_moderation';room=room_name;whitelists={audio=whitelist};mediaType='audio';};
        }) do
            module:send(st.message({from=av_host;to=occupant.jid;})
                :tag('json-message',{xmlns='http://jitsi.org/jitmeet'}):text(json.encode(body)):up());
        end
    end
end
local function apply_policy(room, policy, force)
    if not policy then return; end
    local previous = room.meet_portal_policy;
    room.meet_portal_policy = policy;
    if not policy.presentation and not (previous and previous.presentation) then return; end
    local whitelist = array();
    local actor = room.jid .. '/portal-admin';
    if policy.presentation then
        for _, occupant in room:each_occupant() do
            if occupant.role == 'moderator' and not util.is_admin(occupant.bare_jid) then
                whitelist:push(util.internal_room_jid_match_rewrite(occupant.nick));
                actor = occupant.nick;
            end
        end
        room.av_moderation = room.av_moderation or {};
        room.av_moderation.audio = whitelist;
        room.av_moderation_actors = room.av_moderation_actors or {};
        room.av_moderation_actors.audio = actor;
    elseif room.av_moderation then
        room.av_moderation.audio = nil;
        if room.av_moderation_actors then room.av_moderation_actors.audio = nil; end
    end
    room.jitsiMetadata = room.jitsiMetadata or {};
    room.jitsiMetadata.startMuted = room.jitsiMetadata.startMuted or {};
    room.jitsiMetadata.startMuted.audio = policy.presentation == true;
    if force or not previous or previous.presentation ~= policy.presentation then
        module:fire_event('room-metadata-changed', {room=room;});
        notify_audio(room,policy.presentation,whitelist,actor);
    end
end
-- Portal permissions are authoritative. Native moderator actions cannot disable
-- audio moderation or grant speaking exceptions in a presentation.
util.process_host_module(av_host, function(host_module)
    host_module:hook('message/host', function(e)
        local command = e.stanza:get_child('av_moderation');
        if not command or command.attr.mediaType ~= 'audio' or not e.origin or not e.origin.jitsi_web_query_room then return; end
        local room = util.get_room_by_name_and_subdomain(e.origin.jitsi_web_query_room,e.origin.jitsi_web_query_prefix);
        if room and portal(room) and room.meet_portal_policy and room.meet_portal_policy.presentation then
            return true;
        end
    end, 100);
end);
-- Co-admins cannot end the conference using native moderator commands.
util.process_host_module('endconference.' .. parent.host,function(host_module)
    host_module:hook('message/host',function(e)
        if not e.stanza:get_child('end_conference') or not e.origin or not e.origin.jitsi_web_query_room then return; end
        local room=util.get_room_by_name_and_subdomain(e.origin.jitsi_web_query_room,e.origin.jitsi_web_query_prefix);
        if room and portal(room) then
            local user=e.origin.jitsi_meet_context_user;
            local creator='portal-admin:' .. jid.node(room.jid):gsub('^portal%-','');
            if not user or user.portal~=true or user.id~=creator then return true; end
        end
    end,100);
end);
-- Meeting roles are managed by the portal creator. Reject native role grants
-- and demotions of hosts; server/token module operations use actor=true.
local function server_actor(actor)
    return actor == true or (type(actor)=='string' and util.is_admin(jid.bare(actor)));
end
module:hook('muc-pre-set-affiliation',function(e)
    if portal(e.room) and not server_actor(e.actor) and
        (e.affiliation=='owner' or e.affiliation=='admin' or e.previous_affiliation=='owner' or e.previous_affiliation=='admin') then
        e.allowed=false;
    end
end,100);
module:hook('muc-pre-set-role',function(e)
    if portal(e.room) and not server_actor(e.actor) and
        (e.role=='moderator' or e.occupant.role=='moderator') then e.allowed=false; end
end,100);
-- Presentation questions use the portal's authenticated, admin-gated Q&A.
-- Block native public/private chat bodies while preserving meeting signalling.
local function native_message_blocked(e)
    return portal(e.room) and e.room.meet_portal_policy and e.room.meet_portal_policy.presentation
        and e.stanza:get_child('body') ~= nil;
end
module:hook('muc-occupant-groupchat', function(e)
    if native_message_blocked(e) then
        e.origin.send(st.error_reply(e.stanza,'auth','forbidden','Use the Q&A panel when the administrator opens messaging.'));
        return true;
    end
end, 100);
module:hook('muc-private-message', function(e)
    if native_message_blocked(e) then return false; end
end, 100);
local function persist()
    -- Serialize as JSON so repeated user tables in joined/left events are safe.
    local ok, written = pcall(datamanager.store, nil, module.host, 'meet_portal_pending', { json = json.encode(queue) });
    if not ok or not written then module:log('error', 'Unable to persist portal attendance queue'); end
end
local function event(record, kind)
    queue[#queue + 1] = { session = record.session; room = record.room; user = record.user; kind = kind; at = timestamp(); };
    persist();
end
module:hook('muc-occupant-pre-join', function(e)
    if not portal(e.room) or util.is_admin(e.occupant.bare_jid) then return; end
    local user = e.origin.jitsi_meet_context_user;
    local allowed = false;
    if e.origin.auth_token and user and user.portal == true then
        local wait, done = async.waiter();
        post('authorize', { room = jid.node(e.room.jid); user = user; }, function(result)
            allowed = result and result.allowed == true;
            if allowed then apply_policy(e.room, result.policy, false); end
            done();
        end);
        wait();
    end
    if not allowed then
        e.origin.send(st.error_reply(e.stanza, 'cancel', 'not-allowed', 'Administrator approval is required or this meeting has ended.'));
        return true;
    end
end, 90);
module:hook('muc-occupant-joined', function(e)
    if portal(e.room) then apply_policy(e.room,e.room.meet_portal_policy,true); end
    if not portal(e.room) or util.is_admin(e.occupant.bare_jid) then return; end
    local user = e.origin and e.origin.jitsi_meet_context_user;
    if not user or user.portal ~= true then return; end
    local record = { session = uuid.generate(); room = jid.node(e.room.jid); user = user;
        joined = timestamp(); muc = e.room; bare_jid = e.occupant.bare_jid; };
    active[e.occupant.nick] = record;
    event(record, 'joined');
end);
module:hook('muc-occupant-left', function(e)
    local record = active[e.occupant.nick];
    if record then
        event(record, 'left');
        active[e.occupant.nick] = nil;
    end
end);
module:add_timer(1, function()
    if in_flight then return 3; end
    local events = array();
    for _, item in ipairs(queue) do events:push(item); end
    local occupants = array();
    for _, record in pairs(active) do
        occupants:push({ session = record.session; room = record.room; user = record.user; joined = record.joined; });
    end
    in_flight = true;
    local count = #queue;
    post('sync', { events = events; occupants = occupants; }, function(result)
        in_flight = false;
        if not result then return; end
        for _ = 1, count do table.remove(queue, 1); end
        if count > 0 then persist(); end
        local roles = {};
        for _, role in ipairs(result.roles or {}) do roles[role.session] = role.moderator; end
        local roles_changed = {};
        for _, record in pairs(active) do
            local moderator = roles[record.session];
            if moderator ~= nil then
                local affiliation = moderator and 'owner' or 'member';
                if record.user.moderator ~= moderator or record.muc:get_affiliation(record.bare_jid) ~= affiliation then
                    record.user.moderator = moderator;
                    record.muc:set_affiliation(true,record.bare_jid,affiliation);
                    roles_changed[record.room] = true;
                end
            end
        end
        local policies = {};
        for _, policy in ipairs(result.policies or {}) do policies[policy.room] = policy; end
        local updated = {};
        for _, record in pairs(active) do
            if not updated[record.room] then
                apply_policy(record.muc, policies[record.room], roles_changed[record.room] == true);
                updated[record.room] = true;
            end
        end
        local revoke = {};
        for _, session in ipairs(result.revoke or {}) do revoke[session] = true; end
        local kicked = {};
        for _, record in pairs(active) do
            if revoke[record.session] then kicked[#kicked + 1] = record; end
        end
        for _, record in ipairs(kicked) do
            record.muc:set_affiliation(true, record.bare_jid, 'outcast', 'Meeting ended or access revoked');
        end
    end);
    return 3;
end);
function module.save() return { active = active; queue = queue; }; end
function module.restore(data) active = data.active or {}; queue = data.queue or queue; end
