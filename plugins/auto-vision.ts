// DSH plugin: auto-vision
// Automatic image recognition for chat: when the user pastes/uploads an
// image in chat, the main model (text-only) cannot see it. This plugin
// listens on the llm/stream waterfall and rewrites image blocks into
// recognized text BEFORE the request reaches the main model.
//
// The persisted message keeps the original image block, so the GUI chat
// history still displays the image normally; only the request sent to the
// main model is rewritten, so the model "sees" a text description.
//
// Notes:
// - CJS style; DSH-internal packages are required lazily inside apply().
// - Only the MAIN route is rewritten; vision-model calls are left alone
//   (no recursion).
// - Images are preprocessed with macOS `sips` (longest side -> 1200px,
//   JPEG q90), otherwise vision models return empty responses.
// - kimi occasionally returns empty; built-in retry (2 attempts, second
//   with a simpler prompt).
//
// Register via cordis.patch.yml (see examples/), then restart DSH.
const { writeFileSync, unlinkSync, readFileSync } = require('node:fs')
const { execFileSync } = require('node:child_process')

module.exports.name = 'auto-vision'
module.exports.inject = ['llm', 'attachments']

// Main-model route: only requests to this route get image rewriting.
// ← 按你的主模型路由修改
const MAIN = { provider: 'opencode-go', model: 'deepseek-v4-flash' }
// ← 按你的视觉模型修改
const VISION = { provider: 'opencode-go', model: 'kimi-k2.6' }

module.exports.apply = function apply(ctx) {
  // Recognition cache: the same image (content-addressed ref) is only
  // recognized once, shared across sessions
  const cache = new Map()

  // Preprocess: resize longest side to 1200 + convert to JPEG q90
  // (strips EXIF / huge dimensions), otherwise vision models return
  // empty responses on large scans and PNGs can exceed byte limits.
  function preprocess(data, mediaType) {
    const ext = mediaType === 'image/png' ? '.png' : mediaType === 'image/webp' ? '.webp' : '.jpg'
    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    const tmpIn = `/tmp/av_in_${id}${ext}`
    const tmpOut = `/tmp/av_out_${id}.jpg`
    writeFileSync(tmpIn, Buffer.from(data))
    try {
      execFileSync('/usr/bin/sips', ['-Z', '1200', '-s', 'format', 'jpeg', '-s', 'formatOptions', '90', tmpIn, '--out', tmpOut])
      return { data: readFileSync(tmpOut), mediaType: 'image/jpeg' }
    } finally {
      try { unlinkSync(tmpIn) } catch { /* ignore */ }
      try { unlinkSync(tmpOut) } catch { /* ignore */ }
    }
  }

  async function recognizeImage(ref, signal) {
    if (cache.has(ref.attachmentId)) return cache.get(ref.attachmentId)
    const pending = (async () => {
      const stored = await ctx.attachments.readImage(ref, signal)
      // Preprocess, then re-register the attachment (smaller image),
      // and call the vision model with the new ref
      const { data, mediaType } = preprocess(stored.data, ref.mediaType)
      const visionRef = await ctx.attachments.saveImage({
        data,
        mediaType,
        name: `auto_vision_${ref.attachmentId.slice(0, 8)}.jpg`,
      })
      // Vision models occasionally return empty: retry up to 2 times,
      // second attempt uses a simpler prompt
      const prompts = [
        '请描述这张图片的内容：如果是文字/截图请逐字列出全部文字；如果是照片请描述主体内容。简明扼要。',
        '这张图片里有什么？请直接回答。',
      ]
      let text = ''
      for (let attempt = 0; attempt < 2; attempt++) {
        const chunks = []
        for await (const chunk of ctx.llm.stream({
          provider: VISION.provider,
          model: VISION.model,
          signal,
          messages: [{
            role: 'user',
            content: [
              { type: 'text', text: prompts[attempt] },
              { type: 'image', attachment: visionRef },
            ],
          }],
        })) {
          if (chunk.type === 'text-delta') chunks.push(chunk.text)
        }
        text = chunks.join('').trim()
        if (text) break
      }
      console.log(`[auto-vision] ref=${ref.attachmentId.slice(0, 12)} 识别长度=${text.length}${text ? '' : '（空，已重试）'}`)
      return text || '（识别无结果）'
    })()
    cache.set(ref.attachmentId, pending)
    try {
      return await pending
    } catch (e) {
      cache.delete(ref.attachmentId)
      return `（图片识别失败：${e instanceof Error ? e.message : String(e)}）`
    }
  }

  // Rewrite before the model request: only for the main-model route;
  // recognition itself goes to the vision model (no rewrite, no recursion)
  ctx.on('llm/stream', (options, next) => {
    if (options.provider !== MAIN.provider || options.model !== MAIN.model) return next()
    let hasImage = false
    for (const m of options.messages) {
      if (m.content?.some(b => b.type === 'image')) { hasImage = true; break }
    }
    if (!hasImage) return next()
    // The request options are deepFrozen (messages cannot be mutated in
    // place), and preparedCall only compares config fields:
    // build "rewritten" new options and re-enter ctx.llm.stream — the
    // rewritten request has no image blocks, so the inner waterfall just
    // calls next() and goes through the normal adapter path, no recursion.
    return (async function* () {
      const rewritten = []
      for (const m of options.messages) {
        if (!m.content?.some(b => b.type === 'image')) { rewritten.push(m); continue }
        const texts = []
        for (const block of m.content) {
          if (block.type === 'image') {
            texts.push(await recognizeImage(block.attachment, options.signal))
          }
        }
        rewritten.push({
          ...m,
          content: [
            ...m.content.filter(b => b.type !== 'image'),
            { type: 'text', text: `[用户发送的图片内容识别结果]\n${texts.join('\n---\n')}` },
          ],
        })
      }
      const nextOptions = { ...options, messages: rewritten }
      yield* ctx.llm.stream(nextOptions)
    })()
  })
}
