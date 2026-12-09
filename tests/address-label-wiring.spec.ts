import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

/**
 * 地址标签接线门禁（2026-12-09）
 *
 * 守的是一个**已经发生过两次**的形态：工具写好了，但没人接线。
 *
 * `src/utils/address-label.ts` + `components/AddressWithLabel.vue` 在 #96 就落地了，
 * 但只有 `TransactionDetail.vue` 用上；`AddressDetail.vue` 的转账记录里
 * 「发送者 / 接收者」一直是裸 `JvHashText`，而 v1 `addressInfo.html` 三页都显示 tag。
 * 路线图与对等清单当时都记着「地址标签 ✅」，**因为查的是 util 存不存在，
 * 不是视图有没有用它**——所以文档看着是对的，页面上就是没有。
 *
 * 这类断链用「跑一遍组件」测很贵（要 mock 整条 RPC 日志链路），
 * 但用「视图源码里这条 meta-row 用的是什么组件」测很便宜且足够——
 * 它断言的正是接线本身，不是行为。
 *
 * ⚠️ 与 #109 修掉的那个假覆盖不同：那条是把「源码被 readFileSync 读过」
 * 当成「组件有测试覆盖」。这里不冒充覆盖，只断言模板里用的是哪个组件。
 */

const ROOT = resolve(__dirname, '..')
const read = (p: string) => readFileSync(join(ROOT, p), 'utf8')

/** 抽出某个 `<div class="meta-row">…</div>` 区块（AddressDetail 的转账卡片结构） */
function metaRow(src: string, label: string): string {
  const rows = src.split('<div class="meta-row">').slice(1)
  const hit = rows.find((r) => r.slice(0, 80).includes(`>${label}<`))
  if (!hit) throw new Error(`找不到「${label}」这一行`)
  return hit.slice(0, hit.indexOf('</div>'))
}

describe('地址标签接线', () => {
  it('交易详情页的发送方/接收方用 AddressWithLabel（不是裸地址）', () => {
    const src = read('src/views/TransactionDetail.vue')
    expect(src).toContain("from '../components/AddressWithLabel.vue'")
    expect(src).toMatch(/<AddressWithLabel[^>]*:address="transaction\.from"/)
    expect(src).toMatch(/<AddressWithLabel[^>]*:address="transaction\.to"/)
  })

  it('地址详情页的转账记录「发送者」用 AddressWithLabel', () => {
    const src = read('src/views/AddressDetail.vue')
    expect(src).toContain("from '../components/AddressWithLabel.vue'")
    expect(metaRow(src, '发送者')).toContain('<AddressWithLabel')
  })

  it('地址详情页的转账记录「接收者」用 AddressWithLabel，且保留「合约创建」分支', () => {
    const row = metaRow(read('src/views/AddressDetail.vue'), '接收者')
    expect(row).toContain('<AddressWithLabel')
    expect(row).toContain('合约创建')
  })

  it('区块详情页的矿工与交易行仍带标签（防止被反向改回裸地址）', () => {
    const src = read('src/views/BlockDetail.vue')
    expect(src).toContain('labelOf(block.miner)')
    expect(src).toContain('labelOf(tx.from)')
    expect(src).toContain('labelOf(tx.to)')
  })
})
