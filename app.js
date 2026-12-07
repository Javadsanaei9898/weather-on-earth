const { Viewer, Cartesian3, Cartographic, Math: CesiumMath, ScreenSpaceEventHandler, ScreenSpaceEventType } = Cesium;

const viewer = new Viewer('globe', {
  baseLayer: false,
  baseLayerPicker: false, geocoder: false, homeButton: false, sceneModePicker: false,
  navigationHelpButton: false, animation: false, timeline: false, fullscreenButton: false,
  infoBox: false, selectionIndicator: false,
  scene3DOnly: false,
});
viewer.scene.renderError.addEventListener((_scene, error) => console.error('Cesium scene render error', error));
// Use Cesium's native ArcGIS provider so it reads the map service's metadata,
// tile scheme and attribution instead of guessing the XYZ tiling scheme.
Cesium.ArcGisMapServerImageryProvider.fromUrl(
  'https://services.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer',
  { enablePickFeatures: false },
).then((provider) => {
  let satelliteLayer;
  let fallbackStarted = false;
  provider.errorEvent.addEventListener((error) => {
    console.warn('Satellite imagery tile failed', error.message);
    if (fallbackStarted) return;
    fallbackStarted = true;
    if (satelliteLayer) viewer.imageryLayers.remove(satelliteLayer, false);
    viewer.imageryLayers.addImageryProvider(new Cesium.OpenStreetMapImageryProvider({
      url: 'https://tile.openstreetmap.org/',
      credit: '© OpenStreetMap contributors',
    }));
    $('condition').textContent = 'تصویر ماهواره‌ای از این شبکه در دسترس نیست؛ نقشهٔ جایگزین بارگذاری شد.';
  });
  satelliteLayer = viewer.imageryLayers.addImageryProvider(provider);
  viewer.scene.requestRender();
}).catch((error) => {
  console.error('Could not initialize satellite imagery', error);
  viewer.imageryLayers.addImageryProvider(new Cesium.OpenStreetMapImageryProvider({
    url: 'https://tile.openstreetmap.org/',
    credit: '© OpenStreetMap contributors',
  }));
  $('condition').textContent = 'بارگیری تصویر ماهواره‌ای ناموفق بود.';
});
viewer.scene.globe.enableLighting = true;
viewer.scene.globe.baseColor = Cesium.Color.fromCssColorString('#132a3b');
viewer.scene.globe.showGroundAtmosphere = true;
viewer.scene.screenSpaceCameraController.minimumZoomDistance = 250;
viewer.scene.screenSpaceCameraController.maximumZoomDistance = 30000000;
// Touch controls: one finger orbits the globe, two fingers zoom, and gestures
// do not unexpectedly tilt the camera on phones.
if (window.matchMedia('(pointer: coarse)').matches) {
  const cameraControls = viewer.scene.screenSpaceCameraController;
  cameraControls.rotateEventTypes = Cesium.CameraEventType.LEFT_DRAG;
  cameraControls.zoomEventTypes = Cesium.CameraEventType.PINCH;
  cameraControls.enableTilt = false;
  cameraControls.zoomFactor = 9;
  cameraControls.maximumMovementRatio = 0.2;
  cameraControls.inertiaSpin = 0.88;
  cameraControls.inertiaZoom = 0.65;
}
viewer.camera.flyTo({
  destination: Cartesian3.fromDegrees(13.41, 52.52, 18000000),
  orientation: { heading: 0, pitch: -Cesium.Math.PI_OVER_TWO, roll: 0 },
  duration: 1.8,
});

const $ = (id) => document.getElementById(id);
let timer;
let requestId = 0;
let hourlyData = null;
let flatMode = false;
let selectedCapital = null;
let cityPinPointerDown = false;
const placeCache = new Map();
let geocodeQueue = Promise.resolve();
let lastGeocodeAt = 0;

