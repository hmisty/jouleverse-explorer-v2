import { encodeAbiParameters, encodeEventTopics, parseAbi, type Abi, type Log } from 'viem'
import type { ToolboxContract } from '../../src/contracts/toolbox'

/** 事件面板用例的共用夹具：一个只有 Transfer/Approval 两个事件的极简合约 */
export const EVENT_ABI = parseAbi([
  'event Transfer(address indexed from, address indexed to, uint256 value)',
  'event Approval(address indexed owner, address indexed spender, uint256 value)',
]) as Abi

export function makeContract(): ToolboxContract {
  return {
    key: 'fixture-events',
    name: '夹具合约',
    tag: '事件面板用例专用',
    icon: '🧪',
    address: '0x7fba9BB966189Db8C4fE33B7bf67Bfa24203c6AD',
    abi: EVENT_ABI,
    category: 'eco',
  }
}

export function transferLog(
  blockNumber: bigint,
  from: `0x${string}`,
  to: `0x${string}`,
  value: bigint,
): Log {
  const topics = encodeEventTopics({
    abi: EVENT_ABI,
    eventName: 'Transfer',
    args: { from, to },
  } as never) as [`0x${string}`, ...`0x${string}`[]]
  return {
    address: '0x7fba9BB966189Db8C4fE33B7bf67Bfa24203c6AD',
    topics,
    data: encodeAbiParameters([{ type: 'uint256' }], [value]),
    blockNumber,
    transactionHash: `0x${blockNumber.toString(16).padStart(64, '0')}` as `0x${string}`,
    transactionIndex: 0,
    blockHash: `0x${'cd'.repeat(32)}`,
    logIndex: 0,
    removed: false,
  } as unknown as Log
}
