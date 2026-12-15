-- Aileron : script compagnon pour BizHawk (2.11.1 conseillé).
-- Licence : GPL-3.0-or-later (voir LICENSE à la racine du projet).
--
-- Chargé par l'appli Aileron via une session Lua (.luases) générée à chaque lancement, à côté du connecteur
-- d'Archipelago quand le mode Archipelago est actif. Ce script :
--   * copie la mémoire utile du jeu dans un fichier (snap.bin) quelques fois par seconde, pour le panneau en direct ;
--   * exécute les ordres de l'appli (sauvegarde / chargement rapide, sauvegarde nommée, message à l'écran) ;
--   * fait une sauvegarde automatique toutes les N minutes ;
--   * prend une miniature à chaque sauvegarde d'état (aussi celles faites avec les touches de BizHawk).
-- Tout passe par des fichiers dans le dossier de session : pas de réseau, pas de DLL.
--
-- Réglages : la table globale AILERON, posée par le fichier boot.lua que l'appli génère :
--   AILERON = { dir = "...", live = true, interval = 20, autosave = 10, autosaveDir = "...", thumbsDir = "..." }

local CFG = AILERON or {}
local DIR = CFG.dir or "."
local SEP = package.config:sub(1, 1)
local function path(name) return DIR .. SEP .. name end

local INTERVAL = tonumber(CFG.interval) or 20 -- images entre deux copies de la mémoire
local AUTOSAVE_MIN = tonumber(CFG.autosave) or 0 -- 0 = pas de sauvegarde automatique
local VERSION = 1

-- ---- fichiers ---------------------------------------------------------------------------------------------------

local function readfile(p)
  local f = io.open(p, "rb")
  if not f then return nil end
  local s = f:read("a")
  f:close()
  return s
end

-- écriture « atomique » : un fichier temporaire, puis renommé (Windows refuse de renommer sur un fichier existant)
local function writefile(p, data)
  local tmp = p .. ".tmp"
  local f = io.open(tmp, "wb")
  if not f then return false end
  f:write(data)
  f:close()
  os.remove(p)
  return os.rename(tmp, p)
end

local function jsonstr(s)
  s = tostring(s or "")
  s = s:gsub('[%c"\\]', function(c)
    if c == '"' then return '\\"' end
    if c == "\\" then return "\\\\" end
    return string.format("\\u%04x", c:byte())
  end)
  return '"' .. s .. '"'
end

-- ---- le jeu en cours --------------------------------------------------------------------------------------------

