-- MH Wilds Timeline: logs hunts, damage, kills, carts and distance for the local dashboard.
-- Writes JSON lines to <game>/reframework/data/mhwilds_timeline/events-YYYY-MM.jsonl.
-- Read-only towards the game: it only hooks and reads, never changes anything.
-- Every hook and read is guarded: a name the game renamed disables that one stat and is
-- logged as an "err" event (shown on the dashboard) instead of breaking the script.

local VERSION = "0.5.3"
local DIR = "mhwilds_timeline/"
local FLUSH_SECS = 5        -- damage buffers -> file
local MOVE_SECS = 10        -- distance buffer -> file
local HB_SECS = 30          -- heartbeat
local HEAT_SECS = 30        -- time-per-place buffer -> file
local HEAT_CELL = 4         -- metres per heat map cell
local AFK_SECS = 120        -- standing still longer than this stops counting for the heat map
local MAX_STEP = 60         -- metres per position sample above this = teleport/loading, ignored

local enabled = true
local status = { hooks = {}, errors = {}, last = {}, counts = { dealt = 0, taken = 0, foot = 0, mount = 0, kills = 0, small = 0, carts = 0, loot = 0 } }

-- ------------------------------------------------------------ output
local function now() return os.time() end

local function write(ev)
    if not enabled then return end
    ev.t = ev.t or now()
    local ok, line = pcall(json.dump_string, ev)
    if not ok or not line then return end
    local f = io.open(DIR .. "events-" .. os.date("%Y-%m") .. ".jsonl", "a")
    if f then
        f:write(line .. "\n")
        f:close()
    end
    table.insert(status.last, 1, os.date("%H:%M:%S") .. " " .. ev.e .. (ev.name and (" " .. tostring(ev.name)) or ""))
    if #status.last > 12 then table.remove(status.last) end
end

local function report(tag, err)
    local e = status.errors[tag]
    if not e then
        e = { n = 0, msg = tostring(err) }
        status.errors[tag] = e
    end
    e.n = e.n + 1
    e.msg = tostring(err)
    if e.n <= 2 then write({ e = "err", msg = tag .. ": " .. tostring(err) }) end
end

write({ e = "boot", v = VERSION })   -- first, so hook errors below land in this launch

local function try(tag, fn, ...)
    local ok, a, b, c = pcall(fn, ...)
    if not ok then
        report(tag, a)
        return nil
    end
    return a, b, c
end

-- ------------------------------------------------------------ sdk helpers
local T = sdk.find_type_definition

-- safe: a missing method/field gives nil (the diag record and the UI show which reads work)
local function call(obj, name, ...)
    if type(obj) ~= "userdata" and type(obj) ~= "table" then return nil end
    local ok, v = pcall(obj.call, obj, name, ...)
    if ok then return v end
    return nil
end

local function field(obj, name)
    if type(obj) ~= "userdata" and type(obj) ~= "table" then return nil end
    local ok, v = pcall(obj.get_field, obj, name)
    if ok then return v end
    return nil
end

local function addr(obj)
    if not obj then return nil end
    local ok, a = pcall(obj.get_address, obj)
    return ok and a or nil
end

local function elem(arr, i)
    local ok, v = pcall(arr.get_element, arr, i)
    if ok and v ~= nil then return v end
    ok, v = pcall(arr.call, arr, "get_Item", i)
    if ok then return v end
    return nil
end

-- enum value -> name, from the type's static fields
local enum_cache = {}
local function enum_names(tname)
    if enum_cache[tname] then return enum_cache[tname] end
    local map = {}
    local td = T(tname)
    if td then
        for _, f in ipairs(td:get_fields()) do
            if f:is_static() then
                local ok, v = pcall(f.get_data, f, nil)
                if ok and type(v) == "number" then map[v] = f:get_name() end
            end
        end
    end
    enum_cache[tname] = map
    return map
end

local function enum_value(tname, name)
    for v, n in pairs(enum_names(tname)) do
        if n == name then return v end
    end
    return nil
end

-- number out of a plain number or a boxed enum/integer (array elements can come back boxed)
local function numval(v)
    if type(v) == "number" then return v end
    if v == nil then return nil end
    for _, n in ipairs({ "value__", "m_value", "Value" }) do
        local x = field(v, n)
        if type(x) == "number" then return x end
    end
    return nil
end

-- GUID -> English text
local msg_get = nil
local function text(guid)
    if guid == nil then return nil end
    if type(guid) == "string" then return guid end
    if not msg_get then
        local td = T("via.gui.message")
        msg_get = td and td:get_method("get(System.Guid, via.Language)")
        if not msg_get then return nil end
    end
    local ok, s = pcall(msg_get.call, msg_get, nil, guid, 1)   -- via.Language 1 = English
    if not ok or type(s) ~= "string" or s == "" or s:find("#Rejected#", 1, true) then return nil end
    s = s:gsub("<[^>]*>", ""):gsub("^%s+", ""):gsub("%s+$", "")
    if s == "" then return nil end
    return s
end

-- ------------------------------------------------------------ game reads
local function master_info()
    local pm = sdk.get_managed_singleton("app.PlayerManager")
    return pm and call(pm, "getMasterPlayer")
end

local function master_char()
    return call(master_info(), "get_Character")
end

local master_go_addr = nil   -- refreshed every frame
local function refresh_master()
    master_go_addr = addr(call(master_char(), "get_GameObject"))
end

-- monster name from an app.cEnemyContext (cached per context object)
local name_cache = {}
local enemy_name_static = nil
local function enemy_name(em)
    if not em then return nil, nil end
    local key = addr(em)
    local c = key and name_cache[key]
    if c then return c.name, c.large end
    local id = call(em, "get_EmID")
    local role = call(em, "get_RoleID")
    local legend = call(em, "get_LegendaryID")
    local large = call(em, "get_IsBoss")
    local name = nil
    local def = T("app.EnemyDef")
    if def then
        if not enemy_name_static then enemy_name_static = def:get_method("NameString") end
        if enemy_name_static and id ~= nil and role ~= nil and legend ~= nil then
            local ok, s = pcall(enemy_name_static.call, enemy_name_static, nil, id, role, legend)
            if ok and type(s) == "string" and s ~= "" and not s:find("#Rejected#", 1, true) then name = s:gsub("<[^>]*>", "") end
        end
        if not name and id ~= nil then
            local m = def:get_method("EnemyName(app.EnemyDef.ID)")
            if m then
                local ok, g = pcall(m.call, m, nil, id)
                if ok then name = text(g) end
            end
        end
    end
    if not name and id ~= nil then name = enum_names("app.EnemyDef.ID")[id] or ("EM " .. tostring(id)) end
    if key and name then name_cache[key] = { name = name, large = large ~= false } end
    return name, large ~= false
