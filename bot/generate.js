// Rebuilds everything derived from sites.json. No dependencies; runs before every `npm start` and
// `npm run build`, and in the GitHub Action whenever sites.json changes.
//
//   - assigns a permanent `slug` to every named site (its page: /sites/<slug>)
//   - routes.txt        pages to prerender
//   - src/sitemap.xml
//   - src/llms.txt
//   - src/index.html    the JSON-LD block (title/description are read from the page itself)
//
// Usage: node bot/generate.js

const fs = require('fs');
const path = require('path');

const APP_DIR = path.resolve(__dirname, '..');
const paths = {
  sites: path.join(APP_DIR, 'sites.json'),
  changelog: path.join(APP_DIR, 'changelog.json'),
  indexHtml: path.join(APP_DIR, 'src/index.html'),
  images: path.join(APP_DIR, 'src/assets/img'),
  routes: path.join(APP_DIR, 'routes.txt'),
  sitemap: path.join(APP_DIR, 'src/sitemap.xml'),
  llms: path.join(APP_DIR, 'src/llms.txt'),
  overrides: path.join(__dirname, 'overrides.json'),
};

const SITE_BASE = 'https://www.madewithangular.com';
const SITE_PAGE = `${SITE_BASE}/sites`;
const SUBMIT_URL = 'https://github.com/madewithangular/madewithangular.github.io/discussions/432';

// ---------------------------------------------------------------------------
// Utils shared with check.js
// ---------------------------------------------------------------------------

const readJson = (p, fallback) => (fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : fallback);

// Matches the existing files: 2-space indent, no trailing newline.
const writeJson = (p, data) => fs.writeFileSync(p, JSON.stringify(data, null, 2), 'utf8');

// Only writes when content changed, so unchanged files don't show up as modified.
const writeIfChanged = (p, content) => {
  if (fs.existsSync(p) && fs.readFileSync(p, 'utf8') === content) return;
  fs.writeFileSync(p, content, 'utf8');
};

const todayUTC = () => {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
};

// "Angular v21.2.25", "AngularJS v1.8.2", or "Angular" when unknown. Mirrors src/app/sites.ts.
const angularLabel = (version) => {
  if (!version || version === 'Unknown' || version === '0.0.0-PLACEHOLDER') return 'Angular';
  return version.startsWith('1.') ? `AngularJS v${version}` : `Angular v${version}`;
};

const siteName = (s) => s.name || new URL(s.url).hostname;

// ---------------------------------------------------------------------------
// Slugs
// ---------------------------------------------------------------------------

const slugify = (s) => String(s)
  .normalize('NFKD').replace(/[̀-ͯ]/g, '')
  .toLowerCase()
  .replace(/&/g, ' and ')
  .replace(/['’]/g, '')
  .replace(/[^a-z0-9]+/g, '-')
  .replace(/^-+|-+$/g, '');

// Slugs are assigned once and never changed, so page URLs stay stable. Sites without a name yet
// (just added) get one once they're named. Returns true if any slug was added.
const ensureSlugs = (sites) => {
  const taken = new Set(sites.map((s) => s.slug).filter(Boolean));
  let changed = false;
  for (const site of sites) {
    if (site.slug || !site.name) continue;
    const base = slugify(site.name) || slugify(new URL(site.url).hostname);
    let slug = base;
    for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`;
    site.slug = slug;
    taken.add(slug);
    changed = true;
  }
  return changed;
};

// ---------------------------------------------------------------------------
// Builders
// ---------------------------------------------------------------------------

const htmlDecode = (s) => s
  .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

const xmlEscape = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Most recent verification date across the list (the date of the last monthly check).
const lastChecked = (sites) => sites.map((s) => (s.updated_at || '').slice(0, 10)).sort().pop() || todayUTC().toISOString().slice(0, 10);

const buildIndexHtml = (html, sites) => {
  const title = htmlDecode((html.match(/<title>([^<]*)<\/title>/) || [])[1] || 'Made with Angular');
  const description = htmlDecode((html.match(/<meta name="description" content="([^"]*)"/) || [])[1] || '');
  const date = `${lastChecked(sites)}T00:00:00+00:00`;

  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'WebSite',
        '@id': `${SITE_BASE}/#website`,
        url: `${SITE_BASE}/`,
        name: 'Made with Angular',
        description: 'A curated showcase of real-world websites and web apps built with the Angular framework.',
        publisher: { '@id': `${SITE_BASE}/#organization` },
        inLanguage: 'en',
      },
      {
        '@type': 'Organization',
        '@id': `${SITE_BASE}/#organization`,
        name: 'Made with Angular',
        url: `${SITE_BASE}/`,
        logo: { '@type': 'ImageObject', url: `${SITE_BASE}/assets/favicons/apple-touch-icon.png`, width: 180, height: 180 },
        sameAs: [
          'https://twitter.com/madewithangular',
          'https://www.facebook.com/made.w.angular',
          'https://github.com/madewithangular/madewithangular.github.io',
        ],
      },
      {
        '@type': 'CollectionPage',
        '@id': `${SITE_PAGE}#webpage`,
        url: SITE_PAGE,
        name: title,
        headline: title,
        description,
        isPartOf: { '@id': `${SITE_BASE}/#website` },
        about: {
          '@type': 'SoftwareApplication',
          name: 'Angular',
          applicationCategory: 'DeveloperApplication',
          url: 'https://angular.dev',
          sameAs: ['https://en.wikipedia.org/wiki/Angular_(web_framework)', 'https://github.com/angular/angular'],
        },
        primaryImageOfPage: { '@type': 'ImageObject', url: `${SITE_BASE}/assets/og.png`, width: 1280, height: 720 },
        datePublished: date,
        dateModified: date,
        inLanguage: 'en',
        mainEntity: { '@id': `${SITE_PAGE}#list` },
      },
      {
        '@type': 'ItemList',
        '@id': `${SITE_PAGE}#list`,
        name: 'Websites and web apps built with Angular',
        description: `${sites.length} websites and web apps confirmed to be built with Angular, last checked ${date.slice(0, 10)}.`,
        numberOfItems: sites.length,
        itemListOrder: 'https://schema.org/ItemListUnordered',
        itemListElement: sites.map((s, i) => {
          const item = {
            '@type': 'WebSite',
            name: siteName(s),
            url: s.url,
            description: `${siteName(s)} is built with ${angularLabel(s.version)}.`,
          };
          if (s.category && s.category !== 'By Google') item.genre = s.category;
          return { '@type': 'ListItem', position: i + 1, ...(s.slug ? { url: `${SITE_PAGE}/${s.slug}` } : {}), item };
        }),
      },
    ],
  };

  const block = `<script type="application/ld+json">\n${JSON.stringify(jsonLd, null, 2)}\n    </script>`;
  const re = /<script type="application\/ld\+json">[\s\S]*?<\/script>/;
  if (!re.test(html)) throw new Error('No JSON-LD <script> block found in src/index.html');
  return html.replace(re, () => block);
};

