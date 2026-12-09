import { useState } from 'react';

function cleanParts(parts) {
  return parts
    .map((p) => String(p ?? '').trim())
    .filter(Boolean)
    .filter((item, idx, arr) => idx === 0 || item.toLowerCase() !== arr[idx - 1].toLowerCase())
    .join(', ');
}

function formatBigDataCloudAddress(data) {
  const locality = data?.locality || '';
  const city = data?.city || '';
  const admin = data?.localityInfo?.administrative ?? [];

  const neighborhood =
    admin
      .filter((a) => a?.name && a.name !== locality && a.name !== city && a.adminLevel >= 8)
      .sort((a, b) => (b.adminLevel || 0) - (a.adminLevel || 0))[0]?.name || '';

  return cleanParts([neighborhood, locality, city]);
}

function formatNominatimAddress(data) {
  const addr = data?.address ?? {};

  // Extrae cualquier tipo de calle, avenida, callejón o vía mapeada en RD
  const street =
    addr.road ||
    addr.pedestrian ||
    addr.footway ||
    addr.residential ||
    addr.living_street ||
    addr.unclassified ||
    addr.tertiary ||
    addr.secondary ||
    addr.primary ||
    addr.highway ||
    '';

  const house = addr.house_number ? `#${addr.house_number}` : '';

  // Punto de referencia inmediato (esquina, comercio, escuela, parada, residencial)
  const landmark =
    addr.amenity ||
    addr.shop ||
    addr.building ||
    addr.leisure ||
    (data?.name && data.name !== street ? data.name : '');

  const neighborhood =
    addr.suburb ||
    addr.neighbourhood ||
    addr.quarter ||
    addr.hamlet ||
    addr.city_district ||
    addr.village ||
    addr.town ||
    '';

  const city =
    addr.city ||
    addr.municipality ||
    addr.county ||
    addr.state ||
    '';

  const streetLine = [street, house].filter(Boolean).join(' ').trim();
  const streetWithRef =
    streetLine && landmark && landmark.toLowerCase() !== streetLine.toLowerCase()
      ? `${streetLine} (cerca de ${landmark})`
      : streetLine || landmark;

  const formatted = cleanParts([streetWithRef, neighborhood, city]);

  if (formatted) return formatted;
  if (data?.display_name) {
    return data.display_name.split(',').slice(0, 4).join(',').trim();
  }
  return '';
}

async function fetchWithTimeout(url, options = {}, timeoutMs = 5500) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export function useGeolocation() {
  const [locating, setLocating] = useState(false);
  const [geoError, setGeoError] = useState('');

  async function detectLocation() {
    setGeoError('');

    if (typeof navigator === 'undefined' || !navigator.geolocation) {
      setGeoError('Tu navegador no soporta geolocalización GPS.');
      return null;
    }

    setLocating(true);
    try {
      const position = await new Promise((resolve, reject) => {
        navigator.geolocation.getCurrentPosition(resolve, reject, {
          enableHighAccuracy: true,
          timeout: 12000,
          maximumAge: 0, // Fuerza lectura GPS fresca en lugar de caché vieja
        });
      });

      const { latitude, longitude } = position.coords;

      // 1. Proveedor principal: Nominatim con zoom=18 para detectar calle/esquina exacta + sector
      try {
        const nomUrl = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(latitude)}&lon=${encodeURIComponent(longitude)}&zoom=18&addressdetails=1&accept-language=es`;
        const res = await fetchWithTimeout(nomUrl, { headers: { Accept: 'application/json' } }, 5500);
        if (res.ok) {
          const data = await res.json();
          const address = formatNominatimAddress(data);
          if (address) {
            return { address, lat: latitude, lon: longitude };
          }
        }
      } catch {
        // Pasa al respaldo si Nominatim tarda o falla
      }

      // 2. Proveedor de respaldo: BigDataCloud (distrito/municipio)
      try {
        const bdcUrl = `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${encodeURIComponent(latitude)}&longitude=${encodeURIComponent(longitude)}&localityLanguage=es`;
        const res = await fetchWithTimeout(bdcUrl, { headers: { Accept: 'application/json' } }, 5000);
        if (res.ok) {
          const data = await res.json();
          const address = formatBigDataCloudAddress(data);
          if (address) {
            return { address, lat: latitude, lon: longitude };
          }
        }
      } catch {
        // Fallback final a coordenadas si ambos fallan
      }

      return {
        address: `Ubicación GPS (${latitude.toFixed(5)}, ${longitude.toFixed(5)})`,
        lat: latitude,
        lon: longitude,
      };
    } catch (err) {
      if (err?.code === 1) {
        setGeoError('Permiso de ubicación denegado. Actívalo en el candado de la barra de direcciones del navegador.');
      } else if (err?.code === 2) {
        setGeoError('No se pudo determinar tu ubicación actual. Verifica el GPS o conexión.');
      } else if (err?.code === 3) {
        setGeoError('Se agotó el tiempo buscando tu señal GPS. Intenta de nuevo.');
      } else {
        setGeoError('No se pudo obtener la ubicación GPS.');
      }
      return null;
    } finally {
      setLocating(false);
    }
  }

  return { locating, geoError, setGeoError, detectLocation };
}