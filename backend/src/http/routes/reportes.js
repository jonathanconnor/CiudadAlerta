// Persona A — HU-2.2 Registro y seguimiento · HU-2.8 Bitácora de cambios + Modo Invitado, Borradores, Anónimos e IA
import { AppError, badRequest } from '../errors.js';
import { created, ok } from '../router.js';

async function getCandidateModels(apiKey) {
  const defaults = [
    'models/gemini-3.5-flash-lite',
    'models/gemini-3.5-flash',
    'models/gemini-3-flash-preview',
    'models/gemini-2.5-flash-lite',
  ];
  try {
    const res = await fetch('https://generativelanguage.googleapis.com/v1beta/models', {
      headers: { 'x-goog-api-key': apiKey },
    });
    if (!res.ok) return defaults;
    const body = await res.json();
    const available = (body.models ?? [])
      .filter((m) => (m.supportedGenerationMethods ?? []).includes('generateContent'))
      .map((m) => m.name)
      .filter((name) => !/tts|image|audio|embedding|aqa/i.test(name));

    const prioritized = [
      ...available.filter((n) => /gemini-3\.5-flash-lite/i.test(n)),
      ...available.filter((n) => /gemini-3\.5-flash/i.test(n) && !/lite/i.test(n)),
      ...available.filter((n) => /gemini-3.*flash/i.test(n)),
      ...available.filter((n) => /flash/i.test(n)),
    ];
    return [...new Set([...prioritized, ...defaults])];
  } catch {
    return defaults;
  }
}

async function callGeminiWithFallback(apiKey, payload) {
  const models = await getCandidateModels(apiKey);
  let lastStatus = 502;
  let lastErr = '';

  for (const modelName of models.slice(0, 5)) {
    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/${modelName}:generateContent`,
      {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify(payload),
      },
    );

    if (response.ok) {
      return await response.json();
    }

    lastStatus = response.status;
    lastErr = await response.text().catch(() => '');
    console.warn(`[IA] ${modelName} respondió ${lastStatus}, probando respaldo...`);

    if (![404, 429, 500, 502, 503, 504].includes(lastStatus)) {
      break;
    }
    await new Promise((r) => setTimeout(r, 400));
  }

  throw new AppError(
    502,
    'ai_provider_error',
    `Error de Gemini (${lastStatus}): ${lastErr.slice(0, 180)}`,
  );
}

async function analyzeReportPhoto(photoUrl, categories) {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new AppError(503, 'ai_not_configured', 'El análisis automático con IA no está configurado.');
  }
  if (typeof photoUrl !== 'string' || !photoUrl.startsWith('data:image/')) {
    throw badRequest('invalid_photo', 'Debes enviar una imagen válida en formato Base64.');
  }

  const match = photoUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
  if (!match) {
    throw badRequest('invalid_photo_format', 'Formato de imagen no soportado.');
  }
  const [, mimeType, base64Data] = match;

  const catalog = categories
    .map((c) => `- code: "${c.code}", name: "${c.name}"${c.description ? ` (${c.description})` : ''}`)
    .join('\n');

  const prompt = `Eres un asistente de inspección urbana para "CiudadAlerta" en República Dominicana.
Analiza la imagen enviada por un ciudadano y responde ÚNICAMENTE con un objeto JSON válido (sin markdown, sin bloques \`\`\`) con esta estructura exacta:
{
  "isValid": boolean,
  "rejectionReason": string,
  "typeCode": string,
  "title": string,
  "description": string,
  "severity": "Baja" | "Media" | "Alta" | "Crítica"
}

Reglas:
1. "isValid": true SOLO si la imagen muestra un problema real de infraestructura, vía pública, basura, agua, alumbrado, electricidad, tránsito o espacio urbano/comunitario. Si es una selfie, meme, pantalla, mascota, interior doméstico sin relación o imagen borrosa ilegible, pon "isValid": false y explica brevemente por qué en "rejectionReason".
2. "typeCode": elige el "code" MÁS ADECUADO de esta lista exacta de categorías del sistema:
${catalog}
3. "title": título corto, claro y profesional en español (máximo 70 caracteres).
4. "description": descripción técnica objetiva de lo observado en la foto y el posible riesgo ciudadano (2 a 3 oraciones en español).
5. "severity": evalúa el riesgo inmediato para peatones, vehículos o salud pública ("Baja", "Media", "Alta" o "Crítica").`;

  const data = await callGeminiWithFallback(apiKey, {
    contents: [
      {
        role: 'user',
        parts: [
          { text: prompt },
          { inline_data: { mime_type: mimeType, data: base64Data } },
        ],
      },
    ],
    generationConfig: {
      temperature: 0.2,
      responseMimeType: 'application/json',
    },
  });

  const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text ?? '{}';
  const cleaned = rawText.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();

  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new AppError(502, 'ai_parse_error', 'La IA devolvió una respuesta inesperada.');
  }

  const validCodes = new Set(categories.map((c) => c.code));
  const fallbackCode = categories[0]?.code ?? '';

  return {
    isValid: Boolean(parsed.isValid),
    rejectionReason: String(parsed.rejectionReason ?? ''),
    typeCode: validCodes.has(parsed.typeCode) ? parsed.typeCode : fallbackCode,
    title: String(parsed.title ?? '').slice(0, 120),
    description: String(parsed.description ?? '').slice(0, 1000),
    severity: ['Baja', 'Media', 'Alta', 'Crítica'].includes(parsed.severity) ? parsed.severity : 'Media',
  };
}

async function detectDuplicateReports({ typeCode, title, location, description }, openReports) {
  if (!openReports.length || (!title?.trim() && !location?.trim())) {
    return { isDuplicate: false, matches: [], explanation: '' };
  }

  const normalize = (s) =>
    String(s ?? '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .trim();

  const normLoc = normalize(location);

  const exactMatches = openReports.filter((r) => {
    const rLoc = normalize(r.location);
    const sameCategory = !typeCode || r.typeCode === typeCode;
    const samePlace = rLoc === normLoc || (normLoc.length >= 4 && (rLoc.includes(normLoc) || normLoc.includes(rLoc)));
    return sameCategory && samePlace;
  });

  if (exactMatches.length > 0) {
    return {
      isDuplicate: true,
      matches: exactMatches.slice(0, 3),
      explanation: `Ya existe ${exactMatches.length === 1 ? 'un reporte activo' : `${exactMatches.length} reportes activos`} de la misma categoría en "${location}".`,
    };
  }

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    return { isDuplicate: false, matches: [], explanation: '' };
  }

  const candidatesText = openReports
    .map(
      (r) =>
        `- code: "${r.code}" | typeCode: "${r.typeCode}" | title: "${r.title}" | location: "${r.location}" | status: "${r.statusName ?? r.status}"`,
    )
    .join('\n');

  const prompt = `Eres el motor anti-duplicados de "CiudadAlerta" en República Dominicana.
Compara el NUEVO REPORTE contra la lista de REPORTES ACTIVOS y determina si se trata del mismo problema urbano en la misma calle, sector o zona.

NUEVO REPORTE:
- typeCode: "${typeCode ?? ''}"
- title: "${title ?? ''}"
- location: "${location ?? ''}"
- description: "${description ?? ''}"

REPORTES ACTIVOS:
${candidatesText}

Responde ÚNICAMENTE con un JSON válido:
{
  "isDuplicate": boolean,
  "matchedCodes": string[],
  "explanation": string
}

Reglas:
1. Marca "isDuplicate": true si existe uno o más reportes activos del mismo tipo o tema similar en la misma calle, sector o referencia.
2. Si la ubicación es claramente otro sector o calle distinta, marca "isDuplicate": false y "matchedCodes": [].
3. "explanation": 1 oración breve en español explicando la coincidencia encontrada.`;

  try {
    const data = await callGeminiWithFallback(apiKey, {
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.1,
        responseMimeType: 'application/json',
      },
    });

    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text ?? '{}';
    const cleaned = rawText.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
    const parsed = JSON.parse(cleaned);

    const byCode = new Map(openReports.map((r) => [r.code, r]));
    const matches = (Array.isArray(parsed.matchedCodes) ? parsed.matchedCodes : [])
      .map((code) => byCode.get(String(code)))
      .filter(Boolean)
      .slice(0, 3);

    return {
      isDuplicate: Boolean(parsed.isDuplicate) && matches.length > 0,
      matches,
      explanation: String(parsed.explanation ?? ''),
    };
  } catch {
    return { isDuplicate: false, matches: [], explanation: '' };
  }
}

