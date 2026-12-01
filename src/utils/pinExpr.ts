// pin 表达式求值器（轻量安全子集，递归下降解析，不使用 eval/Function）
//
// 支持的语法：
//   - 字面量：数字（含小数）、字符串（单/双引号）、true / false
//   - 变量：$name（name 可为中文/字母/数字/下划线）、内建 now（当前秒时间戳）
//   - 取值：$v[4]（数组下标）、$v.name（对象属性）
//   - 运算符：+ - * / % ｜ 比较 == != > >= < <= ｜ 逻辑 && || ! ｜ 三元 ?:
//   - 括号
//
// 值语义：bigint 参与运算时转 number（展示类指标可接受；超大数精度场景勿用算术），
// 非数值运算（字符串拼接、比较、bool）保持原类型。
//
// 求值语义要点（2026-12-01 修）：
//   `?:` / `&&` / `||` 必须**惰性求值**——被放弃的分支不能让整条表达式报错。
//   否则 `$n ? 1 : $n.x` 这种守卫写法完全失去意义（对非对象取属性会先抛），
//   而交易工具页的 pin 表达式正是靠守卫避开「未就绪 / 空值」的字段。
//   实现上先建 AST、再按需求值，不能边解析边求值。

export type PinValue = number | string | boolean | bigint | PinValue[] | { [k: string]: PinValue }

export type PinEnv = Record<string, PinValue>

// ---------- Tokenizer ----------

type Token =
  | { type: 'num'; value: number }
  | { type: 'str'; value: string }
  | { type: 'var'; name: string } // $name
  | { type: 'ident'; name: string } // now / true / false
  | { type: 'op'; value: string } // 运算符与括号
  | { type: 'eof' }

const IDENT_RE = /[\w\u4e00-\u9fa5]/

function tokenize(src: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  while (i < src.length) {
    const ch = src[i]
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i++
      continue
    }
    if (ch >= '0' && ch <= '9') {
      let j = i
      while (j < src.length && /[0-9.]/.test(src[j])) j++
      const num = Number(src.slice(i, j))
      tokens.push({ type: 'num', value: num })
      i = j
      continue
    }
    if (ch === "'" || ch === '"') {
      const quote = ch
      let j = i + 1
      let out = ''
      while (j < src.length && src[j] !== quote) {
        if (src[j] === '\\' && j + 1 < src.length) {
          out += src[j + 1]
          j += 2
        } else {
          out += src[j]
          j++
        }
      }
      if (j >= src.length) throw new Error(`pin 表达式字符串未闭合: ${src.slice(i, i + 20)}...`)
      tokens.push({ type: 'str', value: out })
      i = j + 1
      continue
    }
    if (ch === '$') {
      let j = i + 1
      if (j < src.length && (IDENT_RE.test(src[j]) || src[j] === '_')) {
        while (j < src.length && (IDENT_RE.test(src[j]) || src[j] === '_')) j++
        tokens.push({ type: 'var', name: src.slice(i + 1, j) })
        i = j
        continue
      }
      throw new Error(`pin 表达式变量名非法: ${src.slice(i, i + 10)}...`)
    }
    if (IDENT_RE.test(ch) || ch === '_') {
      let j = i
      while (j < src.length && (IDENT_RE.test(src[j]) || src[j] === '_')) j++
      tokens.push({ type: 'ident', name: src.slice(i, j) })
      i = j
      continue
    }
    // 运算符（含双字符）
    const two = src.slice(i, i + 2)
    if (['==', '!=', '>=', '<=', '&&', '||'].includes(two)) {
      tokens.push({ type: 'op', value: two })
      i += 2
      continue
    }
    if ('+-*/%<>!?:().[]'.includes(ch)) {
      tokens.push({ type: 'op', value: ch })
      i++
      continue
    }
    throw new Error(`pin 表达式无法解析的字符: "${ch}"`)
  }
  tokens.push({ type: 'eof' })
  return tokens
}

// ---------- AST ----------

type Node =
  | { kind: 'lit'; value: number | string | boolean }
  | { kind: 'var'; name: string }
  | { kind: 'now' }
  | { kind: 'index'; target: Node; index: Node }
  | { kind: 'prop'; target: Node; name: string }
  | { kind: 'unary'; op: '!' | '-'; operand: Node }
  | { kind: 'binary'; op: string; left: Node; right: Node }
  | { kind: 'ternary'; cond: Node; then: Node; else: Node }

