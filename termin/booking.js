// Nexus Ethica – öffentliche Terminbuchung (H24, 08.12.2026).
// Adressen: /termin/<vorname> (öffentlicher Link, Kennenlerngespräch) oder /termin/?t=<token> (persönlicher Link von Nexi).
// Spricht nur die drei öffentlichen Funktionen bookingInfo, bookingSlots und bookingCreate der Schnittstelle an.
// Zeiten kommen als Zeitpunkte (UTC) und werden in der Zeitzone des Gastes angezeigt.
(function () {
  'use strict';
  var CFG = window.NE_CONFIG || {};
  var LANG = /^de\b/i.test(navigator.language || 'de') ? 'de' : 'en';
  var LOCALE = LANG === 'de' ? 'de-DE' : (navigator.language || 'en-GB');
  var TZ = (function () { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch (e) { return ''; } })();
  var T = {
    de: {
      load: 'Lade …', meetWith: 'Termin mit', chooseType: 'Terminart', chooseTime: 'Datum und Uhrzeit', details: 'Ihre Angaben',
      min: 'Min.', tz: 'Alle Zeiten in Ihrer Zeitzone', noSlots: 'In diesem Zeitraum ist leider keine Zeit frei.', later: 'Spätere Termine ansehen',
      name: 'Name', email: 'E-Mail', company: 'Firma', topic: 'Worum soll es gehen?', topicPh: 'Kurz das Thema oder Ihre Frage',
      book: 'Termin verbindlich buchen', booking: 'Wird gebucht …', change: 'ändern',
      privacy: 'Ihre Angaben verwenden wir nur, um diesen Termin zu organisieren und vorzubereiten.',
      done: 'Ihr Termin ist gebucht', invite: 'Sie erhalten gleich eine Kalendereinladung mit Google-Meet-Link an', with: 'mit',
      reschedule: 'Zum Verschieben oder Absagen antworten Sie einfach auf die Einladung.',
      LINK: ['Link nicht gefunden', 'Diese Buchungsseite gibt es nicht oder der Link ist unvollständig.'],
      USED: ['Bereits gebucht', 'Über diesen persönlichen Link wurde schon ein Termin gebucht. Für einen weiteren Termin antworten Sie einfach auf die Einladung.'],
      EXPIRED: ['Link abgelaufen', 'Dieser persönliche Buchungslink ist nicht mehr gültig. Bitte fragen Sie bei uns einen neuen Link an.'],
      error: 'Etwas ist schiefgelaufen. Bitte versuchen Sie es erneut.', net: 'Keine Verbindung. Bitte Internet prüfen.',
      foot: 'Organisiert von Nexi, dem KI-Assistenten von Nexus Ethica'
    },
    en: {
      load: 'Loading …', meetWith: 'Meeting with', chooseType: 'Type of meeting', chooseTime: 'Date and time', details: 'Your details',
      min: 'min', tz: 'All times in your time zone', noSlots: 'Unfortunately there is no free time in this period.', later: 'Show later dates',
      name: 'Name', email: 'Email', company: 'Company', topic: 'What would you like to discuss?', topicPh: 'Briefly describe your topic or question',
      book: 'Confirm booking', booking: 'Booking …', change: 'change',
      privacy: 'We only use your details to organise and prepare this meeting.',
      done: 'Your meeting is booked', invite: 'You will shortly receive a calendar invitation with a Google Meet link at', with: 'with',
      reschedule: 'To reschedule or cancel, simply reply to the invitation.',
      LINK: ['Link not found', 'This booking page does not exist or the link is incomplete.'],
      USED: ['Already booked', 'A meeting has already been booked via this personal link. For another meeting, simply reply to the invitation.'],
      EXPIRED: ['Link expired', 'This personal booking link is no longer valid. Please ask us for a new link.'],
      error: 'Something went wrong. Please try again.', net: 'No connection. Please check your internet.',
      foot: 'Organised by Nexi, the AI assistant of Nexus Ethica'
    }
  }[LANG];

  var $ = function (id) { return document.getElementById(id); };
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }

  // Link aus der Adresse lesen
  var params = new URLSearchParams(location.search);
  var REF = {};
  if (params.get('t')) REF.t = params.get('t');
  else {
    var m = /\/termin\/([a-z0-9-]+)\/?(?:index\.html)?$/i.exec(location.pathname);
    REF.p = (m && m[1]) || params.get('p') || '';
  }

  var S = { info: null, type: '', from: '', data: null, day: '', slot: '', busy: false };

  function api(action, args) {
    if (!CFG.API_URL) return Promise.reject(new Error(T.error));
    return fetch(CFG.API_URL, { method: 'POST', body: JSON.stringify({ action: action, args: args }), redirect: 'follow' })
      .then(function (r) { if (!r.ok) throw new Error(T.error); return r.json(); }, function () { throw new Error(T.net); })
      .then(function (res) { if (res && res.ok) return res.data; throw new Error((res && res.error) || T.error); });
  }

  function codeOf(msg) { var m = /^(LINK|USED|EXPIRED):/.exec(msg || ''); return m ? m[1] : ''; }
  function stripCode(msg) { return String(msg || '').replace(/^(LINK|USED|EXPIRED):\s*/, ''); }

  function showMessage(code, fallback) {
    var t = T[code] || ['', fallback || T.error];
    $('bk').innerHTML = '<div class="bk-msg"><div class="big">' + (code === 'USED' ? '✓' : '⚠︎') + '</div>' +
      (t[0] ? '<h1 class="bk-title">' + esc(t[0]) + '</h1>' : '') + '<p class="muted">' + esc(t[1]) + '</p></div>';
  }

  function initials(name) {
    return String(name || '').split(/\s+/).filter(Boolean).map(function (w) { return w[0]; }).slice(0, 2).join('').toUpperCase();
  }
  function hostNames(hosts) {
    var n = hosts.map(function (h) { return h.name; });
    var and = LANG === 'de' ? ' und ' : ' and ';
    return n.length > 1 ? n.slice(0, -1).join(', ') + and + n[n.length - 1] : n[0];
  }

  // Formatierung in der Zeitzone des Gastes
  function fmt(d, opts) { return new Intl.DateTimeFormat(LOCALE, opts).format(d); }
  function dayKey(d) { var p = {}; new Intl.DateTimeFormat('en-CA', { year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(d).forEach(function (x) { p[x.type] = x.value; }); return p.year + '-' + p.month + '-' + p.day; }
  function timeLabel(d) { return fmt(d, { hour: '2-digit', minute: '2-digit' }); }
  function longLabel(start, minutes) {
    var end = new Date(start.getTime() + minutes * 60000);
    return fmt(start, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' }) + ', ' + timeLabel(start) + '–' + timeLabel(end) + (LANG === 'de' ? ' Uhr' : '');
  }
  function typeOf(key) { return S.info.types.filter(function (t) { return t.key === key; })[0] || S.info.types[0]; }

  function render() {
    var info = S.info, ty = typeOf(S.type);
    var h = '<div class="bk-host"><div class="bk-avs">' + info.hosts.map(function (x) { return '<div class="bk-av">' + esc(initials(x.name)) + '</div>'; }).join('') + '</div>' +
      '<div><h1 class="bk-title">' + esc(T.meetWith + ' ' + hostNames(info.hosts)) + '</h1><div class="bk-sub">Nexus Ethica · ' + esc((LANG === 'de' ? ty.de : ty.en) + ' · ' + ty.minutes + ' ' + T.min) + ' · Google Meet</div></div></div>';
    if (info.types.length > 1) {
      h += '<div class="bk-step">' + esc(T.chooseType) + '</div><div class="bk-types">' + info.types.map(function (t) {
        return '<button type="button" class="bk-type' + (t.key === S.type ? ' on' : '') + '" data-type="' + esc(t.key) + '"><b>' + esc(LANG === 'de' ? t.de : t.en) + '</b><span>' + t.minutes + ' ' + esc(T.min) + '</span></button>';
      }).join('') + '</div>';
    }
    h += '<div id="bkTime"></div><div id="bkForm"></div>';
    $('bk').innerHTML = h;
    Array.prototype.forEach.call(document.querySelectorAll('.bk-type'), function (b) {
      b.addEventListener('click', function () {
        if (S.type === b.getAttribute('data-type')) return;
        S.type = b.getAttribute('data-type'); S.slot = ''; S.day = ''; S.from = '';
        render(); loadSlots();
      });
    });
    renderTime();
  }

  function groupSlots() {
    var groups = {}, order = [];
    (S.data ? S.data.days : []).forEach(function (d) {
      d.slots.forEach(function (iso) {
        var dt = new Date(iso), k = dayKey(dt);
        if (!groups[k]) { groups[k] = []; order.push(k); }
        groups[k].push(iso);
      });
    });
    order.sort();
    return { groups: groups, order: order };
  }

  function renderTime() {
    var box = $('bkTime');
    if (!box) return;
    if (S.slot) { box.innerHTML = ''; renderForm(); return; }
    $('bkForm').innerHTML = '';
    var h = '<div class="bk-step">' + esc(T.chooseTime) + '</div>';
    if (!S.data) { box.innerHTML = h + '<div class="bk-load"><div class="bk-spin"></div>' + esc(T.load) + '</div>'; return; }
    var g = groupSlots();
    if (!S.day || !g.groups[S.day]) S.day = g.order[0] || '';
    h += '<div class="bk-nav"><button type="button" class="bk-navbtn" id="bkPrev" aria-label="zurück"' + (S.data.prev ? '' : ' disabled') + '>‹</button><div class="bk-days" id="bkDays">' +
      g.order.map(function (k) {
        var d = new Date(g.groups[k][0]);
        return '<button type="button" class="bk-day' + (k === S.day ? ' on' : '') + '" data-day="' + k + '"><small>' + esc(fmt(d, { weekday: 'short' })) + '</small><b>' +
          esc(fmt(d, { day: 'numeric', month: 'short' })) + '</b></button>';
      }).join('') + '</div><button type="button" class="bk-navbtn" id="bkNext" aria-label="weiter"' + (S.data.next ? '' : ' disabled') + '>›</button></div>';
    if (!g.order.length) {
      h += '<div class="bk-empty">' + esc(T.noSlots) + (S.data.next ? '<br><button type="button" class="bk-btn" id="bkLater" style="width:auto;margin-top:12px">' + esc(T.later) + '</button>' : '') + '</div>';
    } else {
      h += '<div class="bk-slots">' + g.groups[S.day].map(function (iso) {
        return '<button type="button" class="bk-slot" data-slot="' + esc(iso) + '">' + esc(timeLabel(new Date(iso))) + '</button>';
      }).join('') + '</div>';
    }
    h += '<div class="bk-tz">🌍 ' + esc(T.tz + (TZ ? ': ' + TZ.replace(/_/g, ' ') : '')) + '</div>';
    box.innerHTML = h;
    Array.prototype.forEach.call(box.querySelectorAll('.bk-day'), function (b) {
      b.addEventListener('click', function () { S.day = b.getAttribute('data-day'); renderTime(); });
    });
    Array.prototype.forEach.call(box.querySelectorAll('.bk-slot'), function (b) {
      b.addEventListener('click', function () { S.slot = b.getAttribute('data-slot'); renderTime(); });
    });
    var on = box.querySelector('.bk-day.on'); if (on && on.scrollIntoView) on.scrollIntoView({ inline: 'center', block: 'nearest' });
    if ($('bkPrev')) $('bkPrev').addEventListener('click', function () { S.from = S.data.prev; S.day = ''; loadSlots(); });
    if ($('bkNext')) $('bkNext').addEventListener('click', function () { S.from = S.data.next; S.day = ''; loadSlots(); });
    if ($('bkLater')) $('bkLater').addEventListener('click', function () { S.from = S.data.next; S.day = ''; loadSlots(); });
  }

  function renderForm() {
    var ty = typeOf(S.type), g = S.info.guest || {};
    var v = S.form || { name: g.name || '', email: g.email || '', company: g.company || '', topic: '' };
    $('bkForm').innerHTML = '<div class="bk-step">' + esc(T.chooseTime) + '</div>' +
      '<div class="bk-chosen"><span>📅 ' + esc(longLabel(new Date(S.slot), ty.minutes)) + '</span><button type="button" id="bkChange">' + esc(T.change) + '</button></div>' +
      '<div class="bk-step">' + esc(T.details) + '</div>' +
      '<form id="bkF" novalidate>' +
      '<div class="bk-field"><label for="fName">' + esc(T.name) + ' *</label><input id="fName" autocomplete="name" maxlength="100" required value="' + esc(v.name) + '"></div>' +
      '<div class="bk-field"><label for="fMail">' + esc(T.email) + ' *</label><input id="fMail" type="email" inputmode="email" autocomplete="email" maxlength="200" required value="' + esc(v.email) + '"></div>' +
      '<div class="bk-field"><label for="fComp">' + esc(T.company) + ' *</label><input id="fComp" autocomplete="organization" maxlength="150" required value="' + esc(v.company) + '"></div>' +
      '<div class="bk-field"><label for="fTopic">' + esc(T.topic) + ' *</label><textarea id="fTopic" maxlength="1000" required placeholder="' + esc(T.topicPh) + '">' + esc(v.topic) + '</textarea></div>' +
      '<div class="bk-hp" aria-hidden="true"><label>Website<input id="fWeb" tabindex="-1" autocomplete="off"></label></div>' +
      '<div class="bk-err hidden" id="bkErr"></div>' +
      '<button class="bk-btn" id="bkGo" type="submit">' + esc(T.book) + '</button>' +
      '<div class="bk-privacy">' + esc(T.privacy) + '</div></form>';
    $('bkChange').addEventListener('click', function () { S.form = readForm(); S.slot = ''; renderTime(); });
    $('bkF').addEventListener('submit', function (e) { e.preventDefault(); submit(); });
    var first = !v.name ? $('fName') : (!v.email ? $('fMail') : (!v.company ? $('fComp') : $('fTopic')));
    if (first && window.innerWidth > 700) first.focus();
    $('bkForm').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function readForm() {
    return { name: $('fName').value.trim(), email: $('fMail').value.trim(), company: $('fComp').value.trim(), topic: $('fTopic').value.trim(), website: $('fWeb').value };
  }

  function showErr(msg) { var e = $('bkErr'); e.textContent = msg; e.classList.remove('hidden'); }

  function submit() {
    if (S.busy) return;
    var f = readForm();
    if (!f.name || !f.email || !f.company || !f.topic) { showErr(LANG === 'de' ? 'Bitte alle Felder ausfüllen.' : 'Please fill in all fields.'); return; }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(f.email)) { showErr(LANG === 'de' ? 'Bitte eine gültige E-Mail-Adresse angeben.' : 'Please enter a valid email address.'); return; }
    S.busy = true; $('bkGo').disabled = true; $('bkGo').textContent = T.booking; $('bkErr').classList.add('hidden');
    api('bookingCreate', [REF, { type: S.type, start: S.slot, name: f.name, email: f.email, company: f.company, topic: f.topic, website: f.website, lang: LANG }])
      .then(function (r) { S.busy = false; done(r); })
      .catch(function (e) {
        S.busy = false;
        var c = codeOf(e.message);
        if (c) return showMessage(c);
        $('bkGo').disabled = false; $('bkGo').textContent = T.book; showErr(stripCode(e.message));
        if (/vergeben|taken|nicht mehr buchbar|no longer/i.test(e.message)) { S.form = f; S.slot = ''; S.data = null; renderTime(); loadSlots(); }
      });
  }

  function done(r) {
    var start = new Date(r.start);
    $('bk').innerHTML = '<div class="bk-done"><div class="ok">✓</div><h1 class="bk-title">' + esc(T.done) + '</h1>' +
      '<div class="when">' + esc(longLabel(start, r.minutes)) + '</div>' +
      '<div class="muted">' + esc(T.with + ' ' + r.hosts.join(LANG === 'de' ? ' und ' : ' and ')) + ' · Google Meet</div>' +
      '<p>' + esc(T.invite) + ' <b>' + esc(r.email) + '</b>.</p><p class="small muted">' + esc(T.reschedule) + '</p></div>';
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function loadSlots() {
    S.data = null; renderTime();
    var reqType = S.type, reqFrom = S.from;
    api('bookingSlots', [REF, S.type, S.from]).then(function (d) {
      if (reqType !== S.type || reqFrom !== S.from) return;
      S.data = d; S.from = d.from; renderTime();
    }).catch(function (e) {
      var c = codeOf(e.message);
      if (c) return showMessage(c);
      var box = $('bkTime'); if (box) box.innerHTML = '<div class="bk-step">' + esc(T.chooseTime) + '</div><div class="bk-empty">' + esc(stripCode(e.message)) + '</div>';
    });
  }

  document.documentElement.lang = LANG;
  $('bkLoadTxt').textContent = T.load;
  $('bkFoot').textContent = T.foot;
  if (!REF.t && !REF.p) { showMessage('LINK'); return; }
  api('bookingInfo', [REF]).then(function (info) {
    S.info = info; S.type = info.types[0].key;
    document.title = (LANG === 'de' ? 'Termin mit ' : 'Meeting with ') + hostNames(info.hosts) + ' · Nexus Ethica';
    render(); loadSlots();
  }).catch(function (e) { showMessage(codeOf(e.message), stripCode(e.message)); });
})();
