import { type Entry, type Item, requireValue } from '../model.ts'
import type { SourceTree } from '../sources/tree.ts'
import { utf8 } from '../verify/inputs.ts'

export async function idea(
  tree: SourceTree,
  dir: string,
  entry: Entry,
): Promise<Extract<Item, { kind: 'idea' }>['data']> {
  const target = entry.target
  requireValue('mode' in target, 'invalid_idea')
  if (target.mode === 'registered') return target
  requireValue(
    target.files.en !== target.files['zh-CN'],
    'duplicate_translation',
    'market.json',
    '/target/files',
  )
  async function read(name: string) {
    const path = dir + '/' + name
    requireValue(/\.(md|txt)$/.test(name), 'invalid_draft_path', path)
    const text = utf8(await tree.read(path, 256000), path)
    requireValue(
      text.trim().length &&
        [...text].length <= 64000 &&
        !/[\u0001-\u0008\u000b\u000c\u000e-\u001f]|<\/?[a-z][^>]*>/i.test(text),
      'invalid_draft',
      path,
    )
    return text
  }
  return {
    mode: 'draft',
    text: { en: await read(target.files.en), 'zh-CN': await read(target.files['zh-CN']) },
  }
}
