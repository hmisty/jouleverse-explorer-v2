import { describe, expect, it, vi } from 'vitest'
import {
  coerceArg,
  fmtValue,
  needsEnvFlush,
  pinExprs,
  toEnvValue,
  topoSort,
} from '../src/utils/pin-panel'
import type { PinConfig } from '../src/contracts/toolbox'

const pin = (p: Partial<PinConfig> & { label: string }): PinConfig => p as PinConfig

describe('pin-panel.topoSort 依赖排序', () => {
  it('被引用的 pin 排在引用者之前', () => {
    const a = pin({ label: '汇总', expr: '$甲 + $乙' })
    const b = pin({ label: '甲', fn: 'x' })
    const c = pin({ label: '乙', fn: 'y' })
    // 声明顺序故意打乱：汇总在最前
    const order = topoSort([a, b, c]).map(p => p.label)
    expect(order.indexOf('甲')).toBeLessThan(order.indexOf('汇总'))
    expect(order.indexOf('乙')).toBeLessThan(order.indexOf('汇总'))
  })

  it('多级依赖按传递顺序排（甲的输入依赖乙）', () => {
    const c = pin({ label: '丙', expr: '$乙 * 2' })
    const b = pin({ label: '乙', expr: '$甲 + 1' })
    const a = pin({ label: '甲', fn: 'f' })
    expect(topoSort([c, b, a]).map(p => p.label)).toEqual(['甲', '乙', '丙'])
  })

  it('无依赖时保持声明顺序（UI 顺序稳定）', () => {
    const pins = ['a', 'b', 'c'].map(label => pin({ label, fn: label }))
    expect(topoSort(pins).map(p => p.label)).toEqual(['a', 'b', 'c'])
  })

  it('$v 不是 pin 依赖，不能被当成标签去排序', () => {
    const a = pin({ label: 'a', fn: 'f', expr: '$v[0]' })
    const v = pin({ label: 'v', fn: 'g' })
    // 若把 $v 当成依赖，'v' 会被排到 a 前面
    expect(topoSort([a, v]).map(p => p.label)).toEqual(['a', 'v'])
  })

  it('循环依赖不抛异常，且不丢任何 pin', () => {
    const a = pin({ label: 'a', expr: '$b + 1' })
    const b = pin({ label: 'b', expr: '$a + 1' })
    const onCycle = vi.fn()
    const order = topoSort([a, b], onCycle)
    expect(order).toHaveLength(2)
    expect(onCycle).toHaveBeenCalled()
  })

  it('引用不存在的 label 被忽略（不崩、不算循环）', () => {
    const a = pin({ label: 'a', expr: '$不存在 + 1' })
    expect(topoSort([a]).map(p => p.label)).toEqual(['a'])
  })

  it('引用写在 args / expr / cond 任一位置都能识别为依赖', () => {
    const dep = pin({ label: '总数', fn: 'total' })
    const byArgs = pin({ label: 'A', fn: 'f', args: ['$总数 - 1'] })
    const byExpr = pin({ label: 'B', fn: 'f', expr: '$总数 * 2' })
    const byCond = pin({ label: 'C', fn: 'f', cond: { expr: '$总数 > 0', then: 'y', else: 'n' } })
    const order = topoSort([byArgs, byExpr, byCond, dep]).map(p => p.label)
    for (const label of ['A', 'B', 'C']) expect(order.indexOf('总数')).toBeLessThan(order.indexOf(label))
  })
})

describe('pin-panel.pinExprs / needsEnvFlush', () => {
  it('pinExprs 收集 args、expr、cond 三处表达式', () => {
    expect(pinExprs({ args: ['$a'], expr: '$b', cond: { expr: '$c', then: 'y', else: 'n' } }))
      .toEqual(['$a', '$b', '$c'])
  })

  it('pinExprs 对空配置返回空数组', () => {
    expect(pinExprs({})).toEqual([])
  })

  it('依赖尚未计算的值时需要 flush', () => {
    expect(needsEnvFlush({ args: ['$甲 - 1'] }, {})).toBe(true)
  })

  it('依赖已就绪时不需要 flush', () => {
    expect(needsEnvFlush({ args: ['$甲 - 1'] }, { 甲: 5 })).toBe(false)
  })

  it('$v 不算外部依赖（它来自本次调用返回值）', () => {
    expect(needsEnvFlush({ expr: '$v[0] * 2' }, {})).toBe(false)
  })
})

describe('pin-panel.toEnvValue 链上值转换', () => {
  it('基本类型原样保留，bigint 不转 number', () => {
    expect(toEnvValue(5n)).toBe(5n)
    expect(toEnvValue('x')).toBe('x')
    expect(toEnvValue(true)).toBe(true)
  })

  it('数组逐项递归转换', () => {
    expect(toEnvValue([1n, 2n])).toEqual([1n, 2n])
  })

  it('对象的数字键被丢弃、具名字段保留（viem 元组结果两套键同时存在）', () => {
    const r = toEnvValue({ 0: 'a', 1: 'b', title: 'a', link: 'b' })
    expect(r).toEqual({ title: 'a', link: 'b' })
  })

  it('嵌套对象递归处理', () => {
    const r = toEnvValue({ inner: { 0: 1n, v: 1n } })
    expect(r).toEqual({ inner: { v: 1n } })
  })

  it('null/undefined 退化为字符串，不进表达式环境当 undefined', () => {
    expect(toEnvValue(null)).toBe('null')
    expect(toEnvValue(undefined)).toBe('undefined')
  })
})

