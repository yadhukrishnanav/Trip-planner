import nextCoreWebVitals from 'eslint-config-next/core-web-vitals'
import nextTypescript from 'eslint-config-next/typescript'

/**
 * This file must exist. Without it, `next lint` / `eslint .` walks up and picks
 * up whatever config lives in a parent directory — here, the donor repo's — so
 * the project would be linted by rules nobody chose for it.
 */
const config = [
  {
    ignores: ['.next/**', 'node_modules/**', 'demo/**', 'next-env.d.ts'],
  },
  ...nextCoreWebVitals,
  ...nextTypescript,
  {
    rules: {
      // Three are deliberate here; everything else stays at the framework default.
      '@typescript-eslint/no-explicit-any': 'off',
      '@next/next/no-img-element': 'off', // sizes come from server-known ratios
      'react-hooks/exhaustive-deps': 'warn',
    },
  },
]

export default config
