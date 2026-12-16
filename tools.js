"use strict";
/* Tools: check tools out to a job, truck or person, track where they are, usage and service.
   Loaded after slips.js and shares its helpers. Database rules are in supabase/006_tools.sql. */

const TD = 864e5;
let toolSel = null, toolChip = "all", toolQ = "", toolView = "crib", toolSort = { k: "name", d: 1 }, toolAll = false;
let toolCamWanted = false, toolBusy = false, toolLast = null, toolPick = null, toolTo = "job";
const toolEv = {};

// ---------- data ----------
async function loadTools() {
  S.toolsOn = false; S.tools = []; S.tco = [];
  if (!S.cur) return;
  try {
    S.tools = await ok(sb.from("tools").select("*").eq("home_location", S.cur).order("name"));
    S.toolsOn = true;
    const since = new Date(Date.now() - 90 * TD).toISOString();
    const [open, recent] = await Promise.all([
      ok(sb.from("tool_checkouts").select("*").is("returned_at", null).order("out_at", { ascending: false }).limit(2000)),
      ok(sb.from("tool_checkouts").select("*").gte("out_at", since).order("out_at", { ascending: false }).limit(3000)),
    ]);
    const seen = new Set(), ids = new Set(S.tools.map(t => t.id));
    S.tco = [...open, ...recent].filter(c => ids.has(c.tool_id) && !seen.has(c.id) && seen.add(c.id)).sort((a, b) => b.out_at.localeCompare(a.out_at));
  } catch (e) {
    S.toolsOn = false;
    if (!/relation|schema cache|does not exist|PGRST205|42P01/i.test((e && (e.message || e.code)) || "")) console.warn("tools", e);
  }
}
const toolByCode = c => S.tools.find(t => t.code === String(c || "").trim().toUpperCase());
const toolById = id => S.tools.find(t => t.id === id);
function toolInfo(t) {
  const op = S.tco.filter(c => c.tool_id === t.id && !c.returned_at), now = Date.now();
  const outQ = op.reduce((a, c) => a + c.qty, 0), overdue = op.some(c => c.due_at && Date.parse(c.due_at) < now);
  const svc = t.next_service ? Math.ceil((Date.parse(t.next_service + "T00:00:00") - now) / TD) : null;
  const svcDue = svc !== null && svc <= 14 && t.status !== "retired";
  const st = t.status === "retired" ? "retired" : t.status === "repair" ? "repair" : outQ > 0 ? (overdue ? "overdue" : "out") : "avail";
  const oldest = op.length ? Math.min(...op.map(c => Date.parse(c.out_at))) : null;
  return { t, op, outQ, avail: t.qty_total - outQ, overdue, svc, svcDue, st, oldest };
}
const TYPE = { job: "Job", truck: "", person: "" };
const toWhere = c => (TYPE[c.to_type] ? TYPE[c.to_type] + " " : "") + c.to_ref;
function whereOf(i) {
  if (!i.op.length) return i.st === "repair" ? "In repair" : i.st === "retired" ? "Retired" : "Tool room";
  if (i.t.kind === "serial") return toWhere(i.op[0]);
  const parts = i.op.slice(0, 2).map(c => `${c.qty} → ${toWhere(c)}`);
  return parts.join(", ") + (i.op.length > 2 ? ` +${i.op.length - 2} more` : "");
}
const durTxt = ms => { const h = ms / 36e5; return h < 1 ? "< 1 hr" : h < 24 ? `${Math.round(h)} hr` : `${Math.round(h / 24)} day${Math.round(h / 24) === 1 ? "" : "s"}`; };
const dShort = d => new Date(d).toLocaleDateString([], { month: "short", day: "numeric" });
const tLabel = { avail: "Available", out: "Out", overdue: "Overdue", repair: "In repair", retired: "Retired" };
const tBadge = i => { const label = i.t.kind === "bulk" && i.outQ > 0 && i.st !== "overdue" ? `${i.outQ} of ${i.t.qty_total} out` : tLabel[i.st]; return `<span class="sb t-${i.st}">${label}</span>`; };
const toolRows = () => S.tools.map(toolInfo);

// ---------- router ----------
function renderTools() {
  if (!S.toolsOn) { $("#v-tools").innerHTML = '<div class="empty"><b>Tools aren\'t set up yet</b>The tools database update (006) hasn\'t been run.</div>'; return; }
  isDesk() ? renderToolsDesk() : renderToolsPhone();
}

