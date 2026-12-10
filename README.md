# FLIGHT-PLANNER-UPDATE-# GeoFS AI Flight Planner

A Tampermonkey / Violentmonkey userscript that brings an AI-powered flight planner directly into the [GeoFS](https://geo-fs.com) flight simulator UI.

Created by **Sulayman Jahangir**.

---

## Features

- **ICAO-to-ICAO Flight Planning:** Enter any Departure and Arrival ICAO codes (e.g., `OERK` to `OMDB`, `EGLL` to `KJFK`) to generate realistic routes with departure, enroute VOR/FIX waypoints, and arrival coordinates.
- **Aircraft Performance Profiles:** Choose from built-in aircraft classes (Narrowbody Jet, Widebody Jet, Light GA, BizJet, Turboprop, Fighter Jet, or Custom) so the AI assigns realistic climb, cruise, and descent altitudes and speeds.
- **Automatic Top of Descent (TOD):** Calculates the exact Top of Descent point using the aviation **3:1 descent rule** (`(Cruise Altitude / 1000) × 3 NM + 10 NM deceleration buffer`) and steps down intermediate altitudes toward your destination.
- **Direct GeoFS Loading + JSON Export:** Automatically loads the generated route into GeoFS's flight plan manager, with a one-click **Copy JSON** fallback for manual import via `NAV → Flight Plan`.
- **Flexible AI Backend:** Works with OpenAI or any OpenAI-compatible API endpoint (such as OpenRouter, Groq, or a local LLM server).

---

## Installation

1. Install a userscript manager in your browser:
   - [Tampermonkey](https://tampermonkey.net) (Chrome, Edge, Firefox, Safari)
   - [Violentmonkey](https://github.io) (Chrome, Edge, Firefox)
2. Install the script directly via the raw GitHub URL:
   - **[Click here to install `geofs-ai-flight-planner.user.js`](https://githubusercontent.com)**
3. Confirm the installation when prompted by your userscript manager.

---

## Usage

1. Open [GeoFS](https://geo-fs.com).
2. Click the **AI Plan** button in the top-right corner of the screen.
3. Expand **API Settings** and enter:
   - **Endpoint:** Your chat completions URL (defaults to `https://openai.com`)
   - **Model:** The model ID (e.g., `gpt-4o-mini`)
   - **API Key:** Your personal API key (stored locally in your userscript manager)
4. Enter your **Departure ICAO**, **Arrival ICAO**, and select your **Aircraft Type**.
5. *(Optional)* Add cruise flight level requests or routing notes in **Route Notes**.
6. Click **Generate Plan + TOD**. The waypoints and calculated `TOD` will load into GeoFS and display in the JSON preview box.

---

## How TOD Is Calculated

The script applies the standard aviation 3:1 rule of thumb:

$$\text{TOD Distance (NM)} = \left(\frac{\text{Cruise Altitude (ft)}}{1000} \times 3\right) + 10\text{ NM}$$

It walks backward along your route from the destination airport, interpolates the exact latitude/longitude where descent should begin, inserts a `TOD` waypoint, and adjusts subsequent waypoint altitudes and speeds for a smooth descent profile.

---

## Author

**Sulayman Jahangir**

## License

This project is licensed under the [MIT License](LICENSE).
