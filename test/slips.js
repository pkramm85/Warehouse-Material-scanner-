"use strict";
/* Pack slips, Dashboard, Load screen, labels and fleet settings for Material Scanner.
   Loaded after app.js and shares its helpers ($, S, rpc, modal ...).
   The database (supabase/005_pack_slips.sql) enforces every rule; this file only shows or hides buttons. */

const STATUS = { staged: "Staged", approved: "Approved", loaded: "Loaded", rejected: "Rejected", cancel_requested: "Cancel waiting", cancelled: "Cancelled" };
const REASONS = { incorrect_material: "Incorrect material pulled", wrong_quantity: "Wrong quantity", damaged: "Damaged material", missing_job_details: "Missing or wrong job details", other: "Other (add a note)" };
const BADGE = { staged: "wait", approved: "info", loaded: "good", rejected: "bad", cancel_requested: "bad", cancelled: "" };
const OPEN = ["staged", "approved", "rejected", "cancel_requested"];

// ---------- data ----------
async function loadSlips() {
  const [tr, fm, js, st] = await Promise.all([
    ok(sb.from("trucks").select("*").order("name")),
    ok(sb.from("foremen").select("name").order("name")),
    ok(sb.from("job_sites").select("*")),
    ok(sb.from("settings").select("*")),
  ]);
  S.trucks = tr; S.foremen = fm.map(r => r.name);
  S.jobSites = {}; js.forEach(r => (S.jobSites[r.job] = r));
  const t = {}; st.forEach(r => (t[r.key] = r.int_value));
  S.timers = { remind: t.remind_minutes ?? 30, escalate: t.escalate_minutes ?? 60 };
  if (!S.cur) { S.slips = []; S.boxes = {}; S.waiting = []; return; }
  S.slips = await ok(sb.from("pack_slips").select("*").eq("location_id", S.cur).order("created_at", { ascending: false }).limit(300));
  const ids = S.slips.filter(s => s.status === "approved" || (s.status === "loaded" && s.override_state)).map(s => s.id);
  S.boxes = {};
  if (ids.length) (await ok(sb.from("slip_boxes").select("*").in("slip_id", ids))).forEach(b => (S.boxes[b.slip_id] ||= []).push(b));
  S.waiting = isManager() ? ((await rpc("waiting_items")) || []).filter(w => w.location_id === S.cur) : [];
}
const slipOf = id => S.slips.find(s => s.id === id);
const boxesOf = s => (S.boxes[s.id] || []).length;
const waitOf = s => S.waiting.find(w => w.slip_id === s.id);
const linesOf = s => S.scans.filter(x => x.reqId === s.req_id && x.delta < 0);

// Re-check the waiting list every minute so reminders and escalations show up without a reload.
setInterval(async () => {
  if (!S.me || !S.cur || document.hidden || !isManager()) return;
  try { S.waiting = ((await rpc("waiting_items")) || []).filter(w => w.location_id === S.cur); if (["jobs", "dash"].includes(tab)) refresh({ quiet: true }); } catch { /* next minute */ }
}, 60000);

// ---------- small ui helpers ----------
let undoFn = null;
function toastUndo(msg, fn) {
  undoFn = fn;
  const t = $("#toast");
  t.className = ""; t.innerHTML = `<span>${esc(msg)}</span><button data-act="runUndo">Undo</button>`; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; undoFn = null; }, 15000);
}
const waitText = w => (w.level >= 2 ? "Escalated to Admin" : w.level === 1 ? "Reminder" : "Waiting") + ` · ${w.waiting_minutes} min`;
const reasonLine = s => `${REASONS[s.reject_reason] || s.reject_reason}${s.reject_note ? ": " + s.reject_note : ""}`;

