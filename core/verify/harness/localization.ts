// Adapted from hi harness. See NOTICE.md for source files, changes and license.
import { z } from 'zod'
export const pluginLocaleTagSchema = z
  .string()
  .max(64)
  .regex(/^[a-z]{2,8}(?:-[a-zA-Z0-9]{1,8})*$/)
export const pluginDisplayLocalizationSchema = z.strictObject({
  defaultLocale: pluginLocaleTagSchema,
  translations: z
    .record(
      pluginLocaleTagSchema,
      z.strictObject({
        name: z.string().max(100).optional(),
        description: z.string().max(1000).optional(),
      }),
    )
    .optional(),
})