function conditionFor(code) {
  if (code === 0) return ['آسمان صاف', '☀'];
  if ([1,2].includes(code)) return ['کمی ابری', '🌤'];
  if (code === 3) return ['ابری', '☁'];
  if ([45,48].includes(code)) return ['مه‌آلود', '🌫'];
  if ([51,53,55,56,57].includes(code)) return ['نم‌نم باران', '🌦'];
  if ([61,63,65,66,67,80,81,82].includes(code)) return ['بارانی', '🌧'];
  if ([71,73,75,77,85,86].includes(code)) return ['برفی', '❄'];
  if ([95,96,99].includes(code)) return ['رعدوبرق', '⛈'];
  return ['وضعیت هوا', '🌡'];
}
function conditionMotionClass(code) {
  if (code === 0) return 'is-sunny';
  if ([1, 2, 3].includes(code)) return 'is-cloudy';
  if ([45, 48].includes(code)) return 'is-foggy';
  if ([51,53,55,56,57,61,63,65,66,67,80,81,82].includes(code)) return 'is-rainy';
  if ([71,73,75,77,85,86].includes(code)) return 'is-snowy';
  if ([95,96,99].includes(code)) return 'is-stormy';
  return 'is-cloudy';
}
// Fetch the full list of capital cities and their coordinates from the World Bank.
const weatherCities = [];
const cityPins = [];
// First view: a small set of globally familiar national capitals.
const featuredCountryCodes = new Set(['DEU', 'GBR', 'FRA', 'ITA', 'TUR', 'EGY', 'IRN', 'RUS', 'USA', 'JPN']);
const detailedViewHeight = 6000000;
let cityWeatherTimer;
let lastVisibleCityKey = '';
async function loadCapitalCities() {
  try {
    const response = await fetch('https://api.worldbank.org/v2/country?format=json&per_page=300');
    if (!response.ok) throw new Error('country data');
    const payload = await response.json();
    for (const country of payload[1] || []) {
      const lat = Number(country.latitude);
      const lon = Number(country.longitude);
      if (!country.capitalCity || !country.name || country.region?.value === 'Aggregates'
        || !Number.isFinite(lat) || !Number.isFinite(lon) || (lat === 0 && lon === 0)) continue;
      weatherCities.push({
        name: country.capitalCity,
        country: country.name,
        countryCode: country.id,
        featured: featuredCountryCodes.has(country.id),
        lat,
        lon,
      });
    }
    weatherCities.sort((a, b) => Number(b.featured) - Number(a.featured));
    createCityPins();
    updateCityPinPositions();
    scheduleVisibleCityWeather();
  } catch (error) {
    console.error('Could not load world capitals', error);
    $('condition').textContent = 'فهرست پایتخت‌ها بارگیری نشد؛ اتصال اینترنت را بررسی کنید.';
  }
}
function createCityPins() {
  const layer = $('city-weather-layer');
  for (const city of weatherCities) {
    const pin = document.createElement('button');
    pin.className = 'city-weather-chip is-loading';
    pin.type = 'button';
    pin.setAttribute('aria-label', `آب‌وهوای ${city.name}، ${city.country}`);
    pin.innerHTML = `<span class="city-pin-icon">◌</span><span class="city-pin-copy"><strong>${city.name}</strong><small>${city.country}</small></span><span class="city-pin-metrics"><b>—°</b><i>رطوبت —٪</i></span>`;
    pin.addEventListener('pointerdown', (event) => {
      event.stopPropagation();
      cityPinPointerDown = true;
      setTimeout(() => { cityPinPointerDown = false; }, 700);
    }, true);
    pin.addEventListener('click', (event) => {
      event.stopPropagation();
      selectedCapital = city;
      updateWeather();
      viewer.camera.flyTo({
        destination: Cartesian3.fromDegrees(city.lon, city.lat, 850000),
        orientation: { heading: 0, pitch: -Cesium.Math.PI_OVER_TWO, roll: 0 },
        duration: 1.5,
        complete: () => {
          // On narrow screens the weather panel covers the screen center; lift the chosen capital into the visible map area.
          if (window.matchMedia('(max-width:700px)').matches) {
            const height = viewer.scene.canvas.clientHeight;
            const targetY = height * 0.30;
            const focalLength = height / (2 * Math.tan(viewer.camera.frustum.fovy / 2));
            const screenShift = height / 2 - targetY;
            viewer.camera.moveDown(viewer.camera.positionCartographic.height * screenShift / focalLength);
          }
        },
      });
    });
    layer.append(pin);
    cityPins.push({ city, pin, world: Cartesian3.fromDegrees(city.lon, city.lat, 5000) });
  }
}
function updateCityPinPositions() {
  if (!cityPins.length || viewer.scene.morphing) return;
  const scene = viewer.scene;
  const occluder = new Cesium.EllipsoidalOccluder(scene.globe.ellipsoid, viewer.camera.positionWC);
  const occupied = [];
  const visibleCities = [];
  const showAllCapitals = viewer.camera.positionCartographic.height < detailedViewHeight;
  const appRect = document.querySelector('.app').getBoundingClientRect();
  const cardRect = document.querySelector('.weather-card').getBoundingClientRect();
  for (const item of cityPins) {
    if (!item.city.featured && !showAllCapitals) { item.pin.style.display = 'none'; continue; }
    const point = scene.cartesianToCanvasCoordinates(item.world);
    const visible = point && occluder.isPointVisible(item.world)
      && point.x >= 4 && point.y >= 4 && point.x <= scene.canvas.clientWidth - 4 && point.y <= scene.canvas.clientHeight - 4;
    if (!visible) { item.pin.style.display = 'none'; continue; }
    const labelWidth = item.pin.offsetWidth || (window.matchMedia('(max-width:700px)').matches ? 220 : 260);
    const labelHeight = item.pin.offsetHeight || 50;
    const labelLeft = appRect.left + point.x - labelWidth / 2;
    const labelRight = labelLeft + labelWidth;
    const labelBottom = appRect.top + point.y - 13;
    const labelTop = labelBottom - labelHeight;
    const coveredByWeatherPanel = labelLeft < cardRect.right && labelRight > cardRect.left
      && labelTop < cardRect.bottom && labelBottom > cardRect.top;
    if (coveredByWeatherPanel) { item.pin.style.display = 'none'; continue; }
    // Keep nearby chips legible at world scale while preserving their geographic anchors.
    const collides = occupied.some((p) => Math.abs(p.x - point.x) < 126 && Math.abs(p.y - point.y) < 58);
    if (collides) { item.pin.style.display = 'none'; continue; }
    occupied.push(point);
    visibleCities.push(item);
    item.pin.style.display = '';
    item.pin.style.left = `${point.x}px`;
    item.pin.style.top = `${point.y}px`;
  }
  const visibleKey = visibleCities.map(({ city }) => city.country).join('|');
  if (visibleKey !== lastVisibleCityKey) {
    lastVisibleCityKey = visibleKey;
    scheduleVisibleCityWeather(visibleCities);
  }
}
function scheduleVisibleCityWeather(visible = null) {
  clearTimeout(cityWeatherTimer);
  cityWeatherTimer = setTimeout(() => updateCityWeather(visible), 700);
}
let cityPositionFrame = 0;
function scheduleCityPinPositions() {
  if (cityPositionFrame) return;
  cityPositionFrame = requestAnimationFrame(() => { cityPositionFrame = 0; updateCityPinPositions(); });
}
async function updateCityWeather(visible = null) {
  const targets = visible || cityPins.filter(({ pin }) => pin.style.display !== 'none');
  for (let start = 0; start < targets.length; start += 40) {
    const batch = targets.slice(start, start + 40);
    const current = 'temperature_2m,relative_humidity_2m,weather_code';
    const latitude = batch.map(({ city }) => city.lat).join(',');
    const longitude = batch.map(({ city }) => city.lon).join(',');
    const url = `https://api.open-meteo.com/v1/forecast?latitude=${latitude}&longitude=${longitude}&current=${current}&timezone=auto`;
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error('weather');
      const raw = await response.json();
      const results = Array.isArray(raw) ? raw : [raw];
      results.forEach((data, index) => {
        const item = batch[index];
        const c = data.current;
        if (!item || !c) return;
        const [label, icon] = conditionFor(c.weather_code);
        const iconElement = item.pin.querySelector('.city-pin-icon');
        iconElement.textContent = icon;
        iconElement.classList.remove('is-sunny', 'is-cloudy', 'is-foggy', 'is-rainy', 'is-snowy', 'is-stormy');
        iconElement.classList.add(conditionMotionClass(c.weather_code));
        item.pin.querySelector('.city-pin-copy small').textContent = label;
        item.pin.querySelector('.city-pin-metrics b').textContent = `${Math.round(c.temperature_2m)}°`;
        item.pin.querySelector('.city-pin-metrics i').textContent = `رطوبت ${Math.round(c.relative_humidity_2m)}٪`;
        item.pin.title = `${label} · ${item.city.name}, ${item.city.country}`;
        item.pin.classList.remove('is-loading');
        item.pin.setAttribute('aria-label', `${item.city.name}، ${item.city.country}: ${label}، ${Math.round(c.temperature_2m)} درجه، رطوبت ${Math.round(c.relative_humidity_2m)} درصد`);
      });
    } catch (error) { console.warn('Could not load visible capital weather', error); }
  }
}
function direction(degrees) {
  return ['شمال','شمال‌شرق','شرق','جنوب‌شرق','جنوب','جنوب‌غرب','غرب','شمال‌غرب'][Math.round(degrees / 45) % 8];
}
function positionAtCenter() {
  const canvas = viewer.scene.canvas;
  const x = canvas.clientWidth / 2;
  const y = window.matchMedia('(max-width: 700px)').matches ? canvas.clientHeight * 0.39 : canvas.clientHeight / 2;
  const pixel = new Cesium.Cartesian2(x, y);
  const position = viewer.camera.pickEllipsoid(pixel, viewer.scene.globe.ellipsoid)
    || (() => { const ray = viewer.camera.getPickRay(pixel); return ray && viewer.scene.globe.pick(ray, viewer.scene); })();
  if (!position) return null;
  const point = Cartographic.fromCartesian(position);
  return { lat: CesiumMath.toDegrees(point.latitude), lon: CesiumMath.toDegrees(point.longitude) };
}
function reverseGeocode(coords, isCurrentRequest) {
  // Keep the public reverse-geocoding endpoint below its roughly 30 req/min fair-use limit.
  // Cache by a small area so tiny camera movements do not trigger duplicate lookups.
  const lat = Number(coords.lat.toFixed(2));
  const lon = Number(coords.lon.toFixed(2));
  const key = `${lat},${lon}`;
  if (placeCache.has(key)) return Promise.resolve(placeCache.get(key));

  const task = geocodeQueue.then(async () => {
    if (!isCurrentRequest()) return null;
    const wait = Math.max(0, 3100 - (Date.now() - lastGeocodeAt));
    if (wait) await new Promise((resolve) => setTimeout(resolve, wait));
    if (!isCurrentRequest()) return null;
    lastGeocodeAt = Date.now();

    const url = `/api/reverse-geocode?lat=${lat}&lon=${lon}`;
    const response = await fetch(url, { headers: { Accept: 'application/json' } });
    if (!response.ok) return null;
    const result = await response.json();
    const name = result.name || null;
    if (name) placeCache.set(key, name);
    return name;
  }).catch(() => null);
  geocodeQueue = task.then(() => undefined, () => undefined);
  return task;
}
async function updateWeather() {
  const selected = selectedCapital;
  const coords = selected ? { lat: selected.lat, lon: selected.lon } : positionAtCenter();
  if (!coords) {
    $('condition').textContent = 'نقطهٔ میانی نقشه روی سطح زمین نیست.';
    return;
  }
  const id = ++requestId;
  $('place').textContent = selected ? `${selected.name}، ${selected.country}` : `${coords.lat.toFixed(2)}°, ${coords.lon.toFixed(2)}°`;
  $('condition').textContent = 'در حال دریافت آب‌وهوا…';
  const current = 'temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m,wind_direction_10m';
  const hourly = 'temperature_2m,relative_humidity_2m,apparent_temperature,precipitation,weather_code,wind_speed_10m,wind_direction_10m';
  const url = `https://api.open-meteo.com/v1/forecast?latitude=${coords.lat}&longitude=${coords.lon}&current=${current}&hourly=${hourly}&timezone=auto`;
  try {
    const [weatherResponse, placeName] = await Promise.all([
      fetch(url), selected ? Promise.resolve(null) : reverseGeocode(coords, () => id === requestId),
    ]);
    if (!weatherResponse.ok) throw new Error('weather');
    const data = await weatherResponse.json();
    if (id !== requestId) return;
    const c = data.current;
    const [label, icon] = conditionFor(c.weather_code);
    $('place').textContent = selected ? `${selected.name}، ${selected.country}` : placeName || `${coords.lat.toFixed(2)}°, ${coords.lon.toFixed(2)}°`;
    $('temperature').textContent = Math.round(c.temperature_2m);
    $('humidity').textContent = `${Math.round(c.relative_humidity_2m)}٪`;
    $('feels').textContent = `${Math.round(c.apparent_temperature)}°`;
    $('precipitation').textContent = `${c.precipitation} mm`;
    $('wind').textContent = `${Math.round(c.wind_speed_10m)} km/h ${direction(c.wind_direction_10m)}`;
    $('condition').textContent = label;
    $('weather-icon').textContent = icon;
    $('updated').textContent = `به‌روزرسانی ${new Date(c.time).toLocaleTimeString('fa-IR',{hour:'2-digit',minute:'2-digit'})}`;
    hourlyData = data.hourly;
    if (!$('hourly').hidden) renderHourly();
  } catch {
    if (id === requestId) $('condition').textContent = 'دریافت اطلاعات ناموفق بود؛ دوباره نقشه را حرکت دهید.';
  }
}
function renderHourly() {
  if (!hourlyData) return;
  const now = new Date();
  const start = hourlyData.time.findIndex((time) => new Date(time) >= now);
  const index = Math.max(start, 0);
  $('hourly').innerHTML = Array.from({length: 12}, (_, offset) => {
    const i = index + offset;
    if (!hourlyData.time[i]) return '';
    const [label, icon] = conditionFor(hourlyData.weather_code[i]);
    return `<div class="hour-item"><small>${new Date(hourlyData.time[i]).toLocaleTimeString('fa-IR',{hour:'2-digit'})}</small><span title="${label}">${icon}</span><strong>${Math.round(hourlyData.temperature_2m[i])}°</strong></div>`;
  }).join('');
}
function scheduleUpdate() {
  clearTimeout(timer);
  timer = setTimeout(updateWeather, 650);
}
viewer.camera.percentageChanged = 0.01;
viewer.camera.changed.addEventListener(scheduleUpdate);
viewer.camera.moveEnd.addEventListener(scheduleUpdate);
viewer.scene.postRender.addEventListener(scheduleCityPinPositions);
viewer.camera.changed.addEventListener(scheduleCityPinPositions);
loadCapitalCities();
setInterval(() => scheduleVisibleCityWeather(), 15 * 60 * 1000);
const clickHandler = new ScreenSpaceEventHandler(viewer.scene.canvas);
clickHandler.setInputAction(() => { if (!cityPinPointerDown) selectedCapital = null; }, ScreenSpaceEventType.LEFT_DOWN);
clickHandler.setInputAction((event) => {
  if (cityPinPointerDown) return;
  selectedCapital = null;
  const ray = viewer.camera.getPickRay(event.position);
  const point = ray && viewer.scene.globe.pick(ray, viewer.scene);
  if (point) viewer.camera.flyTo({ destination: Cartesian3.fromRadians(Cartographic.fromCartesian(point).longitude, Cartographic.fromCartesian(point).latitude, Math.max(viewer.camera.positionCartographic.height, 1200000)) });
}, ScreenSpaceEventType.LEFT_CLICK);
$('hourly-toggle').addEventListener('click', () => {
  const panel = $('hourly');
  panel.hidden = !panel.hidden;
  document.querySelector('.weather-card').classList.toggle('has-hourly', !panel.hidden);
  $('hourly-toggle').setAttribute('aria-expanded', String(!panel.hidden));
  $('toggle-icon').textContent = panel.hidden ? '＋' : '−';
  if (!panel.hidden) renderHourly();
});
$('mobile-details-toggle').addEventListener('click', () => {
  const card = document.querySelector('.weather-card');
  const expanded = card.classList.toggle('mobile-expanded');
  $('mobile-details-toggle').setAttribute('aria-expanded', String(expanded));
  $('mobile-details-toggle').textContent = expanded ? 'بستن جزئیات' : 'جزئیات';
  scheduleCityPinPositions();
});
$('zoom-in').addEventListener('click', () => viewer.camera.zoomIn(viewer.camera.positionCartographic.height * 0.35));
$('zoom-out').addEventListener('click', () => viewer.camera.zoomOut(viewer.camera.positionCartographic.height * 0.45));
$('reset-view').addEventListener('click', () => viewer.camera.flyTo({destination: Cartesian3.fromDegrees(13.41,52.52,18000000), orientation:{heading:0,pitch:-Cesium.Math.PI_OVER_TWO,roll:0}}));
$('toggle-mode').addEventListener('click', () => {
  flatMode = !flatMode;
  if (flatMode) viewer.scene.morphTo2D(2.8);
  else viewer.scene.morphTo3D(2.8);
  $('toggle-mode').textContent = flatMode ? '🌐' : '▱';
  $('toggle-mode').title = flatMode ? 'رفتن به نمای کره' : 'رفتن به نمای تخت';
  $('toggle-mode').setAttribute('aria-label', $('toggle-mode').title);
  setTimeout(scheduleUpdate, 2900);
});
$('locate').addEventListener('click', () => navigator.geolocation?.getCurrentPosition(({coords}) => viewer.camera.flyTo({destination:Cartesian3.fromDegrees(coords.longitude,coords.latitude,900000)}), () => {$('condition').textContent='دسترسی به موقعیت مکانی ممکن نشد.'}));
scheduleUpdate();