// ---------- DESKTOP ----------
function renderToolsDesk() {
  const v = $("#v-tools"), mg = isManager(), all = toolRows(), live = all.filter(i => i.st !== "retired");
  const cnt = { all: live.length, avail: 0, out: 0, overdue: 0, repair: 0, svc: 0 };
  live.forEach(i => { if (i.st === "avail") cnt.avail++; if (i.outQ > 0) cnt.out++; if (i.overdue) cnt.overdue++; if (i.st === "repair") cnt.repair++; if (i.svcDue) cnt.svc++; });
  const kpi = (cls, label, val, sub, c) => `<div class="kc ${cls}" ${c ? `data-act="toolChip" data-c="${c}" style="cursor:pointer"` : ""}><div class="kl">${label}</div><div class="kv">${val}</div><div class="ksub">${sub}</div></div>`;
  v.innerHTML = `<div class="stk">
    <div class="dhead"><div><div class="eyebrow">${esc(curName())}</div><h2>Tool crib</h2><p class="sub">${live.length.toLocaleString()} tools · live status</p></div>
      <div class="row"><div class="stk-chips"><button class="sch ${toolView === "crib" ? "on" : ""}" data-act="toolView" data-v="crib">Crib</button><button class="sch ${toolView === "usage" ? "on" : ""}" data-act="toolView" data-v="usage">Usage</button></div>
      ${mg ? `<button class="btn light sm" data-act="toolExport">Export</button><button class="btn light sm" data-act="toolImport">Import tools</button><button class="btn light sm" data-act="toolLabels">Print labels</button><button class="btn dark sm" data-act="toolAdd">+ Add tool</button>` : ""}</div></div>
    <div class="kp5 tk-k">${kpi("", "Tools", cnt.all, `${cnt.avail} available`, "all")}${kpi("", "Checked out", cnt.out, "on jobs, trucks, people", "out")}${kpi(cnt.overdue ? "crit" : "", "Overdue", cnt.overdue, "past their due date", "overdue")}${kpi(cnt.repair ? "warn" : "", "In repair", cnt.repair, "can't be checked out", "repair")}${kpi(cnt.svc ? "warn" : "", "Service due", cnt.svc, "within 14 days", "svc")}</div>
    <div id="toolBody" style="margin-top:14px"></div></div>`;
  toolView === "usage" ? usageView(all) : cribView(all);
}

function cribView(all) {
  const rank = { overdue: 0, out: 1, repair: 2, avail: 3, retired: 4 };
  const terms = toolQ.toLowerCase().split(/\s+/).filter(Boolean);
  const keep = i => (toolChip === "all" ? i.st !== "retired" : toolChip === "avail" ? i.st === "avail" : toolChip === "out" ? i.outQ > 0 : toolChip === "overdue" ? i.overdue : toolChip === "repair" ? i.st === "repair" : i.svcDue)
    && terms.every(x => [i.t.code, i.t.name, i.t.category, i.t.serial_no, ...i.op.map(c => c.to_ref + " " + (c.foreman || ""))].join(" ").toLowerCase().includes(x));
  const k = toolSort.k, d = toolSort.d;
  const val = { name: i => i.t.name.toLowerCase(), status: i => rank[i.st], where: i => whereOf(i).toLowerCase(), out: i => i.oldest ?? 9e15, svc: i => i.svc ?? 9e9 };
  const rows = all.filter(keep).sort((a, b) => { const x = val[k](a), y = val[k](b); return (x < y ? -1 : x > y ? 1 : 0) * d || a.t.name.localeCompare(b.t.name); });
  const shown = toolAll ? rows : rows.slice(0, 250);
  const th = (key, label, cls = "") => `<th class="${cls} ${k === key ? "on" : ""}" data-act="toolSort" data-k="${key}">${label}<i>${k === key ? (d > 0 ? "▲" : "▼") : ""}</i></th>`;
  const chip = (id, label) => `<button class="sch c-${id} ${toolChip === id ? "on" : ""}" data-act="toolChip" data-c="${id}">${label}</button>`;
  const sel = toolSel && toolById(toolSel);
  $("#toolBody").innerHTML = `<div class="stk-bar"><div class="stk-q"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg><input id="toolQ" placeholder="Search tool, ID, job, truck or person" value="${esc(toolQ)}" autocomplete="off"></div>
      <div class="stk-chips">${chip("all", "All")}${chip("avail", "Available")}${chip("out", "Out")}${chip("overdue", "Overdue")}${chip("repair", "Repair")}${chip("svc", "Service due")}</div></div>
    <div class="stk-wrap ${sel ? "withp" : ""}"><div class="stk-card"><div class="stk-scroll"><table class="stk-t"><thead><tr>${th("name", "Tool")}${th("status", "Status")}${th("where", "Where it is")}${th("out", "Out for")}${th("svc", "Service")}</tr></thead><tbody>
    ${shown.map(i => `<tr class="${toolSel === i.t.id ? "sel" : ""}" data-act="toolOpen" data-id="${i.t.id}">
      <td><div class="nm">${esc(i.t.name)}</div><div class="cd">${esc(i.t.code)}${i.t.category ? " · " + esc(i.t.category) : ""}</div></td>
      <td>${tBadge(i)}</td>
      <td>${esc(whereOf(i))}${i.op[0]?.foreman ? `<div class="cd">${esc(i.op[0].foreman)}</div>` : ""}</td>
      <td>${i.oldest ? `${durTxt(Date.now() - i.oldest)}${i.op.some(c => c.due_at) ? `<div class="cd ${i.overdue ? "late" : ""}">due ${dShort(Math.min(...i.op.filter(c => c.due_at).map(c => Date.parse(c.due_at))))}</div>` : ""}` : '<span class="u">—</span>'}</td>
      <td>${i.t.next_service ? `${dShort(i.t.next_service + "T00:00:00")}<div class="cd ${i.svc <= 0 ? "late" : ""}">${i.svc <= 0 ? "overdue" : "in " + i.svc + " days"}</div>` : '<span class="u">—</span>'}</td></tr>`).join("")}
    </tbody></table>${rows.length ? "" : `<div class="empty"><b>${all.length ? "No matches" : "No tools yet"}</b>${all.length ? "Try fewer words or a different filter." : isManager() ? "Add your first tool with + Add tool." : "A manager needs to add tools first."}</div>`}</div>
    <div class="stk-foot"><span>Showing ${shown.length.toLocaleString()} of ${rows.length.toLocaleString()}</span>${rows.length > shown.length ? `<button class="btn light sm" data-act="toolAll">Show all ${rows.length.toLocaleString()}</button>` : ""}</div></div>${sel ? toolPanel(toolInfo(sel)) : ""}</div>`;
  const q = $("#toolQ");
  q.oninput = e => { toolQ = e.target.value; toolAll = false; const p = e.target.selectionStart; cribView(toolRows()); const n = $("#toolQ"); n.focus(); n.setSelectionRange(p, p); };
}

