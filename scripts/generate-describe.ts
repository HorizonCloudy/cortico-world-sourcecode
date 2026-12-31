/** Generate describe.json from TOOL_DECLS so the manifest stays in sync. */
import { writeFileSync } from 'node:fs';
import { TOOL_DECLS } from '../src/tools.ts';

const out = {
  tools: TOOL_DECLS.map(({ name, description, parameters, tags, summary }) => ({
    name, description, parameters, tags, summary,
  })),
  events: [],
};
writeFileSync(new URL('../describe.json', import.meta.url), JSON.stringify(out, null, 2) + '\n', 'utf8');
console.log(`describe.json: ${out.tools.length} tools`);
