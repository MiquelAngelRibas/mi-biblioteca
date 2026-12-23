# -*- coding: utf-8 -*-
"""
Migración única desde Calibre (metadata.db + portadas) y ReadEra (.bak) a:
  1) Portadas optimizadas en covers/{calibre_id}.jpg (~18 KB cada una, servidas por GitHub Pages)
  2) Tablas `libros` y `libros_subrayados` en Supabase via REST API.

Uso:
  python scripts/migrate_calibre.py --covers-only     # Solo optimiza portadas a covers/
  python scripts/migrate_calibre.py                   # Optimiza portadas + sube 465 libros a Supabase
"""
import argparse
import json
import os
import re
import sqlite3
import sys
import unicodedata
import zipfile
from pathlib import Path

import httpx
from dotenv import load_dotenv
from PIL import Image

PROJECT_DIR = Path(__file__).resolve().parent.parent
COVERS_DIR = PROJECT_DIR / 'covers'

CALIBRE_DIR = Path(
    os.environ.get('CALIBRE_LIBRARY_DIR', r'G:\Mi unidad\PERSONAL\OCIO\LIBROS\Mi Biblioteca')
)
BRIDGE_DIR = Path(os.environ.get('BIGME_BRIDGE_DIR', r'G:\Mi unidad\Bigme_Puente'))

# Cargar credenciales de Supabase desde .env (sin imprimirlas nunca)
for env_path in (
    PROJECT_DIR / '.env',
    PROJECT_DIR.parent / 'movement-snacks' / '.env',
):
    if env_path.is_file():
        load_dotenv(env_path, override=False)

SUPABASE_URL = os.environ.get('SUPABASE_URL') or os.environ.get('VITE_SUPABASE_URL') or ''
SUPABASE_KEY = (
    os.environ.get('SUPABASE_SERVICE_ROLE_KEY')
    or os.environ.get('SUPABASE_ANON_KEY')
    or os.environ.get('VITE_SUPABASE_ANON_KEY')
    or ''
)

_NON_ALNUM = re.compile(r'[^a-z0-9]+')
_EDITION_NOISE = re.compile(
    r'\((?:spanish edition|english edition|z-library|epub|pdf|kindle edition)\)',
    re.IGNORECASE,
)


def normalize_key(text: str) -> str:
    if not text:
        return ''
    cleaned = _EDITION_NOISE.sub(' ', text)
    nfkd = unicodedata.normalize('NFKD', cleaned)
    ascii_only = ''.join(ch for ch in nfkd if not unicodedata.combining(ch))
    return _NON_ALNUM.sub(' ', ascii_only.lower()).strip()


