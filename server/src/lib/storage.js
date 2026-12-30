import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

/**
 * Local-disk storage adapter. IMPORTANT: on hosts with an ephemeral filesystem (most free tiers) these files are
 * lost on redeploy. Mount a persistent volume at MEDIA_DIR or replace this adapter with object storage
 * (e.g. Supabase Storage / S3). Only this module touches the disk, so swapping it is a one-file change.
 */
export const mediaDir = (env = process.env) => path.resolve(env.MEDIA_DIR || path.join(here, '../../media'));

export function ensureDirs(root = mediaDir()) {
  for (const d of ['tmp', 'videos', 'subtitles', 'images']) fs.mkdirSync(path.join(root, d), { recursive: true });
  return root;
}

export async function sha256File(file) {
  const hash = crypto.createHash('sha256');
  await pipeline(fs.createReadStream(file), hash);
  return hash.digest('hex');
}

export function readHead(file, bytes = 16) {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(bytes);
    const n = fs.readSync(fd, buf, 0, bytes, 0);
    return buf.subarray(0, n);
  } finally {
    fs.closeSync(fd);
  }
}

/** Detects a file type from its magic bytes (the client-supplied mime type is never trusted). */
export function sniff(head) {
  if (head.length >= 12 && head.subarray(4, 8).toString('latin1') === 'ftyp') return { kind: 'video', mime: 'video/mp4', ext: '.mp4' };
  if (head.length >= 4 && head.readUInt32BE(0) === 0x1a45dfa3) return { kind: 'video', mime: 'video/webm', ext: '.webm' };
  if (head.subarray(0, 6).toString('latin1') === 'WEBVTT') return { kind: 'subtitle', mime: 'text/vtt', ext: '.vtt' };
  if (head.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return { kind: 'image', mime: 'image/jpeg', ext: '.jpg' };
  if (head.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))) return { kind: 'image', mime: 'image/png', ext: '.png' };
  if (head.length >= 12 && head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WEBP') return { kind: 'image', mime: 'image/webp', ext: '.webp' };
  return null;
}

export const safeUnlink = (file) => fs.promises.unlink(file).catch(() => {});