// ---------- JOBS tab = slips ----------
let slipFilter = "open";
function renderJobs() {
  const q = jobQ.toLowerCase();
  const f = { open: s => OPEN.includes(s.status) || (s.status === "loaded" && s.override_state === "pending"), staged: s => s.status === "staged", approved: s => s.status === "approved",
    rejected: s => s.status === "rejected" || s.status === "cancel_requested", loaded: s => s.status === "loaded", all: () => true }[slipFilter];
  const rows = S.slips.filter(s => f(s) && (!q || [s.job, s.slip_no, s.foreman, s.address].join(" ").toLowerCase().includes(q)));
  const waiting = S.waiting.length ? `<div class="card wait-card"><h3>Waiting on you</h3><p class="meta">${S.waiting.length} item${S.waiting.length === 1 ? "" : "s"} need${S.waiting.length === 1 ? "s" : ""} an answer.</p>
    ${S.waiting.map(w => `<div class="item"><div><div class="nm">${esc(w.slip_no)} &middot; ${esc(w.job)}</div><div class="meta">${esc(w.action)} &middot; ${esc(waitText(w))}</div></div><span class="badge ${w.level >= 2 ? "bad" : w.level === 1 ? "wait" : ""}">${w.level >= 2 ? "Escalated" : w.level === 1 ? "Overdue" : "New"}</span></div>`).join("")}</div>` : "";
  $("#v-jobs").innerHTML = `<h2 class="first">Jobs</h2><p class="sub">Stage material for a job. A different manager approves it, then the boxes are scanned onto the truck.</p>
    <div class="row"><button class="btn dark grow" data-act="rqNew" data-k="issue">Stage a slip</button><button class="btn light grow" data-act="rqNew" data-k="return">Return from job</button></div>
    ${waiting}
    <div class="fchips">${[["open", "Open"], ["staged", "Staged"], ["approved", "Approved"], ["rejected", "Problems"], ["loaded", "Loaded"], ["all", "All"]].map(([k, l]) => `<button data-act="sf" data-k="${k}" class="${slipFilter === k ? "on" : ""}">${l}</button>`).join("")}</div>
    <input id="jobQ" style="margin-top:12px" placeholder="Search job, slip, foreman or address" value="${esc(jobQ)}">
    <div class="slipgrid">${rows.length ? rows.map(s => slipCard(s)).join("") : `<div class="empty"><b>${slipFilter === "open" ? "Nothing open" : "No slips here"}</b>Use Stage a slip to take material out against a job number like C-230545.</div>`}</div>`;
  $("#jobQ").oninput = e => { jobQ = e.target.value; const p = e.target.selectionStart; renderJobs(); const i = $("#jobQ"); i.focus(); i.setSelectionRange(p, p); };
}

function slipCard(s, why) {
  const mg = isManager(), ad = isAdmin(), mine = s.staged_by === S.me.id, w = waitOf(s);
  const lines = linesOf(s), n = boxesOf(s);
  const acts = [];
  if (s.status === "staged") {
    if (mg && !mine) acts.push(`<button class="btn dark sm" data-act="approveSlip" data-id="${s.id}">Approve</button><button class="btn light sm" data-act="rejectSlip" data-id="${s.id}">Reject</button>`);
  } else if (s.status === "approved") {
    if (mg) acts.push(`<button class="btn dark sm" data-act="printChoice" data-id="${s.id}">Print labels &amp; slip</button>`);
    if (mg && n < s.box_count) acts.push(`<button class="btn light sm" data-act="overrideForm" data-id="${s.id}">Send out incomplete</button>`);
  } else if (s.status === "loaded") {
    if (mg) acts.push(`<button class="btn light sm" data-act="printChoice" data-id="${s.id}">Reprint</button>`);
    if (ad && s.override_state === "pending" && s.override_by !== S.me.id) acts.push(`<button class="btn dark sm" data-act="reviewOverride" data-id="${s.id}">Review override</button>`);
  } else if (s.status === "rejected") {
    if (ad) acts.push(`<button class="btn dark sm" data-act="reviewRejected" data-id="${s.id}">Review rejection</button>`);
  } else if (s.status === "cancel_requested") {
    if (mg && s.cancel_requested_by !== S.me.id) acts.push(`<button class="btn dark sm" data-act="cancelDecision" data-id="${s.id}">Answer cancel</button>`);
  }
  const canCancel = ["staged", "approved"].includes(s.status);
  const hint = s.status === "staged" && mg && mine ? "You staged this, so another manager approves it."
    : s.status === "staged" && !mg ? "Waiting for a manager to approve."
    : s.status === "rejected" && !ad ? "Held. An Admin reviews rejected slips."
    : s.status === "cancel_requested" && s.cancel_requested_by === S.me.id ? "Another manager signs off your cancel."
    : s.status === "approved" && !mg ? "Approved. Scan the boxes on the Load tab." : "";
  return `<div class="card slip"><div class="top2"><div><h3>${esc(s.slip_no)} &middot; ${esc(s.job)}</h3>
      <div class="meta">${esc(s.foreman || "No foreman")} &middot; ${esc(s.address || "")}</div></div>
      <span class="badge ${BADGE[s.status]}">${STATUS[s.status]}</span></div>
    <div class="meta" style="margin-top:6px">Needed ${when(s.needed_by)} &middot; ${s.box_count} box${s.box_count === 1 ? "" : "es"}${s.truck_name ? " &middot; " + esc(s.truck_name) : ""}</div>
    ${lines.length ? `<div class="lines">${lines.map(l => `<div>${esc(l.name)} <b>${Math.abs(l.delta)} ${esc(l.unit)}</b></div>`).join("")}</div>` : ""}
    ${s.site_notes ? `<div class="meta">Site notes: ${esc(s.site_notes)}</div>` : ""}
    ${s.status === "approved" ? `<div class="bar"><i style="width:${Math.round(100 * n / s.box_count)}%"></i></div><div class="meta">${n} of ${s.box_count} boxes scanned${n > 0 && n < s.box_count ? " · incomplete" : ""}</div>` : ""}
    ${s.status === "rejected" ? `<div class="note bad">${esc(reasonLine(s))}<br><small>by ${esc(s.rejected_by_name)} &middot; material stays held</small></div>` : ""}
    ${s.status === "cancel_requested" ? `<div class="note bad">Cancel asked by ${esc(s.cancel_requested_by_name)}: ${esc(s.cancel_reason)}<br><small>Material returns to stock when another manager signs off.</small></div>` : ""}
    ${s.override_state ? `<div class="note ${s.override_state === "approved" ? "" : "bad"}">Incomplete load ${s.override_state === "pending" ? "waiting for Admin approval" : s.override_state === "approved" ? "approved by " + esc(s.override_review_by_name) : "denied by " + esc(s.override_review_by_name)}<br><small>${esc(s.override_by_name)}: ${esc(s.override_reason)}</small></div>` : ""}
    ${w ? `<div class="note ${w.level >= 1 ? "bad" : ""}">${esc(w.action)} &middot; ${esc(waitText(w))}</div>` : ""}
    ${(why || []).map(x => `<div class="note bad">${esc(x)}</div>`).join("")}
    ${hint ? `<div class="meta" style="margin-top:8px">${hint}</div>` : ""}
    ${acts.length ? `<div class="row wrap" style="margin-top:12px">${acts.join("")}</div>` : ""}
    <div class="row wrap" style="margin-top:6px"><button class="link plain" data-act="slipLog" data-id="${s.id}">Activity</button>${canCancel ? `<button class="link" data-act="cancelForm" data-id="${s.id}">Cancel slip</button>` : ""}</div></div>`;
}

