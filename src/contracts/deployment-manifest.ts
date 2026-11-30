// 合约部署清单（v1 `scripts/misc/deployments.js` 的 mainnet 段，逐条移植）
//
// 用途：合约验证需要「当时用什么编译器版本 / evmVersion / optimizer / 构造参数」才能复现
// 出与链上一致的字节码。这些信息只存在于部署清单里，链上没有。
//
// ⚠️ 移植口径（2026-11-30 核对）：
// - v1 的 `deployments` 只有 `mainnet` 一个网络键，无 testnet 段，故此处不设网络维度。
// - v1 里 `src` 指 `app/scripts/contracts/<src>`，v2 已原样拷到 `public/contracts/<src>`。
// - 源文件为「已 flatten」的版本（v1 本来就是这么发编译任务的：单文件、无 import）。
// - `solcVersion` 必须是 solc-bin 存在的版本；`0.4.18` 在 v1 里被注释掉（"暂时无法支持"），
//   但 `genesis`（创世金库，0.5.17 多签之前的旧合约）确实用 0.4.18 编译。
//   该入口保留，验证时明确报「编译器不可用」而不是静默跳过。

export type EvmVersion = 'byzantium' | 'istanbul' | 'berlin' | 'london' | 'paris' | 'shanghai'

export interface SolcOptimizer {
  enabled: boolean
  runs: number
}

export interface DeploymentManifestEntry {
  /** 清单键（与 v1 deployments.js 的键一致） */
  key: string
  /** 中文标签，v1 `tag` */
  tag: string
  /** 链上地址 */
  address: `0x${string}`
  /** 源码文件名（位于 public/contracts/） */
  sourceFile: string
  /** 源码里的合约名（单文件内可能有多个合约，必须指明） */
  contractName: string
  solcVersion: string
  evmVersion: EvmVersion
  optimizer: SolcOptimizer
  /** 构造函数参数（v1 `solc.params`），仅用于展示，不参与字节码比对 */
  constructorParams: readonly unknown[]
}

