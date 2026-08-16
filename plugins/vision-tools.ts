// DSH plugin: vision-tools
// Registers the `read_image_with_kimi` tool: reads a local image with a
// vision-capable model (kimi-k2.6) and returns its text content.
//
// Use this whenever the main model (text-only, e.g. deepseek-v4-flash)
// needs to "see" an image.
//
// Implementation notes:
// - CJS style; DSH-internal packages are required lazily inside apply()
//   to avoid circular-require issues at load time.
// - Images are preprocessed with macOS `sips` (longest side -> 1200px,
//   convert to JPEG q90). Large scans with EXIF make vision models return
//   empty responses, and PNGs can exceed byte limits.
// - The request goes through DSH's `llm` service, reusing the existing
//   auth/routing pipeline. Point VISION at your own vision endpoint.
//
// Register via cordis.patch.yml (see examples/), then restart DSH.
const { readFile, writeFile, unlink } = require('node:fs/promises')
const { execFileSync } = require('node:child_process')
const { extname, basename } = require('node:path')

module.exports.name = 'vision-tools'
module.exports.inject = ['tools', 'llm', 'attachments']

// ← 按你的视觉模型端点修改（provider/model 来自 DSH 配置的模型路由）
const VISION = { provider: 'opencode-go', model: 'kimi-k2.6' }

module.exports.apply = function apply(ctx) {
  const { defineTool } = require('@deepseek-ai/dsh-tools')

  // Preprocess: resize longest side to 1200 + convert to JPEG q90
  // (strips EXIF / huge dimensions), otherwise vision models return
  // empty responses on large scans and PNGs can exceed byte limits.
  async function preprocess(data, mediaType) {
    const ext = mediaType === 'image/png' ? '.png' : mediaType === 'image/webp' ? '.webp' : '.jpg'
    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    const tmpIn = `/tmp/av_in_${id}${ext}`
    const tmpOut = `/tmp/av_out_${id}.jpg`
    await writeFile(tmpIn, Buffer.from(data))
    try {
      execFileSync('/usr/bin/sips', ['-Z', '1200', '-s', 'format', 'jpeg', '-s', 'formatOptions', '90', tmpIn, '--out', tmpOut])
      return { data: await readFile(tmpOut), mediaType: 'image/jpeg' }
    } finally {
      try { await unlink(tmpIn) } catch { /* ignore */ }
      try { await unlink(tmpOut) } catch { /* ignore */ }
    }
  }

  ctx.tools.register(defineTool({
    name: 'read_image_with_kimi',
    description: '用视觉模型读取本地图片并返回内容（主模型是纯文本模型，需要看图时用本工具）。可指定问题引导识别（如"抄写MRZ两行逐字符"）。图片路径须为绝对路径。',
    parameters: {
      imagePath: { type: 'string', required: true, description: '图片绝对路径（png/jpg/jpeg/webp/gif）' },
      question: { type: 'string', description: '识别问题（默认: 列出图片中的全部文字，逐字逐行不省略）' },
    },
    output: {
      schema: { type: 'string' },
      render: (_args, value) => [{ type: 'text', text: value }],
    },
    async execute(args) {
      try {
        const raw = await readFile(args.imagePath)
        const ext = extname(args.imagePath).toLowerCase()
        const mediaType = ext === '.png' ? 'image/png'
          : ext === '.webp' ? 'image/webp'
          : ext === '.gif' ? 'image/gif'
          : 'image/jpeg'
        // Preprocess, then register with the attachments service
        // (validation + persistence, returns a content-addressed reference)
        const { data, mediaType: outType } = await preprocess(raw, mediaType)
        const ref = await ctx.attachments.saveImage({ data, mediaType: outType, name: basename(args.imagePath) })
        const question = args.question || '请列出图片中的全部文字内容，逐字逐行，不要省略、不要总结。'
        // Go through DSH's llm service (same auth/routing pipeline as subagents)
        const chunks = []
        for await (const chunk of ctx.llm.stream({
          provider: VISION.provider,
          model: VISION.model,
          messages: [{
            role: 'user',
            content: [
              { type: 'text', text: question },
              { type: 'image', attachment: ref },
            ],
          }],
        })) {
          if (chunk.type === 'text-delta') chunks.push(chunk.text)
        }
        const text = chunks.join('').trim()
        return text || '（视觉模型返回空内容，可尝试换图或换问题重试）'
      } catch (e) {
        return `读图失败：${e instanceof Error ? e.message : String(e)}`
      }
    },
  }))
}