// ---------- slip actions ----------
const slipHead = s => `<p class="meta">${esc(s.slip_no)} &middot; ${esc(s.job)} &middot; ${esc(s.foreman || "")}</p>`;
const radios = (name, map, first) => Object.entries(map).map(([k, l], i) => `<label class="rd"><input type="radio" name="${name}" value="${k}" ${i === 0 && first ? "checked" : ""}> ${esc(l)}</label>`).join("");
const after = async msg => { await loadAll(); closeModal(); refresh(); if (msg) toast(msg); };
const getSlip = id => { const s = slipOf(id); if (!s) throw new Error("That slip isn't loaded here. Reload and try again."); return s; };

Object.assign(A, {
  runUndo: async () => { const f = undoFn; undoFn = null; $("#toast").hidden = true; if (f) await f(); },
  sf: d => { slipFilter = d.k; renderJobs(); },
  approveSlip: d => {
    const s = getSlip(d.id), trucks = S.trucks.filter(t => t.active);
    if (!trucks.length) return toast("An Admin needs to add the fleet list first (Team tab).", true);
    const f = modal(`<h3>Approve ${esc(s.slip_no)}</h3>${slipHead(s)}
      <p class="meta">Check the material matches the request, then pick the truck. Approving unlocks the box labels and pack slip.</p>
      <label>Truck<select name="truck" required>${trucks.map(t => `<option value="${t.id}">${esc(t.name)}</option>`).join("")}</select></label><div class="err"></div>
      <div class="row"><button type="button" class="btn light" data-act="mclose">Cancel</button><button class="btn dark">Approve</button></div>`,
      async fd => { await rpc("approve_slip", { p_slip: s.id, p_truck: fd.get("truck") }); await loadAll(); refresh(); printChoice(s.id, true); });
    return f;
  },
  rejectSlip: d => {
    const s = getSlip(d.id);
    const f = modal(`<h3>Reject ${esc(s.slip_no)}</h3>${slipHead(s)}<p class="meta">The material stays held (not back in stock) until an Admin reviews it.</p>
      <div class="radio">${radios("reason", REASONS, true)}</div><label>Note (needed for Other)<input name="note"></label><div class="err"></div>
      <div class="row"><button type="button" class="btn light" data-act="mclose">Cancel</button><button class="btn danger">Reject</button></div>`,
      async fd => { await rpc("reject_slip", { p_slip: s.id, p_reason: fd.get("reason"), p_note: (fd.get("note") || "").trim() }); await after("Rejected. An Admin will review it."); });
    return f;
  },
  reviewRejected: d => {
    const s = getSlip(d.id);
    modal(`<h3>Review ${esc(s.slip_no)}</h3>${slipHead(s)}<div class="note bad">${esc(reasonLine(s))}<br><small>by ${esc(s.rejected_by_name)}</small></div>
      <div class="radio" style="margin-top:12px"><label class="rd"><input type="radio" name="a" value="restage" checked> Fixed. Send it back for approval</label><label class="rd"><input type="radio" name="a" value="cancel"> Cancel it (needs a manager to sign off, then returns to stock)</label></div>
      <label>What was decided<input name="note" required></label><div class="err"></div>
      <div class="row"><button type="button" class="btn light" data-act="mclose">Close</button><button class="btn dark">Save</button></div>`,
      async fd => { await rpc("resolve_rejected", { p_slip: s.id, p_action: fd.get("a"), p_note: (fd.get("note") || "").trim() }); await after("Saved."); });
  },
  cancelForm: d => {
    const s = getSlip(d.id);
    modal(`<h3>Cancel ${esc(s.slip_no)}?</h3>${slipHead(s)}<p class="meta">Material returns to stock only after another manager signs off.</p>
      <label>Reason<input name="reason" required></label><div class="err"></div>
      <div class="row"><button type="button" class="btn light" data-act="mclose">Keep slip</button><button class="btn danger">Ask to cancel</button></div>`,
      async fd => { await rpc("request_cancel", { p_slip: s.id, p_reason: (fd.get("reason") || "").trim() }); await after("Cancel requested. Another manager signs off."); });
  },
  cancelDecision: d => {
    const s = getSlip(d.id);
    modal(`<h3>Cancel ${esc(s.slip_no)}?</h3>${slipHead(s)}<div class="note bad">${esc(s.cancel_requested_by_name)}: ${esc(s.cancel_reason)}</div>
      <p class="meta">Signing off puts ${linesOf(s).length || "all"} line(s) back into stock right away.</p>
      <label>Note (for declining)<input name="note"></label><div class="err"></div>
      <div class="row"><button type="submit" class="btn dark" name="go" value="yes">Sign off &amp; return to stock</button><button type="button" class="btn light" data-act="declineCancel" data-id="${s.id}">Decline</button></div>`,
      async () => { await rpc("approve_cancel", { p_slip: s.id }); await after("Cancelled. Material is back in stock."); });
  },
  declineCancel: async d => { const note = ($("#modal [name=note]")?.value || "").trim(); await rpc("decline_cancel", { p_slip: d.id, p_note: note }); await after("Cancel declined."); },
  overrideForm: d => {
    const s = getSlip(d.id), n = boxesOf(s);
    modal(`<h3>Send out incomplete?</h3>${slipHead(s)}<p class="meta">${n} of ${s.box_count} boxes scanned. The slip is marked Loaded and flagged. An Admin has to approve it.</p>
      <label>Why is it going out incomplete?<input name="reason" placeholder="e.g. rest comes direct from supply house" required></label><div class="err"></div>
      <div class="row"><button type="button" class="btn light" data-act="mclose">Cancel</button><button class="btn dark">Mark Loaded</button></div>`,
      async fd => { await rpc("override_load", { p_slip: s.id, p_reason: (fd.get("reason") || "").trim() }); await after("Marked Loaded. Waiting for Admin approval."); });
  },
  reviewOverride: d => {
    const s = getSlip(d.id);
    modal(`<h3>Incomplete load</h3>${slipHead(s)}<div class="note bad">${esc(s.override_by_name)}: ${esc(s.override_reason)}<br><small>${boxesOf(s)} of ${s.box_count} boxes scanned</small></div>
      <label>Note<input name="note"></label><div class="err"></div>
      <div class="row"><button type="button" class="btn light" data-act="denyOverride" data-id="${s.id}">Deny</button><button class="btn dark">Approve</button></div>`,
      async fd => { await rpc("review_override", { p_slip: s.id, p_approve: true, p_note: (fd.get("note") || "").trim() }); await after("Override approved."); });
  },
  denyOverride: async d => { const note = ($("#modal [name=note]")?.value || "").trim(); await rpc("review_override", { p_slip: d.id, p_approve: false, p_note: note }); await after("Override denied. The slip is back to Approved."); },
  slipLog: async d => {
    const s = getSlip(d.id), ev = await ok(sb.from("slip_events").select("*").eq("slip_id", s.id).order("ts"));
    modal(`<h3>${esc(s.slip_no)} activity</h3>${slipHead(s)}${ev.map(e => `<div class="item"><div><div class="nm" style="font-size:15px">${esc(e.event.replace(/_/g, " "))}</div><div class="meta">${esc(e.user_name)} &middot; ${when(e.ts)}${e.detail ? "<br>" + esc(e.detail) : ""}</div></div></div>`).join("") || '<div class="empty">No activity yet.</div>'}
      <div class="row"><button type="button" class="btn dark" data-act="mclose">Close</button></div>`);
  },
  printChoice: d => printChoice(d.id),
  printLabels: async d => { await printSlip(d.id, "labels"); },
  printSlip: async d => { await printSlip(d.id, "slip"); },
});

