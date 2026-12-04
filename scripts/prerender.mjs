#!/usr/bin/env node
/**
 * Build-time pre-renderer (runs after `vite build`).
 *
 * The site is a client-side React app, so without this step every URL returns the
 * same index.html: the homepage's title, description and canonical, and an empty
 * <div id="root">. Google then folds inner pages into the homepage, and AI crawlers
 * (GPTBot, ClaudeBot, PerplexityBot…) that don't run JavaScript see no content.
 *
 * For every known route this writes a static HTML file with the correct <head>
 * (title, description, canonical, robots, Open Graph, JSON-LD) and a plain-HTML
 * version of the page's main content inside #root. React's createRoot() replaces
 * that content on load, so visitors still get the full app.
 *
 * It also writes sitemap.xml, robots.txt, llms.txt and 404.html. With a top-level
 * 404.html, Cloudflare Pages returns a real 404 for unknown URLs instead of the
 * SPA fallback (200 + homepage).
 *
 * Content comes from src/data/* (bundled with esbuild) plus published blog posts
 * from the API. If the API is unreachable the build continues with the built-in posts.
 */
import { build } from 'esbuild';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const API_BASE = (process.env.VITE_API_URL && process.env.VITE_API_URL !== '/api'
  ? process.env.VITE_API_URL
  : 'https://soundabode-server.onrender.com/api'
).replace(/\/$/, '');
const BUILD_DATE = new Date().toISOString().slice(0, 10);

// ── Load shared content ─────────────────────────────────────────────────────
async function loadData() {
  const cacheDir = path.join(ROOT, 'node_modules', '.cache', 'prerender');
  await fs.mkdir(cacheDir, { recursive: true });
  const outfile = path.join(cacheDir, 'seo-data.mjs');
  await build({
    entryPoints: [path.join(ROOT, 'scripts', 'seo-data.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    outfile,
    logLevel: 'error',
  });
  return import(`${pathToFileURL(outfile).href}?t=${Date.now()}`);
}

async function fetchWithTimeout(url, ms) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), ms);
  try {
    return await fetch(url, { signal: ctrl.signal, headers: { accept: 'application/json' } });
  } finally {
    clearTimeout(timer);
  }
}

/** Published posts from the CMS API. The free Render instance can take ~25 s to wake. */
async function fetchRemotePosts() {
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await fetchWithTimeout(`${API_BASE}/posts`, 45000);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const list = Array.isArray(data) ? data : Array.isArray(data?.posts) ? data.posts : [];
      console.log(`[prerender] fetched ${list.length} posts from API`);
      return list;
    } catch (err) {
      console.warn(`[prerender] posts API attempt ${attempt} failed: ${err.message}`);
    }
  }
  console.warn('[prerender] continuing with built-in posts only');
  return [];
}

function mergePosts(official, remote) {
  const bySlug = new Map();
  for (const p of official) if (p?.slug) bySlug.set(p.slug, p);
  for (const p of remote) {
    if (!p?.slug || !p?.title) continue;
    // Empty strings from the CMS form must not wipe the built-in post's SEO values.
    const filled = Object.fromEntries(Object.entries(p).filter(([, v]) => v !== '' && v != null));
    bySlug.set(p.slug, { ...(bySlug.get(p.slug) || {}), ...filled });
  }
  return [...bySlug.values()]
    .filter((p) => !p.noIndex && p.status !== 'draft')
    .sort((a, b) => String(b.publishedAt || '').localeCompare(String(a.publishedAt || '')));
}

// ── HTML helpers ────────────────────────────────────────────────────────────
const esc = (s = '') =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** CMS HTML → safe static HTML (no scripts, handlers, iframes or forms). */
function safeContent(raw = '') {
  let html = String(raw).trim();
  if (!/<[a-z][\s\S]*>/i.test(html)) {
    html = html
      .split(/\n{2,}/)
      .map((p) => `<p>${esc(p.trim())}</p>`)
      .join('\n');
  }
  return html
    .replace(/<(script|style|iframe|object|embed|form)[\s\S]*?<\/\1>/gi, '')
    .replace(/<(script|iframe|object|embed|form|input|button)[^>]*\/?>/gi, '')
    .replace(/\son\w+\s*=\s*("[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/(href|src)\s*=\s*(["'])\s*javascript:[^"']*\2/gi, '$1="#"');
}

/** Post <title>: the CMS meta title often already ends in "| Soundabode"; don't append the brand twice. */
const blogTitle = (p) => {
  const t = p.metaTitle || p.title;
  return /soundabode/i.test(t) ? t : `${t} | Soundabode Blog`;
};

