import { type Settings, type Override, requireValue, MarketError } from '../model.ts'
import { GitTree, branchHead } from './git.ts'
import { schema, parseJson, slugPattern } from '../verify/inputs.ts'

export async function governance(settings: Settings) {
  try {
    const commit = await branchHead(settings.governanceRepo, settings.governanceRef)
    const tree = await GitTree.open(settings.governanceRepo, commit, ['overrides'])
    const overrides = new Map<string, Override>()
    const files = tree.paths('overrides')
    requireValue(files.length > 0, 'missing_governance')
    for (const file of files) {
      const path = 'overrides/' + file
      if (
        file === '.gitkeep' &&
        tree.files.get(path)?.mode === '100644' &&
        tree.files.get(path)?.size === 0
      )
        continue
      const id = file.replace(/\.json$/, '')
      requireValue(
        file === id + '.json' &&
          id.split('/').length === 3 &&
          id.split('/').every((v) => slugPattern.test(v)),
        'invalid_override',
      )
      const rule = schema<Override>('override', parseJson(await tree.read(path), path), path)
      requireValue(rule.id === id, 'invalid_override', path, '/id')
      overrides.set(id, rule)
    }
    return { commit, overrides }
  } catch (error) {
    if (error instanceof MarketError && error.code === 'invalid_override') throw error
    throw new MarketError('governance_unavailable', 'overrides.json')
  }
}
