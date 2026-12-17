"use strict";
/* Pack slips, Dashboard, Load screen, labels and fleet settings for Material Scanner.
   Loaded after app.js and shares its helpers ($, S, rpc, modal ...).
   The database (supabase/005_pack_slips.sql) enforces every rule; this file only shows or hides buttons. */

const STATUS = { staged: "Staged", approved: "Approved", loaded: "Loaded", completed: "Completed", rejected: "Rejected", cancel_requested: "Cancel waiting", cancelled: "Cancelled" };
const REASONS = { incorrect_material: "Incorrect material pulled", wrong_quantity: "Wrong quantity", damaged: "Damaged material", missing_job_details: "Missing or wrong job details", other: "Other (add a note)" };
const BADGE = { staged: "wait", approved: "info", loaded: "good", completed: "", rejected: "bad", cancel_requested: "bad", cancelled: "" };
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
  const ids = S.slips.filter(s => s.status === "approved" || s.status === "loaded").map(s => s.id);
  S.boxes = {};
  if (ids.length) (await ok(sb.from("slip_boxes").select("*").in("slip_id", ids))).forEach(b => (S.boxes[b.slip_id] ||= []).push(b));
  S.waiting = isManager() ? ((await rpc("waiting_items")) || []).filter(w => w.location_id === S.cur) : [];
}
const slipOf = id => S.slips.find(s => s.id === id);
const boxesOf = s => (S.boxes[s.id] || []).length;
// Who scanned the labels onto the truck. Saved on the slip at close out; read from the scans before that.
const loadedBy = s => s.loaded_by_name || [...new Set((S.boxes[s.id] || []).map(b => b.scanned_by_name))].join(", ") || s.override_by_name || "";
const closable = () => S.slips.filter(s => s.status === "loaded" && s.override_state !== "pending");
const waitOf = s => S.waiting.find(w => w.slip_id === s.id);
const slipTools = s => (S.tco || []).filter(c => c.slip_id === s.id).map(c => ({ c, t: S.tools.find(t => t.id === c.tool_id) })).filter(x => x.t);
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
const waitText = w => (w.level >= 2 ? "Escalated to Admin" : w.level === 1 ? "Reminder" : "Waiting") + ` · ${fmtMin(w.waiting_minutes)}`;
const reasonLine = s => `${REASONS[s.reject_reason] || s.reject_reason}${s.reject_note ? ": " + s.reject_note : ""}`;

// ---------- JOBS tab = slips ----------
let slipFilter = "open";
function renderJobs() {
  const q = jobQ.toLowerCase();
  const f = { open: s => OPEN.includes(s.status) || (s.status === "loaded" && s.override_state === "pending"), staged: s => s.status === "staged", approved: s => s.status === "approved",
    rejected: s => s.status === "rejected" || s.status === "cancel_requested", loaded: s => s.status === "loaded", completed: s => s.status === "completed", all: () => true }[slipFilter];
  const rows = S.slips.filter(s => f(s) && (!q || [s.job, s.slip_no, s.foreman, s.address].join(" ").toLowerCase().includes(q)));
  const waiting = S.waiting.length ? `<div class="card wait-card"><h3>Waiting on you</h3><p class="meta">${S.waiting.length} item${S.waiting.length === 1 ? "" : "s"} need${S.waiting.length === 1 ? "s" : ""} an answer.</p>
    ${S.waiting.map(w => `<div class="item"><div><div class="nm">${esc(w.slip_no)} &middot; ${esc(w.job)}</div><div class="meta">${esc(w.action)} &middot; ${esc(waitText(w))}</div></div><span class="badge ${w.level >= 2 ? "bad" : w.level === 1 ? "wait" : ""}">${w.level >= 2 ? "Escalated" : w.level === 1 ? "Overdue" : "New"}</span></div>`).join("")}</div>` : "";
  const FILTERS = [["open", "Open"], ["staged", "Staged"], ["approved", "Approved"], ["rejected", "Problems"], ["loaded", "Loaded"], ["completed", "Completed"], ["all", "All"]];
  const cnt = { open: 0, staged: 0, approved: 0, problems: 0 };
  S.slips.forEach(x => { if (x.status === "staged") cnt.staged++; if (x.status === "approved") cnt.approved++; if (x.status === "rejected" || x.status === "cancel_requested") cnt.problems++; if (OPEN.includes(x.status) || (x.status === "loaded" && x.override_state === "pending")) cnt.open++; });
  const grid = `<div class="slipgrid">${rows.length ? rows.map(s => slipCard(s)).join("") : `<div class="empty"><b>${slipFilter === "open" ? "Nothing open" : "No slips here"}</b>Use Stage a slip to take material out against a job number like C-230545.</div>`}</div>`;
  if (isDesk()) {
    const kc = (cls, l, v, sub, k) => `<div class="kc ${cls}" data-act="sf" data-k="${k}" style="cursor:pointer"><div class="kl">${l}</div><div class="kv">${v}</div><div class="ksub">${sub}</div></div>`;
    $("#v-jobs").innerHTML = `<div class="stk"><div class="dhead"><div><div class="eyebrow">${esc(curName())}</div><h2>Jobs</h2><p class="sub">Stage material for a job. A different manager approves it, then each label is scanned onto the truck.</p></div>
        <div class="row">${closeBtn("sm")}<button class="btn light sm" data-act="eod">End of day</button><button class="btn light sm" data-act="rqNew" data-k="return">Return from job</button><button class="btn dark sm" data-act="rqNew" data-k="issue">+ Stage a slip</button></div></div>
      <div class="kp5" style="--kn:4">${kc("", "Open slips", cnt.open, "staged, approved or in review", "open")}${kc(cnt.staged ? "warn" : "", "Needs approval", cnt.staged, "staged, waiting on a manager", "staged")}${kc("", "Ready to load", cnt.approved, "approved, on the dock", "approved")}${kc(cnt.problems ? "crit" : "", "Problems", cnt.problems, "rejected or cancel waiting", "rejected")}</div>
      <div style="margin-top:14px">${waiting}</div>
      <div class="stk-bar"><div class="stk-q"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg><input id="jobQ" placeholder="Search job, slip, foreman or address" value="${esc(jobQ)}" autocomplete="off"></div>
        <div class="stk-chips">${FILTERS.map(([k, l]) => `<button class="sch ${slipFilter === k ? "on" : ""}" data-act="sf" data-k="${k}">${l}</button>`).join("")}</div></div>
      ${grid}</div>`;
  } else {
    $("#v-jobs").innerHTML = `<h2 class="first">Jobs</h2><p class="sub">Stage material for a job. A different manager approves it, then each label is scanned onto the truck.</p>
    <div class="row"><button class="btn dark grow" data-act="rqNew" data-k="issue">Stage a slip</button><button class="btn light grow" data-act="rqNew" data-k="return">Return from job</button></div>
    <div class="row" style="margin-top:8px">${closeBtn("grow")}<button class="btn light grow" data-act="eod">End of day</button></div>
    ${waiting}
    <div class="fchips">${FILTERS.map(([k, l]) => `<button data-act="sf" data-k="${k}" class="${slipFilter === k ? "on" : ""}">${l}</button>`).join("")}</div>
    <input id="jobQ" style="margin-top:12px" placeholder="Search job, slip, foreman or address" value="${esc(jobQ)}">
    ${grid}`;
  }
  $("#jobQ").oninput = e => { jobQ = e.target.value; const p = e.target.selectionStart; renderJobs(); const i = $("#jobQ"); i.focus(); i.setSelectionRange(p, p); };
}

// "Close out loaded (3)": only for managers, only when something can be closed.
const closeBtn = cls => { const n = closable().length; return isManager() && n ? `<button class="btn dark ${cls}" data-act="closeOutMany">Close out loaded (${n})</button>` : ""; };

