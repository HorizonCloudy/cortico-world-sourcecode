/** Package entry: the default export is the `WorldDefinition`. */
import { SOURCECODE_DEFAULTS, type SourcecodeConfigSection } from './config.ts';
import { TOOL_DECLS } from './tools.ts';
import { SourcecodeWorld } from './world.ts';

export const SOURCECODE_WORLD = {
  id: 'cortico-world-sourcecode',
  label: 'Sourcecode Repos',
  defaults: (): SourcecodeConfigSection => ({ ...SOURCECODE_DEFAULTS }),
  create: (ctx: { cfg: SourcecodeConfigSection }) => new SourcecodeWorld(ctx.cfg),
  describe: {
    tools: TOOL_DECLS.map(({ name, description, parameters, tags, summary }) => ({
      name, description, parameters, tags, summary,
    })),
    events: [],
  },
};

export default SOURCECODE_WORLD;
export { SOURCECODE_DEFAULTS, SOURCECODE_CONFIG_GROUP } from './config.ts';
export { SourcecodeWorld } from './world.ts';