def read_calibre_books() -> list:
    db_path = CALIBRE_DIR / 'metadata.db'
    if not db_path.is_file():
        raise FileNotFoundError(f'No se encontró metadata.db en {db_path}')

    uri = f"file:{db_path.as_posix()}?mode=ro"
    conn = sqlite3.connect(uri, uri=True, timeout=5.0)
    try:
        cur = conn.cursor()
        col_map = {}
        for cid, label, datatype, is_mult in cur.execute(
            'SELECT id, label, datatype, is_multiple FROM custom_columns'
        ).fetchall():
            col_map[label] = {'id': cid, 'datatype': datatype, 'is_multiple': bool(is_mult)}

        books = {}
        for bid, title, rel_path, has_cover, s_idx in cur.execute(
            'SELECT id, title, path, has_cover, series_index FROM books ORDER BY id'
        ).fetchall():
            books[bid] = {
                'calibre_id': bid,
                'title': (title or '').strip(),
                'rel_path': rel_path or '',
                'has_cover': bool(has_cover),
                'authors_list': [],
                'series': '',
                'series_index': float(s_idx or 0.0),
                'pages': 0,
                'isbn': '',
                'genres': [],
                'situacion': '',
                'is_read': False,
                'rating_5': 0,
                'read_date': None,
                'opinion': '',
                'sinopsis': '',
                'formato': [],
                'ubicacion': '',
                'tags': [],
                'notas_html': '',
            }

        for bid, name in cur.execute(
            'SELECT bal.book, a.name FROM books_authors_link bal JOIN authors a ON a.id = bal.author'
        ).fetchall():
            if bid in books and name:
                books[bid]['authors_list'].append(name)

        for bid, sname in cur.execute(
            'SELECT bsl.book, s.name FROM books_series_link bsl JOIN series s ON s.id = bsl.series'
        ).fetchall():
            if bid in books and sname:
                books[bid]['series'] = sname

        for bid, rval in cur.execute(
            'SELECT brl.book, r.rating FROM books_ratings_link brl JOIN ratings r ON r.id = brl.rating'
        ).fetchall():
            if bid in books and rval:
                books[bid]['rating_5'] = max(0, min(5, round(rval / 2)))

        for bid, tname in cur.execute(
            'SELECT btl.book, t.name FROM books_tags_link btl JOIN tags t ON t.id = btl.tag'
        ).fetchall():
            if bid in books and tname:
                books[bid]['tags'].append(tname)

        for bid, txt in cur.execute('SELECT book, text FROM comments').fetchall():
            if bid in books and txt:
                books[bid]['sinopsis'] = txt[:4000]

        for bid, val in cur.execute("SELECT book, val FROM identifiers WHERE type = 'isbn'").fetchall():
            if bid in books and val:
                books[bid]['isbn'] = val

        def load_multi(label, field):
            if label not in col_map:
                return
            cid = col_map[label]['id']
            for bid, val in cur.execute(
                f'SELECT l.book, v.value FROM books_custom_column_{cid}_link l '
                f'JOIN custom_column_{cid} v ON v.id = l.value'
            ).fetchall():
                if bid in books and val:
                    books[bid][field].append(val)

        def load_single(label, field, is_date=False, is_int=False):
            if label not in col_map:
                return
            cid = col_map[label]['id']
            dt = col_map[label]['datatype']
            if dt in ('comments', 'datetime', 'bool', 'int', 'float'):
                for bid, val in cur.execute(f'SELECT book, value FROM custom_column_{cid}').fetchall():
                    if bid in books and val is not None:
                        if is_date:
                            d = str(val)[:10]
                            books[bid][field] = d if re.fullmatch(r'\d{4}-\d{2}-\d{2}', d) else None
                        elif is_int:
                            try:
                                books[bid][field] = int(val)
                            except Exception:
                                pass
                        else:
                            books[bid][field] = str(val)
            else:
                for bid, val in cur.execute(
                    f'SELECT l.book, v.value FROM books_custom_column_{cid}_link l '
                    f'JOIN custom_column_{cid} v ON v.id = l.value'
                ).fetchall():
                    if bid in books and val:
                        books[bid][field] = str(val)

        load_multi('genero', 'genres')
        load_multi('formato', 'formato')
        load_single('ubicacion', 'ubicacion')
        load_single('comentarios', 'opinion')
        load_single('fechadelectura', 'read_date', is_date=True)
        load_single('mm_annotations', 'notas_html')
        load_single('numerodepaginas', 'pages', is_int=True)

        if 'situacion' in col_map:
            cid = col_map['situacion']['id']
            for bid, val in cur.execute(
                f'SELECT l.book, v.value FROM books_custom_column_{cid}_link l '
                f'JOIN custom_column_{cid} v ON v.id = l.value'
            ).fetchall():
                if bid in books and val:
                    books[bid]['situacion'] = val
                    books[bid]['is_read'] = val.lower() == 'leído'

        return list(books.values())
    finally:
        conn.close()


def optimize_covers(books: list) -> dict:
    COVERS_DIR.mkdir(parents=True, exist_ok=True)
    exported = 0
    total_bytes = 0
    cover_map = {}

    for b in books:
        bid = b['calibre_id']
        book_dir = CALIBRE_DIR / b['rel_path']
        src_cover = None
        for fname in ('cover.jpg', 'cover.jpeg', 'cover.png'):
            cand = book_dir / fname
            if cand.is_file():
                src_cover = cand
                break
        if not src_cover:
            continue

        dst = COVERS_DIR / f'{bid}.jpg'
        if not dst.is_file():
            try:
                with Image.open(src_cover) as im:
                    im = im.convert('RGB')
                    im.thumbnail((320, 480), Image.Resampling.LANCZOS)
                    im.save(dst, format='JPEG', quality=78, optimize=True)
            except Exception as exc:
                print(f'  [WARN] Portada {bid} ({b["title"]}): {exc}')
                continue

        exported += 1
        total_bytes += dst.stat().st_size
        cover_map[bid] = f'covers/{bid}.jpg'

    print(f'Portadas optimizadas: {exported}/{len(books)} ({total_bytes / (1024 * 1024):.2f} MB total)')
    return cover_map