function slipCard(s, why) {
  const mg = isManager(), ad = isAdmin(), mine = s.staged_by === S.me.id, w = waitOf(s);
  const lines = linesOf(s), n = boxesOf(s);
  const acts = [];
  if (s.status === "staged") {
    if (mg && (!mine || ad)) acts.push(`<button class="btn dark sm" data-act="approveSlip" data-id="${s.id}">Approve</button><button class="btn light sm" data-act="rejectSlip" data-id="${s.id}">Reject</button>`);
  } else if (s.status === "approved") {
    if (mg) acts.push(`<button class="btn dark sm" data-act="printChoice" data-id="${s.id}">Print labels &amp; slip</button>`);
    if (mg && n < s.box_count) acts.push(`<button class="btn light sm" data-act="overrideForm" data-id="${s.id}">Send out incomplete</button>`);
  } else if (s.status === "loaded") {
    if (mg && s.override_state !== "pending") acts.push(`<button class="btn dark sm" data-act="closeOut" data-id="${s.id}">Close out</button>`);
    if (mg) acts.push(`<button class="btn light sm" data-act="printChoice" data-id="${s.id}">Reprint</button>`);
    if (ad && s.override_state === "pending") acts.push(`<button class="btn dark sm" data-act="reviewOverride" data-id="${s.id}">Review override</button>`);
  } else if (s.status === "completed") {
    if (mg) acts.push(`<button class="btn light sm" data-act="printChoice" data-id="${s.id}">Reprint</button>`);
    if (ad) acts.push(`<button class="btn light sm" data-act="reopenForm" data-id="${s.id}">Reopen</button>`);
  } else if (s.status === "rejected") {
    if (ad) acts.push(`<button class="btn dark sm" data-act="reviewRejected" data-id="${s.id}">Review rejection</button>`);
  } else if (s.status === "cancel_requested") {
    if (mg && (s.cancel_requested_by !== S.me.id || ad)) acts.push(`<button class="btn dark sm" data-act="cancelDecision" data-id="${s.id}">Answer cancel</button>`);
  }
  const canCancel = ["staged", "approved"].includes(s.status);
  const hint = s.status === "staged" && mg && mine && ad ? "You staged this. As Admin you can approve it yourself."
    : s.status === "staged" && mg && mine ? "You staged this, so another manager approves it."
    : s.status === "staged" && !mg ? "Waiting for a manager to approve."
    : s.status === "rejected" && !ad ? "Held. An Admin reviews rejected slips."
    : s.status === "cancel_requested" && s.cancel_requested_by === S.me.id && !ad ? "Another manager signs off your cancel."
    : s.status === "approved" && !mg ? "Approved. Scan the labels on the Load tab."
    : s.status === "loaded" && mg && s.override_state === "pending" ? "Can be closed out once an Admin approves the incomplete load." : "";
  return `<div class="card slip"><div class="top2"><div><h3>${esc(s.slip_no)} &middot; ${esc(s.job)}</h3>
      <div class="meta">${esc(s.foreman || "No foreman")} &middot; ${esc(s.address || "")}</div></div>
      <span class="badge ${BADGE[s.status]}">${STATUS[s.status]}</span></div>
    <div class="meta" style="margin-top:6px">Needed ${when(s.needed_by)} &middot; ${s.box_count} label${s.box_count === 1 ? "" : "s"}${s.truck_name ? " &middot; " + esc(s.truck_name) : ""}</div>
    ${lines.length ? `<div class="lines">${lines.map(l => `<div>${esc(l.name)} <b>${Math.abs(l.delta)} ${esc(l.unit)}</b></div>`).join("")}</div>` : ""}
    ${slipTools(s).length ? `<div class="lines tl"><div class="meta" style="margin:0 0 2px">Tools</div>${slipTools(s).map(({ c, t }) => `<div>${esc(t.name)} <span class="meta">${esc(t.code)}</span>${c.qty > 1 ? ` <b>&times;${c.qty}</b>` : ""}${c.returned_at ? ' <span class="meta">&middot; returned</span>' : ""}</div>`).join("")}</div>` : ""}
    ${s.site_notes ? `<div class="meta">Site notes: ${esc(s.site_notes)}</div>` : ""}
    ${s.status === "approved" ? `<div class="bar"><i style="width:${Math.round(100 * n / s.box_count)}%"></i></div><div class="meta">${n} of ${s.box_count} labels scanned${n > 0 && n < s.box_count ? " · incomplete" : ""}</div>` : ""}
    ${["loaded", "completed"].includes(s.status) && s.loaded_at ? `<div class="meta" style="margin-top:6px">Loaded by ${esc(loadedBy(s))} &middot; ${when(s.loaded_at)}</div>` : ""}
    ${s.status === "completed" ? `<div class="meta">Closed out by ${esc(s.completed_by_name || "")} &middot; ${when(s.completed_at)}</div>` : ""}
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
    if (!trucks.length) return toast("An Admin needs to add the fleet list first (Organization tab).", true);
    const f = modal(`<h3>Approve ${esc(s.slip_no)}</h3>${slipHead(s)}
      <p class="meta">Check the material matches the request, then pick the truck. Approving unlocks the labels and pack slip.</p>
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
      <p class="meta">Signing off puts ${linesOf(s).length || "all"} line(s) back into stock${slipTools(s).filter(x => !x.c.returned_at).length ? " and returns " + slipTools(s).filter(x => !x.c.returned_at).length + " tool(s)" : ""} right away.</p>
      <label>Note (for declining)<input name="note"></label><div class="err"></div>
      <div class="row"><button type="submit" class="btn dark" name="go" value="yes">Sign off &amp; return to stock</button><button type="button" class="btn light" data-act="declineCancel" data-id="${s.id}">Decline</button></div>`,
      async () => { await rpc("approve_cancel", { p_slip: s.id }); await after("Cancelled. Material is back in stock."); });
  },
  declineCancel: async d => { const note = ($("#modal [name=note]")?.value || "").trim(); await rpc("decline_cancel", { p_slip: d.id, p_note: note }); await after("Cancel declined."); },
  overrideForm: d => {
    const s = getSlip(d.id), n = boxesOf(s);
    modal(`<h3>Send out incomplete?</h3>${slipHead(s)}<p class="meta">${n} of ${s.box_count} labels scanned. The slip is marked Loaded and flagged. An Admin has to approve it.</p>
      <label>Why is it going out incomplete?<input name="reason" placeholder="e.g. rest comes direct from supply house" required></label><div class="err"></div>
      <div class="row"><button type="button" class="btn light" data-act="mclose">Cancel</button><button class="btn dark">Mark Loaded</button></div>`,
      async fd => { await rpc("override_load", { p_slip: s.id, p_reason: (fd.get("reason") || "").trim() }); await after("Marked Loaded. Waiting for Admin approval."); });
  },
  reviewOverride: d => {
    const s = getSlip(d.id);
    modal(`<h3>Incomplete load</h3>${slipHead(s)}<div class="note bad">${esc(s.override_by_name)}: ${esc(s.override_reason)}<br><small>${boxesOf(s)} of ${s.box_count} labels scanned</small></div>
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
  closeOut: d => closeOutForm([d.id]),
  closeOutMany: () => closeOutForm(closable().map(s => s.id)),
  reopenForm: d => {
    const s = getSlip(d.id);
    modal(`<h3>Reopen ${esc(s.slip_no)}?</h3>${slipHead(s)}<p class="meta">It goes back to Loaded. The note is saved in the slip's activity.</p>
      <label>Why is it being reopened?<input name="note" required></label><div class="err"></div>
      <div class="row"><button type="button" class="btn light" data-act="mclose">Cancel</button><button class="btn dark">Reopen</button></div>`,
      async fd => { await rpc("reopen_slip", { p_slip: s.id, p_note: fd.get("note") }); await loadAll(); closeModal(); toast(`${s.slip_no} reopened.`); refresh(); });
  },
  eod: () => eodForm(),
  eodRun: () => eodRun(),
  eodCsv: () => eodCsv(),
  eodPrint: () => eodPrint(),
  printChoice: d => printChoice(d.id),
  printLabels: async d => {
    const s = getSlip(d.id), inp = $("#labelCount");
    const n = inp ? parseInt(inp.value, 10) : s.box_count;
    if (!(n >= 1 && n <= 99)) return mErr($("#modal form"), "Enter how many labels (1 to 99).");
    // Changing the number of labels changes the box count, so the Load tab expects that many labels.
    if (n !== s.box_count) {
      try { await rpc("set_box_count", { p_slip: s.id, p_count: n }); await loadAll(); refresh(); }
      catch (e) { return mErr($("#modal form"), friendly(e)); }
    }
    await printSlip(d.id, "labels");
  },
  printSlip: async d => { await printSlip(d.id, "slip"); },
});

function printChoice(id, justApproved) {
  const s = getSlip(id);
  modal(`<h3>${justApproved ? "Approved. Print now" : "Print"} ${esc(s.slip_no)}</h3>${slipHead(s)}
    <p class="meta">${justApproved ? "Truck: " + esc(s.truck_name || "") + ". " : ""}Labels go to the 4&times;6 label printer. The pack slip goes to a regular printer for Samsara routing.</p>
    ${s.status === "approved" ? `<label>Number of labels (1 of ${s.box_count}, 2 of ${s.box_count}...)<input id="labelCount" type="number" inputmode="numeric" min="1" max="99" value="${s.box_count}"></label>` : ""}
    <button type="button" class="btn dark block" style="margin-top:14px" data-act="printLabels" data-id="${s.id}" id="printLabelsBtn"></button>
    <div class="err"></div>
    <button type="button" class="btn light block" style="margin-top:10px" data-act="printSlip" data-id="${s.id}">Print pack slip</button>
    <div class="row"><button type="button" class="btn light" data-act="mclose">${justApproved ? "Later" : "Close"}</button></div>`);
  // The button shows how many labels will print. Each one is "n of total".
  const cp = $("#labelCount"), btn = $("#printLabelsBtn");
  const lbl = () => { const n = cp ? parseInt(cp.value, 10) || 0 : s.box_count;
    btn.textContent = `Print ${n} label${n === 1 ? "" : "s"}`;
    if (cp) cp.previousSibling.textContent = `Number of labels (1 of ${n || "?"}, 2 of ${n || "?"}...)`; };
  if (cp) cp.oninput = lbl; lbl();
}

