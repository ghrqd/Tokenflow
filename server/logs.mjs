import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { checkLocalPath } from './files.mjs'

// Check each fixed component before listing a CLI root. Walk real directories
// explicitly so even a link in the middle of a Gemini */chats path is skipped.
export async function* logFiles(root, pattern, onError, { chatsOnly = false, includeHidden = false } = {}) {
  try {
    await checkLocalPath(root)
  } catch (error) {
    if (error.code !== 'ENOENT') onError()
    return
  }
  const pending = [{ dir: root, depth: 0 }]
  while (pending.length) {
    const { dir, depth } = pending.pop()
    let entries
    try {
      if (depth && !(await lstat(dir)).isDirectory()) throw Error()
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      onError()
      continue
    }
    for (const entry of entries) {
      if (!includeHidden && entry.name.startsWith('.')) continue
      if (chatsOnly && depth === 1 && entry.name !== 'chats') continue
      if (entry.isSymbolicLink()) continue
      const path = join(dir, entry.name)
      if (entry.isDirectory()) pending.push({ dir: path, depth: depth + 1 })
      else if (entry.isFile() && (!chatsOnly || depth >= 2) && pattern.test(entry.name)) yield path
    }
  }
}

const maxLine = 16 * 1024 * 1024

// A single image or tool result can span many chunks, even after decompression.
// Discard oversized lines up to the next newline and keep parsing the file.
export async function* logLines(source, onOversize, relevant) {
  const pieces = []
  let size = 0
  let skip = false
  for await (const chunk of source) {
    let start = 0
    while (start < chunk.length) {
      const end = chunk.indexOf(10, start)
      const part = chunk.subarray(start, end === -1 ? chunk.length : end)
      if (end === -1 && !skip && !size && relevant && part.length >= 256 && !relevant(part)) skip = true
      if (!skip && size + part.length > maxLine) {
        pieces.length = 0
        skip = true
        onOversize()
      }
      if (end === -1) {
        if (!skip) {
          pieces.push(part)
          size += part.length
        }
        break
      }
      if (!skip) {
        const line = size ? Buffer.concat([...pieces, part]) : part
        if (!relevant || relevant(line)) yield line
      }
      skip = false
      size = 0
      pieces.length = 0
      start = end + 1
    }
  }
  if (!skip && size) {
    const line = Buffer.concat(pieces)
    if (!relevant || relevant(line)) yield line
  }
}
