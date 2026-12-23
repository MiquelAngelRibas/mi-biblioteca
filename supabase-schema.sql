-- ============================================================================
-- Mi Biblioteca (Bigme Bridge Cloud) — Esquema Supabase
-- Copia y ejecuta este script una sola vez en el SQL Editor de tu Supabase:
--   https://supabase.com/dashboard/project/ocfsazmkorifqvhtnuoo/sql/new
-- ============================================================================

-- 1. Tabla principal de libros (espejo completo de las columnas de Calibre + IA)
create table if not exists public.libros (
    id bigint generated always as identity primary key,
    calibre_id integer unique,
    title text not null,
    authors text not null default '',
    series text not null default '',
    series_index double precision default 0,
    pages integer default 0,
    isbn text default '',
    genres text[] default '{}',
    situacion text not null default '',
    is_read boolean not null default false,
    rating_5 integer not null default 0 check (rating_5 >= 0 and rating_5 <= 5),
    read_date date,
    opinion text not null default '',
    sinopsis text not null default '',
    formato text[] default '{}',
    ubicacion text not null default '',
    tags text[] default '{}',
    cover_url text not null default '',
    epub_drive_url text not null default '',
    in_bigme boolean not null default false,
    notas_html text not null default '',
    ai_key_ideas jsonb not null default '[]'::jsonb,
    ai_connections jsonb not null default '[]'::jsonb,
    voice_transcript text not null default '',
    created_at timestamptz not null default timezone('utc', now()),
    updated_at timestamptz not null default timezone('utc', now())
);

create index if not exists idx_libros_title on public.libros (title);
create index if not exists idx_libros_situacion on public.libros (situacion);
create index if not exists idx_libros_series on public.libros (series);
create index if not exists idx_libros_read_date on public.libros (read_date desc);

-- 2. Tabla de subrayados y notas (importados desde ReadEra .bak o añadidos a mano)
create table if not exists public.libros_subrayados (
    id bigint generated always as identity primary key,
    libro_id bigint not null references public.libros(id) on delete cascade,
    note_uri text unique,
    page integer,
    position double precision default 0,
    quote_text text not null default '',
    user_note text not null default '',
    created_at timestamptz not null default timezone('utc', now())
);

create index if not exists idx_subrayados_libro on public.libros_subrayados (libro_id);

-- 3. Trigger para actualizar updated_at automáticamente
create or replace function public.set_libros_updated_at()
returns trigger as $$
begin
    new.updated_at = timezone('utc', now());
    return new;
end;
$$ language plpgsql;

drop trigger if exists trg_libros_updated_at on public.libros;
create trigger trg_libros_updated_at
    before update on public.libros
    for each row execute function public.set_libros_updated_at();

-- 4. RLS (Row Level Security) igual que tus otras apps personales en Supabase
alter table public.libros enable row level security;
alter table public.libros_subrayados enable row level security;

drop policy if exists "Acceso libros" on public.libros;
create policy "Acceso libros" on public.libros
    for all using (true) with check (true);

drop policy if exists "Acceso subrayados" on public.libros_subrayados;
create policy "Acceso subrayados" on public.libros_subrayados
    for all using (true) with check (true);

-- 5. Bucket público para portadas de libros nuevos añadidos desde la web
insert into storage.buckets (id, name, public)
values ('portadas-libros', 'portadas-libros', true)
on conflict (id) do nothing;

drop policy if exists "Lectura publica portadas-libros" on storage.objects;
create policy "Lectura publica portadas-libros" on storage.objects
    for select using (bucket_id = 'portadas-libros');

drop policy if exists "Subida portadas-libros" on storage.objects;
create policy "Subida portadas-libros" on storage.objects
    for insert with check (bucket_id = 'portadas-libros');

drop policy if exists "Actualizacion portadas-libros" on storage.objects;
create policy "Actualizacion portadas-libros" on storage.objects
    for update using (bucket_id = 'portadas-libros');

-- 6. Tabla de resúmenes de audio por libro / capítulo (NotebookLM / Google Drive)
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
