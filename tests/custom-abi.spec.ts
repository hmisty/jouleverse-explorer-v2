import { describe, expect, it } from 'vitest'
import {
  encodeCalldata,
  parseAbiJson,
  parseArgValue,
  toFunctionOnlyAbi,
  type AbiFnInput,
} from '../src/utils/custom-abi'

const ERC20_ABI = JSON.stringify([
  { type: 'function', name: 'name', inputs: [], outputs: [{ name: '', type: 'string' }], stateMutability: 'view' },
  { type: 'function', name: 'balanceOf', inputs: [{ name: 'owner', type: 'address' }], outputs: [{ name: '', type: 'uint256' }], stateMutability: 'view' },
  { type: 'function', name: 'transfer', inputs: [{ name: 'to', type: 'address' }, { name: 'value', type: 'uint256' }], outputs: [{ name: '', type: 'bool' }], stateMutability: 'nonpayable' },
  { type: 'event', name: 'Transfer', inputs: [{ name: 'from', type: 'address', indexed: true }, { name: 'to', type: 'address', indexed: true }, { name: 'value', type: 'uint256', indexed: false }] },
  { type: 'constructor', inputs: [], stateMutability: 'nonpayable' },
])

describe('parseAbiJson — 合法输入', () => {
  it('只保留 function，event/constructor 计入 ignored', () => {
    const r = parseAbiJson(ERC20_ABI)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.functions.map(f => f.name)).toEqual(['name', 'balanceOf', 'transfer'])
    expect(r.ignored).toBe(2)
  })

  it('给出选择器与签名（用户可直接核对 4 字节）', () => {
    const r = parseAbiJson(ERC20_ABI)
    if (!r.ok) return
    const transfer = r.functions.find(f => f.name === 'transfer')!
    // ERC20 transfer 的标准选择器，公开可查；对不上就说明编码路径错了
    expect(transfer.selector).toBe('0xa9059cbb')
    expect(transfer.signature).toBe('transfer(address,uint256)')
  })

  it('兼容 Hardhat artifact（{ abi: [...] }）', () => {
    const artifact = JSON.stringify({ contractName: 'X', abi: JSON.parse(ERC20_ABI) })
    const r = parseAbiJson(artifact)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.functions).toHaveLength(3)
  })

  it('缺 stateMutability 时回落 nonpayable（老 ABI 常缺字段）', () => {
    const legacy = JSON.stringify([{ type: 'function', name: 'foo', inputs: [], outputs: [] }])
    const r = parseAbiJson(legacy)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.functions[0]!.stateMutability).toBe('nonpayable')
  })
})

describe('parseAbiJson — 拒绝而不是猜', () => {
  it('空输入 / 空数组 / 非 JSON / 非数组 全部拒绝', () => {
    expect(parseAbiJson('').ok).toBe(false)
    expect(parseAbiJson('   ').ok).toBe(false)
    expect(parseAbiJson('[]').ok).toBe(false)
    expect(parseAbiJson('{bad json').ok).toBe(false)
    expect(parseAbiJson('{"foo":1}').ok).toBe(false)
    expect(parseAbiJson('"just a string"').ok).toBe(false)
  })

  it('全是非 function 条目 → 明确说「没有可用函数」而不是返回空列表', () => {
    const onlyEvents = JSON.stringify([{ type: 'event', name: 'X', inputs: [] }])
    const r = parseAbiJson(onlyEvents)
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toContain('没有可用函数')
  })

  it('inputs 结构残缺的条目被跳过，不污染其余函数', () => {
    const mixed = JSON.stringify([
      { type: 'function', name: 'good', inputs: [{ name: 'a', type: 'uint256' }] },
      { type: 'function', name: 'bad', inputs: [{ name: 'b' }] }, // 缺 type
      { type: 'function', name: 'good2', inputs: [] },
    ])
    const r = parseAbiJson(mixed)
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.functions.map(f => f.name)).toEqual(['good', 'good2'])
    expect(r.ignored).toBe(1)
  })
})

