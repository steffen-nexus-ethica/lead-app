/* Nexus Ethica Lead Generator – Handy-App (PWA)
 * Spricht ausschließlich mit der Datenschnittstelle MobileApi.gs (doPost) im Apps-Script-Projekt.
 * Im Browser gespeichert werden nur der Sitzungs-Token und eine Kopie der Lead-Liste für einen schnellen Start;
 * beides wird beim Abmelden und bei abgelaufener Sitzung gelöscht.
 */
(function () {
  'use strict';

  var CFG = window.NE_CONFIG || {};
  var TOKEN_KEY = 'ne_m_token';
  var LEADS_KEY = 'ne_m_leads';
  var MINE_KEY = 'ne_m_tasks_mine';
  var VIEW_KEY = 'ne_m_leads_view';
  var PUSH_KEY = 'ne_m_push'; // H13: FCM-Kennung dieses Geräts (nur zum Abmelden beim Logout)

  var S = {
    token: '', me: null, stages: [], users: [], leads: [], tasks: null, notifs: null,
    filter: 'all', query: '', tab: 'leads', pendingEmail: '', pendingPw: '', currentLead: null,
    tasksMine: true, tasksView: 'open'
  };

  // ------------------------------------------------------------------ Hilfen
  function $(id) { return document.getElementById(id); }
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function store(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) { /* privat */ } }
  function load(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function toast(msg) {
    var t = $('toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toast._t); toast._t = setTimeout(function () { t.classList.remove('show'); }, 2600);
  }
  function initials(first, last) {
    var a = String(first || '').trim().charAt(0), b = String(last || '').trim().charAt(0);
    return (a + b).toUpperCase() || '?';
  }
  function fullName(l) { return (String(l.FirstName || '') + ' ' + String(l.LastName || '')).trim() || '(ohne Name)'; }
  function stageLabel(key) {
    var s = S.stages.filter(function (x) { return x.key === key; })[0];
    return s ? s.label : (key || '');
  }
  function stagePill(key) {
    var cls = key === 'closed_won' ? ' won' : (key === 'closed_lost' ? ' lost' : '');
    return '<span class="pill' + cls + '">' + esc(stageLabel(key)) + '</span>';
  }
  function statusBadge(st) {
    st = st || 'hot';
    var label = st === 'warm' ? 'Warm' : (st === 'cold' ? 'Cold' : 'Hot');
    return '<span class="status-badge status-badge-' + st + '">' + label + '</span>';
  }
  function fmtDate(v) {
    if (!v) return '';
    var d = new Date(v);
    if (isNaN(d.getTime())) return String(v);
    return d.toLocaleDateString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric' });
  }
  function fmtDateTime(v) {
    var d = new Date(v);
    if (isNaN(d.getTime())) return '';
    var today = new Date(); var y = new Date(Date.now() - 864e5);
    var time = d.toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });
    if (d.toDateString() === today.toDateString()) return 'Heute, ' + time;
    if (d.toDateString() === y.toDateString()) return 'Gestern, ' + time;
    return fmtDate(v) + ', ' + time;
  }
  function norm(s) { return String(s == null ? '' : s).toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, ''); }
  function safeUrl(u) {
    u = String(u || '').trim();
    if (!u) return '';
    if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
    return /^https?:\/\/[^\s"'<>]+$/i.test(u) ? u : '';
  }
  // Ort in der Karten-App des Handys öffnen: iPhone/iPad -> Apple Karten, sonst Google Maps.
  var IS_IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  function placeLabel(p) { return [p.city, p.country].filter(Boolean).join(', '); }
  function mapsUrl(p) {
    var q = encodeURIComponent(placeLabel(p) || (p.lat + ',' + p.lon));
    return IS_IOS ? 'https://maps.apple.com/?q=' + q + '&ll=' + p.lat + ',' + p.lon
      : 'https://www.google.com/maps/search/?api=1&query=' + q;
  }
  function placeLinkHtml(p) {
    return '<a class="maplink" href="' + esc(mapsUrl(p)) + '" target="_blank" rel="noopener">📍 ' + esc(placeLabel(p)) + '</a>' +
      (p.cert === 'wahrscheinlich' ? ' <span class="small muted">(wahrscheinlich)</span>' : '') +
      (p.status === 'ki_unbestaetigt' ? ' <span class="small muted">(KI, unbestätigt)</span>' : '');
  }

  // ------------------------------------------------------------------ Schnittstelle
  function call(action, args, extra) {
    if (!CFG.API_URL || CFG.API_URL.indexOf('http') !== 0) {
      return Promise.reject(new Error('Die App ist noch nicht mit dem Lead Generator verbunden (API_URL in config.js fehlt).'));
    }
    var body = { action: action, token: S.token, args: args || [] };
    if (extra) Object.keys(extra).forEach(function (k) { body[k] = extra[k]; });
    // Bewusst ohne Content-Type-Header (text/plain), damit der Browser keine Vorab-Anfrage schickt.
    return fetch(CFG.API_URL, { method: 'POST', body: JSON.stringify(body), redirect: 'follow' })
      .then(function (r) {
        if (!r.ok) throw new Error('Server nicht erreichbar (' + r.status + ').');
        return r.json();
      }, function () { throw new Error('Keine Verbindung. Bitte Internet prüfen.'); })
      .then(function (res) {
        if (res && res.ok) return res.data;
        var err = new Error((res && res.error) || 'Unbekannter Fehler.');
        if (res && res.auth) { err.auth = true; onAuthLost(err.message); }
        throw err;
      });
  }

  function onAuthLost(msg) {
    closeAllSheets();
    S.token = ''; store(TOKEN_KEY, null); store(LEADS_KEY, null);
    showLogin(msg);
  }

  // ------------------------------------------------------------------ Anmeldung
  function showLogin(msg) {
    closeAllSheets();
    $('appView').classList.add('hidden');
    $('loginView').classList.remove('hidden');
    $('loginStep1').classList.remove('hidden');
    $('loginStep2').classList.add('hidden');
    $('lgBtn').disabled = false;
    var e = $('loginErr');
    if (msg) { e.textContent = msg; e.classList.remove('hidden'); } else e.classList.add('hidden');
  }

  function doLogin(code) {
    var isCode = typeof code === 'string';
    var btn = isCode ? $('codeBtn') : $('lgBtn');
    var errBox = isCode ? $('codeErr') : $('loginErr');
    btn.disabled = true; errBox.classList.add('hidden');
    call('login', [], { email: S.pendingEmail, password: S.pendingPw, code: code || '' })
      .then(function (res) {
        btn.disabled = false;
        if (res && res.token) {
          S.token = res.token; store(TOKEN_KEY, res.token);
          S.pendingPw = ''; $('lgPw').value = ''; $('lgCode').value = '';
          startApp();
          return;
        }
        $('loginStep1').classList.add('hidden');
        $('loginStep2').classList.remove('hidden');
        if (res && res.setup) {
          $('setupBox').classList.remove('hidden');
          $('setupSecret').textContent = res.setup.secret;
          $('setupLink').setAttribute('href', res.setup.uri);
        } else {
          $('setupBox').classList.add('hidden');
        }
        setTimeout(function () { $('lgCode').focus(); }, 200);
      })
      .catch(function (e) {
        btn.disabled = false;
        errBox.textContent = e.message; errBox.classList.remove('hidden');
        if (isCode) { $('lgCode').value = ''; $('lgCode').focus(); }
      });
  }

  $('loginForm').addEventListener('submit', function (ev) {
    ev.preventDefault();
    S.pendingEmail = $('lgEmail').value.trim();
    S.pendingPw = $('lgPw').value;
    doLogin();
  });
  $('codeForm').addEventListener('submit', function (ev) {
    ev.preventDefault();
    doLogin($('lgCode').value.replace(/\D/g, ''));
  });
  $('lgCode').addEventListener('input', function () {
    var v = this.value.replace(/\D/g, '').slice(0, 6);
    this.value = v;
    if (v.length === 6) doLogin(v);
  });
  $('codeBack').addEventListener('click', function () { showLogin(); });

  // ------------------------------------------------------------------ Start
  function startApp() {
    $('loginView').classList.add('hidden');
    $('appView').classList.remove('hidden');
    switchTab('home'); // Startbildschirm bei jedem neuen Öffnen; aus dem Hintergrund bleibt die App, wo sie war
    var cached = load(LEADS_KEY);
    if (cached) { try { S.leads = JSON.parse(cached) || []; renderLeads(); } catch (e) { /* egal */ } }
    call('bootstrap').then(function (b) {
      S.me = b.currentUser; S.stages = b.stages || []; S.users = b.users || [];
      renderMe(); setBadge(b.unread);
      fillSelects();
      loadTasks().catch(function () { /* Zahlen auf dem Startbildschirm, still */ });
      pushOnStart(); // H13: Mitteilung von Nexi öffnen (falls angetippt) und Geräte-Kennung auffrischen
      return loadLeads();
    }).catch(function (e) { if (!e.auth) toast(e.message); });
  }

  function renderMe() {
    var me = S.me || {};
    var parts = String(me.name || '').split(' ');
    var av = $('avatarBtn');
    // Immer Initialen (Vor- und Nachname), kein Profilfoto – z. B. „SB“ (02.12.2026)
    av.textContent = initials(parts[0], parts.length > 1 ? parts[parts.length - 1] : '');
    av.style.backgroundImage = '';
    $('menuName').textContent = me.name || '';
    $('menuEmail').textContent = me.email || '';
    $('openDesktop').classList.toggle('hidden', !CFG.DESKTOP_URL);
  }

  function setBadge(n) {
    var b = $('notifBadge');
    n = Number(n) || 0;
    b.textContent = n > 99 ? '99+' : String(n);
    b.classList.toggle('hidden', !n);
    S.unread = n; renderHome();
  }

  // ------------------------------------------------------------------ Leads
  function loadLeads() {
    return call('leads').then(function (leads) {
      S.leads = leads || [];
      store(LEADS_KEY, JSON.stringify(S.leads));
      renderLeads();
    });
  }

  function filteredLeads() {
    var q = norm(S.query).trim();
    var myName = S.me ? norm(S.me.name) : '';
    return S.leads.filter(function (l) {
      if (S.filter === 'mine' && norm(l.Owner) !== myName) return false;
      if ((S.filter === 'hot' || S.filter === 'warm' || S.filter === 'cold') && (l.InteractionStatus || 'hot') !== S.filter) return false;
      if (S.filter === 'community' && !l.IsCommunity) return false;
      if (!q) return true;
      var hay = norm([l.FirstName, l.LastName, l.Company, l.Position, l.Email, l.HomeCity].join(' '));
      return q.split(/\s+/).every(function (w) { return hay.indexOf(w) !== -1; });
    }).sort(function (a, b) {
      return String(b.UpdatedAt || b.CreatedAt || '').localeCompare(String(a.UpdatedAt || a.CreatedAt || ''));
    });
  }

  // ------------------------------------------------------------------ Startbildschirm (seit 01.12.2026)
  // Vier Kacheln (Leads, Karte, Aufgaben, Mitteilungen) mit Zahlen und Knopf „Nexi fragen“.
  function renderHome() {
    if (!$('homeGreet')) return;
    var h = new Date().getHours();
    var first = S.me && S.me.name ? String(S.me.name).split(' ')[0] : '';
    // Gruß nach der Uhrzeit des Handys; wird bei jedem Öffnen bzw. Zurückkehren in die App neu gesetzt.
    var greet = h < 11 ? 'Guten Morgen' : (h < 18 ? 'Guten Tag' : 'Guten Abend');
    $('homeGreet').innerHTML = first ? esc(greet) + ',<br>' + esc(first) : esc(greet);
    try { $('homeDate').textContent = new Date().toLocaleDateString('de-DE', { weekday: 'long', day: 'numeric', month: 'long' }); } catch (e) { /* egal */ }
    var leads = S.leads || [];
    $('homeLeads').textContent = leads.length ? String(leads.length) : '–';
    var since = Date.now() - 14 * 864e5;
    var fresh = leads.filter(function (l) { var d = new Date(l.CreatedAt).getTime(); return !isNaN(d) && d >= since; }).length;
    $('homeLeadsSub').textContent = leads.length ? (fresh ? fresh + ' neu in 14 Tagen' : 'gesamt') : ' ';
    if (S.tasks) {
      var me = S.me ? norm(S.me.name) : '';
      var today = new Date(); today.setHours(0, 0, 0, 0);
      var open = S.tasks.filter(function (t) { return t.Status !== 'Done' && norm(t.AssignedTo) === me; });
      var over = open.filter(function (t) { if (!t.Deadline) return false; var d = new Date(t.Deadline); d.setHours(0, 0, 0, 0); return d < today; }).length;
      $('homeTasks').textContent = String(open.length);
      $('homeTasksSub').textContent = open.length ? 'offen für dich' + (over ? ' · ' + over + ' überfällig' : '') : 'nichts offen 🎉';
      $('homeTasksSub').classList.toggle('ht-warn', !!over);
    }
    var n = Number(S.unread) || 0;
    $('homeNotifs').textContent = String(n);
    $('homeNotifsSub').textContent = n ? 'ungelesen' : 'alles gelesen';
  }
  Array.prototype.forEach.call(document.querySelectorAll('.home-tile'), function (t) {
    function go() { switchTab(t.getAttribute('data-go')); }
    t.addEventListener('click', function (ev) { if (!ev.target.closest('button')) go(); });
    t.addEventListener('keydown', function (ev) { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); go(); } });
  });
  // „In meiner Nähe“: zur Karte und dort den Standort-Knopf auslösen, sobald die Kartendaten da sind.
  $('homeNear').addEventListener('click', function () {
    switchTab('map');
    var tries = 0;
    (function wait() {
      if (S.tab !== 'map') return;
      if (M.data) { if (!(M.origin && M.origin.me)) $('nearMeBtn').click(); return; }
      if (++tries < 40) setTimeout(wait, 250);
    })();
  });

  function leadRowHtml2(l, withStage) {
    var sub = [l.Position, l.Company].filter(Boolean).join(' · ');
    return '<button class="lead-row" data-lead="' + esc(l.ID) + '">' +
      '<div class="initials">' + esc(initials(l.FirstName, l.LastName)) + '</div>' +
      '<div class="lead-main"><div class="lead-name">' + esc(fullName(l)) + (l.IsVermittler ? ' 🤝' : '') + (l.HasHiddenFact ? ' 💡' : '') + '</div>' +
      (sub ? '<div class="lead-sub">' + esc(sub) + '</div>' : '') +
      '<div class="lead-meta">' + statusBadge(l.InteractionStatus) + (withStage ? stagePill(l.Stage) : '') +
      (l.Owner ? '<span class="small muted">' + esc(l.Owner) + '</span>' : '') + '</div></div>' +
      '<span class="chev">›</span></button>';
  }

  function renderLeads() {
    renderHome();
    var list = filteredLeads();
    var stagesMode = S.leadsView === 'stages';
    $('leadList').classList.toggle('hidden', stagesMode);
    $('stageView').classList.toggle('hidden', !stagesMode);
    $('leadCount').textContent = list.length === 1 ? '1 Lead' : list.length + ' Leads';
    if (stagesMode) { renderStages(list); return; }
    if (!list.length) {
      $('leadList').innerHTML = '<div class="empty">' + (S.leads.length ? 'Keine Leads gefunden.' : 'Noch keine Leads.') + '</div>';
      return;
    }
    var html = list.slice(0, 300).map(function (l) { return leadRowHtml2(l, true); }).join('');
    if (list.length > 300) html += '<div class="empty small">Die ersten 300 Treffer. Bitte Suche verfeinern.</div>';
    $('leadList').innerHTML = html;
  }

  // ------------------------------------------------------------------ Leads nach Stages (02.12.2026)
  // Eine Stufe pro Seite; seitlich wischen (Scroll-Snap) oder oben auf eine Stufe tippen. Nur Ansicht,
  // die Stufe eines Leads wird weiterhin in der Karteikarte geändert. Suche und Filter gelten auch hier.
  var STG = { idx: 0, keys: [], timer: null };
  function stageList() {
    if (S.stages && S.stages.length) return S.stages.slice();
    return [{ key: 'lead_identified', label: 'Lead identifiziert' }, { key: 'contacted', label: 'Kontaktiert' }, { key: 'qualified', label: 'Qualifiziert' },
      { key: 'proposal_negotiation', label: 'Angebot/Verhandlung' }, { key: 'closed_won', label: 'Gewonnen' }, { key: 'closed_lost', label: 'Verloren' }];
  }
  function renderStages(list) {
    var stages = stageList();
    // „Verloren“ immer ans Ende
    stages.sort(function (a, b) { return (a.key === 'closed_lost' ? 1 : 0) - (b.key === 'closed_lost' ? 1 : 0); });
    var byKey = {};
    stages.forEach(function (st) { byKey[st.key] = []; });
    list.forEach(function (l) {
      var k = byKey[l.Stage] ? l.Stage : stages[0].key; // unbekannte oder leere Stufe -> erste Stufe
      byKey[k].push(l);
    });
    STG.keys = stages.map(function (st) { return st.key; });
    STG.groups = stages.map(function (st) { return { key: st.key, label: st.label, leads: byKey[st.key] }; });
    if (STG.idx >= stages.length) STG.idx = 0;
    $('stageTabs').innerHTML = STG.groups.map(function (g, i) {
      return '<button type="button" role="tab" class="stage-tab" data-stage-i="' + i + '">' + esc(g.label) + '<span class="n">' + g.leads.length + '</span></button>';
    }).join('');
    $('stageDots').innerHTML = STG.groups.map(function () { return '<span></span>'; }).join('');
    $('stagePager').innerHTML = STG.groups.map(function (g) {
      var rows = g.leads.slice(0, 200).map(function (l) { return leadRowHtml2(l, false); }).join('');
      if (g.leads.length > 200) rows += '<div class="empty small">Die ersten 200 Leads dieser Stufe. Bitte Suche verfeinern.</div>';
      return '<div class="stage-page"><div class="list">' + (rows || '<div class="empty">Keine Leads in dieser Stufe.</div>') + '</div></div>';
    }).join('');
    var pager = $('stagePager');
    pager.scrollLeft = STG.idx * pager.clientWidth;
    stageMark(STG.idx, false);
  }
  function stageMark(i, scrollTab) {
    STG.idx = i;
    var g = STG.groups && STG.groups[i]; if (!g) return;
    $('stageTitle').innerHTML = esc(g.label) + '<small>' + (g.leads.length === 1 ? '1 Lead' : g.leads.length + ' Leads') + '</small>';
    Array.prototype.forEach.call($('stageTabs').children, function (t, j) { t.classList.toggle('active', j === i); t.setAttribute('aria-selected', j === i ? 'true' : 'false'); });
    Array.prototype.forEach.call($('stageDots').children, function (d, j) { d.classList.toggle('on', j === i); });
    var tab = $('stageTabs').children[i];
    if (tab && scrollTab !== false) {
      var bar = $('stageTabs');
      bar.scrollTo({ left: tab.offsetLeft - (bar.clientWidth - tab.offsetWidth) / 2, behavior: 'smooth' });
    }
    // Seitenhöhe an die aktuelle Stufe anpassen, damit kurze Stufen keine leere Fläche haben
    var page = $('stagePager').children[i];
    if (page) $('stagePager').style.height = page.offsetHeight ? page.offsetHeight + 'px' : '';
  }
  $('stagePager').addEventListener('scroll', function () {
    var pager = this;
    clearTimeout(STG.timer);
    STG.timer = setTimeout(function () {
      var w = pager.clientWidth || 1;
      var i = Math.max(0, Math.min(STG.keys.length - 1, Math.round(pager.scrollLeft / w)));
      if (i !== STG.idx) { stageMark(i, true); if (window.scrollY > 0) window.scrollTo({ top: 0, behavior: 'smooth' }); }
    }, 80);
  }, { passive: true });
  $('stageTabs').addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-stage-i]'); if (!b) return;
    var i = Number(b.getAttribute('data-stage-i'));
    stageMark(i, true);
    var pager = $('stagePager');
    pager.scrollTo({ left: i * pager.clientWidth, behavior: 'smooth' });
  });
  window.addEventListener('resize', function () {
    if (S.leadsView !== 'stages' || !STG.groups) return;
    var pager = $('stagePager'); pager.scrollLeft = STG.idx * pager.clientWidth; stageMark(STG.idx, false);
  });
  function setLeadsView(v) {
    S.leadsView = v === 'stages' ? 'stages' : 'list';
    store(VIEW_KEY, S.leadsView);
    Array.prototype.forEach.call($('leadViewSeg').querySelectorAll('.seg-btn'), function (x) { x.classList.toggle('active', x.getAttribute('data-view') === S.leadsView); });
    renderLeads();
  }
  $('leadViewSeg').addEventListener('click', function (ev) {
    var b = ev.target.closest('.seg-btn'); if (!b) return;
    setLeadsView(b.getAttribute('data-view'));
  });

  $('leadSearch').addEventListener('input', function () { S.query = this.value; renderLeads(); });
  $('leadChips').addEventListener('click', function (ev) {
    var b = ev.target.closest('.chip'); if (!b) return;
    S.filter = b.getAttribute('data-f');
    Array.prototype.forEach.call(this.querySelectorAll('.chip'), function (c) { c.classList.toggle('active', c === b); });
    renderLeads();
  });
  document.addEventListener('click', function (ev) {
    var row = ev.target.closest('[data-lead]');
    if (row) { ev.preventDefault(); openLead(row.getAttribute('data-lead')); }
  });

  // ------------------------------------------------------------------ Lead-Karteikarte
  function openLead(id) {
    var preview = S.leads.filter(function (l) { return l.ID === id; })[0];
    S.currentLead = null; hfEdit = null;
    $('leadDetail').innerHTML = preview ? heroHtml(preview) + '<div class="spinner"></div>' : '<div class="spinner"></div>';
    openSheet('leadSheet');
    call('lead', [id]).then(function (l) {
      S.currentLead = l;
      renderLead();
    }).catch(function (e) {
      if (e.auth) return;
      $('leadDetail').innerHTML = (preview ? heroHtml(preview) : '') + '<div class="err">' + esc(e.message) + '</div>';
    });
  }

  function heroHtml(l) {
    var sub = [l.Position, l.Company].filter(Boolean).join(' · ');
    return '<div class="hero"><div class="initials">' + esc(initials(l.FirstName, l.LastName)) + '</div>' +
      '<h2>' + esc(fullName(l)) + '</h2>' + (sub ? '<div class="lead-sub">' + esc(sub) + '</div>' : '') +
      '<div class="lead-meta">' + statusBadge(l.InteractionStatus) + (l.IsCommunity ? '<span class="pill">Community</span>' : '') +
      (l.IsVermittler ? '<span class="pill">🤝 Vermittler</span>' : '') + '</div></div>';
  }

  function renderLead() {
    var l = S.currentLead; if (!l) return;
    var phone = String(l.Phone || '').replace(/[^\d+]/g, '');
    var li = safeUrl(l.LinkedIn);
    var h = heroHtml(l);
    h += '<div class="actions">' +
      '<a class="action' + (phone ? '' : ' disabled') + '" href="' + (phone ? 'tel:' + esc(phone) : '#') + '"><span>📞</span>Anrufen</a>' +
      '<a class="action' + (l.Email ? '' : ' disabled') + '" href="' + (l.Email ? 'mailto:' + esc(l.Email) : '#') + '"><span>✉️</span>E-Mail</a>' +
      '<a class="action' + (li ? '' : ' disabled') + '" href="' + (li ? esc(li) : '#') + '" target="_blank" rel="noopener"><span>in</span>LinkedIn</a></div>';

    h += '<div class="card section"><h3>Pipeline-Stufe</h3><select class="stage" id="ldStage">' +
      S.stages.map(function (s) { return '<option value="' + esc(s.key) + '"' + (s.key === l.Stage ? ' selected' : '') + '>' + esc(s.label) + '</option>'; }).join('') +
      '</select></div>';

    h += '<div class="card section hf" id="ldHf"></div>';

    h += '<div class="card section"><h3>Notiz hinzufügen</h3>' +
      '<textarea class="note" id="ldNote" placeholder="Was ist passiert? z. B. Telefonat, Treffen, nächster Schritt …"></textarea>' +
      '<div class="row-end"><button class="btn" id="ldNoteBtn">Speichern</button></div></div>';

    var kv = [];
    if (l.Email) kv.push(['E-Mail', '<a href="mailto:' + esc(l.Email) + '">' + esc(l.Email) + '</a>']);
    if (l.Phone) kv.push(['Telefon', '<a href="tel:' + esc(phone) + '">' + esc(l.Phone) + '</a>']);
    if (l.hq) kv.push(['Firmensitz', placeLinkHtml(l.hq)]);
    if (l.home) kv.push(['Wohnort', placeLinkHtml(l.home)]);
    else if (l.HomeCity) kv.push(['Wohnort', esc([l.HomeCity, l.HomeCountry].filter(Boolean).join(', '))]);
    if (l.Birthday) kv.push(['Geburtstag', esc(fmtDate(l.Birthday))]);
    kv.push(['Betreut von', esc(l.Owner || '–')]);
    if (l.ProjectName) kv.push(['Produkt/Service', esc(l.ProjectName)]);
    kv.push(['Angelegt', esc(fmtDate(l.CreatedAt))]);
    h += '<div class="card section"><h3>Details</h3><dl class="kv">' +
      kv.map(function (p) { return '<dt>' + p[0] + '</dt><dd>' + p[1] + '</dd>'; }).join('') + '</dl></div>';

    h += '<div class="card section"><div class="sec-head"><h3>Aufgaben</h3><button class="btn small" id="ldTaskBtn" type="button">＋ Aufgabe</button></div>' +
      ((l.tasks && l.tasks.length) ? l.tasks.map(function (t) {
        return '<div class="comment"><div class="txt">' + (t.Status === 'Done' ? '✅ ' : '◻️ ') + esc(t.Text) + '</div>' +
          '<div class="who">' + esc([t.AssignedTo, t.Deadline ? 'fällig ' + fmtDate(t.Deadline) : ''].filter(Boolean).join(' · ')) + '</div></div>';
      }).join('') : '<div class="muted small">Noch keine Aufgaben.</div>') + '</div>';
    if (l.deals && l.deals.length) {
      h += '<div class="card section"><h3>Deals</h3>' + l.deals.map(function (d) {
        return '<div class="comment"><div class="txt">' + esc(d.Type) + ' · ' + esc(Number(d.Amount || 0).toLocaleString('de-DE')) + ' €</div>' +
          '<div class="who">' + esc(stageLabel(d.Stage)) + (d.Owner ? ' · ' + esc(d.Owner) : '') + '</div></div>';
      }).join('') + '</div>';
    }

    h += '<div class="card section"><h3>Verlauf (' + (l.comments || []).length + ')</h3><div id="ldComments">' + commentsHtml(l.comments) + '</div></div>';
    $('leadDetail').innerHTML = h;
    renderHf();

    $('ldStage').addEventListener('change', function () {
      var sel = this, prev = l.Stage, val = sel.value;
      sel.disabled = true;
      call('setStage', [l.ID, val]).then(function () {
        l.Stage = val; sel.disabled = false;
        var row = S.leads.filter(function (x) { return x.ID === l.ID; })[0];
        if (row) { row.Stage = val; row.UpdatedAt = new Date().toISOString(); row.InteractionStatus = 'hot'; renderLeads(); }
        toast('Stufe gespeichert: ' + stageLabel(val));
      }).catch(function (e) { sel.value = prev; sel.disabled = false; if (!e.auth) toast(e.message); });
    });
    $('ldTaskBtn').addEventListener('click', function () { openTaskForm(l.ID); });
    $('ldNoteBtn').addEventListener('click', function () {
      var btn = this, ta = $('ldNote'), text = ta.value.trim();
      if (!text) { ta.focus(); return; }
      btn.disabled = true;
      call('addComment', [l.ID, text]).then(function (c) {
        btn.disabled = false; ta.value = '';
        l.comments = [c].concat(l.comments || []);
        $('ldComments').innerHTML = commentsHtml(l.comments);
        var row = S.leads.filter(function (x) { return x.ID === l.ID; })[0];
        if (row) { row.commentsCount = (row.commentsCount || 0) + 1; row.UpdatedAt = new Date().toISOString(); row.InteractionStatus = 'hot'; renderLeads(); }
        toast('Notiz gespeichert');
      }).catch(function (e) { btn.disabled = false; if (!e.auth) toast(e.message); });
    });
  }

  // ------------------------------------------------------------------ Hidden Fact (seit 01.12.2026)
  // Gleiche Funktionen wie am Computer, nur für einzelne Leads: recherchieren (2–3 Vorschläge mit Quelle),
  // übernehmen, anpassen, selbst eintragen, bestätigen, entfernen. Sammel-Recherche und PDF bleiben am Computer.
  var HF_LABEL = { ki_unbestaetigt: 'KI · unbestätigt', bestaetigt: 'bestätigt', manuell: 'manuell' };
  var hfRunning = {};   // Lead-ID -> true, solange eine Recherche läuft
  var hfEdit = null;    // null oder { fact, opener, url, title, isNew }

  function hfSourceLink(url, title) {
    var u = safeUrl(url);
    return u ? '<a class="small muted hf-src" href="' + esc(u) + '" target="_blank" rel="noopener">Quelle: ' + esc(title || u) + '</a>' : '';
  }
  function hfApplyState(l, st) {
    ['HiddenFact', 'HiddenFactOpener', 'HiddenFactSource', 'HiddenFactStatus', 'HiddenFactBy', 'HiddenFactAt', 'HiddenFactCandidates']
      .forEach(function (k) { l[k] = st[k]; });
    var row = S.leads.filter(function (x) { return x.ID === l.ID; })[0];
    if (row && row.HasHiddenFact !== !!st.HiddenFact) { row.HasHiddenFact = !!st.HiddenFact; renderLeads(); }
  }

  function renderHf() {
    var box = $('ldHf'), l = S.currentLead;
    if (!box || !l) return;
    var h = '<h3>💡 Hidden Fact</h3>';
    if (hfEdit) {
      h += '<div class="field"><label for="hfFact">Hidden Fact</label><textarea id="hfFact" rows="3">' + esc(hfEdit.fact) + '</textarea></div>' +
        '<div class="field"><label for="hfOpener">Gesprächseinstieg</label><textarea id="hfOpener" rows="2">' + esc(hfEdit.opener) + '</textarea></div>' +
        '<div class="field"><label for="hfUrl">Quelle (Link, optional)</label><input id="hfUrl" type="url" inputmode="url" value="' + esc(hfEdit.url) + '"></div>' +
        '<div class="hf-btns"><button class="btn" id="hfSave" type="button">Speichern</button>' +
        '<button class="btn ghost" id="hfCancel" type="button">Abbrechen</button></div>';
      box.innerHTML = h;
      $('hfSave').addEventListener('click', hfSave);
      $('hfCancel').addEventListener('click', function () { hfEdit = null; renderHf(); });
      $('hfFact').focus();
      return;
    }
    if (l.HiddenFact) {
      var meta = [HF_LABEL[l.HiddenFactStatus] || '', l.HiddenFactBy || '', l.HiddenFactAt ? fmtDate(l.HiddenFactAt) : ''].filter(Boolean).join(' · ');
      var old = l.HiddenFactAt && (Date.now() - new Date(l.HiddenFactAt).getTime() > 365 * 864e5);
      h += '<p>' + esc(l.HiddenFact) + '</p>' +
        (l.HiddenFactOpener ? '<p class="opener">„' + esc(l.HiddenFactOpener) + '“</p>' : '') +
        (l.HiddenFactSource ? hfSourceLink(l.HiddenFactSource.url, l.HiddenFactSource.title) : '') +
        (meta ? '<div class="small muted hf-meta">' + esc(meta) + (old ? ' · <b>evtl. veraltet</b>' : '') + '</div>' : '');
    } else {
      h += '<p class="muted small">Noch kein Hidden Fact.</p>';
    }
    var running = !!hfRunning[l.ID];
    h += '<div class="hf-btns">' +
      (l.HiddenFactStatus === 'ki_unbestaetigt' && l.HiddenFact ? '<button class="btn small" id="hfConfirm" type="button">✓ Bestätigen</button>' : '') +
      '<button class="btn small' + (l.HiddenFact || (l.HiddenFactCandidates || []).length ? ' ghost' : '') + '" id="hfResearch" type="button"' + (running ? ' disabled' : '') + '>' +
      (running ? 'Recherche läuft …' : (l.HiddenFact || (l.HiddenFactCandidates || []).length ? '🔎 Neu recherchieren' : '🔎 Recherchieren')) + '</button>' +
      '<button class="btn small ghost" id="hfEditBtn" type="button">' + (l.HiddenFact ? '✏️ Bearbeiten' : '✏️ Selbst eintragen') + '</button></div>';
    if (running) h += '<div class="hf-wait"><span class="mini-spin"></span>Die KI sucht öffentliche Quellen. Das dauert meist 20–60 Sekunden. Du kannst die Karteikarte schließen, die Vorschläge bleiben gespeichert.</div>';

    var cands = l.HiddenFactCandidates || [];
    if (cands.length && !running) {
      h += '<div class="hf-cands"><div class="small muted hf-cands-title">Vorschläge der KI – bitte prüfen</div>' + cands.map(function (c, i) {
        return '<div class="hf-cand"><p>' + esc(c.fact) + (c.certainty === 'wahrscheinlich' ? ' <span class="small muted">(wahrscheinlich)</span>' : '') + '</p>' +
          (c.opener ? '<p class="opener">„' + esc(c.opener) + '“</p>' : '') + hfSourceLink(c.sourceUrl, c.sourceTitle) +
          '<div class="hf-btns"><button class="btn small" type="button" data-hf-take="' + i + '">Übernehmen</button>' +
          '<button class="btn small ghost" type="button" data-hf-adapt="' + i + '">Anpassen</button></div></div>';
      }).join('') + '<button class="btn-link" id="hfDiscard" type="button">Vorschläge verwerfen</button></div>';
    }
    box.innerHTML = h;

    $('hfResearch').addEventListener('click', hfResearch);
    $('hfEditBtn').addEventListener('click', function () {
      var src = l.HiddenFactSource || {};
      hfEdit = { fact: l.HiddenFact || '', opener: l.HiddenFactOpener || '', url: src.url || '', title: src.title || '', isNew: !l.HiddenFact };
      renderHf();
    });
    if ($('hfConfirm')) $('hfConfirm').addEventListener('click', function () { hfCall(this, 'confirmHiddenFact', [l.ID], 'Hidden Fact bestätigt'); });
    if ($('hfDiscard')) $('hfDiscard').addEventListener('click', function () { hfCall(this, 'discardHiddenFactCandidates', [l.ID], 'Vorschläge verworfen'); });
    Array.prototype.forEach.call(box.querySelectorAll('[data-hf-take]'), function (b) {
      b.addEventListener('click', function () {
        var c = cands[Number(b.getAttribute('data-hf-take'))];
        hfCall(b, 'applyHiddenFact', [l.ID, c.fact, c.opener, c.sourceUrl, c.sourceTitle, 'take'], 'Hidden Fact übernommen');
      });
    });
    Array.prototype.forEach.call(box.querySelectorAll('[data-hf-adapt]'), function (b) {
      b.addEventListener('click', function () {
        var c = cands[Number(b.getAttribute('data-hf-adapt'))];
        hfEdit = { fact: c.fact, opener: c.opener, url: c.sourceUrl, title: c.sourceTitle, isNew: false };
        renderHf();
      });
    });
  }

  function hfCall(btn, action, args, okMsg) {
    var l = S.currentLead;
    if (btn) btn.disabled = true;
    return call(action, args).then(function (st) {
      hfApplyState(l, st);
      if (S.currentLead === l) renderHf();
      toast(okMsg);
    }).catch(function (e) { if (btn) btn.disabled = false; if (!e.auth) toast(e.message); });
  }

  function hfSave() {
    var l = S.currentLead;
    var fact = $('hfFact').value.trim(), opener = $('hfOpener').value.trim(), url = $('hfUrl').value.trim();
    if (url && !safeUrl(url)) { toast('Der Link sieht nicht gültig aus.'); $('hfUrl').focus(); return; }
    if (!fact && !l.HiddenFact) { $('hfFact').focus(); return; }
    if (!fact && !window.confirm('Hidden Fact entfernen?')) return;
    var title = (hfEdit && url === hfEdit.url) ? hfEdit.title : '';
    var btn = $('hfSave');
    btn.disabled = true;
    call('applyHiddenFact', [l.ID, fact, opener, url, title, 'manual']).then(function (st) {
      hfEdit = null;
      hfApplyState(l, st);
      if (S.currentLead === l) renderHf();
      toast(fact ? 'Hidden Fact gespeichert' : 'Hidden Fact entfernt');
    }).catch(function (e) { btn.disabled = false; if (!e.auth) toast(e.message); });
  }

  function hfResearch() {
    var l = S.currentLead;
    if (!l || hfRunning[l.ID]) return;
    hfRunning[l.ID] = true;
    renderHf();
    call('researchHiddenFact', [l.ID]).then(function (st) {
      delete hfRunning[l.ID];
      hfApplyState(l, st);
      var n = (st.HiddenFactCandidates || []).length;
      if (S.currentLead === l) renderHf();
      var msg = n ? n + (n === 1 ? ' Vorschlag' : ' Vorschläge') + ' für ' + fullName(l) : 'Keine belastbaren Fakten zu ' + fullName(l) + ' gefunden.';
      toast(st.notice ? msg + ' ' + st.notice : msg);
    }).catch(function (e) {
      delete hfRunning[l.ID];
      if (S.currentLead === l) renderHf();
      if (!e.auth) toast(e.message);
    });
  }

  function commentsHtml(list) {
    if (!list || !list.length) return '<div class="muted small">Noch keine Einträge.</div>';
    return list.map(function (c) {
      return '<div class="comment"><div class="who">' + esc(c.Author) + ' · ' + esc(fmtDateTime(c.CreatedAt)) + '</div>' +
        '<div class="txt">' + esc(c.Text) + '</div></div>';
    }).join('');
  }

  // ------------------------------------------------------------------ Neuer Lead
  var PHONE_CODES = [['+357', 'CY'], ['+49', 'DE'], ['+43', 'AT'], ['+41', 'CH'], ['+44', 'GB'], ['+31', 'NL'], ['+32', 'BE'],
    ['+33', 'FR'], ['+34', 'ES'], ['+39', 'IT'], ['+45', 'DK'], ['+46', 'SE'], ['+47', 'NO'], ['+48', 'PL'], ['+352', 'LU'],
    ['+30', 'GR'], ['+971', 'AE'], ['+1', 'US']];
  function phoneCountry(p) {
    p = String(p || '').replace(/\s/g, '');
    for (var i = 0; i < PHONE_CODES.length; i++) if (p.indexOf(PHONE_CODES[i][0]) === 0) return PHONE_CODES[i][1];
    return '';
  }

  function fillSelects() {
    $('nStage').innerHTML = S.stages.filter(function (s) { return s.key !== 'closed_won' && s.key !== 'closed_lost'; })
      .map(function (s) { return '<option value="' + esc(s.key) + '">' + esc(s.label) + '</option>'; }).join('');
    var myName = S.me ? S.me.name : '';
    $('nOwner').innerHTML = S.users.map(function (u) {
      return '<option value="' + esc(u.name) + '"' + (u.name === myName ? ' selected' : '') + '>' + esc(u.name) + '</option>';
    }).join('');
  }

  function resetNewForm() {
    ['nFirst', 'nLast', 'nCompany', 'nPosition', 'nEmail', 'nPhone', 'nLinkedIn', 'nNote', 'nHqCity', 'nHqCountry'].forEach(function (id) { $(id).value = ''; });
    $('hqBlock').classList.add('hidden'); $('scanInfo').classList.add('hidden');
    $('scanBtn').disabled = false; $('scanBtn').textContent = '📷 Visitenkarte scannen';
    fillSelects();
    $('newErr').classList.add('hidden'); $('dupWarn').classList.add('hidden');
    $('newSaveBtn').disabled = false;
  }

  $('newLeadBtn').addEventListener('click', function () {
    resetNewForm(); openSheet('newSheet');
    setTimeout(function () { $('nFirst').focus(); }, 300);
  });

  var dupTimer = null;
  function checkDup() {
    clearTimeout(dupTimer);
    dupTimer = setTimeout(function () {
      var f = $('nFirst').value.trim(), l = $('nLast').value.trim(), c = $('nCompany').value.trim();
      if (!f && !l) { $('dupWarn').classList.add('hidden'); return; }
      call('checkDuplicate', [f, l, c]).then(function (m) {
        var w = $('dupWarn');
        if (!m) { w.classList.add('hidden'); return; }
        w.innerHTML = 'Diesen Lead gibt es schon: <strong>' + esc(fullName(m)) + '</strong>' + (m.Company ? ' (' + esc(m.Company) + ')' : '') +
          '. <a href="#" data-lead="' + esc(m.ID) + '">Öffnen</a>';
        w.classList.remove('hidden');
      }).catch(function () { /* still */ });
    }, 500);
  }
  ['nFirst', 'nLast', 'nCompany'].forEach(function (id) { $(id).addEventListener('input', checkDup); });

  $('newForm').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var err = $('newErr'); err.classList.add('hidden');
    var phone = $('nPhone').value.trim();
    var input = {
      FirstName: $('nFirst').value.trim(), LastName: $('nLast').value.trim(), Company: $('nCompany').value.trim(),
      Position: $('nPosition').value.trim(), Email: $('nEmail').value.trim(), Phone: phone, PhoneCountry: phoneCountry(phone),
      LinkedIn: $('nLinkedIn').value.trim(), Stage: $('nStage').value, Owner: $('nOwner').value, Note: $('nNote').value.trim(),
      HqCity: $('nHqCity').value.trim(), HqCountry: $('nHqCountry').value.trim()
    };
    if (!input.FirstName && !input.LastName) { err.textContent = 'Bitte mindestens Vor- oder Nachnamen eingeben.'; err.classList.remove('hidden'); return; }
    if (phone && phone.charAt(0) !== '+') { err.textContent = 'Bitte die Telefonnummer international mit + eingeben, z. B. +49 170 1234567.'; err.classList.remove('hidden'); return; }
    var btn = $('newSaveBtn'); btn.disabled = true;
    call('createLead', [input]).then(function (res) {
      toast(res.hqSet ? 'Lead angelegt, Firmensitz übernommen' : 'Lead angelegt');
      closeSheet('newSheet');
      return loadLeads().then(function () { openLead(res.ID); });
    }).catch(function (e) {
      btn.disabled = false;
      if (!e.auth) { err.textContent = e.message; err.classList.remove('hidden'); $('newSheet').scrollTop = 0; }
    });
  });

  // ------------------------------------------------------------------ Visitenkarte scannen
  // Foto am Handy verkleinern (max. 1600 px, JPEG), dann an die Schnittstelle; Claude liest die Karte aus.
  function shrinkPhoto(file) {
    return new Promise(function (resolve, reject) {
      var url = URL.createObjectURL(file);
      var img = new Image();
      img.onload = function () {
        var max = 1600, w = img.naturalWidth, h = img.naturalHeight, f = Math.min(1, max / Math.max(w, h));
        var c = document.createElement('canvas'); c.width = Math.round(w * f); c.height = Math.round(h * f);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        resolve(c.toDataURL('image/jpeg', 0.82).split(',')[1]);
      };
      img.onerror = function () { URL.revokeObjectURL(url); reject(new Error('Das Foto konnte nicht geöffnet werden.')); };
      img.src = url;
    });
  }

  function fillIfEmpty(id, v) { if (v && !$(id).value.trim()) $(id).value = v; }

  function applyCard(c) {
    fillIfEmpty('nFirst', c.FirstName); fillIfEmpty('nLast', c.LastName); fillIfEmpty('nCompany', c.Company);
    fillIfEmpty('nPosition', c.Position); fillIfEmpty('nEmail', c.Email); fillIfEmpty('nPhone', c.Phone);
    fillIfEmpty('nLinkedIn', c.LinkedIn);
    // Firmensitz (nur Stadt + Land; wird übernommen, wenn die Firma noch keinen Firmensitz hat)
    if (c.City) {
      fillIfEmpty('nHqCity', c.City); fillIfEmpty('nHqCountry', c.Country);
      $('hqHint').textContent = c.hqKnown ? 'Für diese Firma ist schon ein Firmensitz hinterlegt, er bleibt unverändert.'
        : 'Wird als Firmensitz der Firma übernommen (Lead-Karte).';
      $('hqBlock').classList.remove('hidden');
    }
    // Erste Notiz: Webseite, zweite Telefonnummer, vollständige Adresse
    var lines = [];
    if (c.Website) lines.push('Webseite: ' + c.Website);
    if (c.Phone2) lines.push('Weitere Telefonnummer: ' + c.Phone2);
    var addr = [c.Street, [c.Zip, c.City].filter(Boolean).join(' '), c.Country].filter(Boolean).join(', ');
    if (addr) lines.push('Adresse: ' + addr);
    if (lines.length) {
      var block = 'Von der Visitenkarte:\n' + lines.join('\n');
      var cur = $('nNote').value.trim();
      $('nNote').value = cur ? cur + '\n\n' + block : block;
    }
    checkDup();
  }

  $('scanBtn').addEventListener('click', function () { $('scanInput').value = ''; $('scanInput').click(); });
  $('scanInput').addEventListener('change', function () {
    var file = this.files && this.files[0]; if (!file) return;
    var btn = $('scanBtn'), info = $('scanInfo'), err = $('newErr');
    err.classList.add('hidden'); info.classList.add('hidden');
    btn.disabled = true; btn.textContent = 'Visitenkarte wird gelesen …';
    shrinkPhoto(file).then(function (b64) { return call('scanCard', [b64, 'image/jpeg']); }).then(function (c) {
      applyCard(c || {});
      info.textContent = 'Ausgelesen – bitte kurz prüfen und dann speichern.'; info.classList.remove('hidden');
    }).catch(function (e) {
      if (!e.auth) { err.textContent = e.message; err.classList.remove('hidden'); $('newSheet').scrollTop = 0; }
    }).then(function () { btn.disabled = false; btn.textContent = '📷 Neue Visitenkarte scannen'; });
  });

  // ------------------------------------------------------------------ Aufgaben
  function loadTasks() {
    return call('tasks').then(function (t) { S.tasks = t || []; renderTasks(); });
  }

  function renderTasks() {
    if (!S.tasks) return;
    renderHome();
    var myName = S.me ? norm(S.me.name) : '';
    var list = S.tasks.filter(function (t) { return !S.tasksMine || norm(t.AssignedTo) === myName; });
    var html = '';
    if (S.tasksView === 'done') {
      // Erledigt: alle, neueste zuerst (nach Fälligkeit, sonst nach Anlagedatum)
      var done = list.filter(function (t) { return t.Status === 'Done'; });
      var ts = function (t) { var d = new Date(t.Deadline || t.CreatedAt || 0).getTime(); return isNaN(d) ? 0 : d; };
      done.sort(function (a, b) { return ts(b) - ts(a); });
      if (done.length) html = '<div class="group-title">Erledigt (' + done.length + ')</div><div class="list">' + done.map(taskHtml).join('') + '</div>';
      $('taskList').innerHTML = html || '<div class="empty">Noch keine erledigten Aufgaben.</div>';
      return;
    }
    var today = new Date(); today.setHours(0, 0, 0, 0);
    var in7 = new Date(today.getTime() + 7 * 864e5);
    var groups = { overdue: [], week: [], later: [], none: [] };
    list.forEach(function (t) {
      if (t.Status === 'Done') return;
      if (!t.Deadline) { groups.none.push(t); return; }
      var d = new Date(t.Deadline); d.setHours(0, 0, 0, 0);
      if (d < today) groups.overdue.push(t); else if (d <= in7) groups.week.push(t); else groups.later.push(t);
    });
    var titles = { overdue: 'Überfällig', week: 'Nächste 7 Tage', later: 'Später', none: 'Ohne Datum' };
    ['overdue', 'week', 'later', 'none'].forEach(function (k) {
      var g = groups[k]; if (!g.length) return;
      html += '<div class="group-title' + (k === 'overdue' ? ' overdue' : '') + '">' + titles[k] + ' (' + g.length + ')</div><div class="list">' +
        g.map(taskHtml).join('') + '</div>';
    });
    $('taskList').innerHTML = html || '<div class="empty">' + (S.tasksMine ? 'Keine offenen Aufgaben für dich. 🎉' : 'Keine offenen Aufgaben.') + '</div>';
  }

  $('taskSeg').addEventListener('click', function (ev) {
    var b = ev.target.closest('.seg-btn'); if (!b) return;
    S.tasksView = b.getAttribute('data-view');
    Array.prototype.forEach.call(this.querySelectorAll('.seg-btn'), function (x) { x.classList.toggle('active', x === b); });
    renderTasks();
  });

  function taskHtml(t) {
    var sub = [];
    if (t.Deadline) sub.push('fällig ' + esc(fmtDate(t.Deadline)));
    if (!S.tasksMine && t.AssignedTo) sub.push(esc(t.AssignedTo));
    (t.leads || []).forEach(function (l) { sub.push('<a href="#" data-lead="' + esc(l.id) + '">' + esc(l.name) + '</a>'); });
    return '<div class="task' + (t.Status === 'Done' ? ' done' : '') + '"><button class="check" data-task="' + esc(t.ID) + '" aria-label="Erledigt">✓</button>' +
      '<div><div class="task-text">' + esc(t.Text) + '</div>' + (sub.length ? '<div class="task-sub">' + sub.join(' · ') + '</div>' : '') + '</div></div>';
  }

  $('taskList').addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-task]'); if (!b) return;
    var id = b.getAttribute('data-task');
    var t = S.tasks.filter(function (x) { return x.ID === id; })[0]; if (!t) return;
    var prev = t.Status;
    t.Status = prev === 'Done' ? 'Open' : 'Done'; renderTasks();
    toast(t.Status === 'Done' ? 'Erledigt – unter „Erledigt“ zu finden' : 'Wieder offen');
    call('toggleTask', [id]).then(function (r) { t.Status = r.Status; renderTasks(); })
      .catch(function (e) { t.Status = prev; renderTasks(); if (!e.auth) toast(e.message); });
  });
  $('mineSwitch').addEventListener('click', function () {
    S.tasksMine = !S.tasksMine; this.classList.toggle('on', S.tasksMine);
    store(MINE_KEY, S.tasksMine ? '1' : '0'); renderTasks();
  });

  // ------------------------------------------------------------------ Neue Aufgabe
  var TF = { leadIds: [], fromLead: '' };
  function leadById(id) { return S.leads.filter(function (l) { return l.ID === id; })[0]; }

  function openTaskForm(leadId) {
    TF.leadIds = leadId ? [leadId] : [];
    TF.fromLead = leadId || '';
    $('tText').value = ''; $('tDeadline').value = ''; $('tLeadSearch').value = '';
    var myName = S.me ? S.me.name : '';
    $('tAssigned').innerHTML = S.users.map(function (u) {
      return '<option value="' + esc(u.name) + '"' + (u.name === myName ? ' selected' : '') + '>' + esc(u.name) + '</option>';
    }).join('');
    $('taskErr').classList.add('hidden'); $('taskSaveBtn').disabled = false;
    renderPicked(); renderPickResults();
    openSheet('taskSheet');
    setTimeout(function () { $('tText').focus(); }, 300);
  }

  function renderPicked() {
    $('tLeadChips').innerHTML = TF.leadIds.map(function (id) {
      var l = leadById(id);
      return '<span class="pick-chip">' + esc(l ? fullName(l) : 'Lead') +
        '<button type="button" data-unpick="' + esc(id) + '" aria-label="Entfernen">×</button></span>';
    }).join('');
  }

  function renderPickResults() {
    var q = norm($('tLeadSearch').value).trim();
    if (!q) { $('tLeadResults').innerHTML = ''; return; }
    var words = q.split(/\s+/);
    var hits = S.leads.filter(function (l) {
      if (TF.leadIds.indexOf(l.ID) !== -1) return false;
      var hay = norm([l.FirstName, l.LastName, l.Company].join(' '));
      return words.every(function (w) { return hay.indexOf(w) !== -1; });
    }).slice(0, 8);
    $('tLeadResults').innerHTML = hits.length ? hits.map(function (l) {
      return '<button type="button" class="pick-row" data-pick="' + esc(l.ID) + '"><div class="lead-name">' + esc(fullName(l)) + '</div>' +
        (l.Company ? '<div class="lead-sub">' + esc(l.Company) + '</div>' : '') + '</button>';
    }).join('') : '<div class="small muted">Kein Lead gefunden.</div>';
  }

  $('tLeadSearch').addEventListener('input', renderPickResults);
  $('tLeadResults').addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-pick]'); if (!b) return;
    var id = b.getAttribute('data-pick');
    if (TF.leadIds.indexOf(id) === -1) TF.leadIds.push(id);
    $('tLeadSearch').value = ''; renderPicked(); renderPickResults();
  });
  $('tLeadChips').addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-unpick]'); if (!b) return;
    var id = b.getAttribute('data-unpick');
    TF.leadIds = TF.leadIds.filter(function (x) { return x !== id; }); renderPicked();
  });
  $('newTaskBtn').addEventListener('click', function () { openTaskForm(''); });

  $('taskForm').addEventListener('submit', function (ev) {
    ev.preventDefault();
    var err = $('taskErr'); err.classList.add('hidden');
    var input = { Text: $('tText').value.trim(), AssignedTo: $('tAssigned').value, Deadline: $('tDeadline').value, LeadIds: TF.leadIds.slice() };
    if (!input.Text) { err.textContent = 'Bitte einen Aufgabentext eingeben.'; err.classList.remove('hidden'); $('tText').focus(); return; }
    var btn = $('taskSaveBtn'); btn.disabled = true;
    call('createTask', [input]).then(function () {
      toast('Aufgabe angelegt');
      closeSheet('taskSheet');
      if (S.tasks || S.tab === 'tasks') loadTasks().catch(function () { /* still */ });
      var cur = S.currentLead;
      if (cur && input.LeadIds.indexOf(cur.ID) !== -1 && $('leadSheet').classList.contains('open')) {
        call('lead', [cur.ID]).then(function (l) { S.currentLead = l; renderLead(); }).catch(function () { /* still */ });
      }
    }).catch(function (e) {
      btn.disabled = false;
      if (!e.auth) { err.textContent = e.message; err.classList.remove('hidden'); $('taskSheet').scrollTop = 0; }
    });
  });

  // ------------------------------------------------------------------ Karte
  // Firmensitz bzw. Wohnort der Leads (Stadtzentrum), Daten von der Schnittstelle („map“). Leaflet + MarkerCluster
  // werden erst beim ersten Öffnen des Reiters geladen. Umkreis = Luftlinie, wie der Regionen-Filter am Computer.
  var STAGE_COLORS = { closed_won: '#7DB51A', proposal_negotiation: '#0056A7', qualified: '#4F8FD0', contacted: '#8B9099',
    lead_identified: '#B9BEC6', closed_lost: '#C4432B' };
  var STAGE_RANK = { closed_won: 6, proposal_negotiation: 5, qualified: 4, contacted: 3, lead_identified: 2, closed_lost: 1 };
  var EU_VIEW = { center: [50.3, 10.4], zoom: 5 };
  var M = { data: null, mode: 'hq', filter: 'all', origin: null, radius: 50, map: null, cluster: null, originLayer: null,
    sel: null, fit: true, req: 0, places: [], libs: null };

  var LIB_CDNS = ['https://cdn.jsdelivr.net/npm/', 'https://unpkg.com/'];
  var LIB_CSS = ['leaflet@1.9.4/dist/leaflet.css', 'leaflet.markercluster@1.5.3/dist/MarkerCluster.css'];
  var LIB_JS = ['leaflet@1.9.4/dist/leaflet.js', 'leaflet.markercluster@1.5.3/dist/leaflet.markercluster.js'];
  function libsReady() { return !!(window.L && window.L.markerClusterGroup); }
  function loadScript(src) {
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script'); s.src = src; s.async = true;
      s.onload = resolve; s.onerror = function () { s.remove(); reject(new Error('Kartenbibliothek konnte nicht geladen werden.')); };
      document.head.appendChild(s);
    });
  }
  function loadLibsFrom(i) {
    var base = LIB_CDNS[i];
    LIB_CSS.forEach(function (f) { var l = document.createElement('link'); l.rel = 'stylesheet'; l.href = base + f; document.head.appendChild(l); });
    return LIB_JS.reduce(function (p, f) {
      return p.then(function () { if (f.indexOf('leaflet@') === 0 && window.L) return; return loadScript(base + f); });
    }, Promise.resolve());
  }
  function loadLibs() {
    if (libsReady()) return Promise.resolve();
    if (!M.libs) {
      M.libs = loadLibsFrom(0).catch(function () { return loadLibsFrom(1); }).then(function () {
        if (!libsReady()) throw new Error('Kartenbibliothek nicht verfügbar.');
      });
      M.libs.catch(function () { M.libs = null; });
    }
    return M.libs;
  }

  function distKm(lat1, lon1, lat2, lon2) {
    var R = 6371, rad = Math.PI / 180, dLat = (lat2 - lat1) * rad, dLon = (lon2 - lon1) * rad;
    var a = Math.sin(dLat / 2) * Math.sin(dLat / 2) + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }
  function mapMsg(text, isErr) { var m = $('mapMsg'); m.textContent = text || ''; m.classList.toggle('err', !!isErr); }
  function plural(n, a, b) { return n + ' ' + (n === 1 ? a : b); }

  function loadMap() {
    if (!M.data) $('mapPanel').innerHTML = '<div class="spinner"></div>';
    var libs = loadLibs().catch(function (e) { return e; });
    return Promise.all([call('map'), libs]).then(function (res) {
      M.data = res[0] || { leads: [], total: 0 };
      if (!M.map && libsReady()) initMap();
      if (!libsReady()) $('mapView').innerHTML = '<div class="map-note">Die Karte konnte nicht geladen werden. Bitte Internetverbindung prüfen und die Seite oben herunterziehen. Die Liste unten funktioniert trotzdem.</div>';
      fillMapCities();
      renderMap();
    });
  }

  function initMap() {
    var el = $('mapView'); el.innerHTML = '';
    M.map = L.map(el, { minZoom: 2, maxZoom: 18, worldCopyJump: true, zoomControl: false }).setView(EU_VIEW.center, EU_VIEW.zoom);
    M.map.attributionControl.setPrefix('');
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19, className: 'map-tiles', attribution: '&copy; OpenStreetMap'
    }).addTo(M.map);
    M.cluster = L.markerClusterGroup({
      maxClusterRadius: 48, showCoverageOnHover: false, spiderfyOnMaxZoom: false, zoomToBoundsOnClick: false,
      iconCreateFunction: function (cluster) {
        var n = 0, best = 'closed_lost';
        cluster.getAllChildMarkers().forEach(function (m) {
          n += m.options.neN || 0;
          if ((STAGE_RANK[m.options.neBest] || 0) > (STAGE_RANK[best] || 0)) best = m.options.neBest;
        });
        return pinIcon(n, best, true);
      }
    });
    setTimeout(locInit, 0);
    M.cluster.on('clusterclick', function (e) {
      var keys = e.layer.getAllChildMarkers().map(function (m) { return m.options.neKey; });
      selectPlaces(keys);
    });
    M.map.addLayer(M.cluster);
  }

  function pinIcon(n, best, cluster) {
    var s = Math.round(2 * (8 + Math.sqrt(n) * 3.4)) + (cluster ? 4 : 0);
    var html = '<div class="m-pin' + (best === 'lead_identified' ? ' light' : '') + (cluster ? ' cluster' : '') +
      '" style="width:' + s + 'px;height:' + s + 'px;background:' + (STAGE_COLORS[best] || STAGE_COLORS.lead_identified) + '">' + n + '</div>';
    return L.divIcon({ html: html, className: 'm-icon', iconSize: [s, s], iconAnchor: [s / 2, s / 2] });
  }

  function keepLead(l) {
    if (M.filter === 'mine') return S.me && norm(l.owner) === norm(S.me.name);
    if (M.filter === 'hot' || M.filter === 'warm' || M.filter === 'cold') return (l.status || 'hot') === M.filter;
    return true;
  }

  // Leads der aktuellen Ansicht nach Ort (Stadt + Land) gruppieren, bei aktivem Umkreis filtern und Entfernung setzen.
  function buildPlaces() {
    var byKey = {};
    (M.data ? M.data.leads : []).forEach(function (l) {
      if (!keepLead(l)) return;
      var p = l[M.mode]; if (!p) return;
      var key = norm(p.city) + '|' + (p.code || norm(p.country));
      var pl = byKey[key];
      if (!pl) pl = byKey[key] = { key: key, city: p.city, country: p.country, code: p.code, lat: p.lat, lon: p.lon, leads: [], best: 'closed_lost' };
      pl.leads.push(l);
      if ((STAGE_RANK[l.stage] || 0) > (STAGE_RANK[pl.best] || 0)) pl.best = l.stage;
    });
    var list = Object.keys(byKey).map(function (k) { return byKey[k]; });
    if (M.origin) {
      var o = M.origin;
      list = list.filter(function (pl) {
        var same = o.city && norm(pl.city) === norm(o.city) && (!o.code || !pl.code || o.code === pl.code);
        pl.dist = same ? 0 : Math.round(distKm(o.lat, o.lon, pl.lat, pl.lon));
        pl.center = same;
        return same || (M.radius > 0 && pl.dist <= M.radius);
      });
    }
    return list;
  }

  function renderMap() {
    M.places = buildPlaces();
    if (M.map && M.cluster) {
      M.cluster.clearLayers();
      M.cluster.addLayers(M.places.slice().sort(function (a, b) { return a.leads.length - b.leads.length; }).map(function (pl) {
        var m = L.marker([pl.lat, pl.lon], { icon: pinIcon(pl.leads.length, pl.best, false), neKey: pl.key, neN: pl.leads.length, neBest: pl.best });
        m.on('click', function () { selectPlaces([pl.key]); });
        return m;
      }));
      drawOrigin();
      if (M.fit) {
        M.fit = false;
        if (M.origin) {
          var c = L.latLng(M.origin.lat, M.origin.lon);
          if (M.radius) M.map.fitBounds(c.toBounds(M.radius * 2000), { padding: [20, 20] }); else M.map.setView(c, 11);
        } else if (M.places.length) {
          M.map.fitBounds(L.latLngBounds(M.places.map(function (p) { return [p.lat, p.lon]; })), { padding: [30, 30], maxZoom: 6 });
        }
      }
      setTimeout(function () { if (M.map) M.map.invalidateSize(); }, 0);
    }
    renderMapPanel();
  }

  function drawOrigin() {
    if (M.originLayer) { M.map.removeLayer(M.originLayer); M.originLayer = null; }
    if (!M.origin) return;
    var c = L.latLng(M.origin.lat, M.origin.lon), g = L.layerGroup();
    if (M.radius) L.circle(c, { radius: M.radius * 1000, color: '#0056A7', weight: 2, dashArray: '6 6', fillColor: '#0056A7', fillOpacity: 0.06, interactive: false }).addTo(g);
    if (M.origin.me) { /* eigener Standort: blauer Punkt kommt von locDraw() */ }
    else L.circleMarker(c, { radius: 5, color: '#0A0A0A', weight: 2, fillColor: '#95CF23', fillOpacity: 1, interactive: false }).addTo(g);
    g.addTo(M.map); M.originLayer = g;
  }

  function selectPlaces(keys) {
    M.sel = keys;
    renderMapPanel();
    var p = $('mapPanel');
    if (p) window.scrollTo({ top: p.getBoundingClientRect().top + window.scrollY - 70, behavior: 'smooth' });
  }

  function leadRowHtml(l) {
    var sub = [l.position, l.company].filter(Boolean).join(' · ');
    var parts = String(l.name).split(' ');
    return '<button class="lead-row compact" data-lead="' + esc(l.id) + '"><div class="initials">' + esc(initials(parts[0], parts[parts.length - 1])) + '</div>' +
      '<div class="lead-main"><div class="lead-name">' + esc(l.name) + '</div>' + (sub ? '<div class="lead-sub">' + esc(sub) + '</div>' : '') +
      '<div class="lead-meta">' + statusBadge(l.status) + stagePill(l.stage) + '</div></div><span class="chev">›</span></button>';
  }

  function placesHtml(places) {
    return places.map(function (pl) {
      var km = M.origin ? (pl.center ? '<span class="km zero">' + (M.origin.me ? 'hier' : 'Ausgangsort') + '</span>' : '<span class="km">' + pl.dist.toLocaleString('de-DE') + ' km</span>') : '';
      var leads = pl.leads.slice().sort(function (a, b) { return a.name.localeCompare(b.name, 'de'); });
      return '<div class="place"><div class="place-h">' + esc(pl.city) + km + '<small>' + esc(pl.country || '') + ' · ' + plural(pl.leads.length, 'Lead', 'Leads') +
        '</small></div><div class="list">' + leads.map(leadRowHtml).join('') + '</div></div>';
    }).join('');
  }

  function countLeads(places) { return places.reduce(function (a, p) { return a + p.leads.length; }, 0); }

  function renderMapPanel() {
    var panel = $('mapPanel'), places = M.places, what = M.mode === 'hq' ? 'Firmensitz' : 'Wohnort';
    if (!M.data) return;
    if (M.origin) {
      var sorted = places.slice().sort(function (a, b) { return (b.center ? 1 : 0) - (a.center ? 1 : 0) || a.dist - b.dist; });
      var label = M.origin.me ? 'In deiner Nähe' : M.origin.city;
      panel.innerHTML = '<div class="map-panel-head"><h2>' + esc(label) + (M.radius ? ' + ' + M.radius + ' km' : '') + '</h2>' +
        '<button class="linkbtn" id="mapClear">Umkreis aufheben</button></div>' +
        '<div class="small muted" style="margin:0 2px 10px">' + plural(countLeads(places), 'Lead', 'Leads') + ' mit ' + what + ' im Umkreis, Luftlinie ab ' +
        (M.origin.me ? 'deinem Standort' : 'Stadtzentrum') + '</div>' +
        (sorted.length ? placesHtml(sorted) : '<div class="empty">Keine Leads im Umkreis.' + (M.radius < 150 ? ' Ein größerer Umkreis findet eventuell mehr.' : '') + '</div>');
    } else if (M.sel) {
      var sel = places.filter(function (p) { return M.sel.indexOf(p.key) !== -1; })
        .sort(function (a, b) { return b.leads.length - a.leads.length || a.city.localeCompare(b.city, 'de'); });
      if (!sel.length) { M.sel = null; renderMapPanel(); return; }
      panel.innerHTML = '<div class="map-panel-head"><h2>' + (sel.length === 1 ? esc(sel[0].city) : plural(sel.length, 'Ort', 'Orte')) + '</h2>' +
        '<button class="linkbtn" id="mapBack">Alle Orte</button></div>' + placesHtml(sel);
    } else {
      var all = places.slice().sort(function (a, b) { return b.leads.length - a.leads.length || a.city.localeCompare(b.city, 'de'); });
      var withPlace = countLeads(all);
      panel.innerHTML = '<div class="map-panel-head"><h2>Orte nach Anzahl Leads</h2></div>' +
        '<div class="small muted" style="margin:0 2px 10px">' + plural(withPlace, 'Lead', 'Leads') + ' mit ' + what + ' an ' + plural(all.length, 'Ort', 'Orten') +
        '. Tippe auf einen Punkt oder Ort, um die Leads zu sehen.</div>' +
        (all.length ? '<div class="list">' + all.map(function (pl) {
          return '<button class="lead-row compact" data-place="' + esc(pl.key) + '"><div class="lead-main"><div class="lead-name">' + esc(pl.city) +
            '</div><div class="lead-sub">' + esc(pl.country || '') + '</div></div><span class="pill">' + pl.leads.length + '</span><span class="chev">›</span></button>';
        }).join('') + '</div>' : '<div class="empty">Keine Leads mit ' + what + ' für diesen Filter.</div>');
    }
    var clr = $('mapClear'); if (clr) clr.addEventListener('click', clearOrigin);
    var back = $('mapBack'); if (back) back.addEventListener('click', function () { M.sel = null; renderMapPanel(); });
  }

  $('mapPanel').addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-place]'); if (!b) return;
    var key = b.getAttribute('data-place');
    var pl = M.places.filter(function (p) { return p.key === key; })[0];
    if (pl && M.map) M.map.setView([pl.lat, pl.lon], Math.max(M.map.getZoom(), 9));
    selectPlaces([key]);
  });

  function setOrigin(o) {
    M.origin = o; M.sel = null; M.fit = true;
    $('nearMeBtn').classList.toggle('on', !!(o && o.me));
    mapMsg('');
    renderMap();
  }
  function clearOrigin() {
    M.req++;
    $('mapCity').value = '';
    $('nearMeBtn').classList.remove('on');
    M.origin = null; M.sel = null; M.fit = true; mapMsg('');
    renderMap();
  }

  function fillMapCities() {
    var seen = {}, opts = [];
    (M.data ? M.data.leads : []).forEach(function (l) {
      var p = l[M.mode]; if (!p) return;
      var k = norm(p.city); if (seen[k]) return; seen[k] = true;
      opts.push(p.city);
    });
    opts.sort(function (a, b) { return a.localeCompare(b, 'de'); });
    $('mapCities').innerHTML = opts.map(function (c) { return '<option value="' + esc(c) + '"></option>'; }).join('');
  }

  // Stadt: zuerst unter den verorteten Orten suchen, sonst über die Ortssuche des Servers (Google-Geocoder).
  function resolveCity(text) {
    var t = String(text || '').trim();
    if (!t) { if (M.origin && !M.origin.me) clearOrigin(); return; }
    var hit = null;
    (M.data ? M.data.leads : []).some(function (l) {
      var p = l.hq && norm(l.hq.city) === norm(t) ? l.hq : (l.home && norm(l.home.city) === norm(t) ? l.home : null);
      if (p) hit = p; return !!p;
    });
    if (hit) { setOrigin({ city: hit.city, code: hit.code, lat: hit.lat, lon: hit.lon }); return; }
    var req = ++M.req;
    mapMsg('Suche „' + t + '“ …');
    call('geocode', [t]).then(function (r) {
      if (req !== M.req) return;
      if (!r || !r.found) { mapMsg('„' + t + '“ wurde nicht gefunden.', true); return; }
      $('mapCity').value = r.city;
      setOrigin({ city: r.city, code: r.countryCode, lat: r.lat, lon: r.lon });
    }).catch(function (e) { if (req === M.req && !e.auth) mapMsg(e.message, true); });
  }

  $('mapCity').addEventListener('change', function () { resolveCity(this.value); });
  $('mapCity').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); this.blur(); resolveCity(this.value); } });

  // ------------------------------------------------------------------ Eigener Standort auf der Karte (02.12.2026)
  // Runder Knopf unten rechts auf der Karte (wie bei Google Maps): zeigt den eigenen Standort als blauen Punkt mit
  // Genauigkeitskreis, filtert aber nichts. Zweiter Tipp blendet ihn aus. Die Wahl wird gemerkt: Ist die Standort-
  // Erlaubnis schon erteilt, erscheint der Punkt beim nächsten Öffnen der Karte von selbst. Ortung läuft nur, solange
  // der Kartenreiter offen ist. Der Standort bleibt auf dem Handy und wird nicht an den Lead Generator geschickt.
  var LOC_KEY = 'ne_m_locate';
  var LOC = { on: false, watch: null, pos: null, layer: null, center: false };
  function locBtnUi(state) {
    var b = $('locateBtn'); if (!b) return;
    b.classList.toggle('on', LOC.on && state !== 'wait');
    b.classList.toggle('wait', state === 'wait');
    b.setAttribute('aria-pressed', LOC.on ? 'true' : 'false');
  }
  function locDraw() {
    if (!M.map) return;
    if (LOC.layer) { M.map.removeLayer(LOC.layer); LOC.layer = null; }
    if (!LOC.on || !LOC.pos) return;
    var c = L.latLng(LOC.pos.lat, LOC.pos.lon), g = L.layerGroup();
    if (LOC.pos.acc) L.circle(c, { radius: Math.min(LOC.pos.acc, 5000), stroke: false, fillColor: '#2563eb', fillOpacity: 0.12, interactive: false }).addTo(g);
    L.marker(c, { icon: L.divIcon({ html: '<div class="m-me"></div>', className: 'm-icon', iconSize: [16, 16], iconAnchor: [8, 8] }),
      interactive: false, zIndexOffset: 1000 }).addTo(g);
    g.addTo(M.map); LOC.layer = g;
  }
  function locSet(coords) {
    LOC.pos = { lat: coords.latitude, lon: coords.longitude, acc: coords.accuracy };
    locBtnUi(); locDraw();
    if (LOC.center && M.map) {
      LOC.center = false;
      M.map.setView([LOC.pos.lat, LOC.pos.lon], Math.max(M.map.getZoom(), 11));
    }
  }
  function locWatch() {
    if (LOC.watch != null || !navigator.geolocation) return;
    LOC.watch = navigator.geolocation.watchPosition(function (pos) { locSet(pos.coords); }, function (err) {
      if (err && err.code === 1) {
        locOff();
        mapMsg('Standortzugriff nicht erlaubt. Bitte in den Einstellungen des Handys für den Browser bzw. die App erlauben.', true);
      } else if (!LOC.pos) {
        locBtnUi();
        mapMsg('Standort konnte nicht ermittelt werden. Bitte erneut versuchen.', true);
      }
    }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 30000 });
  }
  function locPause() {
    if (LOC.watch != null && navigator.geolocation) navigator.geolocation.clearWatch(LOC.watch);
    LOC.watch = null;
  }
  function locOn(center) {
    if (!navigator.geolocation) { mapMsg('Dein Gerät stellt keinen Standort bereit.', true); return; }
    LOC.on = true; LOC.center = !!center; store(LOC_KEY, '1');
    if (LOC.pos) { locBtnUi(); locDraw(); if (center && M.map) { LOC.center = false; M.map.setView([LOC.pos.lat, LOC.pos.lon], Math.max(M.map.getZoom(), 11)); } }
    else locBtnUi('wait');
    locWatch();
  }
  function locOff() {
    LOC.on = false; LOC.center = false; store(LOC_KEY, '0');
    locPause(); locBtnUi(); locDraw();
  }
  // Beim ersten Aufbau der Karte: Punkt wieder einschalten, wenn er zuletzt an war und die Erlaubnis schon besteht
  // (so fragt das Handy beim Öffnen der Karte nie ungefragt nach dem Standort).
  function locInit() {
    if (LOC.on) { locDraw(); return; }
    if (load(LOC_KEY) !== '1' || !navigator.permissions || !navigator.permissions.query) return;
    navigator.permissions.query({ name: 'geolocation' }).then(function (r) {
      if (r.state === 'granted' && S.tab === 'map' && !LOC.on) locOn(false);
    }).catch(function () { /* still */ });
  }
  $('locateBtn').addEventListener('click', function () {
    if (LOC.on && LOC.pos && M.map) {
      // Punkt sichtbar, aber Karte woanders: erst hinschieben; liegt er schon in der Mitte, ausschalten.
      var c = M.map.latLngToContainerPoint([LOC.pos.lat, LOC.pos.lon]), size = M.map.getSize();
      if (Math.abs(c.x - size.x / 2) > 30 || Math.abs(c.y - size.y / 2) > 30) { M.map.setView([LOC.pos.lat, LOC.pos.lon], Math.max(M.map.getZoom(), 11)); return; }
      locOff(); return;
    }
    if (LOC.on) { locOff(); return; }
    mapMsg('');
    locOn(true);
  });

  $('nearMeBtn').addEventListener('click', function () {
    if (M.origin && M.origin.me) { clearOrigin(); return; }
    if (!navigator.geolocation) { mapMsg('Dein Gerät stellt keinen Standort bereit.', true); return; }
    var btn = this; btn.disabled = true; mapMsg('Standort wird ermittelt …');
    navigator.geolocation.getCurrentPosition(function (pos) {
      btn.disabled = false;
      if (!M.radius) { M.radius = 50; $('mapRadius').value = '50'; }
      $('mapCity').value = '';
      setOrigin({ me: true, lat: pos.coords.latitude, lon: pos.coords.longitude });
      locSet(pos.coords); if (!LOC.on) locOn(false); // gleicher blauer Punkt wie beim Standort-Knopf
    }, function (err) {
      btn.disabled = false;
      mapMsg(err && err.code === 1 ? 'Standortzugriff nicht erlaubt. Bitte in den Einstellungen des Handys für den Browser bzw. die App erlauben.'
        : 'Standort konnte nicht ermittelt werden. Bitte erneut versuchen.', true);
    }, { enableHighAccuracy: false, timeout: 15000, maximumAge: 300000 });
  });

  $('mapRadius').addEventListener('change', function () {
    M.radius = Number(this.value) || 0;
    if (M.origin && M.origin.me && !M.radius) { M.radius = 10; this.value = '10'; }
    if (M.origin) { M.fit = true; renderMap(); }
  });
  $('mapChips').addEventListener('click', function (ev) {
    var b = ev.target.closest('.chip'); if (!b) return;
    M.filter = b.getAttribute('data-f'); M.sel = null;
    Array.prototype.forEach.call(this.querySelectorAll('.chip'), function (c) { c.classList.toggle('active', c === b); });
    renderMap();
  });
  Array.prototype.forEach.call(document.querySelectorAll('#mapSeg .seg-btn'), function (b) {
    b.addEventListener('click', function () {
      M.mode = b.getAttribute('data-mode'); M.sel = null;
      Array.prototype.forEach.call(document.querySelectorAll('#mapSeg .seg-btn'), function (x) { x.classList.toggle('active', x === b); });
      fillMapCities(); renderMap();
    });
  });

  // ------------------------------------------------------------------ Benachrichtigungen
  function loadNotifs() {
    return call('notifications').then(function (n) {
      S.notifs = n || [];
      setBadge(S.notifs.filter(function (x) { return !x.ReadAt; }).length);
      renderNotifs();
    });
  }

  function notifText(msg) {
    // [[lead:ID|Name]] -> anklickbarer Name (nach dem Escapen, Steuerzeichen bleiben dabei erhalten)
    return esc(msg).replace(/\[\[lead:([^|\]]+)\|([^\]]*)\]\]/g, function (_, id, name) {
      return '<a href="#" class="leadlink" data-lead="' + id + '">' + name + '</a>';
    });
  }

  function renderNotifs() {
    if (!S.notifs) return;
    $('notifList').innerHTML = S.notifs.length ? S.notifs.map(function (n) {
      var leadAttr = (n.Type === 'lead_won' || n.Type === 'lead_no_owner') && n.RelatedId ? ' data-open-lead="' + esc(n.RelatedId) + '"' : '';
      return '<div class="notif' + (n.ReadAt ? '' : ' unread') + '" data-notif="' + esc(n.ID) + '"' + leadAttr + '><div class="notif-body">' + notifText(n.Message) +
        '<div class="when">' + esc(fmtDateTime(n.CreatedAt)) + '</div></div>' +
        '<button class="del" type="button" data-del="' + esc(n.ID) + '" aria-label="Mitteilung löschen">🗑</button></div>';
    }).join('') : '<div class="empty">Keine Mitteilungen.</div>';
  }

  function unreadCount() { return (S.notifs || []).filter(function (x) { return !x.ReadAt; }).length; }

  $('notifList').addEventListener('click', function (ev) {
    var del = ev.target.closest('[data-del]');
    if (del) {
      var delId = del.getAttribute('data-del');
      var before = S.notifs.slice();
      S.notifs = S.notifs.filter(function (x) { return x.ID !== delId; });
      renderNotifs(); setBadge(unreadCount());
      call('deleteNotification', [delId]).then(function () { toast('Mitteilung gelöscht (im Papierkorb)'); })
        .catch(function (e) { S.notifs = before; renderNotifs(); setBadge(unreadCount()); if (!e.auth) toast(e.message); });
      return;
    }
    var el = ev.target.closest('[data-notif]'); if (!el) return;
    var id = el.getAttribute('data-notif');
    var n = S.notifs.filter(function (x) { return x.ID === id; })[0];
    if (n && !n.ReadAt) {
      n.ReadAt = new Date().toISOString(); el.classList.remove('unread');
      setBadge(S.notifs.filter(function (x) { return !x.ReadAt; }).length);
      call('markNotificationRead', [id]).catch(function () { /* still */ });
    }
    var target = el.getAttribute('data-open-lead');
    if (target && !ev.target.closest('[data-lead]')) openLead(target);
  });
  $('readAllBtn').addEventListener('click', function () {
    (S.notifs || []).forEach(function (n) { if (!n.ReadAt) n.ReadAt = new Date().toISOString(); });
    renderNotifs(); setBadge(0);
    call('markAllNotificationsRead').catch(function (e) { if (!e.auth) toast(e.message); });
  });
  $('deleteAllBtn').addEventListener('click', function () {
    if (!S.notifs || !S.notifs.length) { toast('Keine Mitteilungen zum Löschen.'); return; }
    if (!window.confirm('Alle ' + S.notifs.length + ' Mitteilungen löschen? Sie landen im Papierkorb und lassen sich dort wiederherstellen.')) return;
    var before = S.notifs.slice();
    S.notifs = []; renderNotifs(); setBadge(0);
    call('deleteAllNotifications').then(function (r) { toast((r && r.deleted) + ' Mitteilungen gelöscht'); })
      .catch(function (e) { S.notifs = before; renderNotifs(); setBadge(unreadCount()); if (!e.auth) toast(e.message); });
  });

  // ------------------------------------------------------------------ Navigation
  var TITLES = { home: 'Nexus Ethica', leads: 'Leads', map: 'Karte', tasks: 'Aufgaben', notifs: 'Mitteilungen' };
  function switchTab(tab) {
    S.tab = tab;
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (b) { b.classList.toggle('active', b.getAttribute('data-tab') === tab); });
    ['home', 'leads', 'map', 'tasks', 'notifs'].forEach(function (t) { $('tab-' + t).classList.toggle('hidden', t !== tab); });
    $('viewTitle').textContent = TITLES[tab];
    $('appView').classList.toggle('is-home', tab === 'home');
    $('newLeadBtn').classList.toggle('hidden', tab !== 'leads');
    window.scrollTo(0, 0);
    if (tab === 'home') renderHome();
    if (tab === 'leads' && S.leadsView === 'stages') renderLeads(); // Breite/Höhe der Stufen-Seiten erst jetzt messbar
    if (tab === 'tasks') { if (S.tasks) renderTasks(); loadTasks().catch(function (e) { if (!e.auth) toast(e.message); }); }
    if (tab === 'notifs') { if (S.notifs) renderNotifs(); loadNotifs().catch(function (e) { if (!e.auth) toast(e.message); }); }
    if (tab !== 'map') locPause(); else if (LOC.on) locWatch();
    if (tab === 'map') {
      if (M.map) setTimeout(function () { M.map.invalidateSize(); }, 0);
      if (!M.data) loadMap().catch(function (e) { if (!e.auth) { $('mapPanel').innerHTML = '<div class="err">' + esc(e.message) + '</div>'; } });
    }
  }
  Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (b) {
    b.addEventListener('click', function () { switchTab(b.getAttribute('data-tab')); });
  });

  // Aktualisieren per Herunterziehen (ersetzt den früheren ↻-Knopf, 02.12.2026).
  // Greift nur auf den Hauptseiten, ganz oben, ohne offene Vollbild-Ansicht und nicht auf der Karte selbst.
  function refreshTab() {
    var p = S.tab === 'home' ? Promise.all([loadLeads(), loadTasks(), loadNotifs()]) : S.tab === 'tasks' ? loadTasks() : (S.tab === 'notifs' ? loadNotifs() : (S.tab === 'map' ? loadMap() : loadLeads()));
    return p.then(function () { toast('Aktualisiert'); }).catch(function (e) { if (!e.auth) toast(e.message); });
  }

  var PTR = { el: $('ptr'), y0: 0, x0: 0, pull: 0, active: false, busy: false, top: 0 };
  var PTR_MAX = 120, PTR_GO = 70;
  function ptrSet(pull, anim) {
    var e = PTR.el;
    e.classList.toggle('anim', !!anim);
    e.style.top = PTR.top + 'px';
    e.style.transform = 'translateY(' + (pull - 48) + 'px) rotate(' + Math.round(pull * 3) + 'deg)';
    e.style.opacity = pull > 0 ? Math.min(1, pull / PTR_GO) : 0;
    e.classList.toggle('ready', pull >= PTR_GO);
  }
  function ptrAllowed(target) {
    return !!S.token && !$('appView').classList.contains('hidden') && !openSheets.length && $('menu').classList.contains('hidden') &&
      window.scrollY <= 0 && !(target && target.closest && target.closest('.map-wrap, input, textarea, select'));
  }
  document.addEventListener('touchstart', function (ev) {
    if (PTR.busy || ev.touches.length !== 1 || !ptrAllowed(ev.target)) { PTR.active = false; return; }
    PTR.active = true; PTR.pull = 0;
    PTR.y0 = ev.touches[0].clientY; PTR.x0 = ev.touches[0].clientX;
    var bar = document.querySelector('#appView .topbar');
    PTR.top = bar ? bar.getBoundingClientRect().bottom : 0;
  }, { passive: true });
  document.addEventListener('touchmove', function (ev) {
    if (!PTR.active) return;
    var dy = ev.touches[0].clientY - PTR.y0, dx = ev.touches[0].clientX - PTR.x0;
    // Erst ab einigen Pixeln entscheiden; nach oben oder seitwärts (z. B. Filter-Chips) ist kein Aktualisieren.
    if (PTR.pull === 0) {
      if (Math.abs(dy) < 6 && Math.abs(dx) < 6) return;
      if (dy <= 0 || Math.abs(dx) > dy) { PTR.active = false; return; }
    }
    if (window.scrollY > 0) { PTR.active = false; PTR.pull = 0; ptrSet(0, true); return; }
    PTR.pull = Math.max(0.01, Math.min(PTR_MAX, dy * 0.5));
    if (ev.cancelable) ev.preventDefault();
    ptrSet(PTR.pull, false);
  }, { passive: false });
  function ptrEnd() {
    if (!PTR.active) return;
    PTR.active = false;
    if (PTR.pull < PTR_GO) { PTR.pull = 0; ptrSet(0, true); return; }
    PTR.busy = true;
    PTR.el.classList.add('busy');
    ptrSet(PTR_GO - 10, true);
    refreshTab().then(function () {
      PTR.busy = false; PTR.pull = 0;
      PTR.el.classList.remove('busy');
      ptrSet(0, true);
    });
  }
  document.addEventListener('touchend', ptrEnd);
  document.addEventListener('touchcancel', ptrEnd);

  // Konto-Menü
  $('avatarBtn').addEventListener('click', function (ev) { ev.stopPropagation(); $('menu').classList.toggle('hidden'); });
  document.addEventListener('click', function (ev) { if (!ev.target.closest('#menu')) $('menu').classList.add('hidden'); });
  $('openDesktop').addEventListener('click', function () { if (CFG.DESKTOP_URL) window.open(CFG.DESKTOP_URL, '_blank'); });
  $('logoutBtn').addEventListener('click', function () {
    var pt = load(PUSH_KEY);
    if (pt) { call('pushUnregister', [pt]).catch(function () { /* egal */ }); store(PUSH_KEY, null); } // H13: dieses Handy bekommt keine Pushes mehr
    call('logout').catch(function () { /* egal */ }); // Anfrage wird sofort mit dem aktuellen Token gebaut
    S.token = ''; store(TOKEN_KEY, null); store(LEADS_KEY, null);
    S.leads = []; S.tasks = null; S.notifs = null; S.me = null; M.data = null; M.origin = null; M.sel = null; M.fit = true;
    locPause(); LOC.on = false; LOC.pos = null; store(LOC_KEY, null);
    $('menu').classList.add('hidden');
    showLogin();
  });

  // ------------------------------------------------------------------ Nexi (virtueller Mitarbeiter, seit 01.12.2026)
  // Chat mit Nexi über die Schnittstelle („nexi“). Eingabe vorrangig per Sprache (Spracherkennung des Browsers),
  // Antwort schriftlich. Notizen und Aufgaben kommen als Vorschlag und werden erst nach „Speichern“ angelegt
  // (über addComment bzw. createTask). Das Gespräch gilt, bis Nexi geschlossen oder „Neues Gespräch“ getippt wird.
  var NX = { hist: [], busy: false, ctxId: '', ctxName: '', rec: null, recOn: false, baseText: '', gen: 0, dsJob: '', dsResume: null };
  var NX_IMG = 'icons/nexi.jpg';

  function nexiOpen() {
    var nxPos = openSheets.indexOf('nexiSheet');
    if (nxPos !== -1 && nxPos < openSheets.length - 1) {
      var above = openSheets.length - 1 - nxPos;
      openSheets.slice(nxPos + 1).forEach(function (id) { hideSheet(id); });
      skipPop = true; // history.go löst genau ein popstate aus, das hier nichts mehr schließen soll
      try { history.go(-above); } catch (e) { skipPop = false; }
      return;
    }
    var lead = $('leadSheet').classList.contains('open') ? S.currentLead : null;
    if (!NX.hist.length) {
      NX.ctxId = lead ? lead.ID : ''; NX.ctxName = lead ? fullName(lead) : '';
      $('nexiLog').innerHTML = '';
      nexiBot('Hallo ' + ((S.me && S.me.name) ? String(S.me.name).split(' ')[0] : '') + '! ' +
        (NX.ctxName ? 'Was möchtest du zu ' + NX.ctxName + ' wissen oder festhalten?' :
          'Frag mich etwas zu unseren Leads, Aufgaben, Deals oder Notizen, lass mich etwas im Web recherchieren – oder sag mir, welche Notiz oder Aufgabe ich vorbereiten soll.'));
    }
    nexiRenderCtx();
    openSheet('nexiSheet');
    nexiScroll();
  }
  function nexiReset() {
    nexiStopRec();
    // H13: Eine laufende Deep Search rechnet auf dem Server weiter; Nexi meldet sich per Push, wenn sie fertig ist.
    if (NX.dsJob) { call('deepSearchDetach', [NX.dsJob]).catch(function () { /* still */ }); NX.dsJob = ''; }
    NX.dsResume = null;
    NX.hist = []; NX.ctxId = ''; NX.ctxName = ''; NX.busy = false; NX.gen++; // laufende Deep Search verwerfen
    $('nexiLog').innerHTML = ''; $('nexiText').value = ''; nexiInputChanged();
  }
  function nexiRenderCtx() {
    $('nexiCtx').classList.toggle('hidden', !NX.ctxId);
    $('nexiCtxName').textContent = NX.ctxName ? 'Zu: ' + NX.ctxName : '';
  }
  function nexiScroll() { var log = $('nexiLog'); setTimeout(function () { log.scrollTop = log.scrollHeight; }, 30); }
  function nexiAdd(html) { var d = document.createElement('div'); d.innerHTML = html; var el = d.firstChild; $('nexiLog').appendChild(el); nexiScroll(); return el; }
  // Nexi schreibt Leads als [[lead:ID|Name]] (wie in den Mitteilungen) -> antippbarer Name, öffnet die Karteikarte.
  function nexiBot(text, cls, sources) {
    return nexiAdd('<div class="nx-msg bot' + (cls ? ' ' + cls : '') + '"><img src="' + NX_IMG + '" alt=""><div class="nx-bubble">' + notifText(text) +
      nexiSourcesHtml(sources) + '</div></div>');
  }
  // H11: Quellen aus der Websuche (nur echte Suchtreffer vom Server) als antippbare Links unter der Antwort.
  function nexiUrl(u) { u = String(u || ''); return /^https?:\/\//i.test(u) ? u : ''; }
  function nexiHost(u) { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return u; } }
  function nexiSourcesHtml(sources, numbered) {
    var list = (sources || []).filter(function (x) { return nexiUrl(x.url); });
    if (!list.length) return '';
    return '<div class="nx-src"><b>Quellen</b>' + list.map(function (x, i) {
      return '<a href="' + esc(x.url) + '" target="_blank" rel="noopener noreferrer">' + (numbered ? '<span class="nx-n">' + esc(x.n || (i + 1)) + '</span>' : '') +
        esc(x.title && x.title !== x.url ? x.title : nexiHost(x.url)) + ' <span class="muted">· ' + esc(nexiHost(x.url)) +
        (x.strand ? ' · Strang ' + esc(x.strand) : '') + '</span></a>';
    }).join('') + '</div>';
  }
  function nexiMe(text) { return nexiAdd('<div class="nx-msg me"><div class="nx-bubble">' + esc(text) + '</div></div>'); }
  function nexiInputChanged() {
    var ta = $('nexiText');
    ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 140) + 'px';
    $('nexiSend').disabled = NX.busy || !ta.value.trim();
  }

  function nexiSend() {
    var ta = $('nexiText'), text = ta.value.trim();
    if (!text || NX.busy) return;
    nexiStopRec();
    ta.value = ''; nexiInputChanged();
    nexiMe(text);
    NX.hist.push({ role: 'user', text: text });
    NX.busy = true; nexiInputChanged();
    var typing = nexiAdd('<div class="nx-msg bot"><img src="' + NX_IMG + '" alt=""><div class="nx-bubble nx-typing"><span></span><span></span><span></span></div></div>');
    var sentHist = NX.hist.slice();
    call('nexi', [sentHist, NX.ctxId || '']).then(function (res) {
      typing.remove();
      if (NX.hist.length < sentHist.length) return; // Gespräch inzwischen zurückgesetzt
      NX.busy = false; nexiInputChanged();
      var reply = String((res && res.reply) || '').trim();
      var srcs = (res && res.sources) || [];
      // Quellen-Links bleiben im Verlauf, damit Nexi sie später z. B. in eine Notiz übernehmen kann.
      NX.hist.push({ role: 'assistant', text: reply + (srcs.length ? '\n\nQuellen: ' + srcs.map(function (x) { return x.url; }).join(' ') : '') });
      nexiBot(reply, '', srcs);
      // H12: Nach einer Websuche Aktionsleiste unter der Antwort (Notiz, E-Mail, Kopieren, Teilen).
      var sc = res && res.searchChoice;
      if (srcs.length || (sc && sc.webDone)) {
        var q = (sc && sc.question) || text;
        nexiActions({ kind: 'Websuche', question: q, leadId: (sc && sc.leadId) || NX.ctxId || '', leadName: (sc && sc.leadName) || NX.ctxName || '',
          note: nexiPlain(reply) + (srcs.length ? '\n\nQuellen: ' + srcs.map(function (x) { return x.url; }).join(' ') : ''),
          share: nexiShareText(q, nexiPlain(reply), [], srcs) });
      }
      ((res && res.proposals) || []).forEach(nexiProposal);
      if (sc) nexiChoice(sc);
    }).catch(function (e) {
      typing.remove();
      NX.busy = false; nexiInputChanged();
      NX.hist.pop();
      if (!e.auth) { nexiBot(e.message + ' Deine Nachricht steht wieder im Eingabefeld.', 'err'); ta.value = text; nexiInputChanged(); }
    });
  }

  function nexiProposal(p) {
    if (p.type === 'nexmail') return nexiMailDraft(p);
    if (p.type === 'meeting') return nexiMeetingDraft(p);
    if (p.type === 'meetchange') return nexiMeetingChange(p);
    if (p.type === 'mail') return nexiMailTo(p.to);
    if (p.type === 'hiddenfact') return nexiHfProposal(p);
    if (p.type === 'deepsearch') return nexiDsOffer(p);
    if (p.type === 'deepsearch_start') return nexiDeepSearch(p.question, p.mode, p.leadId, p.leadName, p.costs);
    if (p.type === 'taskdone') return nexiTaskDone(p);
    if (p.type === 'nexreply') return nexiReplyDraft(p);
    if (p.type === 'nextrash') return nexiTrashCard(p);
    if (p.type === 'booklink') return nexiBookLink(p);
    if (p.type === 'newlead') return nexiNewLead(p);
    if (p.type === 'availability') return nexiAvailability(p);
    var el;
    if (p.type === 'note') {
      el = nexiAdd('<div class="nx-prop"><h4>Notiz für ' + esc(p.leadName) + (p.company ? ' · ' + esc(p.company) : '') + '</h4>' +
        '<textarea class="nx-f-text">' + esc(p.text) + '</textarea>' +
        '<div class="hf-btns"><button class="btn small nx-save" type="button">Speichern</button><button class="btn small ghost nx-drop" type="button">Verwerfen</button></div></div>');
    } else if (p.type === 'task') {
      var users = S.users.length ? S.users : [{ name: p.assignedTo }];
      el = nexiAdd('<div class="nx-prop"><h4>Aufgabe' + ((p.leads || []).length ? ' · ' + esc(p.leads.map(function (l) { return l.name; }).join(', ')) : '') + '</h4>' +
        '<textarea class="nx-f-text">' + esc(p.text) + '</textarea>' +
        '<div class="row2"><input class="nx-f-date" type="date" value="' + esc(p.deadline || '') + '" aria-label="Fällig am">' +
        '<select class="nx-f-who" aria-label="Zuständig">' + users.map(function (u) {
          return '<option value="' + esc(u.name) + '"' + (u.name === p.assignedTo ? ' selected' : '') + '>' + esc(u.name) + '</option>';
        }).join('') + '</select></div>' +
        '<div class="hf-btns"><button class="btn small nx-save" type="button">Speichern</button><button class="btn small ghost nx-drop" type="button">Verwerfen</button></div></div>');
    } else if (p.type === 'update') {
      // H10: Kontaktdaten direkt im Feld des Leads – Vorschau „alt → neu“, gespeichert erst nach Bestätigung.
      el = nexiAdd('<div class="nx-prop"><h4>Kontaktdaten · ' + esc(p.leadName) + (p.company ? ' · ' + esc(p.company) : '') + '</h4>' +
        (p.changes || []).map(function (c) {
          return '<div class="nx-chg"><div class="nx-chg-l">' + esc(c.label) + '</div>' +
            '<div class="nx-chg-old">' + (c.old ? esc(c.old) : '<i>bisher leer</i>') + '</div>' +
            '<div class="nx-chg-new">→ ' + esc(c['new']) + '</div></div>';
        }).join('') +
        ((p.changes || []).some(function (c) { return c.old; }) ? '<div class="small muted">Vorhandene Werte werden überschrieben.</div>' : '') +
        '<div class="hf-btns"><button class="btn small nx-save" type="button">Übernehmen</button><button class="btn small ghost nx-drop" type="button">Verwerfen</button></div></div>');
    } else return;
    var kind = p.type === 'note' ? 'Notiz' : (p.type === 'task' ? 'Aufgabe' : 'Kontaktdaten-Änderung');
    el.querySelector('.nx-drop').addEventListener('click', function () {
      el.classList.add('discarded');
      el.querySelector('.hf-btns').outerHTML = '<div class="small muted">Verworfen</div>';
      Array.prototype.forEach.call(el.querySelectorAll('textarea,input,select'), function (f) { f.disabled = true; });
      NX.hist.push({ role: 'user', text: '[Hinweis der App: Der Nutzer hat den Vorschlag verworfen: ' + kind + '.]' });
    });
    if (p.type === 'update') {
      el.querySelector('.nx-save').addEventListener('click', function () {
        var btn = this; btn.disabled = true;
        call('updateLeadFields', [p.leadId, p.values || {}]).then(function (saved) {
          el.querySelector('.hf-btns').outerHTML = '<div class="done">✓ Gespeichert</div>';
          NX.hist.push({ role: 'user', text: '[Hinweis der App: Kontaktdaten bei ' + p.leadName + ' wurden gespeichert: ' +
            (p.changes || []).map(function (c) { return c.label + ' = ' + c['new']; }).join('; ') + ']' });
          toast('Kontaktdaten gespeichert');
          nexiAfterSave(p, saved);
        }).catch(function (e) { btn.disabled = false; if (!e.auth) toast(e.message); });
      });
      return;
    }
    el.querySelector('.nx-save').addEventListener('click', function () {
      var btn = this, text = el.querySelector('.nx-f-text').value.trim();
      if (!text) { el.querySelector('.nx-f-text').focus(); return; }
      btn.disabled = true;
      var req = p.type === 'note' ? call('addComment', [p.leadId, text]) : call('createTask', [{
        Text: text, Deadline: el.querySelector('.nx-f-date').value, AssignedTo: el.querySelector('.nx-f-who').value,
        LeadIds: (p.leads || []).map(function (l) { return l.id; }) }]);
      req.then(function (saved) {
        Array.prototype.forEach.call(el.querySelectorAll('textarea,input,select'), function (f) { f.disabled = true; });
        el.querySelector('.hf-btns').outerHTML = '<div class="done">✓ Gespeichert</div>';
        NX.hist.push({ role: 'user', text: '[Hinweis der App: ' + (p.type === 'note' ? 'Notiz bei ' + p.leadName : 'Aufgabe') + ' wurde gespeichert: „' + text + '“]' });
        toast(p.type === 'note' ? 'Notiz gespeichert' : 'Aufgabe angelegt');
        nexiAfterSave(p, saved);
      }).catch(function (e) { btn.disabled = false; if (!e.auth) toast(e.message); });
    });
  }

  // H21 (04.12.2026): Aufgabe abhaken bzw. wieder öffnen – Karte, gespeichert erst nach Tippen.
  function nexiTaskDone(p) {
    var due = p.deadline ? ' · fällig ' + p.deadline.split('-').reverse().join('.') : '';
    var el = nexiAdd('<div class="nx-prop"><h4>' + (p.done ? 'Aufgabe erledigt?' : 'Aufgabe wieder öffnen?') +
      ((p.leads || []).length ? ' · ' + esc(p.leads.map(function (l) { return l.name; }).join(', ')) : '') + '</h4>' +
      '<div>' + esc(p.text) + '</div>' +
      '<div class="small muted">' + esc(p.assignedTo || '') + esc(due) + '</div>' +
      '<div class="hf-btns"><button class="btn small nx-save" type="button">' + (p.done ? '✓ Erledigt' : 'Wieder öffnen') + '</button>' +
      '<button class="btn small ghost nx-drop" type="button">Verwerfen</button></div></div>');
    nexiDropBtn(el, p.done ? 'Aufgabe abhaken' : 'Aufgabe wieder öffnen');
    el.querySelector('.nx-save').addEventListener('click', function () {
      var btn = this; btn.disabled = true;
      call('setTaskStatus', [p.taskId, p.done]).then(function () {
        nexiLock(el, '<div class="done">' + (p.done ? '✓ Erledigt' : '✓ Wieder offen') + '</div>');
        NX.hist.push({ role: 'user', text: '[Hinweis der App: Aufgabe „' + p.text + '“ wurde ' + (p.done ? 'als erledigt abgehakt' : 'wieder geöffnet') + '.]' });
        toast(p.done ? 'Aufgabe erledigt' : 'Aufgabe wieder offen');
        if (S.tasks) S.tasks.forEach(function (t) { if (String(t.ID) === p.taskId) t.Status = p.done ? 'Done' : 'Open'; });
        nexiAfterSave(p);
      }).catch(function (e) { btn.disabled = false; if (!e.auth) toast(e.message); });
    });
  }

  // H24 (08.12.2026): Buchungslink (öffentlich oder persönlich) mit Kopieren/Teilen.
  function nexiBookLink(p) {
    var el = nexiAdd('<div class="nx-prop nx-out"><h4>' + (p.personal ? 'Persönlicher Buchungslink' : 'Öffentlicher Buchungslink') +
      (p.guestName ? ' · für ' + esc(p.guestName) : '') + '</h4>' +
      '<div class="nx-ro"><a href="' + esc(p.url) + '" target="_blank" rel="noopener">' + esc(p.url) + '</a></div>' +
      '<div class="small muted">' + esc((p.types || []).join(' oder ')) + ' · mit ' + esc((p.hosts || []).join(', ')) +
      (p.personal ? ' · einmal nutzbar, gültig bis ' + esc(p.validUntil) : ' · dauerhaft gültig') + '</div>' +
      '<div class="hf-btns"><button class="btn small nx-copy" type="button">Kopieren</button>' +
      (navigator.share ? '<button class="btn small ghost nx-share" type="button">Teilen</button>' : '') + '</div></div>');
    el.querySelector('.nx-copy').addEventListener('click', function () {
      nexiCopy(p.url).then(function () { toast('Link kopiert'); }, function (e) { toast(e.message); });
    });
    var sh = el.querySelector('.nx-share');
    if (sh) sh.addEventListener('click', function () {
      navigator.share({ title: 'Termin buchen · Nexus Ethica', url: p.url }).catch(function () { /* abgebrochen */ });
    });
  }

  // H25 (14.12.2026): eigene Verfügbarkeit für Buchungslinks und Terminvorschläge – „bisher → neu“, gespeichert erst nach Tippen.
  function nexiAvailability(p) {
    var el = nexiAdd('<div class="nx-prop"><h4>Meine Verfügbarkeit · ' + esc(p.timezoneLabel || '') + '</h4>' +
      (p.changes || []).map(function (c) {
        return '<div class="nx-chg"><div class="nx-chg-l">' + esc(c.field) + '</div>' +
          (c.old ? '<div class="nx-chg-old">' + esc(c.old) + '</div>' : '') +
          (c['new'] ? '<div class="nx-chg-new">→ ' + esc(c['new']) + '</div>' : '<div class="nx-chg-new">→ entfernt</div>') + '</div>';
      }).join('') +
      '<details class="small"><summary>Neue Wochenregel ansehen</summary><div class="muted">' + (p.week || []).map(esc).join('<br>') +
      ((p.blocks || []).length ? '<br><br>Einmalig nicht buchbar:<br>' + p.blocks.map(esc).join('<br>') : '') + '</div></details>' +
      ((p.affected || []).length ? '<div class="small" style="margin-top:6px">⚠️ Bereits gebucht, bleibt bestehen:<br>' + p.affected.map(esc).join('<br>') + '</div>' : '') +
      '<div class="small muted">Gilt für deine Buchungslinks und Nexis Terminvorschläge.</div>' +
      '<div class="hf-btns"><button class="btn small nx-save" type="button">Übernehmen</button><button class="btn small ghost nx-drop" type="button">Verwerfen</button></div></div>');
    nexiDropBtn(el, 'Verfügbarkeit ändern');
    el.querySelector('.nx-save').addEventListener('click', function () {
      var btn = this; btn.disabled = true;
      call('setAvailability', [p.value || {}]).then(function (r) {
        nexiLock(el, '<div class="done">✓ Gespeichert</div>');
        NX.hist.push({ role: 'user', text: '[Hinweis der App: Verfügbarkeit wurde gespeichert: ' + ((r && r.week) || p.week || []).join('; ') +
          (((r && r.blocks) || []).length ? '; einmalig nicht buchbar: ' + r.blocks.join('; ') : '') + ']' });
        toast('Verfügbarkeit gespeichert');
      }).catch(function (e) { btn.disabled = false; if (!e.auth) toast(e.message); });
    });
  }

  // H24: neuer Lead aus dem Chat (z. B. nach einer Buchung) – bearbeitbar, angelegt erst nach Tippen.
  function nexiNewLead(p) {
    var l = p.lead || {};
    function f(cls, label, val, type) {
      return '<div><label class="nx-l">' + label + '</label><input class="' + cls + '" type="' + (type || 'text') + '" autocomplete="off" value="' + esc(val || '') + '"></div>';
    }
    var el = nexiAdd('<div class="nx-prop"><h4>Neuer Lead</h4>' +
      '<div class="row2">' + f('nl-first', 'Vorname', l.FirstName) + f('nl-last', 'Nachname', l.LastName) + '</div>' +
      '<div class="row2">' + f('nl-comp', 'Firma', l.Company) + f('nl-pos', 'Position', l.Position) + '</div>' +
      f('nl-mail', 'E-Mail', l.Email, 'email') +
      (l.Phone ? f('nl-phone', 'Telefon', l.Phone, 'tel') : '') +
      '<label class="nx-l">Erste Notiz</label><textarea class="nl-note">' + esc(l.Note || '') + '</textarea>' +
      '<div class="small muted">Owner: du · Stufe: erste Pipeline-Stufe</div>' +
      '<div class="hf-btns"><button class="btn small nx-save" type="button">Lead anlegen</button><button class="btn small ghost nx-drop" type="button">Verwerfen</button></div></div>');
    nexiDropBtn(el, 'Neuer Lead');
    el.querySelector('.nx-save').addEventListener('click', function () {
      var q = function (c) { var x = el.querySelector('.' + c); return x ? x.value.trim() : ''; };
      var phone = q('nl-phone');
      var input = { FirstName: q('nl-first'), LastName: q('nl-last'), Company: q('nl-comp'), Position: q('nl-pos'), Email: q('nl-mail'),
        Phone: phone, PhoneCountry: phone ? phoneCountry(phone) : '', LinkedIn: l.LinkedIn || '', Note: q('nl-note') };
      if (!input.FirstName && !input.LastName) { toast('Bitte mindestens Vor- oder Nachnamen eingeben.'); return; }
      var btn = this; btn.disabled = true;
      call('createLead', [input]).then(function (res) {
        var name = (input.FirstName + ' ' + input.LastName).trim();
        nexiLock(el, '<div class="done">✓ Lead angelegt: <a href="#" class="leadlink" data-lead="' + esc(res.ID) + '">' + esc(name) + '</a></div>');
        NX.hist.push({ role: 'user', text: '[Hinweis der App: Lead [[lead:' + res.ID + '|' + name + ']] wurde angelegt.]' });
        toast('Lead angelegt');
        loadLeads();
      }).catch(function (e) { btn.disabled = false; if (!e.auth) toast(e.message); });
    });
  }

  // H20: Nexi sendet aus seinem eigenen Postfach (nexi@) bzw. legt Termine in seinem Kalender an – erst nach Tippen.
  function nexiLock(el, msg) {
    Array.prototype.forEach.call(el.querySelectorAll('textarea,input,select,button'), function (f) { f.disabled = true; });
    var b = el.querySelector('.hf-btns'); if (b) b.outerHTML = msg;
  }
  function nexiDropBtn(el, kind) {
    el.querySelector('.nx-drop').addEventListener('click', function () {
      el.classList.add('discarded');
      nexiLock(el, '<div class="small muted">Verworfen</div>');
      NX.hist.push({ role: 'user', text: '[Hinweis der App: Der Nutzer hat den Entwurf verworfen: ' + kind + '.]' });
    });
  }
  function nexiAfterOut(leadId) {
    if (!leadId) return;
    var row = S.leads.filter(function (x) { return x.ID === leadId; })[0];
    if (row) { row.commentsCount = (row.commentsCount || 0) + 1; row.UpdatedAt = new Date().toISOString(); row.InteractionStatus = 'hot'; renderLeads(); }
    nexiRefreshLead(leadId);
  }
  function nexiMailDraft(p) {
    var el = nexiAdd('<div class="nx-prop nx-out"><h4>E-Mail von Nexi' + (p.leadName ? ' · ' + esc(p.leadName) + (p.company ? ' · ' + esc(p.company) : '') : '') + '</h4>' +
      '<div class="small muted nx-from">Von ' + esc(p.from || 'nexi@nexus-ethica.com') + ' · Antworten gehen an Nexi, du bist in Kopie.</div>' +
      '<label class="nx-l">An</label><input class="nx-f-to" type="text" inputmode="email" autocomplete="off" value="' + esc((p.to || []).join(', ')) + '">' +
      '<label class="nx-l">Kopie</label><input class="nx-f-cc" type="text" inputmode="email" autocomplete="off" value="' + esc((p.cc || []).join(', ')) + '">' +
      '<label class="nx-l">Betreff</label><input class="nx-f-subj" type="text" value="' + esc(p.subject || '') + '">' +
      '<label class="nx-l">Text</label><textarea class="nx-f-body" rows="9">' + esc(p.body || '') + '</textarea>' +
      '<div class="nx-sig small muted">' + esc(p.signature || '') + '</div>' +
      '<div class="hf-btns"><button class="btn small nx-save" type="button">Senden</button><button class="btn small ghost nx-drop" type="button">Verwerfen</button></div></div>');
    nexiDropBtn(el, 'E-Mail');
    el.querySelector('.nx-save').addEventListener('click', function () {
      var btn = this;
      var input = { to: el.querySelector('.nx-f-to').value, cc: el.querySelector('.nx-f-cc').value, subject: el.querySelector('.nx-f-subj').value.trim(),
        body: el.querySelector('.nx-f-body').value.trim(), language: p.language || 'de', leadId: p.leadId || '' };
      if (!input.to.trim()) { el.querySelector('.nx-f-to').focus(); return; }
      if (!input.subject) { el.querySelector('.nx-f-subj').focus(); return; }
      if (!input.body) { el.querySelector('.nx-f-body').focus(); return; }
      btn.disabled = true; btn.textContent = 'Sende …';
      call('nexiSendMail', [input]).then(function (r) {
        nexiLock(el, '<div class="done">✓ Gesendet an ' + esc((r.to || []).join(', ')) + '</div>');
        NX.hist.push({ role: 'user', text: '[Hinweis der App: Nexi hat die E-Mail gesendet an ' + (r.to || []).join(', ') + (r.cc && r.cc.length ? ' (Kopie ' + r.cc.join(', ') + ')' : '') +
          ', Betreff „' + input.subject + '“' + (r.noteSaved ? '; Notiz beim Lead angelegt' : '') + '.]' });
        toast('E-Mail gesendet');
        nexiAfterOut(r.noteSaved ? r.leadId : '');
      }).catch(function (e) { btn.disabled = false; btn.textContent = 'Senden'; if (!e.auth) toast(e.message); });
    });
  }
  // H22 (04.12.2026): Antwort im Verlauf aus Nexis Postfach – Empfänger wie bei „Allen antworten“, Senden erst nach Tippen.
  function nexiReplyDraft(p) {
    var el = nexiAdd('<div class="nx-prop nx-out"><h4>Antwort von Nexi' + (p.leadName ? ' · ' + esc(p.leadName) + (p.company ? ' · ' + esc(p.company) : '') : '') + '</h4>' +
      '<div class="small muted nx-from">Im Verlauf „' + esc(p.subject || '') + '“ · auf die Mail von ' + esc((p.inReplyTo && p.inReplyTo.from) || '') +
        ((p.inReplyTo && p.inReplyTo.date) ? ' vom ' + esc(p.inReplyTo.date) : '') + '</div>' +
      '<label class="nx-l">An (' + (p.replyAll ? 'allen antworten' : 'nur Absender') + ')</label><div class="nx-ro">' + esc((p.to || []).join(', ')) + '</div>' +
      '<label class="nx-l">Kopie</label><input class="nx-f-cc" type="text" inputmode="email" autocomplete="off" value="' + esc((p.cc || []).join(', ')) + '">' +
      '<label class="nx-l">Text</label><textarea class="nx-f-body" rows="9">' + esc(p.body || '') + '</textarea>' +
      '<div class="nx-sig small muted">' + esc(p.signature || '') + '</div>' +
      '<div class="hf-btns"><button class="btn small nx-save" type="button">Senden</button><button class="btn small ghost nx-drop" type="button">Verwerfen</button></div></div>');
    nexiDropBtn(el, 'Antwort');
    el.querySelector('.nx-save').addEventListener('click', function () {
      var btn = this;
      var input = { threadId: p.threadId, replyAll: p.replyAll, cc: el.querySelector('.nx-f-cc').value,
        body: el.querySelector('.nx-f-body').value.trim(), language: p.language || 'de', leadId: p.leadId || '' };
      if (!input.body) { el.querySelector('.nx-f-body').focus(); return; }
      btn.disabled = true; btn.textContent = 'Sende …';
      call('nexiReplyMail', [input]).then(function (r) {
        nexiLock(el, '<div class="done">✓ Antwort gesendet an ' + esc((r.to || []).join(', ')) + '</div>');
        NX.hist.push({ role: 'user', text: '[Hinweis der App: Nexi hat im Verlauf „' + (r.subject || p.subject) + '“ geantwortet an ' + (r.to || []).join(', ') +
          (r.noteSaved ? '; Notiz beim Lead angelegt' : '') + '.]' });
        toast('Antwort gesendet');
        nexiAfterOut(r.noteSaved ? r.leadId : '');
      }).catch(function (e) { btn.disabled = false; btn.textContent = 'Senden'; if (!e.auth) toast(e.message); });
    });
  }
  // H22: Mail oder Verlauf in den Papierkorb (30 Tage wiederherstellbar) – erst nach Tippen.
  function nexiTrashCard(p) {
    var what = p.scope === 'message' ? 'Diese Nachricht' : (p.messages > 1 ? 'Diesen Verlauf (' + p.messages + ' Nachrichten)' : 'Diese E-Mail');
    var el = nexiAdd('<div class="nx-prop"><h4>In den Papierkorb?</h4>' +
      '<div><b>' + esc(p.subject || '') + '</b></div>' +
      '<div class="small muted">' + esc(p.from || '') + (p.date ? ' · ' + esc(p.date) : '') + '</div>' +
      '<div class="small muted">' + what + ' wird in Nexis Papierkorb gelegt und ist dort 30 Tage wiederherstellbar.</div>' +
      '<div class="hf-btns"><button class="btn small nx-save" type="button">In den Papierkorb</button><button class="btn small ghost nx-drop" type="button">Verwerfen</button></div></div>');
    nexiDropBtn(el, 'Papierkorb');
    el.querySelector('.nx-save').addEventListener('click', function () {
      var btn = this; btn.disabled = true;
      call('nexiTrashMail', [{ threadId: p.threadId, messageId: p.messageId || '' }]).then(function () {
        nexiLock(el, '<div class="done">✓ Im Papierkorb</div>');
        NX.hist.push({ role: 'user', text: '[Hinweis der App: ' + (p.scope === 'message' ? 'Nachricht' : 'Verlauf') + ' „' + p.subject + '“ liegt jetzt im Papierkorb.]' });
        toast('In den Papierkorb gelegt');
      }).catch(function (e) { btn.disabled = false; if (!e.auth) toast(e.message); });
    });
  }
  function nexiMeetingDraft(p) {
    var durs = [15, 30, 45, 60, 90, 120];
    if (durs.indexOf(Number(p.duration)) === -1) durs.push(Number(p.duration));
    durs.sort(function (a, b) { return a - b; });
    var notes = [];
    if (p.warning) notes.push('⚠️ ' + esc(p.warning));
    if ((p.conflicts || []).length) notes.push('⚠️ Laut Kalender belegt: ' + esc(p.conflicts.join(', ')));
    if ((p.notVisible || []).length) notes.push('Kalender nicht sichtbar: ' + esc(p.notVisible.join(', ')));
    // H20c: Serie (wiederkehrender Termin) – Rhythmus kommt von Nexi, das Ende ist hier änderbar
    var r = p.repeat, ser = '';
    if (r) {
      ser = '<div class="nx-series"><div class="nx-l">Wiederholung</div><div class="nx-ser-lbl">🔁 ' + esc(p.seriesLabel || '') + '</div>' +
        ((p.seriesDates || []).length ? '<div class="small muted">Erste Termine: ' + esc(p.seriesDates.join(' · ')) + '</div>' : '') +
        (r.until ? '<label class="nx-l">Letzter Termin spätestens am</label><input class="nx-f-until" type="date" value="' + esc(r.until) + '">'
          : r.count ? '<label class="nx-l">Anzahl Termine</label><input class="nx-f-count" type="number" inputmode="numeric" min="2" max="260" value="' + esc(String(r.count)) + '">'
          : '<div class="small"><b>Ohne Ende</b></div>') +
        ((p.seriesHints || []).length ? '<div class="small muted">' + esc(p.seriesHints.join(' ')) + '</div>' : '') +
        '<div class="small muted">Feiertage werden nicht ausgelassen. Konflikte geprüft für die ersten 4 Termine.</div></div>';
    }
    var el = nexiAdd('<div class="nx-prop nx-out"><h4>' + (r ? 'Terminserie' : 'Termin') + (p.leadName ? ' · ' + esc(p.leadName) + (p.company ? ' · ' + esc(p.company) : '') : '') + '</h4>' +
      '<div class="small muted nx-from">Einladung von ' + esc(p.from || 'nexi@nexus-ethica.com') + ' an alle Teilnehmenden.</div>' +
      '<label class="nx-l">Titel</label><input class="nx-f-title" type="text" value="' + esc(p.title || '') + '">' +
      '<div class="row2"><div><label class="nx-l">' + (r ? 'Erster Termin' : 'Datum') + '</label><input class="nx-f-date" type="date" value="' + esc(p.date || '') + '"></div>' +
      '<div><label class="nx-l">Beginn</label><input class="nx-f-time" type="time" step="300" value="' + esc(p.time || '') + '"></div></div>' +
      '<div class="row2"><div><label class="nx-l">Dauer</label><select class="nx-f-dur">' + durs.map(function (d) {
        return '<option value="' + d + '"' + (d === Number(p.duration) ? ' selected' : '') + '>' + d + ' Min.</option>';
      }).join('') + '</select></div>' +
      '<label class="nx-chk"><input class="nx-f-meet" type="checkbox"' + (p.meet !== false ? ' checked' : '') + '> Google-Meet-Link</label></div>' + ser +
      '<label class="nx-l">Teilnehmende</label><input class="nx-f-att" type="text" inputmode="email" autocomplete="off" value="' + esc((p.attendees || []).join(', ')) + '">' +
      '<label class="nx-l">Ort (optional)</label><input class="nx-f-loc" type="text" value="' + esc(p.location || '') + '">' +
      '<label class="nx-l">Beschreibung</label><textarea class="nx-f-desc" rows="3">' + esc(p.description || '') + '</textarea>' +
      (notes.length ? '<div class="nx-warn">' + notes.join('<br>') + '</div>' : '') +
      '<div class="hf-btns"><button class="btn small nx-save" type="button">' + (r ? 'Serie anlegen und einladen' : 'Termin anlegen und einladen') + '</button><button class="btn small ghost nx-drop" type="button">Verwerfen</button></div></div>');
    nexiDropBtn(el, r ? 'Terminserie' : 'Termin');
    el.querySelector('.nx-save').addEventListener('click', function () {
      var btn = this, label0 = btn.textContent;
      var input = { title: el.querySelector('.nx-f-title').value.trim(), date: el.querySelector('.nx-f-date').value, time: el.querySelector('.nx-f-time').value,
        duration: Number(el.querySelector('.nx-f-dur').value), meet: el.querySelector('.nx-f-meet').checked, attendees: el.querySelector('.nx-f-att').value,
        location: el.querySelector('.nx-f-loc').value.trim(), description: el.querySelector('.nx-f-desc').value.trim(), leadId: p.leadId || '' };
      if (!input.title) { el.querySelector('.nx-f-title').focus(); return; }
      if (!input.date) { el.querySelector('.nx-f-date').focus(); return; }
      if (!input.time) { el.querySelector('.nx-f-time').focus(); return; }
      input.start = input.date + 'T' + input.time;
      if (r) {
        input.repeat = JSON.parse(JSON.stringify(r));
        var fu = el.querySelector('.nx-f-until'), fc = el.querySelector('.nx-f-count');
        if (fu) { if (!fu.value) { fu.focus(); return; } input.repeat.until = fu.value; }
        if (fc) { var cnt = parseInt(fc.value, 10); if (!(cnt >= 2 && cnt <= 260)) { fc.focus(); return; } input.repeat.count = cnt; }
      }
      btn.disabled = true; btn.textContent = 'Lege an …';
      call('nexiCreateMeeting', [input]).then(function (res) {
        nexiLock(el, '<div class="done">✓ ' + (res.series ? 'Serie angelegt: ' + esc(res.seriesLabel) : 'Termin angelegt: ' + esc(res.label)) + '</div>' +
          (res.meetLink ? '<div class="small"><a href="' + esc(nexiUrl(res.meetLink)) + '" target="_blank" rel="noopener noreferrer">Meet-Link öffnen</a></div>' : ''));
        NX.hist.push({ role: 'user', text: '[Hinweis der App: ' + (res.series ? 'Terminserie angelegt und Einladungen verschickt: „' + input.title + '“, ' + res.seriesLabel
          : 'Termin angelegt und Einladungen verschickt: „' + input.title + '“, ' + res.label) +
          ', Teilnehmende ' + (res.attendees || []).join(', ') + (res.meetLink ? ', Meet ' + res.meetLink : '') + (res.noteSaved ? '; Notiz beim Lead angelegt' : '') + '.]' });
        toast(res.series ? 'Serie angelegt' : 'Termin angelegt');
        nexiAfterOut(res.noteSaved ? res.leadId : '');
      }).catch(function (e) { btn.disabled = false; btn.textContent = label0; if (!e.auth) toast(e.message); });
    });
  }

  // H20b: von Nexi angelegten Termin ändern oder absagen (Karte „alt → neu“, erst nach Tippen)
  function nexiMeetingChange(p) {
    var head = (p.leadName ? ' · ' + esc(p.leadName) + (p.company ? ' · ' + esc(p.company) : '') : '');
    // H20c: Umfang bei Serien – nur dieser Termin oder ganze Serie
    var series = p.scope === 'series', one = p.scope === 'single';
    var scopeTag = series ? '<div class="nx-scope">🔁 Ganze Serie</div>' : (one ? '<div class="nx-scope">Nur dieser Termin der Serie</div>' : '');
    var what = series ? 'Serie' : (one ? 'Termin der Serie' : 'Termin');
    var old = '<div class="nx-old"><div class="nx-l">Bisher</div><div><b>' + esc(p.oldTitle || '') + '</b></div><div>' + esc(p.oldLabel || '') + '</div>' +
      '<div class="small muted">' + esc((p.oldAttendees || []).join(', ')) + (p.requestedByName ? ' · beauftragt von ' + esc(p.requestedByName) : '') + '</div></div>';
    var chg = (p.changes || []).length ? '<div class="nx-chglist">' + p.changes.map(function (c) {
      return '<div><span class="nx-l">' + esc(c.field) + '</span> ' + (c.old ? '<s>' + esc(c.old) + '</s> ' : '') + (c.new ? '<b>' + esc(c.new) + '</b>' : '') + '</div>';
    }).join('') + '</div>' : '';
    var notes = [];
    if (p.warning) notes.push('⚠️ ' + esc(p.warning));
    if ((p.conflicts || []).length) notes.push('⚠️ Laut Kalender belegt: ' + esc(p.conflicts.join(', ')));
    if ((p.notVisible || []).length) notes.push('Kalender nicht sichtbar: ' + esc(p.notVisible.join(', ')));
    var el;
    if (p.cancel) {
      el = nexiAdd('<div class="nx-prop nx-out"><h4>' + what + ' absagen' + head + '</h4>' + scopeTag + old +
        '<div class="small muted nx-from">Google schickt allen Teilnehmenden eine Absage von nexi@nexus-ethica.com.</div>' +
        (p.cancelHint ? '<div class="nx-warn">' + esc(p.cancelHint) + '</div>' : '') +
        '<label class="nx-l">Grund (nur für die Notiz beim Lead, optional)</label><textarea class="nx-f-note" rows="2">' + esc(p.note || '') + '</textarea>' +
        '<div class="hf-btns"><button class="btn small nx-save" type="button">' + (series ? 'Ganze Serie absagen' : 'Termin absagen') + '</button><button class="btn small ghost nx-drop" type="button">Verwerfen</button></div></div>');
    } else {
      var durs = [15, 30, 45, 60, 90, 120];
      if (durs.indexOf(Number(p.duration)) === -1) durs.push(Number(p.duration));
      durs.sort(function (a, b) { return a - b; });
      el = nexiAdd('<div class="nx-prop nx-out"><h4>' + what + ' ändern' + head + '</h4>' + scopeTag + old + chg +
        (p.seriesLabel && !series && !one ? '<div class="nx-series"><div class="nx-l">Wird zur Serie</div><div class="nx-ser-lbl">🔁 ' + esc(p.seriesLabel) + '</div>' +
          '<div class="small muted">Feiertage werden nicht ausgelassen. Konflikte geprüft für die ersten 4 Termine.</div></div>' : '') +
        ((p.seriesHints || []).length ? '<div class="small muted">' + esc(p.seriesHints.join(' ')) + '</div>' : '') +
        '<div class="small muted nx-from">Google benachrichtigt alle Teilnehmenden über die Änderung.</div>' +
        '<label class="nx-l">Titel</label><input class="nx-f-title" type="text" value="' + esc(p.title || '') + '">' +
        (series
          ? '<input class="nx-f-date" type="hidden" value="' + esc(p.date || '') + '"><label class="nx-l">Uhrzeit (alle Termine)</label><input class="nx-f-time" type="time" step="300" value="' + esc(p.time || '') + '">'
          : '<div class="row2"><div><label class="nx-l">Datum</label><input class="nx-f-date" type="date" value="' + esc(p.date || '') + '"></div>' +
            '<div><label class="nx-l">Beginn</label><input class="nx-f-time" type="time" step="300" value="' + esc(p.time || '') + '"></div></div>') +
        '<div class="row2"><div><label class="nx-l">Dauer</label><select class="nx-f-dur">' + durs.map(function (d) {
          return '<option value="' + d + '"' + (d === Number(p.duration) ? ' selected' : '') + '>' + d + ' Min.</option>';
        }).join('') + '</select></div>' +
        '<label class="nx-chk"><input class="nx-f-meet" type="checkbox"' + (p.meet ? ' checked' : '') + '> Google-Meet-Link</label></div>' +
        '<label class="nx-l">Teilnehmende</label><input class="nx-f-att" type="text" inputmode="email" autocomplete="off" value="' + esc((p.attendees || []).join(', ')) + '">' +
        '<label class="nx-l">Ort (optional)</label><input class="nx-f-loc" type="text" value="' + esc(p.location || '') + '">' +
        '<label class="nx-l">Grund (kommt in die Terminbeschreibung, optional)</label><textarea class="nx-f-note" rows="2">' + esc(p.note || '') + '</textarea>' +
        (notes.length ? '<div class="nx-warn">' + notes.join('<br>') + '</div>' : '') +
        '<div class="hf-btns"><button class="btn small nx-save" type="button">' + (series ? 'Serie ändern und benachrichtigen' : 'Änderung speichern und benachrichtigen') + '</button><button class="btn small ghost nx-drop" type="button">Verwerfen</button></div></div>');
    }
    nexiDropBtn(el, (p.cancel ? 'Absage' : 'Änderung') + (series ? ' der ganzen Serie' : (one ? ' eines Termins der Serie' : ' des Termins')));
    el.querySelector('.nx-save').addEventListener('click', function () {
      var btn = this, label0 = btn.textContent;
      var input = { eventId: p.eventId, cancel: !!p.cancel, note: el.querySelector('.nx-f-note').value.trim(), leadId: p.leadId || '',
        scope: p.scope || '', repeat: p.repeat || null, endSeriesOn: p.endSeriesOn || '' };
      if (!p.cancel) {
        input.title = el.querySelector('.nx-f-title').value.trim();
        input.date = el.querySelector('.nx-f-date').value; input.time = el.querySelector('.nx-f-time').value;
        input.duration = Number(el.querySelector('.nx-f-dur').value); input.meet = el.querySelector('.nx-f-meet').checked;
        input.attendees = el.querySelector('.nx-f-att').value; input.location = el.querySelector('.nx-f-loc').value.trim();
        if (!input.title) { el.querySelector('.nx-f-title').focus(); return; }
        if (!input.date) { el.querySelector('.nx-f-date').focus(); return; }
        if (!input.time) { el.querySelector('.nx-f-time').focus(); return; }
        input.start = input.date + 'T' + input.time;
      }
      btn.disabled = true; btn.textContent = p.cancel ? 'Sage ab …' : 'Speichere …';
      call('nexiChangeMeeting', [input]).then(function (r) {
        var msg = (r.cancelled ? '✓ ' + what + ' abgesagt: ' : '✓ ' + what + ' geändert: ') + esc(r.label);
        nexiLock(el, '<div class="done">' + msg + '</div>' +
          (r.meetLink && !r.cancelled ? '<div class="small"><a href="' + esc(nexiUrl(r.meetLink)) + '" target="_blank" rel="noopener noreferrer">Meet-Link öffnen</a></div>' : ''));
        NX.hist.push({ role: 'user', text: '[Hinweis der App: ' + (r.cancelled ? what + ' abgesagt' : what + ' geändert (' + (r.changes || []).map(function (c) { return c.field; }).join(', ') + ')') +
          ': „' + (r.title || p.oldTitle) + '“, ' + r.label + '; Google hat die Teilnehmenden benachrichtigt' + (r.noteSaved ? '; Notiz beim Lead angelegt' : '') + '.]' });
        toast(what + (r.cancelled ? ' abgesagt' : ' geändert'));
        nexiAfterOut(r.noteSaved ? r.leadId : '');
      }).catch(function (e) { btn.disabled = false; btn.textContent = label0; if (!e.auth) toast(e.message); });
    });
  }

  // H11: Hidden-Fact-Vorschläge zu einem Lead (Recherche wie in der Karteikarte, Vorschläge liegen schon am Lead).
  function nexiHfProposal(p) {
    var cands = p.candidates || [];
    var el = nexiAdd('<div class="nx-prop"><h4>Hidden Fact · ' + esc(p.leadName) + (p.company ? ' · ' + esc(p.company) : '') + '</h4>' +
      (cands.length ? cands.map(function (c, i) {
        var url = nexiUrl(c.sourceUrl);
        return '<div class="nx-hf-cand" data-i="' + i + '"><div class="nx-hf-fact">' + esc(c.fact) + '</div>' +
          (c.opener ? '<div class="small"><b>Gesprächseinstieg:</b> ' + esc(c.opener) + '</div>' : '') +
          '<div class="small muted">' + (url ? 'Quelle: <a href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + esc(c.sourceTitle || nexiHost(url)) + '</a>' : 'ohne Quelle') +
          (c.certainty !== 'sicher' ? ' · nicht eindeutig belegt' : '') + '</div>' +
          '<button class="btn small nx-take" type="button">Übernehmen</button></div>';
      }).join('') + (p.current ? '<div class="small muted">Übernehmen ersetzt den bisherigen Hidden Fact.</div>' : '') +
        '<div class="hf-btns"><button class="btn small ghost nx-drop" type="button">Alle verwerfen</button></div>'
      : '<div class="small muted">Keine belastbaren Hidden Facts gefunden.' + (p.notice ? ' ' + esc(p.notice) : '') + '</div>') + '</div>');
    if (!cands.length) return;
    function lock(msg) {
      Array.prototype.forEach.call(el.querySelectorAll('button'), function (b) { b.disabled = true; });
      var btns = el.querySelector('.hf-btns'); if (btns) btns.outerHTML = msg;
    }
    Array.prototype.forEach.call(el.querySelectorAll('.nx-take'), function (btn) {
      btn.addEventListener('click', function () {
        var c = cands[Number(btn.parentNode.getAttribute('data-i'))];
        btn.disabled = true;
        call('applyHiddenFact', [p.leadId, c.fact, c.opener, nexiUrl(c.sourceUrl), c.sourceTitle || '', 'take']).then(function () {
          btn.parentNode.classList.add('taken');
          btn.outerHTML = '<div class="done">✓ Übernommen</div>';
          lock('');
          NX.hist.push({ role: 'user', text: '[Hinweis der App: Hidden Fact bei ' + p.leadName + ' übernommen: „' + c.fact + '“]' });
          toast('Hidden Fact übernommen');
          nexiRefreshLead(p.leadId);
        }).catch(function (e) { btn.disabled = false; if (!e.auth) toast(e.message); });
      });
    });
    el.querySelector('.nx-drop').addEventListener('click', function () {
      var b = this; b.disabled = true;
      call('discardHiddenFactCandidates', [p.leadId]).then(function () {
        el.classList.add('discarded'); lock('<div class="small muted">Verworfen</div>');
        NX.hist.push({ role: 'user', text: '[Hinweis der App: Der Nutzer hat die Hidden-Fact-Vorschläge zu ' + p.leadName + ' verworfen.]' });
        nexiRefreshLead(p.leadId);
      }).catch(function (e) { b.disabled = false; if (!e.auth) toast(e.message); });
    });
  }
  function nexiRefreshLead(id) {
    var cur = S.currentLead;
    if (cur && cur.ID === id && $('leadSheet').classList.contains('open')) {
      call('lead', [id]).then(function (l) { S.currentLead = l; renderLead(); }).catch(function () { /* still */ });
    }
  }

  // H11b: Auswahlbox direkt im Chat – Standardsuche / Deep Search / Extra Deep Search, jeweils mit Kosten.
  // Erscheint nach jeder Websuche von Nexi oder wenn er eine Deep Search anbietet. Gestartet wird erst nach Tippen.
  function nexiDsOffer(p) { // ältere Antworten (Karte „deepsearch“) wie die neue Auswahlbox behandeln
    nexiChoice({ question: p.question, recommended: p.mode, webDone: false, leadId: p.leadId, leadName: p.leadName, costs: p.costs, tavily: p.tavily });
  }
  function nexiChoice(o) {
    var c = o.costs || {}, tv = o.tavily || {}, rec = o.recommended === 'gross' ? 'gross' : 'standard';
    // Nur die jüngste Auswahlbox ist aktiv.
    Array.prototype.forEach.call(document.querySelectorAll('#nexiLog .nx-choice:not(.closed)'), function (old) {
      old.classList.add('closed'); Array.prototype.forEach.call(old.querySelectorAll('button,textarea'), function (x) { x.disabled = true; });
    });
    function opt(mode, label, price, sub) {
      return '<button class="nx-opt' + (mode === rec ? ' rec' : '') + '" data-mode="' + mode + '" type="button"><span class="nx-opt-l">' + esc(label) +
        (mode === rec ? ' <span class="nx-opt-tag">empfohlen</span>' : '') + '</span><span class="nx-opt-p">' + esc(price) + '</span>' +
        (sub ? '<span class="nx-opt-s">' + esc(sub) + '</span>' : '') + '</button>';
    }
    var cs = c.standard || {}, cg = c.gross || {}, cw = c.web || {};
    var el = nexiAdd('<div class="nx-prop nx-choice"><h4>Wie gründlich soll ich suchen?' + (o.leadName ? ' · ' + esc(o.leadName) : '') + '</h4>' +
      '<textarea class="nx-f-text nx-choice-q" rows="2" aria-label="Recherchefrage">' + esc(o.question || '') + '</textarea>' +
      opt('web', o.webDone ? 'Standardsuche reicht' : 'Standardsuche', o.webDone ? 'erledigt' : (cw.price || 'wenige Cent'),
        o.webDone ? 'Die Antwort oben kommt aus der normalen Websuche.' : 'Schnelle Websuche mit Quellen') +
      opt('standard', cs.label || 'Deep Search', cs.price || '', 'Zwei Suchstränge, Abgleich, ' + (cs.tavily || '') + ', ' + (cs.duration || '')) +
      opt('gross', cg.label || 'Extra Deep Search', cg.price || '', 'Mehr Teilfragen plus Gegenprüfung, ' + (cg.tavily || '') + ', ' + (cg.duration || '')) +
      '<div class="small muted">Kosten sind Schätzungen.' + (tv.configured ? ' Tavily diesen Monat: ' + esc(tv.used) + ' von ' + esc(tv.limit) + ' Credits.' : '') + '</div></div>');
    Array.prototype.forEach.call(el.querySelectorAll('.nx-opt'), function (b) {
      b.addEventListener('click', function () {
        var mode = b.getAttribute('data-mode'), q = el.querySelector('textarea').value.trim();
        if (!q && !(mode === 'web' && o.webDone)) { el.querySelector('textarea').focus(); return; }
        el.classList.add('closed');
        Array.prototype.forEach.call(el.querySelectorAll('button,textarea'), function (x) { x.disabled = true; });
        b.classList.add('chosen');
        if (mode === 'web') {
          if (o.webDone) { NX.hist.push({ role: 'user', text: '[Hinweis der App: Der Nutzer hat „Standardsuche reicht“ gewählt.]' }); return; }
          $('nexiText').value = 'Bitte mit der Standardsuche im Web recherchieren: ' + q; nexiInputChanged(); nexiSend(); return;
        }
        var label = mode === 'gross' ? (cg.label || 'Extra Deep Search') : (cs.label || 'Deep Search');
        NX.hist.push({ role: 'user', text: '[Hinweis der App: Der Nutzer hat die ' + label + ' gestartet: „' + q + '“]' });
        nexiDeepSearch(q, mode, o.leadId, o.leadName, c);
      });
    });
  }

  // H11: Deep Search ausführen. Schritte: deepSearchStart (Plan) → deepSearchStep (Suche) → deepSearchStep (Abgleich).
  // Jeder Schritt ist eine eigene Anfrage; bei einem Fehler lässt sich ab dem letzten Stand weitermachen.
  function nexiDeepSearch(question, mode, leadId, leadName, costs) {
    var gen = NX.gen, job = null, k = (costs || {})[mode] || {};
    var label = mode === 'gross' ? 'Extra Deep Search' : 'Deep Search';
    var el = nexiAdd('<div class="nx-prop nx-ds-run"><h4>' + label + ' läuft</h4>' +
      '<div class="nx-ds-q">' + esc(question) + '</div>' +
      '<div class="hf-wait nx-ds-wait"><div class="mini-spin"></div><div class="nx-ds-step">Plane die Recherche …</div></div>' +
      '<div class="nx-ds-plan small"></div>' +
      '<div class="small muted">Dauer ' + esc(k.duration || 'einige Minuten') + '. Du kannst währenddessen weiter mit mir schreiben oder die App schließen – dann melde ich mich, sobald ich fertig bin.</div></div>');
    function setStep(t) { var x = el.querySelector('.nx-ds-step'); if (x) x.textContent = t; }
    function fail(e) {
      if (gen !== NX.gen || e.auth) return;
      var box = el.querySelector('.nx-ds-wait');
      box.outerHTML = '<div class="nx-ds-err"><div class="small" style="color:var(--ne-danger)">' + esc(e.message) + '</div>' +
        '<div class="hf-btns"><button class="btn small nx-retry" type="button">Erneut versuchen</button></div></div>';
      function retry() {
        NX.dsResume = null;
        var errBox = el.querySelector('.nx-ds-err');
        if (!errBox) return;
        errBox.outerHTML = '<div class="hf-wait nx-ds-wait"><div class="mini-spin"></div><div class="nx-ds-step">Setze fort …</div></div>';
        run();
      }
      el.querySelector('.nx-retry').addEventListener('click', retry);
      // H13: War die App kurz im Hintergrund (Verbindung unterbrochen), beim Zurückkommen automatisch fortsetzen.
      if (job) NX.dsResume = retry;
    }
    function show(st) {
      job = st;
      if (st.jobId && !st.done) NX.dsJob = st.jobId;
      if (st.plan && st.plan.length && !el.querySelector('.nx-ds-plan').innerHTML) {
        el.querySelector('.nx-ds-plan').innerHTML = '<b>Teilfragen</b><ol>' + st.plan.map(function (q) { return '<li>' + esc(q) + '</li>'; }).join('') + '</ol>';
      }
      setStep(st.step || '');
      nexiScroll();
    }
    function next() {
      if (gen !== NX.gen) return;
      if (job && job.done) { finish(job.result); return; }
      // H13: Rechnet der Server im Hintergrund weiter (App war geschlossen), nur alle paar Sekunden nachfragen.
      var wait = job && job.bg ? 5000 : 0;
      setTimeout(function () {
        if (gen !== NX.gen) return;
        call('deepSearchStep', [job.jobId]).then(function (st) { if (gen !== NX.gen) return; show(st); next(); }).catch(fail);
      }, wait);
    }
    function run() {
      if (job) { next(); return; }
      call('deepSearchStart', [question, mode, leadId || '']).then(function (st) { if (gen !== NX.gen) return; show(st); next(); }).catch(fail);
    }
    function finish(r) {
      if (!r) { fail(new Error('Das Ergebnis ist nicht mehr verfügbar.')); return; }
      el.remove();
      NX.dsJob = ''; NX.dsResume = null;
      nexiDsShow(r);
    }
    run();
  }
  // Ergebnis einer Deep Search im Chat zeigen (auch nach Antippen der Push-Mitteilung „fertig“, H13).
  function nexiDsShow(r) {
    nexiDsResult(r);
    NX.hist.push({ role: 'assistant', text: r.histText || r.summary || '' });
    if (r.findings && r.findings.length) {
      var label = r.mode === 'gross' ? 'Extra Deep Search' : 'Deep Search';
      nexiActions({ kind: label, question: r.question, leadId: r.leadId || NX.ctxId || '', leadName: r.leadName || NX.ctxName || '',
        note: r.note || (r.summary + '\n\nQuellen: ' + (r.sources || []).map(function (x) { return x.url; }).join(' ')),
        share: nexiShareText(r.question, r.summary, r.findings, r.sources, r) });
      var ask = 'Du kannst das Ergebnis unten als Notiz speichern, per E-Mail senden, kopieren oder teilen.';
      nexiBot(ask); NX.hist.push({ role: 'assistant', text: ask });
    }
  }

  // H12: Aktionsleiste unter Suchergebnissen – Als Notiz (Lead wählbar), Per E-Mail, Kopieren (für WhatsApp), Teilen.
  // r = { kind, question, leadId, leadName, note (Notiztext), share: { wa (mit *fett*), plain } }
  function nexiPlain(t) { return String(t || '').replace(/\[\[lead:[^|\]]+\|([^\]]*)\]\]/g, '$1').trim(); }
  function nexiShareText(question, summary, findings, sources, r) {
    var rate = { gesichert: 'gesichert', hinweis: 'Hinweis', umstritten: 'umstritten' };
    function build(b) {
      var B = function (x) { return b ? '*' + x + '*' : x; };
      var t = [B('Nexi-Recherche: ' + question), '', summary];
      if ((findings || []).length) {
        t.push('', B('Befunde'));
        findings.forEach(function (f) { t.push('• ' + f.title + ' (' + (rate[f.rating] || f.rating) + '): ' + f.text + ((f.refs || []).length ? ' [' + f.refs.join('][') + ']' : '')); });
      }
      if (r && r.contradictions) t.push('', B('Widersprüche:') + ' ' + r.contradictions);
      if (r && r.gaps) t.push('', B('Offene Punkte:') + ' ' + r.gaps);
      var src = (sources || []).filter(function (x) { return nexiUrl(x.url); });
      if (src.length) {
        t.push('', B('Quellen'));
        src.forEach(function (x, i) { t.push((x.n || (i + 1)) + '. ' + (x.title && x.title !== x.url ? x.title + ' – ' : '') + x.url); });
      }
      return t.join('\n');
    }
    return { wa: build(true), plain: build(false) };
  }
  function nexiCopy(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text);
    return new Promise(function (ok, no) {
      var ta = document.createElement('textarea'); ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
      document.body.appendChild(ta); ta.select(); ta.setSelectionRange(0, text.length);
      var done = false; try { done = document.execCommand('copy'); } catch (e) { done = false; }
      document.body.removeChild(ta); if (done) ok(); else no(new Error('Kopieren nicht möglich.'));
    });
  }
  function nexiLeadEmails() {
    var out = [];
    (S.leads || []).forEach(function (l) { if (l.Email) out.push({ email: String(l.Email), label: fullName(l) + (l.Company ? ' · ' + l.Company : '') }); });
    return out;
  }
  function nexiActions(r) {
    var canShare = !!navigator.share;
    var el = nexiAdd('<div class="nx-prop nx-act"><h4>Ergebnis verwenden · ' + esc(r.kind) + '</h4>' +
      '<div class="nx-act-btns">' +
      '<button class="nx-ab" data-a="note" type="button">📝 Als Notiz</button>' +
      '<button class="nx-ab" data-a="mail" type="button">✉️ Per E-Mail</button>' +
      '<button class="nx-ab" data-a="copy" type="button">📋 Kopieren</button>' +
      (canShare ? '<button class="nx-ab" data-a="share" type="button">↗︎ Teilen</button>' : '') +
      '</div><div class="nx-act-panel"></div></div>');
    el._nx = r;
    var panel = el.querySelector('.nx-act-panel');
    function setActive(a) {
      Array.prototype.forEach.call(el.querySelectorAll('.nx-ab'), function (b) { b.classList.toggle('on', b.getAttribute('data-a') === a); });
    }
    el.querySelector('[data-a=copy]').addEventListener('click', function () {
      nexiCopy(r.share.wa).then(function () { toast('Kopiert – z. B. in WhatsApp einfügen'); }, function (e) { toast(e.message); });
    });
    if (canShare) el.querySelector('[data-a=share]').addEventListener('click', function () {
      navigator.share({ title: 'Nexi-Recherche: ' + r.question, text: r.share.wa }).catch(function () { /* abgebrochen */ });
    });
    el.querySelector('[data-a=note]').addEventListener('click', function () { setActive('note'); notePanel(); });
    el.querySelector('[data-a=mail]').addEventListener('click', function () { setActive('mail'); mailPanel(''); });
    el._mail = function (to) { setActive('mail'); mailPanel(to); };

    function notePanel() {
      if (r.leadId) {
        panel.innerHTML = '';
        nexiProposal({ type: 'note', leadId: r.leadId, leadName: r.leadName, company: '', text: r.note });
        panel.innerHTML = '<div class="small muted">Notizvorschlag für ' + esc(r.leadName || 'den Lead') + ' steht unten bereit. <a href="#" class="nx-other">Anderen Lead wählen</a></div>';
        panel.querySelector('.nx-other').addEventListener('click', function (ev) { ev.preventDefault(); pick(); });
        return;
      }
      pick();
    }
    function pick() {
      panel.innerHTML = '<input class="nx-f-lead" type="search" placeholder="Lead suchen (Name oder Firma) …" aria-label="Lead suchen"><div class="nx-lead-hits"></div>';
      var inp = panel.querySelector('input'), hits = panel.querySelector('.nx-lead-hits');
      function show() {
        var q = inp.value.trim().toLowerCase();
        if (q.length < 2) { hits.innerHTML = '<div class="small muted">Mindestens 2 Buchstaben eingeben.</div>'; return; }
        var list = (S.leads || []).filter(function (l) { return (fullName(l) + ' ' + (l.Company || '')).toLowerCase().indexOf(q) !== -1; }).slice(0, 6);
        hits.innerHTML = list.length ? list.map(function (l) {
          return '<button class="nx-hit" type="button" data-id="' + esc(l.ID) + '"><b>' + esc(fullName(l)) + '</b>' + (l.Company ? ' <span class="muted">· ' + esc(l.Company) + '</span>' : '') + '</button>';
        }).join('') : '<div class="small muted">Kein Lead gefunden.</div>';
        Array.prototype.forEach.call(hits.querySelectorAll('.nx-hit'), function (b) {
          b.addEventListener('click', function () {
            var l = S.leads.filter(function (x) { return x.ID === b.getAttribute('data-id'); })[0];
            r.leadId = l.ID; r.leadName = fullName(l);
            notePanel();
          });
        });
      }
      inp.addEventListener('input', show); show(); inp.focus();
    }
    function mailPanel(to) {
      var me = (S.me && S.me.email) || '';
      var opts = nexiLeadEmails();
      var leadMail = r.leadId ? ((S.leads || []).filter(function (x) { return x.ID === r.leadId; })[0] || {}).Email : '';
      panel.innerHTML = '<input class="nx-f-to" type="email" inputmode="email" autocomplete="email" list="nxMailList" placeholder="E-Mail-Adresse(n), mit Komma getrennt" value="' + esc(to || me) + '" aria-label="Empfänger">' +
        '<datalist id="nxMailList">' + opts.map(function (o) { return '<option value="' + esc(o.email) + '">' + esc(o.label) + '</option>'; }).join('') + '</datalist>' +
        '<div class="nx-chips">' + (me ? '<button class="nx-chip" type="button" data-v="' + esc(me) + '">An mich</button>' : '') +
        (leadMail ? '<button class="nx-chip" type="button" data-v="' + esc(leadMail) + '">An ' + esc(r.leadName) + '</button>' : '') + '</div>' +
        '<input class="nx-f-subj" type="text" value="' + esc(('Nexi-Recherche: ' + r.question).slice(0, 200)) + '" aria-label="Betreff">' +
        '<div class="small muted">Antworten gehen an dich' + (me ? ' (' + esc(me) + ')' : '') + '.</div>' +
        '<div class="hf-btns"><button class="btn small nx-send" type="button">Senden</button><button class="btn small ghost nx-cancel" type="button">Abbrechen</button></div>';
      Array.prototype.forEach.call(panel.querySelectorAll('.nx-chip'), function (c) {
        c.addEventListener('click', function () { panel.querySelector('.nx-f-to').value = c.getAttribute('data-v'); });
      });
      panel.querySelector('.nx-cancel').addEventListener('click', function () { panel.innerHTML = ''; setActive(''); });
      panel.querySelector('.nx-send').addEventListener('click', function () {
        var b = this, toV = panel.querySelector('.nx-f-to').value.trim(), subj = panel.querySelector('.nx-f-subj').value.trim();
        if (!toV) { panel.querySelector('.nx-f-to').focus(); return; }
        b.disabled = true;
        call('sendResultMail', [toV, subj, r.share.plain]).then(function (res) {
          var list = (res && res.to) || [toV];
          panel.innerHTML = '<div class="done">✓ Gesendet an ' + esc(list.join(', ')) + '</div>';
          setActive('');
          NX.hist.push({ role: 'user', text: '[Hinweis der App: Ergebnis per E-Mail gesendet an ' + list.join(', ') + '.]' });
          toast('E-Mail gesendet');
        }).catch(function (e) { b.disabled = false; if (!e.auth) toast(e.message); });
      });
      if (!to) panel.querySelector('.nx-f-to').select();
    }
  }
  // Von Nexi (propose_email): E-Mail-Formular der jüngsten Ergebnisleiste öffnen.
  function nexiMailTo(to) {
    var bars = document.querySelectorAll('#nexiLog .nx-act');
    var last = bars[bars.length - 1];
    if (!last || !last._mail) { nexiBot('Ich finde kein Suchergebnis zum Versenden. Frag mich zuerst etwas, dann kann ich es mailen.'); return; }
    last._mail(String(to || ''));
    last.scrollIntoView({ block: 'nearest' });
  }

  function nexiDsResult(r) {
    var rate = { gesichert: 'gesichert', hinweis: 'Hinweis', umstritten: 'umstritten' };
    function refs(list) { return (list || []).length ? ' <span class="nx-refs">[' + list.map(esc).join('][') + ']</span>' : ''; }
    nexiAdd('<div class="nx-prop nx-ds-res"><h4>Ergebnis · ' + (r.mode === 'gross' ? 'Extra Deep Search' : 'Deep Search') + (r.leadName ? ' · ' + esc(r.leadName) : '') + '</h4>' +
      '<div class="nx-ds-q">' + esc(r.question) + '</div>' +
      (r.reading ? '<div class="small muted">Verstanden als: ' + esc(r.reading) + '</div>' : '') +
      '<p class="nx-ds-sum">' + esc(r.summary) + '</p>' +
      (r.findings || []).map(function (f) {
        return '<div class="nx-ds-f"><div class="nx-ds-ft"><span class="nx-rate ' + esc(f.rating) + '">' + esc(rate[f.rating] || f.rating) + '</span> ' + esc(f.title) + '</div>' +
          '<div>' + esc(f.text) + refs(f.refs) + '</div></div>';
      }).join('') +
      (r.contradictions ? '<div class="nx-ds-x"><b>Widersprüche:</b> ' + esc(r.contradictions) + '</div>' : '') +
      (r.gaps ? '<div class="nx-ds-x"><b>Offene Punkte:</b> ' + esc(r.gaps) + '</div>' : '') +
      (r.relevance ? '<div class="nx-ds-x"><b>Relevanz für Nexus Ethica:</b> ' + esc(r.relevance) + '</div>' : '') +
      ((r.notices || []).length ? '<div class="small muted">' + r.notices.map(esc).join(' ') + '</div>' : '') +
      nexiSourcesHtml(r.sources, true) + '</div>');
  }

  // Nach dem Speichern Liste, Aufgaben und ggf. die offene Karteikarte auffrischen.
  function nexiAfterSave(p, saved) {
    var cur = S.currentLead, leadOpen = $('leadSheet').classList.contains('open');
    if (p.type === 'note') {
      var row = S.leads.filter(function (x) { return x.ID === p.leadId; })[0];
      if (row) { row.commentsCount = (row.commentsCount || 0) + 1; row.UpdatedAt = new Date().toISOString(); row.InteractionStatus = 'hot'; renderLeads(); }
      if (cur && cur.ID === p.leadId && saved) {
        cur.comments = [saved].concat(cur.comments || []);
        if (leadOpen && $('ldComments')) $('ldComments').innerHTML = commentsHtml(cur.comments);
      }
    } else if (p.type === 'update') {
      var lr = S.leads.filter(function (x) { return x.ID === p.leadId; })[0];
      if (lr && saved) {
        ['Position', 'Company', 'Email', 'Phone', 'HomeCity'].forEach(function (k) { if (saved[k] !== undefined) lr[k] = saved[k]; });
        lr.UpdatedAt = new Date().toISOString(); renderLeads();
      }
      if (cur && leadOpen && cur.ID === p.leadId) {
        call('lead', [cur.ID]).then(function (l) { S.currentLead = l; renderLead(); }).catch(function () { /* still */ });
      }
    } else {
      if (S.tasks || S.tab === 'tasks') loadTasks().catch(function () { /* still */ });
      if (cur && leadOpen && (p.leads || []).some(function (l) { return l.id === cur.ID; })) {
        call('lead', [cur.ID]).then(function (l) { S.currentLead = l; renderLead(); }).catch(function () { /* still */ });
      }
    }
  }

  // Spracheingabe über die Spracherkennung des Browsers. Der erkannte Text landet im Eingabefeld und kann vor dem
  // Senden korrigiert werden. Wo sie fehlt oder blockiert ist: Hinweis auf die Mikrofontaste der Tastatur.
  var SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  function nexiHint(msg) { var h = $('nexiHint'); h.textContent = msg || ''; h.classList.toggle('hidden', !msg); }
  function nexiMicUi() {
    $('nexiMic').classList.toggle('rec', NX.recOn);
    $('nexiMicLabel').textContent = NX.recOn ? 'Zuhören … tippen zum Beenden' : 'Sprechen';
  }
  function nexiStopRec() {
    if (NX.rec && NX.recOn) { try { NX.rec.stop(); } catch (e) { /* egal */ } }
    NX.recOn = false; nexiMicUi();
  }
  function nexiNoSpeech(why) {
    nexiStopRec();
    nexiHint((why ? why + ' ' : '') + 'Nutze die Mikrofontaste deiner Tastatur zum Diktieren.');
    $('nexiText').focus();
  }
  function nexiToggleMic() {
    if (NX.recOn) { nexiStopRec(); return; }
    if (!SpeechRec) { nexiNoSpeech('Spracheingabe wird hier nicht unterstützt.'); return; }
    nexiHint('');
    var rec = new SpeechRec();
    rec.lang = 'de-DE'; rec.continuous = true; rec.interimResults = true;
    var ta = $('nexiText');
    NX.baseText = ta.value.trim() ? ta.value.trim() + ' ' : '';
    rec.onresult = function (ev) {
      var finalT = '', interim = '';
      for (var i = 0; i < ev.results.length; i++) {
        if (ev.results[i].isFinal) finalT += ev.results[i][0].transcript; else interim += ev.results[i][0].transcript;
      }
      ta.value = NX.baseText + finalT + interim;
      nexiInputChanged();
    };
    rec.onerror = function (ev) {
      if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') nexiNoSpeech('Kein Zugriff auf das Mikrofon.');
      else if (ev.error === 'no-speech') nexiHint('Ich habe nichts gehört. Tippe noch einmal auf „Sprechen“.');
      else if (ev.error !== 'aborted') nexiNoSpeech('Spracheingabe hat nicht geklappt.');
    };
    rec.onend = function () { if (NX.rec === rec) { NX.recOn = false; nexiMicUi(); } };
    NX.rec = rec;
    try { rec.start(); NX.recOn = true; nexiMicUi(); } catch (e) { nexiNoSpeech('Spracheingabe hat nicht geklappt.'); }
  }

  Array.prototype.forEach.call(document.querySelectorAll('[data-nexi]'), function (b) { b.addEventListener('click', nexiOpen); });
  $('nexiSend').addEventListener('click', nexiSend);
  $('nexiText').addEventListener('input', nexiInputChanged);
  $('nexiText').addEventListener('keydown', function (ev) {
    if (ev.key === 'Enter' && !ev.shiftKey && !('ontouchstart' in window)) { ev.preventDefault(); nexiSend(); }
  });
  $('nexiMic').addEventListener('click', nexiToggleMic);
  // Startbildschirm: Mikrofon neben „Nexi fragen“ öffnet den Chat und startet gleich die Spracheingabe.
  $('homeNexiMic').addEventListener('click', function () { nexiOpen(); if (!NX.recOn) nexiToggleMic(); });
  $('nexiNew').addEventListener('click', function () { nexiReset(); nexiOpen(); });
  $('nexiCtxClear').addEventListener('click', function () {
    NX.ctxId = ''; NX.ctxName = ''; nexiRenderCtx();
    NX.hist.push({ role: 'user', text: '[Hinweis der App: Kein Lead mehr vorausgewählt.]' });
  });


  // ------------------------------------------------------------------ Mitteilungen von Nexi (H13, seit 02.12.2026)
  // Push über Firebase Cloud Messaging. Firebase wird erst geladen, wenn Mitteilungen eingeschaltet sind oder werden.
  // Antippen einer Mitteilung öffnet den Chat mit Nexi; seine Nachricht (Volltext vom Server) steht dort als erste Zeile.
  var FB_VER = '10.12.2';
  var pushOpened = {};
  function pushSupported() { return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window; }
  function pushStandalone() { return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true; }
  function pushIsIos() { return /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); }
  function pushReady() { return !!(CFG.FIREBASE && CFG.FIREBASE.apiKey && CFG.VAPID_KEY); }
  function pushLabel() {
    var ua = navigator.userAgent;
    return (pushIsIos() ? 'iPhone/iPad' : (/android/i.test(ua) ? 'Android' : 'Browser')) + ' · ' + new Date().toLocaleDateString('de-DE');
  }
  function pushToken() {
    return navigator.serviceWorker.register('sw.js').then(function () { return navigator.serviceWorker.ready; }).then(function (reg) {
      return Promise.all([
        import('https://www.gstatic.com/firebasejs/' + FB_VER + '/firebase-app.js'),
        import('https://www.gstatic.com/firebasejs/' + FB_VER + '/firebase-messaging.js')
      ]).then(function (m) {
        var appMod = m[0], msgMod = m[1];
        var app = appMod.getApps().length ? appMod.getApp() : appMod.initializeApp(CFG.FIREBASE);
        return msgMod.getToken(msgMod.getMessaging(app), { vapidKey: CFG.VAPID_KEY, serviceWorkerRegistration: reg });
      });
    });
  }
  function pushEnable(btn) {
    if (btn) btn.disabled = true;
    return Notification.requestPermission().then(function (perm) {
      if (perm !== 'granted') throw new Error('Mitteilungen wurden nicht erlaubt. Du kannst das in den Einstellungen des Handys ändern.');
      return pushToken();
    }).then(function (tok) {
      if (!tok) throw new Error('Das Handy hat keine Kennung für Mitteilungen geliefert. Bitte später noch einmal versuchen.');
      store(PUSH_KEY, tok);
      return call('pushRegister', [tok, pushLabel()]);
    }).then(function (st) { toast('Mitteilungen eingeschaltet'); renderPush(st); })
      .catch(function (e) { if (btn) btn.disabled = false; if (!e.auth) toast(e.message || 'Mitteilungen konnten nicht eingeschaltet werden.'); });
  }
  function pushDisable(btn) {
    var tok = load(PUSH_KEY);
    btn.disabled = true;
    (tok ? call('pushUnregister', [tok]) : Promise.resolve()).then(function () {
      store(PUSH_KEY, null); toast('Mitteilungen auf diesem Handy ausgeschaltet');
      return call('pushSettings').then(renderPush);
    }).catch(function (e) { btn.disabled = false; if (!e.auth) toast(e.message); });
  }
  // Bei jedem Start: angetippte Mitteilung öffnen und die Kennung still auffrischen (kann sich ändern).
  function pushOnStart() {
    var m = /[?&]push=([^&#]+)/.exec(location.search);
    if (m) {
      try { history.replaceState(history.state, '', location.pathname); } catch (e) { /* egal */ }
      openPush(decodeURIComponent(m[1]));
    }
    if (!pushReady() || !pushSupported() || Notification.permission !== 'granted' || !load(PUSH_KEY)) return;
    pushToken().then(function (tok) {
      if (tok && tok !== load(PUSH_KEY)) { var old = load(PUSH_KEY); store(PUSH_KEY, tok); call('pushUnregister', [old]).catch(function () {}); }
      if (tok) call('pushRegister', [tok, pushLabel()]).catch(function () { /* still */ });
    }).catch(function () { /* still */ });
  }
  function pushAway() {
    if (!S.token || !CFG.API_URL || !navigator.sendBeacon) return;
    try {
      navigator.sendBeacon(CFG.API_URL, JSON.stringify({ action: 'appAway', token: S.token, args: [NX.dsJob || ''] }));
    } catch (e) { /* egal */ }
  }
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', function (ev) {
      if (ev.data && ev.data.type === 'nexi-push' && ev.data.id && S.token) openPush(ev.data.id);
    });
  }

  function openPush(id, again) {
    if (!id || (pushOpened[id] && !again)) return;
    pushOpened[id] = true;
    call('pushMessage', [id]).then(function (m) {
      // Neues Gespräch, das mit Nexis Nachricht beginnt.
      if ($('nexiSheet').classList.contains('open')) nexiReset();
      NX.ctxId = m.leadId || ''; NX.ctxName = m.leadName || '';
      $('nexiLog').innerHTML = '';
      NX.hist.push({ role: 'assistant', text: m.text });
      nexiBot(m.text);
      nexiQuick(m.actions || []);
      nexiOpen();
      if (m.extra && m.extra.dsJob) {
        call('deepSearchStep', [m.extra.dsJob]).then(function (st) {
          if (st && st.result) nexiDsShow(st.result); else nexiBot('Das Ergebnis ist leider nicht mehr verfügbar.', 'err');
        }).catch(function (e) { if (!e.auth) nexiBot(e.message, 'err'); });
      }
    }).catch(function (e) { pushOpened[id] = false; if (!e.auth) toast(e.message); });
  }
  // Antwortvorschläge unter einer Nachricht von Nexi: say = als eigene Nachricht senden, lead = Karteikarte, tab = Reiter.
  function nexiQuick(actions) {
    actions = (actions || []).filter(function (a) { return a && a.label && (a.say || a.lead || a.tab); }).slice(0, 4);
    if (!actions.length) return;
    var el = nexiAdd('<div class="nx-quick">' + actions.map(function (a, i) {
      return '<button type="button" data-i="' + i + '">' + esc(a.label) + '</button>';
    }).join('') + '</div>');
    el.addEventListener('click', function (ev) {
      var b = ev.target.closest('button'); if (!b) return;
      var a = actions[Number(b.getAttribute('data-i'))];
      if (a.lead) { openLead(a.lead); return; }
      if (a.tab) { closeSheet('nexiSheet'); switchTab(a.tab); return; }
      if (NX.busy) return;
      el.classList.add('used');
      $('nexiText').value = a.say; nexiInputChanged(); nexiSend();
    });
  }

  // Einstellungsseite „Mitteilungen von Nexi“
  $('openPush').addEventListener('click', function () {
    $('menu').classList.add('hidden');
    $('pushStatus').innerHTML = '<div class="small muted">Lade …</div>'; $('pushPrefs').innerHTML = '';
    openSheet('pushSheet');
    call('pushSettings').then(renderPush).catch(function (e) { if (!e.auth) $('pushStatus').innerHTML = '<div class="err">' + esc(e.message) + '</div>'; });
  });
  function renderPush(st) {
    var on = pushSupported() && Notification.permission === 'granted' && !!load(PUSH_KEY);
    var html;
    if (!pushReady()) {
      html = '<div class="card" style="padding:14px"><b>Noch nicht ganz fertig eingerichtet.</b><div class="small muted">Die Verbindung zu Firebase fehlt noch in der App. Sobald sie eingetragen ist, kannst du Mitteilungen hier einschalten.</div></div>';
    } else if (pushIsIos() && !pushStandalone()) {
      html = '<div class="card" style="padding:14px"><b>Bitte zuerst die App installieren.</b><div class="small muted">Auf dem iPhone gibt es Mitteilungen nur für die installierte App: in Safari auf Teilen tippen → „Zum Home-Bildschirm“, dann die App vom Home-Bildschirm aus öffnen (iOS 16.4 oder neuer).</div></div>';
    } else if (!pushSupported()) {
      html = '<div class="card" style="padding:14px"><b>Dieser Browser unterstützt keine Mitteilungen.</b><div class="small muted">Bitte die installierte App bzw. Chrome (Android) oder Safari (iPhone) verwenden.</div></div>';
    } else if (Notification.permission === 'denied') {
      html = '<div class="card" style="padding:14px"><b>Mitteilungen sind für diese App blockiert.</b><div class="small muted">Erlaube sie in den Einstellungen des Handys (iPhone: Einstellungen → Mitteilungen → NE Leads), dann hier erneut versuchen.</div></div>';
    } else if (on) {
      html = '<div class="card" style="padding:14px"><b>✓ Mitteilungen auf diesem Handy sind an.</b>' +
        (st && !st.configured ? '<div class="small muted">Hinweis: Der Server ist noch nicht ganz eingerichtet, Mitteilungen kommen erst danach an.</div>' : '') +
        '<div class="hf-btns" style="margin-top:10px"><button class="btn small" id="pushTestBtn" type="button">Test-Mitteilung senden</button>' +
        '<button class="btn small ghost" id="pushOffBtn" type="button">Auf diesem Handy ausschalten</button></div></div>';
    } else {
      html = '<button class="btn block" id="pushOnBtn" type="button">Mitteilungen auf diesem Handy erlauben</button>';
    }
    $('pushStatus').innerHTML = html;
    if ($('pushOnBtn')) $('pushOnBtn').addEventListener('click', function () { pushEnable(this); });
    if ($('pushOffBtn')) $('pushOffBtn').addEventListener('click', function () { pushDisable(this); });
    if ($('pushTestBtn')) $('pushTestBtn').addEventListener('click', function () {
      var b = this; b.disabled = true;
      call('pushTest').then(function (r) { toast(r && r.sent ? 'Test-Mitteilung ist unterwegs' : 'Konnte keine Mitteilung zustellen.'); })
        .catch(function (e) { if (!e.auth) toast(e.message); }).then(function () { b.disabled = false; });
    });
    if (!st || !st.labels) { $('pushPrefs').innerHTML = ''; return; }
    var prefs = st.prefs || {};
    function row(p) {
      var sub = p.group === 'morning' && p.key !== 'morning';
      return '<div class="push-row' + (sub ? ' sub' : '') + (sub && !prefs.morning ? ' off' : '') + '"><span>' + esc(p.label) + '</span>' +
        '<button class="switch' + (prefs[p.key] ? ' on' : '') + '" type="button" data-pref="' + esc(p.key) + '" aria-label="' + esc(p.label) + '"></button></div>';
    }
    $('pushPrefs').innerHTML =
      '<div class="card push-group"><h3>Sofort</h3>' + st.labels.filter(function (p) { return p.group === 'now'; }).map(row).join('') + '</div>' +
      '<div class="card push-group"><h3>Morning Briefing</h3>' + st.labels.filter(function (p) { return p.group === 'morning'; }).map(row).join('') + '</div>' +
      '<div class="small muted" style="padding:0 4px">Die Auswahl gilt für alle deine Geräte. Was du selbst anlegst, meldet dir Nexi nicht.</div>';
  }
  $('pushPrefs').addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-pref]'); if (!b) return;
    var key = b.getAttribute('data-pref'), val = !b.classList.contains('on');
    b.classList.toggle('on', val);
    if (key === 'morning') Array.prototype.forEach.call(document.querySelectorAll('#pushPrefs .push-row.sub'), function (r) { r.classList.toggle('off', !val); });
    var change = {}; change[key] = val;
    call('pushSaveSettings', [change]).catch(function (e) { b.classList.toggle('on', !val); if (!e.auth) toast(e.message); });
  });

  // ------------------------------------------------------------------ Morning Briefing (H23, seit 07.12.2026)
  // Letzte 5 Briefings (Antippen öffnet sie im Chat mit Nexi, mit den Antwortvorschlägen) und das Briefing-Profil,
  // das Nexi im Chat lernt (Wünsche, Websuche-Themen, Zeitplan) – einzeln löschbar oder komplett zurücksetzbar.
  var BRIEF_WD = ['So', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa'];
  $('openBrief').addEventListener('click', function () {
    $('menu').classList.add('hidden');
    $('briefList').innerHTML = '<div class="small muted">Lade …</div>'; $('briefProfile').innerHTML = '';
    openSheet('briefSheet');
    call('briefings').then(renderBrief).catch(function (e) { if (!e.auth) $('briefList').innerHTML = '<div class="err">' + esc(e.message) + '</div>'; });
  });
  function renderBrief(r) {
    r = r || {};
    var list = r.briefings || [];
    $('briefList').innerHTML = list.length ? list.map(function (b) {
      var d = new Date(b.day + 'T12:00:00');
      var dd = isNaN(d) ? '' : d.getDate() + '.' + (d.getMonth() + 1) + '.';
      return '<button class="brief-item" type="button" data-brief="' + esc(b.id) + '">' +
        '<div class="d"><span>' + (isNaN(d) ? '' : BRIEF_WD[d.getDay()]) + '</span><b>' + esc(dd) + '</b></div>' +
        '<div class="t">' + (b.opened ? '' : '<span class="new">Neu</span>') + esc(b.teaser) + '</div></button>';
    }).join('') : '<div class="card" style="padding:14px"><div class="small muted">Noch keine Briefings. Das erste kommt zu deiner Briefing-Zeit, sobald Mitteilungen auf deinem Handy an sind.</div></div>';
    var p = r.profile;
    if (!p) { $('briefProfile').innerHTML = ''; return; }
    var rows = [];
    rows.push('<div class="brief-row"><span>🕖 ' + esc(p.schedule.label) + '</span></div>');
    (p.web_topics || []).forEach(function (w) {
      rows.push('<div class="brief-row"><span>🔎 ' + esc(w.topic) + (w.until ? ' <span class="muted">(bis ' + esc(w.until.slice(8, 10) + '.' + w.until.slice(5, 7) + '.') + ')</span>' : '') +
        (w.thorough ? ' <span class="muted">· gründlich</span>' : '') + '</span>' +
        '<button class="x" type="button" data-bdel="web" data-id="' + esc(w.id) + '" aria-label="Entfernen">✕</button></div>');
    });
    (p.wishes || []).forEach(function (w) {
      rows.push('<div class="brief-row"><span>' + esc(w.text) + '</span>' +
        '<button class="x" type="button" data-bdel="wish" data-id="' + esc(w.id) + '" aria-label="Entfernen">✕</button></div>');
    });
    var off = (p.blocks || []).filter(function (b) { return !b.on; });
    if (off.length) rows.push('<div class="brief-row"><span class="muted">Ausgeblendet: ' + esc(off.map(function (b) { return b.label; }).join(', ')) + '</span></div>');
    $('briefProfile').innerHTML = '<div class="brief-h">Was Nexi über deine Wünsche weiß</div>' +
      '<div class="card push-group">' + rows.join('') + '</div>' +
      '<div class="small muted" style="padding:0 4px 10px">' + (p.learning_phase ?
        'Ich lerne gerade noch: In den ersten drei Wochen stelle ich dir in jedem Briefing eine kurze Frage.' :
        'Dein Profil steht. Ich frage nur noch, wenn mir etwas auffällt.') +
      ' Bausteine schaltest du unter „Mitteilungen von Nexi“ ein und aus.</div>' +
      '<button class="btn small ghost" id="briefReset" type="button">Profil auf Anfang zurücksetzen</button>';
  }
  $('briefList').addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-brief]'); if (!b) return;
    var n = b.querySelector('.new'); if (n) n.remove();
    openPush(b.getAttribute('data-brief'), true);
  });
  $('briefProfile').addEventListener('click', function (ev) {
    var x = ev.target.closest('[data-bdel]');
    if (x) {
      x.disabled = true;
      call('briefingProfileDelete', [x.getAttribute('data-bdel'), x.getAttribute('data-id')]).then(function (r) { renderBrief(r); toast('Entfernt'); })
        .catch(function (e) { x.disabled = false; if (!e.auth) toast(e.message); });
      return;
    }
    if (ev.target.id === 'briefReset') {
      if (!window.confirm('Alles, was Nexi über dein Briefing gelernt hat, löschen und Zeit wieder auf Mo–Fr 7 Uhr setzen?')) return;
      ev.target.disabled = true;
      call('briefingProfileReset').then(function (r) { renderBrief(r); toast('Profil zurückgesetzt'); })
        .catch(function (e) { ev.target.disabled = false; if (!e.auth) toast(e.message); });
    }
  });

  // Vollbild-Ansichten mit Zurück-Taste (Android) bzw. Wischgeste
  var openSheets = [];
  var skipPop = false;
  function openSheet(id) {
    var el = $(id);
    if (openSheets.indexOf(id) === -1) {
      openSheets.push(id);
      try { history.pushState({ sheet: id }, ''); } catch (e) { /* egal */ }
    }
    // Aus Nexi heraus geöffnete Ansichten (z. B. Karteikarte über einen Namen im Chat) liegen über dem Chatfenster;
    // Zurück führt wieder ins Gespräch.
    var nxPos = openSheets.indexOf('nexiSheet');
    el.style.zIndex = (id !== 'nexiSheet' && nxPos !== -1 && openSheets.indexOf(id) > nxPos) ? String(71 + openSheets.indexOf(id)) : '';
    el.classList.add('open'); el.setAttribute('aria-hidden', 'false'); el.scrollTop = 0;
  }
  function hideSheet(id) {
    var el = $(id); el.classList.remove('open'); el.setAttribute('aria-hidden', 'true'); el.style.zIndex = '';
    if (id === 'nexiSheet') nexiReset();
    openSheets = openSheets.filter(function (x) { return x !== id; });
  }
  function closeSheet(id) {
    if (openSheets[openSheets.length - 1] === id) { history.back(); } else hideSheet(id);
  }
  function closeAllSheets() {
    openSheets.slice().forEach(function (id) { hideSheet(id); });
  }
  window.addEventListener('popstate', function () {
    if (skipPop) { skipPop = false; return; }
    var top = openSheets[openSheets.length - 1];
    if (top) hideSheet(top);
  });
  Array.prototype.forEach.call(document.querySelectorAll('[data-close]'), function (b) {
    b.addEventListener('click', function () { closeSheet(b.getAttribute('data-close')); });
  });

  // Beim Zurückkehren in die App Daten auffrischen (höchstens alle 2 Minuten)
  var lastRefresh = Date.now();
  document.addEventListener('visibilitychange', function () {
    // H13: Beim Wechsel in den Hintergrund dem Server Bescheid geben (fertige Recherchen kommen dann als Push,
    // eine laufende Deep Search rechnet auf dem Server weiter).
    if (document.visibilityState === 'hidden') { pushAway(); return; }
    if (NX.dsResume) { var resume = NX.dsResume; NX.dsResume = null; resume(); }
    if (document.visibilityState === 'visible') renderHome(); // Gruß und Datum an die aktuelle Uhrzeit anpassen
    if (document.visibilityState !== 'visible' || !S.token || Date.now() - lastRefresh < 120000) return;
    lastRefresh = Date.now();
    loadLeads().catch(function () { /* still */ });
    if (S.tab === 'tasks') loadTasks().catch(function () {});
    if (S.tab === 'notifs') loadNotifs().catch(function () {});
  });

  // ------------------------------------------------------------------ Start
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', function () { navigator.serviceWorker.register('sw.js').catch(function () { /* egal */ }); });
  }
  S.tasksMine = load(MINE_KEY) !== '0';
  S.leadsView = load(VIEW_KEY) === 'stages' ? 'stages' : 'list';
  Array.prototype.forEach.call($('leadViewSeg').querySelectorAll('.seg-btn'), function (x) { x.classList.toggle('active', x.getAttribute('data-view') === S.leadsView); });
  $('mineSwitch').classList.toggle('on', S.tasksMine);
  S.token = load(TOKEN_KEY) || '';
  if (S.token) startApp(); else showLogin();
})();
