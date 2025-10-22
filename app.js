(function(){
  "use strict";

  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => Array.from(r.querySelectorAll(s));

  const elements = {
    form: $("#search-form"),
    input: $("#search-input"),
    suggestions: $("#suggestions"),
    useLocation: $("#use-location"),
    message: $("#message"),
    current: {
      icon: $("#current-icon"),
      temp: $("#temp"),
      summary: $("#summary"),
      place: $("#place"),
      time: $("#time"),
      feels: $("#feels"),
      humidity: $("#humidity"),
      wind: $("#wind"),
      pressure: $("#pressure"),
    },
    units: $("#units"),
    forecastGrid: $("#forecast-grid"),
  };

  const DEFAULT_PLACE = "New York";
  const STORAGE_KEY = "weather:lastPlace";

  const weatherCode = {
    0: { text: "Clear sky", emoji: "☀️" },
    1: { text: "Mainly clear", emoji: "🌤️" },
    2: { text: "Partly cloudy", emoji: "⛅" },
    3: { text: "Overcast", emoji: "☁️" },
    45: { text: "Fog", emoji: "🌫️" },
    48: { text: "Depositing rime fog", emoji: "🌫️" },
    51: { text: "Light drizzle", emoji: "🌦️" },
    53: { text: "Moderate drizzle", emoji: "🌦️" },
    55: { text: "Dense drizzle", emoji: "🌧️" },
    56: { text: "Light freezing drizzle", emoji: "🌧️❄️" },
    57: { text: "Dense freezing drizzle", emoji: "🌧️❄️" },
    61: { text: "Slight rain", emoji: "🌧️" },
    63: { text: "Moderate rain", emoji: "🌧️" },
    65: { text: "Heavy rain", emoji: "🌧️" },
    66: { text: "Light freezing rain", emoji: "🌧️❄️" },
    67: { text: "Heavy freezing rain", emoji: "🌧️❄️" },
    71: { text: "Slight snow", emoji: "🌨️" },
    73: { text: "Moderate snow", emoji: "🌨️" },
    75: { text: "Heavy snow", emoji: "❄️" },
    77: { text: "Snow grains", emoji: "❄️" },
    80: { text: "Rain showers", emoji: "🌦️" },
    81: { text: "Heavy rain showers", emoji: "🌦️" },
    82: { text: "Violent rain showers", emoji: "🌧️" },
    85: { text: "Snow showers", emoji: "🌨️" },
    86: { text: "Heavy snow showers", emoji: "❄️" },
    95: { text: "Thunderstorm", emoji: "⛈️" },
    96: { text: "Thunderstorm with hail", emoji: "⛈️" },
    99: { text: "Severe thunderstorm", emoji: "⛈️" },
  };

  const state = {
    unit: "c", // "c" or "f"
    aborter: new AbortController(),
  };

  function cToF(c){ return (c * 9/5) + 32; }
  function kmhToMph(k){ return k / 1.60934; }
  function hPaToInHg(h){ return h * 0.0295299830714; }

  function formatDayName(iso, locale = undefined){
    try { return new Date(iso + "T12:00:00").toLocaleDateString(locale, { weekday: "short" }); }
    catch { return iso; }
  }
  function formatTime(iso, tz){
    try { return new Date(iso).toLocaleString(undefined, { timeZone: tz, hour: "2-digit", minute: "2-digit" }); }
    catch { return iso; }
  }

  function showMessage(text, type = "error"){
    const wrap = document.createElement("div");
    wrap.className = `toast ${type === "info" ? "info" : ""}`.trim();
    wrap.textContent = text;
    elements.message.replaceChildren(wrap);
    if(type !== "error") {
      setTimeout(() => { if(elements.message.contains(wrap)) elements.message.removeChild(wrap); }, 3000);
    }
  }

  function clearMessage(){ elements.message.textContent = ""; }

  function setSuggestions(items){
    const box = elements.suggestions;
    box.innerHTML = "";
    if(!items || items.length === 0){ box.classList.remove("show"); return; }
    for(const item of items){
      const btn = document.createElement("button");
      btn.setAttribute("role", "option");
      btn.textContent = labelForPlace(item);
      btn.addEventListener("click", () => {
        box.classList.remove("show");
        elements.input.value = btn.textContent;
        saveLastPlace({ name: btn.textContent, latitude: item.latitude, longitude: item.longitude });
        loadWeather(item.latitude, item.longitude, btn.textContent).catch(noop);
      });
      box.appendChild(btn);
    }
    box.classList.add("show");
  }

  function labelForPlace(p){
    const parts = [p.name, p.admin1, p.country_code || p.country].filter(Boolean);
    const deduped = [];
    for(const part of parts){ if(!deduped.includes(part)) deduped.push(part); }
    return deduped.join(", ");
  }

  function saveLastPlace(obj){ try { localStorage.setItem(STORAGE_KEY, JSON.stringify(obj)); } catch {}
  }
  function getLastPlace(){ try { return JSON.parse(localStorage.getItem(STORAGE_KEY) || "null"); } catch { return null; } }

  async function geocode(name){
    const url = new URL("https://geocoding-api.open-meteo.com/v1/search");
    url.searchParams.set("name", name);
    url.searchParams.set("count", "5");
    url.searchParams.set("language", navigator.language || "en");
    url.searchParams.set("format", "json");
    const res = await fetch(url.toString(), { signal: state.aborter.signal });
    if(!res.ok) throw new Error("Geocoding failed");
    return res.json();
  }

  async function reverseGeocode(lat, lon){
    const url = new URL("https://geocoding-api.open-meteo.com/v1/reverse");
    url.searchParams.set("latitude", String(lat));
    url.searchParams.set("longitude", String(lon));
    url.searchParams.set("language", navigator.language || "en");
    url.searchParams.set("format", "json");
    const res = await fetch(url.toString(), { signal: state.aborter.signal });
    if(!res.ok) throw new Error("Reverse geocoding failed");
    const data = await res.json();
    const loc = data?.results?.[0];
    return loc ? labelForPlace(loc) : `${lat.toFixed(2)}, ${lon.toFixed(2)}`;
  }

  async function fetchWeather(lat, lon){
    const url = new URL("https://api.open-meteo.com/v1/forecast");
    url.searchParams.set("latitude", String(lat));
    url.searchParams.set("longitude", String(lon));
    url.searchParams.set("timezone", "auto");
    url.searchParams.set("current_weather", "true");
    url.searchParams.set("hourly", [
      "temperature_2m",
      "apparent_temperature",
      "relativehumidity_2m",
      "pressure_msl"
    ].join(","));
    url.searchParams.set("daily", [
      "weathercode",
      "temperature_2m_max",
      "temperature_2m_min",
      "apparent_temperature_max",
      "apparent_temperature_min",
      "precipitation_sum",
      "precipitation_probability_max",
      "windspeed_10m_max",
      "windgusts_10m_max",
      "sunrise",
      "sunset"
    ].join(","));
    const res = await fetch(url.toString(), { signal: state.aborter.signal });
    if(!res.ok) throw new Error("Weather fetch failed");
    return res.json();
  }

  function renderCurrent(data, placeLabel){
    const cw = data.current_weather;
    const tz = data.timezone;

    const w = weatherCode[cw.weathercode] || { text: "—", emoji: "—" };

    let temp = cw.temperature;
    let feelsLike = null;
    let humidity = null;
    let pressure = null;
    let wind = cw.windspeed; // km/h by default

    // Find the matching hour index for the current time
    const idx = data.hourly.time.indexOf(cw.time);
    if(idx !== -1){
      const at = data.hourly.apparent_temperature?.[idx];
      const rh = data.hourly.relativehumidity_2m?.[idx];
      const p = data.hourly.pressure_msl?.[idx];
      if(Number.isFinite(at)) feelsLike = at;
      if(Number.isFinite(rh)) humidity = rh;
      if(Number.isFinite(p)) pressure = p; // hPa
    }

    if(state.unit === "f"){
      temp = cToF(temp);
      if(feelsLike != null) feelsLike = cToF(feelsLike);
      wind = kmhToMph(wind);
      if(pressure != null) pressure = hPaToInHg(pressure);
    }

    elements.current.icon.textContent = w.emoji;
    elements.current.temp.textContent = Math.round(temp);
    elements.current.summary.textContent = w.text;
    elements.current.place.textContent = placeLabel;
    elements.current.time.textContent = `Updated ${formatTime(cw.time, tz)}`;

    elements.current.feels.textContent = feelsLike != null
      ? `${Math.round(feelsLike)}°${state.unit.toUpperCase()}`
      : "—";
    elements.current.humidity.textContent = humidity != null ? `${Math.round(humidity)}%` : "—";

    if(state.unit === "f"){
      elements.current.wind.textContent = `${Math.round(wind)} mph`;
      elements.current.pressure.textContent = pressure != null ? `${pressure.toFixed(2)} inHg` : "—";
    } else {
      elements.current.wind.textContent = `${Math.round(wind)} km/h`;
      elements.current.pressure.textContent = pressure != null ? `${Math.round(pressure)} hPa` : "—";
    }

    // Update unit badge next to main temp
    const unitSpan = $(".unit");
    unitSpan.textContent = state.unit === "f" ? "°F" : "°C";
  }

  function renderForecast(data){
    const grid = elements.forecastGrid;
    grid.innerHTML = "";

    const days = data.daily.time.map((t, i) => ({
      date: t,
      wcode: data.daily.weathercode?.[i],
      tmax: data.daily.temperature_2m_max?.[i],
      tmin: data.daily.temperature_2m_min?.[i],
      ppop: data.daily.precipitation_probability_max?.[i],
      prcp: data.daily.precipitation_sum?.[i],
      wind: data.daily.windspeed_10m_max?.[i],
    }));

    for(const d of days){
      const item = document.createElement("div");
      item.className = "day";

      const wc = weatherCode[d.wcode] || { text: "—", emoji: "—" };

      let hi = d.tmax, lo = d.tmin, wind = d.wind;
      if(state.unit === "f"){ hi = cToF(hi); lo = cToF(lo); wind = kmhToMph(wind || 0); }

      item.innerHTML = `
        <div class="top">
          <div class="name">${formatDayName(d.date)}</div>
          <div class="emoji" aria-hidden="true">${wc.emoji}</div>
        </div>
        <div class="temps">
          <div class="hi">${Math.round(hi)}°</div>
          <div class="lo">${Math.round(lo)}°</div>
        </div>
        <div class="meta">
          <span title="Precipitation probability">💧 ${d.ppop ?? "–"}%</span>
          <span title="Total precipitation">☔ ${d.prcp ?? "–"} mm</span>
          <span title="Max wind">🌬️ ${state.unit === "f" ? Math.round(wind) + " mph" : Math.round(wind || 0) + " km/h"}</span>
        </div>
      `;

      grid.appendChild(item);
    }
  }

  async function loadWeather(lat, lon, label){
    clearMessage();
    try {
      const data = await fetchWeather(lat, lon);
      renderCurrent(data, label);
      renderForecast(data);
    } catch(err){
      console.error(err);
      showMessage("Couldn't load weather. Please try again.");
    }
  }

  function setUnit(unit){
    if(unit !== "c" && unit !== "f") return;
    if(state.unit === unit) return;
    state.unit = unit;
    // Re-render using cached last place
    const last = getLastPlace();
    if(last){ loadWeather(last.latitude, last.longitude, last.name).catch(noop); }
    $$("#units .chip").forEach(btn => btn.classList.toggle("active", btn.dataset.unit === unit));
    $(".unit").textContent = unit === "f" ? "°F" : "°C";
  }

  function noop(){}

  function abortInFlight(){ try { state.aborter.abort(); } catch {} finally { state.aborter = new AbortController(); } }

  // Event wiring
  elements.form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const query = elements.input.value.trim();
    elements.suggestions.classList.remove("show");
    if(!query){ return; }
    abortInFlight();
    try {
      const data = await geocode(query);
      const first = data?.results?.[0];
      if(!first){ showMessage("No matches found."); return; }
      const label = labelForPlace(first);
      saveLastPlace({ name: label, latitude: first.latitude, longitude: first.longitude });
      await loadWeather(first.latitude, first.longitude, label);
    } catch(err){
      console.error(err);
      showMessage("Search failed. Please try again.");
    }
  });

  elements.input.addEventListener("input", async () => {
    const q = elements.input.value.trim();
    if(q.length < 2){ elements.suggestions.classList.remove("show"); return; }
    abortInFlight();
    try {
      const data = await geocode(q);
      setSuggestions(data?.results || []);
    } catch(err){ /* ignore typing aborts */ }
  });

  document.addEventListener("click", (e) => {
    if(!elements.suggestions.contains(e.target) && e.target !== elements.input){
      elements.suggestions.classList.remove("show");
    }
  });

  elements.useLocation.addEventListener("click", async () => {
    if(!("geolocation" in navigator)) { showMessage("Geolocation not supported by your browser."); return; }
    elements.suggestions.classList.remove("show");
    navigator.geolocation.getCurrentPosition(async (pos) => {
      const { latitude, longitude } = pos.coords;
      abortInFlight();
      try {
        const label = await reverseGeocode(latitude, longitude);
        saveLastPlace({ name: label, latitude, longitude });
        await loadWeather(latitude, longitude, label);
      } catch(err){
        console.error(err);
        showMessage("Couldn't get your location.");
      }
    }, (err) => {
      console.error(err);
      showMessage("Permission denied or unavailable.");
    }, { enableHighAccuracy: true, maximumAge: 60_000, timeout: 10_000 });
  });

  elements.units.addEventListener("click", (e) => {
    const btn = e.target.closest(".chip");
    if(!btn) return;
    const unit = btn.dataset.unit;
    setUnit(unit);
  });

  // Initial load: last place or default city
  (async function init(){
    const last = getLastPlace();
    if(last){
      await loadWeather(last.latitude, last.longitude, last.name);
    } else {
      try {
        abortInFlight();
        const data = await geocode(DEFAULT_PLACE);
        const first = data?.results?.[0];
        if(first){
          const label = labelForPlace(first);
          saveLastPlace({ name: label, latitude: first.latitude, longitude: first.longitude });
          await loadWeather(first.latitude, first.longitude, label);
        }
      } catch {}
    }
  })();
})();