async function generateActionPlan(report) {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new AppError(503, 'ai_not_configured', 'El asistente operativo con IA no está configurado.');
  }

  const prompt = `Eres un ingeniero supervisor de operaciones municipales y servicios públicos en República Dominicana ("CiudadAlerta").
Analiza el siguiente reporte ciudadano y genera un plan de acción técnico, práctico y seguro para la cuadrilla de campo.

DATOS DEL REPORTE:
- Código: #${report.code}
- Categoría: ${report.typeName ?? report.typeCode}
- Título: ${report.title}
- Ubicación: ${report.location}
- Descripción: ${report.description}
- Estado actual: ${report.statusName ?? report.status}

Responde ÚNICAMENTE con un JSON válido (sin markdown, sin bloques \`\`\`) con esta estructura exacta:
{
  "priorityLevel": "Baja" | "Media" | "Alta" | "Crítica",
  "recommendedCrew": string,
  "estimatedDuration": string,
  "diagnosis": string,
  "steps": string[],
  "materials": string[],
  "safetyMeasures": string[]
}

Reglas:
1. "recommendedCrew": tipo de brigada o técnico especialista requerido (ej. "Brigada hidráulica CAASD / Plomería municipal", "Cuadrilla eléctrica EDESUR / Alumbrado", "Brigada de obras públicas y bacheo").
2. "estimatedDuration": tiempo estimado realista de intervención en sitio (ej. "2 a 3 horas").
3. "diagnosis": diagnóstico técnico breve del problema y su impacto si no se atiende (1-2 oraciones).
4. "steps": entre 3 y 5 pasos técnicos concretos en orden de ejecución en campo.
5. "materials": entre 3 y 6 herramientas, repuestos o insumos clave necesarios.
6. "safetyMeasures": entre 2 y 4 protocolos de seguridad vial, eléctrica o sanitaria para proteger al personal y peatones.`;

  const parts = [{ text: prompt }];

  if (typeof report.photoUrl === 'string' && report.photoUrl.startsWith('data:image/')) {
    const match = report.photoUrl.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/);
    if (match) {
      parts.push({ inline_data: { mime_type: match[1], data: match[2] } });
    }
  }

  const data = await callGeminiWithFallback(apiKey, {
    contents: [{ role: 'user', parts }],
    generationConfig: {
      temperature: 0.25,
      responseMimeType: 'application/json',
    },
  });

  const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text ?? '{}';
  const cleaned = rawText.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();

  let parsed;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    throw new AppError(502, 'ai_parse_error', 'La IA devolvió una respuesta inesperada.');
  }

  return {
    priorityLevel: ['Baja', 'Media', 'Alta', 'Crítica'].includes(parsed.priorityLevel) ? parsed.priorityLevel : 'Media',
    recommendedCrew: String(parsed.recommendedCrew ?? 'Cuadrilla técnica municipal'),
    estimatedDuration: String(parsed.estimatedDuration ?? '2 a 4 horas'),
    diagnosis: String(parsed.diagnosis ?? ''),
    steps: Array.isArray(parsed.steps) ? parsed.steps.map(String).slice(0, 6) : [],
    materials: Array.isArray(parsed.materials) ? parsed.materials.map(String).slice(0, 8) : [],
    safetyMeasures: Array.isArray(parsed.safetyMeasures) ? parsed.safetyMeasures.map(String).slice(0, 5) : [],
  };
}