const isoDate = (d) => {
  const t = Date.parse(d);
  return Number.isNaN(t) ? undefined : new Date(t).toISOString().slice(0, 10);
};

function setHead(html, meta) {
  const { title, description, canonical, robots, ogType = 'website', ogImage, schema = [], orgSchema } = meta;
  const replaceTag = (re, tag) => {
    if (re.test(html)) html = html.replace(re, tag);
    else html = html.replace('</head>', `    ${tag}\n  </head>`);
  };
  replaceTag(/<title>[\s\S]*?<\/title>/, `<title>${esc(title)}</title>`);
  replaceTag(/<meta name="description"[^>]*>/, `<meta name="description" content="${esc(description)}" />`);
  replaceTag(/<meta name="robots"[^>]*>/, `<meta name="robots" content="${robots}" />`);
  if (canonical) {
    replaceTag(/<link rel="canonical"[^>]*>/, `<link rel="canonical" href="${esc(canonical)}" />`);
    replaceTag(/<meta property="og:url"[^>]*>/, `<meta property="og:url" content="${esc(canonical)}" />`);
  } else {
    html = html.replace(/\s*<link rel="canonical"[^>]*>/, '').replace(/\s*<meta property="og:url"[^>]*>/, '');
  }
  replaceTag(/<meta property="og:title"[^>]*>/, `<meta property="og:title" content="${esc(title)}" />`);
  replaceTag(/<meta property="og:description"[^>]*>/, `<meta property="og:description" content="${esc(description)}" />`);
  replaceTag(/<meta property="og:type"[^>]*>/, `<meta property="og:type" content="${ogType}" />`);
  replaceTag(/<meta property="og:image"[^>]*>/, `<meta property="og:image" content="${esc(ogImage)}" />`);
  replaceTag(/<meta name="twitter:title"[^>]*>/, `<meta name="twitter:title" content="${esc(title)}" />`);
  replaceTag(/<meta name="twitter:description"[^>]*>/, `<meta name="twitter:description" content="${esc(description)}" />`);
  replaceTag(/<meta name="twitter:image"[^>]*>/, `<meta name="twitter:image" content="${esc(ogImage)}" />`);

  const json = (o) => JSON.stringify(o).replace(/</g, '\\u003c');
  html = html.replace(
    /<script type="application\/ld\+json" id="org-schema">[\s\S]*?<\/script>/,
    `<script type="application/ld+json" id="org-schema">${json(orgSchema)}</script>`,
  );
  // id="json-ld-schema" matches components/common/SEO.tsx, which updates it in place after load.
  if (schema.length) {
    html = html.replace(
      '</head>',
      `    <script type="application/ld+json" id="json-ld-schema">${json(schema.length === 1 ? schema[0] : schema)}</script>\n  </head>`,
    );
  }
  return html;
}

function setBody(html, inner) {
  const marker = '<div id="root"></div>';
  if (!html.includes(marker)) throw new Error('index.html is missing <div id="root"></div>');
  return html.replace(marker, `<div id="root"><div class="sa-static">${inner}</div></div>`);
}

// Minimal styling so the pre-JS paint matches the dark theme instead of flashing raw HTML.
const STATIC_CSS = `<style id="sa-static-css">
.sa-static{max-width:860px;margin:0 auto;padding:96px 24px 64px;color:#e8eaf0;background:#07090e;font:16px/1.65 Inter,system-ui,sans-serif}
.sa-static a{color:#9fc2ff}.sa-static h1{font-size:2rem;line-height:1.2;margin:0 0 16px}.sa-static h2{font-size:1.35rem;margin:36px 0 12px}
.sa-static h3{font-size:1.05rem;margin:20px 0 6px}.sa-static nav ul,.sa-static footer ul{list-style:none;padding:0;display:flex;flex-wrap:wrap;gap:16px}
.sa-static dl{display:grid;grid-template-columns:max-content 1fr;gap:6px 20px}.sa-static dt{opacity:.7}.sa-static img{max-width:100%;height:auto}
</style>`;

function shell(SITE, main) {
  const nav = `<header><nav aria-label="Main"><ul>
<li><a href="/">Soundabode</a></li><li><a href="/courses">Courses</a></li><li><a href="/about">About</a></li>
<li><a href="/blog">Blog</a></li><li><a href="/try-now">Try the DJ console</a></li><li><a href="/contact">Contact</a></li></ul></nav></header>`;
  const a = SITE.address;
  const footer = `<footer><p><strong>${esc(SITE.name)}</strong> · ${esc(a.streetAddress)}, ${esc(a.addressLocality)} ${esc(a.postalCode)}, ${esc(a.addressRegion)} · <a href="tel:${SITE.telephone}">+91 99750 16189</a> · <a href="mailto:${SITE.email}">${esc(SITE.email)}</a></p>
<ul><li><a href="/terms">Terms</a></li><li><a href="/privacy">Privacy</a></li><li><a href="/refund-policy">Refund policy</a></li><li><a href="/shipping-policy">Shipping policy</a></li></ul></footer>`;
  return `${nav}<main>${main}</main>${footer}`;
}