function printChoice(id, justApproved) {
  const s = getSlip(id);
  modal(`<h3>${justApproved ? "Approved. Print now" : "Print"} ${esc(s.slip_no)}</h3>${slipHead(s)}
    <p class="meta">${justApproved ? "Truck: " + esc(s.truck_name || "") + ". " : ""}Box labels go to the 4&times;6 label printer. The pack slip goes to a regular printer for Samsara routing.</p>
    <button type="button" class="btn dark block" style="margin-top:14px" data-act="printLabels" data-id="${s.id}">Print ${s.box_count} box label${s.box_count === 1 ? "" : "s"}</button>
    <button type="button" class="btn light block" style="margin-top:10px" data-act="printSlip" data-id="${s.id}">Print pack slip</button>
    <div class="row"><button type="button" class="btn light" data-act="mclose">${justApproved ? "Later" : "Close"}</button></div>`);
}

// ---------- printing ----------
function printDoc(html, pageCss) {
  let st = $("#pageStyle");
  if (!st) { st = document.createElement("style"); st.id = "pageStyle"; document.head.appendChild(st); }
  st.textContent = pageCss;
  const pa = $("#printArea"); pa.className = "sheet"; pa.innerHTML = html;
  document.body.classList.add("printing");
  addEventListener("afterprint", () => { document.body.classList.remove("printing"); pa.className = ""; }, { once: true });
  setTimeout(() => window.print(), 80);
}
const bar = (code, h) => { try { return Code128.svg(code, { module: 2, height: h }); } catch { return ""; } };
function labelSheet(s) {
  return Array.from({ length: s.box_count }, (_, i) => {
    const n = i + 1;
    return `<div class="bl"><div class="bl-top"><span>CARR &amp; DUFF</span><b>${esc(s.slip_no)}</b></div>
      <div class="bl-job">${esc(s.job)}</div>
      <div class="bl-row"><small>Foreman</small>${esc(s.foreman || "")}</div>
      <div class="bl-row"><small>Deliver to</small>${esc(s.address || "")}</div>
      <div class="bl-row"><small>Needed by</small>${when(s.needed_by)}${s.truck_name ? " &middot; " + esc(s.truck_name) : ""}</div>
      <div class="bl-n">${n} <span>of</span> ${s.box_count}</div>
      <div class="bl-bc">${bar(`${s.slip_no}-${n}`, 90)}<div class="lc">${esc(s.slip_no)}-${n}</div></div></div>`;
  }).join("");
}
async function slipSheet(s) {
  const lines = await ok(sb.from("scans").select("code,name,unit,delta").eq("req_id", s.req_id).lt("delta", 0).order("name"));
  return `<div class="ps"><div class="ps-head"><div><div class="ps-t">PACK SLIP</div><div class="ps-no">${esc(s.slip_no)}</div></div><div class="ps-bc">${bar(s.slip_no, 60)}</div></div>
    <table class="ps-d"><tr><th>Job</th><td>${esc(s.job)}</td><th>Needed by</th><td>${when(s.needed_by)}</td></tr>
      <tr><th>Foreman</th><td>${esc(s.foreman || "")}</td><th>Truck</th><td>${esc(s.truck_name || "")}</td></tr>
      <tr><th>Deliver to</th><td colspan="3">${esc(s.address || "")}</td></tr>
      ${s.site_notes ? `<tr><th>Site notes</th><td colspan="3">${esc(s.site_notes)}</td></tr>` : ""}
      <tr><th>Boxes</th><td>${s.box_count}</td><th>Staged by</th><td>${esc(s.staged_by_name)}</td></tr>
      <tr><th>Approved by</th><td>${esc(s.approved_by_name || "")}</td><th>Approved</th><td>${s.approved_at ? when(s.approved_at) : ""}</td></tr></table>
    <table class="ps-l"><tr><th>Code</th><th>Material</th><th>Qty</th></tr>${lines.map(l => `<tr><td>${esc(l.code)}</td><td>${esc(l.name)}</td><td>${Math.abs(l.delta)} ${esc(l.unit)}</td></tr>`).join("")}</table>
    ${s.note ? `<p class="ps-n">Note: ${esc(s.note)}</p>` : ""}
    <p class="ps-n">Samsara: type ${esc(s.slip_no)} into the stop notes.</p></div>`;
}
async function printSlip(id, kind) {
  const s = getSlip(id);
  const prior = await rpc("log_print", { p_slip: s.id, p_kind: kind });
  if (kind === "labels") printDoc(labelSheet(s), "@page { size: 4in 6in; margin: 0; }");
  else printDoc(await slipSheet(s), "@page { size: letter; margin: 0.5in; }");
  if (prior > 0) toast("Reprint logged.");
}

