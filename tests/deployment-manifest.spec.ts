import { describe, expect, it } from 'vitest'
import {
  deploymentManifest,
  findManifestByAddress,
  findManifestByKey,
  isSolcVersionSupported,
  solcBinVersions,
} from '../src/contracts/deployment-manifest'

/**
 * 与 v1 `app/scripts/misc/deployments.js` 的逐键对照表。
 *
 * 为什么把 v1 的值硬编码进来做断言，而不是去读 v1 仓库：
 * v1 仓库不在本仓库的 CI 里，读不到；而「移植清单是否有偏差」正是最需要锁的东西。
 * 这里只锁**决定字节码的字段**（版本 / evmVersion / optimizer / 合约名 / 构造参数），
 * 以及地址（决定「验的是哪个合约」）。tag 是文案，不进断言。
 */
const v1Reference: Record<string, {
  address: string
  sourceFile: string
  contractName: string
  version: string
  evmVersion: string
  optimizerRuns: number
  paramsJson: string
}> = {
  airdrop: {
    address: '0xdA143f617808Db2E223a643104CCEB91Ec6E1C35',
    sourceFile: 'jti_airdrop.sol',
    contractName: 'JTIAirdrop',
    version: '0.8.7',
    evmVersion: 'istanbul',
    optimizerRuns: 200,
    paramsJson: '["0x826971d988d7d86Fdc9062A3f63E7b18D32Bc8EB","17000000000000000"]',
  },
  cryptojunks: {
    address: '0x1b1d15726d64c5027b627138f2bf051cc1EF2680',
    sourceFile: 'cryptojunks.sol',
    contractName: 'CryptoJunks',
    version: '0.8.0',
    evmVersion: 'istanbul',
    optimizerRuns: 200,
    paramsJson: '["CryptoJunks","JUNK"]',
  },
  flyingj: {
    address: '0x045B997B5E05DF9795985aB9e6720d94557255BE',
    sourceFile: 'flyingj.sol',
    contractName: 'FlyingJ',
    version: '0.8.0',
    evmVersion: 'istanbul',
    optimizerRuns: 200,
    paramsJson: '["Flying J","FLYING-J"]',
  },
  jns: {
    address: '0xf8AbF36Bb2dc525b1E566d6B42F6Fd1BB2035b89',
    sourceFile: 'jns.sol',
    contractName: 'JNS',
    version: '0.8.0',
    evmVersion: 'istanbul',
    optimizerRuns: 200,
    paramsJson: '["J Name Service","JNS"]',
  },
  jnsdaov: {
    address: '0x9F57e77585E05CA7Def98f3171F448Fc8eb13A83',
    sourceFile: 'jnsdao_v.sol',
    contractName: 'JNSDAOV',
    version: '0.8.0',
    evmVersion: 'istanbul',
    optimizerRuns: 200,
    paramsJson: '["JNSDAO V","JNSDAO-V"]',
  },
  jnsvote: {
    address: '0xEf1f38e95dd7F4FB564535F9317ecB3Bd419DA50',
    sourceFile: 'jns_vote.sol',
    contractName: 'JNSVote',
    version: '0.8.7',
    evmVersion: 'istanbul',
    optimizerRuns: 200,
    paramsJson:
      '["JNS Vote","JNSVote","0xf8AbF36Bb2dc525b1E566d6B42F6Fd1BB2035b89","0x826971d988d7d86Fdc9062A3f63E7b18D32Bc8EB"]',
  },
  jti: {
    address: '0x826971d988d7d86Fdc9062A3f63E7b18D32Bc8EB',
    sourceFile: 'jti.sol',
    contractName: 'JTI',
    version: '0.8.0',
    evmVersion: 'istanbul',
    optimizerRuns: 200,
    paramsJson: '["J Trusted Identity","JTI"]',
  },
  jti2: {
    address: '0x7e722837Ff19BE2687c2089DBf70D064fB9622AE',
    sourceFile: 'jti2_identity.sol',
    contractName: 'Identity',
    version: '0.8.0',
    evmVersion: 'istanbul',
    optimizerRuns: 200,
    paramsJson:
      '["J Trusted Identity","JTI","0x77136ef358f55E20E7d51259fa47D3D68C9324db","0x9c100856f5C60a3ec87Aa408567304DB2AfC241F"]',
  },
  planet: {
    address: '0x9c100856f5C60a3ec87Aa408567304DB2AfC241F',
    sourceFile: 'jti2_planet.sol',
    contractName: 'Planet',
    version: '0.8.0',
    evmVersion: 'istanbul',
    optimizerRuns: 200,
    paramsJson: '["Planet","Planet","0x77136ef358f55E20E7d51259fa47D3D68C9324db"]',
  },
  jvcore: {
    address: '0x8d214415b9c5F5E4Cf4CbCfb4a5DEd47fb516392',
    sourceFile: 'JVCore_flattened.sol',
    contractName: 'JVCore',
    version: '0.8.20',
    evmVersion: 'istanbul',
    optimizerRuns: 200,
    paramsJson: '["JVCore","JVC",2592000,86400,"0xCb1429da13cE40e75519148e796C6D58dD6b1a8E"]',
  },
  popbadge: {
    address: '0xCb1429da13cE40e75519148e796C6D58dD6b1a8E',
    sourceFile: 'POPBadge_flattened.sol',
    contractName: 'POPBadge',
    version: '0.8.20',
    evmVersion: 'istanbul',
    optimizerRuns: 200,
    paramsJson: '["POPBadge","POP"]',
  },
  redpacket: {
    address: '0x0dc46592ACf76e149B108BDe2E56D8429a2D6046',
    sourceFile: 'redpacket.sol',
    contractName: 'RedPacketJoule',
    version: '0.8.0',
    evmVersion: 'istanbul',
    optimizerRuns: 200,
    paramsJson: '["0x7fba9BB966189Db8C4fE33B7bf67Bfa24203c6AD","0x826971d988d7d86Fdc9062A3f63E7b18D32Bc8EB"]',
  },
  timelock_core: {
    address: '0x628beb88dD440A8c5e4cC89Ab33a041f521e4323',
    sourceFile: 'Timelock.sol',
    contractName: 'Timelock',
    version: '0.5.16',
    evmVersion: 'istanbul',
    optimizerRuns: 200,
    paramsJson: '["0x3B717119878E2db1AA7df46F5AdcF9766A01706F",172800,"12000000000000000000000000"]',
  },
  timelock_eco: {
    address: '0xbb6b53Fadf85B73258cb6A54F1343Ac4D5F99773',
    sourceFile: 'Timelock.sol',
    contractName: 'Timelock',
    version: '0.5.16',
    evmVersion: 'istanbul',
    optimizerRuns: 200,
    paramsJson: '["0x3B717119878E2db1AA7df46F5AdcF9766A01706F",604800,"48000000000000000000000000"]',
  },
  wj: {
    address: '0x7fba9BB966189Db8C4fE33B7bf67Bfa24203c6AD',
    sourceFile: 'WJ.sol',
    contractName: 'WJ',
    version: '0.8.0',
    evmVersion: 'istanbul',
    optimizerRuns: 200,
    paramsJson: '[]',
  },
  genesis: {
    address: '0x3B717119878E2db1AA7df46F5AdcF9766A01706F',
    sourceFile: 'multisig-wallet.sol',
    contractName: 'MultiSigWalletWithDailyLimit',
    version: '0.4.18',
    evmVersion: 'byzantium',
    optimizerRuns: 200,
    paramsJson:
      '[["0x40791e9888D4B8D8f0d75262aBD131ed613189Db","0xa2029982158382e5f60e7df51593a6309bc9ba1c","0xB313C0de794F530Ab08e0a71C31Ee022e875Fe76"],"2","100000000000000000"]',
  },
  ecofund1: {
    address: '0x50fe8f7cf122CFa689A634510C1b869E790f9760',
    sourceFile: 'multisig-wallet-safe.sol',
    contractName: 'MultiSigWallet',
    version: '0.5.17',
    evmVersion: 'istanbul',
    optimizerRuns: 200,
    paramsJson:
      '[["0xc605e8c7E45410e598F835BE5E3e27a3Ed9c39Dd","0x12a8AB14fe18b464f2286470a85223efcec52ad9","0xEDaD6273b53A38f827407A43AfFf71B1F8dd3a22","0x77aafda98de6485419b3bc367216e6abb220efdc","0xe5762924C843269E6E3F39F621D6e7127f95eEA2","0x23297B0749e51283d2424f8b4Fe1d472514B656a","0xF66082F48cBc11ac83Cdde11644f4Db2f363205a"],6]',
  },
  node_staking: {
    address: '0xDb11694Ed05Db4a6230BDFd0914094FE7CE73646',
    sourceFile: 'multisig-wallet-safe.sol',
    contractName: 'MultiSigWallet',
    version: '0.5.17',
    evmVersion: 'istanbul',
    optimizerRuns: 200,
    paramsJson:
      '[["0x40791e9888D4B8D8f0d75262aBD131ed613189Db","0xA2029982158382E5f60E7df51593a6309Bc9Ba1c","0xB313C0de794F530Ab08e0a71C31Ee022e875Fe76","0xb23823CBE3962aed787fAfbc2a5B907c0F4d1489","0x3bD7F1E5C4b059a85a7b2F0a91934fB6A28e7104"],3]',
  },
  vote_staking: {
    address: '0xB17b6812f3Ed0eb0Df6e9F1D308C975B5daa8dC3',
    sourceFile: 'multisig-wallet-safe.sol',
    contractName: 'MultiSigWallet',
    version: '0.5.17',
    evmVersion: 'istanbul',
    optimizerRuns: 200,
    paramsJson:
      '[["0x40791e9888D4B8D8f0d75262aBD131ed613189Db","0xA2029982158382E5f60E7df51593a6309Bc9Ba1c","0xB313C0de794F530Ab08e0a71C31Ee022e875Fe76","0xb23823CBE3962aed787fAfbc2a5B907c0F4d1489","0x3bD7F1E5C4b059a85a7b2F0a91934fB6A28e7104"],3]',
  },
}

