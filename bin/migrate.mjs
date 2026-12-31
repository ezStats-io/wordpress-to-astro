#!/usr/bin/env node
import { lstat, readFile, realpath, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { hostRules, inventory, pathValue, plan } from '../src/migration.mjs';

const fixture = new URL('../fixtures/accountant/', import.meta.url);
const help = `migrate.mjs inventory --wxr FILE --out FILE
migrate.mjs plan --source FILE [--overrides FILE] --out NEW_DIR
migrate.mjs convert --source FILE --plan DIR --out NEW_DIR
migrate.mjs compare --plan DIR --build DIR [--redirects FILE] --out NEW_DIR
migrate.mjs demo --case broken|fixed`;

async function input(file) {
  const stat = await lstat(file);
  if (!stat.isFile() || stat.size > 8_388_608) throw new TypeError('Supply a regular file under 8 MiB.');
  return readFile(file, 'utf8');
}

const json = async file => JSON.parse(await input(file));
const serialized = data => JSON.stringify(data, null, 2) + '\n';
const output = (file, content) => writeFile(file, content, { flag: 'wx', mode: 0o600 });

async function compare(map, build, observed) {
  if (map?.schema !== 'ezstats.routes/1' || !Array.isArray(map.routes) || !map.routes.length) throw new TypeError('Expected a route map.');
  if (!(await lstat(build)).isDirectory()) throw new TypeError('Supply a real rendered build directory.');
  const root = await realpath(build);
  if (observed && (observed.schema !== 'ezstats.redirects/1' || observed.origin !== map.origin ||
      observed.scope !== 'fixture' || !Array.isArray(observed.results))) throw new TypeError('Expected matching fixture redirects.');
  const byPath = new Map();
  for (const item of observed?.results ?? []) {
    const from = pathValue(item.from);
    if (item.to !== null) pathValue(item.to);
    if (byPath.has(from) || !Number.isInteger(item.status) || item.status < 100 || item.status > 599) throw new TypeError('Invalid redirect evidence.');
    byPath.set(from, item);
  }
  const checks = [];
  const sources = new Set();
  for (const route of map.routes) {
    const from = pathValue(route.from);
    const to = pathValue(route.to);
    if (sources.has(from) || ![200, 301].includes(route.status) ||
        (route.status === 200) !== (from === to) || typeof route.required !== 'boolean') throw new TypeError('Invalid map route.');
    sources.add(from);
    const destination = decodeURIComponent(to).replace(/^\//, '');
    const rendered = to.endsWith('/') ? path.join(root, destination, 'index.html') : path.join(root, destination + '.html');
    let exists = false;
    try {
      const actual = await realpath(rendered);
      exists = actual.startsWith(root + path.sep) && actual === rendered && (await lstat(actual)).isFile();
    } catch (error) { if (!['ENOENT', 'ENOTDIR'].includes(error.code)) throw error; }
    const observation = byPath.get(from);
    const verdict = !exists ? 'fail' : !observation && route.status === 301 ? 'unknown'
      : observation && (observation.status !== route.status || observation.to !== to) ? 'fail' : 'pass';
    checks.push({
      id: 'migration.route', target: from, required: route.required, verdict,
      expected: `${route.status} ${to}`,
      observed: !exists ? 'Destination HTML missing' : observation ? `${observation.status} ${observation.to ?? ''}`.trim() : 'Destination HTML present',
      fix: 'Render the destination and verify the expected response on the target host.',
    });
  }
  const status = checks.some(check => check.required && check.verdict === 'fail') ? 'failed' :
    checks.some(check => check.required && check.verdict === 'unknown') ? 'incomplete' : 'passed';
  return { schema: 'ezstats.launch/1', scope: observed ? 'fixture' : 'static', status, checks };
}

async function main([command, ...args]) {
  if (!command || command === '--help') { console.log(help); return; }
  const commands = { inventory: ['wxr', 'out'], plan: ['source', 'overrides', 'out'],
    convert: ['source', 'plan', 'out'], compare: ['plan', 'build', 'redirects', 'out'], demo: ['case'] };
  if (!Object.hasOwn(commands, command)) throw new TypeError('Unknown command. See --help.');
  const { values } = parseArgs({ args, options: Object.fromEntries(commands[command].map(key => [key, { type:'string' }])) });
  for (const key of commands[command].filter(key => !['overrides', 'redirects'].includes(key))) {
    if (!values[key]) throw new TypeError(`Supply --${key}.`);
  }
  if (command === 'inventory') {
    await output(values.out, serialized(inventory(await input(values.wxr))));
    return;
  }
  if (command === 'plan') {
    const map = plan(await json(values.source), values.overrides ? await json(values.overrides) : {});
    await mkdir(values.out);
    await output(path.join(values.out, 'route-map.json'), serialized(map));
    await output(path.join(values.out, '_redirects'), hostRules(map));
    return;
  }
  if (command === 'convert') {
    const source = await json(values.source);
    const map = await json(path.join(values.plan, 'route-map.json'));
    const rebuilt = plan(source, Object.fromEntries(map.routes.map(route => [route.from, route.to])));
    if (serialized(rebuilt) !== serialized(map)) throw new TypeError('Route plan does not match the source.');
    const paths = new Map(map.routes.map(route => [route.from, route.to]));
    await mkdir(values.out);
    const records = source.records.map(record => ({ ...record, destination: paths.get(record.path) }));
    await output(path.join(values.out, 'content.json'), serialized(records));
    return;
  }
  let report;
  if (command === 'demo') {
    if (!['broken', 'fixed'].includes(values.case)) throw new TypeError('Choose --case broken or fixed.');
    const map = plan(inventory(await input(new URL('export.xml', fixture))), await json(new URL('map.json', fixture)));
    report = await compare(map, fileURLToPath(new URL('rendered/', fixture)), await json(new URL(`${values.case}.json`, fixture)));
  } else {
    report = await compare(await json(path.join(values.plan, 'route-map.json')), values.build,
      values.redirects ? await json(values.redirects) : null);
    await mkdir(values.out);
    await output(path.join(values.out, 'launch.json'), serialized(report));
  }
  process.stdout.write(serialized(report));
  process.exitCode = { passed: 0, failed: 3, incomplete: 5 }[report.status];
}

main(process.argv.slice(2)).catch(error => {
  const invalid = error instanceof TypeError || error instanceof SyntaxError ||
    /^(ERR_PARSE_ARGS_|ENOENT|EEXIST|EACCES|EPERM|ENOTDIR)/.test(error.code ?? '');
  process.exitCode = invalid ? 2 : 1;
  console.error(error instanceof TypeError && !error.code && error.message !== 'Invalid URL'
    ? error.message : invalid ? 'Invalid input or inaccessible path. See --help.' : 'Unexpected local error.');
});