const faqHtml = (items) =>
  items.length
    ? `<section><h2>Frequently asked questions</h2>${items
        .map((f) => `<h3>${esc(f.q)}</h3><p>${esc(f.a)}</p>`)
        .join('')}</section>`
    : '';

function courseListHtml(courses, getCourseSeo) {
  const group = (cat, heading) =>
    `<h2>${heading}</h2><ul>${courses
      .filter((c) => c.category === cat)
      .map(
        (c) =>
          `<li><a href="/courses/${c.slug}"><strong>${esc(c.title)}</strong></a> – ${esc(c.duration)}, ${esc(c.fee)}. ${esc(getCourseSeo(c).description)}</li>`,
      )
      .join('')}</ul>`;
  return group('music-production', 'Music production & audio engineering') + group('dj-training', 'DJ training');
}

function courseHtml(c, all, cleanFaqQuestion) {
  const siblings = all.filter((x) => x.category === c.category && x.slug !== c.slug);
  return `<nav aria-label="Breadcrumb"><a href="/">Home</a> › <a href="/courses">Courses</a> › ${esc(c.title)}</nav>
<h1>${esc(c.title)}</h1>
<p><strong>${esc(c.titleGradient)}.</strong> ${esc(c.subtitle)}</p>
<p>${esc(c.description)}</p>
<section><h2>Quick facts</h2><dl>
<dt>Duration</dt><dd>${esc(c.duration)}</dd><dt>Fee</dt><dd>${esc(c.fee)}</dd>
<dt>Start with (seat deposit)</dt><dd>${esc(c.deposit)}</dd><dt>Mode</dt><dd>${esc(c.mode)}</dd>
<dt>Location</dt><dd>Soundabode Studio, Vision 9 Mall, Pimple Saudagar, Pune</dd></dl></section>
<section><h2>Course overview</h2><p>${esc(c.overviewDesc)}</p><ul>${c.overviewBullets.map((b) => `<li>${esc(b)}</li>`).join('')}</ul></section>
<section><h2>What you will learn</h2><ul>${c.objectivesBullets.map((b) => `<li>${esc(b)}</li>`).join('')}</ul></section>
<section><h2>Syllabus</h2>${c.syllabusModules.map((m) => `<h3>${esc(m.title)}</h3><p>${esc(m.desc)}</p>`).join('')}</section>
<section><h2>Tools and equipment</h2><ul>${c.tools.map((t) => `<li>${esc(t)}</li>`).join('')}</ul></section>
<section><h2>Why Soundabode</h2><ul>${c.whySoundabodeBullets.map((b) => `<li>${esc(b)}</li>`).join('')}</ul></section>
${faqHtml(c.faqs.map((f) => ({ q: cleanFaqQuestion(f.question), a: f.answer })))}
<section><h2>Other courses in this path</h2><ul>${siblings.map((s) => `<li><a href="/courses/${s.slug}">${esc(s.title)}</a> – ${esc(s.duration)}, ${esc(s.fee)}</li>`).join('')}</ul>
<p><a href="/contact">Book a free demo class</a> or call <a href="tel:+919975016189">+91 99750 16189</a>.</p></section>`;
}

function postSchema(SITE, post, url) {
  return {
    '@context': 'https://schema.org',
    '@type': post.schemaType || 'BlogPosting',
    headline: post.title,
    description: post.metaDescription || post.excerpt,
    image: post.ogImage || post.coverImage || SITE.ogImage,
    datePublished: isoDate(post.publishedAt),
    dateModified: isoDate(post.updatedAt) || isoDate(post.publishedAt),
    author: { '@type': post.author?.name && post.author.name !== 'Soundabode' ? 'Person' : 'Organization', name: post.author?.name || SITE.name },
    publisher: { '@id': `${SITE.url}/#academy` },
    mainEntityOfPage: url,
    inLanguage: 'en-IN',
  };
}

