# Market validation sources

These validation routines are adapted from [hi harness, commit 576d3445c3cfd90e621d2a6424af7451f549c298](https://github.com/hi-harness/hi-harness/tree/576d3445c3cfd90e621d2a6424af7451f549c298) under the [Apache License 2.0](LICENSE). They run in the trusted sync tool. No code from a source checkout is loaded.

| Local file | Original path |
| --- | --- |
| localization.ts | packages/contracts/src/plugin.ts |
| pet.ts | packages/contracts/src/pet.ts |
| theme.ts | packages/contracts/src/theme.ts |
| pet-media.ts | packages/plugin-sdk/src/pet-media.ts and packages/plugin-sdk/src/pets.ts |
| plugin.ts and static-entry.ts | packages/plugin-sdk/src/loader.ts and packages/plugin-sdk/src/static-entry.ts |

The adaptation keeps the public manifest schemas and media checks, removes host registration and playback code, infers the local types from Zod and uses local imports. The asset adapter separately bounds files, validates referenced paths and computes the compatible digest. Keep the license and this notice with these files. Recheck actual SDK archive import and digest agreement when updating the baseline.

Only the static parser and package metadata schemas are used for extensions. Duplicate manifest keys are rejected. The market schema validates the permission vocabulary, and the adapter checks the permission set against the static capabilities. No loader, module evaluation or lifecycle hook is included.