end

local WEAPON_FALLBACK = {
    LONG_SWORD = "Great Sword", SHORT_SWORD = "Sword & Shield", TWIN_SWORD = "Dual Blades", TACHI = "Long Sword",
    HAMMER = "Hammer", WHISTLE = "Hunting Horn", LANCE = "Lance", GUN_LANCE = "Gunlance", SLASH_AXE = "Switch Axe",
    CHARGE_AXE = "Charge Blade", ROD = "Insect Glaive", BOW = "Bow", HEAVY_BOWGUN = "Heavy Bowgun", LIGHT_BOWGUN = "Light Bowgun",
}
local function weapon_name(char)
    local wt = call(char, "get_WeaponType")
    if wt == nil then return nil end
    local util = T("app.WeaponUtil")
    local m = util and util:get_method("getWeaponTypeName(app.WeaponDef.TYPE)")
    if m then
        local ok, g = pcall(m.call, m, nil, wt)
        local s = ok and text(g)
        if s then return s end
    end
    local n = enum_names("app.WeaponDef.TYPE")[wt]
    return n and (WEAPON_FALLBACK[n] or n) or tostring(wt)
end

local function hunter_health(char)
    local hm = call(call(char, "get_HunterHealth"), "get_HealthMgr")
    if not hm then return nil, nil end
    return call(hm, "get_Health"), call(hm, "get_MaxHealth")
end

-- ------------------------------------------------------------ buffers
local dealt = {}            -- name -> {n, sum, max, large}
local taken = { n = 0, sum = 0, max = 0 }
local last_attacker = { name = nil, at = 0 }
local move = { foot = 0, mount = 0 }
local here = { x = nil, y = nil, z = nil, st = nil }   -- latest position of the hunter (world metres) and stage code
local function coord(v) return v and math.floor(v * 10 + 0.5) / 10 or nil end
local recent_hits = {}      -- monster name -> os.clock() of the master's last hit on it

local function flush_damage()
    for name, d in pairs(dealt) do
        write({ e = "dealt", to = name, n = d.n, sum = math.floor(d.sum * 10 + 0.5) / 10, max = d.max, large = d.large })
    end
    dealt = {}
    if taken.n > 0 then
        local hp, hpmax = hunter_health(master_char())
        write({ e = "taken", n = taken.n, sum = math.floor(taken.sum * 10 + 0.5) / 10, max = taken.max,
                from = (os.clock() - last_attacker.at < 3) and last_attacker.name or nil, hp = hp, hpMax = hpmax })
        taken = { n = 0, sum = 0, max = 0 }
    end
end

local function flush_move()
    if move.foot + move.mount >= 0.5 then
        write({ e = "move", foot = math.floor(move.foot * 10 + 0.5) / 10, mount = math.floor(move.mount * 10 + 0.5) / 10 })
    end
    move = { foot = 0, mount = 0 }
end

local flush_loot -- forward (loot section below)
local flush_heat -- forward (per frame section)

local function flush_all()
    flush_damage()
    flush_move()
    if flush_loot then pcall(flush_loot) end
    if flush_heat then pcall(flush_heat) end
end

-- ------------------------------------------------------------ hooks
local function hook(tname, mname, pre, post)
    local ok, err = pcall(function()
        local td = T(tname)
        if not td then error("type not found") end
        local m = td:get_method(mname)
        if not m then error("method not found") end
        sdk.hook(m, function(args)
            if enabled then
                local ok2, e2 = pcall(pre, args)
                if not ok2 then report(tname .. ":" .. mname, e2) end
            end
        end, post or function(retval) return retval end)
    end)
    table.insert(status.hooks, { name = tname .. ":" .. mname, ok = ok, err = (not ok) and tostring(err) or nil })
    if not ok then report("hook " .. tname .. ":" .. mname, err) end
end

-- damage the local player deals (FinalDamage as shown by the hit numbers)
hook("app.cEnemyStockDamage.mcEnemyHitMarkManager", "playHitMarkEffect(app.cEnemyStockDamage.cCalcDamage, app.HitInfo)", function(args)
    local calc = sdk.to_managed_object(args[3])
    local hit = sdk.to_managed_object(args[4])
    if not calc or not hit or not master_go_addr then return end
    local owner = call(hit, "getActualAttackOwner")
    if addr(owner) ~= master_go_addr then return end
    local dmg = field(calc, "FinalDamage")
    if type(dmg) ~= "number" or dmg <= 0 then return end
    local target = call(hit, "get_DamageOwner")
    local enemy = target and target:call("getComponent(System.Type)", sdk.typeof("app.EnemyCharacter"))
    local em = enemy and field(field(enemy, "_Context"), "_Em")
    local name, large = enemy_name(em)
    name = name or "Unknown"
    local d = dealt[name]
    if not d then
        d = { n = 0, sum = 0, max = 0, large = large }
        dealt[name] = d
    end
    d.n = d.n + 1
    d.sum = d.sum + dmg
    if dmg > d.max then d.max = math.floor(dmg * 10 + 0.5) / 10 end
    recent_hits[name] = os.clock()
    status.counts.dealt = status.counts.dealt + dmg
end)

-- who hit the local player (the amount comes from the health drop, see on_frame)
hook("app.HunterCharacter", "evHit_Damage(app.HitInfo)", function(args)
    local this = sdk.to_managed_object(args[2])
    if not this or not call(this, "get_IsMaster") then return end
    local hit = sdk.to_managed_object(args[3])
    local owner = hit and call(hit, "getActualAttackOwner")
    local enemy = owner and owner:call("getComponent(System.Type)", sdk.typeof("app.EnemyCharacter"))
    local em = enemy and field(field(enemy, "_Context"), "_Em")
    last_attacker.name = em and enemy_name(em) or nil
    last_attacker.at = os.clock()
end)

-- quests
local quest = { active = false, ending = nil, closed = false }   -- closed: result written, game still in the post-quest minute

