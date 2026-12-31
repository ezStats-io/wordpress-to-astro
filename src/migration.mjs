import { parseFragment } from 'parse5';
import { SaxesParser } from 'saxes';

export function pathValue(value) {
  if (typeof value !== 'string' || !/^\/(?!\/)[^?#\\\s\u0000-\u001f]*$/.test(value) ||
      new URL(value, 'https://example.invalid').pathname !== value ||
      value.split('/').some(segment => {
        const decoded = decodeURIComponent(segment);
        return /[/\\\u0000-\u001f]/.test(decoded) || decoded === '.' || decoded === '..';
      })) throw new TypeError('Expected a local path without encoded separators, queries or fragments.');
  return value;
}

export function inventory(wxr) {
  const parser = new SaxesParser();
  const names = [];
  const records = [];
  let item;
  let skipped = 0;
  let origin;
  const fields = new Set(['title', 'link', 'wp:post_type', 'wp:status', 'wp:post_date', 'content:encoded']);
  parser.on('doctype', () => { throw new TypeError('WXR with a DOCTYPE is unsupported.'); });
  parser.on('opentag', tag => {
    names.push(tag.name);
    if (names.join('/') === 'rss/channel/item') item = {};
  });
  const text = value => {
    const field = names.at(-1);
    if (item && names.length === 4 && fields.has(field)) item[field] = (item[field] ?? '') + value;
  };
  parser.on('text', text);
  parser.on('cdata', text);
  parser.on('closetag', () => {
    if (names.length === 3 && names.at(-1) === 'item' && item) {
      if (!['post', 'page'].includes(item['wp:post_type']) || item['wp:status'] !== 'publish') skipped++;
      else {
        const url = new URL(item.link?.trim());
        if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password ||
          (origin && origin !== url.origin)) throw new TypeError('Published permalinks must share one web origin.');
        origin = url.origin;
        const content = convertContent(item['content:encoded'] ?? '', origin);
        records.push({ path: pathValue(url.pathname), title: item.title?.trim() ?? '',
          date: /^\d{4}-\d{2}-\d{2}/.exec(item['wp:post_date'] ?? '')?.[0] ?? null,
          ...content });
      }
      item = undefined;
    }
    names.pop();
  });
  try { parser.write(wxr).close(); }
  catch (error) { if (error instanceof TypeError) throw error; throw new TypeError('Invalid WXR input.'); }
  if (!records.length) throw new TypeError('The export contains no supported published pages or posts.');
  return { schema: 'ezstats.wordpress-source/1', origin, skipped, records };
}

function convertContent(html, origin) {
  const root = parseFragment(html);
  const manual = new Set();
  const blocks = [];
  const inlineText = node => {
    if (node.nodeName === '#text') {
      if (/\[[A-Za-z][^\]]*\]/.test(node.value)) manual.add('Possible shortcode');
      return node.value;
    }
    if (['iframe', 'script', 'style', 'form', 'object', 'embed', 'template'].includes(node.tagName)) {
      manual.add('Interactive or embedded content');
      return '';
    }
    return (node.childNodes ?? []).map(inlineText).join('');
  };
  const pending = [...root.childNodes].reverse();
  while (pending.length) {
    const node = pending.pop();
    if (/^h[1-6]$/.test(node.tagName ?? '') || ['p', 'li'].includes(node.tagName) || node.nodeName === '#text') {
      const value = inlineText(node).trim();
      if (value) blocks.push({ kind: node.tagName ?? 'p', text: value });
    } else if (['ul', 'ol', 'div', 'section', 'article'].includes(node.tagName)) {
      pending.push(...(node.childNodes ?? []).slice().reverse());
    } else if (node.tagName) manual.add('Unsupported markup');
  }
  const assets = new Set();
  const nodes = [...root.childNodes];
  while (nodes.length) {
    const node = nodes.pop();
    if (node.tagName === 'a') manual.add('Review link destinations');
    if (node.tagName === 'img') {
      manual.add('Review image placement and availability');
      try {
        const url = new URL(node.attrs.find(attr => attr.name === 'src')?.value, origin);
        if (url.origin === origin) assets.add(pathValue(url.pathname));
      } catch { /* An unresolved image remains in the review queue. */ }
    }
    nodes.push(...(node.childNodes ?? []));
  }
  return { blocks, assets: [...assets].sort(), manual: [...manual].sort() };
}

export function plan(source, overrides = {}) {
  if (source?.schema !== 'ezstats.wordpress-source/1' || !Array.isArray(source.records) || !source.records.length) {
    throw new TypeError('Expected a v1 source inventory.');
  }
  if (!overrides || typeof overrides !== 'object' || Array.isArray(overrides)) throw new TypeError('Expected a path-to-path override object.');
  const published = new Set(source.records.map(record => pathValue(record.path)));
  if (published.size !== source.records.length ||
      Object.keys(overrides).some(from => !published.has(from))) throw new TypeError('Duplicate source or unknown override.');
  const routes = [...published].sort().map(from => {
    const to = Object.hasOwn(overrides, from) ? pathValue(overrides[from]) : from;
    return { from, to, status: from === to ? 200 : 301, required: true };
  });
  if (new Set(routes.map(route => route.to)).size !== routes.length ||
      routes.some(route => route.from !== route.to && published.has(route.to))) {
    throw new TypeError('Target collision, redirect chain or loop.');
  }
  const origin = new URL(source.origin);
  if (origin.origin !== source.origin || !['http:', 'https:'].includes(origin.protocol)) throw new TypeError('Invalid source origin.');
  return { schema: 'ezstats.routes/1', origin: origin.origin, routes };
}

export function hostRules(map) {
  return map.routes.filter(route => route.status === 301)
    .map(route => `${route.from} ${route.to} 301\n`).join('');
}
