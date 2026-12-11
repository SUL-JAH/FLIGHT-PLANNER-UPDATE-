// ==UserScript==
// @name         GeoFS AI Flight Planner
// @namespace    https://github.com
// @version      1.6.0
// @description  Generate GeoFS flight plans with AI, ICAO inputs, aircraft profiles, TOD calculation, and automatic GeoFS FMC import
// @author       Sulayman Jahangir
// @match        https://geo-fs.com*
// @match        https://geo-fs.com*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        unsafeWindow
// @connect      *
// ==/UserScript==

(function () {
  'use strict';

  const STORAGE_KEYS = {
    apiKey: 'geofs_ai_fp_api_key',
    endpoint: 'geofs_ai_fp_endpoint',
    model: 'geofs_ai_fp_model',
    aircraft: 'geofs_ai_fp_aircraft'
  };

  const DEFAULT_ENDPOINT = 'https://openai.com';
  const DEFAULT_MODEL = 'gpt-4o-mini';

  const AIRCRAFT_PROFILES = {
    'A320 / B737 (Narrowbody Jet)': { cruiseAlt: 35000, climbSpd: 280, cruiseSpd: 450, descentSpd: 260 },
    'B777 / B787 / A350 (Widebody Jet)': { cruiseAlt: 39000, climbSpd: 290, cruiseSpd: 485, descentSpd: 270 },
    'Cessna 172 / Piper (Light GA)': { cruiseAlt: 8500, climbSpd: 85, cruiseSpd: 115, descentSpd: 95 },
    'Cessna Citation / Learjet (BizJet)': { cruiseAlt: 41000, climbSpd: 260, cruiseSpd: 440, descentSpd: 250 },
    'DHC-6 Twin Otter / ATR-72 (Turboprop)': { cruiseAlt: 18000, climbSpd: 160, cruiseSpd: 240, descentSpd: 180 },
    'F-16 / F-18 / Fighter Jet': { cruiseAlt: 32000, climbSpd: 400, cruiseSpd: 580, descentSpd: 350 },
    'Custom (Specify in Notes)': { cruiseAlt: 30000, climbSpd: 250, cruiseSpd: 420, descentSpd: 250 }
  };

  function getPageWindow() {
    return typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  }

  function getFlightPlanManager() {
    const win = getPageWindow();
    if (win.geofs && win.geofs.flightPlan) return win.geofs.flightPlan;
    if (win.flightPlan) return win.flightPlan;
    return null;
  }

  function haversineNm(lat1, lon1, lat2, lon2) {
    const toRad = function (deg) { return (deg * Math.PI) / 180; };
    const R = 3440.065;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function interpolatePoint(lat1, lon1, lat2, lon2, fraction) {
    return {
      lat: Number((lat1 + (lat2 - lat1) * fraction).toFixed(5)),
      lon: Number((lon1 + (lon2 - lon1) * fraction).toFixed(5))
    };
  }

  function injectOrVerifyTOD(waypoints, profile) {
    if (waypoints.length < 2) return { waypoints: waypoints, todDistanceNm: 0 };

    const dst = waypoints.at(-1);
    const maxAlt = waypoints.reduce(function (max, w) {
      return Math.max(max, Number(w.alt) || 0);
    }, 0) || profile.cruiseAlt;
    const todDistanceNm = Math.round((maxAlt / 1000) * 3 + 10);

    if (waypoints.some(function (w) { return w.ident === 'TOD'; })) {
      return { waypoints: waypoints, todDistanceNm: todDistanceNm };
    }

    let accumulated = 0;
    const result = waypoints.slice();

    for (let i = result.length - 1; i > 0; i--) {
      const curr = result.at(i);
      const prev = result.at(i - 1);
      const segDist = haversineNm(prev.lat, prev.lon, curr.lat, curr.lon);

      if (accumulated + segDist >= todDistanceNm) {
        const remaining = todDistanceNm - accumulated;
        const fractionFromCurr = segDist > 0 ? remaining / segDist : 0;
        const pos = interpolatePoint(curr.lat, curr.lon, prev.lat, prev.lon, fractionFromCurr);

        const todWp = {
          ident: 'TOD',
          type: 'WPT',
          lat: pos.lat,
          lon: pos.lon,
          alt: maxAlt,
          spd: profile.descentSpd
        };

        result.splice(i, 0, todWp);

        for (let j = i + 1; j < result.length - 1; j++) {
          const wpItem = result.at(j);
          const distToDst = haversineNm(wpItem.lat, wpItem.lon, dst.lat, dst.lon);
          const stepAlt = Math.max(2500, Math.round(((distToDst / todDistanceNm) * maxAlt) / 100) * 100);
          wpItem.alt = Math.min(wpItem.alt || stepAlt, stepAlt);
          wpItem.spd = Math.min(wpItem.spd || profile.descentSpd, profile.descentSpd);
        }

        break;
      }
      accumulated += segDist;
    }

    return { waypoints: result, todDistanceNm: todDistanceNm };
  }

  function refreshGeoFSFlightPlanUI(fp, waypoints) {
    if (!fp) return false;
    const jsonStr = JSON.stringify(waypoints);

    const candidateMethods = 'importJSON,fromJSON,loadJSON,load,setWaypoints,setRoute,parse'.split(',');
    for (let i = 0; i < candidateMethods.length; i++) {
      const method = candidateMethods.at(i);
      if (typeof fp[method] === 'function') {
        try {
          fp[method](method.indexOf('JSON') !== -1 || method === 'parse' ? jsonStr : waypoints);
          if (typeof fp.refresh === 'function') fp.refresh();
          if (typeof fp.update === 'function') fp.update();
          if (typeof fp.render === 'function') fp.render();
          if (typeof fp.draw === 'function') fp.draw();
          return true;
        } catch (e) {
          console.warn('GeoFS AI FP:', method, e);
        }
      }
    }

    if (Array.isArray(fp.waypointArray)) {
      try {
        if (typeof fp.clear === 'function') {
          fp.clear();
        } else {
          fp.waypointArray.length = 0;
        }

        waypoints.forEach(function (wp, index) {
          const entry = Object.assign({}, wp, { selected: index === 0 });
          if (typeof fp.addWaypoint === 'function') {
            fp.addWaypoint(entry);
          } else {
            fp.waypointArray.push(entry);
          }
        });

        'refresh,update,render,draw,updateList,refreshWaypoints,compute'.split(',').forEach(function (fn) {
          if (typeof fp[fn] === 'function') {
            try { fp[fn](); } catch (err) {}
          }
        });

        if (typeof fp.selectWaypoint === 'function' && fp.waypointArray.length > 0) {
          try { fp.selectWaypoint(0); } catch (err) {}
        }

        return true;
      } catch (e) {
        console.warn('GeoFS AI FP waypointArray failed:', e);
      }
    }

    return false;
  }

  function tryDomFileImport(waypoints) {
    try {
      const fileInputs = Array.from(document.querySelectorAll('input[type="file"]'));
      const fpInput = fileInputs.find(function (inp) {
        return (inp.accept && inp.accept.indexOf('json') !== -1) ||
          (inp.id && inp.id.toLowerCase().indexOf('flight') !== -1) ||
          (inp.className && inp.className.toLowerCase().indexOf('flight') !== -1);
      });

      if (!fpInput) return false;

      const jsonBlob = new Blob(Array.of(JSON.stringify(waypoints, null, 2)), { type: 'application/json' });
      const file = new File(Array.of(jsonBlob), 'ai-flightplan.json', { type: 'application/json' });
      const dt = new DataTransfer();
      dt.items.add(file);
      fpInput.files = dt.files;
      fpInput.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    } catch (e) {
      return false;
    }
  }

  function applyWaypointsToGeoFS(rawWaypoints, profile) {
    if (!Array.isArray(rawWaypoints) || rawWaypoints.length < 2) {
      throw new Error('AI must return at least a departure and destination waypoint.');
    }

    const sanitized = rawWaypoints.map(function (wp, idx) {
      const isFirst = idx === 0;
      const isLast = idx === rawWaypoints.length - 1;
      const type = isFirst ? 'DPT' : isLast ? 'DST' : wp.type || 'WPT';

      const lat = Number(wp.lat);
      const lon = Number(wp.lon);
      if (Number.isNaN(lat) || Number.isNaN(lon)) {
        throw new Error('Invalid coordinates on waypoint ' + (wp.ident || idx + 1));
      }

      const item = {
        ident: String(wp.ident || 'WPT' + (idx + 1)).toUpperCase(),
        type: type,
        lat: lat,
        lon: lon,
        alt: type === 'DPT' || type === 'DST' ? 0 : Number(wp.alt) || profile.cruiseAlt,
        spd: Number(wp.spd) || (type === 'DPT' ? profile.climbSpd : type === 'DST' ? 140 : profile.cruiseSpd)
      };

      if (type === 'DPT' || type === 'DST') {
        item.heading = Number.isFinite(Number(wp.heading)) ? Number(wp.heading) : 0;
      } else if (Number.isFinite(Number(wp.heading))) {
        item.heading = Number(wp.heading);
      }

      return item;
    });

    const todResult = injectOrVerifyTOD(sanitized, profile);
    const finalPlan = todResult.waypoints;
    const todDistanceNm = todResult.todDistanceNm;
    const fp = getFlightPlanManager();
    const loadedDirectly = refreshGeoFSFlightPlanUI(fp, finalPlan) || tryDomFileImport(finalPlan);

    return { sanitized: finalPlan, loadedDirectly: loadedDirectly, todDistanceNm: todDistanceNm };
  }

  function callAI(opts) {
    const systemPrompt =
      'You are an aviation flight plan generator for the GeoFS flight simulator. ' +
      'Return ONLY valid JSON with no markdown fences and no commentary as an object with a waypoints array. ' +
      'Each waypoint must use GeoFS JSON fields: ident (string), type (DPT, DST, WPT, FIX, VOR, or ILS), lat (number), lon (number), alt (number in feet, 0 for DPT and DST), spd (number in knots), and heading (number 0-359, required for DPT and DST). ' +
      'Aircraft performance targets: Cruise Altitude ~' + opts.profile.cruiseAlt + ' ft, Climb Speed ~' + opts.profile.climbSpd + ' kts, Cruise Speed ~' + opts.profile.cruiseSpd + ' kts, Descent Speed ~' + opts.profile.descentSpd + ' kts. ' +
// ==UserScript==
// @name         GeoFS AI Flight Planner
// @namespace    https://github.com
// @version      1.6.0
// @description  Generate GeoFS flight plans with AI, ICAO inputs, aircraft profiles, TOD calculation, and automatic GeoFS FMC import
// @author       Sulayman Jahangir
// @match        https://geo-fs.com*
// @match        https://geo-fs.com*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        unsafeWindow
// @connect      *
// ==/UserScript==

(function () {
  'use strict';

  const STORAGE_KEYS = {
    apiKey: 'geofs_ai_fp_api_key',
    endpoint: 'geofs_ai_fp_endpoint',
    model: 'geofs_ai_fp_model',
    aircraft: 'geofs_ai_fp_aircraft'
  };

  const DEFAULT_ENDPOINT = 'https://openai.com';
  const DEFAULT_MODEL = 'gpt-4o-mini';

  const AIRCRAFT_PROFILES = {
    'A320 / B737 (Narrowbody Jet)': { cruiseAlt: 35000, climbSpd: 280, cruiseSpd: 450, descentSpd: 260 },
    'B777 / B787 / A350 (Widebody Jet)': { cruiseAlt: 39000, climbSpd: 290, cruiseSpd: 485, descentSpd: 270 },
    'Cessna 172 / Piper (Light GA)': { cruiseAlt: 8500, climbSpd: 85, cruiseSpd: 115, descentSpd: 95 },
    'Cessna Citation / Learjet (BizJet)': { cruiseAlt: 41000, climbSpd: 260, cruiseSpd: 440, descentSpd: 250 },
    'DHC-6 Twin Otter / ATR-72 (Turboprop)': { cruiseAlt: 18000, climbSpd: 160, cruiseSpd: 240, descentSpd: 180 },
    'F-16 / F-18 / Fighter Jet': { cruiseAlt: 32000, climbSpd: 400, cruiseSpd: 580, descentSpd: 350 },
    'Custom (Specify in Notes)': { cruiseAlt: 30000, climbSpd: 250, cruiseSpd: 420, descentSpd: 250 }
  };

  function getPageWindow() {
    return typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  }

  function getFlightPlanManager() {
    const win = getPageWindow();
    if (win.geofs && win.geofs.flightPlan) return win.geofs.flightPlan;
    if (win.flightPlan) return win.flightPlan;
    return null;
  }

  function haversineNm(lat1, lon1, lat2, lon2) {
    const toRad = function (deg) { return (deg * Math.PI) / 180; };
    const R = 3440.065;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function interpolatePoint(lat1, lon1, lat2, lon2, fraction) {
    return {
      lat: Number((lat1 + (lat2 - lat1) * fraction).toFixed(5)),
      lon: Number((lon1 + (lon2 - lon1) * fraction).toFixed(5))
    };
  }

  function injectOrVerifyTOD(waypoints, profile) {
    if (waypoints.length < 2) return { waypoints: waypoints, todDistanceNm: 0 };

    const dst = waypoints.at(-1);
    const maxAlt = waypoints.reduce(function (max, w) {
      return Math.max(max, Number(w.alt) || 0);
    }, 0) || profile.cruiseAlt;
    const todDistanceNm = Math.round((maxAlt / 1000) * 3 + 10);

    if (waypoints.some(function (w) { return w.ident === 'TOD'; })) {
      return { waypoints: waypoints, todDistanceNm: todDistanceNm };
    }

    let accumulated = 0;
    const result = waypoints.slice();

    for (let i = result.length - 1; i > 0; i--) {
      const curr = result.at(i);
      const prev = result.at(i - 1);
      const segDist = haversineNm(prev.lat, prev.lon, curr.lat, curr.lon);

      if (accumulated + segDist >= todDistanceNm) {
        const remaining = todDistanceNm - accumulated;
        const fractionFromCurr = segDist > 0 ? remaining / segDist : 0;
        const pos = interpolatePoint(curr.lat, curr.lon, prev.lat, prev.lon, fractionFromCurr);

        const todWp = {
          ident: 'TOD',
          type: 'WPT',
          lat: pos.lat,
          lon: pos.lon,
          alt: maxAlt,
          spd: profile.descentSpd
        };

        result.splice(i, 0, todWp);

        for (let j = i + 1; j < result.length - 1; j++) {
          const wpItem = result.at(j);
          const distToDst = haversineNm(wpItem.lat, wpItem.lon, dst.lat, dst.lon);
          const stepAlt = Math.max(2500, Math.round(((distToDst / todDistanceNm) * maxAlt) / 100) * 100);
          wpItem.alt = Math.min(wpItem.alt || stepAlt, stepAlt);
          wpItem.spd = Math.min(wpItem.spd || profile.descentSpd, profile.descentSpd);
        }

        break;
      }
      accumulated += segDist;
    }

    return { waypoints: result, todDistanceNm: todDistanceNm };
  }

  function refreshGeoFSFlightPlanUI(fp, waypoints) {
    if (!fp) return false;
    const jsonStr = JSON.stringify(waypoints);

    const candidateMethods = 'importJSON,fromJSON,loadJSON,load,setWaypoints,setRoute,parse'.split(',');
    for (let i = 0; i < candidateMethods.length; i++) {
      const method = candidateMethods.at(i);
      if (typeof fp[method] === 'function') {
        try {
          fp[method](method.indexOf('JSON') !== -1 || method === 'parse' ? jsonStr : waypoints);
          if (typeof fp.refresh === 'function') fp.refresh();
          if (typeof fp.update === 'function') fp.update();
          if (typeof fp.render === 'function') fp.render();
          if (typeof fp.draw === 'function') fp.draw();
          return true;
        } catch (e) {
          console.warn('GeoFS AI FP:', method, e);
        }
      }
    }

    if (Array.isArray(fp.waypointArray)) {
      try {
        if (typeof fp.clear === 'function') {
          fp.clear();
        } else {
          fp.waypointArray.length = 0;
        }

        waypoints.forEach(function (wp, index) {
          const entry = Object.assign({}, wp, { selected: index === 0 });
          if (typeof fp.addWaypoint === 'function') {
            fp.addWaypoint(entry);
          } else {
            fp.waypointArray.push(entry);
          }
        });

        'refresh,update,render,draw,updateList,refreshWaypoints,compute'.split(',').forEach(function (fn) {
          if (typeof fp[fn] === 'function') {
            try { fp[fn](); } catch (err) {}
          }
        });

        if (typeof fp.selectWaypoint === 'function' && fp.waypointArray.length > 0) {
          try { fp.selectWaypoint(0); } catch (err) {}
        }

        return true;
      } catch (e) {
        console.warn('GeoFS AI FP waypointArray failed:', e);
      }
    }

    return false;
  }

  function tryDomFileImport(waypoints) {
    try {
      const fileInputs = Array.from(document.querySelectorAll('input[type="file"]'));
      const fpInput = fileInputs.find(function (inp) {
        return (inp.accept && inp.accept.indexOf('json') !== -1) ||
          (inp.id && inp.id.toLowerCase().indexOf('flight') !== -1) ||
          (inp.className && inp.className.toLowerCase().indexOf('flight') !== -1);
      });

      if (!fpInput) return false;

      const jsonBlob = new Blob(Array.of(JSON.stringify(waypoints, null, 2)), { type: 'application/json' });
      const file = new File(Array.of(jsonBlob), 'ai-flightplan.json', { type: 'application/json' });
      const dt = new DataTransfer();
      dt.items.add(file);
      fpInput.files = dt.files;
      fpInput.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    } catch (e) {
      return false;
    }
  }

  function applyWaypointsToGeoFS(rawWaypoints, profile) {
    if (!Array.isArray(rawWaypoints) || rawWaypoints.length < 2) {
      throw new Error('AI must return at least a departure and destination waypoint.');
    }

    const sanitized = rawWaypoints.map(function (wp, idx) {
      const isFirst = idx === 0;
      const isLast = idx === rawWaypoints.length - 1;
      const type = isFirst ? 'DPT' : isLast ? 'DST' : wp.type || 'WPT';

      const lat = Number(wp.lat);
      const lon = Number(wp.lon);
      if (Number.isNaN(lat) || Number.isNaN(lon)) {
        throw new Error('Invalid coordinates on waypoint ' + (wp.ident || idx + 1));
      }

      const item = {
        ident: String(wp.ident || 'WPT' + (idx + 1)).toUpperCase(),
        type: type,
        lat: lat,
        lon: lon,
        alt: type === 'DPT' || type === 'DST' ? 0 : Number(wp.alt) || profile.cruiseAlt,
        spd: Number(wp.spd) || (type === 'DPT' ? profile.climbSpd : type === 'DST' ? 140 : profile.cruiseSpd)
      };

      if (type === 'DPT' || type === 'DST') {
        item.heading = Number.isFinite(Number(wp.heading)) ? Number(wp.heading) : 0;
      } else if (Number.isFinite(Number(wp.heading))) {
        item.heading = Number(wp.heading);
      }

      return item;
    });

    const todResult = injectOrVerifyTOD(sanitized, profile);
    const finalPlan = todResult.waypoints;
    const todDistanceNm = todResult.todDistanceNm;
    const fp = getFlightPlanManager();
    const loadedDirectly = refreshGeoFSFlightPlanUI(fp, finalPlan) || tryDomFileImport(finalPlan);

    return { sanitized: finalPlan, loadedDirectly: loadedDirectly, todDistanceNm: todDistanceNm };
  }

  function callAI(opts) {
    const systemPrompt =
      'You are an aviation flight plan generator for the GeoFS flight simulator. ' +
      'Return ONLY valid JSON with no markdown fences and no commentary as an object with a waypoints array. ' +
      'Each waypoint must use GeoFS JSON fields: ident (string), type (DPT, DST, WPT, FIX, VOR, or ILS), lat (number), lon (number), alt (number in feet, 0 for DPT and DST), spd (number in knots), and heading (number 0-359, required for DPT and DST). ' +
      'Aircraft performance targets: Cruise Altitude ~' + opts.profile.cruiseAlt + ' ft, Climb Speed ~' + opts.profile.climbSpd + ' kts, Cruise Speed ~' + opts.profile.cruiseSpd + ' kts, Descent Speed ~' + opts.profile.descentSpd + ' kts. ' +
'Include accurate airport coordinates for departure (DPT) and arrival (DST), realistic enroute VOR and FIX waypoints, a Top of Climb (TOC) waypoint, and a Top of Descent (TOD) waypoint calculated using the 3:1 descent rule ((Cruise Alt / 1000) * 3 NM prior to destination) followed by gradual altitude and speed step-downs.';
let userPrompt =
'Departure ICAO: ' + opts.depIcao + '\n' +
'Arrival ICAO: ' + opts.arrIcao + '\n' +
'Aircraft Type: ' + opts.aircraft;
if (opts.notes) {
userPrompt += '\nAdditional Instructions: ' + opts.notes;
}
return new Promise(function (resolve, reject) {
GM_xmlhttpRequest({
method: 'POST',
url: opts.endpoint,
headers: {
'Content-Type': 'application/json',
'Authorization': 'Bearer ' + opts.apiKey
},
data: JSON.stringify({
model: opts.model,
temperature: 0.3,
response_format: { type: 'json_object' },
messages: Array.of(
{ role: 'system', content: systemPrompt },
{ role: 'user', content: userPrompt }
)
}),
onload: function (res) {
if (res.status < 200 || res.status >= 300) {
reject(new Error('API error (' + res.status + '): ' + res.responseText.slice(0, 200)));
return;
}
try {
const data = JSON.parse(res.responseText);
const firstChoice = Array.isArray(data.choices) ? data.choices.at(0) : null;
const content = firstChoice && firstChoice.message && firstChoice.message.content;
const parsed = JSON.parse(content);
resolve(parsed.waypoints || parsed);
} catch (e) {
reject(new Error('Failed to parse AI JSON response.'));
}
},
onerror: function () {
reject(new Error('Network request to AI endpoint failed.'));
}
});
});
}
function makeEl(tag, props, styles) {
const el = document.createElement(tag);
if (props) Object.assign(el, props);
if (styles) Object.assign(el.style, styles);
return el;
}
function injectUI() {
if (document.getElementById('geofs-ai-fp-btn')) return;
const btn = makeEl('button', {
id: 'geofs-ai-fp-btn',
textContent: 'AI Plan'
}, {
position: 'fixed',
top: '12px',
right: '170px',
zIndex: '99999',
background: '#142238',
color: '#f4f7fb',
border: '1px solid #38588a',
borderRadius: '6px',
padding: '6px 12px',
fontFamily: 'system-ui, -apple-system, sans-serif',
fontSize: '13px',
fontWeight: '600',
cursor: 'pointer',
boxShadow: '0 2px 8px rgba(0,0,0,0.35)'
});
const panel = makeEl('div', {
id: 'geofs-ai-fp-panel'
}, {
display: 'none',
position: 'fixed',
top: '48px',
right: '16px',
width: '380px',
maxHeight: '85vh',
overflowY: 'auto',
zIndex: '100000',
background: '#101927',
color: '#eef3f8',
border: '1px solid #2e4973',
borderRadius: '8px',
padding: '14px',
fontFamily: 'system-ui, -apple-system, sans-serif',
fontSize: '13px',
boxShadow: '0 8px 24px rgba(0,0,0,0.55)'
});
const inputStyle = {
width: '100%',
boxSizing: 'border-box',
background: '#182538',
color: '#fff',
border: '1px solid #2f486e',
borderRadius: '5px',
padding: '7px 8px',
fontSize: '12px',
fontFamily: 'inherit'
};
const labelStyle = {
display: 'block',
marginTop: '8px',
marginBottom: '3px',
fontSize: '11px',
color: '#9fb3cc',
textTransform: 'uppercase',
letterSpacing: '0.4px'
};
const header = makeEl('div', null, {
display: 'flex',
justifyContent: 'space-between',
alignItems: 'center',
marginBottom: '8px',
fontSize: '15px',
fontWeight: '700'
});
const titleSpan = makeEl('span', { textContent: 'GeoFS AI Flight Planner' });
const closeSpan = makeEl('span', { textContent: '✕' }, { cursor: 'pointer', color: '#9fb3cc' });
header.appendChild(titleSpan);
header.appendChild(closeSpan);
panel.appendChild(header);
const row = makeEl('div', null, { display: 'flex', gap: '8px' });
const colDep = makeEl('div', null, { flex: '1' });
const colArr = makeEl('div', null, { flex: '1' });
colDep.appendChild(makeEl('label', { textContent: 'Departure ICAO' }, labelStyle));
const depInput = makeEl('input', { type: 'text', maxLength: 4, placeholder: 'OERK' }, Object.assign({}, inputStyle, { textTransform: 'uppercase', fontWeight: '700', letterSpacing: '1px' }));
colDep.appendChild(depInput);
colArr.appendChild(makeEl('label', { textContent: 'Arrival ICAO' }, labelStyle));
const arrInput = makeEl('input', { type: 'text', maxLength: 4, placeholder: 'OMDB' }, Object.assign({}, inputStyle, { textTransform: 'uppercase', fontWeight: '700', letterSpacing: '1px' }));
colArr.appendChild(arrInput);
row.appendChild(colDep);
row.appendChild(colArr);
panel.appendChild(row);
panel.appendChild(makeEl('label', { textContent: 'Aircraft Type' }, labelStyle));
const acSelect = makeEl('select', null, inputStyle);
const profileNames = Object.keys(AIRCRAFT_PROFILES);
const savedAircraft = GM_getValue(STORAGE_KEYS.aircraft, profileNames.at(0));
profileNames.forEach(function (name) {
const opt = makeEl('option', { value: name, textContent: name });
if (name === savedAircraft) opt.selected = true;
acSelect.appendChild(opt);
});
panel.appendChild(acSelect);
panel.appendChild(makeEl('label', { textContent: 'Route Notes / Cruise FL (Optional)' }, labelStyle));
const notesArea = makeEl('textarea', { placeholder: 'e.g. Cruise FL360, ILS approach, scenic coastal route...' }, Object.assign({}, inputStyle, { minHeight: '52px', resize: 'vertical' }));
panel.appendChild(notesArea);
const savedKey = GM_getValue(STORAGE_KEYS.apiKey, '');
const details = makeEl('details', { open: !savedKey }, {
marginTop: '10px',
borderTop: '1px solid #233552',
paddingTop: '6px'
});
const summary = makeEl('summary', { textContent: 'API Settings' }, {
cursor: 'pointer',
fontSize: '11px',
color: '#8ca3c0',
userSelect: 'none'
});
details.appendChild(summary);
details.appendChild(makeEl('label', { textContent: 'Endpoint' }, labelStyle));
const endpointInput = makeEl('input', { type: 'text', value: GM_getValue(STORAGE_KEYS.endpoint, DEFAULT_ENDPOINT) }, inputStyle);
details.appendChild(endpointInput);
details.appendChild(makeEl('label', { textContent: 'Model' }, labelStyle));
const modelInput = makeEl('input', { type: 'text', value: GM_getValue(STORAGE_KEYS.model, DEFAULT_MODEL) }, inputStyle);
details.appendChild(modelInput);
details.appendChild(makeEl('label', { textContent: 'API Key' }, labelStyle));
const keyInput = makeEl('input', { type: 'password', placeholder: 'sk-...', value: savedKey }, inputStyle);
details.appendChild(keyInput);
panel.appendChild(details);
const actions = makeEl('div', null, { display: 'flex', gap: '8px', marginTop: '10px' });
const btnStyle = {
flex: '1',
padding: '8px',
border: 'none',
borderRadius: '5px',
fontWeight: '600',
fontSize: '12px',
cursor: 'pointer'
};
const genBtn = makeEl('button', { type: 'button', textContent: 'Generate & Import' }, Object.assign({}, btnStyle, { background: '#2563eb', color: '#fff' }));
const impBtn = makeEl('button', { type: 'button', textContent: 'Import' }, Object.assign({}, btnStyle, { background: '#0f766e', color: '#fff' }));
const copyBtn = makeEl('button', { type: 'button', textContent: 'Copy' }, Object.assign({}, btnStyle, { background: '#263852', color: '#dce7f5' }));
actions.appendChild(genBtn);
actions.appendChild(impBtn);
actions.appendChild(copyBtn);
panel.appendChild(actions);
const statusEl = makeEl('div', null, {
marginTop: '8px',
fontSize: '12px',
lineHeight: '1.4',
color: '#93c5fd',
whiteSpace: 'pre-wrap'
});
panel.appendChild(statusEl);
const previewEl = makeEl('div', { textContent: 'No plan generated yet' }, {
marginTop: '8px',
background: '#0b111b',
border: '1px solid #243652',
borderRadius: '5px',
padding: '8px',
fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
fontSize: '11px',
maxHeight: '165px',
overflowY: 'auto',
whiteSpace: 'pre'
});
panel.appendChild(previewEl);
const creditEl = makeEl('div', { textContent: 'Created by Sulayman Jahangir' }, {
marginTop: '8px',
textAlign: 'right',
fontSize: '10px',
color: '#6b82a1'
});
panel.appendChild(creditEl);
document.body.appendChild(btn);
document.body.appendChild(panel);
let lastPlan = new Array();
let lastJson = '';
btn.addEventListener('click', function () {
panel.style.display = panel.style.display === 'block' ? 'none' : 'block';
});
closeSpan.addEventListener('click', function () {
panel.style.display = 'none';
});
impBtn.addEventListener('click', function () {
if (!lastPlan.length) {
statusEl.textContent = 'Generate a flight plan first.';
return;
}
const fp = getFlightPlanManager();
const ok = refreshGeoFSFlightPlanUI(fp, lastPlan) || tryDomFileImport(lastPlan);
statusEl.textContent = ok
? 'Imported ' + lastPlan.length + ' waypoints into GeoFS Flight Plan.'
: 'Could not auto-detect GeoFS FMC; open NAV -> Flight Plan and paste from clipboard.';
});
copyBtn.addEventListener('click', async function () {
try {
await navigator.clipboard.writeText(lastJson);
statusEl.textContent = 'Copied flight plan JSON to clipboard.';
} catch (e) {
statusEl.textContent = 'Could not copy automatically; select from preview.';
}
});
genBtn.addEventListener('click', async function () {
const depIcao = depInput.value.trim().toUpperCase();
const arrIcao = arrInput.value.trim().toUpperCase();
const aircraft = acSelect.value;
const notes = notesArea.value.trim();
const endpoint = endpointInput.value.trim();
const model = modelInput.value.trim();
const apiKey = keyInput.value.trim();
GM_setValue(STORAGE_KEYS.endpoint, endpoint);
GM_setValue(STORAGE_KEYS.model, model);
GM_setValue(STORAGE_KEYS.apiKey, apiKey);
GM_setValue(STORAGE_KEYS.aircraft, aircraft);
if (!apiKey) {
statusEl.textContent = 'Open API Settings and enter an API key first.';
return;
}
if (depIcao.length < 3 || arrIcao.length < 3) {
statusEl.textContent = 'Enter valid Departure and Arrival ICAO codes (e.g., OERK and OMDB).';
return;
}
const profile = AIRCRAFT_PROFILES[aircraft] || AIRCRAFT_PROFILES['Custom (Specify in Notes)'];
genBtn.disabled = true;
genBtn.textContent = 'Importing...';
statusEl.textContent = 'Generating ' + depIcao + ' -> ' + arrIcao + ' route & TOD for ' + aircraft + '...';
try {
const rawWaypoints = await callAI({
endpoint: endpoint,
apiKey: apiKey,
model: model,
depIcao: depIcao,
arrIcao: arrIcao,
aircraft: aircraft,
profile: profile,
notes: notes
});
const res = applyWaypointsToGeoFS(rawWaypoints, profile);
lastPlan = res.sanitized;
lastJson = JSON.stringify(res.sanitized, null, 2);
previewEl.textContent = lastJson;
statusEl.textContent = res.loadedDirectly
? 'Auto-imported ' + res.sanitized.length + ' waypoints (' + depIcao + ' -> ' + arrIcao + ') into GeoFS FMC! TOD placed ~' + res.todDistanceNm + ' NM before ' + arrIcao + '.'
: 'Generated ' + res.sanitized.length + ' waypoints (TOD ~' + res.todDistanceNm + ' NM out). Open NAV -> Flight Plan and click Import or Paste.';
} catch (err) {
statusEl.textContent = 'Error: ' + err.message;
} finally {
genBtn.disabled = false;
genBtn.textContent = 'Generate & Import';
}
});
}
if (document.body) {
injectUI();
} else {
window.addEventListener('DOMContentLoaded', injectUI);
}
})();
