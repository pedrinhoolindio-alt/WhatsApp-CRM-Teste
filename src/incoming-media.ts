import contentDisposition from 'content-disposition';
import type { Response } from 'express';
import { Transform, type Readable, type Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import path from 'node:path';

export function sanitizeIncomingFilename(value: unknown, fallback: string): string {
  const raw = typeof value === 'string' && value.trim() ? value : fallback;
  const leaf = raw.replace(/\\/g, '/').split('/').pop() || fallback;
  const cleaned = leaf
    .replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '')
    .replace(/[<>:"|?*]/g, '_')
    .replace(/^\.+/, '')
    .trim();
  const truncated = Array.from(cleaned).slice(0, 120).join('');
  return truncated || fallback;
}

export function assertIncomingMediaLength(fileLength: unknown, maxBytes: number): void {
  const declaredLength = typeof fileLength === 'number' ? fileLength : Number(fileLength);
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    throw new Error(`Anexo excede o limite de ${Math.round(maxBytes / 1024 / 1024)} MB.`);
  }
}

export async function pipelineIncomingMedia(
  mediaStream: Readable,
  writeStream: Writable,
  maxBytes: number
): Promise<number> {
  let totalBytes = 0;
  const limiter = new Transform({
    transform(chunk: Buffer | string, encoding, callback) {
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, encoding);
      totalBytes += buffer.length;
      if (totalBytes > maxBytes) {
        callback(new Error(`Anexo excede o limite de ${Math.round(maxBytes / 1024 / 1024)} MB.`));
        return;
      }
      callback(null, buffer);
    }
  });
  await pipeline(mediaStream, limiter, writeStream);
  return totalBytes;
}

export function resolveMediaFilePath(mediaRoot: string, storageName: string): string | null {
  const root = path.resolve(mediaRoot);
  const filePath = path.resolve(root, storageName);
  const relative = path.relative(root, filePath);
  if (!relative || relative.startsWith('..' + path.sep) || relative === '..' || path.isAbsolute(relative)) return null;
  return filePath;
}

export function sendMediaFile(
  res: Response,
  filePath: string,
  media: { kind: string; originalName: string; mimetype: string },
  onError: (error: Error) => void
): void {
  const type = ['image', 'video', 'audio', 'sticker'].includes(media.kind) ? 'inline' : 'attachment';
  res.setHeader('Content-Type', media.mimetype);
  res.setHeader('Content-Disposition', contentDisposition(media.originalName, { type }));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  res.sendFile(filePath, {
    dotfiles: 'deny',
    cacheControl: false,
    etag: false
  }, error => {
    if (!error) return;
    onError(error);
    if (!res.headersSent && !res.destroyed) {
      const statusCode = Number((error as NodeJS.ErrnoException & { statusCode?: number }).statusCode);
      res.status(Number.isInteger(statusCode) && statusCode >= 400 && statusCode < 600 ? statusCode : 500)
        .json({ error: 'Não foi possível ler o anexo.' });
    } else if (!res.destroyed) {
      res.destroy(error);
    }
  });
}
