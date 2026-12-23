// Supabase Edge Function: libros-ia
// Desplegar con:
//   supabase secrets set GEMINI_API_KEY="tu_clave"
//   supabase functions deploy libros-ia --no-verify-jwt

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const GEMINI_MODEL = Deno.env.get("BIGME_GEMINI_MODEL") || "gemini-2.5-flash";

function stripJsonFences(raw: string): string {
  let txt = (raw || "").trim();
  if (txt.startsWith("```")) {
    txt = txt.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, "");
  }
  return txt.trim();
}

async function callGemini(parts: Array<Record<string, unknown>>, jsonMode: boolean) {
  const apiKey = Deno.env.get("GEMINI_API_KEY");
  if (!apiKey) {
    throw new Error("Falta configurar GEMINI_API_KEY en Supabase Secrets.");
  }

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_MODEL}:generateContent?key=${apiKey}`;
  const body: Record<string, unknown> = {
    contents: [{ role: "user", parts }],
    generationConfig: {
      temperature: jsonMode ? 0.3 : 0.4,
      ...(jsonMode ? { responseMimeType: "application/json" } : {}),
    },
  };

  let lastErr = "Error desconocido";
  for (let attempt = 0; attempt < 3; attempt++) {
    const resp = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    if (resp.ok) {
      const data = await resp.json();
      return data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
    }

    const errText = await resp.text();
    lastErr = `Gemini HTTP ${resp.status}: ${errText.slice(0, 300)}`;
    if (resp.status === 503 || resp.status === 429) {
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
      continue;
    }
    throw new Error(lastErr);
  }
  throw new Error(lastErr);
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: CORS_HEADERS });
  }

  try {
    const payload = await req.json();
    const action = payload.action || "review";

    if (action === "ask_brain") {
      const question = String(payload.question || "").trim();
      const corpus = String(payload.corpus || "").slice(0, 45000);
      if (!question && !payload.audio_base64) {
        return new Response(
          JSON.stringify({ error: "Escribe o graba una pregunta." }),
          { status: 400, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } },
        );
      }

      const prompt = `Eres el asistente del Cerebro de Lectura personal de Miquel.
Responde en español, de forma clara, perspicaz y citando explícitamente los libros, opiniones y subrayados de Miquel.
Cuando encuentres conexiones entre 2 o más libros distintos, destácalas claramente y sugiere ideas o reflexiones nuevas.

BIBLIOTECA DE NOTAS, OPINIONES Y SUBRAYADOS DE MIQUEL:
${corpus || "(Todavía no hay notas ni opiniones registradas)"}

PREGUNTA DE MIQUEL:
${question || "(Escucha la pregunta en el audio adjunto)"}`;

      const parts: Array<Record<string, unknown>> = [{ text: prompt }];
      if (payload.audio_base64) {
        parts.push({
          inline_data: {
            mime_type: payload.audio_mime || "audio/webm",
            data: payload.audio_base64,
          },
        });
      }

      const answer = await callGemini(parts, false);
      return new Response(
        JSON.stringify({ answer: answer.trim() }),
        { headers: { ...CORS_HEADERS, "Content-Type": "application/json" } },
      );
    }

    // action === "review"
    const title = String(payload.title || "");
    const authors = String(payload.authors || "Desconocido");
    const rating_5 = Number(payload.rating_5 || 0);
    const situacion = String(payload.situacion || "");
    const genres = Array.isArray(payload.genres) ? payload.genres : [];
    const text_opinion = String(payload.text_opinion || "");
    const citations_text = String(payload.citations_text || "(Sin subrayados)");
    const other_context = String(payload.other_context || "(Sin otros libros con notas todavía)").slice(0, 28000);
    const calibre_genres = Array.isArray(payload.calibre_genres) ? payload.calibre_genres.join(", ") : "";

    const prompt = `Eres el asistente personal de lectura de Miquel.
Miquel está actualizando la ficha del libro:
- Título: ${title}
- Autor: ${authors}
- Valoración seleccionada en pantalla (0 si no tocó estrellas): ${rating_5}
- Situación seleccionada: ${situacion || "(sin seleccionar)"}
- Género ya seleccionado: ${genres.join(", ") || "(ninguno)"}

SUBRAYADOS Y NOTAS DE ESTE LIBRO:
${citations_text}

OPINIÓN ESCRITA / DICTADA POR MIQUEL (puede estar vacía si envió audio):
${text_opinion || "(Ver audio adjunto)"}

GÉNEROS DE LA BIBLIOTECA DE MIQUEL (elige 1 o 2 exactos de esta lista si encajan):
${calibre_genres}

OTROS LIBROS YA LEÍDOS EN EL CEREBRO DE MIQUEL (busca conexiones genuinas de ideas, historia o conceptos):
${other_context}

INSTRUCCIONES:
1. Si hay audio adjunto, transcríbelo fielmente en español en "transcript".
2. En "summary", redacta la OPINIÓN personal de Miquel en español (clara, concisa, natural, en primera persona).
3. En "key_ideas", extrae 3-5 ideas clave concretas del libro / subrayados.
4. En "rating_5", devuelve entero 1-5 si Miquel mencionó puntuación o la seleccionó (si no, 0).
5. En "situacion", elige el valor exacto ("leído", "leyendo", "Abandonado", "NO leído", "Consulta").
6. En "genres", elige 1 o 2 géneros exactos de la lista de Miquel.
7. En "tags", propón 2-4 etiquetas temáticas limpias en español.
8. En "connections", busca conexiones GENUINAS y perspicaces con otros libros de Miquel (si no hay relación real, devuelve []).

Responde EXCLUSIVAMENTE con un JSON válido:
{
  "transcript": "...",
  "summary": "...",
  "key_ideas": ["..."],
  "rating_5": 0,
  "situacion": "leído",
  "genres": ["..."],
  "tags": ["..."],
  "connections": [
    {"book": "Título del otro libro", "connection": "Explicación concreta de la conexión"}
  ]
}`;

    const parts: Array<Record<string, unknown>> = [{ text: prompt }];
    if (payload.audio_base64) {
      parts.push({
        inline_data: {
          mime_type: payload.audio_mime || "audio/webm",
          data: payload.audio_base64,
        },
      });
    }

    const rawText = await callGemini(parts, true);
    const parsed = JSON.parse(stripJsonFences(rawText));

    return new Response(
      JSON.stringify({ review: parsed }),
      { headers: { ...CORS_HEADERS, "Content-Type": "application/json" } },
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return new Response(
      JSON.stringify({ error: msg }),
      { status: 500, headers: { ...CORS_HEADERS, "Content-Type": "application/json" } },
    );
  }
});
