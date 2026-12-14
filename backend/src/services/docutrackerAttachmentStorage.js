const { createHash, randomUUID } = require('crypto');
const { constants, promises: fs } = require('fs');
const path = require('path');

const SUBDIRECTORY = 'docutracker-attachments';
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const FILE_NAME = /^dt_[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(?:pdf|jpe?g|png)$/i;
const EXTENSIONS = new Set(['.pdf', '.jpg', '.jpeg', '.png']);

function managedAttachmentPath(value) {
  if (typeof value !== 'string') return null;
  const [directory, name, extra] = value.split('/');
  return directory === SUBDIRECTORY && extra === undefined && FILE_NAME.test(name || '')
    ? value
    : null;
}

function attachmentMimeType(bytes, name) {
  const extension = path.extname(name).toLowerCase();
  if (extension === '.pdf' && bytes.subarray(0, 5).toString('ascii') === '%PDF-') {
    return 'application/pdf';
  }
  if (extension === '.png' && bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) {
    return 'image/png';
  }
  if ((extension === '.jpg' || extension === '.jpeg') &&
      bytes.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))) {
    return 'image/jpeg';
  }
  return null;
}

const checksumOf = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function managedDirectory(uploadDir, create = false) {
  if (create) await fs.mkdir(uploadDir, { recursive: true });
  const root = await fs.realpath(uploadDir);
  const directory = path.join(root, SUBDIRECTORY);
  if (create) await fs.mkdir(directory, { recursive: true });
  if (!(await fs.lstat(directory)).isDirectory()) return null;
  const realDirectory = await fs.realpath(directory);
  return path.relative(root, realDirectory) === SUBDIRECTORY ? realDirectory : null;
}

async function storeUploadedAttachment(uploadDir, { originalname, buffer }) {
  const extension = path.extname(originalname).toLowerCase();
  const mimeType = attachmentMimeType(buffer, originalname);
  if (!mimeType || buffer.length > MAX_ATTACHMENT_BYTES) {
    throw Object.assign(new Error('Upload a valid PDF, JPG, JPEG, or PNG file (max 10 MB).'), {
      code: 'VALIDATION',
    });
  }
  const directory = await managedDirectory(uploadDir, true);
  if (!directory) throw new Error('DocuTracker attachment storage is unavailable.');
  const filename = `dt_${randomUUID()}${extension}`;
  const filePath = path.join(directory, filename);
  const handle = await fs.open(filePath, 'wx', 0o600);
  try {
    await handle.writeFile(buffer);
  } catch (error) {
    await handle.close();
    await removeManagedAttachment(uploadDir, `${SUBDIRECTORY}/${filename}`);
    throw error;
  }
  await handle.close();
  return {
    path: filePath,
    relPath: `${SUBDIRECTORY}/${filename}`,
    originalname,
    mimetype: mimeType,
    size: buffer.length,
    checksum: checksumOf(buffer),
  };
}

async function locateManagedAttachment(uploadDir, relativePath) {
  if (!managedAttachmentPath(relativePath)) return null;
  try {
    const directory = await managedDirectory(uploadDir);
    if (!directory) return null;
    const candidate = path.join(directory, path.posix.basename(relativePath));
    const stat = await fs.lstat(candidate);
    if (!stat.isFile() || stat.nlink !== 1) return null;
    const realPath = await fs.realpath(candidate);
    if (path.relative(candidate, realPath) !== '') return null;
    return { candidate, stat };
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) return null;
    throw error;
  }
}

async function readManagedAttachment(uploadDir, relativePath, { size, checksum } = {}) {
  const file = await locateManagedAttachment(uploadDir, relativePath);
  if (!file || file.stat.size > MAX_ATTACHMENT_BYTES) return null;
  let handle;
  try {
    handle = await fs.open(file.candidate, constants.O_RDONLY | (constants.O_NOFOLLOW || 0));
    const opened = await handle.stat();
    if (!opened.isFile() || opened.nlink !== 1 || opened.dev !== file.stat.dev ||
        opened.ino !== file.stat.ino || opened.size !== file.stat.size) return null;
    const bytes = await handle.readFile();
    if (bytes.length !== opened.size || (size != null && bytes.length !== Number(size))) {
      return null;
    }
    const mimeType = attachmentMimeType(bytes, relativePath);
    if (!mimeType || (checksum && checksumOf(bytes) !== checksum.toLowerCase())) return null;
    return { bytes, mimeType };
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) return null;
    throw error;
  } finally {
    if (handle) await handle.close();
  }
}

