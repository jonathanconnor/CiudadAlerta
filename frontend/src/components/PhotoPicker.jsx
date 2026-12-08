import React, { useRef, useState } from 'react';

function compressImage(file, maxSide = 960, quality = 0.78) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('No se pudo leer la imagen.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('El archivo seleccionado no es una imagen válida.'));
      img.onload = () => {
        let { width, height } = img;
        if (width > maxSide || height > maxSide) {
          if (width >= height) {
            height = Math.round((height * maxSide) / width);
            width = maxSide;
          } else {
            width = Math.round((width * maxSide) / height);
            height = maxSide;
          }
        }
        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, width, height);
        resolve(canvas.toDataURL('image/jpeg', quality));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

export default function PhotoPicker({ value, onChange, label = 'Foto del problema (opcional)' }) {
  const inputRef = useRef(null);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');

  async function handleFile(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    setErr('');
    if (!file.type.startsWith('image/')) {
      setErr('Selecciona un archivo de imagen (JPG, PNG o WEBP).');
      return;
    }
    setLoading(true);
    try {
      const dataUrl = await compressImage(file);
      onChange(dataUrl);
    } catch (error) {
      setErr(error.message);
    } finally {
      setLoading(false);
      if (inputRef.current) inputRef.current.value = '';
    }
  }

  return (
    <div className="field">
      <span>{label}</span>
      <input ref={inputRef} type="file" accept="image/*" onChange={handleFile} />
      {loading && <small className="muted">Procesando imagen…</small>}
      {err && <small className="text-bad">{err}</small>}
      {value && (
        <div className="photo-preview">
          <img src={value} alt="Vista previa del problema" />
          <button type="button" className="btn ghost sm" onClick={() => onChange('')}>
            Quitar foto
          </button>
        </div>
      )}
    </div>
  );
}