// ---------- LOAD tab ----------
let loadTruck = "", loadLast = null, loadCamWanted = false, loadBusy = false;
function renderLoad() {
  if (isDesk()) return renderLoadBoard();
  const v = $("#v-load"); v.classList.remove("board");
  if (!$("#loadCam", v)) {
    v.innerHTML = `<h2 class="first">Load</h2><p class="sub">Scan each box label as it goes on the truck. A slip is Loaded when every box is scanned.</p>
      <label style="margin-top:0">Truck you are loading (optional, catches wrong-truck boxes)<select id="loadTruck"></select></label>
      <div class="cam" id="loadCam"><video id="loadVideo" playsinline muted></video><div class="frame"><i></i><i></i><i></i><i></i></div>
        <div class="camInner"><svg viewBox="0 0 24 24" class="big"><path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M7 12h10"/></svg><p id="loadCamMsg">Point the camera at a box label</p><button class="btn dark" data-act="loadCamStart">Start camera</button></div>
        <button class="stop" data-act="loadCamStop">Stop</button></div>
      <form id="loadForm" class="find"><input id="loadCode" placeholder="Or type the label code, like PS-000123-2" autocomplete="off" autocapitalize="characters"><button class="btn light">Scan</button></form>
      <div id="loadResult"></div><h2>Ready to load</h2><p class="sub">Approved slips at ${esc(curName())}.</p><div id="loadReady" class="slipgrid"></div>`;
    $("#loadForm").onsubmit = e => { e.preventDefault(); const c = $("#loadCode").value.trim(); if (c) { $("#loadCode").value = ""; loadScan(c); } };
    $("#loadTruck").onchange = e => { loadTruck = e.target.value; };
  }
  const sel = $("#loadTruck");
  const opts = `<option value="">Any truck</option>` + S.trucks.filter(t => t.active).map(t => `<option value="${t.id}">${esc(t.name)}</option>`).join("");
  if (sel.innerHTML !== opts) { sel.innerHTML = opts; sel.value = loadTruck; }
  const r = loadLast;
  $("#loadResult").innerHTML = !r ? "" : r.ok
    ? `<div class="card scanres ${r.r.already ? "dup" : "good"}"><h3>${r.r.complete ? "Slip loaded" : r.r.already ? "Already scanned" : "Box scanned"}</h3>
        <div class="big">${esc(r.r.slip_no)} &middot; box ${r.r.box} of ${r.r.total}</div><div class="meta">${esc(r.r.job)}${r.r.truck ? " &middot; " + esc(r.r.truck) : ""} &middot; ${r.r.scanned} of ${r.r.total} boxes scanned</div></div>`
    : `<div class="card scanres bad"><h3>Problem</h3><div class="meta" style="color:var(--ink);font-size:16px">${esc(r.msg)}</div><div class="meta">${esc(r.code || "")}</div></div>`;
  const ready = S.slips.filter(s => s.status === "approved");
  $("#loadReady").innerHTML = ready.length ? ready.map(s => {
    const n = boxesOf(s);
    return `<div class="card slip"><div class="top2"><div><h3>${esc(s.slip_no)} &middot; ${esc(s.job)}</h3><div class="meta">${esc(s.truck_name || "")} &middot; ${esc(s.address || "")}</div></div><span class="badge info">${n} of ${s.box_count}</span></div>
      <div class="bar"><i style="width:${Math.round(100 * n / s.box_count)}%"></i></div>
      ${isManager() && n < s.box_count ? `<button class="btn light sm" style="margin-top:10px" data-act="overrideForm" data-id="${s.id}">Send out incomplete</button>` : ""}</div>`;
  }).join("") : '<div class="empty">Nothing is waiting to be loaded.</div>';
}
async function loadScan(text) {
  if (loadBusy) return; loadBusy = true;
  try { const r = await rpc("scan_box", { p_code: text, p_truck: loadTruck || null }); loadLast = { ok: true, r }; navigator.vibrate && navigator.vibrate(r.already ? [120, 80, 120] : 80); }
  catch (e) { loadLast = { ok: false, msg: friendly(e), code: text }; navigator.vibrate && navigator.vibrate([250, 100, 250]); }
  try { await loadAll(); } catch { /* shown next refresh */ }
  loadBusy = false; if (tab === "load") renderLoad();
}
function loadCamRun() {
  camStart($("#loadCam"), $("#loadVideo"), $("#loadCamMsg"), async text => {
    if (loadBusy) return;
    stopCam(); await loadScan(text);
    setTimeout(() => { if (tab === "load" && loadCamWanted) loadCamRun(); }, 1300);
  });
}
Object.assign(A, {
  loadCamStart: () => { loadCamWanted = true; loadCamRun(); },
  loadCamStop: () => { loadCamWanted = false; stopCam(); },
});

