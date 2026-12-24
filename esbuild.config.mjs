import esbuild from 'esbuild';
import { builtinModules } from 'node:module';
import path from 'node:path';

const watch = process.argv.includes('--watch');

/** `import x from 'worker:./arquivo.ts'`: empacota o arquivo à parte e entrega o código como texto (o plugin é um main.js só). */
const inlineWorker = {
  name: 'inline-worker',
  setup(build) {
    build.onResolve({ filter: /^worker:/ }, (a) => ({ path: path.resolve(a.resolveDir, a.path.slice(7)), namespace: 'worker' }));
    build.onLoad({ filter: /.*/, namespace: 'worker' }, async (a) => {
      const out = await esbuild.build({ entryPoints: [a.path], bundle: true, write: false, format: 'iife', target: 'es2021', platform: 'browser', minify: !watch, legalComments: 'none', metafile: true });
      return { contents: out.outputFiles[0].text, loader: 'text', watchFiles: Object.keys(out.metafile.inputs).map((f) => path.resolve(f)) };
    });
  },
};

const ctx = await esbuild.context({
  entryPoints: ['src/main.ts'],
  bundle: true,
  outfile: 'main.js',
  format: 'cjs',
  target: 'es2021',
  platform: 'browser',
  treeShaking: true,
  minify: !watch,
  sourcemap: watch ? 'inline' : false,
  legalComments: 'none',
  external: ['obsidian', 'electron', '@codemirror/*', '@lezer/*', ...builtinModules],
  plugins: [inlineWorker],
  logLevel: 'info',
});

if (watch) {
  await ctx.watch();
} else {
  await ctx.rebuild();
  await ctx.dispose();
}
