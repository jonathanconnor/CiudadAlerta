import { useState } from 'react';

function formatDominicanAddress(data, lat, lon) {
  const addr = data?.address ?? {};
  const street =
    addr.road ||
    addr.pedestrian ||
    addr.footway ||
    addr.residential ||
    addr.highway ||
    '';
  const house = addr.house_number ? `#${addr.house_number}` : '';
  const neighborhood =
    addr.suburb ||
    addr.neighbourhood ||
    addr.quarter ||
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

  const line1 = [street, house].filter(Boolean).join(' ').trim();
  const parts = [line1, neighborhood, city].filter(Boolean);

  if (parts.length > 0) {
    return parts.filter((item, idx) => idx === 0 || item.toLowerCase() !== parts[idx - 1].toLowerCase()).join(', ');
  }

  if (data?.display_name) {
    return data.display_name.split(',').slice(0, 3).join(',').trim();
  }

  return `Ubicación GPS (${lat.toFixed(5)}, ${lon.toFixed(5)})`;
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
          maximumAge: 30000,
        });
      });

      const { latitude, longitude } = position.coords;

      try {
        const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${encodeURIComponent(latitude)}&lon=${encodeURIComponent(longitude)}&accept-language=es`;
        const res = await fetch(url, {
          headers: { Accept: 'application/json' },
        });
        if (res.ok) {
          const data = await res.json();
          return {
            address: formatDominicanAddress(data, latitude, longitude),
            lat: latitude,
            lon: longitude,
          };
        }
      } catch {
        // Fallback a coordenadas si falla la geocodificación inversa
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