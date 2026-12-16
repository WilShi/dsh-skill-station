import { build } from 'esbuild'
import { copyFile, mkdir } from 'node:fs/promises'

const ROOT = new URL('../', import.meta.url).pathname
const OUT = new URL('./dist/', import.meta.url).pathname
await mkdir(OUT, { recursive: true })
await copyFile(ROOT + 'lib/client.js', OUT + 'client.js')
await build({
  entryPoints: [ROOT + 'src/api.ts'], bundle: true, format: 'esm', platform: 'node', target: 'node22',
  external: ['@deepseek-ai/*', 'unzipper', 'yaml', 'yazl', 'node:*'], outfile: OUT + 'host-api.mjs', sourcemap: false,
})
await build({
  stdin: {
    contents: [
      "import * as React from 'react'",
      "import * as ReactDOM from 'react-dom'",
      "import * as ReactDOMClient from 'react-dom/client'",
      "import * as JSXRuntime from 'react/jsx-runtime'",
      'window.React = React',
      'window.ReactDOM = ReactDOM',
      'window.ReactDOMClient = ReactDOMClient',
      'window.ReactJSXRuntime = JSXRuntime',
    ].join('\n'),
    resolveDir: ROOT,
    loader: 'tsx',
  },
  bundle: true, format: 'iife', platform: 'browser', target: 'es2022',
  define: { 'process.env.NODE_ENV': '"production"' }, outfile: OUT + 'react-globals.js',
})
console.log('market v2 harness built')
