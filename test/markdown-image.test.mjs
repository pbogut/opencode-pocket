import { test } from "bun:test"
import assert from "node:assert/strict"
import { mkdir, mkdtemp, rm, symlink, truncate, writeFile } from "node:fs/promises"
import { tmpdir, userInfo } from "node:os"
import { join } from "node:path"
import { readMarkdownImage } from "../src/markdown-image.mjs"
import { MAX_IMAGE_BYTES } from "../src/message-input.mjs"
import { conversationMessages } from "../src/opencode-message.mjs"
import { renderMarkdown } from "../public/markdown.js"

const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64")

test("reply previews are limited to named raster images in the local session and OpenCode temp directories", async () => {
  const root = await mkdtemp(join(tmpdir(), "pocket-images-"))
  const directory = join(root, "project")
  const temp = join("/tmp", userInfo().username, "opencode")
  await mkdir(temp, { recursive: true })
  const preview = await mkdtemp(join(temp, "pocket-preview-"))
  try {
    await mkdir(directory)
    await writeFile(join(directory, "a b.png"), png)
    await writeFile(join(preview, "sidebar.png"), png)
    await writeFile(join(root, "private.png"), png)
    await symlink(join(root, "private.png"), join(directory, "linked.png"))
    await symlink(root, join(directory, "linked-dir"))
    await writeFile(join(directory, "fake.png"), "<svg onload='alert(1)'/>")
    await writeFile(join(directory, "large.png"), png)
    await truncate(join(directory, "large.png"), MAX_IMAGE_BYTES + 1)

    const bridge = { sessions: new Map([["s", { directory }]]) }
    const instance = { url: "http://127.0.0.1:4096", bridge }
    const messages = (text) => conversationMessages([{ id: "m", type: "assistant", content: [{ type: "text", text }] }])
    function imageKey(rows) {
      const html = renderMarkdown(rows[0].parts[0], "/images")
      return html.match(/<img src="([^"]+)"/)[1].split("/").pop()
    }
    const read = (path) => {
      const rows = messages(`![preview](${path})`)
      return readMarkdownImage(instance, "s", "m:0", imageKey(rows), rows)
    }
    for (const path of ["a%20b.png", `${preview}/sidebar.png`]) {
      assert.deepEqual(await read(path), { mime: "image/png", bytes: png })
    }
    for (const path of [`${root}/private.png`, "linked.png", "linked-dir/private.png", "fake.png", "large.png"]) {
      assert.equal(await read(path), undefined, path)
    }
    const rows = messages("![ok](a%20b.png)")
    const key = imageKey(rows)
    assert.equal(await readMarkdownImage(instance, "s", "m:0", "unknown", rows), undefined)
    assert.equal(await readMarkdownImage(instance, "other", "m:0", key, rows), undefined)
    assert.equal(await readMarkdownImage(instance, "s", "m:1", key, rows), undefined)
    assert.equal(await readMarkdownImage({ ...instance, url: "https://remote.example" }, "s", "m:0", key, rows), undefined)
    assert.equal(await readMarkdownImage(instance, "s", "m:0", key, messages("`![code](a%20b.png)`")), undefined)
    rows[0].info.role = "user"
    assert.equal(await readMarkdownImage(instance, "s", "m:0", key, rows), undefined)
    bridge.getMessage = async (sid, id) => {
      assert.deepEqual([sid, id], ["s", "m"])
      return messages("![ok](a%20b.png)")[0]
    }
    assert.deepEqual(await readMarkdownImage(instance, "s", "m:0", key), { mime: "image/png", bytes: png })
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(preview, { recursive: true, force: true })
  }
})