async function toolEvents(id) {
  if (toolEv[id]) return;
  toolEv[id] = [];
  try { toolEv[id] = await ok(sb.from("tool_events").select("*").eq("tool_id", id).order("ts", { ascending: false }).limit(8)); } catch { /* history is optional */ }
  if (tab === "tools" && toolSel === id && isDesk() && toolView === "crib") cribView(toolRows());
}
function toolPanel(i) {
  const t = i.t, mg = isManager(); toolEvents(t.id);
  const hist = S.tco.filter(c => c.tool_id === t.id).slice(0, 8);
  const btn = (a, ic, tx, cls = "") => `<button class="${cls}" data-act="${a}" data-id="${t.id}">${ic}${tx}</button>`;
  const fact = (l, v) => `<div><small>${l}</small><b>${v}</b></div>`;
  const evs = (toolEv[t.id] || []).filter(e => e.event !== "added" || true).slice(0, 5);
  return `<aside class="stk-p" aria-label="Tool details">
    <div class="sp-h"><div><div class="cd">${esc(t.code)}${t.serial_no ? " · S/N " + esc(t.serial_no) : ""}</div><h3>${esc(t.name)}</h3></div><button class="x" data-act="toolClose" aria-label="Close">✕</button></div>
    <div class="sp-q"><span class="sb t-${i.st}" style="font-size:14px">${tLabel[i.st]}</span>${t.kind === "bulk" ? `<span>${i.avail} of ${t.qty_total} available</span>` : ""}</div>
    <div class="sp-n">${i.op.length ? esc(whereOf(i)) + (i.op[0].foreman ? " · foreman " + esc(i.op[0].foreman) : "") : whereOf(i)}</div>
    <div class="sp-g" style="margin-top:12px">${fact("Category", esc(t.category || "—"))}${fact("Type", t.kind === "bulk" ? "Counted (" + t.qty_total + ")" : "Single tool")}${fact("Value", t.cost != null ? "$" + Number(t.cost).toLocaleString() : "—")}${fact("Next service", t.next_service ? dShort(t.next_service + "T00:00:00") : "—")}</div>
    ${t.note ? `<div class="sp-n" style="margin-bottom:10px">${esc(t.note)}</div>` : ""}
    <div class="sp-a">${mg ? btn("toolEdit", ICON.edit, "Edit") + btn("toolLabel", ICON.bar, "Print label") + (i.op.length ? btn("toolReturnForm", ICON.move, "Return it") : "") + ((t.service_every_days || t.next_service) ? btn("toolService", ICON.fix, "Mark serviced") : "")
      + (t.status === "active" && !i.op.length ? btn("toolStatus", ICON.hist, "Send to repair").replace('data-id', 'data-s="repair" data-id') : "") + (t.status === "repair" ? btn("toolStatus", ICON.fix, "Back in service").replace('data-id', 'data-s="active" data-id') : "")
      + (t.status !== "retired" && !i.op.length ? btn("toolStatus", ICON.del, "Retire tool", "del").replace('data-id', 'data-s="retired" data-id') : "") + (t.status === "retired" ? btn("toolStatus", ICON.fix, "Bring back").replace('data-id', 'data-s="active" data-id') : "")
      : `<div class="sp-n">Check tools out and in from the phone.</div>`}</div>
    <div class="sp-s">Checkout history</div>
    ${hist.map(c => `<div class="sp-r"><div><b>${esc(toWhere(c))}${t.kind === "bulk" ? " ×" + c.qty : ""}</b>${c.foreman ? ` <span>${esc(c.foreman)}</span>` : ""}<div class="cd">${esc(c.out_by_name)} · ${dShort(c.out_at)} → ${c.returned_at ? dShort(c.returned_at) : "out now"}${c.condition_in && c.condition_in !== "ok" ? " · " + c.condition_in.replace("_", " ") : ""}</div></div><em>${durTxt((c.returned_at ? Date.parse(c.returned_at) : Date.now()) - Date.parse(c.out_at))}</em></div>`).join("") || '<div class="sp-n">Never checked out.</div>'}
    ${evs.length ? `<div class="sp-s" style="margin-top:12px">Service &amp; status</div>${evs.map(e => `<div class="sp-r"><div><b>${esc(e.event)}</b>${e.detail ? ` <span>${esc(e.detail)}</span>` : ""}<div class="cd">${esc(e.user_name)} · ${dShort(e.ts)}</div></div></div>`).join("")}` : ""}
  </aside>`;
}