// ---------- DASHBOARD ----------
let dashAll = false, dashData = null, dashSeq = 0;
function renderDash() {
  const v = $("#v-dash");
  const draw = () => {
    const d = dashData;
    if (!d) { v.innerHTML = '<h2 class="first">Dashboard</h2><div class="empty">Loading&hellip;</div>'; return; }
    const sl = d.slips, mg = isManager();
    const kpi = (label, n, cls = "", act = "") => `<div class="kpi ${cls}" ${act ? `data-act="goSlips" data-k="${act}"` : ""}><b>${n}</b><small>${label}</small></div>`;
    v.innerHTML = `<div class="top2"><div><h2 class="first">Dashboard</h2><p class="sub">${dashAll ? "All your locations" : esc(curName())}</p></div>
      ${S.locs.length > 1 ? `<button class="btn light sm" data-act="dashScope">${dashAll ? "Just " + esc(curName()) : "All locations"}</button>` : ""}</div>
      <h2 class="dh">Stock health</h2>
      <div class="kpis">${kpi("Materials", d.materials)}${kpi("Low on stock", d.low, d.low ? "low" : "")}${kpi("Out of stock", d.out, d.out ? "out" : "")}${kpi("Units held for slips", d.held_units)}</div>
      <h2 class="dh">Slip pipeline</h2>
      <div class="kpis">${kpi("Staged", sl.staged, sl.staged ? "low" : "", "staged")}${kpi("Approved, ready to load", sl.approved, "", "approved")}${kpi("Loaded today", sl.loaded_today, "good", "loaded")}
        ${kpi("Rejected", sl.rejected, sl.rejected ? "out" : "", "rejected")}${kpi("Cancels waiting", sl.cancel_waiting, sl.cancel_waiting ? "out" : "", "rejected")}${kpi("Incomplete loads", sl.incomplete_loads, sl.incomplete_loads ? "low" : "", "approved")}${kpi("Overrides to approve", sl.overrides_waiting, sl.overrides_waiting ? "out" : "", "open")}
        ${kpi("Overdue / escalated", d.waiting.reminders + d.waiting.escalated, d.waiting.escalated ? "out" : d.waiting.reminders ? "low" : "", "open")}</div>
      ${mg ? `<h2 class="dh">Waiting on you</h2>${S.waiting.length ? `<div class="card" style="margin-top:6px">${S.waiting.map(w => `<div class="item"><div><div class="nm">${esc(w.slip_no)} &middot; ${esc(w.job)}</div><div class="meta">${esc(w.action)} &middot; ${esc(waitText(w))}</div></div><span class="badge ${w.level >= 2 ? "bad" : w.level === 1 ? "wait" : ""}">${w.level >= 2 ? "Escalated" : w.level === 1 ? "Overdue" : "New"}</span></div>`).join("")}<button class="btn dark block" style="margin-top:10px" data-act="goSlips" data-k="open">Open slips</button></div>` : '<div class="empty">Nothing is waiting on you.</div>'}` : ""}
      <h2 class="dh">Low stock</h2>
      ${d.low_list.length ? `<div class="card" style="margin-top:6px">${d.low_list.map(m => `<div class="item"><div><div class="nm">${esc(m.name)}</div><div class="meta">${esc(m.code)}${dashAll || S.locs.length > 1 ? " &middot; " + esc(m.location) : ""} &middot; min ${m.min}</div></div><span class="pill ${m.qty <= 0 ? "out" : "low"}">${m.qty}</span></div>`).join("")}</div>` : '<div class="empty">Nothing is running low.</div>'}`;
  };
  draw();
  const seq = ++dashSeq;
  rpc("dashboard_summary", { p_location: dashAll ? null : S.cur }).then(d => { if (seq === dashSeq && tab === "dash") { dashData = d; draw(); } }).catch(e => { if (seq === dashSeq) fail(e); });
}
Object.assign(A, {
  dashScope: () => { dashAll = !dashAll; dashData = null; renderDash(); },
  goSlips: d => { slipFilter = d.k; jobQ = ""; showTab("jobs"); },
});