// ── Main ────────────────────────────────────────────────────────────────────
async function main() {
  const template = (await fs.readFile(path.join(DIST, 'index.html'), 'utf8')).replace('</head>', `  ${STATIC_CSS}\n  </head>`);
  const D = await loadData();
  const { SITE, PAGE_SEO, canonicalFor, organizationSchema, homeSchema, COURSE_REGISTRY, getCourseSeo, buildCourseSchema, cleanFaqQuestion, FAQ_ITEMS } = D;
  const orgSchema = organizationSchema();
  const courses = Object.values(COURSE_REGISTRY);
  const posts = mergePosts(D.OFFICIAL_BLOG_POSTS, await fetchRemotePosts());

  const pages = []; // { file, html, sitemap?: {loc, lastmod, priority} }
  const INDEX = 'index, follow, max-image-preview:large, max-snippet:-1, max-video-preview:-1';
  const NOINDEX = 'noindex, follow';

  const add = (route, meta, inner, sitemap) => {
    const file = route === '/' ? 'index.html' : `${route.replace(/^\//, '')}.html`;
    let html = setHead(template, { orgSchema, ogImage: SITE.ogImage, ...meta, robots: meta.noindex ? NOINDEX : INDEX });
    html = setBody(html, shell(SITE, inner));
    pages.push({ file, html, sitemap: meta.noindex ? null : sitemap });
  };
  const staticPage = (key, inner, schema = [], priority = '0.6') => {
    const p = PAGE_SEO[key];
    add(p.path, { title: p.title, description: p.description, canonical: canonicalFor(p.path), noindex: p.noindex, schema }, inner ?? `<h1>${esc(p.h1)}</h1><p>${esc(p.intro)}</p>`, { loc: canonicalFor(p.path), lastmod: BUILD_DATE, priority });
  };

  // Home
  staticPage(
    'home',
    `<h1>${esc(PAGE_SEO.home.h1)}</h1><p>${esc(PAGE_SEO.home.intro)}</p>${courseListHtml(courses, getCourseSeo)}
<p><a href="/try-now">Try our interactive DJ console</a> · <a href="/contact">Book a free demo class</a></p>
${faqHtml(FAQ_ITEMS.map((f) => ({ q: f.question, a: f.answer })))}`,
    homeSchema(),
    '1.0',
  );

  // Courses index
  staticPage(
    'courses',
    `<h1>${esc(PAGE_SEO.courses.h1)}</h1><p>${esc(PAGE_SEO.courses.intro)}</p>${courseListHtml(courses, getCourseSeo)}`,
    [
      {
        '@context': 'https://schema.org',
        '@type': 'ItemList',
        name: 'Soundabode courses in Pune',
        itemListElement: courses.map((c, i) => ({ '@type': 'ListItem', position: i + 1, url: `${SITE.url}/courses/${c.slug}`, name: c.title })),
      },
    ],
    '0.9',
  );

  // Course detail pages
  for (const c of courses) {
    const seo = getCourseSeo(c);
    const route = `/courses/${c.slug}`;
    add(route, { title: seo.title, description: seo.description, canonical: canonicalFor(route), schema: buildCourseSchema(c), ogImage: c.heroAlbumImg || SITE.ogImage }, courseHtml(c, courses, cleanFaqQuestion), {
      loc: canonicalFor(route),
      lastmod: BUILD_DATE,
      priority: '0.8',
    });
  }

  // Blog index + posts
  staticPage(
    'blog',
    `<h1>${esc(PAGE_SEO.blog.h1)}</h1><p>${esc(PAGE_SEO.blog.intro)}</p><ul>${posts
      .map((p) => `<li><a href="/blog/${encodeURIComponent(p.slug)}"><strong>${esc(p.title)}</strong></a> – ${esc(p.excerpt || '')}</li>`)
      .join('')}</ul>`,
    [{ '@context': 'https://schema.org', '@type': 'Blog', name: 'Soundabode Blog', url: `${SITE.url}/blog`, publisher: { '@id': `${SITE.url}/#academy` } }],
    '0.6',
  );
  for (const p of posts) {
    const route = `/blog/${p.slug}`;
    const url = p.canonicalUrl || canonicalFor(route);
    const date = isoDate(p.publishedAt);
    add(
      route,
      {
        title: blogTitle(p),
        description: p.metaDescription || p.excerpt || PAGE_SEO.blog.description,
        canonical: url,
        ogType: 'article',
        ogImage: p.ogImage || p.coverImage || SITE.ogImage,
        schema: [postSchema(SITE, p, url)],
      },
      `<article><nav aria-label="Breadcrumb"><a href="/">Home</a> › <a href="/blog">Blog</a></nav>
<h1>${esc(p.title)}</h1><p>By ${esc(p.author?.name || 'Soundabode')}${date ? ` · <time datetime="${date}">${date}</time>` : ''}</p>
${p.excerpt ? `<p><strong>${esc(p.excerpt)}</strong></p>` : ''}${safeContent(p.content)}
<p><a href="/courses">See all Soundabode courses in Pune</a></p></article>`,
      { loc: url, lastmod: isoDate(p.updatedAt) || date || BUILD_DATE, priority: '0.6' },
    );
  }

  // Remaining static pages
  for (const key of ['about', 'contact', 'try-now', 'terms', 'privacy', 'refund-policy', 'shipping-policy', 'admission-dj', 'admission-emp', 'cms-admin']) {
    staticPage(key, undefined, [], key === 'about' || key === 'contact' ? '0.7' : '0.3');
  }

  // 404 page (served by Cloudflare Pages with a 404 status for unknown URLs)
  {
    let html = setHead(template, {
      orgSchema,
      ogImage: SITE.ogImage,
      title: 'Page not found | Soundabode',
      description: 'This page does not exist. Browse Soundabode DJ, music production and audio engineering courses in Pune.',
      canonical: null,
      robots: 'noindex, follow',
    });
    html = setBody(html, shell(SITE, `<h1>Page not found</h1><p>The link may be old or mistyped.</p>${courseListHtml(courses, getCourseSeo)}`));
    pages.push({ file: '404.html', html, sitemap: null });
  }

  for (const { file, html } of pages) {
    const out = path.join(DIST, file);
    await fs.mkdir(path.dirname(out), { recursive: true });
    await fs.writeFile(out, html);
  }

  // sitemap.xml
  const urls = pages.filter((p) => p.sitemap).map((p) => p.sitemap);
  await fs.writeFile(
    path.join(DIST, 'sitemap.xml'),
    `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls
      .map((u) => `  <url>\n    <loc>${esc(u.loc)}</loc>\n    <lastmod>${u.lastmod}</lastmod>\n    <priority>${u.priority}</priority>\n  </url>`)
      .join('\n')}\n</urlset>\n`,
  );

  // robots.txt — search and AI crawlers welcome; admin panel excluded. Named groups
  // repeat the Disallow lines because a bot with its own group ignores the * group.
  const disallow = 'Disallow: /cms-admin\nDisallow: /CMS-Admin';
  const aiBots = ['GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'ClaudeBot', 'Claude-SearchBot', 'Claude-User', 'PerplexityBot', 'Perplexity-User', 'Google-Extended', 'Applebot-Extended', 'Bingbot'];
  await fs.writeFile(
    path.join(DIST, 'robots.txt'),
    `# Soundabode – ${SITE.url}\nUser-agent: *\nAllow: /\n${disallow}\n\n${aiBots.map((b) => `User-agent: ${b}\nAllow: /\n${disallow}`).join('\n\n')}\n\nSitemap: ${SITE.url}/sitemap.xml\n`,
  );

  // llms.txt — plain-language summary for AI assistants (llmstxt.org format).
  const a = SITE.address;
  const line = (c) => `- [${c.title}](${SITE.url}/courses/${c.slug}): ${getCourseSeo(c).description}`;
  await fs.writeFile(
    path.join(DIST, 'llms.txt'),
    `# ${SITE.name}

> ${SITE.description}

- Address: ${a.streetAddress}, ${a.addressLocality} ${a.postalCode}, ${a.addressRegion}, India
- Phone: +91 99750 16189 · Email: ${SITE.email}
- Formats: onsite studio training in Pune, weekday and weekend batches; each music production level includes a 1-month studio internship
- Free demo class: ${SITE.url}/contact

## Music production & audio engineering courses
${courses.filter((c) => c.category === 'music-production').map(line).join('\n')}

## DJ training courses
${courses.filter((c) => c.category === 'dj-training').map(line).join('\n')}

## Frequently asked questions
${FAQ_ITEMS.map((f) => `- **${f.question}** ${f.answer}`).join('\n')}

## Guides
${posts.map((p) => `- [${p.title}](${p.canonicalUrl || `${SITE.url}/blog/${p.slug}`}): ${p.excerpt || ''}`).join('\n')}

## Optional
- [About Soundabode](${SITE.url}/about)
- [Interactive DJ console](${SITE.url}/try-now)
- [Refund policy](${SITE.url}/refund-policy)
`,
  );

  console.log(`[prerender] wrote ${pages.length} HTML files, sitemap (${urls.length} URLs), robots.txt, llms.txt`);
}

main().catch((err) => {
  console.error('[prerender] failed:', err);
  process.exit(1);
});
