import { store, initStore, destroyStore, onStore, can, isSuper, getScoreById } from './store.js';
import { callFunction, errorMessage } from '../api.js';
import { changeOwnPassword, signOutNow } from '../session.js';
import { esc, icon, initials, openModal, confirmDialog, toast, setBusy, downloadText } from '../ui.js';
import { buildCompleteReport, exportReportExcel, exportReportPdf } from '../reports.js';
import * as overview from './views/overview.js';
import * as teams from './views/teams.js';
import * as events from './views/events.js';
import * as judges from './views/judges.js';
import * as admins from './views/admins.js';
import * as assignments from './views/assignments.js';
import * as scores from './views/scores.js';
import * as leaderboard from './views/leaderboard.js';
import * as finalResults from './views/final-results.js';
import * as reports from './views/reports.js';
import * as operations from './views/operations.js';
import * as settings from './views/settings.js';
import * as profile from './views/profile.js';

const views = { overview, teams, events, judges, admins, assignments, scores, leaderboard, 'final-results': finalResults, reports, operations, settings, profile };
let current = 'overview'; let stop = null;
const nav = [
  ['overview', 'Overview', 'dashboard', () => true], ['teams', 'Teams', 'users', () => can('teams')], ['events', 'Events', 'flag', () => can('events')],
  ['judges', 'Judges', 'gavel', () => can('judges')], ['admins', 'Normal Admins', 'shield', () => isSuper()], ['assignments', 'Assignments', 'userCheck', () => can('events') || can('judges')],
  ['scores', 'Scores', 'clipboard', () => can('scores')], ['leaderboard', 'Leaderboard', 'trophy', () => can('leaderboard')], ['final-results', 'Final Results', 'medal', () => can('finalResults')],
  ['reports', 'Reports', 'chart', () => can('reports')], ['operations', 'Operations', 'archive', () => isSuper() || can('backups')], ['settings', 'Settings', 'settings', () => isSuper()], ['profile', 'Profile & Security', 'user', () => true],
];

function shell() {
  document.body.className = 'app-body';
  document.body.innerHTML = `<div class="app-shell"><aside class="sidebar" id="adminSidebar"><div class="sidebar-head"><a class="brand" href="/"><span class="brand-logo">${icon('spark')}</span><span class="brand-text"><span class="brand-name">LUMINA 2K26</span><span class="brand-sub">Admin Console</span></span></a><button class="icon-btn sidebar-close" data-action="close-menu">${icon('x')}</button></div><nav class="sidebar-scroll" id="adminNav"></nav><div class="sidebar-foot"><a href="/live">${icon('external')}Public leaderboard</a></div></aside><div class="scrim" id="adminScrim"></div><main class="app-main"><header class="topbar"><button class="icon-btn menu-btn" data-action="open-menu">${icon('menu')}</button><div class="topbar-title"><span class="topbar-eyebrow">${isSuper() ? 'Super Admin' : 'Admin'}</span><h1 id="viewTitle">Overview</h1></div><div class="topbar-actions"><button class="icon-btn" data-action="show-notifications" title="Notifications">${icon('bell')}</button><button class="user-chip" data-action="go-profile"><span class="avatar">${esc(initials(store.profile.fullName || store.profile.name))}</span><span class="user-meta"><span class="user-name">${esc(store.profile.fullName || store.profile.name || store.profile.loginId)}</span><span class="user-role">${esc(store.role)}</span></span></button><button class="icon-btn" data-action="logout" title="Sign out">${icon('logout')}</button></div></header><section class="view" id="adminView" tabindex="-1"></section></main></div>`;
  document.getElementById('adminScrim').onclick = closeMenu;
}
function closeMenu() { document.getElementById('adminSidebar')?.classList.remove('open'); document.getElementById('adminScrim')?.classList.remove('show'); }
function render() {
  if (!views[current] || !nav.find(n => n[0] === current)?.[3]()) current = 'overview';
  const navEl = document.getElementById('adminNav'); if (!navEl) return;
  navEl.innerHTML = nav.filter(([, , , allowed]) => allowed()).map(([id, label, ico]) => `<button class="nav-item ${id === current ? 'active' : ''}" data-nav="${id}">${icon(ico)}<span>${label}</span></button>`).join('');
  const title = nav.find(n => n[0] === current)?.[1] || 'Admin Console';
  document.getElementById('viewTitle').textContent = title;
  const renderer = views[current].render;
  let arg = can;
  if (current === 'admins' || current === 'settings') arg = isSuper();
  if (current === 'assignments') arg = can('events') || can('judges');
  if (current === 'scores') arg = can('scores');
  if (current === 'leaderboard') arg = can('leaderboard');
  if (current === 'final-results') arg = can('finalResults');
  if (current === 'reports') arg = can('reports');
  if (current === 'operations') {
    document.getElementById('adminView').innerHTML = renderer(store, isSuper(), can('backups'));
  } else {
    document.getElementById('adminView').innerHTML = renderer(store, arg);
  }
  document.getElementById('adminView').focus({ preventScroll: true });
}
function formModal(title, html, submit) {
  const m = openModal({ title, size: 'lg', body: `<form id="consoleForm" class="form-grid">${html}<p class="form-error" hidden></p></form>`, footer: '<button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-primary" data-save>Save</button>' });
  m.foot.querySelector('[data-close]').onclick = () => m.close();
  m.foot.querySelector('[data-save]').onclick = async () => { const f = m.body.querySelector('form'); const err = f.querySelector('.form-error'); err.hidden = true; const b = m.foot.querySelector('[data-save]'); setBusy(b, true); try { await submit(new FormData(f)); m.close(); toast('Saved successfully.', 'success'); } catch (e) { err.textContent = errorMessage(e); err.hidden = false; } finally { setBusy(b, false); } };
}
const input = (name, label, value = '', type = 'text', extra = '') => `<label>${esc(label)}<input class="input" name="${name}" type="${type}" value="${esc(value)}" ${extra}></label>`;
function permissions(existing = {}) { return ['teams','events','judges','scores','reports','leaderboard','finalResults','backups'].map(k => `<label class="checkbox-row"><input type="checkbox" name="perm_${k}" ${existing[k] ? 'checked' : ''}>${k}</label>`).join(''); }