// ---------- TEAM extras: fleet and reminder timers (Admin) ----------
function teamExtras() {
  return `<div class="top2 ctr"><h2 style="margin-bottom:0">Fleet</h2><button class="btn dark sm" data-act="truckForm">+ Add truck</button></div>
    <p class="sub" style="margin-top:6px">Use each truck's name exactly as it appears in Samsara.</p>
    ${S.trucks.map(t => `<div class="item"><div><div class="nm">${esc(t.name)} ${t.active ? "" : '<span class="role pending">Off</span>'}</div></div><button class="btn light sm" data-act="truckForm" data-id="${t.id}">Edit</button></div>`).join("") || '<div class="empty">No trucks yet. Add the fleet before approving slips.</div>'}
    <div class="top2 ctr"><h2 style="margin-bottom:0">Reminders</h2><button class="btn light sm" data-act="timersForm">Change</button></div>
    <p class="sub" style="margin-top:6px">Managers are reminded after ${S.timers.remind} minutes. Admin is brought in after ${S.timers.escalate} minutes.</p>`;
}
Object.assign(A, {
  truckForm: d => {
    const t = d.id ? S.trucks.find(x => x.id === d.id) : null;
    modal(`<h3>${t ? "Edit truck" : "Add truck"}</h3><label>Name (as in Samsara)<input name="n" value="${esc(t?.name || "")}" required></label>
      ${t ? `<label style="display:flex;gap:10px;align-items:center;margin-top:14px"><input type="checkbox" name="a" style="width:auto;min-height:0" ${t.active ? "checked" : ""}> Active (uncheck to hide from the truck list)</label>` : ""}
      <div class="err"></div><div class="row"><button type="button" class="btn light" data-act="mclose">Cancel</button><button class="btn dark">Save</button></div>`,
      async fd => { const n = (fd.get("n") || "").trim(); if (t) await rpc("update_truck", { p_id: t.id, p_name: n, p_active: !!fd.get("a") }); else await rpc("add_truck", { p_name: n }); await loadAll(); closeModal(); renderTeam(); });
  },
  timersForm: () => {
    modal(`<h3>Reminder times</h3><p class="meta">A slip waiting for an answer reminds Managers, then brings in Admin.</p>
      <div class="row"><label class="grow">Remind Managers after (min)<input name="r" type="number" min="1" value="${S.timers.remind}" required></label><label class="grow">Escalate to Admin after (min)<input name="e" type="number" min="2" value="${S.timers.escalate}" required></label></div>
      <div class="err"></div><div class="row"><button type="button" class="btn light" data-act="mclose">Cancel</button><button class="btn dark">Save</button></div>`,
      async fd => { await rpc("set_timers", { p_remind: parseInt(fd.get("r"), 10), p_escalate: parseInt(fd.get("e"), 10) }); await loadAll(); closeModal(); renderTeam(); toast("Saved."); });
  },
});