// ---------- usage view ----------
function usageView(all) {
  const now = Date.now(), since = now - 90 * TD, byT = {}, byJ = {};
  S.tco.forEach(c => {
    const end = c.returned_at ? Date.parse(c.returned_at) : now, start = Math.max(Date.parse(c.out_at), since); if (end < start) return;
    const days = c.qty * (end - start) / TD;
    const a = (byT[c.tool_id] ||= { n: 0, days: 0 }); a.n++; a.days += days;
    if (c.to_type === "job") { const j = (byJ[c.to_ref] ||= { tools: new Set(), n: 0, days: 0 }); j.tools.add(c.tool_id); j.n++; j.days += days; }
  });
  const top = (arr, f, n = 8) => { const m = Math.max(1, ...arr.slice(0, n).map(f)); return arr.slice(0, n).map(x => [x, f(x) / m]); };
  const tools = all.filter(i => byT[i.t.id]).map(i => ({ i, ...byT[i.t.id] })).sort((a, b) => b.days - a.days);
  const jobs = Object.entries(byJ).map(([job, v]) => ({ job, ...v, tools: v.tools.size })).sort((a, b) => b.days - a.days);
  const idle = all.filter(i => i.st !== "retired" && i.t.kind === "serial" && !byT[i.t.id] && Date.parse(i.t.created_at) < since).sort((a, b) => (b.t.cost || 0) - (a.t.cost || 0));
  const svc = all.filter(i => i.svcDue).sort((a, b) => a.svc - b.svc);
  const row = (name, sub, frac, right, cls = "") => `<div class="rk"><div class="rk-t"><div class="rk-n">${name}</div><div class="rk-s">${sub}</div></div><div class="rk-b"><div class="meter sm ${cls}"><i style="width:${Math.max(4, Math.round(frac * 100))}%"></i></div><b>${right}</b></div></div>`;
  const card = (title, sub, body) => `<div class="tk-card"><h3>${title}</h3><p class="sub">${sub}</p>${body || '<div class="sp-n">Nothing to show yet.</div>'}</div>`;
  const idleVal = idle.reduce((a, i) => a + (Number(i.t.cost) || 0), 0);
  $("#toolBody").innerHTML = `<div class="tk-g">
    ${card("Most used tools", "Tool-days out in the last 90 days", top(tools, x => x.days).map(([x, f]) => row(esc(x.i.t.name), `${esc(x.i.t.code)} · ${x.n} checkout${x.n === 1 ? "" : "s"}`, f, Math.round(x.days) + " d")).join(""))}
    ${card("Jobs using the most tools", "Tool-days by job, last 90 days", top(jobs, x => x.days).map(([x, f]) => row(esc(x.job), `${x.tools} tool${x.tools === 1 ? "" : "s"} · ${x.n} checkout${x.n === 1 ? "" : "s"}`, f, Math.round(x.days) + " d")).join(""))}
    ${card("Not used in 90 days", idle.length ? `${idle.length} tools${idleVal ? " · $" + Math.round(idleVal).toLocaleString() + " sitting idle" : ""}` : "Every tool has been out", idle.slice(0, 8).map(i => row(esc(i.t.name), esc(i.t.code), 0, i.t.cost != null ? "$" + Number(i.t.cost).toLocaleString() : "—")).join(""))}
    ${card("Service &amp; calibration due", "Next 14 days and overdue", svc.slice(0, 8).map(i => row(esc(i.t.name), `${esc(i.t.code)} · ${dShort(i.t.next_service + "T00:00:00")}`, i.svc <= 0 ? 1 : Math.max(.1, 1 - i.svc / 14), i.svc <= 0 ? "overdue" : i.svc + " d", i.svc <= 0 ? "bad" : "")).join(""))}
  </div>`;
}