const buildRoutes = (sites) => ['/', '/sites', ...sites.filter((s) => s.slug).map((s) => `/sites/${s.slug}`)].join('\n') + '\n';

const buildSitemap = (sites) => {
  const urls = [
    { loc: SITE_PAGE, lastmod: lastChecked(sites) },
    ...sites.filter((s) => s.slug).map((s) => ({ loc: `${SITE_PAGE}/${s.slug}`, lastmod: (s.updated_at || '').slice(0, 10) })),
  ];
  return '<?xml version="1.0" encoding="UTF-8"?>\n'
    + '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n'
    + urls.map((u) => `  <url><loc>${xmlEscape(u.loc)}</loc>${u.lastmod ? `<lastmod>${u.lastmod}</lastmod>` : ''}</url>`).join('\n')
    + '\n</urlset>\n';
};

const buildLlms = (sites) => {
  const lines = sites.map((s) => {
    const page = s.slug ? `${SITE_PAGE}/${s.slug}` : SITE_PAGE;
    const parts = [s.url, s.category, angularLabel(s.version), s.updated_at && `last verified ${s.updated_at.slice(0, 10)}`].filter(Boolean);
    return `- [${siteName(s)}](${page}): ${parts.join(', ')}`;
  });
  return `# Made with Angular

> A curated showcase of real websites and web apps built with the Angular framework. Every listed site is re-checked monthly by an automated browser check that looks for Angular in the live page; sites that stop using Angular are removed. ${sites.length} sites, last checked ${lastChecked(sites)}.

- Full list: ${SITE_PAGE}
- Submit a site: ${SUBMIT_URL}

## Sites

${lines.join('\n')}
`;
};

// ---------------------------------------------------------------------------
// Entry points
// ---------------------------------------------------------------------------

// Writes sites.json (when given a new list or slugs were added) and every derived file.
const writeSiteFiles = (sites, { sitesChanged = false } = {}) => {
  const slugsAdded = ensureSlugs(sites);
  if (sitesChanged || slugsAdded) writeJson(paths.sites, sites);
  writeIfChanged(paths.routes, buildRoutes(sites));
  writeIfChanged(paths.sitemap, buildSitemap(sites));
  writeIfChanged(paths.llms, buildLlms(sites));
  writeIfChanged(paths.indexHtml, buildIndexHtml(fs.readFileSync(paths.indexHtml, 'utf8'), sites));
};

const generate = () => {
  const sites = readJson(paths.sites, []);
  writeSiteFiles(sites);
  console.log(`Generated site files for ${sites.length} sites.`);
};

module.exports = {
  paths, readJson, writeJson, todayUTC, angularLabel, siteName,
  buildIndexHtml, writeSiteFiles, generate,
};

if (require.main === module) generate();
