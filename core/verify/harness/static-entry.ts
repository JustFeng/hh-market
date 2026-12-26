// Adapted from hi harness. See NOTICE.md for source files, changes and license.
import type { AnyNode as Node, Program } from 'acorn'
export function staticManifest(program: Program, name: string, kind?: string) {
  const bindings = new Map<string, Node>()
  let definition: Node | undefined
  let forwarded = false
  for (const statement of program.body) {
    const decl = statement.type === 'ExportNamedDeclaration' ? statement.declaration : statement
    if (decl?.type === 'VariableDeclaration') {
      for (const { id, init } of decl.declarations) {
        if (id.type !== 'Identifier' || !init) continue
        bindings.set(id.name, init)
        if (statement.type === 'ExportNamedDeclaration' && id.name === name) definition = init
      }
    }
    if (statement.type === 'ExportDefaultDeclaration' && name === 'default')
      definition = statement.declaration
    if (statement.type === 'ExportNamedDeclaration') {
      for (const { exported, local } of statement.specifiers)
        if (exported.type === 'Identifier' && exported.name === name) definition = local
    }
    if (statement.type === 'ExportAllDeclaration') forwarded = true
    if (
      statement.type === 'ExpressionStatement' &&
      statement.expression.type === 'AssignmentExpression'
    ) {
      const { left, right } = statement.expression
      if (left.type !== 'MemberExpression' || left.property.type !== 'Identifier') continue
      if (
        left.object.type === 'Identifier' &&
        left.object.name === 'module' &&
        left.property.name === 'exports'
      ) {
        if (name === 'default') definition = right
        else if (right.type === 'ObjectExpression') definition = fields(right)?.get(name)
      }
      if (
        left.property.name === name &&
        ((left.object.type === 'Identifier' && left.object.name === 'exports') ||
          (left.object.type === 'MemberExpression' &&
            left.object.object.type === 'Identifier' &&
            left.object.object.name === 'module' &&
            left.object.property.type === 'Identifier' &&
            left.object.property.name === 'exports'))
      )
        definition = right
    }
  }
  if (!definition) {
    if (forwarded && name !== 'default') return
    throw new Error('Missing plugin export: ' + name)
  }
  function resolve(node: Node | undefined): Node | undefined {
    const seen = new Set<Node>()
    while (node?.type === 'Identifier') {
      if (seen.has(node)) return
      seen.add(node)
      node = bindings.get(node.name)
    }
    return node
  }
  function fields(node: Node | undefined) {
    if (node?.type !== 'ObjectExpression') return
    const properties = new Map<string, Node>()
    for (const field of node.properties) {
      if (field.type !== 'Property' || field.computed || field.kind !== 'init') return
      const key = field.key
      if (key.type === 'Identifier' || key.type === 'Literal') {
        const name = key.type === 'Identifier' ? key.name : String(key.value)
        if (properties.has(name) || name === '__proto__') return
        properties.set(name, field.value)
      } else return
    }
    return properties
  }
  // Limit recursive expansion of references in generated JavaScript.
  let budget = 4096
  function literal(input: Node, depth: number): unknown {
    if (depth > 32 || --budget < 0) return
    const node = resolve(input)
    if (node?.type === 'Literal') return node.value
    if (node?.type === 'ArrayExpression') {
      const items = []
      for (const child of node.elements) {
        const item = child && literal(child, depth + 1)
        if (item === undefined) return
        items.push(item)
      }
      return items
    }
    const entries = fields(node)
    if (!entries) return
    const value: Record<string, unknown> = Object.create(null)
    for (const [key, child] of entries) {
      const item = literal(child, depth + 1)
      if (item === undefined) return
      value[key] = item
    }
    return value
  }

  let plugin = resolve(definition)
  if (plugin?.type === 'CallExpression') {
    const call = plugin
    if (
      call.callee.type === 'Identifier' &&
      ['defineChannel', 'defineExtension'].includes(call.callee.name)
    )
      plugin = resolve(call.arguments[0])
  }
  if (plugin?.type === 'Literal') throw new Error('Expected a plugin definition')
  const properties = fields(plugin)
  if (!properties) return
  const manifest = properties.get('manifest')
  const key = kind === 'channel' && !properties.has('create') ? 'setup' : 'create'
  if (!properties.has(key) || resolve(properties.get(key))?.type === 'Literal')
    throw new Error('Missing plugin factory: ' + key)
  if (!manifest) throw new Error('Missing plugin manifest')
  return literal(manifest, 0)
}