// ---------- manager forms ----------
function toolForm(t) {
  const e = t || { kind: "serial", qty_total: 1 };
  const f = modal(`<h3>${t ? "Edit tool" : "Add tool"}</h3>
    ${t ? "" : `<label>Type<select name="kind" id="tkKind"><option value="serial">One tool with its own ID (drill, meter)</option><option value="bulk">A count of the same thing (ladders, cords)</option></select></label>`}
    <label>Name<input name="name" value="${esc(e.name || "")}" placeholder="e.g. Hilti TE 6-A22 hammer drill" required></label>
    <div class="row"><label class="grow" style="margin-top:12px">Category<input name="category" value="${esc(e.category || "")}" placeholder="Power, Test, Ladders" list="tkCats"></label>
    <label class="grow" style="margin-top:12px" id="tkSerialL">Serial number<input name="serial" value="${esc(e.serial_no || "")}"></label>
    <label class="grow" style="margin-top:12px;display:${(e.kind === "bulk") ? "block" : "none"}" id="tkQtyL">How many<input name="qty" type="number" min="1" value="${e.qty_total || 1}"></label></div>
    <datalist id="tkCats">${[...new Set(S.tools.map(x => x.category).filter(Boolean))].map(c => `<option value="${esc(c)}">`).join("")}</datalist>
    <div class="row"><label class="grow" style="margin-top:12px">Value ($)<input name="cost" type="number" step="0.01" min="0" value="${e.cost ?? ""}"></label>
    <label class="grow" style="margin-top:12px">Bought on<input name="bought" type="date" value="${e.bought_on || ""}"></label></div>
    <div class="row"><label class="grow" style="margin-top:12px">Service every (days)<input name="every" type="number" min="1" value="${e.service_every_days ?? ""}" placeholder="optional"></label>
    <label class="grow" style="margin-top:12px">Next service<input name="next" type="date" value="${e.next_service || ""}"></label></div>
    <label>Notes<input name="note" value="${esc(e.note || "")}"></label>
    <div class="err"></div><div class="row"><button type="button" class="btn light" data-act="mclose">Cancel</button><button class="btn dark">Save</button></div>`,
    async fd => {
      const kind = t ? t.kind : fd.get("kind"), num = k => (fd.get(k) === "" ? null : Number(fd.get(k)));
      const common = [fd.get("name"), fd.get("category"), fd.get("serial"), num("qty") || 1];
      if (t) await rpc("update_tool", { p_id: t.id, p_name: fd.get("name"), p_category: fd.get("category"), p_serial: fd.get("serial"), p_qty: kind === "bulk" ? num("qty") || 1 : 1, p_cost: num("cost"), p_bought: fd.get("bought") || null, p_service_days: num("every"), p_next_service: fd.get("next") || null, p_note: fd.get("note") });
      else {
        const r = await rpc("add_tool", { p_name: fd.get("name"), p_category: fd.get("category"), p_kind: kind, p_serial: fd.get("serial"), p_qty: num("qty") || 1, p_location: S.cur, p_cost: num("cost"), p_bought: fd.get("bought") || null, p_service_days: num("every"), p_next_service: fd.get("next") || null, p_note: fd.get("note") });
        toolSel = null; await loadTools(); closeModal(); refresh();
        const nt = toolByCode(r.code); if (nt) { toolSel = nt.id; refresh(); }
        toast(`Added ${r.code}. Print its label next.`); return;
      }
      await loadTools(); closeModal(); refresh();
    });
  const k = $("#tkKind", f);
  if (k) k.onchange = () => { $("#tkQtyL", f).style.display = k.value === "bulk" ? "block" : "none"; $("#tkSerialL", f).style.display = k.value === "bulk" ? "none" : "block"; };
}
function toolLabelDoc(ts) {
  return ts.map(t => `<div class="bl tl"><div class="bl-top"><span>CARR &amp; DUFF</span><b>TOOL</b></div>
    <div class="tl-n">${esc(t.name)}</div>${t.serial_no ? `<div class="bl-row"><small>Serial</small>${esc(t.serial_no)}</div>` : ""}
    <div class="bl-row"><small>Property of</small>Carr &amp; Duff · ${esc(curName())}</div>
    <div class="bl-bc" style="margin-top:auto">${bar(t.code, 90)}<div class="lc" style="font-size:22pt">${esc(t.code)}</div></div></div>`).join("");
}
function returnForm(t, i) {
  const bulk = t.kind === "bulk";
  const f = modal(`<h3>Return ${esc(t.name)}</h3><p class="meta">${esc(whereOf(i))}</p>
    ${bulk ? `<label>How many are coming back<input name="qty" type="number" min="1" max="${i.outQ}" value="${i.outQ}"></label>` : ""}
    <label>Condition<select name="cond"><option value="ok">OK</option><option value="needs_repair">Needs repair</option><option value="lost">Lost</option></select></label>
    <label>Note<input name="note" placeholder="optional"></label><div class="err"></div>
    <div class="row"><button type="button" class="btn light" data-act="mclose">Cancel</button><button class="btn dark">Return</button></div>`,
    async fd => { await rpc("return_tool", { p_code: t.code, p_qty: bulk ? Number(fd.get("qty")) : null, p_condition: fd.get("cond"), p_note: fd.get("note") }); await loadTools(); closeModal(); refresh(); toast("Returned."); });
}