describe('pin-panel.fmtValue 展示格式', () => {
  it('number 加千分位', () => {
    expect(fmtValue(1234567, 'number')).toBe('1,234,567')
  })

  it('percent 保留两位', () => {
    expect(fmtValue(33.333, 'percent')).toBe('33.33%')
  })

  it('percent 对 NaN 不抛异常（分母为 0 时会出现）', () => {
    expect(fmtValue(NaN, 'percent')).toBe('NaN%')
  })

  it('j 按 1e18 换算，整数不带小数点', () => {
    expect(fmtValue(2n * 10n ** 18n, 'j')).toBe('2 J')
  })

  it('j 保留小数并去掉末尾零', () => {
    expect(fmtValue(15n * 10n ** 17n, 'j')).toBe('1.5 J')
    expect(fmtValue(10n ** 17n, 'j')).toBe('0.1 J')
  })

  it('j 对极小值不显示成 0', () => {
    expect(fmtValue(1n, 'j')).toBe('0.000000000000000001 J')
  })

  it('address 中间省略', () => {
    expect(fmtValue('0x7fba9BB966189Db8C4fE33B7bf67Bfa24203c6AD', 'address'))
      .toBe('0x7fba…c6AD')
  })

  it('address 对短字符串原样返回（不当成地址截断）', () => {
    expect(fmtValue('0xabc', 'address')).toBe('0xabc')
  })

  it('timestamp 0 不显示成 1970 年，直接给原值', () => {
    expect(fmtValue(0, 'timestamp')).toBe('0')
  })

  it('timestamp 非数字原样返回', () => {
    expect(fmtValue('—', 'timestamp')).toBe('—')
  })

  it('bool 用 ✅/❌ 而非 true/false', () => {
    expect(fmtValue(true, 'bool')).toBe('✅')
    expect(fmtValue(false, 'bool')).toBe('❌')
  })

  it('raw 能序列化 bigint（JSON.stringify 直接调用会抛）', () => {
    expect(fmtValue(10n, 'raw')).toBe('"10"')
    expect(fmtValue({ a: 1n }, 'raw')).toBe('{"a":"1"}')
  })

  it('未指定 format 时按 raw 处理', () => {
    expect(fmtValue(1, undefined)).toBe('1')
  })
})

describe('pin-panel.coerceArg 参数转换', () => {
  it('bool 接受布尔与字符串 true', () => {
    expect(coerceArg(true, 'bool')).toBe(true)
    expect(coerceArg('true', 'bool')).toBe(true)
    expect(coerceArg('false', 'bool')).toBe(false)
    expect(coerceArg(1, 'bool')).toBe(false)
  })

  it('uint256 转 BigInt 而非 Number', () => {
    expect(coerceArg(42, 'uint256')).toBe(42n)
    expect(coerceArg('42', 'uint256')).toBe(42n)
  })

  it('超出 2^53 的整数不丢精度（这是 Number 路径必错的地方）', () => {
    const big = '9007199254740993' // 2^53 + 1
    expect(coerceArg(big, 'uint256')).toBe(9007199254740993n)
    expect(String(coerceArg(big, 'uint256'))).toBe(big)
  })

  it('负数走 int 分支', () => {
    expect(coerceArg('-5', 'int256')).toBe(-5n)
  })

  it('空字符串必须报错，不能被静默当成 0 发给合约', () => {
    expect(() => coerceArg('', 'uint256')).toThrow('整数参数为空')
    expect(() => coerceArg('   ', 'uint256')).toThrow('整数参数为空')
  })

  it('非整数字符串必须报错', () => {
    expect(() => coerceArg('abc', 'uint256')).toThrow('不是整数')
    expect(() => coerceArg('1.5', 'uint256')).toThrow('不是整数')
  })

  it('小数 number 必须报错（原实现在此静默 trunc）', () => {
    expect(() => coerceArg(1.5, 'uint256')).toThrow('不能带小数')
  })

  it('NaN / Infinity 必须报错', () => {
    expect(() => coerceArg(NaN, 'uint256')).toThrow('不是有限数')
    expect(() => coerceArg(Infinity, 'uint256')).toThrow('不是有限数')
  })

  it('bigint 直接透传', () => {
    expect(coerceArg(7n, 'uint256')).toBe(7n)
  })

  it('address / bytes 转字符串', () => {
    expect(coerceArg('0xabc', 'address')).toBe('0xabc')
    expect(coerceArg('0xdead', 'bytes32')).toBe('0xdead')
  })
})