// ---------- Parser (递归下降，产出 AST) ----------

class Parser {
  private pos = 0
  private tokens: Token[]

  constructor(tokens: Token[]) {
    this.tokens = tokens
  }

  private peek(): Token {
    return this.tokens[this.pos]
  }
  private next(): Token {
    return this.tokens[this.pos++]
  }
  private peekOp(): string | null {
    const t = this.peek()
    return t.type === 'op' ? t.value : null
  }
  private expectOp(v: string) {
    const t = this.next()
    if (t.type !== 'op' || t.value !== v) throw new Error(`pin 表达式语法错误: 期望 "${v}"`)
  }

  parse(): Node {
    const node = this.ternary()
    // 词法分析到 eof 就结束，但语法层面必须消费完全部 token：
    // 否则 `1 2` 这种「看着像表达式、实际漏了运算符」的写法会被静默截断成 1。
    if (this.peek().type !== 'eof') throw new Error('pin 表达式: 存在多余的内容')
    return node
  }

  private ternary(): Node {
    const cond = this.or()
    if (this.peekOp() === '?') {
      this.next()
      const a = this.ternary()
      this.expectOp(':')
      const b = this.ternary()
      return { kind: 'ternary', cond, then: a, else: b }
    }
    return cond
  }

  private or(): Node {
    let left = this.and()
    while (this.peekOp() === '||') {
      this.next()
      left = { kind: 'binary', op: '||', left, right: this.and() }
    }
    return left
  }

  private and(): Node {
    let left = this.equality()
    while (this.peekOp() === '&&') {
      this.next()
      left = { kind: 'binary', op: '&&', left, right: this.equality() }
    }
    return left
  }

  private equality(): Node {
    let left = this.relational()
    for (;;) {
      const op = this.peekOp()
      if (op === '==' || op === '!=') {
        this.next()
        left = { kind: 'binary', op, left, right: this.relational() }
      } else return left
    }
  }

  private relational(): Node {
    let left = this.additive()
    for (;;) {
      const op = this.peekOp()
      if (op && ['<', '<=', '>', '>='].includes(op)) {
        this.next()
        left = { kind: 'binary', op, left, right: this.additive() }
      } else return left
    }
  }

  private additive(): Node {
    let left = this.multiplicative()
    for (;;) {
      const op = this.peekOp()
      if (op === '+' || op === '-') {
        this.next()
        left = { kind: 'binary', op, left, right: this.multiplicative() }
      } else return left
    }
  }

  private multiplicative(): Node {
    let left = this.unary()
    for (;;) {
      const op = this.peekOp()
      if (op && ['*', '/', '%'].includes(op)) {
        this.next()
        left = { kind: 'binary', op, left, right: this.unary() }
      } else return left
    }
  }

  private unary(): Node {
    const op = this.peekOp()
    if (op === '!' || op === '-') {
      this.next()
      return { kind: 'unary', op, operand: this.unary() }
    }
    return this.postfix()
  }

  private postfix(): Node {
    let node = this.primary()
    for (;;) {
      const op = this.peekOp()
      if (op === '[') {
        this.next()
        const index = this.additive()
        this.expectOp(']')
        node = { kind: 'index', target: node, index }
      } else if (op === '.') {
        this.next()
        const nameTok = this.next()
        if (nameTok.type !== 'ident') throw new Error('pin 表达式: . 后需跟属性名')
        node = { kind: 'prop', target: node, name: nameTok.name }
      } else return node
    }
  }

  private primary(): Node {
    const t = this.next()
    switch (t.type) {
      case 'num': return { kind: 'lit', value: t.value }
      case 'str': return { kind: 'lit', value: t.value }
      case 'var': return { kind: 'var', name: t.name }
      case 'ident':
        if (t.name === 'true') return { kind: 'lit', value: true }
        if (t.name === 'false') return { kind: 'lit', value: false }
        if (t.name === 'now') return { kind: 'now' }
        throw new Error(`pin 表达式: 未知标识符 "${t.name}"`)
      case 'op':
        if (t.value === '(') {
          const node = this.ternary()
          this.expectOp(')')
          return node
        }
        throw new Error(`pin 表达式: 意外的 "${t.value}"`)
      default:
        throw new Error('pin 表达式: 语法错误')
    }
  }
}

