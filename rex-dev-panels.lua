-- Load with dofile from Rex's init.lua. Each tab owns its pair of panels.
local here = debug.getinfo(1, "S").source:gsub("^@", ""):match("^(.*)/") or "."
local inbox, usage = "rex-dev-github", "rex-dev-usage"

local function panel(label)
  return { block = {
    flavor = "com.superlogical.terminal.shell", label = label,
    options = { command = { "node", here .. "/panel.js", label } },
  } }
end

local function current_tab(id)
  local view = assert(rex.session.view{})
  for _, window in ipairs(view.windows) do
    local root, found, blocks, terminals = nil, false, {}, {}
    for _, layer in ipairs(window.layers) do
      if layer.kind == "tiled" then
        root = layer.layout.block_id or layer.layout.split.split_id
      end
      for _, b in ipairs(layer.blocks or {}) do
        if b.block_id == id then found = true end
        if b.label then blocks[b.label] = b.block_id end
        if b.creator_name == "com.superlogical.terminal" and b.label ~= inbox and b.label ~= usage then
          terminals[b.block_id] = true
        end
      end
    end
    if found then return root, blocks, terminals, window.focused_block_id end
  end
end

-- Return focus to the last active work terminal in the same tab.
if rex.args and rex.args.unfocus then
  local _, _, terminals = current_tab(rex.block_id)
  local id = terminals and ((rex.args.target and terminals[rex.args.target] and rex.args.target) or next(terminals))
  if id then pcall(rex.session.focus_block, { block_id = id }) end
  return
end

-- One rex do connection per GitHub panel. Keep following the work pane while
-- either panel has focus. Some shells never send directory-change events.
if rex.args and rex.args.follow then
  local self = rex.block_id
  local target, last_cwd, last_target
  local function directory()
    local proc = target and rex.block.call("com.superlogical.terminal", "process", { block_id = target })
    local cwd = proc and (proc.foreground or {}).cwd or ""
    if cwd ~= last_cwd or target ~= last_target then
      print((rex.json.encode({ cwd = cwd, target = target or "" })))
      last_cwd, last_target = cwd, target
    end
  end
  local function locate()
    local _, _, terminals, focus = current_tab(self)
    if not terminals then return rex.stop() end
    target = terminals[focus] and focus or terminals[target] and target or next(terminals)
    directory()
  end
  rex.on("session_view_changed", locate)
  rex.on("terminal.pwd_changed", function(ctx) if ctx.block_id == target then directory() end end)
  rex.every(2, directory)
  locate()
  return
end

local function toggle(ctx, only)
  local root, blocks = current_tab(ctx.block_id)
  if not blocks then error("Open the panels from a Rex tab") end
  local github, ai = blocks[inbox], blocks[usage]
  local function close(id)
    local _, err = rex.call("block.close", { session_id = ctx.session_id, block_id = id })
    if err then error(err, 0) end
  end
  if only and blocks[only] then return close(blocks[only]) end
  if github and ai then
    close(ai)
    return close(github)
  end

  -- Fill a missing half in place rather than creating another sidebar.
  local anchor = github or ai
  local layout
  if anchor then
    layout = panel(ai and inbox or usage)
  elseif only then
    layout = panel(only)
  else
    layout = rex.layout.vertical(0.60, panel(inbox), panel(usage))
  end
  local split = assert(rex.session.new_split{
    anchor_id = anchor or root, direction = anchor and "vertical" or "horizontal",
    side = ai and "before" or "after", ratio = anchor and 0.60 or 0.64,
    layout = layout, focus = false,
  })
  return { opened = split.block_ids }
end

rex.action{ name = "dev_panels", title = "GitHub Repository + AI Usage", run = function(ctx) return toggle(ctx) end }
rex.action{ name = "github_inbox", title = "GitHub: Repository Issues & PRs", run = function(ctx) return toggle(ctx, inbox) end }
rex.action{ name = "ai_usage", title = "AI Usage: Codex, Antigravity & Claude Code", run = function(ctx) return toggle(ctx, usage) end }