function toolImportFlow(file) {
  const r = new FileReader();
  r.onload = () => {
    const rows = parseCSV(String(r.result));
    if (rows.length < 2) return toast("That file has no rows.", true);
    const head = rows[0].map(h => h.trim().toLowerCase()), col = (...n) => head.findIndex(h => n.includes(h));
    const ni = col("name", "tool", "description"), ci = col("category", "type of tool", "group"), si = col("serial", "serial number", "serial no", "s/n"), ti = col("type", "kind"),
      qi = col("quantity", "qty", "count", "how many"), vi = col("value", "cost", "price"), di = col("service days", "service every", "service every (days)", "calibration days"),
      xi = col("next service", "next calibration", "calibration due"), oi = col("notes", "note"), ii = col("id", "tool id", "code");
    if (ni < 0) return toast("The file needs a Name column.", true);
    const have = new Set(S.tools.map(t => (t.name + "|" + (t.serial_no || "")).toLowerCase()));
    const plan = [], skip = [];
    rows.slice(1).forEach(row => {
      const name = (row[ni] || "").trim(); if (!name) return;
      const serial = si >= 0 ? (row[si] || "").trim() : "", qty = qi >= 0 ? parseInt(row[qi], 10) || 1 : 1;
      const tp = ti >= 0 ? (row[ti] || "").trim().toLowerCase() : "", kind = tp.startsWith("b") || tp.startsWith("c") ? "bulk" : tp.startsWith("s") ? "serial" : qty > 1 && !serial ? "bulk" : "serial";
      if (have.has((name + "|" + serial).toLowerCase())) return skip.push(name);
      have.add((name + "|" + serial).toLowerCase());
      const num = i => (i >= 0 && String(row[i] || "").trim() !== "" ? Number(String(row[i]).replace(/[$,]/g, "")) : null);
      const dt = i => { const v = i >= 0 ? (row[i] || "").trim() : ""; const d = v && new Date(v); return d && !isNaN(d) ? d.toLocaleDateString("en-CA") : null; };
      plan.push({ name, kind, serial, qty: Math.max(1, qty), category: ci >= 0 ? (row[ci] || "").trim() : "", cost: num(vi), every: num(di), next: dt(xi), note: oi >= 0 ? (row[oi] || "").trim() : "", code: ii >= 0 ? (row[ii] || "").trim() : "" });
    });
    if (!plan.length) return toast(skip.length ? "Those tools are already in the list." : "No usable rows found.", true);
    modal(`<h3>Import preview</h3><p class="meta">${plan.length} tools to add (${plan.filter(p => p.kind === "bulk").length} counted items)${skip.length ? `, ${skip.length} already in the list and skipped` : ""}. IDs are assigned automatically (T-0001 and on).</p>
      <div class="sp-n" style="max-height:140px;overflow:auto">${plan.slice(0, 6).map(p => esc(p.name)).join("<br>")}${plan.length > 6 ? "<br>…" : ""}</div><div class="err"></div><div id="impProg" class="meta"></div>
      <div class="row"><button type="button" class="btn light" data-act="mclose">Cancel</button><button class="btn dark">Import ${plan.length}</button></div>`, async (fd, f) => {
      let n = 0;
      for (const p of plan) {
        await rpc("add_tool", { p_name: p.name, p_category: p.category, p_kind: p.kind, p_serial: p.serial, p_qty: p.qty, p_location: S.cur, p_cost: p.cost, p_bought: null, p_service_days: p.every, p_next_service: p.next, p_note: p.note, p_code: p.code || null });
        $("#impProg", f).textContent = `Added ${++n} of ${plan.length}…`;
      }
      await loadTools(); closeModal(); refresh(); toast(`Imported ${n} tools.`);
    });
  };
  r.readAsText(file);
}
function toolLabelsForm() {
  const cats = [...new Set(S.tools.filter(t => t.status !== "retired").map(t => t.category || "No category"))].sort();
  const f = modal(`<h3>Print tool labels</h3><p class="meta">One 4×6 label per tool, with its barcode, for the label printer.</p>
    <label>Which tools<select name="cat"><option value="">All tools (${S.tools.filter(t => t.status !== "retired").length})</option>${cats.map(c => `<option>${esc(c)}</option>`).join("")}</select></label><div class="err"></div>
    <div class="row"><button type="button" class="btn light" data-act="mclose">Cancel</button><button class="btn dark">Print</button></div>`, fd => {
    const c = fd.get("cat"), list = S.tools.filter(t => t.status !== "retired" && (!c || (t.category || "No category") === c));
    if (!list.length) throw new Error("No tools to print.");
    closeModal(); printDoc(toolLabelDoc(list), "@page { size: 4in 6in; margin: 0; }");
  });
}