// ---------- Evaluator (惰性) ----------

function evaluate(node: Node, env: PinEnv): PinValue {
  switch (node.kind) {
    case 'lit': return node.value
    case 'now': return Date.now() / 1000
    case 'var': {
      if (!(node.name in env)) throw new Error(`pin 表达式: 未定义的引用 $${node.name}`)
      return env[node.name]
    }
    case 'index': {
      const target = evaluate(node.target, env)
      if (!Array.isArray(target)) throw new Error('pin 表达式: 对非数组取值 [n]')
      const idx = Math.trunc(toNum(evaluate(node.index, env)))
      return target[idx] as PinValue
    }
    case 'prop': {
      const target = evaluate(node.target, env)
      if (!target || typeof target !== 'object' || Array.isArray(target)) {
        throw new Error('pin 表达式: 对非对象取属性')
      }
      return (target as Record<string, PinValue>)[node.name]
    }
    case 'unary': {
      const v = evaluate(node.operand, env)
      return node.op === '!' ? !truthy(v) : -toNum(v)
    }
    case 'ternary':
      return truthy(evaluate(node.cond, env)) ? evaluate(node.then, env) : evaluate(node.else, env)
    case 'binary': {
      // 短路：右侧在被短路时**不得**求值（否则 $ok && $missing 会抛错）
      if (node.op === '&&') {
        if (!truthy(evaluate(node.left, env))) return false
        return truthy(evaluate(node.right, env))
      }
      if (node.op === '||') {
        if (truthy(evaluate(node.left, env))) return true
        return truthy(evaluate(node.right, env))
      }
      const left = evaluate(node.left, env)
      const right = evaluate(node.right, env)
      switch (node.op) {
        case '+':
          if (typeof left === 'string' || typeof right === 'string') return `${left}${right}`
          return toNum(left) + toNum(right)
        case '-': return toNum(left) - toNum(right)
        case '*': {
          const r = toNum(right)
          return toNum(left) * r
        }
        case '/': {
          const r = toNum(right)
          return r === 0 ? NaN : toNum(left) / r
        }
        case '%': {
          const r = toNum(right)
          return r === 0 ? NaN : toNum(left) % r
        }
        case '==': return looseEq(left, right)
        case '!=': return !looseEq(left, right)
        default: {
          const l = toNum(left)
          const r = toNum(right)
          switch (node.op) {
            case '<': return l < r
            case '<=': return l <= r
            case '>': return l > r
            case '>=': return l >= r
            default: throw new Error(`pin 表达式: 未知运算符 "${node.op}"`)
          }
        }
      }
    }
  }
}

// ---------- 辅助 ----------

function truthy(v: PinValue): boolean {
  if (typeof v === 'boolean') return v
  if (typeof v === 'number') return v !== 0 && !Number.isNaN(v)
  if (typeof v === 'string') return v.length > 0
  return Boolean(v)
}

function toNum(v: PinValue): number {
  if (typeof v === 'bigint') return Number(v) // bigint 参与运算时转 number
  if (typeof v === 'number') return v
  if (typeof v === 'boolean') return v ? 1 : 0
  const n = Number(v)
  return Number.isNaN(n) ? NaN : n
}

function looseEq(a: PinValue, b: PinValue): boolean {
  // bigint 与 number 比较时统一转 number
  if ((typeof a === 'bigint' || typeof b === 'bigint')) {
    return toNum(a) === toNum(b)
  }
  return a === b
}

// ---------- 对外接口 ----------

/** 求值 pin 表达式；返回原始值（含 bigint，未参与运算时保留） */
export function evaluatePinExpr(expr: string, env: PinEnv): PinValue {
  const ast = new Parser(tokenize(expr)).parse()
  return evaluate(ast, env)
}

/** 提取表达式里引用的所有 $变量 名（用于依赖排序） */
export function extractPinRefs(expr: string): string[] {
  const refs = new Set<string>()
  const re = /\$([\w\u4e00-\u9fa5]+)/g
  let m: RegExpExecArray | null
  while ((m = re.exec(expr)) !== null) refs.add(m[1])
  return [...refs]
}
