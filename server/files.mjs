import { randomUUID } from 'node:crypto'
import { lstat, mkdir, open, rename, unlink } from 'node:fs/promises'
import { dirname, isAbsolute, join, parse, resolve, sep } from 'node:path'

// Check each component before descending. In particular, do not resolve a
// Windows junction or a UNC/device path first, since that can contact a share.
export async function checkLocalPath(path, { allowMissing = false } = {}) {
  if (!isAbsolute(path) || /^[\\/]{2}/.test(path) ||
      (process.platform === 'win32' && (!/^[a-z]:[\\/]/i.test(path) || path.slice(2).includes(':')))) {
    throw Error('Choose a local file.')
  }
  const full = resolve(path)
  let current = parse(full).root
  for (const part of full.slice(current.length).split(sep)) {
    if (!part) continue
    current = join(current, part)
    try {
      const info = await lstat(current)
      if (info.isSymbolicLink()) throw Error('Linked paths are unavailable.')
    } catch (error) {
      if (allowMissing && error.code === 'ENOENT') return
      throw error
    }
  }
}

// Read from the checked handle, bounded even if a file grows during the read.
export async function readLimited(path, maxBytes) {
  await checkLocalPath(path)
  const file = await open(path, 'r')
  try {
    const info = await file.stat()
    if (!info.isFile()) throw Error('Expected a regular file.')
    const { size } = info
    if (size > maxBytes) throw Object.assign(Error('File too large.'), { code: 'EFBIG' })
    const buffer = Buffer.alloc(size)
    let offset = 0
    while (offset < size) {
      const { bytesRead } = await file.read(buffer, offset, size - offset)
      if (!bytesRead) throw Error('Incomplete file.')
      offset += bytesRead
    }
    return buffer
  } finally {
    await file.close()
  }
}

// A fresh file prevents writes through an existing hard link. Only replace
// the destination once the complete contents have been successfully closed.
export async function writeLocal(path, data) {
  await checkLocalPath(path, { allowMissing: true })
  const directory = dirname(path)
  await mkdir(directory, { recursive: true })
  const temp = join(directory, randomUUID() + '.tmp')
  const file = await open(temp, 'wx', 0o600)
  try {
    try {
      await file.writeFile(data)
    } finally {
      await file.close()
    }
    await rename(temp, path)
  } catch (error) {
    await unlink(temp).catch(() => {})
    throw error
  }
}
