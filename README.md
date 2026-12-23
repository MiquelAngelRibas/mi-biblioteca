# Mi Biblioteca (Nube: GitHub Pages + Supabase + Google Drive)

Biblioteca personal 3D estilo Apple Books optimizada también para pantallas de tinta electrónica a color (Bigme), sincronizada en tiempo real con **Supabase**, **ReadEra** y **Gemini IA**.

## Arquitectura
- **Frontend estático (GitHub Pages):** `index.html` + `covers/` (465 portadas optimizadas ~9 MB).
- **Base de datos (Supabase):** tablas `libros` y `libros_subrayados` + bucket `portadas-libros`.
- **IA (Supabase Edge Function `libros-ia`):** transcripción de voz, redacción de opinión, clasificación de género/estrellas y conexiones cruzadas del Cerebro Vivo usando `GEMINI_API_KEY` en Supabase Secrets.
- **EPUBs:** almacenados en Google Drive (con enlace directo opcional en cada ficha para descargar en ReadEra).

## Puesta en marcha (1 vez)
1. Ejecutar `supabase-schema.sql` en el SQL Editor de tu proyecto Supabase (`ocfsazmkorifqvhtnuoo`).
2. Ejecutar `python scripts/migrate_calibre.py` para volcar tus 465 libros y subrayados desde Calibre a Supabase.
3. Desplegar la Edge Function `libros-ia` con tu `GEMINI_API_KEY` en Supabase Secrets.
