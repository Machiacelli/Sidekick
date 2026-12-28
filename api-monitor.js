'use strict';
const $ = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
function render(data) {
  const used = Number(data.used) || 0;
  $('usage').textContent = `${used} / ${data.limit}`;
  $('usage-bar').style.width = `${Math.min(100, used / data.limit * 100)}%`;
  $('usage-bar').style.background = used >= 80 ? 'var(--red)' : used >= 65 ? 'var(--amber)' : 'var(--green)';
  $('capacity').textContent = `${data.available} requests currently available` + (data.nextCapacityAt ? ` · next slot ${new Date(data.nextCapacityAt).toLocaleTimeString()}` : '');
  $('queue-depth').textContent = `Queue: ${data.queued || 0} · Active: ${data.active || 0}/${data.maxConcurrency || 8} · Cache: ${data.cacheEntries || 0} · In-flight: ${data.inFlight || 0}`;
  $('dispatched').textContent = data.totals?.dispatched ?? 0;
  $('cache-hits').textContent = data.totals?.cacheHits ?? 0;
  $('cache-rate').textContent = `Cache hit rate: ${((data.cacheHitRate || 0) * 100).toFixed(1)}%`;
  $('dedup-hits').textContent = data.totals?.dedupHits ?? 0;
  $('retries').textContent = data.totals?.retries ?? 0;
  $('errors').textContent = data.totals?.errors ?? 0;
  const modules = Object.entries(data.byModule || {}).sort((a,b) => b[1]-a[1]);
  $('modules').innerHTML = modules.length ? modules.map(([name,count]) => `<div class="module"><span>${esc(name)}</span><b>${count}</b></div>`).join('') : '<p class="muted">No Torn API requests in the rolling window.</p>';
  const queued = data.queuedRequests || [];
  $('queued').innerHTML = queued.length ? queued.map(r => `<tr><td>${Math.max(0, Math.round((Date.now() - r.queuedAt) / 1000))}s</td><td>${esc(r.module)}</td><td class="endpoint">${esc(r.endpoint)}</td><td><span class="pill ${String(r.priority).toLowerCase()==='high' || String(r.priority).toLowerCase()==='critical'?'high':''}">${esc(r.priority)}</span></td><td>${esc(r.trigger)}${r.reason ? `<br><span class="muted">${esc(r.reason)}</span>` : ''}</td></tr>`).join('') : '<tr><td colspan="5" class="muted">No queued requests.</td></tr>';
  const rows = data.records || [];
  $('requests').innerHTML = rows.length ? rows.map(r => {
    const priority = String(r.priority || 'normal').toLowerCase();
    const status = typeof r.status === 'number' && r.status >= 400 ? 'error' : 'ok';
    return `<tr><td>${new Date(r.timestamp).toLocaleTimeString()}</td><td>${esc(r.module)}</td><td class="endpoint">${esc(r.endpoint)}</td><td><span class="pill ${priority==='high'?'high':''}">${esc(priority)}</span></td><td>${esc(r.trigger)}${r.reason ? `<br><span class="muted">${esc(r.reason)}</span>` : ''}</td><td>${Number.isFinite(r.durationMs) ? `${r.durationMs} ms` : '—'}</td><td><span class="pill ${status==='error'?'error':''}">${esc(r.status)}</span></td></tr>`;
  }).join('') : '<tr><td colspan="7" class="muted">No requests recorded yet.</td></tr>';
  $('updated').textContent = `Updated ${new Date().toLocaleTimeString()}`;
}
async function refresh() {
  try { const result = await chrome.runtime.sendMessage({action:'getTornApiMonitor'}); if (result?.success) render(result.data); }
  catch (error) { $('updated').textContent = `Monitor connection error: ${error.message}`; }
}
refresh(); setInterval(refresh, 2000);
