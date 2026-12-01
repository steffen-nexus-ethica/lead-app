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

  var S = {
    token: '', me: null, stages: [], users: [], leads: [], tasks: null, notifs: null,
    filter: 'all', query: '', tab: 'leads', pendingEmail: '', pendingPw: '', currentLead: null,
    tasksMine: true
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
    var cached = load(LEADS_KEY);
    if (cached) { try { S.leads = JSON.parse(cached) || []; renderLeads(); } catch (e) { /* egal */ } }
    call('bootstrap').then(function (b) {
      S.me = b.currentUser; S.stages = b.stages || []; S.users = b.users || [];
      renderMe(); setBadge(b.unread);
      fillSelects();
      return loadLeads();
    }).catch(function (e) { if (!e.auth) toast(e.message); });
  }

  function renderMe() {
    var me = S.me || {};
    var parts = String(me.name || '').split(' ');
    var av = $('avatarBtn');
    av.textContent = me.photoUrl ? '' : initials(parts[0], parts[parts.length - 1]);
    av.style.backgroundImage = me.photoUrl ? 'url("' + me.photoUrl.replace(/"/g, '') + '")' : '';
    $('menuName').textContent = me.name || '';
    $('menuEmail').textContent = me.email || '';
    $('openDesktop').classList.toggle('hidden', !CFG.DESKTOP_URL);
  }

  function setBadge(n) {
    var b = $('notifBadge');
    n = Number(n) || 0;
    b.textContent = n > 99 ? '99+' : String(n);
    b.classList.toggle('hidden', !n);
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

  function renderLeads() {
    var list = filteredLeads();
    $('leadCount').textContent = list.length === 1 ? '1 Lead' : list.length + ' Leads';
    if (!list.length) {
      $('leadList').innerHTML = '<div class="empty">' + (S.leads.length ? 'Keine Leads gefunden.' : 'Noch keine Leads.') + '</div>';
      return;
    }
    var html = list.slice(0, 300).map(function (l) {
      var sub = [l.Position, l.Company].filter(Boolean).join(' · ');
      return '<button class="lead-row" data-lead="' + esc(l.ID) + '">' +
        '<div class="initials">' + esc(initials(l.FirstName, l.LastName)) + '</div>' +
        '<div class="lead-main"><div class="lead-name">' + esc(fullName(l)) + (l.IsVermittler ? ' 🤝' : '') + (l.HasHiddenFact ? ' 💡' : '') + '</div>' +
        (sub ? '<div class="lead-sub">' + esc(sub) + '</div>' : '') +
        '<div class="lead-meta">' + statusBadge(l.InteractionStatus) + stagePill(l.Stage) +
        (l.Owner ? '<span class="small muted">' + esc(l.Owner) + '</span>' : '') + '</div></div>' +
        '<span class="chev">›</span></button>';
    }).join('');
    if (list.length > 300) html += '<div class="empty small">Die ersten 300 Treffer. Bitte Suche verfeinern.</div>';
    $('leadList').innerHTML = html;
  }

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
    S.currentLead = null;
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

    if (l.HiddenFact) {
      var src = l.HiddenFactSource && safeUrl(l.HiddenFactSource.url);
      h += '<div class="card section hf"><h3>💡 Hidden Fact' + (l.HiddenFactStatus === 'ki_unbestaetigt' ? ' · unbestätigt' : '') + '</h3>' +
        '<p>' + esc(l.HiddenFact) + '</p>' +
        (l.HiddenFactOpener ? '<p class="opener">„' + esc(l.HiddenFactOpener) + '“</p>' : '') +
        (src ? '<a class="small muted" href="' + esc(src) + '" target="_blank" rel="noopener">Quelle: ' + esc(l.HiddenFactSource.title || src) + '</a>' : '') +
        '</div>';
    }

    h += '<div class="card section"><h3>Notiz hinzufügen</h3>' +
      '<textarea class="note" id="ldNote" placeholder="Was ist passiert? z. B. Telefonat, Treffen, nächster Schritt …"></textarea>' +
      '<div class="row-end"><button class="btn" id="ldNoteBtn">Speichern</button></div></div>';

    var kv = [];
    if (l.Email) kv.push(['E-Mail', '<a href="mailto:' + esc(l.Email) + '">' + esc(l.Email) + '</a>']);
    if (l.Phone) kv.push(['Telefon', '<a href="tel:' + esc(phone) + '">' + esc(l.Phone) + '</a>']);
    if (l.HomeCity) kv.push(['Wohnort', esc([l.HomeCity, l.HomeCountry].filter(Boolean).join(', '))]);
    if (l.Birthday) kv.push(['Geburtstag', esc(fmtDate(l.Birthday))]);
    kv.push(['Betreut von', esc(l.Owner || '–')]);
    if (l.ProjectName) kv.push(['Produkt/Service', esc(l.ProjectName)]);
    kv.push(['Angelegt', esc(fmtDate(l.CreatedAt))]);
    h += '<div class="card section"><h3>Details</h3><dl class="kv">' +
      kv.map(function (p) { return '<dt>' + p[0] + '</dt><dd>' + p[1] + '</dd>'; }).join('') + '</dl></div>';

    if (l.tasks && l.tasks.length) {
      h += '<div class="card section"><h3>Aufgaben</h3>' + l.tasks.map(function (t) {
        return '<div class="comment"><div class="txt">' + (t.Status === 'Done' ? '✅ ' : '◻️ ') + esc(t.Text) + '</div>' +
          '<div class="who">' + esc([t.AssignedTo, t.Deadline ? 'fällig ' + fmtDate(t.Deadline) : ''].filter(Boolean).join(' · ')) + '</div></div>';
      }).join('') + '</div>';
    }
    if (l.deals && l.deals.length) {
      h += '<div class="card section"><h3>Deals</h3>' + l.deals.map(function (d) {
        return '<div class="comment"><div class="txt">' + esc(d.Type) + ' · ' + esc(Number(d.Amount || 0).toLocaleString('de-DE')) + ' €</div>' +
          '<div class="who">' + esc(stageLabel(d.Stage)) + (d.Owner ? ' · ' + esc(d.Owner) : '') + '</div></div>';
      }).join('') + '</div>';
    }

    h += '<div class="card section"><h3>Verlauf (' + (l.comments || []).length + ')</h3><div id="ldComments">' + commentsHtml(l.comments) + '</div></div>';
    $('leadDetail').innerHTML = h;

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
    ['nFirst', 'nLast', 'nCompany', 'nPosition', 'nEmail', 'nPhone', 'nLinkedIn', 'nNote'].forEach(function (id) { $(id).value = ''; });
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
      LinkedIn: $('nLinkedIn').value.trim(), Stage: $('nStage').value, Owner: $('nOwner').value, Note: $('nNote').value.trim()
    };
    if (!input.FirstName && !input.LastName) { err.textContent = 'Bitte mindestens Vor- oder Nachnamen eingeben.'; err.classList.remove('hidden'); return; }
    if (phone && phone.charAt(0) !== '+') { err.textContent = 'Bitte die Telefonnummer international mit + eingeben, z. B. +49 170 1234567.'; err.classList.remove('hidden'); return; }
    var btn = $('newSaveBtn'); btn.disabled = true;
    call('createLead', [input]).then(function (res) {
      toast('Lead angelegt');
      closeSheet('newSheet');
      return loadLeads().then(function () { openLead(res.ID); });
    }).catch(function (e) {
      btn.disabled = false;
      if (!e.auth) { err.textContent = e.message; err.classList.remove('hidden'); $('newSheet').scrollTop = 0; }
    });
  });

  // ------------------------------------------------------------------ Aufgaben
  function loadTasks() {
    return call('tasks').then(function (t) { S.tasks = t || []; renderTasks(); });
  }

  function renderTasks() {
    if (!S.tasks) return;
    var myName = S.me ? norm(S.me.name) : '';
    var list = S.tasks.filter(function (t) { return !S.tasksMine || norm(t.AssignedTo) === myName; });
    var today = new Date(); today.setHours(0, 0, 0, 0);
    var in7 = new Date(today.getTime() + 7 * 864e5);
    var groups = { overdue: [], week: [], later: [], none: [], done: [] };
    list.forEach(function (t) {
      if (t.Status === 'Done') { groups.done.push(t); return; }
      if (!t.Deadline) { groups.none.push(t); return; }
      var d = new Date(t.Deadline); d.setHours(0, 0, 0, 0);
      if (d < today) groups.overdue.push(t); else if (d <= in7) groups.week.push(t); else groups.later.push(t);
    });
    var titles = { overdue: 'Überfällig', week: 'Nächste 7 Tage', later: 'Später', none: 'Ohne Datum', done: 'Erledigt' };
    var html = '';
    ['overdue', 'week', 'later', 'none', 'done'].forEach(function (k) {
      var g = groups[k]; if (!g.length) return;
      if (k === 'done') g = g.slice(0, 20);
      html += '<div class="group-title' + (k === 'overdue' ? ' overdue' : '') + '">' + titles[k] + ' (' + groups[k].length + ')</div><div class="list">' +
        g.map(taskHtml).join('') + '</div>';
    });
    $('taskList').innerHTML = html || '<div class="empty">' + (S.tasksMine ? 'Keine Aufgaben für dich. 🎉' : 'Keine Aufgaben.') + '</div>';
  }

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
    call('toggleTask', [id]).then(function (r) { t.Status = r.Status; renderTasks(); })
      .catch(function (e) { t.Status = prev; renderTasks(); if (!e.auth) toast(e.message); });
  });
  $('mineSwitch').addEventListener('click', function () {
    S.tasksMine = !S.tasksMine; this.classList.toggle('on', S.tasksMine);
    store(MINE_KEY, S.tasksMine ? '1' : '0'); renderTasks();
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
      return '<div class="notif' + (n.ReadAt ? '' : ' unread') + '" data-notif="' + esc(n.ID) + '"' + leadAttr + '>' + notifText(n.Message) +
        '<div class="when">' + esc(fmtDateTime(n.CreatedAt)) + '</div></div>';
    }).join('') : '<div class="empty">Keine Mitteilungen.</div>';
  }

  $('notifList').addEventListener('click', function (ev) {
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

  // ------------------------------------------------------------------ Navigation
  var TITLES = { leads: 'Leads', tasks: 'Aufgaben', notifs: 'Mitteilungen' };
  function switchTab(tab) {
    S.tab = tab;
    Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (b) { b.classList.toggle('active', b.getAttribute('data-tab') === tab); });
    ['leads', 'tasks', 'notifs'].forEach(function (t) { $('tab-' + t).classList.toggle('hidden', t !== tab); });
    $('viewTitle').textContent = TITLES[tab];
    $('newLeadBtn').classList.toggle('hidden', tab !== 'leads');
    window.scrollTo(0, 0);
    if (tab === 'tasks') { if (S.tasks) renderTasks(); loadTasks().catch(function (e) { if (!e.auth) toast(e.message); }); }
    if (tab === 'notifs') { if (S.notifs) renderNotifs(); loadNotifs().catch(function (e) { if (!e.auth) toast(e.message); }); }
  }
  Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (b) {
    b.addEventListener('click', function () { switchTab(b.getAttribute('data-tab')); });
  });

  $('refreshBtn').addEventListener('click', function () {
    var btn = this; btn.disabled = true;
    var p = S.tab === 'tasks' ? loadTasks() : (S.tab === 'notifs' ? loadNotifs() : loadLeads());
    p.then(function () { toast('Aktualisiert'); }).catch(function (e) { if (!e.auth) toast(e.message); })
      .then(function () { btn.disabled = false; });
  });

  // Konto-Menü
  $('avatarBtn').addEventListener('click', function (ev) { ev.stopPropagation(); $('menu').classList.toggle('hidden'); });
  document.addEventListener('click', function (ev) { if (!ev.target.closest('#menu')) $('menu').classList.add('hidden'); });
  $('openDesktop').addEventListener('click', function () { if (CFG.DESKTOP_URL) window.open(CFG.DESKTOP_URL, '_blank'); });
  $('logoutBtn').addEventListener('click', function () {
    call('logout').catch(function () { /* egal */ }); // Anfrage wird sofort mit dem aktuellen Token gebaut
    S.token = ''; store(TOKEN_KEY, null); store(LEADS_KEY, null);
    S.leads = []; S.tasks = null; S.notifs = null; S.me = null;
    $('menu').classList.add('hidden');
    showLogin();
  });

  // Vollbild-Ansichten mit Zurück-Taste (Android) bzw. Wischgeste
  var openSheets = [];
  function openSheet(id) {
    var el = $(id);
    if (openSheets.indexOf(id) === -1) {
      openSheets.push(id);
      try { history.pushState({ sheet: id }, ''); } catch (e) { /* egal */ }
    }
    el.classList.add('open'); el.setAttribute('aria-hidden', 'false'); el.scrollTop = 0;
  }
  function hideSheet(id) {
    var el = $(id); el.classList.remove('open'); el.setAttribute('aria-hidden', 'true');
    openSheets = openSheets.filter(function (x) { return x !== id; });
  }
  function closeSheet(id) {
    if (openSheets[openSheets.length - 1] === id) { history.back(); } else hideSheet(id);
  }
  function closeAllSheets() {
    openSheets.slice().forEach(function (id) { hideSheet(id); });
  }
  window.addEventListener('popstate', function () {
    var top = openSheets[openSheets.length - 1];
    if (top) hideSheet(top);
  });
  Array.prototype.forEach.call(document.querySelectorAll('[data-close]'), function (b) {
    b.addEventListener('click', function () { closeSheet(b.getAttribute('data-close')); });
  });

  // Beim Zurückkehren in die App Daten auffrischen (höchstens alle 2 Minuten)
  var lastRefresh = Date.now();
  document.addEventListener('visibilitychange', function () {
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
  $('mineSwitch').classList.toggle('on', S.tasksMine);
  S.token = load(TOKEN_KEY) || '';
  if (S.token) startApp(); else showLogin();
})();
