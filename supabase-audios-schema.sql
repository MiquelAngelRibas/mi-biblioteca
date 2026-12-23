-- ============================================================================
-- Mi Biblioteca v2.3 — Tabla de Resúmenes de Audio (NotebookLM / Google Drive)
-- Ejecuta este bloque en Supabase SQL Editor:
--   https://supabase.com/dashboard/project/ocfsazmkorifqvhtnuoo/sql/new
-- ============================================================================

create table if not exists public.libros_audios (
    id bigint generated always as identity primary key,
    libro_id bigint not null references public.libros(id) on delete cascade,
    orden integer not null default 1,
    titulo text not null,
    audio_url text not null,
    notas text not null default '',
    created_at timestamptz not null default timezone('utc', now())
);

create index if not exists idx_libros_audios_libro on public.libros_audios (libro_id, orden, id);

alter table public.libros_audios enable row level security;

drop policy if exists "Acceso libros_audios" on public.libros_audios;
create policy "Acceso libros_audios" on public.libros_audios
    for all using (true) with check (true);
