import { describe, expect, it } from 'vitest'
import { evaluatePinExpr, extractPinRefs, type PinEnv } from '../src/utils/pinExpr'

const ev = (expr: string, env: PinEnv = {}) => evaluatePinExpr(expr, env)
const err = (expr: string, env: PinEnv = {}) => {
  try {
    evaluatePinExpr(expr, env)
  } catch (e) {
    return e instanceof Error ? e.message : String(e)
  }
  return null
}

describe('pinExpr 字面量与变量', () => {
  it('整数与小数', () => {
    expect(ev('42')).toBe(42)
    expect(ev('3.5')).toBe(3.5)
  })

  it('单引号 / 双引号字符串', () => {
    expect(ev("'abc'")).toBe('abc')
    expect(ev('"abc"')).toBe('abc')
  })

  it('字符串内转义引号', () => {
    expect(ev("'a\\'b'")).toBe("a'b")
  })

  it('true / false 是布尔而非变量', () => {
    expect(ev('true')).toBe(true)
    expect(ev('false')).toBe(false)
  })

  it('$变量 取值，支持中文名', () => {
    expect(ev('$a', { a: 7 })).toBe(7)
    expect(ev('$提案总数', { 提案总数: 3 })).toBe(3)
  })

  it('未定义变量报错且带上变量名', () => {
    expect(err('$missing')).toBe('pin 表达式: 未定义的引用 $missing')
  })

  it('now 返回秒级时间戳', () => {
    const before = Date.now() / 1000
    const v = ev('now') as number
    expect(v).toBeGreaterThanOrEqual(before)
    expect(v).toBeLessThan(before + 5)
  })
})

describe('pinExpr 算术与优先级', () => {
  it('乘除优先于加减', () => {
    expect(ev('1 + 2 * 3')).toBe(7)
    expect(ev('(1 + 2) * 3')).toBe(9)
  })

  it('减法左结合', () => {
    expect(ev('10 - 3 - 2')).toBe(5)
  })

  it('取模', () => {
    expect(ev('7 % 4')).toBe(3)
  })

  it('除零与模零返回 NaN，不抛异常', () => {
    expect(ev('1 / 0')).toBeNaN()
    expect(ev('1 % 0')).toBeNaN()
  })

  it('一元负号与逻辑非', () => {
    expect(ev('-5')).toBe(-5)
    expect(ev('- $a', { a: 3 })).toBe(-3)
    expect(ev('!true')).toBe(false)
    expect(ev('!!1')).toBe(true)
  })

  it('字符串参与 + 时做拼接而非相加', () => {
    expect(ev("'a' + 'b'")).toBe('ab')
    expect(ev('$s + 1', { s: 'ab' })).toBe('ab1')
  })
})

describe('pinExpr 比较与逻辑', () => {
  it('数值比较', () => {
    expect(ev('1 < 2')).toBe(true)
    expect(ev('2 <= 2')).toBe(true)
    expect(ev('3 > 4')).toBe(false)
    expect(ev('4 >= 4')).toBe(true)
  })

  it('== 对同类型做严格相等（字符串数字不等于数字）', () => {
    expect(ev("'5' == 5")).toBe(false)
    expect(ev('5 == 5')).toBe(true)
    expect(ev('5 != 6')).toBe(true)
  })

  it('bigint 与 number 比较时统一转 number', () => {
    expect(ev('$a == 5', { a: 5n })).toBe(true)
    expect(ev('$a > 4', { a: 5n })).toBe(true)
  })

  it('bigint 参与算术被转成 number', () => {
    expect(ev('$a + 1', { a: 5n })).toBe(6)
  })

  it('&& / || 返回布尔（不是操作数本体）', () => {
    expect(ev('1 && 2')).toBe(true)
    expect(ev('0 || 0')).toBe(false)
    expect(ev('0 || 3')).toBe(true)
  })

  it('空字符串为假、非空为真', () => {
    expect(ev("'' || 0")).toBe(false)
    expect(ev("'x' && 1")).toBe(true)
  })
})