async function getOpenReports(services) {
  const { items = [] } = await services.reports.listPublic({ limit: 40 });
  return items.filter(
    (rep) => !['resuelto', 'rechazado', 'cerrado', 'borrador'].includes(String(rep.status).toLowerCase()),
  );
}

export function reportesRoutes(r, { services, auth, needs, needsAny }) {
  const canRead = needsAny(['reportes', 'read'], ['operaciones', 'read']);
  const canTransition = needsAny(['reportes', 'create'], ['operaciones', 'update']);

  // ── Rutas públicas (Modo invitado y solicitudes/borradores anónimos) ───────────
  r.get('/api/public/meta', async () => ok(await services.reports.meta()));
  r.get('/api/public/reports', async (ctx) => ok(await services.reports.listPublic(ctx.query)));
  r.get('/api/public/reports/:code', async (ctx) => ok(await services.reports.getPublic(ctx.params.code)));

  r.post('/api/public/reports', async (ctx) => {
    const body = await ctx.json();
    if (!body.asDraft) {
      const openReports = await getOpenReports(services);
      const dup = await detectDuplicateReports(body, openReports);
      if (dup.isDuplicate) {
        throw new AppError(409, 'duplicate_report', `Reporte duplicado bloqueado: ${dup.explanation}`);
      }
    }
    return created(await services.reports.createAnonymous(body));
  });

  r.post('/api/public/analyze-photo', async (ctx) => {
    const body = await ctx.json();
    const meta = await services.reports.meta();
    const categories = meta.reportTypes ?? meta.types ?? [];
    return ok(await analyzeReportPhoto(body.photoUrl, categories));
  });

  r.post('/api/public/check-duplicates', async (ctx) => {
    const body = await ctx.json();
    const openReports = await getOpenReports(services);
    return ok(await detectDuplicateReports(body, openReports));
  });

  // ── Rutas autenticadas ─────────────────────────────────────────────────────────
  r.get('/api/meta/operations', auth, async () => ok(await services.reports.meta()));

  r.get('/api/reports', ...canRead, async (ctx) => ok(await services.reports.list(ctx.principal, ctx.query)));

  r.post('/api/reports', ...needs('reportes', 'create'), async (ctx) => {
    const body = await ctx.json();
    if (!body.asDraft) {
      const openReports = await getOpenReports(services);
      const dup = await detectDuplicateReports(body, openReports);
      if (dup.isDuplicate) {
        throw new AppError(409, 'duplicate_report', `Reporte duplicado bloqueado: ${dup.explanation}`);
      }
    }
    return created(await services.reports.create(ctx.principal, body));
  });

  r.get('/api/reports/:id', ...canRead, async (ctx) => ok(await services.reports.get(ctx.principal, ctx.params.id)));

  r.post('/api/reports/:id/action-plan', ...canRead, async (ctx) => {
    const detail = await services.reports.get(ctx.principal, ctx.params.id);
    return ok(await generateActionPlan(detail.report));
  });

  r.post('/api/reports/:id/transitions', ...canTransition, async (ctx) =>
    ok(await services.reports.transition(ctx.principal, ctx.params.id, await ctx.json())),
  );

  // Bitácora: solo consulta. No existen rutas para modificarla ni borrarla.
  r.get('/api/changelog', ...needs('bitacora', 'read'), async (ctx) => ok(await services.changeLog.search(ctx.query)));
}