export const deploymentManifest: readonly DeploymentManifestEntry[] = Object.freeze([
  {
    key: 'airdrop',
    tag: 'JTI 空投合约',
    address: '0xdA143f617808Db2E223a643104CCEB91Ec6E1C35',
    sourceFile: 'jti_airdrop.sol',
    contractName: 'JTIAirdrop',
    solcVersion: '0.8.7',
    evmVersion: 'istanbul',
    optimizer: { enabled: true, runs: 200 },
    constructorParams: ['0x826971d988d7d86Fdc9062A3f63E7b18D32Bc8EB', '17000000000000000'],
  },
  {
    key: 'cryptojunks',
    tag: 'CryptoJunks 合约',
    address: '0x1b1d15726d64c5027b627138f2bf051cc1EF2680',
    sourceFile: 'cryptojunks.sol',
    contractName: 'CryptoJunks',
    solcVersion: '0.8.0',
    evmVersion: 'istanbul',
    optimizer: { enabled: true, runs: 200 },
    constructorParams: ['CryptoJunks', 'JUNK'],
  },
  {
    key: 'flyingj',
    tag: '飞翔的 J 合约',
    address: '0x045B997B5E05DF9795985aB9e6720d94557255BE',
    sourceFile: 'flyingj.sol',
    contractName: 'FlyingJ',
    solcVersion: '0.8.0',
    evmVersion: 'istanbul',
    optimizer: { enabled: true, runs: 200 },
    constructorParams: ['Flying J', 'FLYING-J'],
  },
  {
    key: 'jns',
    tag: 'JNS 合约',
    address: '0xf8AbF36Bb2dc525b1E566d6B42F6Fd1BB2035b89',
    sourceFile: 'jns.sol',
    contractName: 'JNS',
    solcVersion: '0.8.0',
    evmVersion: 'istanbul',
    optimizer: { enabled: true, runs: 200 },
    constructorParams: ['J Name Service', 'JNS'],
  },
  {
    key: 'jnsdaov',
    tag: 'JNSDAO 加 V',
    address: '0x9F57e77585E05CA7Def98f3171F448Fc8eb13A83',
    sourceFile: 'jnsdao_v.sol',
    contractName: 'JNSDAOV',
    solcVersion: '0.8.0',
    evmVersion: 'istanbul',
    optimizer: { enabled: true, runs: 200 },
    constructorParams: ['JNSDAO V', 'JNSDAO-V'],
  },
  {
    key: 'jnsvote',
    tag: 'JNS 投票合约',
    address: '0xEf1f38e95dd7F4FB564535F9317ecB3Bd419DA50',
    sourceFile: 'jns_vote.sol',
    contractName: 'JNSVote',
    solcVersion: '0.8.7',
    evmVersion: 'istanbul',
    optimizer: { enabled: true, runs: 200 },
    constructorParams: ['JNS Vote', 'JNSVote', '0xf8AbF36Bb2dc525b1E566d6B42F6Fd1BB2035b89', '0x826971d988d7d86Fdc9062A3f63E7b18D32Bc8EB'],
  },
  {
    key: 'jti',
    tag: 'JTI 标识 V1',
    address: '0x826971d988d7d86Fdc9062A3f63E7b18D32Bc8EB',
    sourceFile: 'jti.sol',
    contractName: 'JTI',
    solcVersion: '0.8.0',
    evmVersion: 'istanbul',
    optimizer: { enabled: true, runs: 200 },
    constructorParams: ['J Trusted Identity', 'JTI'],
  },
  {
    key: 'jti2',
    tag: 'JTI 标识 V2',
    address: '0x7e722837Ff19BE2687c2089DBf70D064fB9622AE',
    sourceFile: 'jti2_identity.sol',
    contractName: 'Identity',
    solcVersion: '0.8.0',
    evmVersion: 'istanbul',
    optimizer: { enabled: true, runs: 200 },
    constructorParams: [
      'J Trusted Identity',
      'JTI',
      '0x77136ef358f55E20E7d51259fa47D3D68C9324db',
      '0x9c100856f5C60a3ec87Aa408567304DB2AfC241F',
    ],
  },
  {
    key: 'planet',
    tag: '星球',
    address: '0x9c100856f5C60a3ec87Aa408567304DB2AfC241F',
    sourceFile: 'jti2_planet.sol',
    contractName: 'Planet',
    solcVersion: '0.8.0',
    evmVersion: 'istanbul',
    optimizer: { enabled: true, runs: 200 },
    constructorParams: ['Planet', 'Planet', '0x77136ef358f55E20E7d51259fa47D3D68C9324db'],
  },
  {
    key: 'jvcore',
    tag: 'Core 身份标识',
    address: '0x8d214415b9c5F5E4Cf4CbCfb4a5DEd47fb516392',
    sourceFile: 'JVCore_flattened.sol',
    contractName: 'JVCore',
    solcVersion: '0.8.20',
    evmVersion: 'istanbul',
    optimizer: { enabled: true, runs: 200 },
    constructorParams: ['JVCore', 'JVC', 2592000, 86400, '0xCb1429da13cE40e75519148e796C6D58dD6b1a8E'],
  },
  {
    key: 'popbadge',
    tag: 'Core 签到徽章',
    address: '0xCb1429da13cE40e75519148e796C6D58dD6b1a8E',
    sourceFile: 'POPBadge_flattened.sol',
    contractName: 'POPBadge',
    solcVersion: '0.8.20',
    evmVersion: 'istanbul',
    optimizer: { enabled: true, runs: 200 },
    constructorParams: ['POPBadge', 'POP'],
  },
  {
    key: 'redpacket',
    tag: '红包',
    address: '0x0dc46592ACf76e149B108BDe2E56D8429a2D6046',
    sourceFile: 'redpacket.sol',
    contractName: 'RedPacketJoule',
    solcVersion: '0.8.0',
    evmVersion: 'istanbul',
    optimizer: { enabled: true, runs: 200 },
    constructorParams: ['0x7fba9BB966189Db8C4fE33B7bf67Bfa24203c6AD', '0x826971d988d7d86Fdc9062A3f63E7b18D32Bc8EB'],
  },
  {
    key: 'timelock_core',
    tag: '核心时间锁',
    address: '0x628beb88dD440A8c5e4cC89Ab33a041f521e4323',
    sourceFile: 'Timelock.sol',
    contractName: 'Timelock',
    solcVersion: '0.5.16',
    evmVersion: 'istanbul',
    optimizer: { enabled: true, runs: 200 },
    constructorParams: ['0x3B717119878E2db1AA7df46F5AdcF9766A01706F', 172800, '12000000000000000000000000'],
  },
  {
    key: 'timelock_eco',
    tag: '生态时间锁',
    address: '0xbb6b53Fadf85B73258cb6A54F1343Ac4D5F99773',
    sourceFile: 'Timelock.sol',
    contractName: 'Timelock',
    solcVersion: '0.5.16',
    evmVersion: 'istanbul',
    optimizer: { enabled: true, runs: 200 },
    constructorParams: ['0x3B717119878E2db1AA7df46F5AdcF9766A01706F', 604800, '48000000000000000000000000'],
  },
  {
    key: 'wj',
    tag: 'Wrapped Joule',
    address: '0x7fba9BB966189Db8C4fE33B7bf67Bfa24203c6AD',
    sourceFile: 'WJ.sol',
    contractName: 'WJ',
    solcVersion: '0.8.0',
    evmVersion: 'istanbul',
    optimizer: { enabled: true, runs: 200 },
    constructorParams: [],
  },
  {
    // ⚠️ v1 的 solc 表里没有 0.4.18（注释掉写着「暂时无法支持」），这份合约在 v1 里
    // 从未被真正验证过。此处保留清单事实，验证时会明确报「编译器版本不可用」。
    key: 'genesis',
    tag: '创世金库',
    address: '0x3B717119878E2db1AA7df46F5AdcF9766A01706F',
    sourceFile: 'multisig-wallet.sol',
    contractName: 'MultiSigWalletWithDailyLimit',
    solcVersion: '0.4.18',
    evmVersion: 'byzantium',
    optimizer: { enabled: true, runs: 200 },
    constructorParams: [
      [
        '0x40791e9888D4B8D8f0d75262aBD131ed613189Db',
        '0xa2029982158382e5f60e7df51593a6309bc9ba1c',
        '0xB313C0de794F530Ab08e0a71C31Ee022e875Fe76',
      ],
      '2',
      '100000000000000000',
    ],
  },
  {
    key: 'ecofund1',
    tag: '生态基金 1 号',
    address: '0x50fe8f7cf122CFa689A634510C1b869E790f9760',
    sourceFile: 'multisig-wallet-safe.sol',
    contractName: 'MultiSigWallet',
    solcVersion: '0.5.17',
    evmVersion: 'istanbul',
    optimizer: { enabled: true, runs: 200 },
    constructorParams: [
      [
        '0xc605e8c7E45410e598F835BE5E3e27a3Ed9c39Dd',
        '0x12a8AB14fe18b464f2286470a85223efcec52ad9',
        '0xEDaD6273b53A38f827407A43AfFf71B1F8dd3a22',
        '0x77aafda98de6485419b3bc367216e6abb220efdc',
        '0xe5762924C843269E6E3F39F621D6e7127f95eEA2',
        '0x23297B0749e51283d2424f8b4Fe1d472514B656a',
        '0xF66082F48cBc11ac83Cdde11644f4Db2f363205a',
      ],
      6,
    ],
  },
  {
    key: 'node_staking',
    tag: '节点 PoS 质押',
    address: '0xDb11694Ed05Db4a6230BDFd0914094FE7CE73646',
    sourceFile: 'multisig-wallet-safe.sol',
    contractName: 'MultiSigWallet',
    solcVersion: '0.5.17',
    evmVersion: 'istanbul',
    optimizer: { enabled: true, runs: 200 },
    constructorParams: [
      [
        '0x40791e9888D4B8D8f0d75262aBD131ed613189Db',
        '0xA2029982158382E5f60E7df51593a6309Bc9Ba1c',
        '0xB313C0de794F530Ab08e0a71C31Ee022e875Fe76',
        '0xb23823CBE3962aed787fAfbc2a5B907c0F4d1489',
        '0x3bD7F1E5C4b059a85a7b2F0a91934fB6A28e7104',
      ],
      3,
    ],
  },
  {
    key: 'vote_staking',
    tag: '投票权 PoS 质押',
    address: '0xB17b6812f3Ed0eb0Df6e9F1D308C975B5daa8dC3',
    sourceFile: 'multisig-wallet-safe.sol',
    contractName: 'MultiSigWallet',
    solcVersion: '0.5.17',
    evmVersion: 'istanbul',
    optimizer: { enabled: true, runs: 200 },
    constructorParams: [
      [
        '0x40791e9888D4B8D8f0d75262aBD131ed613189Db',
        '0xA2029982158382E5f60E7df51593a6309Bc9Ba1c',
        '0xB313C0de794F530Ab08e0a71C31Ee022e875Fe76',
        '0xb23823CBE3962aed787fAfbc2a5B907c0F4d1489',
        '0x3bD7F1E5C4b059a85a7b2F0a91934fB6A28e7104',
      ],
      3,
    ],
  },
])

/** 按地址查清单（大小写不敏感）。链上地址与清单地址大小写常不一致，必须归一。 */
export function findManifestByAddress(address: string | undefined | null): DeploymentManifestEntry | undefined {
  if (!address) return undefined
  const target = address.toLowerCase()
  return deploymentManifest.find(entry => entry.address.toLowerCase() === target)
}

/** 按清单键查。 */
export function findManifestByKey(key: string): DeploymentManifestEntry | undefined {
  return deploymentManifest.find(entry => entry.key === key)
}

/** 该版本能否载入编译器（v1 的 SOLC_VERSIONS 白名单为 5 个版本）。 */
export const solcBinVersions: readonly string[] = Object.freeze([
  '0.5.16',
  '0.5.17',
  '0.8.0',
  '0.8.7',
  '0.8.20',
])

export function isSolcVersionSupported(version: string): boolean {
  return solcBinVersions.includes(version)
}