// ---------- PHONE ----------
function renderToolsPhone() {
  const v = $("#v-tools");
  if (!$("#toolCam", v)) {
    v.innerHTML = `<h2 class="first">Tools</h2><p class="sub">Scan a tool's label to check it out or bring it back.</p>
      ${isManager() ? '<div class="row wrap"><button class="btn dark sm" data-act="toolAdd">+ Add tool</button><button class="btn light sm" data-act="toolImport">Import tools</button></div>' : ""}
      <div class="cam" id="toolCam"><video id="toolVideo" playsinline muted></video><div class="frame"><i></i><i></i><i></i><i></i></div>
        <div class="camInner"><svg viewBox="0 0 24 24" class="big"><path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M7 12h10"/></svg><p id="toolCamMsg">Point the camera at a tool label</p><button class="btn dark" data-act="toolCamStart">Start camera</button></div>
        <button class="stop" data-act="toolCamStop">Stop</button></div>
      <form id="toolForm" class="find"><input id="toolCode" placeholder="Or type the tool ID, like T-0007" autocomplete="off" autocapitalize="characters"><button class="btn light">Look up</button></form>
      <div id="toolCard"></div><h2>Out now</h2><p class="sub">Everything checked out at ${esc(curName())}.</p><div id="toolOut"></div>
      <datalist id="tkTrucks"></datalist>`;
    $("#toolForm").onsubmit = e => { e.preventDefault(); const c = $("#toolCode").value.trim(); if (c) { $("#toolCode").value = ""; toolLookup(c); } };
  }
  $("#toolCard").innerHTML = toolPhoneCard();
  const open = toolRows().filter(i => i.op.length).sort((a, b) => (a.oldest ?? 0) - (b.oldest ?? 0));
  $("#toolOut").innerHTML = open.length ? open.map(i => `<div class="card slip" data-act="toolPick" data-id="${i.t.id}" style="cursor:pointer"><div class="top2"><div><h3>${esc(i.t.name)}</h3><div class="meta">${esc(i.t.code)} &middot; ${esc(whereOf(i))}</div></div>${tBadge(i)}</div>
      <div class="meta">Out ${durTxt(Date.now() - i.oldest)}${i.op[0].due_at ? " &middot; due " + dShort(i.op[0].due_at) : ""}</div></div>`).join("") : '<div class="empty">Nothing is checked out.</div>';
}
function toolLookup(code) {
  const t = toolByCode(code);
  if (!t) { toolLast = { bad: `No tool with the ID "${String(code).toUpperCase()}".` }; toolPick = null; navigator.vibrate && navigator.vibrate([250, 100, 250]); }
  else { toolPick = t.id; toolLast = null; navigator.vibrate && navigator.vibrate(80); }
  toolTo = "job"; if (tab === "tools") renderTools();
}
function toolPhoneCard() {
  if (toolLast?.done) return `<div class="card scanres good"><h3>${esc(toolLast.done)}</h3><div class="meta">${esc(toolLast.sub || "")}</div></div>`;
  if (toolLast?.bad) return `<div class="card scanres bad"><h3>Problem</h3><div class="meta" style="color:var(--ink);font-size:16px">${esc(toolLast.bad)}</div></div>`;
  const t = toolPick && toolById(toolPick); if (!t) return "";
  const i = toolInfo(t);
  const head = `<div class="top2"><div><h3>${esc(t.name)}</h3><div class="meta">${esc(t.code)}${t.serial_no ? " &middot; S/N " + esc(t.serial_no) : ""}</div></div>${tBadge(i)}</div>`;
  if (t.status !== "active") return `<div class="card scanres bad">${head}<div class="meta" style="color:var(--ink);font-size:16px;margin-top:8px">${t.status === "repair" ? "In repair. It can't be checked out." : "Retired."}</div></div>`;
  const outForm = `<form id="toolOutForm" class="tk-f"><div class="seg tk-seg">${[["job", "Job"], ["truck", "Truck"], ["person", "Person"]].map(([k, l]) => `<button type="button" class="${toolTo === k ? "on" : ""}" data-act="toolTo" data-to="${k}">${l}</button>`).join("")}</div>
      ${toolTo === "job" ? `<label>Job number<input name="job" list="jobs" autocapitalize="characters" required></label><label>Foreman<input name="foreman" list="foremenList"><datalist id="foremenList">${S.foremen.map(n => `<option value="${esc(n)}">`).join("")}</datalist></label>`
        : toolTo === "truck" ? `<label>Truck<select name="ref" required><option value="">Choose…</option>${S.trucks.filter(x => x.active).map(x => `<option>${esc(x.name)}</option>`).join("")}</select></label>`
        : `<label>Person<input name="ref" placeholder="Name" required></label>`}
      ${t.kind === "bulk" ? `<label>How many (${i.avail} available)<input name="qty" type="number" min="1" max="${i.avail}" value="1" required></label>` : ""}
      <label>Due back<input name="due" type="date" value="${new Date(Date.now() + 7 * TD).toLocaleDateString("en-CA")}"></label>
      <div class="err"></div><button class="btn dark block" style="margin-top:14px">Check out</button></form>`;
  const retForm = `<form id="toolRetForm" class="tk-f"><div class="meta" style="margin:8px 0">${esc(whereOf(i))} &middot; out ${durTxt(Date.now() - i.oldest)}</div>
      ${t.kind === "bulk" ? `<label>How many are coming back<input name="qty" type="number" min="1" max="${i.outQ}" value="${i.outQ}"></label>` : ""}
      <label>Condition<select name="cond"><option value="ok">OK</option><option value="needs_repair">Needs repair</option><option value="lost">Lost</option></select></label>
      <label>Note<input name="note" placeholder="optional"></label><div class="err"></div><button class="btn dark block" style="margin-top:14px">Scan back in</button></form>`;
  const both = t.kind === "bulk" && i.outQ > 0 && i.avail > 0;
  return `<div class="card scanres ${i.outQ ? "dup" : "good"}">${head}${i.outQ ? `<h3 style="margin-top:12px">Bring it back</h3>${retForm}` : ""}${(!i.outQ || both) && i.avail > 0 ? `<h3 style="margin-top:14px">${i.outQ ? "Or check more out" : "Check out"}</h3>${outForm}` : ""}</div>`;
}
document.addEventListener("submit", async e => {
  const f = e.target; if (f.id !== "toolOutForm" && f.id !== "toolRetForm") return;
  e.preventDefault(); if (toolBusy) return; toolBusy = true;
  const t = toolById(toolPick), fd = new FormData(f), btn = $(".btn.dark", f), err = $(".err", f); if (btn) btn.disabled = true;
  try {
    if (f.id === "toolOutForm") {
      const r = await rpc("checkout_tool", { p_code: t.code, p_qty: Number(fd.get("qty") || 1), p_to_type: toolTo, p_to_ref: toolTo === "job" ? (fd.get("job") || "") : fd.get("ref"), p_job: toolTo === "job" ? fd.get("job") : "", p_foreman: fd.get("foreman") || "", p_due: fd.get("due") ? new Date(fd.get("due") + "T17:00:00").toISOString() : null });
      toolLast = { done: `Checked out: ${r.name}`, sub: `${r.code}${r.qty > 1 ? " ×" + r.qty : ""} → ${r.to}` };
    } else {
      const r = await rpc("return_tool", { p_code: t.code, p_qty: t.kind === "bulk" ? Number(fd.get("qty")) : null, p_condition: fd.get("cond"), p_note: fd.get("note") });
      toolLast = { done: `Returned: ${r.name}`, sub: `${r.code}${r.qty > 1 ? " ×" + r.qty : ""}${r.condition !== "ok" ? " · " + r.condition.replace("_", " ") : ""}` };
    }
    toolPick = null; navigator.vibrate && navigator.vibrate(80);
    await loadTools(); if (tab === "tools") renderTools();
  } catch (x) { if (err) err.textContent = friendly(x); navigator.vibrate && navigator.vibrate([250, 100, 250]); if (btn) btn.disabled = false; }
  toolBusy = false;
});
function toolCamRun() {
  camStart($("#toolCam"), $("#toolVideo"), $("#toolCamMsg"), text => { stopCam(); toolLookup(text); });
}

