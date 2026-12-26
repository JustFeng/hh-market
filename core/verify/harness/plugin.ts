// Adapted from hi harness. See NOTICE.md for source files, changes and license.
import { z } from 'zod'
import { pluginLocaleTagSchema, pluginDisplayLocalizationSchema } from './localization.ts'
const pluginPermissionsSchema = z
  .array(z.string())
  .min(1)
  .max(32)
  .refine((values) => new Set(values).size === values.length)
const id = z.string().regex(/^[a-z][a-z0-9-]{0,63}$/)
const assetPath = z
  .string()
  .regex(/^[a-zA-Z0-9_/-]+(?:\.[a-zA-Z0-9_-]+)*$/)
  .refine((path) => path.split('/').every((part) => part !== '' && part !== '.' && part !== '..'))
const capability = z.enum([
  'hooks:listen',
  'tools:register',
  'events:read',
  'channels:deliver',
  'channels:invoke',
  'channels:manage',
  'ideas:register',
  'http:register',
  'conversation:push',
  'prompt:transform',
  'storage:read',
  'storage:write',
  'storage:intercept',
  'secrets:manage',
])
const ui = z
  .strictObject({
    contractVersion: z.literal(1),
    defaultLocale: pluginLocaleTagSchema.optional(),
    entries: z
      .strictObject({
        desktop: assetPath.optional(),
        ios: assetPath.optional(),
        android: assetPath.optional(),
      })
      .refine((entries) => Object.keys(entries).length > 0),
    files: z
      .array(z.strictObject({ path: assetPath, sha256: z.string().regex(/^[a-f0-9]{64}$/) }))
      .min(1)
      .max(256),
    contributions: z
      .array(
        z.strictObject({
          id,
          label: z.string().min(1).max(100),
          labels: z.record(pluginLocaleTagSchema, z.string().max(100)).optional(),
          kind: z.enum(['page', 'slot']),
          target: z.string().regex(/^[a-z][a-z0-9.-]{0,100}$/),
          mode: z.enum(['append', 'replace']),
          replaces: z
            .string()
            .regex(/^[a-z][a-z0-9.:-]{0,150}$/)
            .optional(),
          layout: z.enum(['document', 'workspace']).optional(),
          icon: assetPath.optional(),
          order: z.number().int().min(-1000).max(1000).optional(),
        }),
      )
      .max(32),
  })
  .superRefine((value, context) => {
    if (
      Object.values(value.entries).some(
        (entry) => !value.files.some((file) => file.path === entry),
      ) ||
      new Set(value.files.map((file) => file.path)).size !== value.files.length ||
      new Set(value.contributions.map((item) => item.id)).size !== value.contributions.length ||
      (!value.defaultLocale && value.contributions.some((item) => item.labels)) ||
      value.contributions.some(
        (item) =>
          item.icon &&
          !['ideas', 'apps', 'link', 'puzzle'].includes(item.icon) &&
          !value.files.some((file) => file.path === item.icon),
      ) ||
      value.contributions.some((item) => (item.mode === 'replace') !== Boolean(item.replaces))
    )
      context.addIssue({
        code: 'custom',
        message: 'Invalid UI entry, contributions or resource allowlist',
      })
  })
const manifest = z.strictObject({
  id,
  kind: z.enum(['extension', 'channel', 'decision', 'agent-definition', 'runtime', 'storage']),
  version: z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/),
  contractVersion: z.number().int().positive(),
  implementation: z.enum(['implemented', 'experimental', 'scaffold']),
  capabilities: z.array(capability).optional(),
  name: z.string().min(1).max(100).optional(),
  description: z.string().max(1000).optional(),
  localization: pluginDisplayLocalizationSchema.optional(),
  ui: ui.optional(),
})
const packageUi = ui.refine(
  ({ entries, contributions }) =>
    entries.desktop?.endsWith('.js') &&
    Object.keys(entries).length === 1 &&
    contributions.length > 0 &&
    contributions.every(
      (item) =>
        item.mode === 'append' &&
        ((item.kind === 'page' && item.target === 'app.navigation') ||
          (item.kind === 'slot' &&
            /^connections\.detail\.[a-z][a-z0-9-]{0,63}$/.test(item.target))),
    ),
  'An npm UI may only append settings pages or channel details',
)
export const serverManifest = manifest.omit({ ui: true }).extend({
  kind: z.enum(['extension', 'channel']),
  contractVersion: z.literal(1),
  implementation: z.enum(['implemented', 'experimental']),
  capabilities: z
    .array(
      z.enum([
        'hooks:listen',
        'storage:intercept',
        'events:read',
        'channels:invoke',
        'channels:deliver',
        'channels:manage',
        'secrets:manage',
        'tools:register',
        'http:register',
        'prompt:transform',
        'storage:read',
        'storage:write',
      ]),
    )
    .optional(),
})
export const packageMetadata = z.object({
  name: z.string(),
  version: z.string(),
  hhPlugin: z.strictObject({
    kind: z.enum(['extension', 'channel']),
    runtimeApi: z.string().optional(),
    permissions: pluginPermissionsSchema.optional(),
    schemaVersion: z.number().int().nonnegative().optional(),
    exclusive: z.boolean().optional(),
    ui: packageUi.optional(),
    entry: z
      .string()
      .transform((value) => value.replace(/^\.\//, ''))
      .pipe(assetPath.regex(/\.(?:cjs|mjs|js)$/)),
    export: z
      .string()
      .regex(/^[a-zA-Z_$][\w$]*$/)
      .default('default'),
  }),
})
