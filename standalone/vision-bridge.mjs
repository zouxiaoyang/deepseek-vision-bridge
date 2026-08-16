#!/usr/bin/env node
/**
 * Vision Bridge — standalone script.
 *
 * Reads a local image, sends it to an OpenAI-compatible vision API, and
 * prints the recognized text. No DSH required — works with any
 * OpenAI-compatible vision endpoint.
 *
 * Usage:
 *   VISION_API_KEY=sk-xxx node vision-bridge.mjs <image-path> [question]
 *
 * Environment:
 *   VISION_BASE_URL  OpenAI-compatible base URL (default: https://opencode.ai/zen/go/v1)
 *   VISION_API_KEY   API key (required)
 *   VISION_MODEL     vision model id (default: kimi-k2.6)
 *
 * Notes:
 *   - On macOS, images are preprocessed with `sips` (longest side -> 1200px,
 *     convert to JPEG q90). Large scans with EXIF otherwise cause empty
 *     responses, and PNGs can exceed byte limits. On other platforms the
 *     original bytes are sent as-is.
 *   - The vision model may occasionally return an empty response; retry or
 *     use a simpler question.
 */
import { readFile, writeFile, unlink } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { extname } from 'node:path'

const BASE = process.env.VISION_BASE_URL || 'https://opencode.ai/zen/go/v1'
const KEY = process.env.VISION_API_KEY
const MODEL = process.env.VISION_MODEL || 'kimi-k2.6'

function mediaTypeFor(path) {
  const ext = extname(path).toLowerCase()
  if (ext === '.png') return 'image/png'
  if (ext === '.webp') return 'image/webp'
  if (ext === '.gif') return 'image/gif'
  return 'image/jpeg'
}

function sipsAvailable() {
  try {
    execFileSync('/usr/bin/sips', ['--version'], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
}

async function preprocess(imagePath) {
  if (!sipsAvailable()) {
    return { data: await readFile(imagePath), mediaType: mediaTypeFor(imagePath) }
  }
  const ext = extname(imagePath).toLowerCase()
  const dir = process.env.TMPDIR || '/tmp'
  const id = `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
  const tmpIn = `${dir}/vb_in_${id}${ext}`
  const tmpOut = `${dir}/vb_out_${id}.jpg`
  await writeFile(tmpIn, await readFile(imagePath))
  try {
    execFileSync('/usr/bin/sips', ['-Z', '1200', '-s', 'format', 'jpeg', '-s', 'formatOptions', '90', tmpIn, '--out', tmpOut])
    return { data: await readFile(tmpOut), mediaType: 'image/jpeg' }
  } finally {
    try { await unlink(tmpIn) } catch { /* ignore */ }
    try { await unlink(tmpOut) } catch { /* ignore */ }
  }
}

async function main() {
  const imagePath = process.argv[2]
  const question = process.argv[3] || '请列出图片中的全部文字内容，逐字逐行，不要省略、不要总结。'
  if (!imagePath) {
    console.error('用法: VISION_API_KEY=xxx node vision-bridge.mjs <图片路径> [问题]')
    process.exit(1)
  }
  if (!KEY) {
    console.error('错误: 缺少环境变量 VISION_API_KEY')
    process.exit(1)
  }

  const { data, mediaType } = await preprocess(imagePath)
  const dataUri = `data:${mediaType};base64,${data.toString('base64')}`

  const res = await fetch(`${BASE}/chat/completions`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${KEY}`,
    },
    body: JSON.stringify({
      model: MODEL,
      max_tokens: 2048,
      messages: [{
        role: 'user',
        content: [
          { type: 'text', text: question },
          { type: 'image_url', image_url: { url: dataUri } },
        ],
      }],
    }),
  })
  if (!res.ok) {
    const body = await res.text()
    console.error(`请求失败 ${res.status}: ${body.slice(0, 500)}`)
    process.exit(1)
  }
  const json = await res.json()
  const text = json.choices?.[0]?.message?.content?.trim()
  if (!text) {
    console.error('（视觉模型返回空内容，可重试或换更简单的问题）')
    process.exit(1)
  }
  console.log(text)
}

main().catch((e) => {
  console.error(`失败: ${e instanceof Error ? e.message : String(e)}`)
  process.exit(1)
})
