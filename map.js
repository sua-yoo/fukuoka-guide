/* Offline trip map for option B ("지도 고정"). D3 and all data are supplied by the guide.
   Adapted from shared/current/app-maps.js. Kept: the Mercator fit, d3.zoom, pin clustering,
   collision-aware label placement, the approximate circle around the base and the nearby-place
   chooser. Changed: one pinned instance whose camera frames a set of places and is moved by the
   list; visit pins that carry every stop number at their spot; an emphasised stop and leg; hollow
   pins for places that are not on the day's plan; a tap callback instead of opening a place.
   Every color and corner radius is read from the look tokens, except the basemap fills. */
(function () {
  'use strict';
  const data = window.FUKUOKA_DATA, d3 = window.d3;
  if (!data || !d3) return;
  const points = Array.isArray(data.points) ? data.points : [];
  const byId = new Map(points.map(p => [p.id, p]));
  const BASEMAP = {land: '#efeee8', water: '#c7dce8', park: '#dce7d3', road: '#ffffff'};
  const REGIONS = {city: '후쿠오카 시내', dazaifu: '다자이후', airport: '공항'};
  const EARTH = 6371008.8;
  const shortName = p => p.mapLabelKo || p.shortNameKo || p.labelKo || p.nameKo || p.ko || p.id;
  const fullName = p => p.nameKo || p.ko || shortName(p);
  const isBase = p => p.category === 'base' || p.category === 'stay';
  const hasCoords = p => p && Array.isArray(p.coords) && p.coords.length === 2 && p.coords.every(Number.isFinite);
  const regionOf = p => p.coords[0] > 130.5 ? 'dazaifu' : ['international','domestic'].includes(p.id) || p.coords[0] > 130.438 ? 'airport' : 'city';
  function mapName(p, limit) {
    if (isBase(p)) return '숙소 · 대략 위치';
    const name = String(shortName(p)).split(/\s[·|]\s/)[0]
      .replace(/^후쿠오카\s+/, '').replace(/\s+(?:후쿠오카|텐진|하카타|야쿠인|이마이즈미)(?:\s.*)?$/, '');
    const letters = Array.from(name);
    return letters.length > limit ? letters.slice(0,limit-1).join('') + '…' : name;
  }
  /* Stop numbers at one spot: 9·11 for two, 10–12 for a run of three or more. */
  function numberText(numbers) {
    const runs = [];
    numbers.forEach(n => {
      const last = runs[runs.length - 1];
      if (last && n === last[1] + 1) last[1] = n; else runs.push([n,n]);
    });
    return runs.map(([a,b]) => a === b ? String(a) : b === a + 1 ? a + '·' + b : a + '–' + b).join('·');
  }
  function tokens() {
    const style = getComputedStyle(document.documentElement);
    const read = (name, fallback) => style.getPropertyValue(name).trim() || fallback;
    return {
      surface: read('--surface','white'), ink: read('--ink','black'), ink2: read('--ink-2','gray'), line: read('--line','silver'),
      accent: read('--accent','blue'), onAccent: read('--on-accent','white'), radius: parseFloat(read('--r-s','0')) || 0
    };
  }
  const measure = (function () {
    const cache = new Map();
    let context, family = 'sans-serif';
    return function (text, size, weight) {
      const key = weight + ' ' + size + ' ' + text;
      if (cache.has(key)) return cache.get(key);
      if (context === undefined) {
        try {context = document.createElement('canvas').getContext('2d');family = getComputedStyle(document.body).fontFamily || family;}
        catch (error) {context = null;}
      }
      let width;
      if (context) {context.font = weight + ' ' + size + 'px ' + family;width = context.measureText(text).width;}
      else width = Array.from(text).reduce((sum,c) => sum + (c.charCodeAt(0) > 255 ? size * .98 : size * .56),0);
      cache.set(key,width);
      return width;
    };
  })();
  function visible(frame) {
    if (frame.closest('[hidden]')) return false;
    const bounds = frame.getBoundingClientRect();
    return bounds.width > 0 && bounds.height > 0 && getComputedStyle(frame).display !== 'none';
  }
  function fixedPolygon(feature) {
    if (!feature.geometry || !/^(Polygon|MultiPolygon)$/.test(feature.geometry.type) || d3.geoArea(feature) <= 2 * Math.PI) return feature;
    const geometry = JSON.parse(JSON.stringify(feature.geometry));
    (geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates).forEach(poly => poly.forEach(ring => ring.reverse()));
    return {type: 'Feature', properties: feature.properties, geometry: geometry};
  }
  const rawFeatures = data.geometry && data.geometry.type === 'FeatureCollection' ? data.geometry.features : Array.isArray(data.geometry) ? data.geometry : [];
  const features = rawFeatures.filter(f => f.geometry).map(fixedPolygon).sort((a,b) => {
    const rank = {park:0,water:1,airport:2,coastline:3,road:4};
    return (rank[(a.properties || {}).kind] || 0) - (rank[(b.properties || {}).kind] || 0);
  });
  /* The city and the airport share one continuous basemap; Dazaifu is a separate patch. */
  const firstCoord = c => Array.isArray(c) && typeof c[0] !== 'number' ? firstCoord(c[0]) : c;
  const sideOf = f => ((firstCoord(f.geometry.coordinates) || [0])[0] > 130.5 ? 'dazaifu' : 'main');
  const sides = {main: features.filter(f => sideOf(f) === 'main'), dazaifu: features.filter(f => sideOf(f) === 'dazaifu')};

  function create(frame, options) {
    options = options || {};
    /* The part of the frame that is free of controls; every camera move fits into it. */
    const pad = Object.assign({top:52,right:88,bottom:34,left:36},options.padding);
    let T = tokens();
    let mode = 'plan', visits = [], segments = [], hollowIds = [], placeIds = [];
    let activeNumbers = new Set(), activeLeg = null, focusId = null;
    let region = 'city', width = 0, height = 0, ready = false, transform = d3.zoomIdentity;
    let pxPerMeter = 1, target = null, popup = null, drawn = [], moved = false;
    const reduced = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : {matches:false};
    const projection = d3.geoMercator();
    frame.style.background = BASEMAP.land;
    const svg = d3.select(frame).append('svg')
      .attr('class','map-svg').attr('role','group').attr('tabindex',-1).attr('aria-label','여행 지도')
      .style('position','absolute').style('inset','0').style('width','100%').style('height','100%')
      .style('touch-action','none').style('user-select','none').style('-webkit-user-select','none');
    svg.append('desc').text('숫자 핀은 그날 일정의 순서입니다. 숫자 핀을 누르면 목록이 그 일정으로 이동합니다. 빈 원은 일정에 없는 장소이고, 여러 장소가 모인 N곳 표시는 누르면 확대됩니다. 집 모양은 숙소의 대략 위치이며 주변 100미터 범위를 표시합니다.');
    const base = svg.append('g').attr('class','map-geometry');
    const areaLayer = svg.append('g').attr('class','map-approximate-area').attr('aria-hidden','true').style('pointer-events','none');
    const routeLayer = svg.append('g').attr('class','map-route').attr('aria-hidden','true').style('pointer-events','none');
    const pinLayer = svg.append('g').attr('class','map-pins');
    const labelLayer = svg.append('g').attr('class','map-labels').attr('aria-hidden','true').style('pointer-events','none');
    /* While a gesture or a camera move runs, pins only slide; clustering and labels are redone when it ends. */
    const zoom = d3.zoom().scaleExtent([.6,40])
      .filter(event => event.type === 'wheel' ? event.ctrlKey : !event.button)
      .on('zoom', event => {
        transform = event.transform;moved = true;reportZoom();
        if (popup) closePopup();
        if (ready) drawTransform(true);
      })
      .on('end', () => {
        if (!moved) return;
        moved = false;
        if (ready) drawTransform(false);
      });
    svg.call(zoom).on('dblclick.zoom',null);
    function closePopup() {if (popup) {popup.remove(); popup = null;}}
    /* The view never goes wider than the whole region or closer than four times the block it was framed on. */
    function reportZoom() {
      const [kMin,kMax] = zoom.scaleExtent();
      if (typeof options.onZoom === 'function') options.onZoom({atMin:transform.k <= kMin * 1.001,atMax:transform.k >= kMax * .999});
    }
    function limitZoom(blockK) {
      const hard = Math.max(4,5 / pxPerMeter);
      zoom.scaleExtent([1,blockK ? Math.max(1.5,Math.min(hard,blockK * 4)) : hard]);
    }
    function emit(hit) {if (typeof options.onTap === 'function') options.onTap(hit);}
    function setRegion(key) {
      if (region === key) return;
      region = key;
      if (typeof options.onRegion === 'function') options.onRegion(key,REGIONS[key]);
    }
    function area() {
      return {x:pad.left,y:pad.top,w:Math.max(60,width-pad.left-pad.right),h:Math.max(60,height-pad.top-pad.bottom)};
    }

    /* ---- what is on the map ---- */
    /* With a place opened in the sheet only that place is emphasised; otherwise the active stop is. */
    function emphasised(item) {
      if (focusId) return item.p.id === focusId;
      return item.kind === 'visit' && activeNumbers.has(item.number);
    }
    function currentItems() {
      const items = [], seen = new Set();
      const add = (id,kind,extra) => {
        const p = byId.get(id);
        if (!hasCoords(p) || regionOf(p) !== region) return;
        items.push(Object.assign({p:p,kind:isBase(p) && kind !== 'visit' ? 'base' : kind},extra));
        seen.add(id);
      };
      if (mode === 'plan') {
        visits.forEach(v => add(v.id,'visit',{number:String(v.number),alt:!!v.alt}));
        hollowIds.forEach(id => {if (!seen.has(id)) add(id,'hollow');});
      } else placeIds.forEach(id => {if (!seen.has(id)) add(id,'place');});
      const home = points.find(isBase);
      if (home && !seen.has(home.id)) add(home.id,'base');
      /* A place opened from somewhere else still gets a pin of its own. */
      if (focusId && !seen.has(focusId)) add(focusId,'place');
      return items;
    }

    /* ---- basemap and camera ---- */
    function drawBase() {
      const path = d3.geoPath(projection);
      const airport = d3.color(BASEMAP.land).darker(.12).formatHex(), coast = d3.color(BASEMAP.water).darker(.5).formatHex();
      base.selectAll('path').data(sides[region === 'dazaifu' ? 'dazaifu' : 'main']).join('path').attr('d',path)
        .attr('class',f => {const p = f.properties || {};return p.kind === 'road' ? 'map-road map-road-' + (p.rank === 'major' || p.rank === 'secondary' ? p.rank : 'minor') : 'map-' + p.kind;})
        .attr('fill',f => {const k = (f.properties || {}).kind, isArea = /Polygon/.test(f.geometry.type);return k === 'water' && isArea ? BASEMAP.water : k === 'park' && isArea ? BASEMAP.park : k === 'airport' && isArea ? airport : 'none';})
        .attr('stroke',f => {const k = (f.properties || {}).kind;return k === 'road' ? BASEMAP.road : k === 'coastline' ? coast : k === 'water' ? BASEMAP.water : 'none';})
        .attr('stroke-width',f => (f.properties || {}).kind === 'road' ? null : .9)
        .attr('vector-effect','non-scaling-stroke').attr('stroke-linejoin','round').attr('stroke-linecap','round');
    }
    /* The projection is fitted once per region to all of its points; the camera is a zoom transform on top. */
    function fitRegion() {
      const coords = points.filter(p => hasCoords(p) && regionOf(p) === region).map(p => p.coords);
      if (!coords.length) return false;
      if (coords.every(c => c[0] === coords[0][0] && c[1] === coords[0][1])) {
        const [lon,lat] = coords[0];
        coords.push([lon - .002,lat - .0015],[lon + .002,lat + .0015]);
      }
      const a = area();
      projection.fitExtent([[a.x,a.y],[a.x+a.w,a.y+a.h]],{type:'MultiPoint',coordinates:coords});
      pxPerMeter = projection.scale() / (EARTH * Math.cos(coords[0][1] * Math.PI / 180));
      const bounds = d3.geoPath(projection).bounds({type:'FeatureCollection',features:sides[region === 'dazaifu' ? 'dazaifu' : 'main']});
      limitZoom(0);
      zoom.extent([[0,0],[width,height]])
        .translateExtent([[bounds[0][0]-20,bounds[0][1]-20],[bounds[1][0]+20,bounds[1][1]+20]]);
      drawBase();
      return true;
    }
    function cameraFor(ids) {
      const pts = ids.map(id => byId.get(id)).filter(p => hasCoords(p) && regionOf(p) === region).map(p => projection(p.coords));
      if (!pts.length) return null;
      const a = area();
      const x0 = Math.min(...pts.map(p => p[0])), x1 = Math.max(...pts.map(p => p[0]));
      const y0 = Math.min(...pts.map(p => p[1])), y1 = Math.max(...pts.map(p => p[1]));
      const [kMin,kMax] = zoom.scaleExtent();
      /* A block is never shown closer than about 1.1 px per metre; a lone stop gets some surroundings. */
      let k = Math.max(x1-x0,y1-y0) < .01 ? .5 / pxPerMeter : Math.min(a.w / Math.max(x1-x0,.01),a.h / Math.max(y1-y0,.01),1.1 / pxPerMeter);
      k = Math.max(kMin,Math.min(kMax,k));
      return d3.zoomIdentity.translate(a.x+a.w/2,a.y+a.h/2).scale(k).translate(-(x0+x1)/2,-(y0+y1)/2);
    }
    function applyTransform(next,animate) {
      if (!next) return;
      svg.interrupt();
      if (animate && !reduced.matches) svg.transition().duration(280).ease(d3.easeCubicInOut).call(zoom.transform,next);
      else svg.call(zoom.transform,next);
    }
    /* Fit a set of places (a block of the day, or the listed places) into the free part of the frame. */
    function frameIds(ids,opts) {
      opts = opts || {};
      const first = ids.map(id => byId.get(id)).find(hasCoords);
      if (!first) return false;
      const next = regionOf(first);
      target = ids.slice();
      if (!ready) {setRegion(next);resize(true);return ready;}
      const changed = next !== region;
      if (changed) {setRegion(next);fitRegion();}
      limitZoom(0);
      const camera = cameraFor(ids) || d3.zoomIdentity;
      limitZoom(camera.k);
      applyTransform(camera,opts.animate && !changed);
      reportZoom();
      return true;
    }
    /* Bring one place into view. Returns true when the camera had to move. */
    function focusOn(id,opts) {
      opts = opts || {};
      const p = byId.get(id);
      if (!hasCoords(p)) return false;
      const next = regionOf(p);
      if (!ready) {target = [id];setRegion(next);resize(true);return ready;}
      if (next !== region) {target = [id];setRegion(next);fitRegion();applyTransform(cameraFor([id]) || d3.zoomIdentity,false);return true;}
      const xy = transform.apply(projection(p.coords)), a = area();
      const inside = xy[0] >= a.x && xy[0] <= a.x+a.w && xy[1] >= a.y && xy[1] <= a.y+a.h;
      if (inside && transform.k >= .3 / pxPerMeter && !opts.force) return false;
      target = [id];
      const k = Math.min(zoom.scaleExtent()[1],Math.max(transform.k,.5 / pxPerMeter)), at = projection(p.coords);
      applyTransform(d3.zoomIdentity.translate(a.x+a.w/2,a.y+a.h/2).scale(k).translate(-at[0],-at[1]),opts.animate);
      return true;
    }

    /* True when one of these places is drawn inside the free part of the frame. */
    function inView(ids) {
      if (!ready) return false;
      const a = area();
      return ids.some(id => {
        const p = byId.get(id);
        if (!hasCoords(p) || regionOf(p) !== region) return false;
        const xy = transform.apply(projection(p.coords));
        return xy[0] >= a.x - 8 && xy[0] <= a.x + a.w + 8 && xy[1] >= a.y - 8 && xy[1] <= a.y + a.h + 8;
      });
    }

    /* ---- route and the approximate base area ---- */
    function drawRoute() {
      routeLayer.selectAll('*').remove();
      if (mode !== 'plan') return;
      const ends = seg => {
        const a = byId.get(seg.from), b = byId.get(seg.to);
        if (!hasCoords(a) || !hasCoords(b) || regionOf(a) !== region || regionOf(b) !== region) return null;
        if (a.coords[0] === b.coords[0] && a.coords[1] === b.coords[1]) return null;
        return [transform.apply(projection(a.coords)),transform.apply(projection(b.coords))];
      };
      const seen = new Set();
      segments.forEach(seg => {
        const key = [seg.from,seg.to].sort().join('>'), line = ends(seg);
        /* The fan of lines to a meal's alternatives is only drawn while that meal is the active stop. */
        if (seg.alt && (focusId || !activeNumbers.has(String(seg.meal)))) return;
        if (!line || seen.has(key)) return;
        seen.add(key);
        routeLayer.append('path').attr('d',d3.line()(line)).attr('fill','none').attr('stroke',T.accent)
          .attr('stroke-width',seg.alt ? 1.5 : 2.4).attr('stroke-opacity',seg.alt ? .32 : .45).attr('stroke-linecap','round')
          .attr('stroke-dasharray',seg.alt ? '1 5' : null);
      });
      /* The leg that leaves the active stop. */
      if (activeLeg === null || focusId) return;
      segments.filter(seg => String(seg.n) === activeLeg).forEach(seg => {
        const line = ends(seg);
        if (!line) return;
        routeLayer.append('path').attr('d',d3.line()(line)).attr('fill','none').attr('stroke',T.surface)
          .attr('stroke-width',seg.alt ? 5 : 7).attr('stroke-linecap','round');
        routeLayer.append('path').attr('d',d3.line()(line)).attr('fill','none').attr('stroke',T.accent)
          .attr('stroke-width',seg.alt ? 2.4 : 4).attr('stroke-linecap','round').attr('stroke-dasharray',seg.alt ? '1 6' : null);
        const dx = line[1][0]-line[0][0], dy = line[1][1]-line[0][1], length = Math.hypot(dx,dy);
        if (length < 64) return;
        routeLayer.append('path').attr('d','M-5.5,-5.5 L5.5,0 L-5.5,5.5 Z').attr('fill',T.accent).attr('stroke',T.surface).attr('stroke-width',1.5)
          .attr('stroke-linejoin','round').attr('transform','translate(' + (line[0][0]+dx/2) + ',' + (line[0][1]+dy/2) + ') rotate(' + (Math.atan2(dy,dx) * 180 / Math.PI) + ')');
      });
    }
    function drawApproximateArea() {
      const bases = points.filter(p => isBase(p) && hasCoords(p) && regionOf(p) === region);
      areaLayer.selectAll('circle').data(bases,p => p.id).join('circle')
        .attr('cx',p => transform.apply(projection(p.coords))[0]).attr('cy',p => transform.apply(projection(p.coords))[1])
        .attr('r',p => 100 * projection.scale() * transform.k / (EARTH * Math.cos(p.coords[1] * Math.PI / 180)))
        .attr('fill',T.ink2).attr('fill-opacity',.08).attr('stroke',T.ink2).attr('stroke-opacity',.6)
        .attr('stroke-width',1).attr('stroke-dasharray','4 4');
    }

    /* ---- pins ---- */
    function clusters() {
      const positions = currentItems().map(item => ({item:item, xy:transform.apply(projection(item.p.coords))}))
        .filter(d => d.xy[0] >= -12 && d.xy[0] <= width + 12 && d.xy[1] >= -12 && d.xy[1] <= height + 12);
      const family = d => d.item.kind === 'visit' ? 'visit' : d.item.kind === 'base' ? 'base' : 'spot';
      /* Wide enough that two "N곳" badges, or two numbered pins, never sit on top of each other. */
      const reach = {visit:23,spot:36};
      const groups = [];
      for (const d of positions) {
        const kin = family(d);
        /* The base and an emphasised place always remain individual markers at their true positions. */
        const lone = kin === 'base' || (kin === 'spot' && emphasised(d.item));
        const group = !lone && groups.find(g => g.family === kin && !g.lone && Math.hypot(g.x - d.xy[0], g.y - d.xy[1]) < reach[kin]);
        if (!group) {groups.push({family:kin,lone:lone,members:[d],x:d.xy[0],y:d.xy[1]});continue;}
        group.members.push(d);
        group.x = group.members.reduce((sum,m) => sum + m.xy[0],0) / group.members.length;
        group.y = group.members.reduce((sum,m) => sum + m.xy[1],0) / group.members.length;
      }
      groups.forEach(group => {
        group.ids = [...new Set(group.members.map(m => m.item.p.id))];
        group.on = group.members.some(m => emphasised(m.item));
        if (group.family === 'visit') {
          group.numbers = [...new Set(group.members.map(m => Number(m.item.number)))].sort((a,b) => a - b);
          group.strong = new Set(group.members.filter(m => emphasised(m.item)).map(m => Number(m.item.number)));
          group.alt = group.members.every(m => m.item.alt);
          group.text = group.on ? group.numbers.join('·') : numberText(group.numbers);
          group.h = group.on ? 28 : 22;
          group.w = Math.max(group.h,Math.ceil(measure(group.text,group.on ? 13 : 12,700)) + (group.on ? 16 : 10));
        } else if (group.family === 'base') {group.w = group.h = 22;}
        else if (group.members.length > 1) {
          group.text = group.members.length + '곳';
          group.h = 22;group.w = Math.ceil(measure(group.text,12,700)) + 14;
        } else {group.w = group.h = group.on ? 22 : mode === 'places' ? 13 : 12;}
      });
      return groups;
    }
    function clusterChooser(group, originButton) {
      closePopup();
      popup = document.createElement('div');
      popup.className = 'map-cluster-choices';
      popup.setAttribute('role','dialog');
      popup.setAttribute('aria-label','이 근처 장소');
      const header = document.createElement('div');header.className = 'map-cluster-heading';
      const title = document.createElement('strong');title.textContent = '이 근처 장소';
      const close = document.createElement('button');close.type = 'button';close.className = 'map-cluster-close';
      close.innerHTML = '<svg class="icon" viewBox="0 0 20 20" width="20" height="20" aria-hidden="true" focusable="false"><path d="M5 5l10 10M15 5 5 15"/></svg>';
      close.setAttribute('aria-label','장소 목록 닫기');
      close.addEventListener('click',() => {closePopup();if(originButton && originButton.isConnected) originButton.focus();});
      header.append(title,close);popup.append(header);
      for (const member of group.members) {
        const p = member.item.p;
        const button = document.createElement('button');button.type = 'button';button.className = 'map-cluster-place';
        const name = document.createElement('span');name.className = 'map-cluster-place-name';name.textContent = fullName(p);
        const original = p.officialName || p.originalName;
        if (original && original !== fullName(p)) {
          const sub = document.createElement('small');sub.lang = 'ja';sub.textContent = original;name.append(sub);
        }
        button.append(name);
        button.addEventListener('click',() => {closePopup();emit({type:'place',id:p.id});});
        popup.append(button);
      }
      popup.addEventListener('keydown',event => {
        if(event.key === 'Escape'){event.preventDefault();event.stopPropagation();closePopup();if(originButton && originButton.isConnected) originButton.focus();}
      });
      frame.append(popup);close.focus();
    }
    function activate(group, button) {
      if (group.family === 'visit' && group.alt && group.ids.length === 1) {closePopup();emit({type:'place',id:group.ids[0]});return;}
      if (group.family === 'visit') {closePopup();emit({type:'visit',numbers:group.numbers.map(String),ids:group.ids});return;}
      if (group.members.length === 1) {closePopup();emit({type:'place',id:group.ids[0]});return;}
      const coords = group.members.map(m => projection(m.item.p.coords));
      const spread = Math.max(...coords.map(a => Math.hypot(a[0]-coords[0][0],a[1]-coords[0][1])));
      const limit = zoom.scaleExtent()[1];
      if (transform.k >= limit * .85 || spread * limit < 30) {clusterChooser(group,button);return;}
      closePopup();
      const centre = [coords.reduce((sum,p) => sum+p[0],0)/coords.length,coords.reduce((sum,p) => sum+p[1],0)/coords.length];
      const next = Math.min(limit,transform.k*2.4);
      applyTransform(d3.zoomIdentity.translate(width/2,height/2).scale(next).translate(-centre[0],-centre[1]),true);
    }
    function overlap(a,b) {
      return Math.max(0,Math.min(a.x+a.w,b.x+b.w)-Math.max(a.x,b.x)) * Math.max(0,Math.min(a.y+a.h,b.y+b.h)-Math.max(a.y,b.y));
    }
    function labelText(group) {
      if (group.family === 'base') return mapName(group.members[0].item.p,12);
      if (group.family === 'visit') {
        const pick = group.on ? group.members.find(m => emphasised(m.item)) : group.ids.length === 1 ? group.members[0] : null;
        if (!pick) return '';
        /* Two branches of one restaurant need their branch names to be told apart. */
        if (pick.item.alt) {
          const letters = Array.from(String(fullName(pick.item.p)).replace(/\s[·|]\s/g,' '));
          return letters.length > 16 ? letters.slice(0,15).join('') + '…' : letters.join('');
        }
        return mapName(pick.item.p,group.on ? 14 : 11);
      }
      return group.members.length === 1 ? mapName(group.members[0].item.p,group.on ? 14 : 10) : '';
    }
    /* An emphasised pin always gets its name on a plate. Every other name is map lettering that is
       only set where it touches nothing: no pin, no other name, no control, no frame edge. */
    function placeLabels(groups) {
      const obstacles = groups.map(group => ({x:group.x-group.w/2-3,y:group.y-group.h/2-3,w:group.w+6,h:group.h+6}));
      const occupied = typeof options.obstacles === 'function' ? options.obstacles().slice() : [];
      const order = group => group.on ? 0 : group.family === 'visit' ? 1 : group.family === 'base' ? 2 : 3;
      groups.slice().sort((a,b) => order(a) - order(b)).forEach(group => {
        group.label = labelText(group);
        if (!group.label) return;
        const h = group.on ? 24 : 17, inset = group.on ? 8 : 2;
        const w = Math.ceil(measure(group.label,12,group.on ? 700 : 600)) + inset * 2;
        const gx = group.w/2 + (group.on ? 9 : 4), gy = group.h/2 + (group.on ? 8 : 3);
        const candidates = [[gx,-h/2],[-w-gx,-h/2],[-w/2,-h-gy],[-w/2,gy],[gx-5,-h-gy+5],[-w-gx+5,-h-gy+5],[gx-5,gy-5],[-w-gx+5,gy-5]];
        /* An emphasised name may step further out rather than sit on a neighbouring pin. */
        if (group.on) candidates.push([gx+14,-h-6],[gx+14,6],[-w-gx-14,-h-6],[-w-gx-14,6],[-w/2,-h-gy-18],[-w/2,gy+18],[gx+26,-h/2],[-w-gx-26,-h/2]);
        let best = null;
        candidates.forEach(([x,y],index) => {
          const desiredX = group.x+x, desiredY = group.y+y;
          const rect = {x:Math.max(4,Math.min(width-w-4,desiredX)),y:Math.max(4,Math.min(height-h-4,desiredY)),w:w,h:h};
          const shift = Math.abs(rect.x-desiredX) + Math.abs(rect.y-desiredY);
          const overlapArea = occupied.reduce((sum,r) => sum+overlap(rect,r),0) + obstacles.reduce((sum,r) => sum+overlap(rect,r),0);
          const score = overlapArea*10 + shift*2 + index*3;
          if (!best || score < best.score) best = {x:rect.x-group.x,y:rect.y-group.y,rect:rect,score:score,clear:overlapArea === 0 && shift === 0};
        });
        if (!group.on && !best.clear) {group.label = '';return;}
        group.labelX = best.x;group.labelY = best.y;group.labelW = w;group.labelH = h;
        occupied.push({x:best.rect.x-3,y:best.rect.y-3,w:w+6,h:h+6});
      });
    }
    function describe(group) {
      const names = group.ids.map(id => fullName(byId.get(id))).join(' · ');
      if (group.family === 'visit') return group.numbers.map(n => n + '번').join(', ') + ' ' + names + ' · 목록에서 보기';
      if (group.family === 'base') return '숙소 · 대략 위치 · 상세 보기';
      return group.members.length > 1 ? '가까운 장소 ' + group.members.length + '곳: ' + names + ' · 확대하기' : names + ' · 상세 보기';
    }
    function drawPins() {
      const focused = document.activeElement && document.activeElement.getAttribute && document.activeElement.getAttribute('data-map-point');
      pinLayer.selectAll('*').remove();
      labelLayer.selectAll('*').remove();
      const groups = clusters();
      placeLabels(groups);
      drawn = [];
      /* Quiet pins are painted first and the emphasised one last, so it is never covered. */
      const level = group => group.on ? 3 : group.family === 'spot' ? 2 : 1;
      groups.slice().sort((a,b) => level(a) - level(b)).forEach(group => {
        const count = group.members.length, on = group.on;
        const g = pinLayer.append('g').attr('class','map-pin map-pin-' + group.family + (count > 1 ? ' is-cluster' : '') + (on ? ' is-on' : ''))
          .attr('transform','translate(' + group.x + ',' + group.y + ')').attr('role','button').attr('tabindex',0)
          .attr('aria-label',describe(group)).attr('data-map-point',group.ids[0]).style('cursor','pointer');
        /* The touch area is 44px whatever the symbol; places off the plan are painted over quiet numbered pins so they can be tapped. */
        const hitH = 44, hitW = Math.max(group.w,hitH);
        g.append('rect').attr('x',-hitW/2).attr('y',-hitH/2).attr('width',hitW).attr('height',hitH).attr('fill','transparent').attr('aria-hidden','true');
        if (group.family === 'visit') {
          const hollow = group.alt && !on, w = group.w, h = group.h;
          g.attr('data-numbers',group.numbers.join(','));
          if (on) g.append('rect').attr('x',-w/2-5).attr('y',-h/2-5).attr('width',w+10).attr('height',h+10).attr('rx',h/2+5).attr('fill',T.accent).attr('fill-opacity',.2);
          g.append('rect').attr('class','map-pin-symbol').attr('x',-w/2).attr('y',-h/2).attr('width',w).attr('height',h).attr('rx',h/2)
            .attr('fill',on ? T.accent : hollow ? T.surface : T.ink).attr('stroke',hollow ? T.ink : T.surface).attr('stroke-width',hollow ? 1.6 : 2);
          const text = g.append('text').attr('class','map-pin-code').attr('text-anchor','middle').attr('dominant-baseline','central')
            .attr('fill',on ? T.onAccent : hollow ? T.ink : T.surface).attr('font-size',on ? 13 : 12).attr('font-weight',700);
          if (on && group.numbers.length > 1) group.numbers.forEach((n,i) => {
            if (i) text.append('tspan').attr('fill-opacity',.6).text('·');
            text.append('tspan').attr('fill-opacity',group.strong.has(n) ? 1 : .6).text(n);
          });
          else text.text(group.text);
        } else if (group.family === 'base') {
          if (on) g.append('circle').attr('r',16).attr('fill',T.accent).attr('fill-opacity',.2);
          g.append('circle').attr('class','map-pin-symbol').attr('r',11).attr('fill',on ? T.accent : T.surface).attr('stroke',on ? T.surface : T.ink).attr('stroke-width',on ? 2 : 1.6);
          g.append('path').attr('d','M-5.5,-0.5 L0,-5.5 L5.5,-0.5 M-4,-1.5 V5 H4 V-1.5')
            .attr('stroke',on ? T.onAccent : T.ink).attr('fill','none').attr('stroke-width',1.5).attr('stroke-linecap','round').attr('stroke-linejoin','round');
        } else if (count > 1) {
          const solid = mode === 'places';
          g.append('rect').attr('class','map-pin-symbol').attr('x',-group.w/2).attr('y',-group.h/2).attr('width',group.w).attr('height',group.h).attr('rx',group.h/2)
            .attr('fill',solid ? T.ink : T.surface).attr('stroke',solid ? T.surface : T.ink2).attr('stroke-width',solid ? 1.5 : 1.3);
          g.append('text').attr('class','map-pin-code').attr('text-anchor','middle').attr('dominant-baseline','central')
            .attr('fill',solid ? T.surface : T.ink2).attr('font-size',12).attr('font-weight',700).text(group.text);
        } else if (on) {
          g.append('circle').attr('r',16).attr('fill',T.accent).attr('fill-opacity',.2);
          g.append('circle').attr('class','map-pin-symbol').attr('r',10).attr('fill',T.accent).attr('stroke',T.surface).attr('stroke-width',2.5);
          g.append('circle').attr('r',3.2).attr('fill',T.onAccent);
        } else if (group.members[0].item.kind === 'place') {
          g.append('circle').attr('class','map-pin-symbol').attr('r',6).attr('fill',T.ink).attr('stroke',T.surface).attr('stroke-width',1.5);
        } else {
          g.append('circle').attr('class','map-pin-symbol').attr('r',5.2).attr('fill',T.surface).attr('stroke',T.ink2).attr('stroke-width',1.7);
        }
        let label = null;
        if (group.label) {
          label = labelLayer.append('g').attr('class','map-place-label' + (on ? ' is-on' : ''))
            .attr('transform','translate(' + (group.x+group.labelX) + ',' + (group.y+group.labelY) + ')');
          if (on) {
            label.append('rect').attr('class','map-label-surface').attr('width',group.labelW).attr('height',group.labelH)
              .attr('rx',Math.min(T.radius,group.labelH/2)).attr('fill',T.surface).attr('stroke',T.ink).attr('stroke-width',1);
            label.append('text').attr('x',8).attr('y',group.labelH/2).attr('dominant-baseline','central')
              .attr('font-size',12).attr('font-weight',700).attr('fill',T.ink).text(group.label);
          } else {
            label.append('text').attr('x',2).attr('y',group.labelH/2).attr('dominant-baseline','central')
              .attr('font-size',12).attr('font-weight',600).attr('fill',group.family === 'visit' ? T.ink : T.ink2)
              .attr('stroke',T.surface).attr('stroke-width',3).attr('stroke-linejoin','round').attr('paint-order','stroke').text(group.label);
          }
        }
        g.on('click',function(event){if(event.defaultPrevented)return;event.stopPropagation();activate(group,this);})
          .on('keydown',function(event){if(event.key==='Enter'||event.key===' '){event.preventDefault();activate(group,this);}});
        drawn.push({group:group,node:g,label:label});
      });
      if (focused) {
        const again = Array.from(pinLayer.node().querySelectorAll('[data-map-point]')).find(el => el.getAttribute('data-map-point')===focused);
        if(again) again.focus({preventScroll:true});
      }
    }
    /* During a gesture the drawn pins and names follow their places without being rebuilt. */
    function slidePins() {
      drawn.forEach(entry => {
        const members = entry.group.members;
        let x = 0, y = 0;
        members.forEach(m => {const xy = transform.apply(projection(m.item.p.coords));x += xy[0];y += xy[1];});
        x /= members.length;y /= members.length;
        entry.node.attr('transform','translate(' + x + ',' + y + ')');
        if (entry.label) entry.label.attr('transform','translate(' + (x+entry.group.labelX) + ',' + (y+entry.group.labelY) + ')');
      });
    }
    function drawTransform(light) {
      if (!light) {
        T = tokens();
        /* Roads grow a little as the camera comes closer, so a block does not look empty. */
        svg.style('--road',Math.max(1,Math.min(3,Math.sqrt(pxPerMeter * transform.k / .22))).toFixed(2));
      }
      base.attr('transform',transform);
      drawApproximateArea();drawRoute();
      if (light && drawn.length) slidePins(); else drawPins();
    }
    function resize(force) {
      if (!visible(frame)) return;
      const bounds = frame.getBoundingClientRect();
      const w = Math.round(bounds.width), h = Math.round(bounds.height);
      if (ready && !force && Math.abs(w-width)<2 && Math.abs(h-height)<2) return;
      width = w;height = h;closePopup();
      svg.attr('viewBox','0 0 '+width+' '+height);
      if (!fitRegion()) return;
      ready = true;drawn = [];
      svg.interrupt().call(zoom.transform,(target && cameraFor(target)) || d3.zoomIdentity);
      frame.dataset.mapReady = 'true';
    }
    if (window.ResizeObserver) new ResizeObserver(() => resize(false)).observe(frame);
    window.addEventListener('resize',() => requestAnimationFrame(() => resize(false)));
    const instance = {
      frame:frame,resize:resize,frameIds:frameIds,focusOn:focusOn,inView:inView,
      /* One call sets what is shown and what is emphasised, then redraws once. */
      set:function(next){
        if ('mode' in next) mode = next.mode === 'places' ? 'places' : 'plan';
        if ('visits' in next) visits = next.visits || [];
        if ('segments' in next) segments = next.segments || [];
        if ('hollowIds' in next) hollowIds = next.hollowIds || [];
        if ('placeIds' in next) placeIds = next.placeIds || [];
        if ('activeNumbers' in next) activeNumbers = new Set((next.activeNumbers || []).map(String));
        if ('activeLeg' in next) activeLeg = next.activeLeg === null || next.activeLeg === undefined ? null : String(next.activeLeg);
        if ('focusId' in next) focusId = next.focusId || null;
        closePopup();
        if (ready) drawTransform(false);
      },
      zoomBy:function(factor){
        if (!ready) resize(true);
        if (!ready) return;
        svg.interrupt();
        (reduced.matches ? svg : svg.transition().duration(180).ease(d3.easeCubicOut)).call(zoom.scaleBy,factor);
      },
      region:function(){return region;},
      regionName:function(){return REGIONS[region];}
    };
    resize(true);
    return instance;
  }
  window.FukuokaMap = {create:create};
})();