describe('pinExpr 三元', () => {
  it('按条件选分支', () => {
    expect(ev('$f ? 1 : 2', { f: true })).toBe(1)
    expect(ev('$f ? 1 : 2', { f: false })).toBe(2)
  })

  it('三元可嵌套并右结合', () => {
    expect(ev('$a ? 1 : $b ? 2 : 3', { a: false, b: true })).toBe(2)
  })
})

describe('pinExpr 取值 [n] 与 .name', () => {
  it('数组下标', () => {
    expect(ev('$v[0]', { v: [10, 20] })).toBe(10)
    expect(ev('$v[1]', { v: [10, 20] })).toBe(20)
  })

  it('下标可以是表达式', () => {
    expect(ev('$v[1 + 1]', { v: [0, 1, 2] })).toBe(2)
  })

  it('对象属性，可链式', () => {
    expect(ev('$o.x', { o: { x: 1 } })).toBe(1)
    expect(ev('$o.a.b', { o: { a: { b: 'deep' } } })).toBe('deep')
  })

  it('对非数组取下标报错', () => {
    expect(err('$n[0]', { n: 5 })).toBe('pin 表达式: 对非数组取值 [n]')
  })

  it('对非对象取属性报错', () => {
    expect(err('$n.x', { n: 5 })).toBe('pin 表达式: 对非对象取属性')
  })

  it('越界下标得到 undefined，不抛异常', () => {
    expect(ev('$v[9]', { v: [1] })).toBeUndefined()
  })
})

describe('pinExpr 惰性求值（被弃分支不得求值）', () => {
  it('三元只求值命中的分支：未定义的变量在弃用分支里不报错', () => {
    expect(ev('$flag ? 1 : $missing', { flag: true })).toBe(1)
    expect(ev('$flag ? $missing : 2', { flag: false })).toBe(2)
  })

  it('&& 左侧为假时右侧不求值', () => {
    expect(ev('$ok && $missing', { ok: false })).toBe(false)
  })

  it('|| 左侧为真时右侧不求值', () => {
    expect(ev('$ok || $missing', { ok: true })).toBe(true)
  })

  it('守卫写法能挡住非法取值：$n ? 1 : $n.x 在 n=5 时返回 1', () => {
    expect(ev('$n ? 1 : $n.x', { n: 5 })).toBe(1)
  })

  it('守卫写法反向：$n ? $n.x : 0 在 n=0 时返回 0（不碰 $n.x）', () => {
    expect(ev('$n ? $n.x : 0', { n: 0 })).toBe(0)
  })

  it('短路不影响结果类型：仍返回布尔', () => {
    expect(ev('false && $missing', {})).toBe(false)
    expect(ev('true || $missing', {})).toBe(true)
  })
})

describe('pinExpr 词法/语法错误', () => {
  it('字符串未闭合', () => {
    expect(err("'abc")).toContain('字符串未闭合')
  })

  it('$ 后无合法变量名', () => {
    expect(err('$ + 1')).toContain('变量名非法')
  })

  it('无法识别的字符', () => {
    expect(err('1 @ 2')).toContain('无法解析的字符')
  })

  it('未知标识符', () => {
    expect(err('foo + 1')).toBe('pin 表达式: 未知标识符 "foo"')
  })

  it('括号不闭合', () => {
    expect(err('(1 + 2')).toContain('期望 ")"')
  })

  it('多余的结尾内容不被静默忽略', () => {
    expect(err('1 2')).toContain('多余')
  })
})

describe('pinExpr extractPinRefs', () => {
  it('提取全部引用并去重', () => {
    expect(extractPinRefs('$a + $b')).toEqual(['a', 'b'])
    expect(extractPinRefs('$a + $a')).toEqual(['a'])
  })

  it('支持中文变量名', () => {
    expect(extractPinRefs('$提案总数 - 1')).toEqual(['提案总数'])
  })

  it('无引用时返回空数组', () => {
    expect(extractPinRefs('1 + 2')).toEqual([])
  })
})