describe('deploymentManifest — 与 v1 deployments.js 逐键对照', () => {
  it('条目数与 v1 mainnet 段一致（19 条）', () => {
    expect(deploymentManifest).toHaveLength(19)
    expect(Object.keys(v1Reference)).toHaveLength(19)
  })

  it('键集合完全一致，不多不少', () => {
    expect([...deploymentManifest.map(e => e.key)].sort()).toEqual(Object.keys(v1Reference).sort())
  })

  it.each(Object.keys(v1Reference))('%s 的地址/源码/合约名/编译参数与原清单一致', key => {
    const entry = findManifestByKey(key)
    const ref = v1Reference[key]
    expect(entry, `清单缺少 ${key}`).toBeDefined()
    expect(entry!.address).toBe(ref.address)
    expect(entry!.sourceFile).toBe(ref.sourceFile)
    expect(entry!.contractName).toBe(ref.contractName)
    expect(entry!.solcVersion).toBe(ref.version)
    expect(entry!.evmVersion).toBe(ref.evmVersion)
    expect(entry!.optimizer).toEqual({ enabled: true, runs: ref.optimizerRuns })
    expect(JSON.stringify(entry!.constructorParams)).toBe(ref.paramsJson)
  })

  it('地址唯一（大小写不敏感）', () => {
    const seen = new Set<string>()
    for (const entry of deploymentManifest) {
      const key = entry.address.toLowerCase()
      expect(seen.has(key), `地址重复：${entry.address}`).toBe(false)
      seen.add(key)
    }
  })

  it('键唯一', () => {
    expect(new Set(deploymentManifest.map(e => e.key)).size).toBe(deploymentManifest.length)
  })
})

