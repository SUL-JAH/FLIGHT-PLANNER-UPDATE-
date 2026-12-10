// ==UserScript==
// @name         GeoFS AI Flight Planner
// @namespace    https://github.com
// @version      1.0
// @description  Generate GeoFS flight plans with AI, ICAO inputs, aircraft performance profiles, and TOD calculation directly inside the GeoFS UI
// @author       Sulayman Jahangir
// @match        https://www.geo-fs.com/geofs.php*
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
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
    'A320 / B737 (Narrowbody Jet)': { cruiseAlt: 35000, climbSpd: 280, cruiseSpd: 450, descentSpd: 260, descentRate: 1800 },
    'B777 / B787 / A350 (Widebody Jet)': { cruiseAlt: 39000, climbSpd: 290, cruiseSpd: 485, descentSpd: 270, descentRate: 2000 },
    'Cessna 172 / Piper (Light GA)': { cruiseAlt: 8500, climbSpd: 85, cruiseSpd: 115, descentSpd: 95, descentRate: 500 },
    'Cessna Citation / Learjet (BizJet)': { cruiseAlt: 41000, climbSpd: 260, cruiseSpd: 440, descentSpd: 250, descentRate: 2000 },
    'DHC-6 Twin Otter / ATR-72 (Turboprop)': { cruiseAlt: 18000, climbSpd: 160, cruiseSpd: 240, descentSpd: 180, descentRate: 1200 },
    'F-16 / F-18 / Fighter Jet': { cruiseAlt: 32000, climbSpd: 400, cruiseSpd: 580, descentSpd: 350, descentRate: 3000 },
    'Custom (Specify in Notes)': { cruiseAlt: 30000, climbSpd: 250, cruiseSpd: 420, descentSpd: 250, descentRate: 1500 }
  };

  function getFlightPlanManager() {
    if (window.geofs && window.geofs.flightPlan) return window.geofs.flightPlan;
    if (window.flightPlan) return window.flightPlan;
    return null;
  }

  function haversineNm(lat1, lon1, lat2, lon2) {
    const toRad = (deg) => (deg * Math.PI) / 180;
    const R = 3440.065;
    const dLat = toRad(lat2 - lat1);
    const dLon = toRad(lon2 - lon1);
    const a =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  }

  function interpolatePoint(lat1, lon1, lat2, lon2, fraction) {
    return {
      lat: Number((lat1 + (lat2 - lat1) * fraction).toFixed(5)),
      lon: Number((lon1 + (lon2 - lon1) * fraction).toFixed(5))
    };
  }

  function injectOrVerifyTOD(waypoints, profile) {
    if (waypoints.length < 2) return { waypoints, todDistanceNm: 0 };

    const dst = waypoints[waypoints.length - 1];
    const maxAlt = waypoints.reduce((max, w) => Math.max(max, Number(w.alt) || 0), 0) || profile.cruiseAlt;
    const todDistanceNm = Math.round((maxAlt / 1000) * 3 + 10);

    const hasTod = waypoints.some((w) => w.ident === 'TOD');
    if (hasTod) {
      return { waypoints, todDistanceNm };
    }

    let accumulated = 0;
    const result = [...waypoints];

    for (let i = result.length - 1; i > 0; i--) {
      const curr = result[i];
      const prev = result[i - 1];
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
          const distToDst = haversineNm(result[j].lat, result[j].lon, dst.lat, dst.lon);
          const stepAlt = Math.max(2500, Math.round(((distToDst / todDistanceNm) * maxAlt) / 100) * 100);
          result[j].alt = Math.min(result[j].alt || stepAlt, stepAlt);
          result[j].spd = Math.min(result[j].spd || profile.descentSpd, profile.descentSpd);
        }

        break;
      }
      accumulated += segDist;
    }

    return { waypoints: result, todDistanceNm };
  }

  function applyWaypointsToGeoFS(rawWaypoints, profile) {
    if (!Array.isArray(rawWaypoints) || rawWaypoints.length < 2) {
      throw new Error('AI must return at least a departure and destination waypoint.');
    }

    const sanitized = rawWaypoints.map((wp, idx) => {
      const isFirst = idx === 0;
      const isLast = idx === rawWaypoints.length - 1;
      const type = isFirst ? 'DPT' : isLast ? 'DST' : wp.type || 'WPT';

      const lat = Number(wp.lat);
      const lon = Number(wp.lon);
      if (Number.isNaN(lat) || Number.isNaN(lon)) {
        throw new Error(`Invalid coordinates on waypoint ${wp.ident || idx + 1}.`);
      }

      const item = {
        ident: String(wp.ident || `WPT${idx + 1}`).toUpperCase(),
        type,
        lat,
        lon,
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

    const { waypoints: finalPlan, todDistanceNm } = injectOrVerifyTOD(sanitized, profile);

    const fp = getFlightPlanManager();
    let loadedDirectly = false;

    if (fp) {
      try {
        if (typeof fp.load === 'function') {
          fp.load(finalPlan);
          loadedDirectly = true;
        } else if (typeof fp.setRoute === 'function') {
          fp.setRoute(finalPlan);
          loadedDirectly = true;
        } else if (Array.isArray(fp.waypoints)) {
          fp.waypoints.length = 0;
          finalPlan.forEach((w) => fp.waypoints.push(w));
          if (typeof fp.update === 'function') fp.update();
          if (typeof fp.render === 'function') fp.render();
          loadedDirectly = true;
        }
      } catch (err) {
        console.warn('[GeoFS AI Flight Planner] Direct load fallback:', err);
      }
    }

    return { sanitized: finalPlan, loadedDirectly, todDistanceNm };
  }

  function callAI({ endpoint, apiKey, model, depIcao, arrIcao, aircraft, profile, notes }) {
    const systemPrompt = [
      'You are an aviation flight plan generator for the GeoFS flight simulator.',
      'Return ONLY valid JSON (no markdown fences, no commentary) as an object with a "waypoints" array.',
      'Each waypoint must use GeoFS JSON fields: ident (string), type ("DPT", "DST", "WPT", "FIX", "VOR", or "ILS"), lat (number), lon (number), alt (number in feet, 0 for DPT/DST), spd (number in knots), and heading (number 0-359, required for DPT and DST).',
      `Aircraft performance targets: Cruise Altitude ~${profile.cruiseAlt} ft, Climb Speed ~${profile.climbSpd} kts, Cruise Speed ~${profile.cruiseSpd} kts, Descent Speed ~${profile.descentSpd} kts.`,
      'Include accurate airport coordinates for departure (DPT) and arrival (DST), realistic enroute VOR/FIX waypoints, a Top of Climb (TOC) waypoint, and a Top of Descent (TOD) waypoint calculated using the 3:1 descent rule ((Cruise Alt / 1000) * 3 NM prior to destination) followed by gradual altitude/speed step-downs.'
    ].join(' ');

    const userPrompt = [
      `Departure ICAO: ${depIcao}`,
      `Arrival ICAO: ${arrIcao}`,
      `Aircraft Type: ${aircraft}`,
      notes ? `Additional Instructions: ${notes}` : ''
    ].filter(Boolean).join('\n');

    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        method: 'POST',
        url: endpoint,
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${apiKey}`
        },
        data: JSON.stringify({
          model,
          temperature: 0.3,
          response_format: { type: 'json_object' },
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userPrompt }
          ]
        }),
        onload: (res) => {
          if (res.status < 200 || res.status >= 300) {
            reject(new Error(`API error (${res.status}): ${res.responseText.slice(0, 200)}`));
            return;
          }
          try {
            const data = JSON.parse(res.responseText);
            const content = data.choices?.[0]?.message?.content;
            const parsed = JSON.parse(content);
            resolve(parsed.waypoints || parsed);
          } catch {
            reject(new Error('Failed to parse AI JSON response.'));
          }
        },
        onerror: () => reject(new Error('Network request to AI endpoint failed.'))
      });
    });
  }

  function injectUI() {
    if (document.getElementById('geofs-ai-fp-btn')) return;

    const style = document.createElement('style');
    style.textContent = `
      #geofs-ai-fp-btn {
        position: fixed;
        top: 12px;
        right: 170px;
        z-index: 9999;
        background: #142238;
        color: #f4f7fb;
        border: 1px solid #38588a;
        border-radius: 6px;
        padding: 6px 12px;
        font-family: system-ui, -apple-system, sans-serif;
        font-size: 13px;
        font-weight: 600;
        cursor: pointer;
        box-shadow: 0 2px 8px rgba(0,0,0,0.35);
      }
      #geofs-ai-fp-btn:hover { background: #1d3252; }
      #geofs-ai-fp-panel {
        display: none;
        position: fixed;
        top: 48px;
        right: 16px;
        width: 380px;
        max-height: 85vh;
        overflow-y: auto;
        z-index: 10000;
        background: #101927;