// ---------- LOAD board (computers): what is ready, what needs attention, what has gone out ----------
function attention(s) {
  const out = [], n = boxesOf(s), w = waitOf(s);
  if (s.status === "rejected") out.push("Rejected: " + reasonLine(s));
  if (s.status === "cancel_requested") out.push("Cancel waiting for sign-off");
  if (s.status === "loaded" && s.override_state === "pending") out.push("Incomplete load waiting for Admin");
  if (s.status === "approved" && n > 0 && n < s.box_count) out.push(`Incomplete: ${n} of ${s.box_count} boxes scanned`);
  if (s.status === "approved" && new Date(s.needed_by) < new Date()) out.push("Past its needed-by time");
  if (w && w.level >= 1) out.push(waitText(w));
  return out;
}
function renderLoadBoard() {
  const v = $("#v-load"); v.classList.add("board");
  const live = S.slips.filter(s => ["approved", "rejected", "cancel_requested", "loaded"].includes(s.status));
  const flagged = live.filter(s => attention(s).length && !(s.status === "loaded" && !(s.override_state === "pending"))).sort((a, b) => new Date(a.needed_by) - new Date(b.needed_by));
  const ready = live.filter(s => s.status === "approved" && !attention(s).length).sort((a, b) => new Date(a.needed_by) - new Date(b.needed_by));
  const done = live.filter(s => s.status === "loaded").sort((a, b) => new Date(b.loaded_at) - new Date(a.loaded_at)).slice(0, 25);
  const row = (s, extra) => `<tr><td><b>${esc(s.slip_no)}</b></td><td>${esc(s.job)}</td><td>${esc(s.foreman || "")}<div class="meta">${esc(s.address || "")}</div></td><td>${esc(s.truck_name || "")}</td><td>${when(s.needed_by)}</td><td>${extra}</td><td style="text-align:right"><button class="btn light sm" data-act="slipLog" data-id="${s.id}">Activity</button></td></tr>`;
  const prog = s => { const n = boxesOf(s); return `<div class="bar" style="width:110px;display:inline-block;vertical-align:middle;margin:0 8px 0 0"><i style="width:${Math.round(100 * n / s.box_count)}%"></i></div>${n} of ${s.box_count}`; };
  const table = (head, rows, empty) => rows.length ? `<div class="card" style="padding:4px 16px"><table class="lt"><tr>${head.map(h => `<th>${h}</th>`).join("")}<th></th></tr>${rows.join("")}</table></div>` : `<div class="empty">${empty}</div>`;
  v.innerHTML = `<h2 class="first">Load</h2><p class="sub">${esc(curName())} &middot; Boxes are scanned on the mobile app. This is the log of what is waiting and what has gone out.</p>
    <div class="kpis" style="grid-template-columns:repeat(3,1fr)"><div class="kpi ${flagged.length ? "out" : ""}"><b>${flagged.length}</b><small>Needs attention</small></div><div class="kpi"><b>${ready.length}</b><small>Ready to load</small></div><div class="kpi good"><b>${S.slips.filter(s => s.status === "loaded" && new Date(s.loaded_at) >= new Date(new Date().setHours(0, 0, 0, 0))).length}</b><small>Loaded today</small></div></div>
    <h2 class="dh">Needs attention</h2>
    ${flagged.length ? `<div class="slipgrid">${flagged.map(s => slipCard(s, attention(s).filter(x => /^Past its|^Incomplete:/.test(x)))).join("")}</div>` : '<div class="empty">Nothing needs attention.</div>'}
    <h2 class="dh">Ready to load</h2>
    ${table(["Slip", "Job", "Foreman / site", "Truck", "Needed by", "Boxes"], ready.map(s => row(s, prog(s))), "Nothing is waiting to be loaded.")}
    <h2 class="dh">Recently loaded</h2>
    ${table(["Slip", "Job", "Foreman / site", "Truck", "Needed by", "Loaded"], done.map(s => row(s, `${when(s.loaded_at)}${s.override_state ? ` <span class="badge ${s.override_state === "approved" ? "good" : "bad"}">Incomplete ${s.override_state}</span>` : ""}`)), "Nothing has been loaded yet.")}`;
}