// ---------- close out ----------
// Checked slips move from Loaded to Completed. The database checks each one; all close or none do.
function closeOutForm(ids) {
  const list = ids.map(slipOf).filter(Boolean);
  if (!list.length) return toast("Nothing is ready to close out.", true);
  modal(`<h3>Close out ${list.length === 1 ? esc(list[0].slip_no) : list.length + " slips"}</h3>
    <p class="meta">Closed-out slips move to Completed and show on the end-of-day report. They leave the Loaded list.</p>
    ${list.map(s => `<label class="rd"><input type="checkbox" name="slip" value="${s.id}" checked> <b>${esc(s.slip_no)}</b> &middot; ${esc(s.job)}${s.truck_name ? " &middot; " + esc(s.truck_name) : ""} <span class="meta">&middot; loaded ${when(s.loaded_at)}</span></label>`).join("")}
    <div class="err"></div>
    <div class="row"><button type="button" class="btn light" data-act="mclose">Cancel</button><button class="btn dark">Close out</button></div>`,
    async fd => {
      const pick = fd.getAll("slip");
      if (!pick.length) return mErr($("#modal form"), "Check at least one slip.");
      const n = await rpc("complete_slips", { p_slips: pick });
      await loadAll(); closeModal(); toast(`Closed out ${n} slip${n === 1 ? "" : "s"}.`); refresh();
    });
}

// ---------- end-of-day report ----------
// Reads straight from the database by date, so it works for any day, not just the slips on screen.
let eodRows = [], eodDate = "";
const localDay = d => { const x = new Date(d); return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, "0")}-${String(x.getDate()).padStart(2, "0")}`; };
function eodForm() {
  eodDate = eodDate || localDay(Date.now());
  modal(`<h3>End of day</h3><p class="meta">Slips closed out at ${esc(curName())} on the day you pick.</p>
    <label>Day<input type="date" id="eodDay" value="${eodDate}"></label>
    <div id="eodOut" style="margin-top:12px"><div class="empty">Loading&hellip;</div></div>
    <div class="row wrap"><button type="button" class="btn light" data-act="mclose">Close</button><button type="button" class="btn light" data-act="eodCsv">Export CSV</button><button type="button" class="btn dark" data-act="eodPrint">Print / Save as PDF</button></div>`);
  $("#eodDay").onchange = () => eodRun();
  eodRun();
}
async function eodRun() {
  eodDate = $("#eodDay")?.value || localDay(Date.now());
  const [y, m, d] = eodDate.split("-").map(Number), from = new Date(y, m - 1, d), to = new Date(y, m - 1, d + 1);
  const out = $("#eodOut");
  try {
    const slips = await ok(sb.from("pack_slips").select("*").eq("location_id", S.cur).eq("status", "completed")
      .gte("completed_at", from.toISOString()).lt("completed_at", to.toISOString()).order("completed_at"));
    const reqs = slips.map(s => s.req_id).filter(Boolean);
    const lines = reqs.length ? await ok(sb.from("scans").select("req_id,code,name,unit,delta").in("req_id", reqs).lt("delta", 0).order("name")) : [];
    eodRows = slips.map(s => ({ s, lines: lines.filter(l => l.req_id === s.req_id) }));
  } catch (e) { if (out) out.innerHTML = `<div class="empty">${esc(friendly(e))}</div>`; eodRows = []; return; }
  if (!out) return;
  out.innerHTML = eodRows.length ? `<p class="meta"><b>${eodRows.length}</b> slip${eodRows.length === 1 ? "" : "s"} closed out</p>` + eodRows.map(({ s, lines }) => `<div class="item"><div><div class="nm">${esc(s.slip_no)} &middot; ${esc(s.job)}</div>
      <div class="meta">${esc(s.truck_name || "")} &middot; ${s.box_count} label${s.box_count === 1 ? "" : "s"} &middot; loaded by ${esc(s.loaded_by_name || "")} ${when(s.loaded_at)} &middot; closed by ${esc(s.completed_by_name || "")} ${when(s.completed_at)}</div>
      <div class="meta">${lines.map(l => `${esc(l.name)} ${Math.abs(l.delta)} ${esc(l.unit)}`).join(" &middot; ")}</div></div></div>`).join("")
    : '<div class="empty">Nothing was closed out that day.</div>';
}
const eodTable = () => [["Slip", "Job", "Foreman", "Address", "Truck", "Labels", "Needed by", "Staged by", "Approved by", "Loaded by", "Loaded at", "Closed out by", "Closed out at", "Incomplete load", "Materials"],
  ...eodRows.map(({ s, lines }) => [s.slip_no, s.job, s.foreman || "", s.address || "", s.truck_name || "", s.box_count, new Date(s.needed_by).toLocaleString(),
    s.staged_by_name || "", s.approved_by_name || "", s.loaded_by_name || "", s.loaded_at ? new Date(s.loaded_at).toLocaleString() : "",
    s.completed_by_name || "", new Date(s.completed_at).toLocaleString(), s.override_state ? `${s.override_state}: ${s.override_reason || ""}` : "",
    lines.map(l => `${l.name} ${Math.abs(l.delta)} ${l.unit}`).join("; ")])];
function eodCsv() {
  if (!eodRows.length) return mErr($("#modal form"), "Nothing to export for that day.");
  download(`end-of-day-${eodDate}.csv`, toCSV(eodTable()));
}
function eodPrint() {
  if (!eodRows.length) return mErr($("#modal form"), "Nothing to print for that day.");
  const [head, ...rows] = eodTable(), keep = [0, 1, 4, 5, 9, 10, 11, 12, 14];
  printDoc(`<div class="ps"><div class="ps-head"><div><div class="ps-t">END OF DAY</div><div class="ps-no">${esc(curName())} &middot; ${esc(eodDate)}</div></div><div>${rows.length} slip${rows.length === 1 ? "" : "s"} closed out</div></div>
    <table class="ps-l"><tr>${keep.map(i => `<th>${esc(head[i])}</th>`).join("")}</tr>${rows.map(r => `<tr>${keep.map(i => `<td>${esc(r[i])}</td>`).join("")}</tr>`).join("")}</table></div>`,
    "@page { size: letter landscape; margin: 0.4in; }");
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
    ${slipTools(s).length ? `<table class="ps-l"><tr><th>Tool ID</th><th>Tool</th><th>Qty</th></tr>${slipTools(s).map(({ c, t }) => `<tr><td>${esc(t.code)}</td><td>${esc(t.name)}${t.serial_no ? " &middot; S/N " + esc(t.serial_no) : ""}</td><td>${c.qty}</td></tr>`).join("")}</table><p class="ps-n">Tools stay checked out to ${esc(s.job)} until they are scanned back in.</p>` : ""}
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
    v.innerHTML = `<h2 class="first">Load</h2><p class="sub">Scan each label as it goes on the truck. A slip is Loaded when every label is scanned.</p>
      <label style="margin-top:0">Truck you are loading (optional, catches labels for the wrong truck)<select id="loadTruck"></select></label>
      <div class="cam" id="loadCam"><video id="loadVideo" playsinline muted></video><div class="frame"><i></i><i></i><i></i><i></i></div>
        <div class="camInner"><svg viewBox="0 0 24 24" class="big"><path d="M3 7V5a2 2 0 0 1 2-2h2M17 3h2a2 2 0 0 1 2 2v2M21 17v2a2 2 0 0 1-2 2h-2M7 21H5a2 2 0 0 1-2-2v-2M7 12h10"/></svg><p id="loadCamMsg">Point the camera at a label</p><button class="btn dark" data-act="loadCamStart">Start camera</button></div>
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
    ? `<div class="card scanres ${r.r.already ? "dup" : "good"}"><h3>${r.r.complete ? "Slip loaded" : r.r.already ? "Already scanned" : "Label scanned"}</h3>
        <div class="big">${esc(r.r.slip_no)} &middot; label ${r.r.box} of ${r.r.total}</div><div class="meta">${esc(r.r.job)}${r.r.truck ? " &middot; " + esc(r.r.truck) : ""} &middot; ${r.r.scanned} of ${r.r.total} labels scanned</div></div>`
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
const DAY = 864e5, num = n => Math.round(n).toLocaleString();
const dayStart = d => { const x = new Date(d); x.setHours(0, 0, 0, 0); return +x; };
const SVGNS = "http://www.w3.org/2000/svg";
const fmtMin = m => (m == null ? "–" : m < 90 ? `${Math.round(m)} min` : m < 2880 ? `${(m / 60).toFixed(1)} hr` : `${(m / 1440).toFixed(1)} days`);

