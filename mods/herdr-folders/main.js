// Tree sidebar: Folders -> Spaces -> Agents -> Sub-agents.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex, ScrollHandle, Input, InputState } from "gpui-base";
import {
  spaces,
  machines,
  panes,
  agents,
  terminals,
  focused,
  run,
  openOverlay,
  closeOverlay,
  exec,
  theme,
  shared,
  setShared,
  setAgentOrder,
  readTextFile,
  writeTextFile,
  appHome,
  props,
  checking,
  window,
  layout,
  settings,
} from "herdr";

const SHARED_STATE = "herdr-folders.state";
const RANK = { blocked: 4, done: 3, working: 2, idle: 1 };
const MARK = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };
const EMOJI = /^(?:[#*0-9]\uFE0F?\u20E3|\p{Regional_Indicator}{2}|(?:\p{Emoji_Presentation}|(?=[\u{1F000}-\u{1FFFF}])\p{Extended_Pictographic}|\p{Extended_Pictographic}(?=\uFE0F)|\p{Emoji_Modifier_Base}(?=\p{Emoji_Modifier}))\uFE0F?[\p{Emoji_Modifier}\u{E0020}-\u{E007F}]*(?:\u200D\p{Extended_Pictographic}\uFE0F?\p{Emoji_Modifier}?)*)(?![\p{Grapheme_Extend}\p{Emoji_Modifier}\u200D])/u;
const RAIL_CELL = 32;
const SIDE_MIN = 48;
const FALLBACK = 60000;
const AT_ONCE = 6;

function statePath() {
  const sep = appHome().includes("\\") ? "\\" : "/";
  return `${appHome()}${sep}data${sep}herdr-folders.json`;
}

function defaultState() {
  return { folders: [], spaceFolder: {}, collapsedSpaces: [], collapsedAgents: [] };
}

function normalizeState(raw) {
  return {
    folders: Array.isArray(raw?.folders) ? raw.folders.filter((f) => f && f.id && f.name) : [],
    spaceFolder: raw?.spaceFolder && typeof raw.spaceFolder === "object" && !Array.isArray(raw.spaceFolder) ? raw.spaceFolder : {},
    collapsedSpaces: Array.isArray(raw?.collapsedSpaces) ? raw.collapsedSpaces : [],
    collapsedAgents: Array.isArray(raw?.collapsedAgents) ? raw.collapsedAgents : [],
  };
}

async function loadState() {
  const cached = shared(SHARED_STATE);
  if (cached) return cached;
  try {
    const parsed = JSON.parse(await readTextFile(statePath()));
    const st = normalizeState(parsed);
    setShared(SHARED_STATE, st);
    return st;
  } catch {
    const st = defaultState();
    setShared(SHARED_STATE, st);
    return st;
  }
}

async function saveState(next) {
  const st = normalizeState(next);
  setShared(SHARED_STATE, st);
  await writeTextFile(statePath(), JSON.stringify(st, null, 2)).catch(() => {});
  return st;
}

function findNode(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = findNode(child, id);
    if (found) return found;
  }
  return null;
}

const narrow = () => (findNode(layout(), "sidebar")?.size?.px ?? Infinity) < 160;
const railCell = (el) => h_flex().flex_none().justify_center().child(el);
const spaceAvatar = (name) => EMOJI.exec(name)?.[0] ?? ([...name][0]?.toUpperCase() ?? "?");
const clean = (s) => (s ?? "").replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();
const base = (path) => path.replace(/\/+$/, "").split("/").pop();
const repoName = (common) => {
  if (common.endsWith("/.git")) return base(common.slice(0, -5));
  const own = base(common);
  return own === ".bare" ? base(common.slice(0, -own.length - 1)) : own.replace(/\.git$/, "");
};

function place(s, ps) {
  const tabs = new Set((s.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
}

const where = (s, ps) => JSON.stringify([s.machine ?? null, place(s, ps)]);

async function both(a, b) {
  const done = await Promise.allSettled([a, b]);
  const failed = done.find((d) => d.status === "rejected");
  if (failed) throw failed.reason;
  return done.map((d) => d.value);
}

function leadPanes(all) {
  const leads = new Map();
  for (const p of all) {
    if (!p.terminal) continue;
    const current = leads.get(p.tab);
    if (!current || (!current.program?.agent && (p.program?.agent || (!current.focused && p.focused)))) leads.set(p.tab, p);
  }
  return leads;
}

function tabTitle(tab, l) {
  const prog = l?.program?.name;
  const live = clean(l?.title);
  const path = /^[~/]|^[A-Za-z]:\\/.test((l?.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== (l?.terminal ?? l?.address) && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== l?.program?.key;
  return (tab.name === prog || !tab.named) && telling ? live : tab.name;
}

function duration(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

const kidStatus = (k, listed) => {
  const s = listed.get(k.address) ?? k.status;
  return s === "error" ? "blocked" : s === "done" ? "idle" : s;
};

const ORCA_ACTIVE_STATES = new Set(["watching", "classifying", "waiting_ci", "fixing_ci", "advancing"]);
const isOrcaWaiting = (a, orcaUi) => {
  if (!orcaUi || !a?.address) return false;
  const entry = orcaUi.sessions && typeof orcaUi.sessions === "object" ? orcaUi.sessions[a.address] : orcaUi.terminal === a.address ? orcaUi : null;
  return Boolean(entry && ORCA_ACTIVE_STATES.has(entry.state) && (a.status === "idle" || a.status === "done"));
};

export default class FoldersSidebar extends View {
  init(_props, cx) {
    const p = props();
    this.mode = p?.folderPrompt ? "prompt" : p?.folderMenu ? "folderMenu" : p?.spaceMenu ? "spaceMenu" : "main";

    if (this.mode === "prompt") {
      this.nameInput = InputState.new({ placeholder: "Folder name", value: p.initialName || "" });
      if (!checking()) this.nameInput.focus();
      return;
    }
    if (this.mode !== "main") return;

    this.git = {};
    this.checked = {};
    this.unsure = new Set();
    this.pending = new Set();
    this.busy = {};
    this.at = {};
    this.pressed = null;
    this.over = null;
    this.overFolder = null;
    this.dragging = false;
    this.dragStart = null;
    this.dragTarget = { x: 0, y: 0 };
    this.dragPos = { x: 0, y: 0 };
    this.dragVel = { x: 0, y: 0 };
    this.dragTimer = null;
    this.hoveredAgent = null;
    this.scroll = ScrollHandle.new();
    this.activeAt = -1;

    try { this.changed = JSON.parse(localStorage.getItem("changed") ?? "{}"); } catch { this.changed = {}; }
    if (!this.changed || typeof this.changed !== "object" || Array.isArray(this.changed)) this.changed = {};

    if (checking()) return;

    cx.spawn(async (cx) => {
      await loadState();
      cx.notify();
    });
    cx.timer.every(250, (cx) => this.checkGit(cx));
    cx.timer.every(30000, (cx) => cx.notify());
  }

  close() {
    this.stopDragPhysics();
    this.nameInput?.release();
  }

  startDragPhysics(cx) {
    if (this.dragTimer) return;
    this.dragTimer = cx.timer.every(16, (c) => {
      if (!this.dragging) {
        this.stopDragPhysics();
        return;
      }
      const tx = this.dragTarget.x;
      const ty = this.dragTarget.y + 7; // gravity sag below cursor
      const ax = (tx - this.dragPos.x) * 0.26 - this.dragVel.x * 0.30;
      const ay = (ty - this.dragPos.y) * 0.26 - this.dragVel.y * 0.30;
      this.dragVel.x += ax;
      this.dragVel.y += ay;
      this.dragPos.x += this.dragVel.x;
      this.dragPos.y += this.dragVel.y;
      const moving =
        Math.abs(this.dragVel.x) > 0.05 ||
        Math.abs(this.dragVel.y) > 0.05 ||
        Math.abs(tx - this.dragPos.x) > 0.2 ||
        Math.abs(ty - this.dragPos.y) > 0.2;
      if (moving) c.notify();
    });
  }

  stopDragPhysics() {
    this.dragTimer?.cancel?.();
    this.dragTimer = null;
  }

  finishDrag(cx) {
    const from = this.pressed;
    const over = this.over;
    const overFolder = this.overFolder;
    const wasDragging = this.dragging;
    this.pressed = null;
    this.over = null;
    this.overFolder = null;
    this.dragging = false;
    this.dragStart = null;
    this.stopDragPhysics();
    if (!from) return;
    if (overFolder) {
      this.updateState((s) => {
        s.spaceFolder[from] = overFolder;
        return s;
      });
    } else if (over && over !== from) {
      const targetFolder = this.getState().spaceFolder[over] ?? null;
      this.updateState((s) => {
        if (targetFolder) s.spaceFolder[from] = targetFolder;
        else delete s.spaceFolder[from];
        return s;
      });
      const index = spaces().findIndex((s) => s.id === over);
      if (index !== -1) run("space.move", { id: from, index: index + 1 });
    } else if (!wasDragging) {
      run("space.select", { id: from });
    }
    cx.notify();
  }

  getState() {
    return shared(SHARED_STATE) ?? defaultState();
  }

  async updateState(fn) {
    const cur = await loadState();
    const next = fn({
      folders: cur.folders.map((f) => ({ ...f })),
      spaceFolder: { ...cur.spaceFolder },
      collapsedSpaces: [...cur.collapsedSpaces],
      collapsedAgents: [...cur.collapsedAgents],
    });
    await saveState(next);
  }

  checkGit(cx) {
    const now = Date.now();
    const sp = spaces();
    const ps = panes();
    const at = {};
    for (const s of sp) at[s.id] = where(s, ps);
    const keys = new Set(Object.values(at).filter((k) => JSON.parse(k)[1]));
    for (const k of Object.keys(this.git)) {
      if (!keys.has(k)) {
        delete this.git[k];
        delete this.checked[k];
        this.unsure.delete(k);
      }
    }
    const due = new Set([...keys].filter((k) => !(k in this.git)));
    for (const [id, k] of Object.entries(at)) if (this.at[id] && this.at[id] !== k && keys.has(k)) due.add(k);
    this.at = at;
    const spaceOf = {};
    for (const s of sp) for (const t of s.tabs ?? []) spaceOf[t.id] = s;
    const busy = {};
    for (const p of ps) {
      if (!p.terminal || !spaceOf[p.tab]) continue;
      busy[p.pane] = p.status === "working" || !(p.program?.shell || p.program?.agent);
      if (this.busy[p.pane] && !busy[p.pane]) due.add(at[spaceOf[p.tab].id]);
    }
    this.busy = busy;
    if (window()?.active) {
      for (const k of keys) {
        if ((this.git[k] || this.unsure.has(k)) && now - (this.checked[k] ?? 0) > FALLBACK) due.add(k);
      }
    }
    if (due.size) this.refreshGit(due, cx);
  }

  refreshGit(keys, cx) {
    for (const k of keys) this.pending.add(k);
    if (this.refreshing) return;
    this.refreshing = true;
    cx.spawn(async (cx) => {
      while (this.pending.size) {
        const batch = [...this.pending];
        this.pending.clear();
        let next = 0;
        await Promise.all(Array.from({ length: Math.min(AT_ONCE, batch.length) }, async () => {
          while (next < batch.length) await this.checkOneGit(batch[next++]);
        }));
      }
      this.refreshing = false;
      cx.notify();
    });
  }

  async checkOneGit(key) {
    const [on, cwd] = JSON.parse(key);
    this.checked[key] = Date.now();
    this.unsure.delete(key);
    try {
      const [r, common] = await both(
        exec("git", ["rev-parse", "--path-format=absolute", "--show-toplevel"], { cwd, on }),
        exec("git", ["rev-parse", "--path-format=absolute", "--git-common-dir"], { cwd, on }),
      );
      if (r.code !== 0 || common.code !== 0) {
        if (!/not a git repository/i.test(r.code !== 0 ? r.stderr : common.stderr)) {
          this.unsure.add(key);
          this.git[key] ??= null;
        } else this.git[key] = null;
        return;
      }
      const top = r.stdout.replace(/\n$/, "");
      const repo = common.stdout.replace(/\n$/, "");
      const [branch, counts] = await both(
        exec("git", ["symbolic-ref", "-q", "HEAD"], { cwd, on }),
        exec("git", ["rev-list", "--left-right", "--count", "HEAD...@{upstream}"], { cwd, on }),
      );
      const [ahead, behind] = counts.code === 0 ? counts.stdout.trim().split(/\s+/).map(Number) : [0, 0];
      this.git[key] = {
        name: repoName(repo),
        branch: branch.code === 0 ? branch.stdout.trim().replace(/^refs\/heads\//, "") : "(detached)",
        ahead,
        behind,
        repo: JSON.stringify([on, repo]),
        linked: repo !== `${top}/.git`,
      };
    } catch {
      this.git[key] ??= null;
      this.unsure.add(key);
    }
  }

  trackAgents(list, now) {
    let dirty = false;
    for (const a of list) {
      const s = a.status === "done" ? "idle" : a.status;
      if (this.changed[a.address]?.s === s) continue;
      this.changed[a.address] = { s, at: now };
      dirty = true;
    }
    if (!dirty) return;
    const listed = new Set(list.map((a) => a.address));
    for (const [k, c] of Object.entries(this.changed)) if (!listed.has(k) && now - c.at > 30 * 86400000) delete this.changed[k];
    localStorage.setItem("changed", JSON.stringify(this.changed));
  }

  tree(all, addr, lead = []) {
    const kids = all.filter((k) => k.parent === addr && k.state === "live");
    return kids.flatMap((k, i) => {
      const last = i === kids.length - 1;
      return [
        { t: k, lines: [...lead, last ? "└" : "├"] },
        ...this.tree(all, k.address, [...lead, last ? "" : "│"]),
      ];
    });
  }

  agentStatus(t, a, compact = false) {
    const color = t[a.status] ?? t.dim;
    if (a._orcaWaiting) {
      const waitColor = t.working ?? t.accent;
      if (compact) return div().size(7).mx(3).flex_none().rounded(4).bg(waitColor).loop("opacity", { from: 0.35, to: 1, period: 1100 });
      return div().flex_none().px(5).h(16).rounded(4).bg(waitColor + "26").text_size(10).font_semibold().text_color(waitColor).flex().items_center().loop("opacity", { from: 0.55, to: 1, period: 1100 }).child("Wait");
    }
    if (a.status === "working") return svg("mods/workspace-chrome/spinner.svg").size(11).mx(1).flex_none().text_color(t.working).spin(900);
    if (a.status === "blocked" && compact) return div().size(14).flex_none().rounded(4).bg(t.blocked + "26").text_size(10).font_bold().text_color(t.blocked).flex().items_center().justify_center().child("!");
    if (a.status === "blocked") return div().flex_none().px(5).h(16).rounded(4).bg(t.blocked + "26").text_size(10).font_semibold().text_color(t.blocked).flex().items_center().child("Needs you");
    if (a.status === "idle") return div().size(6).mx(3).flex_none().rounded(4).border(1.5).border_color(t.idle ?? t.dim);
    return div().size(6).mx(3).flex_none().rounded(4).bg(a.status === "done" ? color : t.dim + "00");
  }

  openFolderPrompt(folder = null) {
    openOverlay({
      mod: "herdr-folders",
      kind: "dialog",
      width: 320,
      height: 130,
      props: {
        folderPrompt: true,
        folderId: folder?.id ?? null,
        initialName: folder?.name ?? "",
      },
    });
  }

  renderPrompt(t) {
    const p = props();
    const submit = () => {
      const name = (this.nameInput?.value() ?? "").trim();
      if (!name) return;
      this.updateState((st) => {
        if (p.folderId) {
          const f = st.folders.find((x) => x.id === p.folderId);
          if (f) f.name = name;
        } else {
          st.folders.push({ id: `f_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`, name, collapsed: false });
        }
        return st;
      });
      closeOverlay(p.overlay);
    };
    return v_flex()
      .size_full()
      .p(14)
      .gap(10)
      .bg(t.popover)
      .text_size(13)
      .text_color(t.foreground)
      .on_key_down((e) => {
        if (e.key === "enter") submit();
        else if (e.key === "escape") closeOverlay(p.overlay);
      })
      .child(div().font_semibold().child(p.folderId ? "Rename folder" : "New folder"))
      .child(
        div()
          .px(8)
          .py(5)
          .rounded(6)
          .bg(t.background)
          .border(1)
          .border_color(t.input)
          .child(Input.new(this.nameInput)),
      )
      .child(
        h_flex()
          .justify_end()
          .gap(8)
          .child(
            div()
              .id("prompt-cancel")
              .px(10)
              .py(5)
              .rounded(6)
              .bg(t.raised)
              .text_size(12)
              .cursor_pointer()
              .hover((s) => s.bg(t.hover))
              .on_click(() => closeOverlay(p.overlay))
              .child("Cancel"),
          )
          .child(
            div()
              .id("prompt-ok")
              .px(10)
              .py(5)
              .rounded(6)
              .bg(t.solid)
              .text_color(t.solid_foreground)
              .text_size(12)
              .cursor_pointer()
              .hover((s) => s.bg(t.accent))
              .on_click(submit)
              .child(p.folderId ? "Save" : "Create"),
          ),
      );
  }

  renderFolderMenu(t) {
    const p = props();
    const st = this.getState();
    const folder = st.folders.find((f) => f.id === p.folderId);
    if (!folder) return div();
    const item = (id, label, onClick, danger = false) =>
      h_flex()
        .id(id)
        .h(30)
        .px(10)
        .rounded(6)
        .items_center()
        .text_color(danger ? t.blocked : t.foreground)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click(() => {
          closeOverlay(p.overlay);
          onClick();
        })
        .child(label);

    return v_flex()
      .w_full()
      .p(5)
      .bg(t.popover)
      .text_size(12.5)
      .child(div().px(10).py(4).text_size(11).text_color(t.dim).truncate().child(folder.name))
      .child(item("fm-rename", "Rename folder", () => this.openFolderPrompt(folder)))
      .child(
        item("fm-delete", "Delete folder", () => {
          this.updateState((s) => {
            s.folders = s.folders.filter((f) => f.id !== folder.id);
            for (const [sid, fid] of Object.entries(s.spaceFolder)) {
              if (fid === folder.id) delete s.spaceFolder[sid];
            }
            return s;
          });
        }, true),
      );
  }

  renderSpaceMenu(t) {
    const p = props();
    const st = this.getState();
    const currentFolder = st.spaceFolder[p.spaceId] ?? null;
    const item = (id, label, active, onClick) =>
      h_flex()
        .id(id)
        .h(28)
        .px(10)
        .gap(8)
        .rounded(6)
        .items_center()
        .text_color(t.foreground)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click(() => {
          closeOverlay(p.overlay);
          onClick();
        })
        .child(div().flex_1().truncate().child(label))
        .when(active, (el) => el.child(svg("mods/workspace-chrome/check.svg").size(13).flex_none().text_color(t.accent)));

    return v_flex()
      .w_full()
      .p(5)
      .bg(t.popover)
      .text_size(12.5)
      .child(div().px(10).py(4).text_size(11).text_color(t.dim).child("Move to folder"))
      .when(Boolean(currentFolder), (el) =>
        el.child(
          item("sm-none", "None (root)", false, () => {
            this.updateState((s) => {
              delete s.spaceFolder[p.spaceId];
              return s;
            });
          }),
        ),
      )
      .children(
        st.folders.map((f) =>
          item(`sm-f-${f.id}`, f.name, currentFolder === f.id, () => {
            this.updateState((s) => {
              s.spaceFolder[p.spaceId] = f.id;
              return s;
            });
          }),
        ),
      )
      .when(st.folders.length === 0 && !currentFolder, (el) =>
        el.child(div().px(10).py(4).text_size(11.5).text_color(t.dim).child("No folders yet")),
      )
      .child(div().my(4).h(1).bg(t.border))
      .child(
        item("sm-new-folder", "New folder with space...", false, () => {
          const name = spaces().find((s) => s.id === p.spaceId)?.name || "New Folder";
          const id = `f_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
          this.updateState((s) => {
            s.folders.push({ id, name, collapsed: false });
            s.spaceFolder[p.spaceId] = id;
            return s;
          });
        }),
      )
      .child(
        item("sm-more", "Space actions...", false, () => {
          openOverlay({ mod: "menu", kind: "popup", width: 200, height: 260, props: { tab: "space", target: { id: p.spaceId } } });
        }),
      );
  }

  gitTail(g, tree, name, t) {
    const raw = g.branch ?? "detached";
    const fullName = name.toLowerCase();
    const emoji = EMOJI.exec(name)?.[0];
    const label = emoji ? name.slice(emoji.length).trim().toLowerCase() : fullName;
    const same = (a) => {
      const text = a.toLowerCase();
      return text === fullName || text === label;
    };
    const branch = same(raw) || raw === "master" || raw === "main" ? "" : raw;
    const repo = tree || same(g.name) ? "" : g.name;
    const tail = [repo, branch].filter(Boolean).join(" · ");
    return h_flex()
      .flex_auto()
      .min_w(tail ? SIDE_MIN : 0)
      .gap(4)
      .justify_end()
      .items_center()
      .text_size(11)
      .text_color(t.dim)
      .when(Boolean(tail), (el) => el.child(div().min_w(0).truncate().child(tail)))
      .when(g.ahead > 0, (el) => el.child(div().flex_none().text_color(t.ansi2).child(`↑${g.ahead}`)))
      .when(g.behind > 0, (el) => el.child(div().flex_none().text_color(t.ansi1).child(`↓${g.behind}`)));
  }

  subRow(t, s, shown, indent) {
    const k = s.t;
    const st = kidStatus(k, this.listed);
    const pic = icon(k.program, 13, t.foreground);
    const on = k.address === shown;
    return h_flex()
      .id(`sub-${k.address}`)
      .pl(indent + 18)
      .pr(8)
      .rounded(7)
      .h(24)
      .flex_none()
      .gap(0)
      .items_center()
      .text_size(12)
      .when(on, (el) => el.bg(t.raised))
      .hover((el) => el.bg(t.hover))
      .on_click(() => (this.listed.has(k.address) ? run("pane.focus", { terminal: k.address }) : run("terminal.peek", { terminal: k.address })))
      .children(
        s.lines.map((l) =>
          div()
            .self_start()
            .mt(-4)
            .w(9)
            .h(16)
            .mr(4)
            .flex_none()
            .when(Boolean(l), (el) => el.border_l(1.5).border_color(t.input))
            .when(l === "└" || l === "├", (el) => el.border_b(1.5).rounded_bl(6)),
        ),
      )
      .when(Boolean(pic), (el) => el.child(div().mr(6).child(pic)))
      .child(div().flex_1().truncate().text_color(on ? t.foreground : t.muted).child(k.name || k.template || k.program?.name || k.address))
      .child(this.agentStatus(t, { status: st }, true));
  }

  agentRow(t, a, subs, isLast, indent, now, label, all, shown, collapsedAgents) {
    const pic = icon(a.program, 14, t.foreground);
    const when = this.changed[a.address]?.at ?? 0;
    const idle = a.status === "idle" && !a.focused && !a._orcaWaiting;
    const isPinned = a.pinned;
    const open = !collapsedAgents.has(a.address);
    const machine = a.address.includes("/") ? a.address.split("/")[0] : null;

    const pin = div()
      .id(`pin-${a.address}`)
      .flex_none()
      .p(2)
      .rounded(4)
      .text_color(t.dim)
      .cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(isPinned ? "Unpin" : "Pin")
      .on_click((_e, cx) => {
        cx.stop_propagation();
        run("terminal.pin", { terminal: a.address, pinned: !isPinned });
        this.hoveredAgent = null;
        cx.notify();
      })
      .child(svg(`mods/workspace-chrome/${isPinned ? "pin-off" : "pin"}.svg`).size(12));

    const row = h_flex()
      .id(`ag-${a.address}`)
      .pl(indent)
      .pr(8)
      .h(26)
      .flex_none()
      .rounded(7)
      .items_center()
      .gap(6)
      .when(a.focused, (el) => el.bg(t.selected))
      .cursor_pointer()
      .hover((s) => s.bg(t.hover))
      .on_hover((on, cx) => {
        if (on) this.hoveredAgent = a.address;
        else if (this.hoveredAgent === a.address) this.hoveredAgent = null;
        cx.notify();
      })
      .on_click(() => run("pane.focus", { pane: a.pane }))
      .child(
        div()
          .self_start()
          .mt(-4)
          .w(9)
          .h(17)
          .flex_none()
          .border_l(1.5)
          .border_b(1.5)
          .rounded_bl(6)
          .border_color(t.input),
      )
      .when(Boolean(pic), (el) =>
        el.child(
          div()
            .id(`ag-fold-${a.address}`)
            .when(subs.length > 0, (el) =>
              el.on_click((_e, cx) => {
                cx.stop_propagation();
                this.updateState((s) => {
                  const set = new Set(s.collapsedAgents);
                  open ? set.add(a.address) : set.delete(a.address);
                  s.collapsedAgents = [...set];
                  return s;
                });
                cx.notify();
              }),
            )
            .child(pic),
        ),
      )
      .child(div().flex_1().min_w(0).truncate().text_size(12.5).text_color(idle ? t.muted : t.foreground).child(label))
      .when(Boolean(machine), (el) => el.child(div().text_size(10).text_color(t.dim).child(machine)))
      .when(subs.length > 0 && !open, (el) => el.child(div().text_size(10.5).text_color(t.dim).child(`+${subs.length}`)))
      .when(this.hoveredAgent === a.address, (el) => el.child(pin))
      .when(this.hoveredAgent !== a.address && Boolean(when), (el) => el.child(div().flex_none().text_size(10.5).text_color(t.dim).child(duration(now - when))))
      .child(this.agentStatus(t, a, false));

    if (!open || subs.length === 0) return [row];
    return [row, ...subs.map((s) => this.subRow(t, s, shown, indent))];
  }

  spaceRow(w, i, g, tree, spaceAgents, inFolder, t, collapsedSpaces) {
    const on = w.active;
    const fromIndex = this.pressed === null ? -1 : spaces().findIndex((s) => s.id === this.pressed);
    const colors = shared("space.colors") ?? {};
    const color = colors[w.id] ?? "ansi6";
    const fill = color.startsWith("#") ? color : (MARK[color] ?? t[color]);
    const hasAgents = spaceAgents.length > 0;
    const spaceOpen = !collapsedSpaces.has(w.id);
    const indent = inFolder ? 18 : 8;

    return v_flex()
      .relative()
      .id(`space-${w.id}`)
      .pl(indent)
      .pr(8)
      .h(tree ? 27 : 29)
      .flex_none()
      .justify_center()
      .rounded(8)
      .when(on, (el) => el.bg(t.selected))
      .when(!on, (el) => el.hover((s) => s.bg(t.hover)))
      .when(this.pressed === w.id && this.over !== w.id, (el) => el.opacity(0.5))
      .when(this.pressed !== null && this.over === w.id && this.pressed !== w.id, (el) =>
        el.child(
          div()
            .absolute()
            .left(0)
            .right(0)
            .h(2)
            .bg(t.accent)
            .when(fromIndex < i, (line) => line.bottom(0))
            .when(fromIndex > i, (line) => line.top(0)),
        ),
      )
      .on_mouse_down("left", (e) => {
        const z = settings()?.zoom || 1;
        const lx = (e.position?.x ?? 0) / z;
        const ly = (e.position?.y ?? 0) / z;
        this.pressed = w.id;
        this.over = w.id;
        this.overFolder = null;
        this.dragging = false;
        this.dragStart = { x: lx, y: ly };
      })
      .on_mouse_move((_e, cx) => {
        const source = spaces().find((s) => s.id === this.pressed);
        const over = source && (source.machine ?? null) === (w.machine ?? null) ? w.id : null;
        if (this.pressed !== null && this.over !== over) {
          this.over = over;
          this.overFolder = null;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => this.finishDrag(cx))
      .on_mouse_down("right", () => {
        openOverlay({
          mod: "herdr-folders",
          kind: "popup",
          width: 210,
          height: 280,
          props: { spaceMenu: true, spaceId: w.id },
        });
      })
      .child(
        h_flex()
          .gap(7)
          .items_center()
          .when(hasAgents, (el) =>
            el.child(
              div()
                .id(`sp-fold-${w.id}`)
                .size(14)
                .flex()
                .items_center()
                .justify_center()
                .rounded(4)
                .text_color(t.dim)
                .hover((s) => s.bg(t.hover).text_color(t.foreground))
                .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
                .on_click((_e, cx) => {
                  cx.stop_propagation();
                  this.updateState((s) => {
                    const set = new Set(s.collapsedSpaces);
                    spaceOpen ? set.add(w.id) : set.delete(w.id);
                    s.collapsedSpaces = [...set];
                    return s;
                  });
                  cx.notify();
                })
                .child(svg(`mods/workspace-chrome/chevron-${spaceOpen ? "down" : "right"}.svg`).size(11)),
            ),
          )
          .when(Boolean(tree), (el) => el.child(svg("mods/workspace-chrome/branch.svg").size(13).flex_none().text_color(t.dim)))
          .when(!tree, (el) =>
            el.child(
              h_flex()
                .size(17)
                .flex_none()
                .rounded(5)
                .bg(fill)
                .items_center()
                .justify_center()
                .text_size(10)
                .font_bold()
                .text_color("#ffffff")
                .child(spaceAvatar(w.name)),
            ),
          )
          .child(div().flex_initial().min_w(SIDE_MIN).truncate().text_color(t.foreground).child(w.name))
          .child(g ? this.gitTail(g, tree, w.name, t) : div().flex_1())
          .when(hasAgents && !spaceOpen, (el) => el.child(div().flex_none().text_size(10.5).text_color(t.dim).child(String(spaceAgents.length)))),
      );
  }

  folderRow(f, folderSpaces, folderAgents, t) {
    const open = !f.collapsed;
    const top = folderAgents.reduce((m, a) => ((RANK[a.status] ?? 0) > (RANK[m] ?? 0) ? a.status : m), null);
    const dropTarget = this.pressed !== null && this.overFolder === f.id;
    return h_flex()
      .id(`folder-${f.id}`)
      .h(28)
      .px(8)
      .gap(7)
      .flex_none()
      .items_center()
      .rounded(7)
      .text_size(12.5)
      .font_medium()
      .when(dropTarget, (el) => el.bg(t.selected).border(1).border_color(t.accent))
      .when(!dropTarget, (el) => el.hover((s) => s.bg(t.hover)))
      .cursor_pointer()
      .on_mouse_move((_e, cx) => {
        if (this.pressed !== null && this.overFolder !== f.id) {
          this.overFolder = f.id;
          this.over = null;
          cx.notify();
        }
      })
      .on_mouse_up("left", (_e, cx) => {
        if (this.pressed !== null) this.finishDrag(cx);
      })
      .on_click((_e, cx) => {
        if (this.pressed !== null) return;
        this.updateState((s) => {
          const target = s.folders.find((x) => x.id === f.id);
          if (target) target.collapsed = !target.collapsed;
          return s;
        });
        cx.notify();
      })
      .on_mouse_down("right", () => {
        openOverlay({
          mod: "herdr-folders",
          kind: "popup",
          width: 180,
          height: 120,
          props: { folderMenu: true, folderId: f.id },
        });
      })
      .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(11).flex_none().text_color(t.dim))
      .child(svg("mods/workspace-chrome/folder.svg").size(14).flex_none().text_color(t.muted))
      .child(div().flex_1().truncate().text_color(t.foreground).child(f.name))
      .when(!open && top && top !== "idle", (el) => el.child(this.agentStatus(t, { status: top }, true)))
      .child(div().flex_none().text_size(11).text_color(t.dim).child(String(folderSpaces.length)));
  }

  compactSpace(w, i, t) {
    const glyph = w.status === "blocked" || w.status === "done" ? "●" : "·";
    return railCell(
      h_flex()
        .id(`space-${w.id}`)
        .relative()
        .w(RAIL_CELL)
        .h(26)
        .rounded(6)
        .justify_center()
        .items_center()
        .when(w.active, (el) => el.bg(t.selected))
        .when(!w.active, (el) => el.hover((s) => s.bg(t.hover)))
        .on_click(() => run("space.select", { id: w.id }))
        .child(div().text_color(w.active ? t.foreground : t.muted).child(String(i + 1)))
        .child(div().absolute().right(5).text_color(t[w.status] ?? t.unknown).child(glyph)),
    );
  }

  renderDragGhost(t, sp) {
    const w = sp.find((s) => s.id === this.pressed);
    if (!w) return null;
    const colors = shared("space.colors") ?? {};
    const color = colors[w.id] ?? "ansi6";
    const fill = color.startsWith("#") ? color : (MARK[color] ?? t[color]);
    const swayX = Math.max(-10, Math.min(10, -this.dragVel.x * 0.45));
    const swayY = Math.max(-4, Math.min(6, -this.dragVel.y * 0.25));
    const stretch = Math.min(5, Math.abs(this.dragVel.y) * 0.18);
    return h_flex()
      .id("drag-ghost")
      .absolute()
      .left(Math.round(this.dragPos.x - 28))
      .top(Math.round(this.dragPos.y - 14))
      .w(220)
      .h(Math.round(30 + stretch))
      .pl(Math.round(10 + swayX * 0.5))
      .pr(10)
      .pt(Math.round(swayY * 0.4))
      .gap(8)
      .items_center()
      .rounded(8)
      .bg(t.popover)
      .border(1)
      .border_color(t.accent)
      .shadow_xl()
      .opacity(0.95)
      .child(
        h_flex()
          .ml(Math.round(swayX * 0.35))
          .size(17)
          .flex_none()
          .rounded(5)
          .bg(fill)
          .items_center()
          .justify_center()
          .text_size(10)
          .font_bold()
          .text_color("#ffffff")
          .child(spaceAvatar(w.name)),
      )
      .child(div().flex_1().truncate().text_size(13).font_medium().text_color(t.foreground).child(w.name));
  }

  render() {
    const t = theme();
    if (this.mode === "prompt") return this.renderPrompt(t);
    if (this.mode === "folderMenu") return this.renderFolderMenu(t);
    if (this.mode === "spaceMenu") return this.renderSpaceMenu(t);

    const collapsed = narrow();
    const st = this.getState();
    const collapsedSpaces = new Set(st.collapsedSpaces);
    const collapsedAgents = new Set(st.collapsedAgents);

    const sp = spaces();
    const ps = panes();
    const palette = ["ansi6", "ansi3", "ansi4", "ansi5", "ansi2", "ansi1"];
    const ids = new Set(sp.map((p) => p.id));
    const kept = Object.fromEntries(Object.entries(shared("space.colors") ?? {}).filter(([id]) => ids.has(id)));
    let colorChanged = Object.keys(kept).length !== Object.keys(shared("space.colors") ?? {}).length;
    for (const p of sp) {
      if (kept[p.id] || p.name === "~") continue;
      const uses = (c) => Object.values(kept).filter((v) => v === c).length;
      kept[p.id] = palette.reduce((best, c) => (uses(c) < uses(best) ? c : best));
      colorChanged = true;
    }
    if (colorChanged) setShared("space.colors", kept);

    const orcaUi = shared("orca.ui");
    let agentList = agents().map((a) => ({ ...a, _orcaWaiting: isOrcaWaiting(a, orcaUi) }));
    this.listed = new Map(agentList.map((a) => [a.address, a.status]));
    const allTerms = terminals();
    const shown = focused()?.agent;
    const now = Date.now();
    this.trackAgents(agentList, now);

    const nested = new Set(collapsed ? [] : agentList.flatMap((a) => this.tree(allTerms, a.address).map((s) => s.t.address)));
    agentList = agentList.filter((a) => a.pinned || !nested.has(a.address));

    const leads = leadPanes(ps);
    const tabs = new Map(sp.flatMap((s) => s.tabs).map((tab) => [tab.id, tab]));
    const tabCounts = new Map();
    for (const a of agentList) tabCounts.set(a.tab, (tabCounts.get(a.tab) ?? 0) + 1);

    const agentLabel = (a) => {
      const tab = tabs.get(a.tab);
      const many = tabCounts.get(a.tab) > 1;
      const raw = tab ? tabTitle(many ? { ...tab, named: false } : tab, many ? a : leads.get(a.tab)) : (a.title || a.program?.name || "");
      return /^\d+$/.test(raw) ? (a.program?.name || raw) : raw;
    };

    const agentsBySpace = new Map();
    for (const a of agentList) {
      if (!agentsBySpace.has(a.space)) agentsBySpace.set(a.space, []);
      agentsBySpace.get(a.space).push(a);
    }

    // Order spaces with worktrees nested under their main checkout.
    const rawList = sp.map((w, i) => ({ w, i, g: this.git[where(w, ps)] ?? null }));
    const mains = new Set(rawList.filter((r) => r.g && !r.g.linked).map((r) => r.g.repo));
    const isNested = (r) => r.g?.linked && mains.has(r.g.repo);
    const orderedSpaces = [];
    const placed = new Set();
    for (const r of rawList) {
      if (isNested(r)) continue;
      orderedSpaces.push({ ...r, tree: null });
      if (!r.g || r.g.linked || placed.has(r.g.repo)) continue;
      placed.add(r.g.repo);
      const kids = rawList.filter((k) => isNested(k) && k.g.repo === r.g.repo);
      kids.forEach((k, n) => orderedSpaces.push({ ...k, tree: n === kids.length - 1 ? "└─" : "├─" }));
    }

    const folderIds = new Set(st.folders.map((f) => f.id));
    const orderedAgents = [];
    const rows = [];
    this.activeAt = -1;

    if (collapsed) {
      orderedSpaces.forEach((r, idx) => {
        if (r.w.active) this.activeAt = idx;
        rows.push(this.compactSpace(r.w, r.i, t));
        for (const a of agentsBySpace.get(r.w.id) ?? []) orderedAgents.push(a);
      });
    } else {
      const renderSpaceBlock = (r, inFolder) => {
        const spAgents = agentsBySpace.get(r.w.id) ?? [];
        if (r.w.active) this.activeAt = rows.length;
        rows.push(this.spaceRow(r.w, r.i, r.g, r.tree, spAgents, inFolder, t, collapsedSpaces));
        for (const a of spAgents) orderedAgents.push(a);
        if (!collapsedSpaces.has(r.w.id)) {
          const indent = inFolder ? 24 : 14;
          spAgents.forEach((a, idx) => {
            const subs = this.tree(allTerms, a.address);
            rows.push(...this.agentRow(t, a, subs, idx === spAgents.length - 1, indent, now, agentLabel(a), allTerms, shown, collapsedAgents));
          });
        }
      };

      for (const f of st.folders) {
        const fSpaces = orderedSpaces.filter((r) => st.spaceFolder[r.w.id] === f.id);
        const fAgents = fSpaces.flatMap((r) => agentsBySpace.get(r.w.id) ?? []);
        rows.push(this.folderRow(f, fSpaces, fAgents, t));
        if (!f.collapsed) {
          for (const r of fSpaces) renderSpaceBlock(r, true);
        } else {
          for (const a of fAgents) orderedAgents.push(a);
        }
      }

      const ungrouped = orderedSpaces.filter((r) => !folderIds.has(st.spaceFolder[r.w.id]));
      for (const r of ungrouped) renderSpaceBlock(r, false);
    }

    setAgentOrder(orderedAgents.map((a) => a.address));

    const active = sp.find((p) => p.active)?.id;
    if (active !== this.revealed || this.activeAt !== this.revealedAt) {
      this.revealed = active;
      this.revealedAt = this.activeAt;
      if (this.activeAt >= 0) this.scroll.scroll_to_item(this.activeAt);
    }

    return v_flex()
      .relative()
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .text_size(13)
      .on_window_mouse_move((e, cx) => {
        if (!this.pressed) return;
        if (e.pressed_button !== "left") {
          this.finishDrag(cx);
          return;
        }
        const z = settings()?.zoom || 1;
        const lx = (e.local_position?.x ?? 0) / z;
        const ly = (e.local_position?.y ?? 0) / z;
        const wx = (e.position?.x ?? 0) / z;
        const wy = (e.position?.y ?? 0) / z;
        if (!this.dragging && this.dragStart) {
          const dist = Math.hypot(wx - this.dragStart.x, wy - this.dragStart.y);
          if (dist < 5) return;
          this.dragging = true;
          this.dragPos = { x: lx, y: ly };
          this.dragVel = { x: 0, y: 0 };
          this.startDragPhysics(cx);
        }
        this.dragTarget = { x: lx, y: ly };
        cx.notify();
      })
      .on_window_mouse_up("left", (_e, cx) => {
        if (this.pressed) this.finishDrag(cx);
      })
      .child(
        h_flex()
          .h(31)
          .pl(16)
          .pr(10)
          .items_center()
          .justify_between()
          .text_size(11.5)
          .text_color(t.dim)
          .when(collapsed, (el) => el.pl(0).pr(0).justify_center())
          .when(!collapsed, (el) => el.child("Spaces"))
          .child(
            h_flex()
              .gap(2)
              .items_center()
              .when(!collapsed, (el) =>
                el.child(
                  div()
                    .id("folder-new")
                    .size(26)
                    .flex_none()
                    .flex()
                    .items_center()
                    .justify_center()
                    .rounded(6)
                    .tooltip("New folder")
                    .hover((s) => s.bg(t.hover).text_color(t.foreground))
                    .on_click(() => this.openFolderPrompt())
                    .child(svg("mods/workspace-chrome/folder-plus.svg").size(14)),
                ),
              )
              .child(
                div()
                  .id("space-new")
                  .size(26)
                  .flex_none()
                  .flex()
                  .items_center()
                  .justify_center()
                  .rounded(6)
                  .tooltip("New space")
                  .hover((s) => s.bg(t.hover).text_color(t.foreground))
                  .on_click(() => run("space.new"))
                  .child(svg("mods/workspace-chrome/plus.svg").size(14)),
              ),
          ),
      )
      .child(
        v_flex()
          .flex_1()
          .min_h(0)
          .px(collapsed ? 0 : 8)
          .pb(14)
          .overflow_y_scrollbar()
          .mode("always")
          .track_scroll(this.scroll)
          .on_size_change((_size, cx) => {
            if (this.activeAt >= 0) {
              this.scroll.scroll_to_item(this.activeAt);
              cx.notify();
            }
          })
          .children(rows),
      )
      .when(this.dragging, (el) => el.child(this.renderDragGhost(t, sp)));
  }
}
