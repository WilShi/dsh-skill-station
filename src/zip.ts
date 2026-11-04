/**
 * ZIP upload decoding: turns one uploaded archive into the shared UploadFile
 * list so every install safeguard in importer.ts (prefix strip, frontmatter
 * validation, containment, size caps) applies unchanged. Entry names are
 * normalized (Windows-made archives use backslashes) and validated with the
 * same relative-path rules as the JSON upload route; macOS archive cruft is
 * dropped here.
 */

import unzipper from 'unzipper'
import type { UploadFile } from './importer.js'
import { assertSafeRelative } from './roots.js'

/** Bounded entry count so a hostile archive cannot exhaust memory by entry spam. */
const MAX_ENTRIES = 10_000
/** Decompressed total cap, mirroring the importer's install bound. */
const MAX_UNCOMPRESSED_BYTES = 256 * 1024 * 1024
/** One entry may never consume more memory than the importer's file bound. */
const MAX_FILE_BYTES = 64 * 1024 * 1024

/** Optional stricter limits used for remote market archives. */
export interface ZipLimits {
  readonly maxEntries?: number
  readonly maxFileBytes?: number
  readonly maxTotalBytes?: number
}

/**
 * Decode one zip archive into upload files.
 * @param data - the complete archive bytes (already bounded by the request body cap).
 * @param limits - optional stricter entry and decompressed-size limits.
 * @returns normalized upload files, directories stripped.
 * @throws when the archive is invalid, empty, over an entry/size cap, or carries unsafe paths.
 */
export async function zipToUploadFiles(data: Uint8Array, limits: ZipLimits = {}): Promise<UploadFile[]> {
  const maxEntries = boundedLimit(limits.maxEntries, MAX_ENTRIES)
  const maxFileBytes = boundedLimit(limits.maxFileBytes, MAX_FILE_BYTES)
  const maxTotalBytes = boundedLimit(limits.maxTotalBytes, MAX_UNCOMPRESSED_BYTES)
  let directory: unzipper.CentralDirectory
  try {
    directory = await unzipper.Open.buffer(Buffer.from(data))
  } catch {
    throw new Error('not a valid zip archive')
  }
  if (directory.files.length > maxEntries) {
    throw new Error(`the zip archive has too many entries (${String(directory.files.length)} > ${String(maxEntries)})`)
  }
  const entries = directory.files.filter(file => file.type === 'File')
  if (entries.length === 0) throw new Error('the zip archive contains no files')
  const files: UploadFile[] = []
  const paths = new Set<string>()
  let total = 0
  for (const entry of entries) {
    if (isSymbolicLink(entry)) throw new Error(`symbolic links are not allowed in skill archives: ${entry.path}`)
    const normalized = entry.path.replaceAll('\\', '/').normalize('NFC')
    const segments = normalized.split('/')
    if (segments[0] === '__MACOSX') continue
    if (segments[segments.length - 1] === '.DS_Store') continue
    const safePath = assertSafeRelative(normalized)
    const pathKey = safePath.toLowerCase()
    if (paths.has(pathKey)) throw new Error(`duplicate archive path: ${safePath}`)
    paths.add(pathKey)
    const declaredSize = entry.uncompressedSize
    if (Number.isFinite(declaredSize) && (declaredSize > maxFileBytes || total + declaredSize > maxTotalBytes)) {
      throw new Error('the zip archive exceeds the size cap after decompression')
    }
    const buffer = await readEntryBounded(entry, Math.min(maxFileBytes, maxTotalBytes - total))
    if (Number.isSafeInteger(entry.crc32) && (entry.crc32 >>> 0) !== crc32(buffer)) {
      throw new Error(`the zip archive has a CRC mismatch: ${safePath}`)
    }
    total += buffer.byteLength
    if (total > maxTotalBytes) throw new Error('the zip archive exceeds the size cap after decompression')
    files.push({ path: safePath, contentBase64: buffer.toString('base64') })
  }
  if (files.length === 0) throw new Error('the zip archive contains no usable files')
  return files
}

function boundedLimit(value: number | undefined, maximum: number): number {
  return Number.isSafeInteger(value) && (value ?? 0) > 0 ? Math.min(value ?? maximum, maximum) : maximum
}

const CRC32_TABLE = Array.from({ length: 256 }, (_, index) => {
  let value = index
  for (let bit = 0; bit < 8; bit += 1) value = (value & 1) === 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1
  return value >>> 0
})

function crc32(buffer: Buffer): number {
  let value = 0xffffffff
  for (const byte of buffer) value = (CRC32_TABLE[(value ^ byte) & 0xff] ?? 0) ^ (value >>> 8)
  return (value ^ 0xffffffff) >>> 0
}

function isSymbolicLink(entry: unzipper.File): boolean {
  const attributes = entry.externalFileAttributes
  if (!Number.isFinite(attributes)) return false
  const unixMode = (attributes >>> 16) & 0xffff
  return (unixMode & 0o170000) === 0o120000
}

async function readEntryBounded(entry: unzipper.File, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  const stream = entry.stream()
  try {
    for await (const raw of stream) {
      const chunk = archiveChunk(raw)
      size += chunk.byteLength
      if (size > maxBytes) {
        stream.destroy()
        throw new Error('the zip archive exceeds the size cap after decompression')
      }
      chunks.push(chunk)
    }
  } catch (error) {
    stream.destroy()
    throw error
  }
  return Buffer.concat(chunks, size)
}

function archiveChunk(value: unknown): Buffer {
  if (!(value instanceof Uint8Array)) throw new Error('the zip archive returned a non-binary entry chunk')
  return Buffer.from(value)
}
