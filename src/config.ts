/** `worlds.cortico-world-sourcecode` configuration and WebUI schema. */

export interface SourcecodeConfigSection {
  enabled: boolean;
  rootsText: string;
  scanDepth: number;
  autoReconcile: boolean;
  gitTimeoutSec: number;
  syncScriptPath: string;
  allowWrite: boolean;
  allowDestructive: boolean;
  allowAutoWrite: boolean;
  allowDeleteUnmanaged: boolean;
  /** Kept for backward compatibility with old config; never grants permission by itself. */
  allowWriteCommands?: boolean;
  /** Kept for backward compatibility with old config; never grants permission by itself. */
  allowDestructiveCommands?: boolean;
}

export const DEFAULT_ROOTS = 'E:\\sourcecode';

export const SOURCECODE_DEFAULTS: SourcecodeConfigSection = {
  enabled: false,
  rootsText: DEFAULT_ROOTS,
  scanDepth: 2,
  autoReconcile: true,
  gitTimeoutSec: 30,
  syncScriptPath: '',
  allowWrite: false,
  allowDestructive: false,
  allowAutoWrite: false,
  allowDeleteUnmanaged: false,
  allowWriteCommands: false,
  allowDestructiveCommands: false,
};

const WORLD = 'cortico-world-sourcecode';

export const SOURCECODE_CONFIG_GROUP = {
  id: `world:${WORLD}`,
  owner: `world:${WORLD}`,
  schema: {
    type: 'object',
    title: '源码仓库管理',
    properties: {
      [`worlds.${WORLD}.rootsText`]: {
        type: 'string',
        title: '源码根目录',
        description: '每行一个根目录，默认 E:\\sourcecode；所有路径操作严格限制在根目录内。',
        'x-hot': true,
      },
      [`worlds.${WORLD}.scanDepth`]: {
        type: 'integer',
        minimum: 1,
        maximum: 5,
        title: '扫描深度',
        description: '仓库扫描深度，默认 2。',
        'x-hot': true,
      },
      [`worlds.${WORLD}.allowWrite`]: {
        type: 'boolean',
        title: '允许写入（默认关）',
        description: '开启后才允许克隆、写入、更新和 git/gh 写命令；每次调用仍需 confirm=true。',
        'x-hot': true,
      },
      [`worlds.${WORLD}.allowDestructive`]: {
        type: 'boolean',
        title: '允许破坏性操作（默认关）',
        description: '开启后才允许删除仓库、reset --hard、push --force、clean 等；需额外 confirm=true。',
        'x-hot': true,
      },
      [`worlds.${WORLD}.allowAutoWrite`]: {
        type: 'boolean',
        title: '允许批量自动写入（默认关）',
        description: '开启后 sourcecode_sync 可批量更新多个仓库；跳过 dirty 仓库。',
        'x-hot': true,
      },
      [`worlds.${WORLD}.autoReconcile`]: {
        type: 'boolean',
        title: '启动时只读扫描',
        description: '挂载时统计根目录与仓库数，不执行任何写操作。',
        'x-hot': true,
      },
      [`worlds.${WORLD}.gitTimeoutSec`]: {
        type: 'integer',
        minimum: 5,
        maximum: 600,
        title: 'git/gh 超时（秒）',
        description: '单条命令超时，默认 30 秒。',
        'x-hot': true,
      },
    },
  },
};
