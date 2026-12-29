// Model families are independent of the price list. New native versions can
// contribute usage before we have a price for them.
const families = new Map([
  ['Codex', /^(?:openai\/)?(?:(?:gpt|chatgpt)-?\d[\w.-]*|o\d+[\w.-]*|codex(?:-[\w.-]+)?)$/],
  ['Claude Code', /^(?:anthropic\/)?claude-(?:opus|sonnet|haiku|\d+)(?:[.-][\w.-]+)?(?:@\d{8})?(?:\[1m\])?$/],
  ['Gemini CLI', /^(?:google\/|models\/)?gemini-(?:\d+|pro|flash|ultra|nano)(?:[.-][\w.-]+)?$/],
])

const names = new Map([...families.keys()].map(tool => [tool.toLowerCase(), tool]))
names.set('claude', 'Claude Code')
names.set('gemini', 'Gemini CLI')

export function canonicalTool(name) {
  return names.get(name.toLowerCase())
}

// Never turn line breaks, invisible characters or clipped paths into a
// supported model name. Preserve ordinary model labels for the raw readers.
const printable = (value, limit) => typeof value === 'string' && value.length <= limit &&
  !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)

export function logModel(value) {
  return printable(value, 160) && value.trim() ? value.trim() : 'Unknown'
}

export function isNativeModel({ tool, model }) {
  const family = families.get(tool)
  return !!family && printable(model, 256) &&
    family.test(model.trim().toLowerCase().replace(/[ _]+/g, '-'))
}