function dashModel() {
  const now = Date.now(), today = dayStart(now), sl = S.slips;
  const loaded = sl.filter(x => ["loaded", "completed"].includes(x.status) && x.loaded_at);
  const days = Array.from({ length: 14 }, (_, i) => { const t = today - (13 - i) * DAY; return { t, n: 0, label: new Date(t).toLocaleDateString([], { weekday: "short" }), date: new Date(t).toLocaleDateString([], { month: "short", day: "numeric" }) }; });
  loaded.forEach(x => { const i = days.findIndex(d => d.t === dayStart(x.loaded_at)); if (i >= 0) days[i].n++; });
  const wk = (from, to) => loaded.filter(x => +new Date(x.loaded_at) >= from && +new Date(x.loaded_at) < to);
  const thisW = wk(today - 6 * DAY, today + DAY), prevW = wk(today - 13 * DAY, today - 6 * DAY);
  const appr = (from, to) => { const r = sl.filter(x => x.approved_at && +new Date(x.approved_at) >= from && +new Date(x.approved_at) < to); return r.length ? r.reduce((a, x) => a + (new Date(x.approved_at) - new Date(x.staged_at)), 0) / r.length / 60000 : null; };
  const onTime = list => (list.length ? Math.round(100 * list.filter(x => new Date(x.loaded_at) <= new Date(x.needed_by)).length / list.length) : null);
  const issued = {};
  S.scans.filter(x => x.type === "out" && x.delta < 0 && +new Date(x.ts) >= now - 30 * DAY).forEach(x => { const k = x.code; (issued[k] ||= { code: k, name: x.name, unit: x.unit, n: 0 }).n += -x.delta; });
  const top = Object.values(issued).sort((a, b) => b.n - a.n).slice(0, 6);
  const feed = [];
  sl.forEach(x => {
    feed.push({ t: x.staged_at, kind: "wait", who: x.staged_by_name, text: `staged ${x.slip_no} for ${x.job}` });
    if (x.approved_at) feed.push({ t: x.approved_at, kind: "info", who: x.approved_by_name, text: `approved ${x.slip_no}${x.truck_name ? " on " + x.truck_name : ""}` });
    if (x.loaded_at) feed.push({ t: x.loaded_at, kind: "good", who: "", text: `${x.slip_no} loaded${x.override_state ? " (incomplete, flagged)" : ""}` });
    if (x.rejected_at) feed.push({ t: x.rejected_at, kind: "bad", who: x.rejected_by_name, text: `rejected ${x.slip_no}: ${REASONS[x.reject_reason] || ""}` });
    if (x.cancelled_at) feed.push({ t: x.cancelled_at, kind: "bad", who: x.cancelled_by_name, text: `cancelled ${x.slip_no}` });
  });
  feed.sort((a, b) => new Date(b.t) - new Date(a.t));
  return { days, thisW: thisW.length, prevW: prevW.length, apprNow: appr(today - 6 * DAY, today + DAY), apprPrev: appr(today - 13 * DAY, today - 6 * DAY),
    onTime: onTime(wk(today - 13 * DAY, today + DAY)), top, feed: feed.slice(0, 7), open: sl.filter(x => OPEN.includes(x.status)).length };
}
const delta = (cur, prev, goodUp = true, suffix = "") => {
  if (cur == null || prev == null || prev === 0 && cur === 0) return `<span class="dl flat">no change</span>`;
  const d = cur - prev, pct = prev ? Math.round(100 * d / prev) : null;
  if (d === 0) return `<span class="dl flat">no change</span>`;
  const good = goodUp ? d > 0 : d < 0;
  return `<span class="dl ${good ? "up" : "dn"}">${d > 0 ? "▲" : "▼"} ${pct == null ? num(Math.abs(d)) : Math.abs(pct) + "%"}${suffix}</span>`;
};
function spark(vals, w = 120, h = 34) {
  const max = Math.max(1, ...vals), st = (w - 8) / (vals.length - 1);
  const pts = vals.map((v, i) => [4 + i * st, h - 5 - (v / max) * (h - 12)]);
  const d = pts.map((p, i) => (i ? "L" : "M") + p[0].toFixed(1) + " " + p[1].toFixed(1)).join(" ");
  const e = pts[pts.length - 1];
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" aria-hidden="true"><path d="${d} L${e[0]} ${h} L4 ${h} Z" class="sp-a"/><path d="${d}" class="sp-l"/><circle cx="${e[0]}" cy="${e[1]}" r="4" class="sp-d"/></svg>`;
}
function dayChart(days) {
  const cp = !isDesk(), W = cp ? 340 : 620, H = cp ? 200 : 220, L = cp ? 24 : 30, B = 28, T = 14, pw = W - L - 8, ph = H - B - T, max = Math.max(4, ...days.map(d => d.n)), top = Math.ceil(max / 4) * 4;
  const bw = Math.min(24, pw / days.length - (cp ? 5 : 10)), step = pw / days.length, peak = days.reduce((a, d) => (d.n > a.n ? d : a), days[0]);
  const grid = [0, 1, 2, 3, 4].map(i => { const y = T + ph - (i / 4) * ph; return `<line x1="${L}" x2="${W - 8}" y1="${y}" y2="${y}" class="gl"/><text x="${L - 8}" y="${y + 4}" class="ax" text-anchor="end">${Math.round(top * i / 4)}</text>`; }).join("");
  const bars = days.map((d, i) => {
    const x = L + i * step + (step - bw) / 2, h = (d.n / top) * ph, y = T + ph - h, isToday = i === days.length - 1;
    const tip = `${d.date}: ${d.n} slip${d.n === 1 ? "" : "s"} loaded`;
    return `<g data-tip="${esc(tip)}"><rect x="${L + i * step}" y="${T}" width="${step}" height="${ph + B}" fill="transparent"/>
      ${d.n ? `<rect x="${x}" y="${y}" width="${bw}" height="${h}" rx="4" class="cb ${isToday ? "today" : ""}"/><rect x="${x}" y="${T + ph - Math.min(4, h)}" width="${bw}" height="${Math.min(4, h)}" class="cb ${isToday ? "today" : ""}"/>` : `<rect x="${x}" y="${T + ph - 2}" width="${bw}" height="2" class="cb zero"/>`}
      <text x="${x + bw / 2}" y="${H - 8}" class="ax" text-anchor="middle">${i % 2 === (days.length - 1) % 2 ? d.label.slice(0, 3) : ""}</text></g>`;
  }).join("");
  const pk = peak.n ? `<text x="${L + days.indexOf(peak) * step + step / 2}" y="${T + ph - (peak.n / top) * ph - 7}" class="pk" text-anchor="middle">${peak.n}</text>` : "";
  return `<svg viewBox="0 0 ${W} ${H}" class="chart" role="img" aria-label="Slips loaded per day, last 14 days">${grid}${bars}${pk}</svg>
    <table class="sr"><caption>Slips loaded per day</caption>${days.map(d => `<tr><th>${d.date}</th><td>${d.n}</td></tr>`).join("")}</table>`;
}
function donut(parts, total, centerTop, centerSub) {
  const R = 62, C = 2 * Math.PI * R; let off = 0;
  const segs = parts.filter(p => p.n > 0).map(p => { const len = (p.n / total) * C, gap = parts.filter(q => q.n > 0).length > 1 ? 3 : 0; const el = `<circle r="${R}" cx="80" cy="80" fill="none" stroke="${p.color}" stroke-width="18" stroke-dasharray="${Math.max(0, len - gap)} ${C}" stroke-dashoffset="${-off}" transform="rotate(-90 80 80)" data-tip="${esc(p.label + ": " + num(p.n))}"/>`; off += len; return el; }).join("");
  return `<svg viewBox="0 0 160 160" class="donut" role="img" aria-label="Stock health"><circle r="${R}" cx="80" cy="80" fill="none" stroke="#e8ece9" stroke-width="18"/>${segs}
    <text x="80" y="82" text-anchor="middle" class="dn-big">${centerTop}</text><text x="80" y="100" text-anchor="middle" class="dn-sub">${centerSub}</text></svg>`;
}
const hbars = (rows, unitFn) => { const max = Math.max(1, ...rows.map(r => r.v)); return rows.map(r => `<div class="hb" data-tip="${esc(r.tip || "")}"><div class="hb-l">${esc(r.label)}<small>${esc(r.sub || "")}</small></div><div class="hb-t"><i style="width:${Math.max(3, 100 * r.v / max)}%;${r.color ? "background:" + r.color : ""}"></i></div><b>${unitFn ? unitFn(r.v) : num(r.v)}</b></div>`).join(""); };