describe('parseArgValue', () => {
  it('uint256：正数与 0 通过，负数拒绝', () => {
    expect(parseArgValue('0', { name: '', type: 'uint256' })).toEqual({ ok: true, value: 0n })
    expect(parseArgValue('1000', { name: '', type: 'uint256' })).toEqual({ ok: true, value: 1000n })
    expect(parseArgValue('-1', { name: '', type: 'uint256' }).ok).toBe(false)
  })

  it('int256：负数可以', () => {
    expect(parseArgValue('-5', { name: '', type: 'int256' })).toEqual({ ok: true, value: -5n })
  })

  it('超 2^256-1 拒绝（不静默溢出）', () => {
    const over = ((1n << 256n)).toString()
    const r = parseArgValue(over, { name: '', type: 'uint256' })
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toContain('256')
  })

  it('2^256-1 本身可以（边界包含）', () => {
    const max = ((1n << 256n) - 1n).toString()
    expect(parseArgValue(max, { name: '', type: 'uint256' }).ok).toBe(true)
  })

  it('小数 / 科学计数法 / hex 全部拒绝（要求十进制）', () => {
    for (const bad of ['1.5', '1e18', '0xff', '1_000']) {
      expect(parseArgValue(bad, { name: '', type: 'uint256' }).ok, bad).toBe(false)
    }
  })

  it('address：40 位 hex 通过，长度错/无 0x 拒绝', () => {
    expect(parseArgValue('0x' + 'a'.repeat(40), { name: '', type: 'address' }).ok).toBe(true)
    expect(parseArgValue('0x' + 'a'.repeat(39), { name: '', type: 'address' }).ok).toBe(false)
    expect(parseArgValue('a'.repeat(40), { name: '', type: 'address' }).ok).toBe(false)
  })

  it('bool：true/false/1/0 通过，其他拒绝', () => {
    expect(parseArgValue('true', { name: '', type: 'bool' })).toEqual({ ok: true, value: true })
    expect(parseArgValue('0', { name: '', type: 'bool' })).toEqual({ ok: true, value: false })
    expect(parseArgValue('yes', { name: '', type: 'bool' }).ok).toBe(false)
  })

  it('bytes32：必须正好 32 字节', () => {
    expect(parseArgValue('0x' + 'aa'.repeat(32), { name: '', type: 'bytes32' }).ok).toBe(true)
    expect(parseArgValue('0x' + 'aa'.repeat(31), { name: '', type: 'bytes32' }).ok).toBe(false)
  })

  it('动态 bytes：偶数长度十六进制，奇数长度拒绝', () => {
    expect(parseArgValue('0xaabb', { name: '', type: 'bytes' }).ok).toBe(true)
    expect(parseArgValue('0xaab', { name: '', type: 'bytes' }).ok).toBe(false)
  })

  it('数组：JSON 形式与逗号分隔等价', () => {
    const a = parseArgValue('["1","2"]', { name: '', type: 'uint256[]' })
    const b = parseArgValue('1,2', { name: '', type: 'uint256[]' })
    expect(a).toEqual({ ok: true, value: [1n, 2n] })
    expect(b).toEqual(a)
  })

  it('数组内某元素非法时指出是第几项', () => {
    const r = parseArgValue('1,abc', { name: '', type: 'uint256[]' })
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toContain('第 2 项')
  })

  it('string：原样（不 trim 内部空格）', () => {
    expect(parseArgValue(' hi there ', { name: '', type: 'string' })).toEqual({ ok: true, value: 'hi there' })
  })

  it('未支持类型返回明确错误，不静默放过', () => {
    const r = parseArgValue('1', { name: '', type: 'tuple' })
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toContain('tuple')
  })
})

function transferFn(): AbiFnInput {
  const r = parseAbiJson(ERC20_ABI)
  if (!r.ok) throw new Error('fixture broken')
  return r.functions.find(f => f.name === 'transfer')!
}

describe('encodeCalldata', () => {
  it('生成的 calldata 与 v1 / 公开标准一致（ERC20 transfer 对照片段）', () => {
    const fn = transferFn()
    const abi = toFunctionOnlyAbi([fn])
    const r = encodeCalldata(abi, 'transfer', fn.inputs, ['0x' + '11'.repeat(20), '1000'])
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.calldata.startsWith('0xa9059cbb')).toBe(true)
    // address 左补零到 32 字节
    expect(r.calldata.slice(10, 74)).toBe('0'.repeat(24) + '11'.repeat(20))
    // 1000 = 0x3e8
    expect(r.calldata.slice(74)).toBe('0'.repeat(61) + '3e8')
  })

  it('参数个数不符在编码前就拒绝，并说清缺几个', () => {
    const fn = transferFn()
    const abi = toFunctionOnlyAbi([fn])
    const r = encodeCalldata(abi, 'transfer', fn.inputs, ['0x' + '11'.repeat(20)])
    expect(r.ok).toBe(false)
    if (r.ok) return
    // ⚠️ 必须断言到文案：只断言 ok===false 时这条守卫是「冗余」的——
    // encodeFunctionData 自己也会抛错并被 catch 兜住，删掉守卫测试照样绿（已实测）。
    // 我们要的不是「反正错了」，而是「错在编码前、且告诉用户缺几个参数」。
    expect(r.error).toContain('需要 2 个参数')
    expect(r.error).toContain('收到 1 个')
  })

  it('某参数非法时错误信息带参数名', () => {
    const fn = transferFn()
    const abi = toFunctionOnlyAbi([fn])
    const r = encodeCalldata(abi, 'transfer', fn.inputs, ['not-an-address', '1'])
    expect(r.ok).toBe(false)
    if (r.ok) return
    expect(r.error).toContain('to')
  })

  it('无参函数也能生成（纯选择器 calldata）', () => {
    const r0 = parseAbiJson(ERC20_ABI)
    if (!r0.ok) return
    const nameFn = r0.functions.find(f => f.name === 'name')!
    const abi = toFunctionOnlyAbi([nameFn])
    const r = encodeCalldata(abi, 'name', [], [])
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.calldata).toBe(nameFn.selector)
    expect(r.calldata).toHaveLength(10)
  })
})