-- plain list out of a game array or List<T> (count first: get_size on a non-array is its size in bytes)
local function items(list, max)
    local out = {}
    if list == nil or type(list) == "number" then return out end
    local n = numval(call(list, "get_Count")) or numval(call(list, "get_Length"))
    if not n then
        local ok, v = pcall(function() return list:get_size() end)
        n = ok and type(v) == "number" and v or 0
    end
    for i = 0, math.min(n, max) - 1 do
        local v = elem(list, i)
        if v ~= nil then out[#out + 1] = v end
    end
    return out
end

local function em_id_name(id)
    local en = enum_names("app.EnemyDef.ID")[id]
    if id < 0 or en == "INVALID" or en == "MAX" then return nil end
    local def = T("app.EnemyDef")
    local m = def and def:get_method("EnemyName(app.EnemyDef.ID)")
    local ok, g = nil, nil
    if m then ok, g = pcall(m.call, m, nil, id) end
    return (ok and text(g)) or en
end

local function static_call(tname, sig, ...)
    local td = T(tname)
    local m = td and td:get_method(sig)
    if not m then return nil end
    local ok, v = pcall(m.call, m, nil, ...)
    if ok then return v end
    return nil
end

-- Target monsters of the running quest -> list of { name }, and which read gave them:
--   boss = the live target monsters (exact names, "Alpha Doshaguma"; empty until they are loaded)
--   set  = the quest's monster ids, one = the quest's first target id (species names, known at departure)
-- (first two as in Diegoeyza/HunterPie_Analytics, checked there in game)
local function quest_targets()
    local out, seen = {}, {}
    local function add(name)
        if name and not seen[name] then seen[name] = true; out[#out + 1] = { name = name } end
    end
    for _, key in ipairs(items(static_call("app.QuestUtil", "getActiveQuestTargetBossList()"), 8)) do
        local enemy = static_call("app.TargetAccessKeyUtil", "getEnemyCharacter(app.TARGET_ACCESS_KEY, System.Boolean)", key, true)
        local em = field(field(enemy, "_Context"), "_Em")
        if em then add((enemy_name(em))) end
    end
    if #out > 0 then return out, "boss" end
    local mm = sdk.get_managed_singleton("app.MissionManager")
    local dir = call(mm, "get_QuestDirector")
    for _, v in ipairs(items(call(dir, "getActiveEmSet_EmIDs"), 8)) do
        local id = numval(v)
        if id then add(em_id_name(id)) end
    end
    if #out > 0 then return out, "set" end
    local data = call(mm, "get_ActiveQuestData") or call(dir, "get_QuestData")
    local id = numval(call(data, "getTargetEmId")) or numval(call(data, "getTargetEmId", 0))
    if id then add(em_id_name(id)) end
    return out, #out > 0 and "one" or nil
end

local function quest_info()
    local mm = sdk.get_managed_singleton("app.MissionManager")
    local data = call(call(mm, "get_QuestDirector"), "get_QuestData")
    local name = nil
    local title = data and call(data, "get_TitleText")
    if title ~= nil then
        name = text(title)
        if not name then
            local mu = T("app.MessageUtil")
            local m = mu and mu:get_method("createMessage")
            if m then
                local ok, s = pcall(m.call, m, nil, title)
                if ok and type(s) == "string" and s ~= "" then name = s:gsub("<[^>]*>", "") end
            end
        end
    end
    local kind = nil
    local mt = data and call(data, "get_MissionType")
    if mt ~= nil then kind = enum_names("app.MissionTypeList.TYPE")[mt] end
    if data and call(data, "isArenaQuest") then kind = "ARENA" end
    local targets, src = quest_targets()
    return name, kind and kind:lower() or "quest", targets, src
end

local function start_quest()
    if quest.active then return end
    flush_all()
    quest.active = true
    quest.closed = false
    quest.ending = nil
    local name, kind, targets, src = quest_info()
    quest.targets, quest.target_src, quest.target_at = targets, src, os.clock() + 4
    write({ e = "quest_start", name = name or "Quest", kind = kind, targets = targets, src = src })
end

-- The target monsters load after departure (a second one maybe much later): look again every 10 s and log changes.
local function target_poll()
    if not quest.active or quest.ending or os.clock() < (quest.target_at or 0) then return end
    quest.target_at = os.clock() + 10
    local found, src = quest_targets()
    if #found == 0 then return end
    if quest.target_src == "boss" and src ~= "boss" then return end   -- exact names stay
    local list, seen, new = {}, {}, src ~= quest.target_src
    if not new then                                                   -- same read: only add (a slain target may drop out)
        for _, x in ipairs(quest.targets) do seen[x.name] = true; list[#list + 1] = x end
    end
    for _, x in ipairs(found) do
        if not seen[x.name] then seen[x.name] = true; list[#list + 1] = x; new = true end
    end
    if not new then return end
    quest.targets, quest.target_src = list, src
    write({ e = "targets", targets = list, src = src })
end

local kill_poll -- forward

local function end_quest(result)
    if not quest.active then return end
    quest.active = false
    quest.closed = true
    quest.ending = nil
    pcall(kill_poll)          -- the final kill/capture belongs to this quest
    flush_all()
    write({ e = "quest_end", result = result })
end

hook("app.cQuestPlaying", "enter()", function() quest.closed = false; start_quest() end)
-- clear/fail: write the result 2 s later, so the kill that ended the quest is logged first
local loot_reward = { till = 0, started = false }   -- after a clear, item box gains = quest rewards
hook("app.cQuestClear", "enter()", function()
    loot_reward.till, loot_reward.started = os.clock() + 600, false
    if quest.active then quest.ending = { result = "clear", at = os.clock() + 2 } end
end)
hook("app.cQuestFailed", "enter()", function() if quest.active then quest.ending = { result = "fail", at = os.clock() + 2 } end end)

-- ------------------------------------------------------------ polling
local enemies = {}   -- context address -> {done = bool}
local log_soon = 0    -- until this time the game's hunt log is read every 5 s (after a large kill) instead of every 60 s

kill_poll = function()
    local em_mgr = sdk.get_managed_singleton("app.EnemyManager")
    local cats = field(em_mgr, "_EnemyListByCategory")
    if not cats then return end
    local seen = {}
    for cat = 0, 1 do                       -- 0 = large (BOSS), 1 = small (ZAKO)
        local list = elem(cats, cat)
        local count = field(list, "_Count") or 0
        local arr = field(list, "_Array")
        for i = 0, count - 1 do
            local info = arr and elem(arr, i)
            if info and call(info, "get_CharacterValid") and call(info, "get_ContextValid") then
                local browser = call(info, "get_Browser")
                local em, died, captured = nil, nil, nil
                if browser then
                    em = call(browser, "get_EmContext")
                    died, captured = call(browser, "get_IsDie"), call(browser, "get_IsCapture")
                end
                if not em or died == nil then   -- newer route (RPG mod, 12/2026)
                    em = em or call(call(info, "get_Context"), "get_Em")
                    died = call(call(call(info, "get_Character"), "get_HealthMgr"), "get_IsDead")
                    captured = call(field(em, "Capture"), "get_IsCapture")
                end
                local key = addr(em)
                if key then
                    seen[key] = true
                    local st = enemies[key]
                    if not st then
                        st = { done = died or captured }   -- already dead when first seen: not ours
                        enemies[key] = st
                    end
                    if not st.done and (died or captured) then
                        st.done = true
                        local name, large = enemy_name(em)
                        large = (cat == 0) and large ~= false
                        local hit_at = name and recent_hits[name]
                        -- count it when you hit it lately, or (large) when it fell during your quest
                        local ours = hit_at and (os.clock() - hit_at < (large and 300 or 60))
                        if large and quest.active then ours = true end
                        if ours then
                            if large then
                                flush_damage()
                                -- size (percent of the base size) and crown at the kill (0 none, 1 mini, 2 silver, 3 gold)
                                local size = call(em, "getModelScale_Boss")
                                local crown = call(browser, "checkCrownType")
                                if crown == nil then crown = call(call(em, "get_Browser"), "checkCrownType") end
                                write({ e = "kill", name = name, how = captured and "capture" or "slay", large = true,
                                        size = type(size) == "number" and math.floor(size * 100 + 0.5) / 100 or nil,
                                        st = here.st, x = coord(here.x), y = coord(here.y), z = coord(here.z),
                                        crown = ({ [1] = "mini", [2] = "silver", [3] = "gold" })[crown] })
                                status.counts.kills = status.counts.kills + 1
                                log_soon = os.clock() + 90
                            else
                                write({ e = "kill", name = name, large = false })
                                status.counts.small = status.counts.small + 1
                            end
                        end
                    end
                end
            end
        end
    end
    for k in pairs(enemies) do
        if not seen[k] then enemies[k] = nil end
    end
end

local hunter_seen = {}
local function hunter_poll()
    local info = master_info()
    local char = call(info, "get_Character")
    if not char then return end
    local name = call(call(call(info, "get_ContextHolder"), "get_Pl"), "get_PlayerName")
    local hr = nil
    local bp = T("app.BasicParamUtil")
    local m = bp and bp:get_method("getHunterRank")
    if m then
        local ok, v = pcall(m.call, m, nil)
        if ok and type(v) == "number" then hr = v end
    end
    local weapon = weapon_name(char)
    if weapon == nil or weapon == "INVALID" then return end   -- still loading
    local _, hpmax = hunter_health(char)
    if name ~= hunter_seen.name or hr ~= hunter_seen.hr or weapon ~= hunter_seen.weapon then
        hunter_seen = { name = name, hr = hr, weapon = weapon }
        write({ e = "hunter", name = name, hr = hr, weapon = weapon, hpMax = hpmax })
    end
end

local stage_seen = { id = nil, base = nil }
local stage_name_m = nil
local function stage_poll()
    local fm = sdk.get_managed_singleton("app.MasterFieldManager")
    local st = call(fm, "get_CurrentStage")
    if st == nil or enum_names("app.FieldDef.STAGE")[st] == "INVALID" then return end   -- loading screen
    local base = call(master_char(), "get_IsInLifeArea") and true or false
    here.st = enum_names("app.FieldDef.STAGE")[st] or tostring(st)
    if st == stage_seen.id and base == stage_seen.base then return end
    stage_seen = { id = st, base = base }
    local name = nil
    if not stage_name_m then
        local mu = T("app.GUIUtilApp.MapUtil")
        stage_name_m = mu and mu:get_method("getStageFullName(app.FieldDef.STAGE, System.Guid)")
    end
    if stage_name_m then
        local g = ValueType.new(T("System.Guid"))
        local ok = pcall(stage_name_m.call, stage_name_m, nil, st, g:address())
        if ok then name = text(g) end
    end
    local id = enum_names("app.FieldDef.STAGE")[st] or tostring(st)
    write({ e = "stage", id = id, name = name or id, base = base })
end

local quest_poll_m = nil
local function quest_poll()
    local mm = sdk.get_managed_singleton("app.MissionManager")
    if not mm then return end
    local active = call(mm, "get_IsActiveQuest")
    if active and not quest.active and not quest.closed then
        start_quest()                          -- fallback if the cQuestPlaying hook missed it
    elseif active == false then
        if quest.active then
            end_quest(quest.ending and quest.ending.result or "abandon")   -- gone without clear/fail = abandoned or returned
        end
        quest.closed = false
    end
end

-- ------------------------------------------------------------ loot
-- Items entering the pouch or the item box. Every change goes through cItemParam (save data):
-- changeItemPouchNum(id, amount, POUCH_CHANGE_TYPE) and changeItemBoxNum(id, amount). Moving items between
-- pouch and box shows up as minus on one side and plus on the other, so every 5 s gains are netted against
-- decreases of the same item on the other side; what is left was really gained.
-- Applying an item loadout first puts the whole pouch into the box, and that emptying of the pouch does not go
-- through changeItemPouchNum. So the pouch contents are read at every flush too, and an item never counts for more
-- than pouch + box together really grew.
-- Source: "reward" = into the item box shortly after a quest clear, "town" = in a life area (shop, crafting,
-- trades), else "field" (gathered, carved, captured, picked up).
local loot = { gain = { pouch = {}, box = {} }, minus = { pouch = {}, box = {} }, dbg = {}, dbg_left = 40 }
local SRC_ORDER = { "town", "field", "reward" }

local function s16(v)
    local a = sdk.to_int64(v) & 0xFFFF
    if a >= 0x8000 then a = a - 0x10000 end
    return a
end

local function loot_src(where)
    local c = os.clock()
    if where == "box" and c < loot_reward.till then
        if not loot_reward.started then   -- rewards arrive in one go: close the window shortly after
            loot_reward.started = true
            loot_reward.till = math.min(loot_reward.till, c + 15)
        end
        return "reward"
    end
    return stage_seen.base and "town" or "field"
end

local function loot_change(where, args, ct)
    local id = sdk.to_int64(args[3]) & 0xFFFFFFFF
    local n = s16(args[4])
    if id == 0 or id >= 0x7FFFFFFF or n == 0 then return end
    if loot.dbg_left > 0 then   -- first changes per launch, for checking the change types (file only)
        loot.dbg_left = loot.dbg_left - 1
        table.insert(loot.dbg, { w = where, id = id, n = n, ct = ct, q = quest.active, base = stage_seen.base })
    end
    if n > 0 then
        local src = loot_src(where)
        local g = loot.gain[where][id]
        if not g then g = {}; loot.gain[where][id] = g end
        g[src] = (g[src] or 0) + n
    else
        loot.minus[where][id] = (loot.minus[where][id] or 0) - n
    end
end

hook("app.savedata.cItemParam", "changeItemPouchNum(app.ItemDef.ID, System.Int16, app.savedata.cItemParam.POUCH_CHANGE_TYPE)", function(args)
    loot_change("pouch", args, sdk.to_int64(args[5]) & 0xFFFFFFFF)
end)
hook("app.savedata.cItemParam", "changeItemBoxNum(app.ItemDef.ID, System.Int16)", function(args)
    loot_change("box", args, nil)
end)

local item_names = {}
local function item_name(id)
    if item_names[id] then return item_names[id] end
    local def = T("app.ItemDef")
    local nm = nil
    local m = def and def:get_method("NameString(app.ItemDef.ID)")
    if m then
        local ok, s = pcall(m.call, m, nil, id)
        if ok and type(s) == "string" and s ~= "" then nm = s end
    end
    if not nm then
        m = def and def:get_method("Name(app.ItemDef.ID)")
        if m then
            local ok, g = pcall(m.call, m, nil, id)
            nm = ok and text(g) or nil
        end
    end
    if nm then
        nm = nm:gsub("<[^>]*>", ""):gsub("^%s+", ""):gsub("%s+$", "")
        if nm ~= "" and not nm:find("Rejected", 1, true) then
            item_names[id] = nm
            return nm
        end
    end
    return enum_names("app.ItemDef.ID")[id] or ("Item " .. id)
end

-- item id -> amount in the pouch right now; nil when the save data cannot be read
local function pouch_counts()
    local save = call(sdk.get_managed_singleton("app.SaveDataManager"), "getCurrentUserSaveData")
    local arr = save and field(field(save, "_Item"), "_PouchItem")
    if not arr then return nil end
    local okn, n = pcall(arr.get_size, arr)
    if not okn or not n then return nil end
    local out = {}
    for i = 0, n - 1 do
        local w = elem(arr, i)
        local num = w and field(w, "Num")
        if type(num) == "number" and num > 0 then
            local id = call(w, "get_ItemId") or field(w, "ItemId")
            if type(id) == "number" and id > 0 then out[id] = (out[id] or 0) + num end
        end
    end
    return out
end

local pouch_last = nil   -- pouch at the previous flush
flush_loot = function()
    local okp, pouch_now = pcall(pouch_counts)
    if not okp then pouch_now = nil end
    local pouch_was = pouch_last
    pouch_last = pouch_now
    if #loot.dbg > 0 then
        local cts = enum_names("app.savedata.cItemParam.POUCH_CHANGE_TYPE")
        for _, d in ipairs(loot.dbg) do d.ctName = d.ct and cts[d.ct] or nil end
        write({ e = "lootdbg", changes = loot.dbg })
        loot.dbg = {}
    end
    local out = {}
    local function net(where, other)
        for id, g in pairs(loot.gain[where]) do
            local m = loot.minus[other][id] or 0
            for _, src in ipairs(SRC_ORDER) do
                local v = g[src] or 0
                local take = math.min(v, m)
                v, m = v - take, m - take
                if v > 0 then
                    local o = out[id]
                    if not o then o = {}; out[id] = o end
                    o[src] = (o[src] or 0) + v
                end
            end
            loot.minus[other][id] = m
        end
    end
    -- how much pouch + box really grew; nil = unknown (pouch not readable, or an item the pouch list does not hold)
    local function grown(id)
        if not (pouch_was and pouch_now) or not (pouch_was[id] or pouch_now[id]) then return nil end
        local d = (pouch_now[id] or 0) - (pouch_was[id] or 0) - (loot.minus.box[id] or 0)
        for _, v in pairs(loot.gain.box[id] or {}) do d = d + v end
        return math.max(0, d)
    end
    local real = {}
    for _, where in ipairs({ "pouch", "box" }) do
        for id in pairs(loot.gain[where]) do real[id] = grown(id) end   -- before net() uses up the minus counts
    end
    net("pouch", "box")
    net("box", "pouch")
    for id, o in pairs(out) do
        if real[id] then
            local over = -real[id]
            for _, n in pairs(o) do over = over + n end
            for _, src in ipairs(SRC_ORDER) do
                local take = math.min(o[src] or 0, math.max(0, over))
                if take > 0 then
                    o[src], over = o[src] - take, over - take
                    if o[src] == 0 then o[src] = nil end
                end
            end
        end
    end
    loot.gain, loot.minus = { pouch = {}, box = {} }, { pouch = {}, box = {} }
    for id, o in pairs(out) do
        local name = item_name(id)
        for src, n in pairs(o) do
            write({ e = "loot", id = id, name = name, n = n, src = src })
            status.counts.loot = status.counts.loot + n
        end
    end
end

-- ------------------------------------------------------------ hunt log (the game's own field guide records)
-- Save data: cUserSaveParam._EnemyReport._Boss[] = cBossReportParam per large monster: FixedId (EnemyDef.ID_Fixed),
-- EnemyState (0 = not discovered), SlayingNum, CaptureNum, getHuntingNum(). Size records: static
-- EnemyReportUtil.getMinSize/getMaxSize(EnemyDef.ID) in percent; crown limits from EnemyManager setting
-- EmParamSize:getSizeData(ID). Written when it changes (checked every 60 s), so counts from before the logger show.
local log_last = nil
local function static_call(tname, sig, ...)
    local td = T(tname)
    local m = td and td:get_method(sig)
    if not m then return nil end
    local ok, v = pcall(m.call, m, nil, ...)
    return ok and v or nil
end
local fixed_to_id = {}
local function hunt_log()
    local save = call(sdk.get_managed_singleton("app.SaveDataManager"), "getCurrentUserSaveData")
    local rep = call(save, "get_EnemyReport") or field(save, "_EnemyReport")
    local bosses = call(rep, "get_Boss") or field(rep, "_Boss")
    if not bosses then return end
    local zako = call(rep, "get_Zako") or field(rep, "_Zako")   -- small monsters (same entry type)
    local fixed_names = enum_names("app.EnemyDef.ID_Fixed")
    local states = enum_names("app.EnemyReportState.STATE")
    local sizes = call(call(sdk.get_managed_singleton("app.EnemyManager"), "get_Setting"), "get_Size")
    local out = {}
    local lists = { { bosses, false }, { zako, true } }
    for _, pair in ipairs(lists) do
    local arr, small = pair[1], pair[2]
    local okn, n = false, nil
    if arr then okn, n = pcall(arr.get_size, arr) end
    for i = 0, (okn and n or 0) - 1 do
        local b = elem(arr, i)
        local state = b and field(b, "EnemyState")
        if state and state ~= 0 then
            local fixed = field(b, "FixedId")
            local em = fixed and fixed_names[fixed]
            local id = fixed_to_id[fixed]
            if id == nil and em then
                id = enum_value("app.EnemyDef.ID", em) or false
                fixed_to_id[fixed] = id
            end
            local rec = { fixed = fixed, em = em, state = states[state] or state, slain = field(b, "SlayingNum"),
                          captured = field(b, "CaptureNum"), hunted = call(b, "getHuntingNum"), small = small or nil }
            if id and small then
                rec.name = text(static_call("app.EnemyDef", "EnemyName(app.EnemyDef.ID)", id))
            elseif id then
                rec.name = text(static_call("app.EnemyDef", "EnemyName(app.EnemyDef.ID)", id))
                rec.min = static_call("app.EnemyReportUtil", "getMinSize(app.EnemyDef.ID)", id)
                rec.max = static_call("app.EnemyReportUtil", "getMaxSize(app.EnemyDef.ID)", id)
                local sd = call(sizes, "getSizeData", id)
                if sd then
                    rec.crownMini, rec.crownSilver, rec.crownGold = call(sd, "get_CrownSize_Small"), call(sd, "get_CrownSize_Big"), call(sd, "get_CrownSize_King")
                    rec.base = call(sd, "get_BaseSize")
                    rec.noCrown = call(sd, "get_IsDisableRandom") or nil
                end
            end
            table.insert(out, rec)
        end
    end
    end
    if #out == 0 then return end
    local ok, sig = pcall(json.dump_string, out)
    if ok and sig ~= log_last then
        log_last = sig
        write({ e = "huntlog", monsters = out })
    end
end

-- ------------------------------------------------------------ gear (for the Smithy page)
-- Worn gear from the live character (praydog TestWebAPI GetEquipment): PlayerManager master player
-- ContextHolder.Hunter.CreateInfo _WpType/_WpID/_ArmorSeriesID[5]/_ArmorUpgradeLevel[5]; names from the static
-- WeaponDef.Name(TYPE, Int32) and ArmorDef.Name(ARMOR_PARTS, SERIES). Item box/pouch: save _Item._BoxItem /
-- _PouchItem (cItemWork ItemId/ItemIdFixed, Num). Owned gear: save _Equip._EquipBox (cEquipWork Category_Gender
-- low byte 13 weapon, 0/1 armour; FreeVal0 = weapon type / armour series, FreeVal1 = weapon id / armour part).
-- Zenny: save _BasicData:getMoney(). Written when it changes (checked every 60 s).
local gear_last = nil
local weapon_names, armor_names = {}, {}
local function weapon_label(wt, wid)
    local key = tostring(wt) .. ":" .. tostring(wid)
    if weapon_names[key] == nil then
        weapon_names[key] = text(static_call("app.WeaponDef", "Name(app.WeaponDef.TYPE, System.Int32)", wt, wid)) or false
    end
    return weapon_names[key] or nil
end
local function armor_label(part, series)
    local key = tostring(part) .. ":" .. tostring(series)
    if armor_names[key] == nil then
        armor_names[key] = text(static_call("app.ArmorDef", "Name(app.ArmorDef.ARMOR_PARTS, app.ArmorDef.SERIES)", part, series)) or false
    end
    return armor_names[key] or nil
end
local function item_list(arr)
    local out = {}
    if not arr then return out end
    local okn, n = pcall(arr.get_size, arr)
    for i = 0, (okn and n or 0) - 1 do
        local w = elem(arr, i)
        local num = w and field(w, "Num")
        if type(num) == "number" and num > 0 then
            local id = call(w, "get_ItemId") or field(w, "ItemId")
            local nm = (type(id) == "number" and id > 0) and item_name(id) or nil
            if nm then out[nm] = (out[nm] or 0) + num end
        end
    end
    return out
end
local function gear_poll()
    local save = call(sdk.get_managed_singleton("app.SaveDataManager"), "getCurrentUserSaveData")
    if not save then return end
    local rec = { e = "gear" }
    -- worn
    local player = call(sdk.get_managed_singleton("app.PlayerManager"), "getMasterPlayer")
    local ci = call(call(call(player, "get_ContextHolder"), "get_Hunter"), "get_CreateInfo")
    if ci then
        local wt, wid = field(ci, "_WpType"), field(ci, "_WpID")
        if type(wt) == "number" and type(wid) == "number" then
            rec.weapon = { type = wt, typeName = enum_names("app.WeaponDef.TYPE")[wt], id = wid, name = weapon_label(wt, wid) }
        end
        local ser, lvl = field(ci, "_ArmorSeriesID"), field(ci, "_ArmorUpgradeLevel")
        rec.armor = {}
        for i = 0, 4 do
            local sv = ser and numval(elem(ser, i))
            if sv and sv > 0 then
                table.insert(rec.armor, { part = i, series = sv, name = armor_label(i, sv), level = lvl and numval(elem(lvl, i)) or nil })
            end
        end
    end
    -- item box + pouch
    local ip = field(save, "_Item")
    rec.box = item_list(ip and field(ip, "_BoxItem"))
    rec.pouch = item_list(ip and field(ip, "_PouchItem"))
    -- owned equipment
    local ep = field(save, "_Equip")
    local eb = ep and field(ep, "_EquipBox")
    local ow, oa = {}, {}
    local okn, n = false, nil
    if eb then okn, n = pcall(eb.get_size, eb) end
    for i = 0, (okn and n or 0) - 1 do
        local w = elem(eb, i)
        local cg = w and field(w, "Category_Gender")
        if type(cg) == "number" then
            local cat, f0, f1 = cg % 256, field(w, "FreeVal0"), field(w, "FreeVal1")
            if cat == 13 and type(f0) == "number" and type(f1) == "number" then
                local nm = weapon_label(f0, f1)
                if nm then ow[nm] = true end
            elseif (cat == 0 or cat == 1) and type(f0) == "number" and type(f1) == "number" and f0 > 0 then
                local nm = armor_label(f1, f0)
                if nm then oa[nm] = true end
            end
        end
    end
    -- worn armour, second way: _EquipIndex.Index[1..5] = equipment box positions (Diegoeyza linked-restock). The
    -- offset is not documented, so the one that gives five different armour parts is taken.
    if not rec.armor or #rec.armor == 0 then
        local idx = field(field(ep, "_EquipIndex"), "Index")
        for _, off in ipairs({ 0, -1, 1 }) do
            local list, seen, count = {}, {}, 0
            for slot = 1, 5 do
                local at = idx and numval(elem(idx, slot))
                local w = at and at >= 0 and at + off >= 0 and elem(eb, at + off) or nil
                local cg = w and numval(field(w, "Category_Gender"))
                local series, part = w and numval(field(w, "FreeVal0")), w and numval(field(w, "FreeVal1"))
                if cg and cg % 256 <= 1 and series and series > 0 and part and part >= 0 and part <= 4 and not seen[part] then
                    seen[part] = true
                    count = count + 1
                    table.insert(list, { part = part, series = series, name = armor_label(part, series) })
                end
            end
            if count > #(rec.armor or {}) then rec.armor = list end
            if count == 5 then break end
        end
    end
    rec.ownedWeapons, rec.ownedArmor = {}, {}
    for k in pairs(ow) do table.insert(rec.ownedWeapons, k) end
    for k in pairs(oa) do table.insert(rec.ownedArmor, k) end
    table.sort(rec.ownedWeapons); table.sort(rec.ownedArmor)
    rec.money = call(field(save, "_BasicData"), "getMoney")
    local ok, sig = pcall(json.dump_string, rec)
    if ok and sig ~= gear_last then
        gear_last = sig
        write(rec)
    end
end

-- ------------------------------------------------------------ endemic life + fish (Endemic Life page)
-- Same save block as the hunt log: _EnemyReport._Animal (endemic life) and _AnimalFishing (fish); entries have
-- FixedId and getCaptureNum() (Daniel7400 Achievement Progress Tracker, a_fish_ionado). Written when a count changes
-- (checked every 20 s); the server turns the differences into catches.
local life_last, life_dbg = nil, false
local function life_poll()
    local save = call(sdk.get_managed_singleton("app.SaveDataManager"), "getCurrentUserSaveData")
    local rep = call(save, "get_EnemyReport") or field(save, "_EnemyReport")
    if not rep then return end
    local fixed_names = enum_names("app.EnemyDef.ID_Fixed")
    local out, readable = {}, false
    for _, src in ipairs({ { "get_Animal", "_Animal", "life" }, { "get_AnimalFishing", "_AnimalFishing", "fish" } }) do
        local arr = call(rep, src[1]) or field(rep, src[2])
        local okn, n = false, nil
        if arr then okn, n = pcall(arr.get_size, arr) end
        if okn and n then readable = true end
        for i = 0, (okn and n or 0) - 1 do
            local b = elem(arr, i)
            if b and not life_dbg then   -- once per launch: which fields an entry has (file only)
                life_dbg = true
                local names = {}
                pcall(function() for _, f in ipairs(b:get_type_definition():get_fields()) do table.insert(names, f:get_name()) end end)
                write({ e = "lifedbg", type = src[2], size = n, fields = names })
            end
            local fixed = b and numval(field(b, "FixedId"))
            local em = fixed and fixed_names[fixed]
            local count = b and (numval(call(b, "getCaptureNum")) or numval(field(b, "CaptureNum"))) or 0
            if em and em ~= "INVALID" and count > 0 then
                local id = fixed_to_id[fixed]
                if id == nil then
                    id = enum_value("app.EnemyDef.ID", em) or false
                    fixed_to_id[fixed] = id
                end
                table.insert(out, { em = em, n = count, src = src[3],
                                    name = id and text(static_call("app.EnemyDef", "EnemyName(app.EnemyDef.ID)", id)) or nil })
            end
        end
    end
    if not readable then return end
    local ok, sig = pcall(json.dump_string, out)
    if ok and sig ~= life_last then
        life_last = sig
        write({ e = "life", list = out, st = here.st, x = coord(here.x), z = coord(here.z) })
    end
end

-- time per place: seconds in 4 m cells per locale, split by b = base camp/town, q = on a quest, f = exploring
local heat = { cells = {}, moved = 0, x = nil, z = nil }
local function heat_add(p, dt)
    local c = os.clock()
    if not heat.x or (p.x - heat.x) ^ 2 + (p.z - heat.z) ^ 2 > 1 then heat.x, heat.z, heat.moved = p.x, p.z, c end
    if not here.st or c - heat.moved > AFK_SECS then return end
    local group = here.st .. "|" .. (stage_seen.base and "b" or quest.active and "q" or "f")
    local g = heat.cells[group]
    if not g then g = {}; heat.cells[group] = g end
    local ix, iz = math.floor(p.x / HEAT_CELL), math.floor(p.z / HEAT_CELL)
    local k = ix .. ":" .. iz
    local cell = g[k]
    if not cell then cell = { ix, iz, 0, 0 }; g[k] = cell end
    cell[3], cell[4] = cell[3] + dt, cell[4] + (p.y or 0) * dt
end
flush_heat = function()
    local cells = heat.cells
    heat.cells = {}
    for group, g in pairs(cells) do
        local list = {}
        for _, c in pairs(g) do
            if c[3] >= 0.05 then table.insert(list, { c[1], c[2], math.floor(c[3] * 10 + 0.5) / 10, math.floor(c[4] / c[3] + 0.5) }) end
        end
        local st, m = group:match("^(.*)|(%a)$")
        if #list > 0 then write({ e = "pos", st = st, m = m, g = HEAT_CELL, c = list }) end
    end
end

-- per frame: distance, health drops, carts
local pos = { last = nil, char = nil, t = 0 }
local hp = { last = nil, char = nil }
local die_attr = nil
local was_down = false
local last_cart = -100

local function frame_reads()
    local char = master_char()
    if not char then
        pos.last, hp.last = nil, nil
        here.st = nil   -- loading: the next stage poll says where we are
        return
    end
    local ca = addr(char)

    -- distance, sampled 4x a second, horizontal only (y is up)
    local c = os.clock()
    if c - pos.t >= 0.25 then
        local dt = c - pos.t
        pos.t = c
        local p = call(char, "get_Pos")
        if p then
            if pos.last and (p.x - pos.last.x) ^ 2 + (p.z - pos.last.z) ^ 2 > MAX_STEP ^ 2 then here.st = nil end   -- teleport, maybe to another locale
            here.x, here.y, here.z = p.x, p.y, p.z
            if dt < 2 and pos.char == ca then heat_add(p, dt) end   -- a longer gap = loading screen
        end
        if p and pos.char == ca and pos.last then
            local dx, dz = p.x - pos.last.x, p.z - pos.last.z
            local d = math.sqrt(dx * dx + dz * dz)
            if d > 0.05 and d < MAX_STEP then
                local riding = false
                local pm = sdk.get_managed_singleton("app.PorterManager")
                local porter = call(call(pm, "getMasterPlayerPorter"), "get_Character")
                if porter then riding = call(porter, "get_IsRiding") and true or false end
                if riding then move.mount = move.mount + d else move.foot = move.foot + d end
                status.counts[riding and "mount" or "foot"] = status.counts[riding and "mount" or "foot"] + d
            end
        end
        if p then pos.last = { x = p.x, z = p.z } end
        pos.char = ca
    end

    -- health drops = damage taken (covers poison and fall-through hits too)
    local h, hmax = hunter_health(char)
    if type(h) == "number" then
        if hp.char == ca and hp.last and h < hp.last then
            local drop = hp.last - h
            taken.n = taken.n + ((os.clock() - last_attacker.at < 0.5) and 1 or 0)
            taken.sum = taken.sum + drop
            if drop > taken.max then taken.max = math.floor(drop * 10 + 0.5) / 10 end
            status.counts.taken = status.counts.taken + drop
        end
        hp.last, hp.char = h, ca
    end

    -- cart: health hits 0 or the hunter enters the DIE action
    local down = type(h) == "number" and h <= 0 and (hmax or 0) > 0
    if not down then
        if die_attr == nil then die_attr = enum_value("app.HunterDef.ACTION_ATTR", "DIE") or false end
        if die_attr then
            local act = call(call(char, "get_BaseActionController"), "get_CurrentAction")
            if act then
                local ok, v = pcall(act.call, act, "isAttr", die_attr)
                down = ok and v == true
            end
        end
    end
    if down and not was_down and os.clock() - last_cart > 20 then
        last_cart = os.clock()
        flush_damage()
        write({ e = "cart", from = (os.clock() - last_attacker.at < 5) and last_attacker.name or nil,
                st = here.st, x = coord(here.x), y = coord(here.y), z = coord(here.z) })
        status.counts.carts = status.counts.carts + 1
    end
    was_down = down
end

-- one record per launch (and per first quest) saying which game reads work, for debugging
local diag_done = { boot = false, quest = false }
local function diag(kind)
    local char = master_char()
    if not char then return false end
    local h, hmax = hunter_health(char)
    local p = call(char, "get_Pos")
    local em_mgr = sdk.get_managed_singleton("app.EnemyManager")
    local cats = field(em_mgr, "_EnemyListByCategory")
    local qn, qk, qt = nil, nil, nil
    if kind == "quest" then qn, qk, qt = quest_info() end
    local hooks_ok = {}
    for _, hk in ipairs(status.hooks) do hooks_ok[hk.name] = hk.ok end
    write({ e = "diag", kind = kind, v = VERSION, hooks = hooks_ok,
        master = master_go_addr ~= nil, pos = p ~= nil, hp = h, hpMax = hmax,
        weapon = weapon_name(char), hr = hunter_seen.hr, name = hunter_seen.name, stage = stage_seen.id,
        porter = call(sdk.get_managed_singleton("app.PorterManager"), "getMasterPlayerPorter") ~= nil,
        enemyCats = cats ~= nil, largeCount = cats and field(elem(cats, 0), "_Count") or nil,
        smallCount = cats and field(elem(cats, 1), "_Count") or nil,
        missionMgr = sdk.get_managed_singleton("app.MissionManager") ~= nil,
        questName = qn, questKind = qk, questTargets = qt, dieAttr = die_attr })
    return true
end

-- ------------------------------------------------------------ main loop
local timers = { flush = 0, move = 0, hb = 0, kills = 0, slow = 0, log = -50, gear = -40, life = -10, heat = 0 }

re.on_frame(function()
    if not enabled then return end
    try("master", refresh_master)
    try("frame", frame_reads)
    local c = os.clock()
    if c - timers.kills >= 0.5 then timers.kills = c; try("kills", kill_poll) end
    if quest.ending and c >= quest.ending.at then end_quest(quest.ending.result) end
    if c - timers.slow >= 2 then
        timers.slow = c
        try("quest", quest_poll)
        try("targets", target_poll)
        try("stage", stage_poll)
        try("hunter", hunter_poll)
        if not diag_done.boot and hunter_seen.name then diag_done.boot = try("diag", diag, "boot") end
        if not diag_done.quest and quest.active then diag_done.quest = try("diag", diag, "quest") end
    end
    if c - timers.flush >= FLUSH_SECS then timers.flush = c; try("flush", flush_damage); try("loot", flush_loot) end
    if c - timers.move >= MOVE_SECS then timers.move = c; try("move", flush_move) end
    if c - timers.hb >= HB_SECS then timers.hb = c; write({ e = "hb" }) end
    if hunter_seen.name and c - timers.log >= (c < log_soon and 5 or 60) then timers.log = c; try("huntlog", hunt_log) end
    if c - timers.heat >= HEAT_SECS then timers.heat = c; try("heat", flush_heat) end
    if hunter_seen.name and c - timers.life >= 20 then timers.life = c; try("life", life_poll) end
    if hunter_seen.name and c - timers.gear >= 60 then timers.gear = c; try("gear", gear_poll) end
end)

re.on_script_reset(function() pcall(flush_all) end)

re.on_draw_ui(function()
    if not imgui.tree_node("MH Wilds Timeline " .. VERSION) then return end
    local changed, v = imgui.checkbox("Logging on", enabled)
    if changed then enabled = v end
    imgui.text("File: reframework/data/" .. DIR .. "events-" .. os.date("%Y-%m") .. ".jsonl")
    local k = status.counts
    imgui.text(string.format("This launch: dealt %d, taken %d, %d large + %d small kills, %d carts",
        math.floor(k.dealt), math.floor(k.taken), k.kills, k.small, k.carts))
    imgui.text(string.format("Distance: %.0f m on foot, %.0f m on Seikret", k.foot, k.mount))
    imgui.text(string.format("Items looted: %d", k.loot))
    imgui.text("In quest: " .. tostring(quest.active) .. "   stage: " .. tostring(stage_seen.id) .. "   hunter: " .. tostring(hunter_seen.name) .. " HR " .. tostring(hunter_seen.hr))
    if imgui.tree_node("Hooks") then
        for _, h in ipairs(status.hooks) do imgui.text((h.ok and "OK   " or "FAIL ") .. h.name .. (h.err and ("  " .. h.err) or "")) end
        imgui.tree_pop()
    end
    if imgui.tree_node("Errors") then
        local any = false
        for tag, e in pairs(status.errors) do any = true; imgui.text(tag .. " x" .. e.n .. ": " .. e.msg) end
        if not any then imgui.text("none") end
        imgui.tree_pop()
    end
    if imgui.tree_node("Last events") then
        for _, l in ipairs(status.last) do imgui.text(l) end
        imgui.tree_pop()
    end
    imgui.tree_pop()
end)
