import { build, context } from 'esbuild';
import { readFileSync } from 'node:fs';
const watch = process.argv.includes('--watch');
const options = {
  entryPoints: ['src/main.ts'], outfile: 'main.js', bundle: true, format: 'cjs',
  external: ['obsidian'], platform: 'browser', target: 'es2020', charset: 'utf8',
  minify: !watch, sourcemap: watch ? 'inline' : false, logLevel: 'info',
  banner: { js: '/*!\n' + readFileSync('LICENSE','utf8').trim() + '\n*/' },
};
if (watch) await (await context(options)).watch();
else await build(options);
