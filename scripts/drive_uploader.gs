/**
 * Google Apps Script — Subida automática de EPUBs a Google Drive para "Mi Biblioteca"
 *
 * Cómo activarlo (1 minuto, 1 sola vez):
 * 1. Entra en https://script.google.com -> Nuevo proyecto -> ponle de nombre "MiBiblioteca Drive Uploader".
 * 2. Borra el código de ejemplo y pega TODO este archivo.
 * 3. Cambia UPLOAD_SECRET por una palabra secreta tuya (cualquiera, ej. "miquel-libros-2026").
 * 4. Arriba derecha: Implementar -> Nueva implementación -> Tipo: "Aplicación web"
 *    - Ejecutar como: "Yo" (tu cuenta de Google)
 *    - Quién tiene acceso: "Cualquier persona" (la clave UPLOAD_SECRET protege la subida)
 * 5. Copia la URL de la aplicación web (termina en /exec) y pégala en Mi Biblioteca (o en config.js).
 */

const ROOT_FOLDER_NAME = 'Biblioteca_Ebooks';
const UPLOAD_SECRET = 'CAMBIA_ESTA_CLAVE_SECRETA';

function getOrCreateFolder_(parent, name) {
  const clean = String(name || 'Varios').replace(/[<>:"/\\|?*]+/g, ' ').trim() || 'Varios';
  const it = parent.getFoldersByName(clean);
  if (it.hasNext()) return it.next();
  return parent.createFolder(clean);
}

function doPost(e) {
  try {
    const body = JSON.parse(e.postData.contents || '{}');
    if (UPLOAD_SECRET !== 'CAMBIA_ESTA_CLAVE_SECRETA' && body.secret !== UPLOAD_SECRET) {
      return ContentService.createTextOutput(
        JSON.stringify({ ok: false, error: 'Clave secreta incorrecta' })
      ).setMimeType(ContentService.MimeType.JSON);
    }

    const fileName = String(body.fileName || 'libro.epub').replace(/[<>:"/\\|?*]+/g, ' ').trim();
    const author = String(body.author || 'Varios').split(',')[0].trim();
    const mimeType = body.mimeType || 'application/epub+zip';
    const base64 = body.base64 || '';
    if (!base64) {
      throw new Error('No se recibió el contenido del archivo.');
    }

    const root = getOrCreateFolder_(DriveApp.getRootFolder(), ROOT_FOLDER_NAME);
    const authorFolder = getOrCreateFolder_(root, author);

    // Si ya existe un archivo con el mismo nombre en esa carpeta, lo devolvemos sin duplicar
    const existing = authorFolder.getFilesByName(fileName);
    let file;
    if (existing.hasNext()) {
      file = existing.next();
    } else {
      const bytes = Utilities.base64Decode(base64);
      const blob = Utilities.newBlob(bytes, mimeType, fileName);
      file = authorFolder.createFile(blob);
    }

    const fileId = file.getId();
    const viewUrl = 'https://drive.google.com/file/d/' + fileId + '/view';

    return ContentService.createTextOutput(
      JSON.stringify({
        ok: true,
        id: fileId,
        name: file.getName(),
        url: viewUrl,
        folder: ROOT_FOLDER_NAME + '/' + authorFolder.getName(),
      })
    ).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(
      JSON.stringify({ ok: false, error: String(err) })
    ).setMimeType(ContentService.MimeType.JSON);
  }
}
