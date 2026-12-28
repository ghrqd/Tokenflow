// Model families are independent of the price list. New native versions can
// contribute usage before we have a price for them.
const families = new Map([
  ['Codex', /^(?:openai\/)?(?:(?:gpt|chatgpt)-?\d[\w.-]*|o\d+[\w.-]*|codex(?:-[\w.-]+)?)$/],
  ['Claude Code', /^(?:anthropic\/)?claude-(?:opus|sonnet|haiku|\d+)(?:[.-][\w.@-]+)?(?:\[1m\])?$/],
  ['Gemini CLI', /^(?:google\/|models\/)?gemini-(?:\d+|pro|flash|ultra|nano)(?:[.-][\w.-]+)?$/],
])

const names = new Map([...families.keys()].map(tool => [tool.toLowerCase(), tool]))
names.set('claude', 'Claude Code')
names.set('gemini', 'Gemini CLI')

export function canonicalTool(name) {
  return names.get(name.toLowerCase())
}

export function isNativeModel({ tool, model }) {
  const family = families.get(tool)
  return !!family && typeof model === 'string' &&
    family.test(model.trim().toLowerCase().replace(/[\s_]+/g, '-'))
}