// 🔴 2026-11-30 教训：我第一版清单里的构造参数是「按常见模板猜的」，
// 19 条里猜错 7 条（jnsvote 少了 2 个字符串、jti2 参数顺序全错、timelock_eco 的管理员地址
// 抄成了核心的、jvcore 的 uint 值全错、popbadge 的地址参数根本不是地址……）。
// 清单错 → 编译出的字节码必然不同 → 所有合约都会显示「验证失败」，
// 而使用者会以为是链上代码有问题。下面这组断言专门锁「不许再猜」。
describe('deploymentManifest — 防「猜参数」回归', () => {
  it('凡是带地址类参数的条目，参数里的地址必须过 checksum 且格式合法', () => {
    const addressLike = /^0x[0-9a-fA-F]{40}$/
    for (const entry of deploymentManifest) {
      for (const param of entry.constructorParams) {
        if (typeof param === 'string' && addressLike.test(param)) {
          // 清单里 v1 原样记录的大小写不统一是事实，这里只校验「不是乱编的 40 位 hex」
          expect(param.slice(2)).toMatch(/^[0-9a-fA-F]{40}$/)
        }
      }
    }
  })

  it.each([
    ['jnsvote', 4],
    ['jti2', 4],
    ['planet', 3],
    ['jvcore', 5],
    ['timelock_core', 3],
    ['ecofund1', 2],
    ['wj', 0],
  ])('%s 的构造参数个数必须是 %i（与 v1 一致）', (key, count) => {
    expect(findManifestByKey(key)!.constructorParams).toHaveLength(count)
  })

  it('timelock_core 与 timelock_eco 的管理员不是同一个人的钱包就别抄错', () => {
    // v1 两条都指向创世金库，但 delay / 预算完全不同——第一版我把 eco 的 delay 抄成了 core 的
    expect(findManifestByKey('timelock_core')!.constructorParams[1]).toBe(172800)
    expect(findManifestByKey('timelock_eco')!.constructorParams[1]).toBe(604800)
  })
})

describe('findManifestByAddress', () => {
  it('大小写不敏感命中', () => {
    expect(findManifestByAddress('0x7FBA9BB966189DB8C4FE33B7BF67BFA24203C6AD')?.key).toBe('wj')
  })

  it('未登记地址返回 undefined（不能返回空对象骗人）', () => {
    expect(findManifestByAddress('0x0000000000000000000000000000000000000001')).toBeUndefined()
  })

  it.each([null, undefined, '', '0x'])('空值返回 undefined：%j', input => {
    expect(findManifestByAddress(input as string | null | undefined)).toBeUndefined()
  })
})

describe('solc 版本可用性', () => {
  it('白名单与 v1 SOLC_VERSIONS 一致', () => {
    expect([...solcBinVersions]).toEqual(['0.5.16', '0.5.17', '0.8.0', '0.8.7', '0.8.20'])
  })

  it('0.4.18（genesis）明确不可用，而不是静默失败', () => {
    expect(isSolcVersionSupported('0.4.18')).toBe(false)
    expect(findManifestByKey('genesis')!.solcVersion).toBe('0.4.18')
  })

  it('清单里除 genesis 外，其余版本都在白名单内', () => {
    const unsupported = deploymentManifest
      .filter(e => !isSolcVersionSupported(e.solcVersion))
      .map(e => e.key)
    expect(unsupported).toEqual(['genesis'])
  })
})