async function act(action, id, target) {
  if (action === 'logout') { destroyStore(); await signOutNow(); window.location.assign('/admin'); return; }
  if (action === 'open-menu') { document.getElementById('adminSidebar').classList.add('open'); document.getElementById('adminScrim').classList.add('show'); return; }
  if (action === 'close-menu') return closeMenu();
  if (action === 'go-profile') { current = 'profile'; render(); return; }
  if (action === 'show-notifications') { const unread = store.notifications.filter(x => !(x.readBy || []).includes(store.uid)); openModal({ title: 'Notifications', body: unread.length ? unread.map(n => `<div class="pulse-item"><div class="pi-body"><strong>${esc(n.title || n.type)}</strong><div>${esc(n.message || '')}</div></div></div>`).join('') : '<p>No unread notifications.</p>', footer: unread.length ? '<button class="btn btn-primary" data-read>Mark all read</button>' : '' }).foot?.querySelector('[data-read]')?.addEventListener('click', async () => { await callFunction('markAllNotificationsRead'); toast('Notifications marked read.', 'success'); }); return; }
  if (action === 'create-team' || action === 'edit-team') { const x = store.teams.find(v => v.id === id) || {}; return formModal(x.id ? 'Edit team' : 'Add team', `${input('name','Team name',x.name,'text','required')} ${input('color','Colour (#RRGGBB)',x.color || '')}<label class="span-2">Description<textarea class="textarea" name="description">${esc(x.description || '')}</textarea></label>`, f => callFunction(x.id ? 'updateTeam':'createTeam', { ...(x.id ? {teamId:x.id}:{}), name:f.get('name'), color:f.get('color') || null, description:f.get('description') })); }
  if (action === 'delete-team' || action === 'delete-event' || action === 'delete-judge' || action === 'delete-admin' || action === 'purge-recycle') { const fn = {'delete-team':'deleteTeam','delete-event':'deleteEvent','delete-judge':'deleteJudge','delete-admin':'deleteAdmin','purge-recycle':'permanentDeleteRecycleItem'}[action]; const key = action === 'delete-team' ? 'teamId' : action === 'delete-event' ? 'eventId' : action === 'delete-judge' || action === 'delete-admin' ? 'uid' : 'id'; if (await confirmDialog({title:'Confirm deletion',message:'This action moves the record to recovery or permanently removes it. Continue?'})) { await callFunction(fn, {[key]:id}); toast('Completed.', 'success'); } return; }
  if (action === 'create-event' || action === 'edit-event') { const x = store.events.find(v => v.id === id) || {}; return formModal(x.id ? 'Edit event':'Add event', `${input('name','Event name',x.name,'text','required')}<label class="span-2">Description<textarea class="textarea" name="description">${esc(x.description || '')}</textarea></label>`, f => callFunction(x.id ? 'updateEvent':'createEvent',{...(x.id?{eventId:x.id}:{}),name:f.get('name'),description:f.get('description')})); }
  if (action === 'create-judge' || action === 'edit-judge') { const x = store.judges.find(v => v.uid === id) || {}; return formModal(x.uid?'Edit judge':'Add judge', `${x.uid?'':input('judgeId','Judge ID','','text','required')} ${input('name','Full name',x.name,'text','required')} ${input('contactEmail','Contact e-mail',x.contactEmail || '','email')} ${x.uid?`<label class="checkbox-row"><input type="checkbox" name="active" ${x.active !== false ? 'checked' : ''}>Active</label>`:'<p class="form-note span-2">A one-time six-digit access code is shown after creation. It is never stored in Firestore.</p>'}`, async f => { const result = await callFunction(x.uid?'updateJudge':'createJudge',{...(x.uid?{uid:x.uid}:{}),judgeId:f.get('judgeId'),name:f.get('name'),contactEmail:f.get('contactEmail'),...(x.uid?{active:f.get('active')==='on'}:{})}); if(result.accessCode) toast(`One-time Judge access code: ${result.accessCode}`, 'success', 12000); })); }
  if (action === 'reset-judge') { const result = await callFunction('resetJudgeAccessCode',{uid:id}); toast(`New one-time Judge access code: ${result.accessCode}`, 'success', 12000); return; }
  if (action === 'reset-admin') return formModal('Reset password', input('password','New password','','password','required minlength="8"'), f => callFunction('resetAdminPassword',{uid:id,password:f.get('password')}));
  if (action === 'create-admin' || action === 'edit-admin') { const x = store.admins.find(v => v.uid === id) || {}; return formModal(x.uid?'Edit Normal Admin':'Add Normal Admin', `${x.uid?'':input('adminId','Admin ID','','text','required')} ${input('fullName','Full name',x.fullName || x.name || '','text','required')} ${input('recoveryEmail','Recovery e-mail',x.recoveryEmail || '','email')} ${x.uid?'':input('password','Initial password','','password','required minlength="8"')}<div class="span-2 perm-grid">${permissions(x.permissions)}</div>`, f => { const p={}; ['teams','events','judges','scores','reports','leaderboard','finalResults','backups'].forEach(k=>p[k]=f.get(`perm_${k}`)==='on'); return callFunction(x.uid?'updateAdmin':'createAdmin',{...(x.uid?{uid:x.uid}:{}),adminId:f.get('adminId'),fullName:f.get('fullName'),recoveryEmail:f.get('recoveryEmail'),password:f.get('password'),permissions:p}); }); }
  if (action === 'assign-judge') { const select = document.querySelector(`[data-assignment="${CSS.escape(id)}"]`); await callFunction('assignJudge',{eventId:id,judgeId:select.value || null}); toast('Judge assignment saved.','success'); return; }
  if (action === 'edit-score') { const s=getScoreById(id); if(!s)return; return formModal('Edit score', `${input('marks','Marks',s.marks,'number','required min="0" max="50" step="0.01"')}<label class="span-2">Reason<textarea class="textarea" name="reason"></textarea></label>`, async f => { const result=await callFunction('editScore',{scoreId:id,marks:Number(f.get('marks')),reason:f.get('reason'),expectedVersion:s.version||1}); if(result.conflict){ if(await confirmDialog({title:'Score changed elsewhere',message:`Latest score is ${result.latest.marks}. Overwrite it?`,tone:'warn'})) await callFunction('editScore',{scoreId:id,marks:Number(f.get('marks')),reason:f.get('reason'),expectedVersion:result.latest.version,confirmOverwrite:true}); else throw new Error('Conflict cancelled'); } }); }
  if (action === 'toggle-leaderboard') { await callFunction('setLeaderboardVisibility',{visible:store.settings.leaderboardVisible === false}); toast('Leaderboard visibility updated.','success'); return; }
  if (action === 'release-results') { if(await confirmDialog({title:'Release final results',message:'This creates a new official results version.',tone:'warn'})){ await callFunction('releaseFinalResults'); toast('Final results released.','success');} return; }
  if (action === 'toggle-lock') { await callFunction('setFinalResultsLock',{locked:!store.finalResults?.locked}); toast(store.finalResults?.locked?'Results unlocked.':'Results locked.','success'); return; }
  if (action === 'export-excel' || action === 'export-pdf') { const model=buildCompleteReport({teams:store.teams,events:store.events,scores:store.scores,finalResults:store.finalResults,competitionName:store.settings.competitionName}); await (action === 'export-excel'?exportReportExcel(model):exportReportPdf(model)); return; }
  if (action === 'backup-now') { await callFunction('runBackupNow'); toast('Backup started and recorded.','success'); return; }
  if (action === 'download-backup') { const out=await callFunction('getBackupDownload',{backupId:id}); if(out.content) downloadText(out.fileName,out.content); else if(out.url) window.open(out.url,'_blank','noopener'); return; }
  if (action === 'restore-recycle') { if(await confirmDialog({title:'Restore item',message:'Restore this record from the Recycle Bin?',tone:'warn'})){await callFunction('restoreRecycleItem',{id});toast('Item restored.','success');} return; }
  if (action === 'change-password') return formModal('Change password', `${input('current','Current password','','password')} ${input('next','New password','','password','required minlength="8"')}`, f => changeOwnPassword(f.get('current'),f.get('next')));
}

export function adminDashboard(session) {
  initStore(session); shell(); render();
  if (stop) stop(); stop=onStore(() => render());
  document.addEventListener('click', async e => { const n=e.target.closest('[data-nav],[data-action]'); if(!n)return; try { if(n.dataset.nav){current=n.dataset.nav;closeMenu();render();} else await act(n.dataset.action,n.dataset.id,n); } catch(err){ toast(errorMessage(err),'error'); } });
  document.addEventListener('submit', async e => { if(e.target.id !== 'settingsForm') return; e.preventDefault(); try { const f=new FormData(e.target); await callFunction('updateSettings',{competitionName:f.get('competitionName'),allowDecimals:f.get('allowDecimals')==='on',backupEnabled:f.get('backupEnabled')==='on',leaderboardVisible:f.get('leaderboardVisible')==='on'}); toast('Settings saved.','success'); } catch(err){toast(errorMessage(err),'error');} });
}