// ---------- actions ----------
Object.assign(A, {
  toolView: d => { toolView = d.v; renderTools(); },
  toolChip: d => { toolChip = d.c; toolAll = false; toolView = "crib"; renderTools(); },
  toolSort: d => { const k = d.k; toolSort = toolSort.k === k ? { k, d: -toolSort.d } : { k, d: 1 }; cribView(toolRows()); },
  toolAll: () => { toolAll = true; cribView(toolRows()); },
  toolOpen: d => { toolSel = d.id; cribView(toolRows()); },
  toolClose: () => { toolSel = null; cribView(toolRows()); },
  toolAdd: () => toolForm(null),
  toolImport: () => {
    modal(`<h3>Import tools</h3><p class="meta">Choose a CSV with these headings: Name, Category, Serial, Type (single or counted), Quantity, Value, Service days, Next service, Notes. Only Name is required. IDs are assigned automatically.</p>
      <input id="toolFile" type="file" accept=".csv,text/csv" style="padding-top:12px">
      <div class="row"><button type="button" class="btn light" data-act="toolSheet">Download template</button><button type="button" class="btn light" data-act="mclose">Cancel</button></div>`);
    $("#toolFile").onchange = e => e.target.files[0] && toolImportFlow(e.target.files[0]);
  },
  toolSheet: () => download("tools-template.csv", toCSV([["Name", "Category", "Serial", "Type", "Quantity", "Value", "Service days", "Next service", "Notes"], ["Hilti TE 6 hammer drill", "Power", "SN-4411", "single", 1, 450, 180, "", ""], ["Extension cord 50ft", "Cords", "", "counted", 12, 35, "", "", ""]])),
  toolLabels: () => toolLabelsForm(),
  toolEdit: d => toolForm(toolById(d.id)),
  toolLabel: d => { const t = toolById(d.id); printDoc(toolLabelDoc([t]), "@page { size: 4in 6in; margin: 0; }"); },
  toolReturnForm: d => returnForm(toolById(d.id), toolInfo(toolById(d.id))),
  toolService: d => {
    const t = toolById(d.id);
    modal(`<h3>Mark serviced</h3><p class="meta">${esc(t.name)} &middot; ${esc(t.code)}</p><label>What was done<input name="note" placeholder="e.g. calibrated, new brushes"></label>
      <label>Next service date<input name="next" type="date" value="${t.service_every_days ? new Date(Date.now() + t.service_every_days * TD).toLocaleDateString("en-CA") : ""}"></label><div class="err"></div>
      <div class="row"><button type="button" class="btn light" data-act="mclose">Cancel</button><button class="btn dark">Save</button></div>`,
      async fd => { await rpc("log_service", { p_id: t.id, p_note: fd.get("note"), p_next: fd.get("next") || null }); delete toolEv[t.id]; await loadTools(); closeModal(); refresh(); });
  },
  toolStatus: async d => { await rpc("set_tool_status", { p_id: d.id, p_status: d.s, p_note: null }); delete toolEv[d.id]; await loadTools(); refresh(); },
  toolExport: () => download("tools.csv", toCSV([["ID", "Tool", "Category", "Serial", "Type", "Total", "Status", "Where", "Foreman", "Out since", "Due", "Value", "Next service"],
    ...toolRows().map(i => [i.t.code, i.t.name, i.t.category || "", i.t.serial_no || "", i.t.kind, i.t.qty_total, tLabel[i.st], whereOf(i), i.op[0]?.foreman || "", i.oldest ? new Date(i.oldest).toISOString() : "", i.op[0]?.due_at || "", i.t.cost ?? "", i.t.next_service || ""])])),
  toolCamStart: () => { toolCamWanted = true; toolCamRun(); },
  toolCamStop: () => { toolCamWanted = false; stopCam(); },
  toolPick: d => { toolPick = d.id; toolLast = null; toolTo = "job"; renderTools(); window.scrollTo(0, 0); },
  toolTo: d => { toolTo = d.to; renderTools(); },
});
document.addEventListener("keydown", e => { if (e.key === "Escape" && toolSel && tab === "tools" && !$("#modal[open]") && isDesk()) { toolSel = null; cribView(toolRows()); } });