const DASH_VIEWS = {
  full: { name: "Full dashboard", note: "Everything: slips, stock and tools", kpi: ["loaded", "appr", "ontime", "stock", "open"], pn: ["chart", "pipe", "health", "low", "issued", "wait", "feed"], tk: "panel" },
  slips: { name: "Slips & approvals", note: "Slips, approvals, waiting items and activity", kpi: ["loaded", "appr", "ontime", "open"], pn: ["chart", "pipe", "wait", "feed"], tk: false },
  stock: { name: "Stock & purchasing", note: "Stock health, running low, most issued and tools", kpi: ["stock", "mats", "mins"], pn: ["health", "low", "issued"], tk: "panel" },
  crib: { name: "Tool crib", note: "Tools out, overdue, repair and service", kpi: [], pn: [], tk: "crib" },
};
const dashView = () => (isAdmin() ? "full" : DASH_VIEWS[S.me?.view] ? S.me.view : "full");
function toolDash(mode) {
  if (!mode || !S.toolsOn) return { kpi: [], pn: [] };
  const rows = toolRows().filter(i => i.st !== "retired"), now = Date.now();
  const out = rows.filter(i => i.outQ > 0), over = rows.filter(i => i.overdue), rep = rows.filter(i => i.st === "repair"), svc = rows.filter(i => i.svcDue);
  const kc = (cls, l, v, sub) => `<div class="kc ${cls}"><div class="kl">${l}</div><div class="kv">${num(v)}</div><div class="ksub">${sub}</div></div>`;
  const kpi = mode === "crib" ? [kc("", "Checked out", out.length, `of ${rows.length} tools`), kc(over.length ? "crit" : "", "Overdue", over.length, "past their due date"), kc(rep.length ? "warn" : "", "In repair", rep.length, "can't be checked out"), kc(svc.length ? "warn" : "", "Service due", svc.length, "within 14 days")] : [];
  const list = [...out].sort((a, b) => (b.overdue - a.overdue) || (a.oldest - b.oldest)).slice(0, 7);
  const cls = mode === "crib" ? "s6" : "s4";
  const panel = `<section class="pn ${cls}"><header><h3>Tool crib</h3><span>${out.length} out &middot; ${over.length} overdue</span></header>
    ${list.length ? list.map(i => `<div class="wr"><span class="dot ${i.overdue ? "bad" : "info"}"></span><div><b>${esc(i.t.name)}</b><small>${esc(whereOf(i))} &middot; out ${durTxt(now - i.oldest)}${i.overdue ? " &middot; overdue" : ""}</small></div></div>`).join("") : '<div class="empty">Nothing is checked out.</div>'}
    ${rep.length || svc.length ? `<p class="note2">${rep.length} in repair &middot; ${svc.length} service due within 14 days</p>` : ""}</section>`;
  const recent = mode === "crib" ? `<section class="pn s6"><header><h3>Recent checkouts</h3><span>Latest</span></header>${S.tco.slice(0, 8).map(c => { const t = toolById(c.tool_id); return `<div class="fr"><span class="dot info"></span><div><span class="ft"><b>${esc(c.out_by_name)}</b> took ${esc(t ? t.name : "a tool")} &rarr; ${esc(toWhere(c))}</span><small>${when(Date.parse(c.out_at))}</small></div></div>`; }).join("") || '<div class="empty">No checkouts yet.</div>'}</section>` : "";
  return { kpi, pn: [panel, recent] };
}
function renderDash() {
  const v = $("#v-dash");
  const draw = () => {
    const d = dashData;
    if (!d) { v.innerHTML = '<div class="dash"><div class="dhead"><h2>Operations overview</h2></div><div class="empty">Loading&hellip;</div></div>'; return; }
    const m = dashModel(), sl = d.slips, mg = isManager();
    const healthy = Math.max(0, d.materials - d.low - d.out), pctHealthy = d.materials ? Math.round(100 * healthy / d.materials) : 0;
    const spk = m.days.map(x => x.n), loc = dashAll ? "All locations" : curName();
    const probs = [["Rejected", sl.rejected], ["Cancels waiting", sl.cancel_waiting], ["Incomplete loads", sl.incomplete_loads], ["Overrides to approve", sl.overrides_waiting]];
    const funnel = hbars([{ label: "Staged", sub: "waiting for approval", v: sl.staged, color: "#d4a72c" }, { label: "Approved", sub: "ready to load", v: sl.approved, color: "#4a7fb5" }, { label: "Loaded today", sub: "out the door", v: sl.loaded_today, color: "#2f7d4f" }]);
    const mins = Object.values(S.materials).filter(x => x.min > 0).length, mcount = Object.keys(S.materials).length;
    const KC = {
      mats: `<div class="kc"><div class="kl">Materials tracked</div><div class="kv">${num(d.materials)}</div><div class="ksub">${num(healthy)} healthy</div></div>`,
      mins: `<div class="kc"><div class="kl">Restock levels set</div><div class="kv">${mcount ? Math.round(100 * mins / mcount) : 0}%</div><div class="ksub">${num(mins)} of ${num(mcount)} materials</div></div>`,
      loaded: `<div class="kc"><div class="kl">Slips loaded <small>7 days</small></div><div class="kv">${num(m.thisW)}</div><div class="kf">${delta(m.thisW, m.prevW)} <span>vs previous 7 days</span></div>${spark(spk)}</div>`,
      appr: `<div class="kc"><div class="kl">Approval time <small>average</small></div><div class="kv">${fmtMin(m.apprNow)}</div><div class="kf">${delta(m.apprNow, m.apprPrev, false)} <span>vs previous 7 days</span></div><div class="ksub">Staged to approved</div></div>`,
      ontime: `<div class="kc"><div class="kl">On-time loads <small>14 days</small></div><div class="kv">${m.onTime == null ? "–" : m.onTime + "%"}</div><div class="kf"><span>Loaded by the needed-by time</span></div><div class="meter"><i style="width:${m.onTime || 0}%"></i></div></div>`,
      stock: `<div class="kc ${d.out ? "crit" : d.low ? "warn" : ""}"><div class="kl">Stock alerts</div><div class="kv">${num(d.low + d.out)}</div><div class="kf"><span>${num(d.out)} out &middot; ${num(d.low)} low</span></div><div class="ksub">of ${num(d.materials)} materials</div></div>`,
      open: `<div class="kc"><div class="kl">Open slips</div><div class="kv">${num(m.open)}</div><div class="kf"><span>${num(d.held_units)} units held</span></div><div class="ksub">Staged, approved or in review</div></div>`,
    };
    const PN = {
      chart: `<section class="pn s8"><header><h3>Slips loaded per day</h3><span>Last 14 days</span></header>${dayChart(m.days)}</section>`,
      pipe: `<section class="pn s4"><header><h3>Slip pipeline</h3><span>Right now</span></header>${funnel}
          <div class="chips2">${probs.map(([l, n]) => `<button class="c2 ${n ? "on" : ""}" data-act="goSlips" data-k="${l === "Overrides to approve" ? "open" : l === "Incomplete loads" ? "approved" : "rejected"}"><b>${n}</b>${l}</button>`).join("")}</div></section>`,
      health: `<section class="pn s4"><header><h3>Stock health</h3><span>${num(d.materials)} materials</span></header>
          <div class="dwrap">${donut([{ n: healthy, color: "#2f7d4f", label: "Healthy" }, { n: d.low, color: "#d4a72c", label: "Low" }, { n: d.out, color: "#c8453f", label: "Out" }], Math.max(1, d.materials), pctHealthy + "%", "healthy")}
          <ul class="lg"><li><i style="background:#2f7d4f"></i>Healthy <b>${num(healthy)}</b></li><li><i style="background:#d4a72c"></i>Low <b>${num(d.low)}</b></li><li><i style="background:#c8453f"></i>Out <b>${num(d.out)}</b></li></ul></div>
          <p class="note2">Low means at or under its minimum. Set minimums on the Stock tab to sharpen this.</p></section>`,
      low: `<section class="pn s4"><header><h3>Running low</h3><span>Lowest first</span></header>
          ${d.low_list.length ? d.low_list.slice(0, 7).map(x => `<div class="lr"><div><b>${esc(x.name)}</b><small>${esc(x.code)}${dashAll ? " · " + esc(x.location) : ""}</small></div><div class="lq"><div class="meter sm ${x.qty <= 0 ? "r" : "a"}"><i style="width:${Math.min(100, Math.round(100 * Math.max(0, x.qty) / Math.max(1, x.min)))}%"></i></div><span>${num(x.qty)} / ${num(x.min)}</span></div></div>`).join("") : '<div class="empty">Nothing is running low. Minimums set on the Stock tab appear here.</div>'}</section>`,
      issued: `<section class="pn s4"><header><h3>Most issued</h3><span>Last 30 days</span></header>
          ${m.top.length ? hbars(m.top.map(t => ({ label: t.name, sub: t.code, v: t.n, tip: `${t.name}: ${num(t.n)} ${t.unit} issued` })), n => num(n)) : '<div class="empty">No issues in the last 30 days.</div>'}</section>`,
      wait: `<section class="pn s6"><header><h3>Waiting on you</h3><span>${mg ? S.waiting.length + " open" : "Managers and Admins"}</span></header>
          ${mg ? (S.waiting.length ? S.waiting.slice(0, 6).map(w => `<div class="wr"><span class="dot ${w.level >= 2 ? "bad" : w.level === 1 ? "wait" : "info"}"></span><div><b>${esc(w.slip_no)} &middot; ${esc(w.job)}</b><small>${esc(w.action)} &middot; ${esc(waitText(w))}</small></div><span class="badge ${w.level >= 2 ? "bad" : w.level === 1 ? "wait" : ""}">${w.level >= 2 ? "Escalated" : w.level === 1 ? "Overdue" : "New"}</span></div>`).join("") + `<button class="btn dark block" style="margin-top:12px" data-act="goSlips" data-k="open">Open slips</button>` : '<div class="empty">You are all caught up.</div>') : `<div class="empty">${d.waiting.total} item${d.waiting.total === 1 ? "" : "s"} waiting on managers${d.waiting.escalated ? ", " + d.waiting.escalated + " escalated" : ""}.</div>`}</section>`,
      feed: `<section class="pn s6"><header><h3>Recent activity</h3><span>Latest</span></header>
          ${m.feed.length ? `<div class="feed">${m.feed.map(f => `<div class="fr"><span class="dot ${f.kind}"></span><div><span class="ft">${f.who ? "<b>" + esc(f.who) + "</b> " : ""}${esc(f.text)}</span><small>${when(f.t)}</small></div></div>`).join("")}</div>` : '<div class="empty">Activity appears here as slips move.</div>'}</section>`,
    };
    const view = dashView(), VW = DASH_VIEWS[view], tk = toolDash(VW.tk);
    const cards = [...VW.kpi.map(k => KC[k]), ...tk.kpi].filter(Boolean), pans = [...VW.pn.map(k => PN[k]), ...tk.pn].filter(Boolean);
    v.innerHTML = `<div class="dash">
      <div class="dhead"><div><div class="eyebrow">${esc(loc)}</div><h2>Operations overview</h2><p class="sub">${new Date().toLocaleDateString([], { weekday: "long", month: "long", day: "numeric" })} &middot; <span class="live"></span>Live</p></div>
        ${S.locs.length > 1 ? `<button class="btn light sm" data-act="dashScope">${dashAll ? "Just " + esc(curName()) : "All locations"}</button>` : ""}</div>

      <div class="kp5" style="--kn:${Math.min(5, Math.max(1, cards.length))}">${cards.join("")}</div>

      <div class="dgrid">${pans.join("")}</div></div>`;
  };
  draw();
  const seq = ++dashSeq;
  rpc("dashboard_summary", { p_location: dashAll ? null : S.cur }).then(d => { if (seq === dashSeq && tab === "dash") { dashData = d; draw(); } }).catch(e => { if (seq === dashSeq) fail(e); });
}
// One floating tooltip for every chart mark that carries data-tip.
(() => {
  let tip;
  const el = () => tip || (tip = Object.assign(document.createElement("div"), { id: "vtip" }), document.body.appendChild(tip), tip);
  document.addEventListener("pointermove", e => {
    const t = e.target.closest && e.target.closest("#v-dash [data-tip]");
    if (!t || !t.dataset.tip) { if (tip) tip.style.display = "none"; return; }
    const x = el(); x.textContent = t.dataset.tip; x.style.display = "block";
    x.style.left = Math.min(innerWidth - x.offsetWidth - 8, e.clientX + 14) + "px"; x.style.top = Math.max(8, e.clientY - 38) + "px";
  });
  document.addEventListener("pointerleave", () => { if (tip) tip.style.display = "none"; }, true);
})();
Object.assign(A, {
  dashScope: () => { dashAll = !dashAll; dashData = null; renderDash(); },
  goSlips: d => { slipFilter = d.k; jobQ = ""; showTab("jobs"); },
});