local function domains()
  local ok, list = pcall(memory.getmemorydomainlist)
  if not ok or not list then return {} end
  local out = {}
  if type(list) == "table" then
    for _, v in pairs(list) do out[#out + 1] = tostring(v) end
  else
    for name in tostring(list):gmatch("[^\r\n]+") do out[#out + 1] = name end
  end
  return out
end

local function has(list, name)
  for _, v in ipairs(list) do if v == name then return true end end
  return false
end

-- Les zones copiées, par console : { domaine, début dans le domaine, longueur, adresse sur le bus du jeu }
local function regionsFor(sys, doms)
  if sys == "NDS" then
    if not has(doms, "Main RAM") and has(doms, "ARM9 System Bus") then return { { "ARM9 System Bus", 0x02000000, 0x400000, 0x02000000 } } end
    return { { "Main RAM", 0, 0x400000, 0x02000000 } }
  elseif sys == "GBA" then
    return { { "EWRAM", 0, 0x40000, 0x02000000 }, { "IWRAM", 0, 0x8000, 0x03000000 } }
  elseif sys == "GB" or sys == "GBC" or sys == "SGB" or sys == "GB3x" then
    if has(doms, "System Bus") then return { { "System Bus", 0xC000, 0x2000, 0xC000 } } end
    return { { "WRAM", 0, 0x2000, 0xC000 } }
  end
  return {}
end

local GAME = { sys = nil, regions = {}, name = nil }

local function writeInfo()
  local doms = domains()
  local quoted = {}
  for i, d in ipairs(doms) do quoted[i] = jsonstr(d) end
  local okv, ver = pcall(client.getversion)
  local info = "{"
    .. '"script":' .. VERSION
    .. ',"bizhawk":' .. jsonstr(okv and ver or "")
    .. ',"system":' .. jsonstr(GAME.sys)
    .. ',"romName":' .. jsonstr(gameinfo.getromname())
    .. ',"romHash":' .. jsonstr(gameinfo.getromhash())
    .. ',"domains":[' .. table.concat(quoted, ",") .. "]"
    .. ',"time":' .. os.time()
    .. "}"
  writefile(path("info.json"), info)
end

local function checkGame()
  local sys = emu.getsystemid()
  local name = gameinfo.getromname()
  if sys ~= GAME.sys or name ~= GAME.name then
    GAME.sys, GAME.name = sys, name
    GAME.regions = regionsFor(sys, domains())
    WANT, fullOnce = nil, true
    writeInfo()
  end
end

-- ---- copie de la mémoire ----------------------------------------------------------------------------------------

local readBin = memory.read_bytes_as_binary_string
local function readRegion(dom, start, len)
  if readBin then
    local ok, s = pcall(readBin, start, len, dom)
    if ok and s then return s end
  end
  -- (BizHawk trop ancien : beaucoup plus lent, par morceaux)
  local parts = {}
  local CH = 0x1000
  for off = 0, len - 1, CH do
    local n = math.min(CH, len - off)
    local ok, t = pcall(memory.read_bytes_as_array, start + off, n, dom)
    if not ok or not t then return nil end
    parts[#parts + 1] = string.char(table.unpack(t))
  end
  return table.concat(parts)
end

-- Par défaut, toute la mémoire ; ensuite l'appli demande seulement les pages qu'elle lit (ordre « regions »), et une
-- copie complète de temps en temps (ordre « full ») pour retrouver l'équipe : beaucoup moins d'écriture sur le disque.
local WANT = nil -- nil = tout ; sinon { { domaine, début, longueur, adresse } }
local fullOnce = true

local function parseSpec(spec)
  local out = {}
  for a, n in tostring(spec or ""):gmatch("(%x+):(%x+)") do
    local addr, len = tonumber(a, 16), tonumber(n, 16)
    for _, r in ipairs(GAME.regions) do
      if addr >= r[4] and addr < r[4] + r[3] then
        len = math.min(len, r[4] + r[3] - addr)
        out[#out + 1] = { r[1], r[2] + (addr - r[4]), len, addr }
        break
      end
    end
  end
  return out
end

local function snapshot(frame)
  if #GAME.regions == 0 then return end
  local full = fullOnce or WANT == nil
  local list = full and GAME.regions or WANT
  local out = { full and "AILF" or "AIL1", string.pack("<I4I2", frame, #list) }
  for _, r in ipairs(list) do
    local s = readRegion(r[1], r[2], r[3])
    if not s then return end
    out[#out + 1] = string.pack("<I4I4", r[4], #s)
    out[#out + 1] = s
  end
  writefile(path("snap.bin"), table.concat(out))
  fullOnce = false
end

-- ---- ordres de l'appli ------------------------------------------------------------------------------------------

local lastSeq = -1
local pendingThumb = nil -- miniature à prendre après une sauvegarde

local function ack(seq, ok, detail)
  writefile(path("ack.txt"), tostring(seq) .. "|" .. (ok and "ok" or "err") .. "|" .. tostring(detail or ""))
end

local function run(cmd, a, b)
  if cmd == "saveslot" then
    local n = tonumber(a)
    savestate.saveslot(n)
    gui.addmessage("Sauvegarde rapide : emplacement " .. n)
    return true
  elseif cmd == "loadslot" then
    local n = tonumber(a)
    local ok = savestate.loadslot(n)
    gui.addmessage(ok == false and "Emplacement " .. n .. " vide" or "Chargé : emplacement " .. n)
    return ok ~= false
  elseif cmd == "savefile" then
    -- (la miniature est prise par event.onsavestate, appelé pendant la sauvegarde)
    if b and b ~= "" then pendingThumb = b end
    savestate.save(a)
    gui.addmessage("Sauvegarde enregistrée")
    return true
  elseif cmd == "loadfile" then
    local ok = savestate.load(a)
    gui.addmessage(ok == false and "Impossible de charger cette sauvegarde" or "Sauvegarde chargée")
    return ok ~= false
  elseif cmd == "message" then
    gui.addmessage(a or "")
    return true
  elseif cmd == "regions" then
    WANT = parseSpec(a)
    return true
  elseif cmd == "full" then
    fullOnce = true
    return true
  elseif cmd == "info" then
    writeInfo()
    return true
  end
  return false, "ordre inconnu"
end

local function pollCommands()
  local s = readfile(path("cmd.txt"))
  if not s then return end
  for line in s:gmatch("[^\r\n]+") do
    local seq, cmd, a, b = line:match("^(%d+)|([^|]*)|?([^|]*)|?(.*)$")
    seq = tonumber(seq)
    if seq and seq > lastSeq then
      lastSeq = seq
      local ok, res, detail = pcall(run, cmd, a, b)
      ack(seq, ok and res ~= false, ok and (detail or "") or res)
    end
  end
end

-- ---- miniatures et sauvegarde automatique -----------------------------------------------------------------------

local function thumbName(stateName)
  local n = tostring(stateName or "etat"):gsub("[^%w%._%- ]", "_")
  return (CFG.thumbsDir or DIR) .. SEP .. tostring(gameinfo.getromhash()) .. "_" .. n .. ".png"
end

event.onsavestate(function(name)
  -- (BizHawk a déjà écrit l'état ; la miniature est l'image à l'écran à ce moment-là)
  pcall(client.screenshot, pendingThumb or thumbName(name))
  pendingThumb = nil
  writefile(path("saved.txt"), tostring(name or "") .. "|" .. os.time())
end, "aileron_onsave")

local lastAuto = os.time()
local function autosave()
  if AUTOSAVE_MIN <= 0 or not CFG.autosaveDir then return end
  if os.time() - lastAuto < AUTOSAVE_MIN * 60 then return end
  lastAuto = os.time()
  -- trois sauvegardes automatiques qui tournent : auto1 la plus récente
  local base = CFG.autosaveDir .. SEP .. tostring(gameinfo.getromhash()) .. "_auto"
  os.remove(base .. "3.State")
  os.rename(base .. "2.State", base .. "3.State")
  os.rename(base .. "1.State", base .. "2.State")
  pendingThumb = base .. "1.png"
  os.remove(base .. "3.png")
  os.rename(base .. "2.png", base .. "3.png")
  os.rename(base .. "1.png", base .. "2.png")
  savestate.save(base .. "1.State")
  gui.addmessage("Sauvegarde automatique")
end

-- ---- boucle -----------------------------------------------------------------------------------------------------

writefile(path("alive.txt"), tostring(os.time()))
local frame = 0
while true do
  frame = frame + 1
  if frame % 10 == 0 then
    pcall(checkGame)
    pcall(pollCommands)
  end
  if CFG.live ~= false and frame % INTERVAL == 0 then pcall(snapshot, emu.framecount()) end
  if frame % 60 == 0 then
    pcall(autosave)
    writefile(path("alive.txt"), tostring(os.time()))
  end
  emu.frameadvance()
end
