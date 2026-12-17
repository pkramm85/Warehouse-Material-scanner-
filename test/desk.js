"use strict";
/* Desktop (website) layouts for History and Counts. Phones keep the card layouts in app.js. */

let histAll = false, cntFilter = "all";
// History rows checked for bulk remove. Only rows this person could remove one at a time can be checked.
const histPick = new Set();

// ---------- HISTORY ----------
function renderHistoryDesk() {
  const q = histQ.toLowerCase().split(/\s+/).filter(Boolean), mg = isManager();
  const kindOf = s => (s.type === "transfer" ? "transfer" : s.type === "fix" ? "fix" : s.delta >= 0 ? "in" : "out");
  const base = S.scans.filter(s => q.every(t => [s.name, s.code, s.job, s.user, s.note].join(" ").toLowerCase().includes(t)));
  const cnt = { all: base.length, in: 0, out: 0, transfer: 0, fix: 0 }; base.forEach(s => cnt[kindOf(s)]++);
  const rows = base.filter(s => histFilter === "all" || kindOf(s) === histFilter);
  const shown = histAll ? rows : rows.slice(0, 200);
  const chip = (k, l) => `<button class="sch c-${k} ${histFilter === k ? "on" : ""}" data-act="hf" data-k="${k}">${l}<b>${cnt[k]}</b></button>`;
  const TL = { in: "In", out: "Out", transfer: "Transfer", fix: "Count fix" };
  const day = ts => new Date(ts).toLocaleDateString([], { month: "short", day: "numeric" }), tm = ts => new Date(ts).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  $("#v-history").innerHTML = `<div class="stk">
    <div class="dhead"><div><div class="eyebrow">${esc(curName())}</div><h2>History</h2><p class="sub">${S.scans.length.toLocaleString()} recent transactions · every check-in, check-out, transfer and count fix</p></div>
      <div class="row">${mg ? '<button class="btn light sm" data-act="exportHist">Export CSV</button>' : ""}</div></div>
    <div class="stk-bar"><div class="stk-q"><svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="M20 20l-4-4"/></svg><input id="histQ" placeholder="Search material, code, job or person" value="${esc(histQ)}" autocomplete="off"></div>
      <div class="stk-chips">${chip("all", "All")}${chip("in", "In")}${chip("out", "Out")}${chip("transfer", "Transfers")}${chip("fix", "Fixes")}</div></div>
    <div class="stk-card"><div class="stk-scroll">${histPick.size ? `<div class="pickbar card" style="display:flex;gap:10px;align-items:center;padding:10px 14px;margin:0 0 10px"><b>${histPick.size} selected</b><span class="meta" style="flex:1">Removing a scan reverses it: stock goes back to what it was before. Scans on a pack slip can't be removed here.</span><button class="btn light sm" data-act="histPickClear">Clear</button><button class="btn danger sm" data-act="histDelMany">Remove selected</button></div>` : ""}<table class="stk-t"><thead><tr>${mg ? pickHead(shown.some(canPick) && shown.filter(canPick).every(s => histPick.has(s.id)), "histPickAll") : ""}<th>When</th><th>Material</th><th>Type</th><th class="r">Change</th><th class="r">Balance</th><th>Job / note</th><th>Person</th><th></th></tr></thead><tbody>
    ${shown.map(s => { const k = kindOf(s); return `<tr style="cursor:default" data-id="${s.id}">${mg ? (canPick(s) ? pickBox(histPick.has(s.id), "histPick", `data-id="${s.id}"`) : "<td></td>") : ""}<td><div>${day(s.ts)}</div><div class="cd">${tm(s.ts)}</div></td>
      <td><div class="nm">${esc(s.name)}</div><div class="cd">${esc(s.code)}</div></td>
      <td><span class="sb h-${k}">${TL[k]}</span></td>
      <td class="r"><b class="q ${s.delta >= 0 ? "ok" : "out"}">${s.delta >= 0 ? "+" : ""}${s.delta.toLocaleString()}</b> <span class="u">${esc(s.unit || "")}</span></td>
      <td class="r">${s.after != null ? s.after.toLocaleString() : "—"}</td>
      <td>${s.job ? `<div>${esc(s.job)}</div>` : ""}${s.note || s.other ? `<div class="cd" style="max-width:260px;white-space:normal">${esc(s.note || (s.delta < 0 ? "to " : "from ") + s.other)}</div>` : s.job ? "" : '<span class="u">—</span>'}</td>
      <td>${esc(s.user || "")}</td>
      <td class="ta">${canUndo(s) ? `<button class="link" data-act="undo" data-id="${s.id}" style="opacity:1;width:auto;height:auto;padding:4px 8px;color:var(--outink);font:600 12.5px Inter,sans-serif">Remove</button>` : ""}</td></tr>`; }).join("")}
    </tbody></table>${rows.length ? "" : `<div class="empty"><b>${S.scans.length ? "No matches" : "No scans yet"}</b>${S.scans.length ? "Try fewer words or a different filter." : "Scans show up here as soon as someone checks material in or out."}</div>`}</div>
    <div class="stk-foot"><span>Showing ${shown.length.toLocaleString()} of ${rows.length.toLocaleString()}</span>${rows.length > shown.length ? `<button class="btn light sm" data-act="histAll">Show all ${rows.length.toLocaleString()}</button>` : ""}</div></div></div>`;
  $("#histQ").oninput = e => { histQ = e.target.value; histAll = false; const p = e.target.selectionStart; renderHistoryDesk(); const i = $("#histQ"); i.focus(); i.setSelectionRange(p, p); };
}

// ---------- COUNTS (list) ----------
function renderCountsDesk(v) {
  const mg = isManager(), all = S.counts, st = { review: "In review", open: "Counting", done: "Done" };
  const cnt = { all: all.length, review: 0, open: 0, done: 0 }; all.forEach(c => cnt[c.status] !== undefined && cnt[c.status]++);
  const rows = all.filter(c => cntFilter === "all" || c.status === cntFilter).sort((a, b) => ({ review: 0, open: 1, done: 2 }[a.status] - { review: 0, open: 1, done: 2 }[b.status]) || b.ts - a.ts);
  const chip = (k, l) => `<button class="sch c-${k} ${cntFilter === k ? "on" : ""}" data-act="cntChip" data-c="${k}">${l}<b>${cnt[k]}</b></button>`;
  v.innerHTML = `<div class="stk"><div class="dhead"><div><div class="eyebrow">${esc(curName())}</div><h2>Counts</h2><p class="sub">Count what's on the shelf. Expected numbers stay hidden from counters, and a manager approves the differences.</p></div>
      <div class="row">${mg ? '<button class="btn dark sm" data-act="newCount">+ New count</button>' : ""}</div></div>
    <div class="stk-bar"><div></div><div class="stk-chips">${chip("all", "All")}${chip("review", "In review")}${chip("open", "Counting")}${chip("done", "Done")}</div></div>
    <div class="stk-card"><div class="stk-scroll" style="max-height:none"><table class="stk-t"><thead><tr><th>Count</th><th>Status</th><th>Started by</th><th>Started</th></tr></thead><tbody>
    ${rows.map(c => `<tr data-act="openCount" data-id="${c.id}"><td><div class="nm">Count</div><div class="cd">${new Date(c.ts).toLocaleDateString([], { month: "short", day: "numeric", year: "numeric" })}</div></td>
      <td><span class="sb c-${c.status}">${st[c.status] || esc(c.status)}</span></td><td>${esc(c.by || "")}</td><td>${when(c.ts)}</td></tr>`).join("")}
    </tbody></table>${rows.length ? "" : `<div class="empty"><b>No counts yet</b>${mg ? "Start a count, pick the materials, then count what is on the shelf." : "A manager starts a count, then it shows up here."}</div>`}</div></div></div>`;
}
// Pack-slip scans are undone by rejecting or cancelling the slip, so they can't be picked.
const canPick = s => canUndo(s) && !s.reqId;
Object.assign(A, {
  histPick: ds => { histPick.has(ds.id) ? histPick.delete(ds.id) : histPick.add(ds.id); renderHistoryDesk(); },
  histPickAll: () => {
    const ids = [...document.querySelectorAll("#v-history td.pk[data-id]")].map(td => td.dataset.id);
    const all = ids.length && ids.every(i => histPick.has(i));
    ids.forEach(i => (all ? histPick.delete(i) : histPick.add(i))); renderHistoryDesk();
  },
  histPickClear: () => { histPick.clear(); renderHistoryDesk(); },
  histDelMany: () => {
    const list = S.scans.filter(s => histPick.has(s.id));
    if (!list.length) { histPick.clear(); return renderHistoryDesk(); }
    modal(`<h3>Remove ${list.length} scan${list.length === 1 ? "" : "s"}?</h3>
      <p class="meta">Each one is reversed, the same as Remove this scan: stock goes back and the entry leaves History. This can't be undone.</p>
      <div class="lines" style="max-height:220px;overflow:auto">${list.map(s => `<div>${label(s)} &middot; ${esc(s.name)} <span class="meta">&middot; ${when(s.ts)}</span></div>`).join("")}</div><div class="err"></div>
      <div class="row"><button type="button" class="btn light" data-act="mclose">Cancel</button><button class="btn danger">Remove ${list.length}</button></div>`,
      async () => {
        // Newest first, so each reversal sees the stock it expects. Keep going past failures and report them.
        const bad = [];
        for (const s of [...list].sort((a, b) => b.ts - a.ts)) {
          try { await rpc("undo_scan", { p_id: s.id }); histPick.delete(s.id); } catch (e) { bad.push(`${s.name}: ${friendly(e)}`); }
        }
        await loadAll(); refresh();
        if (bad.length) return mErr($("#modal form"), `${list.length - bad.length} removed. ${bad.length} couldn't be: ${bad.join(" | ")}`);
        histPick.clear(); closeModal(); toast(`Removed ${list.length} scan${list.length === 1 ? "" : "s"}.`);
      });
  },
  histAll: () => { histAll = true; renderHistoryDesk(); },
  cntChip: d => { cntFilter = d.c; renderCounts(); },
});