// ---------- TEAM extras: fleet and reminder timers (Admin) ----------
const fleetKind = t => t.kind || "Other";
function teamExtras() {
  const q = org.q.fleet.toLowerCase().trim();
  const rows = S.trucks.filter(t => !q || (t.name + " " + fleetKind(t)).toLowerCase().includes(q));
  const groups = {}; rows.forEach(t => (groups[fleetKind(t)] = groups[fleetKind(t)] || []).push(t));
  const names = Object.keys(groups).sort((a, b) => a === "Other" ? 1 : b === "Other" ? -1 : groups[b].length - groups[a].length || a.localeCompare(b));
  const natural = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true });
  const off = S.trucks.filter(t => !t.active).length;
  const body = `<p class="sub" style="margin-top:0">Use each truck's name exactly as it appears in Samsara.</p>
    <input id="orgQ_fleet" class="org-q" placeholder="Search trucks or types" value="${esc(org.q.fleet)}" autocomplete="off">
    ${names.map(k => { const key = "fl:" + k, on = q || org.open.has(key), g = groups[k].sort(natural);
      return `<div class="org-g ${on ? "open" : ""}"><button class="org-gt" data-act="orgToggle" data-k="${esc(key)}"><svg viewBox="0 0 24 24"><path d="M9 6l6 6-6 6"/></svg><span>${esc(k)}</span><span class="org-c">${g.length}</span></button>
        ${on ? `<div class="org-chips">${g.map(t => `<button class="chip ${t.active ? "" : "off"}" data-act="truckForm" data-id="${t.id}">${esc(t.name)}</button>`).join("")}</div>` : ""}</div>`; }).join("") || '<div class="empty">' + (S.trucks.length ? "No trucks match." : "No trucks yet. Add the fleet list so approved slips can pick a truck.") + "</div>"}`;
  return orgSec("fleet", "Fleet", S.trucks.length + (off ? ` (${off} off)` : ""), '<button class="btn dark sm" data-act="truckForm">+ Add truck</button>', body)
    + orgSec("timers", "Reminders", `${S.timers.remind} / ${S.timers.escalate} min`, '<button class="btn light sm" data-act="timersForm">Change</button>', `<p class="sub" style="margin-top:0">Managers are reminded after ${S.timers.remind} minutes. Admin is brought in after ${S.timers.escalate} minutes.</p>`);
}
Object.assign(A, {
  truckForm: d => {
    const t = d.id ? S.trucks.find(x => x.id === d.id) : null;
    modal(`<h3>${t ? "Edit truck" : "Add truck"}</h3><label>Name (as in Samsara)<input name="n" value="${esc(t?.name || "")}" required></label>
      <label>Type<input name="k" list="truckKinds" value="${esc(t?.kind || "")}" placeholder="e.g. Pickup Truck" autocomplete="off"></label><datalist id="truckKinds">${[...new Set(S.trucks.map(x => x.kind).filter(Boolean))].sort().map(k => `<option value="${esc(k)}">`).join("")}</datalist>
      ${t ? `<label style="display:flex;gap:10px;align-items:center;margin-top:14px"><input type="checkbox" name="a" style="width:auto;min-height:0" ${t.active ? "checked" : ""}> Active (uncheck to hide from the truck list)</label>` : ""}
      <div class="err"></div><div class="row"><button type="button" class="btn light" data-act="mclose">Cancel</button><button class="btn dark">Save</button></div>`,
      async fd => { const n = (fd.get("n") || "").trim(), k = (fd.get("k") || "").trim();
        const call = async kind => t ? rpc("update_truck", { p_id: t.id, p_name: n, p_active: !!fd.get("a"), ...(kind ? { p_kind: k } : {}) }) : rpc("add_truck", { p_name: n, ...(kind ? { p_kind: k } : {}) });
        try { await call(true); } catch (e) { if (/p_kind|function/i.test(String(e.message || e))) await call(false); else throw e; }
        await loadAll(); closeModal(); renderTeam(); });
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
  if (s.status === "approved" && n > 0 && n < s.box_count) out.push(`Incomplete: ${n} of ${s.box_count} labels scanned`);
  if (s.status === "approved" && new Date(s.needed_by) < new Date()) out.push("Past its needed-by time");
  if (w && w.level >= 1) out.push(waitText(w));
  return out;
}
function renderLoadBoard() {
  const v = $("#v-load"); v.classList.add("board");
  const live = S.slips.filter(s => ["approved", "rejected", "cancel_requested", "loaded", "completed"].includes(s.status));
  const flagged = live.filter(s => attention(s).length && !(s.status === "loaded" && !(s.override_state === "pending"))).sort((a, b) => new Date(a.needed_by) - new Date(b.needed_by));
  const ready = live.filter(s => s.status === "approved" && !attention(s).length).sort((a, b) => new Date(a.needed_by) - new Date(b.needed_by));
  const done = live.filter(s => ["loaded", "completed"].includes(s.status)).sort((a, b) => new Date(b.loaded_at) - new Date(a.loaded_at)).slice(0, 25);
  const row = (s, extra) => `<tr><td><b>${esc(s.slip_no)}</b></td><td>${esc(s.job)}</td><td>${esc(s.foreman || "")}<div class="meta">${esc(s.address || "")}</div></td><td>${esc(s.truck_name || "")}</td><td>${when(s.needed_by)}</td><td>${extra}</td><td style="text-align:right"><button class="btn light sm" data-act="slipLog" data-id="${s.id}">Activity</button></td></tr>`;
  const prog = s => { const n = boxesOf(s); return `<div class="bar" style="width:110px;display:inline-block;vertical-align:middle;margin:0 8px 0 0"><i style="width:${Math.round(100 * n / s.box_count)}%"></i></div>${n} of ${s.box_count}`; };
  const table = (head, rows, empty) => rows.length ? `<div class="card" style="padding:4px 16px"><table class="lt"><tr>${head.map(h => `<th>${h}</th>`).join("")}<th></th></tr>${rows.join("")}</table></div>` : `<div class="empty">${empty}</div>`;
  v.innerHTML = `<h2 class="first">Load</h2><p class="sub">${esc(curName())} &middot; Labels are scanned on the mobile app. This is the log of what is waiting and what has gone out.</p>
    <div class="kpis" style="grid-template-columns:repeat(3,1fr)"><div class="kpi ${flagged.length ? "out" : ""}"><b>${flagged.length}</b><small>Needs attention</small></div><div class="kpi"><b>${ready.length}</b><small>Ready to load</small></div><div class="kpi good"><b>${S.slips.filter(s => ["loaded", "completed"].includes(s.status) && new Date(s.loaded_at) >= new Date(new Date().setHours(0, 0, 0, 0))).length}</b><small>Loaded today</small></div></div>
    <h2 class="dh">Needs attention</h2>
    ${flagged.length ? `<div class="slipgrid">${flagged.map(s => slipCard(s, attention(s).filter(x => /^Past its|^Incomplete:/.test(x)))).join("")}</div>` : '<div class="empty">Nothing needs attention.</div>'}
    <h2 class="dh">Ready to load</h2>
    ${table(["Slip", "Job", "Foreman / site", "Truck", "Needed by", "Labels"], ready.map(s => row(s, prog(s))), "Nothing is waiting to be loaded.")}
    <h2 class="dh">Recently loaded</h2>
    ${table(["Slip", "Job", "Foreman / site", "Truck", "Needed by", "Loaded"], done.map(s => row(s, `${when(s.loaded_at)}${s.status === "completed" ? ' <span class="badge">Completed</span>' : ""}${s.override_state ? ` <span class="badge ${s.override_state === "approved" ? "good" : "bad"}">Incomplete ${s.override_state}</span>` : ""}`)), "Nothing has been loaded yet.")}`;
}

// ---------- STOCK (desktop data table) ----------
let stockSort = { k: "name", d: 1 }, stockChip = "all", stockAll = false, stockSel = null;
// Materials checked for bulk delete (managers only). Cleared when they're deleted.
const matPick = new Set();
const pickBox = (on, act, extra = "") => `<td class="pk" data-act="${act}" ${extra} style="width:34px;cursor:pointer"><input type="checkbox" tabindex="-1" ${on ? "checked" : ""} style="pointer-events:none;width:18px;height:18px;min-height:18px;margin:0"></td>`;
// The "3 selected · Clear · Delete" controls sit in the header so the list never shifts when they appear.
const pickBar = (k, n, verb) => `<span id="${k}Bar" style="display:${n ? "inline-flex" : "none"};gap:8px;align-items:center"><b id="${k}BarN">${n} selected</b><button class="btn light sm" data-act="${k}PickClear">Clear</button><button class="btn danger sm" data-act="${k}DelMany">${verb}</button></span>`;
const syncPickBar = (k, n) => { const b = $("#" + k + "Bar"); if (b) { b.style.display = n ? "inline-flex" : "none"; $("#" + k + "BarN").textContent = `${n} selected`; } };
// Tick or untick in place (no redraw), so the list stays where it is.
const setPick = (cell, on) => { const i = cell && cell.querySelector("input"); if (i) i.checked = on; };
const syncPickHead = (sel, set) => { const cells = [...document.querySelectorAll(sel + " td.pk[data-k]")]; setPick(document.querySelector(sel + " th.pk"), cells.length > 0 && cells.every(c => set.has(c.dataset.k))); };
// Remember where a scrolling table was and put it back after the screen is redrawn.
function keepScroll(root) {
  const el = $(root + " .stk-scroll"), top = el ? el.scrollTop : 0, win = window.scrollY;
  return () => { const n = $(root + " .stk-scroll"); if (n) n.scrollTop = top; window.scrollTo(0, win); };
}
const pickHead = (on, act) => `<th class="pk" data-act="${act}" style="width:34px;cursor:pointer"><input type="checkbox" tabindex="-1" ${on ? "checked" : ""} style="pointer-events:none;width:18px;height:18px;min-height:18px;margin:0" title="Select all shown"></th>`;
function renderStockDesk() {
  const all = Object.values(S.materials), mg = isManager();
  const cnt = { all: all.length, ok: 0, low: 0, out: 0 }; all.forEach(m => cnt[state(m)]++);
  const last = {}; S.scans.forEach(s => { if (s.type === "out" && !last[s.code]) last[s.code] = s; });
  const terms = stockQ.toLowerCase().split(/\s+/).filter(Boolean);
  const rank = { out: 0, low: 1, ok: 2 }, k = stockSort.k, d = stockSort.d;
  const val = { name: m => m.name.toLowerCase(), code: m => m.code.toLowerCase(), qty: m => m.qty, min: m => m.min, status: m => rank[state(m)], last: m => last[m.code]?.ts || 0 };
  let rows = all.filter(m => (stockChip === "all" || state(m) === stockChip) && terms.every(t => (m.code + " " + m.name).toLowerCase().includes(t)));
  rows.sort((a, b) => { const x = val[k](a), y = val[k](b); return (x < y ? -1 : x > y ? 1 : 0) * d || a.name.localeCompare(b.name); });
  const shown = stockAll ? rows : rows.slice(0, 250);
  const th = (key, label, cls = "") => `<th class="${cls} ${k === key ? "on" : ""}" data-act="stockSort" data-k="${key}">${label}<i>${k === key ? (d > 0 ? "▲" : "▼") : ""}</i></th>`;
  const chip = (id, label) => `<button class="sch ${stockChip === id ? "on" : ""} c-${id}" data-act="stockChip" data-c="${id}">${label}<b>${cnt[id]}</b></button>`;
  const ago = ts => { const dd = Math.floor((Date.now() - ts) / 864e5); return dd <= 0 ? "Today" : dd === 1 ? "Yesterday" : dd < 30 ? dd + " days ago" : new Date(ts).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" }); };
  const act = (a, code, ic, t, cls = "") => `<button class="${cls}" data-act="${a}" data-code="${esc(code)}" title="${t}" aria-label="${t}">${ic}</button>`;
  const keep = keepScroll("#v-stock");
  $("#v-stock").innerHTML = `<div class="stk">
    <div class="dhead"><div><div class="eyebrow">${esc(curName())}</div><h2>Inventory</h2><p class="sub">${all.length.toLocaleString()} materials · live counts</p></div>
      <div class="row">${mg ? pickBar("mat", matPick.size, "Delete selected") : ""}${mg ? `<button class="btn light sm" data-act="exportStock">Export</button><button class="btn light sm" data-act="import">Import counts</button><button class="btn light sm" data-act="labels">Print labels</button><button class="btn dark sm" data-act="addNew">+ Add material</button>` : ""}</div></div>
    <div class="stk-bar"><div class="stk-q"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg><input id="stockQ" placeholder="Search name or code, e.g. “emt 3/4”" value="${esc(stockQ)}" autocomplete="off"></div>
      <div class="stk-chips">${chip("all", "All")}${chip("ok", "In stock")}${chip("low", "Low")}${chip("out", "Out")}</div></div>
    <div class="stk-wrap ${stockSel && S.materials[stockSel] ? "withp" : ""}"><div class="stk-card"><div class="stk-scroll"><table class="stk-t"><thead><tr>${mg ? pickHead(shown.length && shown.every(m => matPick.has(m.code)), "matPickAll") : ""}${th("name", "Item")}${th("qty", "On hand", "r")}${th("min", "Restock at", "r")}${th("status", "Status")}${th("last", "Last issued")}<th></th></tr></thead><tbody>
    ${shown.map(m => { const st = state(m), l = last[m.code]; return `<tr class="${stockSel === m.code ? "sel" : ""}" data-act="stockOpen" data-code="${esc(m.code)}">
      ${mg ? pickBox(matPick.has(m.code), "matPick", `data-k="${esc(m.code)}"`) : ""}<td><div class="nm">${esc(m.name)}</div><div class="cd">${esc(m.code)}</div></td>
      <td class="r"><b class="q ${st}">${m.qty.toLocaleString()}</b> <span class="u">${esc(unit(m))}</span></td>
      <td class="r">${m.min > 0 ? m.min.toLocaleString() : '<span class="u">Not set</span>'}</td>
      <td><span class="sb ${st}">${st === "out" ? "Out of stock" : st === "low" ? "Low" : "In stock"}</span></td>
      <td>${l ? `<div>${ago(l.ts)}</div><div class="cd">${esc(l.user || "")}</div>` : '<span class="u">—</span>'}</td>
      <td class="ta">${act("matHist", m.code, ICON.hist, "History")}${mg ? act("edit", m.code, ICON.edit, "Edit / restock level") + act("fix", m.code, ICON.fix, "Correct count") + act("labels", m.code, ICON.bar, "Print label") + act("del", m.code, ICON.del, "Delete", "del") : ""}</td></tr>`; }).join("")}
    </tbody></table>${rows.length ? "" : `<div class="empty"><b>${all.length ? "No matches" : "No materials yet"}</b>${all.length ? "Try fewer words or a different status." : "Add a material or import your COINS counts."}</div>`}</div>
    <div class="stk-foot"><span>Showing ${shown.length.toLocaleString()} of ${rows.length.toLocaleString()}</span>${rows.length > shown.length ? `<button class="btn light sm" data-act="stockAll">Show all ${rows.length.toLocaleString()}</button>` : ""}</div></div>${stockPanel(last)}</div></div>`;
  keep();
  const i = $("#stockQ");
  i.oninput = e => { stockQ = e.target.value; stockAll = false; const p = e.target.selectionStart; renderStockDesk(); const n = $("#stockQ"); n.focus(); n.setSelectionRange(p, p); };
}
Object.assign(A, {
  stockSort: ds => { const k = ds.k; stockSort = stockSort.k === k ? { k, d: -stockSort.d } : { k, d: 1 }; renderStockDesk(); },
  stockChip: ds => { stockChip = ds.c; stockAll = false; renderStockDesk(); },
  stockAll: () => { stockAll = true; renderStockDesk(); },
  matPick: (ds, el) => { const on = !matPick.has(ds.k); on ? matPick.add(ds.k) : matPick.delete(ds.k); setPick(el, on); syncPickBar("mat", matPick.size); syncPickHead("#v-stock", matPick); },
  matPickAll: () => {
    const cells = [...document.querySelectorAll("#v-stock td.pk[data-k]")];
    const on = !(cells.length && cells.every(c => matPick.has(c.dataset.k)));
    cells.forEach(c => { on ? matPick.add(c.dataset.k) : matPick.delete(c.dataset.k); setPick(c, on); });
    syncPickBar("mat", matPick.size); syncPickHead("#v-stock", matPick);
  },
  matPickClear: () => { matPick.clear(); document.querySelectorAll("#v-stock .pk").forEach(c => setPick(c, false)); syncPickBar("mat", 0); },
  matDelMany: () => {
    const codes = [...matPick].filter(c => S.materials[c]);
    if (!codes.length) { matPick.clear(); return renderStockDesk(); }
    modal(`<h3>Delete ${codes.length} material${codes.length === 1 ? "" : "s"}?</h3>
      <p class="meta">They're removed from Stock at every location. Their scans stay in History. This can't be undone.</p>
      <div class="lines" style="max-height:220px;overflow:auto">${codes.map(c => `<div>${esc(S.materials[c].name)} <span class="meta">${esc(c)}</span></div>`).join("")}</div><div class="err"></div>
      <div class="row"><button type="button" class="btn light" data-act="mclose">Cancel</button><button class="btn danger">Delete ${codes.length}</button></div>`,
      async () => {
        // One request, so they're all deleted or none are.
        await ok(sb.from("materials").delete().in("code", codes));
        matPick.clear(); if (codes.includes(stockSel)) stockSel = null;
        await loadAll(); closeModal(); toast(`Deleted ${codes.length} material${codes.length === 1 ? "" : "s"}.`); refresh();
      });
  },
});

function stockPanel(last) {
  const m = stockSel && S.materials[stockSel]; if (!m) return "";
  const mg = isManager(), st = state(m), l = last[m.code], now = Date.now();
  const mine = S.scans.filter(x => x.code === m.code);
  const used30 = mine.filter(x => x.type === "out" && now - x.ts < 30 * 864e5).reduce((a, x) => a + Math.abs(x.delta), 0);
  const pct = m.min > 0 ? Math.min(100, Math.round(m.qty / (m.min * 2) * 100)) : null;
  const when = ts => new Date(ts).toLocaleDateString([], { month: "short", day: "numeric" }) + " · " + new Date(ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const btn = (a, ic, t, cls = "") => `<button class="${cls}" data-act="${a}" data-code="${esc(m.code)}">${ic}${t}</button>`;
  return `<aside class="stk-p" aria-label="Item details">
    <div class="sp-h"><div><div class="cd">${esc(m.code)}</div><h3>${esc(m.name)}</h3></div><button class="x" data-act="stockClose" aria-label="Close">✕</button></div>
    <div class="sp-q"><b class="q ${st}">${m.qty.toLocaleString()}</b><span>${esc(unit(m))} on hand</span><span class="sb ${st}">${st === "out" ? "Out of stock" : st === "low" ? "Low" : "In stock"}</span></div>
    ${pct !== null ? `<div class="meter"><i style="width:${pct}%;background:${st === "ok" ? "#2f7d4f" : st === "low" ? "#d4a72c" : "#c8453f"}"></i></div><div class="sp-n">Restock level ${m.min.toLocaleString()} ${esc(unit(m))}</div>` : `<div class="sp-n">No restock level set${mg ? " · use Edit to add one" : ""}</div>`}
    <div class="sp-g"><div><small>Issued, 30 days</small><b>${used30.toLocaleString()} ${esc(unit(m))}</b></div><div><small>Last issued</small><b>${l ? new Date(l.ts).toLocaleDateString([], { month: "short", day: "numeric" }) : "—"}</b></div></div>
    <div class="sp-a">${btn("matHist", ICON.hist, "Full history")}${mg ? btn("edit", ICON.edit, "Edit / restock level") + btn("fix", ICON.fix, "Correct count") + btn("labels", ICON.bar, "Print label") : ""}${S.dest.length > 1 && m.qty > 0 ? btn("transfer", ICON.move, "Transfer") : ""}${mg ? btn("del", ICON.del, "Delete", "del") : ""}</div>
    <div class="sp-s">Recent activity</div>
    ${mine.slice(0, 8).map(x => `<div class="sp-r"><div><b>${x.delta > 0 ? "+" : ""}${x.delta}</b> <span>${esc(x.type)}${x.job ? " · " + esc(x.job) : ""}</span><div class="cd">${esc(x.user || "")} · ${when(x.ts)}</div></div><em>${x.after} left</em></div>`).join("") || '<div class="sp-n">No activity yet.</div>'}
  </aside>`;
}
Object.assign(A, {
  stockOpen: ds => { stockSel = ds.code; renderStockDesk(); },
  stockClose: () => { stockSel = null; renderStockDesk(); },
});
document.addEventListener("keydown", e => { if (e.key === "Escape" && stockSel && tab === "stock" && !$("#modal[open]")) { stockSel = null; renderStockDesk(); } });

Object.assign(A, { orgToggle: d => { org.open.has(d.k) ? org.open.delete(d.k) : org.open.add(d.k); renderTeam(); } });
