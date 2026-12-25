/* Option B · 지도 고정. A pinned map, the day's list scrolling under it and driving it, the place
   buying list, a yen calculator, and one plain bottom sheet for details.
   Plain JS, no build step. Content comes from ./guide-data.js and is printed as given. */
(function () {
  'use strict';
  const G = window.GUIDE;
  if (!G || !window.FukuokaMap) return;

  const $ = (sel, root) => (root || document).querySelector(sel);
  const $$ = (sel, root) => Array.from((root || document).querySelectorAll(sel));
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
  const rich = s => esc(s).replace(/\*\*([^*\n]+)\*\*|==([^=\n]+)==/g, (m, strong, time) =>
    strong !== undefined ? '<strong>' + strong + '</strong>' : '<mark class="time-mark">' + time + '</mark>');
  const plain = s => String(s ?? '').replace(/\*\*([^*\n]+)\*\*|==([^=\n]+)==/g, (m, a, b) => a ?? b);

  const places = G.places;
  const STORE = 'fukuoka-guide-ui:option-b';
  const LAYERS = [['food', '맛집·카페'], ['shop', '쇼핑'], ['sight', '명소']];
  const L = G.meta.labels || {};
  const num = new Intl.NumberFormat('ko-KR');
  const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  const ICON = {
    check: '<svg class="icon" viewBox="0 0 20 20" width="20" height="20" aria-hidden="true" focusable="false"><path d="M4.5 10.5 8 14l7.5-8"/></svg>',
    route: '<svg class="icon leg-glyph" viewBox="0 0 20 20" width="14" height="14" aria-hidden="true" focusable="false"><path d="M4 16V9.5a3 3 0 0 1 3-3h8.5"/><path d="M12.5 3.5l3 3-3 3"/></svg>',
    chevron: '<svg class="icon" viewBox="0 0 20 20" width="16" height="16" aria-hidden="true" focusable="false"><path d="M7.5 4.5 13 10l-5.5 5.5"/></svg>'
  };

  /* ---------- the plan, prepared once ---------- */
  const coordsOf = id => { const p = places[id]; return p && Array.isArray(p.coords) && p.coords.length === 2 ? p.coords : null; };
  const regionOf = id => { const c = coordsOf(id); return !c ? null : c[0] > 130.5 ? 'dazaifu' : (id === 'international' || id === 'domestic' || c[0] > 130.438) ? 'airport' : 'city'; };
  function metres(a, b) {
    const rad = Math.PI / 180, lat = (a[1] + b[1]) / 2 * rad;
    return Math.hypot((b[0] - a[0]) * rad * Math.cos(lat), (b[1] - a[1]) * rad) * 6371008.8;
  }
  function buildDay(src) {
    const sections = [], stops = [], byNumber = {};
    let section = null, last = null;
    src.items.forEach(item => {
      if (item.type === 'section') { section = {titleKo: item.titleKo, stops: []}; sections.push(section); return; }
      if (item.type === 'leg') { if (last && !last.leg) last.leg = item; return; }
      if (item.type !== 'stop') return;
      if (!section) { section = {titleKo: '', stops: []}; sections.push(section); }
      const ids = item.choices && item.choices.length ? item.choices.map(c => c.id) : [item.id];
      const anchor = ids.find(coordsOf) || null;
      const stop = {src: item, number: String(item.number), section: sections.length - 1, ids: ids, anchor: anchor, region: anchor ? regionOf(anchor) : null, block: 0, leg: null};
      section.stops.push(stop); stops.push(stop); byNumber[stop.number] = stop; last = stop;
    });
    /* Camera blocks: the stops of one section and region. A hop of more than 1.2 km starts a new
       block, so a walk back across town does not flatten everything else into one dot. */
    const blocks = [];
    let prev = null;
    stops.forEach(stop => {
      if (stop.anchor) {
        const far = prev && metres(coordsOf(prev.anchor), coordsOf(stop.anchor)) > 1200;
        if (!prev || prev.section !== stop.section || prev.region !== stop.region || far) blocks.push([]);
        prev = stop;
      } else if (!blocks.length) blocks.push([]);
      stop.block = blocks.length - 1;
      stop.ids.forEach(id => { if (coordsOf(id) && !blocks[stop.block].includes(id)) blocks[stop.block].push(id); });
    });
    /* Straight segments between consecutive stops; a meal with alternatives fans out to each of them. */
    const segments = [];
    stops.forEach((stop, i) => {
      const next = stops[i + 1];
      if (!next) return;
      const fan = stop.ids.length > 1 || next.ids.length > 1;
      stop.ids.forEach(from => next.ids.forEach(to => {
        if (from !== to && coordsOf(from) && coordsOf(to) && regionOf(from) === regionOf(to)) segments.push({from: from, to: to, n: stop.number, alt: fan, meal: stop.ids.length > 1 ? stop.number : next.number});
      }));
    });
    const visits = [];
    stops.forEach(stop => stop.ids.forEach(id => { if (coordsOf(id)) visits.push({number: stop.number, id: id, alt: stop.ids.length > 1}); }));
    const extraIds = [];
    stops.forEach(stop => (stop.src.relatedIds || []).concat(stop.src.optionalIds || []).forEach(id => { if (coordsOf(id) && !extraIds.includes(id)) extraIds.push(id); }));
    /* The day's main region: where most of its stops are. Shown whole when the day opens at its first stop. */
    const count = {};
    visits.forEach(v => { const r = regionOf(v.id); count[r] = (count[r] || 0) + 1; });
    const main = Object.keys(count).sort((a, b) => count[b] - count[a])[0];
    const overview = [];
    visits.forEach(v => { if (regionOf(v.id) === main && !overview.includes(v.id)) overview.push(v.id); });
    return {src: src, day: src.day, overview: overview, sections: sections, stops: stops, byNumber: byNumber, blocks: blocks, segments: segments, visits: visits, extraIds: extraIds};
  }
  const DAYS = G.days.map(buildDay);
  const dayOf = n => DAYS.find(d => d.day === Number(n)) || DAYS[0];

  const state = {tab: null, day: DAYS[0].day, stop: null, layers: new Set(), sheet: null, at: {}};

  /* ---------- elements ---------- */
  const root = document.documentElement, app = $('#app');
  const topbar = $('#topbar'), dayTabs = $('#day-tabs');
  const mapwrap = $('#mapwrap'), mapFrame = $('#map'), regionTag = $('#map-region');
  const layerBtn = $('#btn-layers'), layerMenu = $('#layer-menu'), mapTools = $('.map-tools');
  const viewPlan = $('#view-plan'), viewCalc = $('#view-calc'), viewBuy = $('#view-buy');
  const tabPlan = $('#tab-plan'), tabCalc = $('#tab-calc'), tabBuy = $('#tab-buy');
  const sheet = $('#sheet'), sheetTitle = $('#sheet-title'), sheetBody = $('#sheet-body');

  /* ---------- pieces of markup ---------- */
  /* The list badge is drawn exactly like the map pin. */
  const pin = number => '<svg class="badge" viewBox="-13 -13 26 26" width="26" height="26" aria-hidden="true" focusable="false"><circle r="13"/>' +
    '<text text-anchor="middle" dominant-baseline="central" font-size="12">' + esc(number) + '</text></svg>';
  /* Display only: a leading clock time is set in the accent, the words after it in secondary text. Nothing is computed from it. */
  function timeHtml(text) {
    const m = /^(\d{1,2}:\d{2}(?:\s*–\s*\d{1,2}:\d{2})?)\s*(.*)$/.exec(String(text ?? ''));
    if (!m) return '<span class="words">' + rich(text) + '</span>';
    return '<span class="clock">' + esc(m[1]) + '</span>' + (m[2] ? '<span class="words">' + rich(m[2]) + '</span>' : '');
  }
  function thumb(p, cls) {
    const im = p && p.image;
    if (!im) return '<span class="' + cls + '" aria-hidden="true"></span>';
    return '<span class="' + cls + (im.objectFit === 'contain' ? ' is-contain' : '') + '"><img src="' + esc(im.src) + '" alt="' + esc(im.altKo || '') +
      '" width="64" height="64" loading="lazy" decoding="async"' + (im.objectPosition ? ' style="object-position:' + esc(im.objectPosition) + '"' : '') + '></span>';
  }
  function photo(p) {
    const im = p && p.image;
    if (!im) return '';
    return '<figure class="photo' + (im.objectFit === 'contain' ? ' is-contain' : '') + '"><img src="' + esc(im.src) + '" alt="' + esc(im.altKo || '') +
      '" width="320" height="180" loading="lazy" decoding="async"' + (im.objectPosition ? ' style="object-position:' + esc(im.objectPosition) + '"' : '') + '></figure>';
  }
  const dayTag = (day, timeKo) => '<span class="tagged"><span class="tag">' + esc(day) + '일차</span><span class="tag-time">' + rich(timeKo) + '</span></span>';
  const isJa = text => /[\u3040-\u30ff\u3400-\u9fff]/.test(String(text ?? ''));
  const original = (text, cls) => text ? '<span class="' + cls + '"' + (isJa(text) ? ' lang="ja"' : '') + '>' + esc(text) + '</span>' : '';
  const outLink = (url, label, cls) => '<a class="' + cls + '" href="' + esc(url) + '" target="_blank" rel="noopener noreferrer">' + rich(label) + '</a>';
  /* Where a place sits in the trip: one tag per day it appears on, or "선택" when it is an extra. */
  function planTags(p) {
    const plan = p.plan || [];
    if (!plan.length) return p.support ? '' : '<span class="tag tag--quiet">선택</span>';
    const seen = new Set();
    let html = '';
    plan.forEach(entry => { if (!seen.has(entry.day)) { seen.add(entry.day); html += dayTag(entry.day, entry.timeKo); } });
    if (plan.every(entry => entry.role === 'optional')) html += '<span class="tag tag--quiet">선택</span>';
    return html;
  }
  function legLink(leg, labelled) {
    const says = plain((leg.fromKo && leg.toKo ? leg.fromKo + '에서 ' + leg.toKo + '까지 ' : '') + (leg.titleKo || leg.modeKo) + ' ' + leg.durationKo + (leg.distanceKo ? ' ' + leg.distanceKo : '') + ', 구글 지도 길찾기');
    return '<a class="leg-link" href="' + esc(leg.url) + '" target="_blank" rel="noopener noreferrer" aria-label="' + esc(says) + '">' +
      (labelled && leg.labelKo ? '<span class="leg-label">' + rich(leg.labelKo) + '</span>' : '') +
      '<span class="leg-mode">' + rich(leg.titleKo || leg.modeKo) + '</span><span class="leg-dur">' + ICON.route + rich(leg.durationKo) + '</span>' +
      (leg.distanceKo ? '<span class="leg-dist">' + rich(leg.distanceKo) + '</span>' : '') + '</a>';
  }
  function legNotes(leg) {
    return (leg.routeKo ? '<p class="leg-route">' + rich(leg.routeKo) + '</p>' : '') +
      (leg.timetableUrl ? outLink(leg.timetableUrl, L.serviceInfoLink || '운행 안내', 'leg-more') : '');
  }
  /* Departures are time-critical, so the timetable is always open; only the boarding notes fold away.
     One header for the three columns; each group's "from → to" is a caption above its own rows. */
  function timetable(tt) {
    let html = '';
    if (tt.single) {
      const one = tt.single;
      html += '<p class="tt-single"><b>' + rich(one.departKo) + '</b> ' + rich(one.fromKo) + ' <span aria-hidden="true">→</span> <b>' + rich(one.arriveKo) + '</b> ' + rich(one.toKo) +
        (one.connectionKo ? '<span class="tt-conn">' + rich(one.connectionKo) + '</span>' : '') + '</p>';
    }
    const guide = tt.guide;
    if (tt.table && tt.table.groups && tt.table.groups.length) {
      const t = tt.table, heads = [L.depart || '출발', L.arrive || '도착', L.service || '교통편'];
      /* The planned departure is the first option in the data; rows are then shown in departure order. */
      const planned = (t.groups[0].rows || [])[0];
      const byTime = rows => rows.slice().sort((a, b) => plain(a.departKo).localeCompare(plain(b.departKo)));
      const loose = t.groups.filter(g => !g.endpointsKo), named = t.groups.filter(g => g.endpointsKo);
      const groups = named.map(g => ({captionKo: g.endpointsKo, rows: byTime(g.rows || [])}));
      if (loose.length) groups.unshift({captionKo: t.captionKo, rows: byTime(loose.reduce((all, g) => all.concat(g.rows || []), []))});
      html += '<div class="tt"><p class="tt-row tt-heads" aria-hidden="true">' + heads.slice(0, 2).map(h => '<span>' + esc(h) + '</span>').join('') + '</p>' +
        groups.map(g => '<table class="tt-group"><caption>' + rich(g.captionKo) + '</caption>' +
          '<thead class="vh"><tr>' + heads.map(h => '<th scope="col">' + esc(h) + '</th>').join('') + '</tr></thead><tbody>' +
          g.rows.map(r => '<tr class="tt-row"><td class="tt-time">' + rich(r.departKo) + '</td><td class="tt-time">' + rich(r.arriveKo) +
            (r === planned ? '<span class="tag tag--quiet tt-plan">기본</span>' : '') + '</td><td class="tt-service">' + rich(r.serviceKo) +
            (r.fromKo ? '<span class="tt-from">' + rich(r.fromKo) + '</span>' : '') + '</td></tr>').join('') + '</tbody></table>').join('') + '</div>';
    }
    if (guide) {
      /* The fallback line stays in view under the timetable; only the per-option notes fold away. */
      if (guide.routeKo) html += '<p class="leg-route tt-fallback">' + rich(guide.routeKo) + '</p>';
      const notes = (guide.notes || []).filter(n => n.textKo || (n.legs || []).length || (n.links || []).length);
      if (notes.length || guide.timetableUrl) {
        html += '<details class="fold"><summary>' + ICON.chevron + '<span>' + rich(guide.summaryKo) + '</span></summary><div class="fold-body">' +
          (guide.timetableUrl ? outLink(guide.timetableUrl, L.timetableLink || '공식 시간표', 'leg-more') : '') +
          notes.map(n => '<div class="tt-note"><p class="tt-head">' + rich(n.headKo) + '</p>' + (n.textKo ? '<p>' + rich(n.textKo) + '</p>' : '') +
            (n.legs || []).map(l => legLink(l, true) + legNotes(l)).join('') +
            ((n.links || []).length ? '<p class="tt-links">' + n.links.map(k => outLink(k.url, k.labelKo, 'leg-more')).join('') + '</p>' : '') + '</div>').join('') +
          '</div></details>';
      }
    }
    return html;
  }
  function legRow(leg) {
    return '<li class="leg ' + (leg.walking ? 'is-walk' : 'is-ride') + '"><div class="leg-main">' + legLink(leg, false) + legNotes(leg) +
      (leg.timetable ? timetable(leg.timetable) : '') + '</div></li>';
  }
  /* Meal alternatives are stacked rows on every day. */
  function altList(stop) {
    const ways = stop.choices.filter(c => c.legIn || c.legOut);
    return '<p class="pick">' + esc(L.pickOne || '한 곳 선택') + '</p><ul class="alts">' + stop.choices.map(c => {
      const p = places[c.id] || {};
      return '<li class="alt"><button type="button" class="alt-main" data-place="' + esc(c.id) + '">' + thumb(p, 'thumb') +
        '<span class="alt-text"><span class="alt-name">' + rich(c.nameKo) + (c.recommended ? ' <span class="tag">추천</span>' : '') + '</span>' +
        original(c.originalName || p.originalName, 'ja-name') +
        (c.menuKo ? '<span class="alt-menu">' + rich(c.menuKo) + '</span>' : '') +
        (c.tipKo ? '<span class="alt-tip">' + rich(c.tipKo) + '</span>' : '') +
        (c.hoursKo ? '<span class="alt-tip">' + rich(c.hoursKo) + '</span>' : '') + '</span></button></li>';
    }).join('') + '</ul>' +
      (ways.length ? '<details class="fold"><summary>' + ICON.chevron + '<span>' + esc(L.toAndFrom || '오가는 길') + '</span></summary><div class="fold-body">' +
        ways.map(c => '<div class="tt-note"><p class="tt-head">' + rich(c.nameKo) + '</p>' +
          (c.legIn ? legLink(c.legIn, true) + legNotes(c.legIn) : '') + (c.legOut ? legLink(c.legOut, true) + legNotes(c.legOut) : '') + '</div>').join('') + '</div></details>' : '');
  }
  function stopRow(day, stop) {
    const s = stop.src, meal = !!(s.choices && s.choices.length);
    /* The heading (number, time, title, Japanese name) opens the stop's page; a meal has none, so its heading only selects it. */
    let html = '<li class="stop" id="stop-' + day.day + '-' + esc(stop.number) + '" data-stop="' + esc(stop.number) + '">' +
      '<div class="stop-pin"' + (meal ? '' : ' data-detail="' + esc(stop.number) + '"') + '>' + pin(stop.number) + '</div>' +
      '<div class="stop-body"><div class="stop-head"' + (meal ? ' data-go="' : ' data-detail="') + esc(stop.number) + '">' +
      '<div class="stop-meta"><span class="stop-time">' + timeHtml(s.timeKo) +
      (stop.anchor ? '' : '<span class="tag tag--quiet">지도에 없음</span>') + '</span>' +
      (meal ? '' : '<span class="more" aria-hidden="true">자세히</span>') + '</div>' +
      '<h3 class="stop-title"><button type="button" class="stop-go"' + (meal ? '' : ' aria-label="' + esc(plain(s.titleKo)) + ' 자세히"') + '>' + rich(s.titleKo) + '</button></h3>' +
      (meal ? '' : original(s.originalName || (places[s.id] || {}).originalName, 'ja-name ja-name--stop')) + '</div>';
    if (s.noteKo) html += '<p class="stop-note">' + rich(s.noteKo) + '</p>';
    if (s.bulletsKo && s.bulletsKo.length) html += '<ul class="bullets">' + s.bulletsKo.map(b => '<li>' + rich(b) + '</li>').join('') + '</ul>';
    if (s.choices && s.choices.length) html += altList(s);
    return html + '</div></li>' + (stop.leg ? legRow(stop.leg) : '');
  }
  function renderDay(day) {
    let html = '<header class="day-head"><h1 class="day-title">' + rich(day.src.titleKo) + '</h1><p class="day-sum">' + rich(day.src.summaryKo) + '</p>' +
      '<p class="day-hint">제목을 누르면 상세 정보, 이동 시간을 누르면 길찾기가 열려요.</p></header>';
    day.sections.forEach(sec => {
      html += '<section class="block">' + (sec.titleKo ? '<h2 class="sec-title">' + rich(sec.titleKo) + '</h2>' : '') +
        '<ol class="stops">' + sec.stops.map(stop => stopRow(day, stop)).join('') + '</ol></section>';
    });
    const next = DAYS.find(d => d.day === day.day + 1);
    html += '<footer class="day-end"><p class="day-note">' + rich(G.meta.itineraryNoteKo) + '</p>' +
      (next ? '<a class="day-next" href="#/day/' + next.day + '" data-nav="push" data-daylink="' + next.day + '"><span class="tag">' + next.day + '일차</span><span>' + rich(next.src.titleKo) + '</span></a>' : '') + infoFooter() + '</footer>';
    viewPlan.innerHTML = html;
  }

  function placeRow(id) {
    const p = places[id];
    if (!p) return '';
    const tags = planTags(p);
    return '<li><button type="button" class="place-row' + (p.image ? '' : ' place-row--plain') + '" data-place="' + esc(id) + '">' + (p.image ? thumb(p, 'thumb thumb--row') : '') +
      '<span class="place-text"><span class="place-name">' + rich(p.nameKo) + '</span>' + original(p.originalName, 'ja-name') +
      (p.areaKo ? '<span class="place-area">' + rich(p.areaKo) + '</span>' : '') +
      (tags ? '<span class="place-tags">' + tags + '</span>' : '') + '</span></button></li>';
  }
  function infoFooter() {
    const credits = Object.keys(places).map(id => places[id]).filter(p => p.image && p.image.creditKo).map(p =>
      '<li><a href="' + esc(p.image.sourceUrl) + '" target="_blank" rel="noopener noreferrer"><span class="credit-name">' + rich(p.nameKo) + '</span><span>' + rich(p.image.creditKo) + '</span></a>' +
      (p.image.licenseUrl ? '<a class="credit-lic" href="' + esc(p.image.licenseUrl) + '" target="_blank" rel="noopener noreferrer">이용 조건</a>' : '') + '</li>').join('');
    return '<div class="info"><details class="credits"><summary>' + ICON.chevron + '<span>사진 출처</span></summary><ul>' + credits + '</ul></details>' +
      '<p class="info-line"><a href="' + esc(G.meta.mapAttributionUrl) + '" target="_blank" rel="noopener noreferrer">' + rich(G.meta.mapAttributionKo) + '</a></p>' +
      (G.meta.mapHintKo ? '<p class="info-line">' + rich(G.meta.mapHintKo) + '</p>' : '') + (G.meta.baseNoteKo ? '<p class="info-line">' + rich(G.meta.baseNoteKo) + '</p>' : '') +
      '<p class="info-line">홈 화면에 추가하면 앱처럼 열려요. 브라우저의 공유 또는 메뉴에서 ‘홈 화면에 추가’를 누르세요.</p></div>';
  }
  /* ---------- 살 것 ---------- */
  const B = G.buyList || {shops: []};
  function buyItem(item) {
    return '<li class="buy-item"><button type="button" class="buy-photo" data-zoom="' + esc(item.image) + '" data-alt="' + esc(plain(item.nameKo)) + '" aria-label="' + esc(plain(item.nameKo)) + ' 사진 크게 보기">' +
      '<img src="' + esc(item.image) + '" alt="" width="68" height="68" loading="lazy" decoding="async"></button>' +
      '<div class="buy-text"><p class="buy-name">' + rich(item.nameKo) + (item.sizeKo ? '<span class="buy-size">' + rich(item.sizeKo) + '</span>' : '') + '</p>' +
      (item.nameJa ? '<p class="ja-name" lang="ja">' + esc(item.nameJa) + '</p>' : '') +
      '<p class="buy-price"><span class="buy-yen">¥' + num.format(item.yen) + '</span><span class="buy-won">환급 후 약 ' + num.format(item.won) + '원</span></p></div></li>';
  }
  function renderBuy() {
    let html = '<header class="day-head"><h1 class="day-title">' + rich(B.titleKo) + '</h1>' + '</header>';
    B.shops.forEach((shop, i) => {
      html += '<section class="block shop" id="shop-' + i + '"><p class="sec-title">' + rich(shop.whenKo) + '</p>' +
        '<h2 class="shop-name">' + rich(shop.nameKo) + '</h2>' + original(shop.originalName, 'ja-name ja-name--block') +
        '<p class="shop-where"><span>' + rich(shop.whereKo) + '</span>' + (shop.url ? outLink(shop.url, L.directions || '현위치에서 길찾기', 'leg-more') : '') + '</p>' +
        '<ul class="buy-items">' + (shop.items || []).map(buyItem).join('') + '</ul>' +
        ((shop.alternativeItems || []).length ? '<h3 class="buy-alt">' + rich(B.alternativesKo) + '</h3><ul class="buy-items">' + shop.alternativeItems.map(buyItem).join('') + '</ul>' : '') +
        '</section>';
    });
    viewBuy.innerHTML = html;
  }

  /* ---------- 계산기: the guide's yen to won calculator, on the guide's reference rate ---------- */
  let calcRefresh = null;
  function renderCalc() {
    viewCalc.innerHTML = '<header class="day-head"><h1 class="day-title">계산기</h1></header>' +
      '<section class="block calc" id="buy-calc">' +
      '<div class="calc-fields"><label for="calc-yen"><span>세금 포함 가격 (엔)</span>' +
      '<input id="calc-yen" type="text" inputmode="numeric" enterkeyhint="done" placeholder="예: 2,970" autocomplete="off" maxlength="24" aria-describedby="calc-hint">' +
      '<span class="calc-hint" id="calc-hint" hidden>숫자만 입력하세요. 예: 2,970</span></label>' +
      '<label for="calc-tax"><span>소비세율</span><select id="calc-tax"><option value="10">10% · 일반 상품</option>' +
      '<option value="8">8% · 포장 식품</option></select></label></div>' +
      '<div class="calc-totals"><div class="calc-total"><label for="calc-won">원화 예상 금액</label>' +
      '<output id="calc-won" for="calc-yen" aria-live="polite">—</output></div>' +
      '<div class="calc-total"><label for="calc-refund">환급 후 예상 금액</label>' +
      '<output id="calc-refund" for="calc-yen calc-tax" aria-live="polite">—</output></div></div>' +
      '<p class="calc-rate"><span id="calc-rate-info"></span> ' +
      '<a class="leg-more" id="calc-rate-source" href="https://www.exchangerate-api.com" target="_blank" rel="noopener noreferrer" hidden>ExchangeRate-API</a></p></section>';
    const amount = $('#calc-yen'), rate = $('#calc-tax'), result = $('#calc-won'), refund = $('#calc-refund');
    const rateInfo = $('#calc-rate-info'), rateSource = $('#calc-rate-source');
    /* The live rate works as in the guide: one request to ExchangeRate-API, kept on the device until
       its next update; offline or on any failure the guide's reference rate is used, silently. */
    const storageKey = 'fukuoka:fx:JPY-KRW:v1';
    const referenceRate = Number(B.wonPerYen);
    const rateFormat = new Intl.NumberFormat('ko-KR', {maximumFractionDigits: 2});
    let quote = null, pending = false, retryAfter = 0, timer = 0;
    function validQuote(q) {
      return q && Number.isFinite(q.rate) && q.rate > 0 &&
        Number.isSafeInteger(q.asOf) && q.asOf > 0 && q.asOf <= Date.now() + 300000 &&
        Number.isSafeInteger(q.next) && q.next > q.asOf && q.next - q.asOf < 7 * 86400000;
    }
    try {
      const kept = JSON.parse(localStorage.getItem(storageKey));
      if (validQuote(kept)) quote = kept;
    } catch (error) {}
    function update() {
      const wonPerYen = quote ? quote.rate : referenceRate;
      const raw = amount.value.normalize('NFKC').trim();
      const value = raw.replace(/^[¥￥]\s*/, '').replace(/\s*[円엔]$/, '');
      const yen = Number(value.replace(/,/g, ''));
      const valid = /^(?:\d+|\d{1,3}(?:,\d{3})+)$/.test(value) && Number.isSafeInteger(yen) && yen <= 999999999;
      amount.setAttribute('aria-invalid', String(Boolean(raw) && !valid));
      $('#calc-hint').hidden = !raw || valid;
      /* Both figures at once: the plain conversion, and the same price with the consumption tax refunded. */
      result.value = raw && valid ? '약 ' + num.format(Math.round(yen * wonPerYen)) + '원' : '—';
      refund.value = raw && valid ? '약 ' + num.format(Math.round(yen * wonPerYen / (1 + Number(rate.value) / 100))) + '원' : '—';
    }
    function showRate() {
      const date = quote ? new Date(quote.asOf).toISOString().slice(0, 10).replace(/-/g, '.') : '';
      const label = quote ? date + (navigator.onLine && Date.now() < quote.next ? ' 기준' : ' 저장 환율') : '가이드 참고 환율';
      rateInfo.textContent = label + ' · 100엔 ≈ ' + rateFormat.format(100 * (quote ? quote.rate : referenceRate)) + '원';
      rateSource.hidden = !quote;
      update();
    }
    async function refreshRate() {
      clearTimeout(timer);
      if (viewCalc.hidden || document.hidden) return;
      showRate();
      if (pending || !navigator.onLine) return;
      const due = Math.max(quote ? quote.next : 0, retryAfter) - Date.now();
      if (due > 0) { timer = setTimeout(refreshRate, Math.min(due + 1000, 2147483647)); return; }
      pending = true;
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 8000);
      try {
        const response = await fetch('https://open.er-api.com/v6/latest/JPY', {
          cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer', signal: controller.signal
        });
        if (!response.ok) throw new Error('Rate unavailable');
        const data = await response.json();
        const latest = {rate: data.rates && data.rates.KRW, asOf: data.time_last_update_unix * 1000, next: data.time_next_update_unix * 1000};
        if (data.result !== 'success' || data.base_code !== 'JPY' || !validQuote(latest)) throw new Error('Invalid rate');
        if (!quote || latest.asOf >= quote.asOf) {
          quote = latest;
          try { localStorage.setItem(storageKey, JSON.stringify(latest)); } catch (error) {}
        }
        retryAfter = Date.now() + 3600000;
      } catch (error) {
        retryAfter = Date.now() + 20 * 60000;
      } finally {
        clearTimeout(timeout);
        pending = false;
        refreshRate();
      }
    }
    calcRefresh = refreshRate;
    window.addEventListener('online', refreshRate);
    window.addEventListener('offline', refreshRate);
    document.addEventListener('visibilitychange', refreshRate);
    amount.addEventListener('input', update);
    rate.addEventListener('change', update);
    showRate();
  }

  /* ---------- sheet content ---------- */
  function facts(p) {
    let html = '';
    if (p.whatKo) html += '<p class="what">' + rich(p.whatKo) + '</p>';
    else if (p.descriptionKo) html += '<p class="what what--plain">' + rich(p.descriptionKo) + '</p>';
    if (p.detailBulletsKo && p.detailBulletsKo.length) html += '<ul class="bullets">' + p.detailBulletsKo.map(b => '<li>' + rich(b) + '</li>').join('') + '</ul>';
    if (p.tipKo) html += '<p class="tip">' + rich(p.tipKo) + '</p>';
    const rows = [];
    if (p.hoursKo) rows.push(['영업시간', rich(p.hoursKo)]);
    if (p.dietKo) rows.push(['주문 메모', rich(p.dietKo)]);
    if (rows.length) html += '<dl class="facts">' + rows.map(r => '<div><dt>' + r[0] + '</dt><dd>' + r[1] + '</dd></div>').join('') + '</dl>';
    if (p.requestJa) html += '<div class="request"><p class="request-label">직원에게 보여주기</p><p class="request-ja" lang="ja">' + esc(p.requestJa) + '</p></div>';
    /* The brand list and the station note are HTML fragments in the guide data; they are printed as given. */
    if (p.brandHtml) html += '<details class="fold brands"><summary>' + ICON.chevron + '<span>' + esc(L.brands || '브랜드·층 보기') + '</span></summary>' + p.brandHtml + '</details>';
    else if (p.brands && p.brands.rows && p.brands.rows.length) {
      html += '<div class="brands"><div class="brand-list"><h4>' + rich(p.brands.titleKo) + '</h4><ul>' + p.brands.rows.map(row =>
        '<li class="brand-row"><div>' + (row.url ? '<a href="' + esc(row.url) + '" target="_blank" rel="noopener noreferrer">' + rich(row.nameKo) + '</a>' : '<strong>' + rich(row.nameKo) + '</strong>') +
        '<span class="brand-location">' + rich(row.locationKo) + '</span></div>' + (row.notes || []).map(n => '<p>' + rich(n) + '</p>').join('') + '</li>').join('') + '</ul></div></div>';
    }
    if (p.detailHtml) html += '<div class="extra">' + p.detailHtml + '</div>';
    return html;
  }
  /* Two links, in this order: the place's Google Maps page, then directions from where you are. */
  function links(p) {
    if (!p.mapUrl) return '';
    const m = /[?&]destination=([^&]+)/.exec(p.mapUrl);
    return '<div class="btns">' + (m ? outLink('https://www.google.com/maps/search/?api=1&query=' + m[1], '구글 지도', 'btn btn--primary') : '') +
      outLink(p.mapUrl, L.directions || '현위치에서 길찾기', 'btn') + '</div>';
  }
  /* A shop that has things on the buying list links straight to them. */
  function buyLink(id) {
    const i = B.shops.findIndex(shop => shop.placeId && shop.placeId === id && (shop.items || []).length);
    return i < 0 ? '' : '<a class="text-link" href="#/buy/' + i + '" data-nav="replace">살 것 보기</a>';
  }
  /* Name once in the header; then the Japanese name, area and day tag; the two map buttons; the photo; the facts. */
  function sheetTop(p, tags) {
    return '<div class="sheet-meta">' + (p.originalName ? '<p>' + original(p.originalName, 'ja-name') + '</p>' : '') +
      (p.areaKo ? '<p>' + rich(p.areaKo) + '</p>' : '') + (tags ? '<p class="place-tags">' + tags + '</p>' : '') + '</div>' +
      links(p) + photo(p) + facts(p) + buyLink(p.id);
  }
  function planRows(p) {
    const plan = p.plan || [];
    if (!plan.length) return '';
    return '<section class="sheet-sec"><h3 class="sheet-h">일정에서 보기</h3><ul class="plan-rows">' + plan.map(entry =>
      '<li><a class="plan-row" href="#/day/' + esc(entry.day) + '/stop/' + esc(entry.number) + '" data-nav="replace">' + pin(entry.number) +
      '<span class="plan-text"><span class="plan-when">' + dayTag(entry.day, entry.timeKo) + (entry.role === 'optional' ? '<span class="tag tag--quiet">선택</span>' : '') + '</span>' +
      '<span class="plan-title">' + rich(entry.titleKo) + '</span></span></a></li>').join('') + '</ul></section>';
  }
  function sheetPlace(id) {
    const p = places[id];
    return {title: rich(p.nameKo), html: sheetTop(p, planTags(p)) + planRows(p)};
  }
  function sheetStop(day, stop) {
    const s = stop.src, p = places[s.id] || {};
    let html;
    if (s.choices && s.choices.length) {
      html = '<div class="sheet-meta"><p class="place-tags">' + dayTag(day.day, s.timeKo) + '</p></div>' +
        '<section><h3 class="sheet-h">' + esc(L.pickOne || '한 곳 선택') + '</h3><ul class="place-list">' + s.choices.map(c => placeRow(c.id)).join('') + '</ul></section>';
    } else html = sheetTop(p, dayTag(day.day, s.timeKo));
    const related = s.relatedIds || [], optional = s.optionalIds || [], walks = s.walks || [];
    if (related.length || walks.length) {
      html += '<section class="sheet-sec"><h3 class="sheet-h">' + esc(L.related || '함께 들를 곳') + '</h3>' + (related.length ? '<ul class="place-list">' + related.map(placeRow).join('') + '</ul>' : '') +
        walks.map(l => legLink(l, true) + legNotes(l)).join('') + '</section>';
    }
    if (optional.length) html += '<section class="sheet-sec"><h3 class="sheet-h">' + esc(L.optional || '시간이 남으면') + '</h3><ul class="place-list">' + optional.map(placeRow).join('') + '</ul></section>';
    return {title: rich(s.titleKo), html: html};
  }
  /* The places of one layer that are not on this day's plan, by name, for the region the map is showing. */
  function sheetLayer(key) {
    const layer = LAYERS.find(l => l[0] === key), day = dayOf(state.day), region = map.region();
    const ids = [];
    G.libraries.forEach(lib => { if (lib.category === key) lib.placeIds.forEach(id => {
      if (!ids.includes(id) && coordsOf(id) && regionOf(id) === region && !day.visits.some(v => v.id === id)) ids.push(id);
    }); });
    /* Places that are on no day come first, then the ones that belong to another day. */
    ids.sort((a, b) => Number(!!(places[a].plan || []).length) - Number(!!(places[b].plan || []).length));
    return {title: esc(layer[1]), html: '<div class="sheet-meta sheet-meta--row"><p>' + esc(map.regionName()) + ' · 이 날 방문지 외</p>' +
      '<button type="button" class="text-link" data-layer-off="' + esc(key) + '">끄기</button></div>' +
      (ids.length ? '<ul class="place-list">' + ids.map(placeRow).join('') + '</ul>' : '<p class="empty">이 지역에는 없어요.</p>')};
  }
  function sheetContent(target) {
    if (target.type === 'place') return sheetPlace(target.id);
    if (target.type === 'layer') return sheetLayer(target.key);
    const day = dayOf(target.day);
    return sheetStop(day, day.byNumber[target.stop]);
  }
  let opener = null;
  function openSheet(content, animate, scrollTop) {
    sheetTitle.innerHTML = content.title;
    sheetBody.innerHTML = content.html;
    if (!sheet.open) {
      /* Focus is handed back by hand on close (without scrolling), so the list never moves under the sheet. */
      opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
      if (opener) opener.blur();
      root.classList.add('sheet-open');
      sheet.showModal();
      if (animate && !reduceMotion.matches && sheet.animate) {
        sheet.animate([{transform: 'translateY(32px)', opacity: 0}, {transform: 'none', opacity: 1}], {duration: 200, easing: 'cubic-bezier(.2,.7,.2,1)'});
      }
    }
    sheetBody.scrollTop = scrollTop || 0;   /* after showModal: its focus step can scroll the body */
  }
  function closeSheet() {
    if (!sheet.open) { root.classList.remove('sheet-open'); return; }
    /* Closing hands focus back to the row that opened the sheet; the list must not move because of it. */
    const y = window.scrollY;
    lockUntil = performance.now() + 300;
    sheet.close();
    root.classList.remove('sheet-open');
    if (opener && opener.isConnected) opener.focus({preventScroll: true});
    opener = null;
    if (window.scrollY !== y) window.scrollTo(0, y);
  }

  /* ---------- map ---------- */
  function obstacles() {
    const box = mapFrame.getBoundingClientRect();
    return [mapTools, regionTag, layerMenu].filter(el => el && !el.hidden && el.offsetWidth).map(el => {
      const r = el.getBoundingClientRect();
      return {x: r.left - box.left - 4, y: r.top - box.top - 4, w: r.width + 8, h: r.height + 8};
    });
  }
  const map = window.FukuokaMap.create(mapFrame, {
    obstacles: obstacles,
    onRegion: (key, label) => { regionTag.textContent = label; },
    onZoom: at => { $('#btn-zoom-out').disabled = at.atMin; $('#btn-zoom-in').disabled = at.atMax; },
    onTap: hit => {
      if (hit.type === 'place') { navigate('#/place/' + encodeURIComponent(hit.id)); return; }
      if (state.tab !== 'plan') return;
      /* A merged pin keeps the current stop when it is one of the merged ones; otherwise it goes to the first. */
      goStop(hit.numbers.includes(state.stop) ? state.stop : hit.numbers[0], true);
    }
  });
  regionTag.textContent = map.regionName();

  let cameraKey = '', cameraTimer = 0, atOverview = false;
  function hollowFor(day) {
    const ids = day.extraIds.slice();
    G.libraries.forEach(lib => { if (state.layers.has(lib.category)) lib.placeIds.forEach(id => { if (!ids.includes(id)) ids.push(id); }); });
    return ids.filter(id => !day.visits.some(v => v.id === id));
  }
  /* The camera frames the active stop's block. It moves when the block changes, and also whenever
     the active pin has been lost from view (after a manual zoom or pan). */
  function syncPlanMap(opts) {
    opts = opts || {};
    const day = dayOf(state.day), open = state.sheet;
    const stop = (open && open.type === 'stop' && open.day === day.day && day.byNumber[open.stop]) || day.byNumber[state.stop] || day.stops[0];
    const focus = open && open.type === 'place' ? open.id : null;
    const hollow = hollowFor(day);
    map.set({mode: 'plan', visits: day.visits, segments: day.segments, hollowIds: hollow, activeNumbers: [stop.number], activeLeg: stop.number, focusId: focus});
    clearTimeout(cameraTimer);
    /* A stop without a known position keeps the view as it is and says so on the map. */
    $('#map-note').hidden = !!focus || !!stop.anchor;
    if (focus) { if (coordsOf(focus) && map.focusOn(focus, {animate: opts.animate})) cameraKey = 'focus'; return; }
    if (!stop.anchor) return;
    /* A day opened at its first stop shows the whole day in its main region; with a layer on, its pins are framed too. */
    const whole = atOverview && stop === day.stops[0] && day.overview.length > 1;
    const base = whole ? day.overview : day.blocks[stop.block];
    /* With a layer on, the frame widens to the layer's places around this block (within 700 m), so they can be seen and tapped
       without flattening the block's own pins into one. */
    const near = id => regionOf(id) === regionOf(base[0]) && base.some(b => metres(coordsOf(b), coordsOf(id)) < 700);
    const ids = base.concat(state.layers.size ? hollow.filter(near) : []);
    const key = day.day + ':' + (whole ? 'all' : stop.block) + ':' + Array.from(state.layers).sort().join(',');
    if (key === cameraKey && (whole || map.inView(stop.ids))) return;
    const move = () => { cameraKey = key; map.frameIds(ids, {animate: opts.animate}); };
    /* While the list is being scrolled, wait a moment so a fast flick does not start a move per block. */
    if (opts.settle) cameraTimer = setTimeout(move, 140); else move();
  }
  function syncMap(opts) { if (state.tab === 'plan') syncPlanMap(opts); }

  /* ---------- the list drives the map ---------- */
  let rows = [], tops = [], stickyBottom = 0, lockUntil = 0, ticking = false;
  const saved = {plan: 0, buy: 0, calc: 0};
  function measure() {
    stickyBottom = topbar.offsetHeight + mapwrap.offsetHeight;
    rows = $$('.stop', viewPlan);
    const y = window.scrollY;
    tops = rows.map(row => row.getBoundingClientRect().top + y);
  }
  function setActive(number, opts) {
    opts = opts || {};
    number = String(number);
    const day = dayOf(state.day);
    if (!day.byNumber[number]) return;
    if (state.stop === number) { if (!opts.settle) syncPlanMap({animate: true}); return; }   /* a tap brings a lost pin back */
    state.stop = number;
    state.at[day.day] = number;
    atOverview = !!opts.overview;
    rows.forEach(row => {
      const on = row.dataset.stop === number, go = $('.stop-go', row);
      row.classList.toggle('is-active', on);
      if (go) { if (on) go.setAttribute('aria-current', 'step'); else go.removeAttribute('aria-current'); }
    });
    syncPlanMap({animate: opts.animate !== false, settle: !!opts.settle});
    remember();
    syncHashSoon();
  }
  function scrollToStop(number, smooth) {
    const i = rows.findIndex(row => row.dataset.stop === String(number));
    if (i < 0) return;
    const top = i === 0 ? 0 : Math.max(0, Math.round(tops[i] - stickyBottom - 96));
    const animated = !!smooth && !reduceMotion.matches && Math.abs(top - window.scrollY) > 2;
    lockUntil = performance.now() + (animated ? 1000 : 150);
    window.scrollTo({top: top, behavior: animated ? 'smooth' : 'auto'});
  }
  /* Tapping a row or a pin: active at once, then the row moves to the reading line under the map. */
  function goStop(number, smooth) {
    setActive(number, {animate: true});
    scrollToStop(number, smooth);
  }
  function onScroll() {
    ticking = false;
    if (state.tab !== 'plan' || state.sheet || !rows.length || performance.now() < lockUntil || performance.now() < holdUntil) return;
    /* The reading line sits about 130px under the map; the last row whose heading has reached it is the active stop. */
    const line = window.scrollY + stickyBottom + 130;
    let i = 0;
    for (let k = 0; k < tops.length; k++) { if (tops[k] <= line) i = k; else break; }
    setActive(rows[i].dataset.stop, {animate: true, settle: true});
  }
  window.addEventListener('scroll', () => { if (!ticking) { ticking = true; requestAnimationFrame(onScroll); } }, {passive: true});
  window.addEventListener('scrollend', () => { lockUntil = 0; });
  window.addEventListener('resize', () => requestAnimationFrame(measure));
  if (window.ResizeObserver) new ResizeObserver(() => measure()).observe(viewPlan);

  /* ---------- screens ---------- */
  function switchTab(tab) {
    if (state.tab) saved[state.tab] = window.scrollY;
    state.tab = tab;
    app.dataset.tab = tab;
    viewPlan.hidden = tab !== 'plan';
    viewCalc.hidden = tab !== 'calc';
    viewBuy.hidden = tab !== 'buy';
    mapwrap.hidden = tab !== 'plan';
    dayTabs.hidden = tab !== 'plan';
    closeLayerMenu();
    cameraKey = '';
  }
  function showPlan(dayNumber, stop) {
    const day = dayOf(dayNumber), tabChanged = state.tab !== 'plan', dayChanged = state.day !== day.day || !viewPlan.firstChild;
    if (tabChanged) switchTab('plan');
    if (dayChanged) { state.day = day.day; state.stop = null; cameraKey = ''; renderDay(day); }
    measure();
    const wanted = stop && day.byNumber[stop] ? String(stop) : day.stops[0].number;
    if (!dayChanged && state.stop === wanted) { if (tabChanged) window.scrollTo(0, saved.plan); return; }
    setActive(wanted, {animate: !tabChanged && !dayChanged, overview: wanted === day.stops[0].number});
    scrollToStop(wanted, false);
  }
  function showBuy(shop) {
    const tabChanged = state.tab !== 'buy';
    if (tabChanged) switchTab('buy');
    if (!viewBuy.firstChild) renderBuy();
    const target = shop === null || shop === undefined ? null : $('#shop-' + shop);
    if (target) window.scrollTo(0, Math.max(0, target.getBoundingClientRect().top + window.scrollY - topbar.offsetHeight - 12));
    else if (tabChanged) window.scrollTo(0, saved.buy);
  }
  function showCalc() {
    const tabChanged = state.tab !== 'calc';
    if (tabChanged) switchTab('calc');
    if (!viewCalc.firstChild) renderCalc();
    if (tabChanged) window.scrollTo(0, saved.calc);
    if (calcRefresh) calcRefresh();
  }
  const setCurrent = (el, on, value) => { if (on) el.setAttribute('aria-current', value); else el.removeAttribute('aria-current'); };
  const planHash = (day, stop) => '#/day/' + day + (stop && String(stop) !== dayOf(day).stops[0].number ? '/stop/' + stop : '');
  const baseHash = () => state.tab === 'buy' ? '#/buy' : state.tab === 'calc' ? '#/calc' : planHash(state.day, state.stop);
  function syncChrome() {
    $$('.seg-item', dayTabs).forEach(a => setCurrent(a, Number(a.dataset.day) === state.day, 'true'));
    setCurrent(tabPlan, state.tab === 'plan', 'page');
    setCurrent(tabCalc, state.tab === 'calc', 'page');
    setCurrent(tabBuy, state.tab === 'buy', 'page');
    tabPlan.setAttribute('href', planHash(state.day, state.stop));
  }

  /* ---------- routes and history ---------- */
  let hIndex = 0, hashTimer = 0;
  const sheetScroll = {};
  function parse(hash) {
    const parts = String(hash || '').replace(/^#\/?/, '').split('/').filter(Boolean).map(s => { try { return decodeURIComponent(s); } catch (error) { return s; } });
    if (!parts.length) return null;
    if (parts[0] === 'day') {
      const day = DAYS.find(d => String(d.day) === parts[1]);
      if (!day) return null;
      if (parts[2] === 'stop' && day.byNumber[parts[3]]) {
        return {tab: 'plan', day: day.day, stop: parts[3], sheet: parts[4] === 'detail' ? {type: 'stop', day: day.day, stop: parts[3]} : null};
      }
      return {tab: 'plan', day: day.day, stop: null, sheet: null};   /* also #/day/<n>/list */
    }
    if (parts[0] === 'places') return {tab: 'plan', day: DAYS[0].day, stop: null, sheet: null};   /* the place library is gone */
    if (parts[0] === 'calc') return {tab: 'calc', sheet: null};
    if (parts[0] === 'buy') return {tab: 'buy', shop: B.shops[Number(parts[1])] && parts[1] !== undefined ? Number(parts[1]) : null, sheet: null};
    if (parts[0] === 'layer' && LAYERS.some(l => l[0] === parts[1])) return {tab: null, sheet: {type: 'layer', key: parts[1]}};
    if (parts[0] === 'place' && places[parts[1]]) return {tab: null, sheet: {type: 'place', id: parts[1]}};
    if (parts[0] === 'map') return {tab: 'plan', day: state.day, stop: null, sheet: null};
    return null;
  }
  function apply(route, opts) {
    opts = opts || {};
    const hadSheet = !!state.sheet;
    /* Opening a stop's detail from the list leaves the list where it is; only a link from outside moves it. */
    const overlay = (opts.user || (opts.pop && !opts.external)) && route.sheet && route.sheet.type === 'stop' && state.tab === 'plan' && state.day === route.day;
    if (route.tab === 'plan') { if (!overlay) showPlan(route.day, route.stop); }
    else if (route.tab === 'buy') showBuy(route.shop);
    else if (route.tab === 'calc') showCalc();
    else if (state.tab !== 'plan') {   /* a place sheet always sits over the plan, on the day the place belongs to */
      const first = route.sheet && route.sheet.type === 'place' && !state.tab ? (places[route.sheet.id].plan || [])[0] : null;
      showPlan(first ? first.day : state.day, first ? first.number : state.stop);
    }
    state.sheet = route.sheet || null;
    if (state.sheet && state.sheet.type === 'layer') setLayer(state.sheet.key, true);
    if (state.sheet) {
      closeLayerMenu();
      openSheet(sheetContent(state.sheet), !!opts.user && !hadSheet, opts.pop ? sheetScroll[hIndex] : 0);
    } else closeSheet();
    syncMap({animate: !opts.initial});
    syncChrome();
  }
  /* Every entry this app writes carries its position (b) and how many sheet entries are stacked on the view (s). */
  function navigate(hash, how) {
    const route = parse(hash);
    if (!route) return;
    if (how !== 'replace') settleHash();   /* the entry left behind must name the stop that is active now */
    if (state.sheet) sheetScroll[hIndex] = sheetBody.scrollTop;   /* Back to this sheet returns to where it was read */
    const depth = (history.state && history.state.s) || 0;
    clearTimeout(hashTimer);
    try {
      if (how === 'replace') history.replaceState({b: hIndex, s: route.sheet ? Math.max(1, depth) : 0}, '', hash);
      else { hIndex++; history.pushState({b: hIndex, s: route.sheet ? depth + 1 : 0}, '', hash); }
    } catch (error) {}
    apply(route, {user: true});
  }
  /* Closing the sheet steps back over every sheet entry, so the list underneath returns as it was. */
  let leaving = false;
  function dismissSheet() {
    if (leaving) return;   /* Escape can raise both cancel and close; step back once */
    leaving = true;
    setTimeout(() => { leaving = false; }, 400);
    const depth = (history.state && history.state.s) || 0;
    if (depth && hIndex >= depth) history.go(-depth); else navigate(baseHash(), 'replace');
  }
  /* While reading, the address quietly follows the active stop. */
  function settleHash() {
    clearTimeout(hashTimer);
    if (state.sheet || state.tab !== 'plan' || !state.stop) return;
    const hash = planHash(state.day, state.stop);
    if (location.hash !== hash) { try { history.replaceState(history.state, '', hash); } catch (error) {} }
    syncChrome();
  }
  function syncHashSoon() {
    clearTimeout(hashTimer);
    hashTimer = setTimeout(settleHash, 250);
  }
  window.addEventListener('popstate', event => {
    clearTimeout(hashTimer);
    if (zoom.open) zoom.close();
    const route = parse(location.hash);
    if (!route) {   /* an address that names nothing is replaced by what is on screen */
      if (!(event.state && typeof event.state.b === 'number')) hIndex++;
      try { history.replaceState({b: hIndex, s: 0}, '', baseHash()); } catch (error) {}
      if (state.sheet) { state.sheet = null; closeSheet(); syncMap({}); }
      return;
    }
    const known = !!(event.state && typeof event.state.b === 'number');
    if (known) hIndex = event.state.b;
    else { hIndex++; try { history.replaceState({b: hIndex, s: route.sheet ? 1 : 0}, '', location.hash); } catch (error) {} }
    apply(route, {pop: true, external: !known});
  });

  /* The day and the stop last read are kept on the device; a home-screen app can cold-reload after a hop to Google Maps. */
  function remember() {
    try { localStorage.setItem(STORE, JSON.stringify({day: state.day, stop: state.stop, at: state.at})); } catch (error) {}
  }
  function recall() {
    try {
      const kept = JSON.parse(localStorage.getItem(STORE) || 'null');
      const day = kept && DAYS.find(d => d.day === Number(kept.day));
      if (kept && kept.at) DAYS.forEach(d => { const n = String(kept.at[d.day]); if (d.byNumber[n]) state.at[d.day] = n; });
      if (day && day.byNumber[String(kept.stop)]) return {tab: 'plan', day: day.day, stop: String(kept.stop), sheet: null};
    } catch (error) {}
    return null;
  }

  /* ---------- collapsing the map ---------- */
  const foldBtn = $('#btn-fold');
  let holdUntil = 0;
  function foldMap(folded, quiet) {
    if (root.classList.contains('map-folded') === folded) return;
    const before = mapwrap.offsetHeight, y = window.scrollY;
    root.classList.toggle('map-folded', folded);
    foldBtn.setAttribute('aria-expanded', String(!folded));
    $('span', foldBtn).textContent = folded ? '지도' : '접기';
    closeLayerMenu();
    try { localStorage.setItem(STORE + ':map', folded ? 'folded' : 'open'); } catch (error) {}
    /* The list stays where it is being read when there is scroll to take up the change in map height;
       near the top of a day the content simply moves up under the strip. No spacer, never a gap. */
    const delta = mapwrap.offsetHeight - before;
    if (state.tab === 'plan' && !quiet) {
      holdUntil = performance.now() + 300;
      /* Expanding near the top of a day (less scrolled than the map is tall) just lets the content move down again. */
      if (!(delta > 0 && y < delta)) window.scrollTo(0, Math.max(0, y + delta));
    }
    measure();
    if (!folded) { map.resize(true); cameraKey = ''; syncPlanMap({animate: false}); }
  }
  foldBtn.addEventListener('click', () => foldMap(!root.classList.contains('map-folded')));
  /* ---------- controls ---------- */
  function closeLayerMenu() {
    if (layerMenu.hidden) return;
    layerMenu.hidden = true;
    layerBtn.setAttribute('aria-expanded', 'false');
    map.set({});
  }
  layerBtn.addEventListener('click', () => {
    if (!layerMenu.hidden) { closeLayerMenu(); return; }
    layerMenu.hidden = false;
    layerBtn.setAttribute('aria-expanded', 'true');
    map.set({});
  });
  function setLayer(key, on) {
    if (on) state.layers.add(key); else state.layers.delete(key);
    $$('[data-layer]', layerMenu).forEach(b => b.setAttribute('aria-pressed', String(state.layers.has(b.dataset.layer))));
    layerBtn.classList.toggle('is-on', state.layers.size > 0);
  }
  /* Choosing a layer turns its pins on and opens its places as a list; choosing it again turns it off. */
  layerMenu.addEventListener('click', event => {
    const button = event.target.closest('[data-layer]');
    if (!button) return;
    const key = button.dataset.layer;
    closeLayerMenu();
    if (state.layers.has(key)) { setLayer(key, false); syncPlanMap({animate: true}); return; }
    foldMap(false);
    setLayer(key, true);
    syncPlanMap({animate: false});
    navigate('#/layer/' + key);
  });
  /* 숙소: centre the map on it; its pin opens the page. */
  $('#btn-base').addEventListener('click', () => { foldMap(false); if (map.focusOn(G.meta.basePointId || 'base', {animate: true, force: true})) cameraKey = 'focus'; });
  $('#btn-zoom-in').addEventListener('click', () => map.zoomBy(1.7));
  $('#btn-zoom-out').addEventListener('click', () => map.zoomBy(1 / 1.7));
  document.addEventListener('pointerdown', event => {
    if (!layerMenu.hidden && !(event.target instanceof Element && event.target.closest('#layer-menu, #btn-layers'))) closeLayerMenu();
  });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && !layerMenu.hidden) { closeLayerMenu(); layerBtn.focus(); }
  });

  $('#sheet-close').addEventListener('click', dismissSheet);
  sheet.addEventListener('cancel', event => { event.preventDefault(); dismissSheet(); });
  sheet.addEventListener('click', event => { if (event.target === sheet) dismissSheet(); });
  sheet.addEventListener('close', () => { if (state.sheet) dismissSheet(); });
  sheet.addEventListener('touchmove', event => { if (event.target === sheet) event.preventDefault(); }, {passive: false});

  document.addEventListener('click', event => {
    const el = event.target instanceof Element ? event.target : null;
    if (!el) return;
    const nav = el.closest('a[data-nav]');
    if (nav) {
      event.preventDefault();
      if (nav.dataset.tab && nav.dataset.tab === state.tab && !state.sheet) {   /* the current screen's tab goes back to the top */
        if (state.tab === 'plan') goStop(dayOf(state.day).stops[0].number, true);
        else window.scrollTo({top: 0, behavior: reduceMotion.matches ? 'auto' : 'smooth'});
        return;
      }
      /* A day tab returns to the stop last read on that day. */
      const toDay = nav.dataset.day ? Number(nav.dataset.day) : 0;
      if (toDay && toDay === state.day && state.tab === 'plan' && !state.sheet) { goStop(dayOf(state.day).stops[0].number, true); return; }
      navigate(toDay ? planHash(toDay, state.at[toDay]) : nav.getAttribute('href'), nav.dataset.nav === 'replace' ? 'replace' : 'push');
      return;
    }
    const zoomed = el.closest('[data-zoom]');
    if (zoomed) { openZoom(zoomed); return; }
    const off = el.closest('[data-layer-off]');
    if (off) { setLayer(off.dataset.layerOff, false); dismissSheet(); return; }
    const place = el.closest('[data-place]');
    /* From the layer list the place's page takes the list's place, so closing it returns to the day. */
    if (place) { navigate('#/place/' + encodeURIComponent(place.dataset.place), state.sheet && state.sheet.type === 'layer' ? 'replace' : 'push'); return; }
    const detail = el.closest('[data-detail]');
    if (detail) { navigate('#/day/' + state.day + '/stop/' + detail.dataset.detail + '/detail'); return; }
    const go = el.closest('[data-go]');
    if (go) { goStop(go.dataset.go, true); return; }
    if (el.closest('a, button, summary, details, table, .alts')) return;
    const row = el.closest('.stop');
    if (row && viewPlan.contains(row)) goStop(row.dataset.stop, true);
  });

  const zoom = $('#zoom'), zoomImg = $('#zoom-img');
  /* The enlarged photo is a history entry of its own, so Back closes it. */
  function openZoom(button) {
    zoomImg.src = button.dataset.zoom;
    zoomImg.alt = button.dataset.alt || '';
    if (zoom.open) return;
    zoom.showModal();
    try { hIndex++; history.pushState({b: hIndex, s: 0, z: 1}, '', location.hash); } catch (error) {}
  }
  $('#zoom-close').addEventListener('click', () => zoom.close());
  zoom.addEventListener('click', event => { if (event.target === zoom) zoom.close(); });
  zoom.addEventListener('close', () => { if (history.state && history.state.z) history.back(); });

  /* ---------- start ---------- */
  $('#brand').textContent = G.meta.titleKo;
  dayTabs.innerHTML = DAYS.map(d => '<a class="seg-item" href="#/day/' + d.day + '" data-nav="push" data-day="' + d.day + '"><span>' + d.day + '일차</span></a>').join('');
  layerMenu.innerHTML = LAYERS.map(layer => '<button type="button" data-layer="' + layer[0] + '" aria-pressed="false"><span>' + layer[1] + '</span>' + ICON.check + '</button>').join('');

  try { history.scrollRestoration = 'manual'; } catch (error) {}
  let route = parse(location.hash), hash = location.hash;
  if (!route) {
    route = recall() || {tab: 'plan', day: DAYS[0].day, stop: null, sheet: null};
    hash = planHash(route.day, route.stop);
  }
  try {
    if (route.sheet) {
      /* A link straight into a sheet gets the view under it as the entry before, so Back closes the sheet. */
      const first = route.sheet.type === 'place' ? (places[route.sheet.id].plan || [])[0] : null;
      if (route.sheet.type === 'layer') route.day = (recall() || {day: DAYS[0].day}).day;
      const under = route.sheet.type === 'layer' ? planHash(route.day, null) : route.sheet.type === 'stop' ? planHash(route.day, route.stop) : first ? planHash(first.day, first.number) : planHash(DAYS[0].day, null);
      history.replaceState({b: 0, s: 0}, '', under);
      hIndex = 1;
      history.pushState({b: 1, s: 1}, '', hash);
    } else history.replaceState({b: 0, s: 0}, '', hash);
  } catch (error) {}
  try { if (localStorage.getItem(STORE + ':map') === 'folded') foldMap(true, true); } catch (error) {}
  apply(route, {initial: true});
  window.FukuokaB = {state: state, map: map};
})();