// OIC records store the server's upload path, which can be absolute or relative
// to the service directory. Both resolve through the same managed file checks.
async function readStoredMemorandum(uploadDir, storedPath, checksum) {
  if (typeof storedPath !== 'string' || path.normalize(storedPath) !== storedPath) return null;
  const directory = await managedDirectory(uploadDir).catch((error) => {
    if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) return null;
    throw error;
  });
  if (!directory) return null;
  const absolutePath = path.resolve(storedPath);
  const relativePath = [path.resolve(uploadDir), path.dirname(directory)]
    .map((root) => path.relative(root, absolutePath).split(path.sep).join('/'))
    .find(managedAttachmentPath);
  return readManagedAttachment(uploadDir, relativePath, { checksum });
}

async function removeManagedAttachment(uploadDir, relativePath, expected = null) {
  const file = await locateManagedAttachment(uploadDir, relativePath);
  if (!file) return false;
  if (expected && !(await readManagedAttachment(uploadDir, relativePath, expected))) return false;
  const current = await locateManagedAttachment(uploadDir, relativePath);
  if (!current || current.candidate !== file.candidate || current.stat.dev !== file.stat.dev ||
      current.stat.ino !== file.stat.ino || current.stat.mtimeMs !== file.stat.mtimeMs) return false;
  await fs.unlink(current.candidate);
  return true;
}

async function loadCurrentAttachment(client, document) {
  if (!managedAttachmentPath(document.file_path) || !document.file_name) return null;
  const result = await client.query(
    `SELECT id, file_path, file_name, file_size, mime_type, checksum, uploaded_by, file_kind
     FROM docutracker_document_files
     WHERE document_id = $1::uuid AND file_path = $2 AND file_name = $3 AND is_current`,
    [document.id, document.file_path, document.file_name]
  );
  if (result.rows.length !== 1) return null;
  const file = result.rows[0];
  // A legacy draft or backfill could create a path-only record. Require the
  // metadata captured by the upload routes before trusting the association.
  if (!(Number(file.file_size) > 0) || (!file.mime_type && !file.checksum)) return null;
  if (document.registration_mode === 'external') {
    if (file.uploaded_by !== document.created_by ||
        !['registration_reference', 'attachment'].includes(file.file_kind)) return null;
  } else if (file.file_kind !== 'attachment') {
    return null;
  }
  return file;
}

async function hasOtherFileReferences(client, relativePath, { documentId = null, fileId = null } = {}) {
  // Compare managed basenames across relative, absolute, Windows and POSIX
  // records. Old OIC designation and extraction records share this directory.
  const basename = path.posix.basename(relativePath).toLowerCase();
  const result = await client.query(
    `SELECT EXISTS (
       SELECT 1 FROM docutracker_documents
       WHERE ($2::uuid IS NULL OR id <> $2::uuid)
         AND lower(regexp_replace(replace(file_path, chr(92), '/'), '^.*/', '')) = $1
       UNION ALL
       SELECT 1 FROM docutracker_document_files
       WHERE ($3::uuid IS NULL OR id <> $3::uuid)
         AND lower(regexp_replace(replace(file_path, chr(92), '/'), '^.*/', '')) = $1
       UNION ALL
       SELECT 1 FROM docutracker_oic_designations
       WHERE lower(regexp_replace(replace(memo_file_path, chr(92), '/'), '^.*/', '')) = $1
       UNION ALL
       SELECT 1 FROM docutracker_oic_memo_extractions
       WHERE lower(regexp_replace(replace(file_path, chr(92), '/'), '^.*/', '')) = $1
     ) AS referenced`,
    [basename, documentId, fileId]
  );
  return result.rows[0]?.referenced !== false;
}

async function cleanupUnreferencedAttachment(pool, uploadDir, relativePath, expected) {
  if (!managedAttachmentPath(relativePath)) return false;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Hold reference writers out between the final check and unlink. Cleanup
    // is optional, so preserve the file when any of these tables is busy.
    await client.query(`LOCK TABLE docutracker_documents, docutracker_document_files,
      docutracker_oic_designations, docutracker_oic_memo_extractions IN SHARE MODE NOWAIT`);
    const removed = !(await hasOtherFileReferences(client, relativePath)) &&
      await removeManagedAttachment(uploadDir, relativePath, expected);
    await client.query('COMMIT');
    return removed;
  } catch (error) {
    await client.query('ROLLBACK');
    if (error.code === '55P03') return false;
    throw error;
  } finally {
    client.release();
  }
}

module.exports = {
  EXTENSIONS,
  MAX_ATTACHMENT_BYTES,
  managedAttachmentPath,
  storeUploadedAttachment,
  readManagedAttachment,
  readStoredMemorandum,
  removeManagedAttachment,
  loadCurrentAttachment,
  hasOtherFileReferences,
  cleanupUnreferencedAttachment,
};
