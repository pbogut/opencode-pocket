import { constants } from "node:fs"
import { open, realpath } from "node:fs/promises"
import { userInfo } from "node:os"
import { isAbsolute, join, resolve, sep } from "node:path"
import { markdownImagePath } from "../public/markdown.js"
import { MAX_IMAGE_BYTES } from "./message-input.mjs"

const temporaryRoots = [join("/tmp", userInfo().username, "opencode")]
if (process.env.TMPDIR && isAbsolute(process.env.TMPDIR)) temporaryRoots.push(join(process.env.TMPDIR, "opencode"))

function imageType(bytes) {
  if (bytes.subarray(0, 8).toString("hex") === "89504e470d0a1a0a") return "image/png"
  if (bytes.subarray(0, 3).toString("hex") === "ffd8ff") return "image/jpeg"
  if (["GIF87a", "GIF89a"].includes(bytes.toString("latin1", 0, 6))) return "image/gif"
  if (bytes.toString("latin1", 0, 4) === "RIFF" && bytes.toString("latin1", 8, 12) === "WEBP") return "image/webp"
}

async function readImage(path, directory) {
  const roots = [...temporaryRoots]
  if (directory && isAbsolute(directory) && resolve(directory) !== sep) roots.push(resolve(directory))
  else if (!isAbsolute(path)) return
  const filename = resolve(directory || "", path)
  if (!roots.some((root) => filename.startsWith(root + sep))) return
  if (await realpath(filename) !== filename) return

  const file = await open(filename, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || !stat.size || stat.size > MAX_IMAGE_BYTES) return
    // Check the opened file too in case a parent directory was swapped for a symlink.
    if (process.platform === "linux" && await realpath(`/proc/self/fd/${file.fd}`) !== filename) return
    const bytes = Buffer.alloc(stat.size)
    if ((await file.read(bytes)).bytesRead !== stat.size) return
    const mime = imageType(bytes)
    if (mime) return { mime, bytes }
  } finally {
    await file.close()
  }
}

export async function readMarkdownImage(instance, sid, partId, key, messages) {
  if (!instance || !["127.0.0.1", "localhost", "[::1]"].includes(new URL(instance.url).hostname)) return
  const session = instance.bridge.sessions.get(sid)
  const match = /^([\w-]+):(\d+)$/.exec(partId)
  if (!session || !match) return
  const [, messageId, index] = match
  // Live text can precede the stored transcript. Opening the full image in
  // another tab can also suspend the original conversation's event stream.
  const message = messages?.find((row) => row.info.id === messageId)
    ?? await instance.bridge.getMessage(sid, messageId)
  const part = message?.parts[index]
  if (message?.info.role !== "assistant" || part?.id !== partId || part.type !== "text") return
  const path = markdownImagePath(part, key)
  if (path) return readImage(path, session.directory)
}