def read_readera_citations() -> dict:
    """Lee el último backup .bak de ReadEra para traer subrayados y marca in_bigme."""
    backups_dir = BRIDGE_DIR / '02_ReadEra_Backups'
    if not backups_dir.is_dir():
        return {'bigme_keys': set(), 'citations_by_key': {}}

    baks = sorted(backups_dir.glob('*.bak'), key=lambda p: p.stat().st_mtime, reverse=True)
    if not baks:
        return {'bigme_keys': set(), 'citations_by_key': {}}

    bigme_keys = set()
    citations_by_key = {}
    with zipfile.ZipFile(baks[0], 'r') as zf:
        for name in sorted(zf.namelist()):
            if not re.fullmatch(r'docs_\d+\.json', name):
                continue
            docs = json.loads(zf.read(name).decode('utf-8'))
            for d in docs:
                data = d.get('data') or {}
                title = (data.get('doc_title') or data.get('doc_file_name_title') or '').strip()
                k = normalize_key(title)
                if k:
                    bigme_keys.add(k)
                cits = d.get('citations') or []
                if cits and k:
                    citations_by_key[k] = [
                        {
                            'note_uri': c.get('note_uri') or '',
                            'page': c.get('note_page'),
                            'position': float(c.get('note_index') or 0.0),
                            'quote_text': (c.get('note_body') or '').strip(),
                            'user_note': (c.get('note_extra') or '').strip(),
                        }
                        for c in cits
                        if (c.get('note_body') or '').strip() or (c.get('note_extra') or '').strip()
                    ]
    return {'bigme_keys': bigme_keys, 'citations_by_key': citations_by_key}


def upload_to_supabase(books: list, cover_map: dict, readera_info: dict):
    if not SUPABASE_URL or not SUPABASE_KEY:
        raise RuntimeError('Faltan SUPABASE_URL / SUPABASE_KEY en .env')

    headers = {
        'apikey': SUPABASE_KEY,
        'Authorization': f'Bearer {SUPABASE_KEY}',
        'Content-Type': 'application/json',
        'Prefer': 'resolution=merge-duplicates,return=representation',
    }

    bigme_keys = readera_info['bigme_keys']
    citations_by_key = readera_info['citations_by_key']

    rows = []
    for b in books:
        k = normalize_key(b['title'])
        in_bigme = (k in bigme_keys) or ('En Bigme' in b['tags'])
        rows.append({
            'calibre_id': b['calibre_id'],
            'title': b['title'],
            'authors': ', '.join(b['authors_list']),
            'series': b['series'],
            'series_index': b['series_index'],
            'pages': b['pages'],
            'isbn': b['isbn'],
            'genres': b['genres'],
            'situacion': b['situacion'],
            'is_read': b['is_read'],
            'rating_5': b['rating_5'],
            'read_date': b['read_date'],
            'opinion': b['opinion'],
            'sinopsis': b['sinopsis'],
            'formato': b['formato'],
            'ubicacion': b['ubicacion'],
            'tags': b['tags'],
            'cover_url': cover_map.get(b['calibre_id'], ''),
            'in_bigme': in_bigme,
            'notas_html': b['notas_html'],
        })

    calibre_to_db_id = {}
    with httpx.Client(timeout=30.0) as client:
        # Subir en lotes de 50 libros
        for i in range(0, len(rows), 50):
            batch = rows[i:i + 50]
            resp = client.post(
                f'{SUPABASE_URL}/rest/v1/libros?on_conflict=calibre_id',
                headers=headers,
                json=batch,
            )
            if resp.status_code not in (200, 201):
                raise RuntimeError(f'Error subiendo lote {i}: HTTP {resp.status_code} -> {resp.text[:400]}')
            for saved in resp.json():
                if saved.get('calibre_id') is not None:
                    calibre_to_db_id[saved['calibre_id']] = saved['id']

        print(f'Libros migrados a Supabase: {len(calibre_to_db_id)}')

        # Subir subrayados de ReadEra que emparejen
        sub_rows = []
        for b in books:
            k = normalize_key(b['title'])
            cits = citations_by_key.get(k)
            db_id = calibre_to_db_id.get(b['calibre_id'])
            if not cits or not db_id:
                continue
            for c in cits:
                if not c['note_uri']:
                    continue
                sub_rows.append({
                    'libro_id': db_id,
                    'note_uri': c['note_uri'],
                    'page': c['page'],
                    'position': c['position'],
                    'quote_text': c['quote_text'],
                    'user_note': c['user_note'],
                })

        if sub_rows:
            resp = client.post(
                f'{SUPABASE_URL}/rest/v1/libros_subrayados?on_conflict=note_uri',
                headers=headers,
                json=sub_rows,
            )
            if resp.status_code not in (200, 201):
                print(f'[WARN] Error subiendo subrayados: HTTP {resp.status_code} -> {resp.text[:300]}')
            else:
                print(f'Subrayados migrados a Supabase: {len(sub_rows)}')


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--covers-only', action='store_true')
    args = parser.parse_args()

    books = read_calibre_books()
    print(f'Leídos {len(books)} libros desde Calibre.')
    cover_map = optimize_covers(books)

    if args.covers_only:
        return

    readera_info = read_readera_citations()
    upload_to_supabase(books, cover_map, readera_info)


if __name__ == '__main__':
    main()
