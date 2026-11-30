#!/usr/bin/env node
// scripts/fetch-soljson.mjs
// ─────────────────────────────────────────────────────────────
// 下载合约验证所需的 solc 官方二进制到 public/solc/
//
// 为什么不在仓库里存这 80MB：
//   5 个 soljson 合计约 80MB，进 git 会让每次 clone 都付出这个代价，
//   而它们是可以从官方地址逐字节还原的公开产物（有 commit hash 可校验）。
//
// 为什么不用 npm 的 solc 包：
//   `solc@0.8.7` 这个包发布坏了——`require('solc@0.8.7').version()` 返回 0.7.5
//   （2026-11-30 实测）。用它编译会得到与链上不一致的字节码，
//   然后所有合约都显示「验证失败」，而真正的原因是工具本身。
//
// 用法：
//   node scripts/fetch-soljson.mjs          # 下载缺失的
//   node scripts/fetch-soljson.mjs --force  # 全部重下
//
// 产物：public/solc/soljson-v<version>+commit.<hash>.js（Vite 会原样拷进 dist/）

import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const OUT = path.resolve(__dirname, '../public/solc')
const BASE = 'https://binaries.soliditylang.org/bin'

// 版本 → soljson 文件名（commit hash 必须与实际产物一致，否则编译器版本会对不上）
const FILES = {
  '0.5.16': 'soljson-v0.5.16+commit.9c3226ce.js',
  '0.5.17': 'soljson-v0.5.17+commit.d19bba13.js',
  '0.8.0': 'soljson-v0.8.0+commit.c7dfd78e.js',
  '0.8.7': 'soljson-v0.8.7+commit.e28d00a7.js',
  '0.8.20': 'soljson-v0.8.20+commit.a1b79de6.js',
}

const force = process.argv.includes('--force')

async function download(version, file) {
  const target = path.join(OUT, file)
  if (!force && fs.existsSync(target) && fs.statSync(target).size > 1_000_000) {
    console.log(`⏭️  ${version.padEnd(7)} 已存在（${(fs.statSync(target).size / 1e6).toFixed(1)}MB），跳过`)
    return
  }
  const url = `${BASE}/${file}`
  process.stdout.write(`⬇️  ${version.padEnd(7)} ${url}\n`)
  const res = await fetch(url)
  if (!res.ok) throw new Error(`下载失败 HTTP ${res.status}：${url}`)
  const buf = Buffer.from(await res.arrayBuffer())
  if (buf.length < 1_000_000) throw new Error(`文件过小（${buf.length} 字节），可能不是有效产物`)
  fs.writeFileSync(target, buf)
  // 644：默认 umask 077 会生成 0600，nginx/www-data 读不到
  fs.chmodSync(target, 0o644)
  console.log(`   ✅ ${(buf.length / 1e6).toFixed(1)}MB`)
}

async function main() {
  fs.mkdirSync(OUT, { recursive: true })
  for (const [version, file] of Object.entries(FILES)) {
    await download(version, file)
  }
  console.log(`\n完成。产物目录：${OUT}`)
  console.log('提示：这些文件是公开的官方编译产物，已加入 .gitignore，不入库。')
}

main().catch(err => {
  console.error(`\n❌ ${err.message}`)
  process.exit(1)
})
