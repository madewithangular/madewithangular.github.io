// Checks listed sites for Angular and keeps the app up to date. Runs monthly in the GitHub Action
// (.github/workflows/sites.yml); you normally never run it by hand.
//
//   node bot/check.js [--dry-run] [--report <file>]   check every site, update the app
//   node bot/check.js add <url> [--force]             add a site (--force skips the Angular check)
//   node bot/check.js remove <url>                    remove a site
//
// Per site on a check:
//   Angular       -> updated_at = today, version overwritten when detected, url updated on HTTP redirect
//   not Angular   -> removed along with its screenshot (after a second, longer check)
//                    except sites in bot/overrides.json and sites that land on a login page (kept + reported)
//   inconclusive  -> (blocked, timeout, error) kept unchanged + reported
// Then: today's changelog.json entry, and every derived file via generate.js.

const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const puppeteer = require('puppeteer');
const { paths, readJson, writeJson, todayUTC, writeSiteFiles } = require('./generate');

const USER_AGENT = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const NAV_TIMEOUT_MS = 30000;          // max time for the initial navigation
const DETECT_TIMEOUT_MS = 15000;       // how long to keep polling for Angular markers
const RETRY_DETECT_TIMEOUT_MS = 30000; // longer wait on the second attempt before removing a site
const CONCURRENCY = 4;                 // sites checked in parallel
// Unattended safety net: if a run would remove more than this many sites, something is probably wrong
// (e.g. the runner's IP is being blocked), so nothing is removed and the report says so.
const MAX_REMOVALS = 8;

const ANGULAR = 'angular';
const NOT_ANGULAR = 'not_angular';
const INCONCLUSIVE = 'inconclusive';

// ---------------------------------------------------------------------------
// Dates
// ---------------------------------------------------------------------------

// sites.json: "2026-12-01T00:00:00.000Z"
const todayMidnightISO = () => todayUTC().toISOString();

// changelog.json: "2026-12-01T16:00:00.000Z". 16:00 UTC (like existing entries) so the hero's date
// shows the same calendar day for visitors in the Americas, Europe and most of Asia.
const changelogDateISO = () => {
  const d = todayUTC();
  d.setUTCHours(16);
  return d.toISOString();
};

// ---------------------------------------------------------------------------
// Browser (one shared Chrome per run)
// ---------------------------------------------------------------------------

// Holds the launch *promise* so parallel callers share one Chrome (orphaned Chromes keep Node alive).
let browserPromise = null;

const getBrowser = async () => {
  if (browserPromise) {
    const b = await browserPromise.catch(() => null);
    if (b && b.connected) return b;
  }
  browserPromise = puppeteer.launch({
    headless: true,
    // GitHub's Ubuntu runners don't allow Chrome's sandbox.
    args: process.env.CI ? ['--no-sandbox', '--disable-setuid-sandbox'] : [],
  });
  return browserPromise;
};

const closeBrowser = async () => {
  if (!browserPromise) return;
  const p = browserPromise;
  browserPromise = null;
  const b = await p.catch(() => null);
  if (b) await b.close().catch(() => {});
};

// ---------------------------------------------------------------------------
// Detection
// ---------------------------------------------------------------------------

// Runs inside the page; must be self-contained. Returns { evidence, version } or null.
const detectInPage = () => {
  const q = (s) => document.querySelector(s);

  const versioned = q('[ng-version]');
  if (versioned) return { evidence: 'ng-version', version: versioned.getAttribute('ng-version') };

  if (q('[ng-server-context], [ngh]')) return { evidence: 'ssr-hydration', version: null };

  // Emulated view encapsulation attributes: _nghost-xxx / _ngcontent-xxx
  const all = document.getElementsByTagName('*');
  for (let i = 0; i < all.length; i++) {
    const attrs = all[i].attributes;
    for (let j = 0; j < attrs.length; j++) {
      const n = attrs[j].name;
      if (n.startsWith('_nghost-') || n.startsWith('_ngcontent-')) return { evidence: '_nghost/_ngcontent attr', version: null };
    }
  }

  if (typeof window.getAllAngularRootElements === 'function') return { evidence: 'testability', version: null };

  if (window.angular && window.angular.version) return { evidence: 'angularjs global', version: window.angular.version.full || null };
  if (q('.ng-scope, .ng-binding, [ng-app], [data-ng-app], [ng-controller], [data-ng-controller], [ng-repeat], [data-ng-repeat]')) {
    return { evidence: 'angularjs attrs', version: null };
  }
  if (q('script[src*="angular.js"], script[src*="angular.min.js"]')) return { evidence: 'angularjs script', version: null };

  return null;
};

// Runs inside the page: does this look like a sign-in wall?
const looksLikeLoginPage = () => {
  if (document.querySelector('input[type="password"]')) return true;
  const text = `${location.href} ${document.title}`.toLowerCase();
  return /(log[ -]?in|sign[ -]?in|signin|auth|sso|iniciar|ingresar|acceso)/.test(text);
};

// Raw HTML check (no JS): catches SSR/prerendered markup even when the browser run fails.
const detectInHtml = (html) => {
  if (!html) return null;
  const v = html.match(/\sng-version="([^"]+)"/);
  if (v) return { evidence: 'ng-version (html)', version: v[1] };
  if (/\sng-server-context=/.test(html) || /\sngh="/.test(html)) return { evidence: 'ssr-hydration (html)', version: null };
  if (/\s_nghost-[\w-]+/.test(html) || /\s_ngcontent-[\w-]+/.test(html)) return { evidence: '_nghost/_ngcontent attr (html)', version: null };
  if (/\sng-app(=|\s|>)/.test(html) || /angular(\.min)?\.js/.test(html)) return { evidence: 'angularjs (html)', version: null };
  return null;
};

// Signs that we didn't see the real site (bot wall, challenge, error page).
const looksBlocked = ({ httpStatus, title, bodyTextLength }) => {
  if (httpStatus && (httpStatus === 403 || httpStatus === 429 || httpStatus >= 500)) return `http ${httpStatus}`;
  const t = (title || '').toLowerCase();
  const blockedTitles = ['just a moment', 'attention required', 'access denied', 'are you a robot', 'captcha', 'request rejected', 'forbidden', 'pardon our interruption'];
  if (blockedTitles.some((s) => t.includes(s))) return `blocked title "${title}"`;
  if (bodyTextLength !== undefined && bodyTextLength < 50) return 'near-empty page';
  return null;
};

const fetchHtml = async (url) => {
  try {
    const res = await fetch(url, {
      headers: { 'user-agent': USER_AGENT, accept: 'text/html' },
      redirect: 'follow',
      signal: AbortSignal.timeout(15000),
    });
    return { status: res.status, html: await res.text() };
  } catch (e) {
    return { status: null, html: null };
  }
};

// Returns { status, evidence, version, title, finalUrl, loginPage, reason }.
// finalUrl is the URL after HTTP redirects (not client-side route changes).
const detectAngular = async (url, { detectTimeout = DETECT_TIMEOUT_MS } = {}) => {
  const browser = await getBrowser();
  const page = await browser.newPage();
  let title = '';
  let httpStatus = null;
  let finalUrl = null;
  let navError = null;

  try {
    await page.setUserAgent(USER_AGENT);
    await page.setViewport({ width: 1280, height: 800 });
    page.setDefaultTimeout(NAV_TIMEOUT_MS);
    page.on('dialog', (d) => d.dismiss().catch(() => {})); // alert() would block evaluate forever

    try {
      const res = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: NAV_TIMEOUT_MS });
      if (res) {
        httpStatus = res.status();
        finalUrl = res.url();
      }
    } catch (e) {
      navError = e.message; // the page may still be partially usable
    }

    if (navError && /ERR_NAME_NOT_RESOLVED/.test(navError)) return { status: NOT_ANGULAR, reason: 'domain no longer resolves' };

    // Keep polling until Angular has bootstrapped (or give up).
    await page.waitForFunction(detectInPage, { timeout: detectTimeout, polling: 500 }).catch(() => {});

    let found = null;
    let loginPage = false;
    // A client-side redirect mid-check destroys the JS context; let the new page settle and look again.
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        found = await page.evaluate(detectInPage);
        title = await page.title();
        loginPage = await page.evaluate(looksLikeLoginPage);
        break;
      } catch (e) {
        if (attempt < 2 && /context was destroyed|navigat/i.test(e.message)) {
          await page.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 10000 }).catch(() => {});
          await page.waitForFunction(detectInPage, { timeout: detectTimeout, polling: 500 }).catch(() => {});
          continue;
        }
        navError = navError || e.message;
        break;
      }
    }

    if (found) return { status: ANGULAR, evidence: found.evidence, version: found.version, title, finalUrl };

    const htmlFound = detectInHtml((await fetchHtml(url)).html);
    if (htmlFound) return { status: ANGULAR, evidence: htmlFound.evidence, version: htmlFound.version, title, finalUrl };

    if (navError) return { status: INCONCLUSIVE, reason: `navigation error: ${navError.split('\n')[0]}`, title };

    let bodyTextLength;
    try {
      bodyTextLength = await page.evaluate(() => (document.body ? document.body.innerText.trim().length : 0));
    } catch (_) { /* ignore */ }
    const blocked = looksBlocked({ httpStatus, title, bodyTextLength });
    if (blocked) return { status: INCONCLUSIVE, reason: blocked, title };

    return { status: NOT_ANGULAR, reason: 'no Angular markers in DOM or raw HTML', title, loginPage, finalUrl };
  } catch (e) {
    return { status: INCONCLUSIVE, reason: `error: ${e.message}`, title };
  } finally {
    await page.close().catch(() => {});
  }
};

// Hard cap per attempt so one misbehaving page can't stall the run.
const withDeadline = (promise, ms) => {
  let timer;
  const deadline = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ status: INCONCLUSIVE, reason: `no result within ${ms / 1000}s` }), ms);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
};

// Detect, retrying once with a longer wait before calling something "not Angular".
const detectWithRetry = async (url) => {
  const cap = NAV_TIMEOUT_MS + RETRY_DETECT_TIMEOUT_MS + 45000;
  try {
    const first = await withDeadline(detectAngular(url), cap);
    if (first.status !== NOT_ANGULAR) return first;
    const retry = await withDeadline(detectAngular(url, { detectTimeout: RETRY_DETECT_TIMEOUT_MS }), cap);
    if (retry.status !== NOT_ANGULAR) return retry;
    return { ...retry, loginPage: retry.loginPage || first.loginPage };
  } catch (e) {
    return { status: INCONCLUSIVE, reason: `error: ${e.message}` };
  }
};

// New URL if the site permanently moved (HTTP redirect), else null. Ignores trailing-slash/query-only
// differences and redirects to sign-in/SSO pages.
const redirectedUrl = (originalUrl, finalUrl) => {
  if (!finalUrl) return null;
  let a, b;
  try { a = new URL(originalUrl); b = new URL(finalUrl); } catch (_) { return null; }
  const norm = (u) => `${u.protocol}//${u.hostname}${u.pathname.replace(/\/+$/, '')}`;
  if (norm(a) === norm(b)) return null;
  if (/(log[-_]?in|sign[-_]?in|signin|auth|sso|oauth|account)/i.test(b.hostname + b.pathname)) return null;
  if (!a.search) b.search = '';
  b.hash = a.hash; // fragments aren't sent to the server; keep the original (e.g. #/login)
  return b.toString();
};

const runPool = async (items, worker, concurrency) => {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      await worker(items[i], i);
    }
  }));
};

// ---------------------------------------------------------------------------
// App file updates
// ---------------------------------------------------------------------------

// Adds to today's changelog entry, creating it if needed. `checked` = total sites listed.
const updateChangelog = ({ added = 0, removed = 0, checked }) => {
  const changelog = readJson(paths.changelog, []);
  const date = changelogDateISO();
  let entry = changelog[0] && changelog[0].date === date ? changelog[0] : null;
  if (!entry) {
    entry = { date, added: 0, removed: 0, checked: 0, changed: '' };
    changelog.unshift(entry);
  }
  entry.added += added;
  entry.removed += removed;
  if (checked !== undefined) entry.checked = checked;
  writeJson(paths.changelog, changelog);
  return entry;
};

// Deletes a removed site's screenshot unless another listed site uses it. Returns true if deleted.
const deleteImage = (image, remaining) => {
  if (!image || remaining.some((s) => s.image === image)) return false;
  const p = path.join(paths.images, path.basename(image));
  if (!fs.existsSync(p)) return false;
  fs.unlinkSync(p);
  return true;
};

const takeScreenshot = async (url) => {
  const browser = await getBrowser();
  const page = await browser.newPage();
  try {
    await page.setUserAgent(USER_AGENT);
    await page.setViewport({ width: 1280, height: 720 });
    await page.goto(url, { waitUntil: 'networkidle2', timeout: 60000 });
    const fileName = `${new URL(url).hostname}.jpg`;
    await page.screenshot({ path: path.join(paths.images, fileName) });
    return fileName;
  } finally {
    await page.close().catch(() => {});
  }
};

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

const checkAll = async ({ dryRun = false, reportFile = null } = {}) => {
  const started = Date.now();
  const sites = readJson(paths.sites, []);
  const overrides = readJson(paths.overrides, {});
  const today = todayMidnightISO();

  console.log(`Checking ${sites.length} sites${dryRun ? ' (dry run, nothing will be written)' : ''}...\n`);

  const results = new Array(sites.length);
  let done = 0;
  try {
    await runPool(sites, async (site, i) => {
      const r = await detectWithRetry(site.url);
      results[i] = r;
      done++;
      const detail = r.status === ANGULAR ? `${r.evidence}${r.version ? `, v${r.version}` : ''}` : r.reason;
      console.log(`[${done}/${sites.length}] ${r.status.padEnd(12)} ${site.url} (${detail})`);
    }, CONCURRENCY);
  } finally {
    await closeBrowser();
  }

  const kept = [];
  const toRemove = [];
  const report = { keptOverride: [], keptLogin: [], inconclusive: [], versionChanged: [], versionSuspicious: [], urlChanged: [], duplicates: [] };
  const major = (v) => parseInt(String(v || '').split('.')[0], 10) || 0;
  const sameUrl = (a, b) => a.replace(/\/+$/, '').toLowerCase() === b.replace(/\/+$/, '').toLowerCase();
  const movedTo = sites.map((s, i) => (results[i].status === ANGULAR ? redirectedUrl(s.url, results[i].finalUrl) : null));

  sites.forEach((site, i) => {
    const r = results[i];
    if (r.status === ANGULAR) {
      site.updated_at = today;
      if (r.version && r.version !== site.version) {
        // Angular 2+ recorded but only AngularJS seen: almost always a hybrid app, not a downgrade.
        if (major(site.version) >= 2 && major(r.version) === 1) {
          report.versionSuspicious.push(`${site.name}: recorded ${site.version}, only AngularJS ${r.version} seen; kept ${site.version}`);
        } else {
          report.versionChanged.push(`${site.name}: ${site.version || '(none)'} → ${r.version}`);
          site.version = r.version;
        }
      }
      const moved = movedTo[i];
      if (moved) {
        const other = sites.find((s, j) => j !== i && (sameUrl(s.url, moved) || (movedTo[j] && sameUrl(movedTo[j], moved))));
        if (other) {
          report.duplicates.push(`${site.name} (${site.url}) now redirects to ${moved}, same as ${other.name}; URL left unchanged, consider removing one`);
        } else {
          report.urlChanged.push(`${site.name}: ${site.url} → ${moved}`);
          site.url = moved;
        }
      }
      kept.push(site);
    } else if (r.status === INCONCLUSIVE) {
      report.inconclusive.push(`${site.name} ${site.url} (${r.reason})`);
      kept.push(site);
    } else if (overrides[site.url]) {
      report.keptOverride.push(`${site.name} ${site.url} (${overrides[site.url].reason || 'override'})`);
      kept.push(site);
    } else if (r.loginPage) {
      report.keptLogin.push(`${site.name} ${site.url}`);
      kept.push(site);
    } else {
      toRemove.push({ site, reason: r.reason });
    }
  });

  // Safety net for unattended runs.
  const tooMany = toRemove.length > MAX_REMOVALS;
  const removed = tooMany ? [] : toRemove;
  const finalSites = tooMany ? sites : kept;

  let entry = null;
  if (!dryRun) {
    writeSiteFiles(finalSites, { sitesChanged: true });
    removed.forEach((r) => { r.imageDeleted = deleteImage(r.site.image, finalSites); });
    entry = updateChangelog({ removed: removed.length, checked: finalSites.length });
  }

  // ---- Report (Markdown, also used as the GitHub issue body) ----
  const out = [];
  const section = (heading, lines) => {
    if (!lines.length) return;
    out.push(`\n### ${heading} (${lines.length})\n`);
    lines.forEach((l) => out.push(`- ${l}`));
  };

  out.push(`## Site check ${today.slice(0, 10)}${dryRun ? ' (dry run)' : ''}`);
  out.push(`\n${finalSites.length} sites listed · ${removed.length} removed · ${report.inconclusive.length} couldn't be checked · ${Math.round((Date.now() - started) / 1000)}s`);
  if (tooMany) {
    out.push(`\n> **Nothing was removed.** ${toRemove.length} sites looked like they're no longer Angular, more than the limit of ${MAX_REMOVALS} per run, which usually means the checker was blocked rather than that the sites changed. Review the list below and remove any that really moved off Angular with \`node bot/check.js remove <url>\`.`);
    section('Would have removed', toRemove.map(({ site, reason }) => `${site.name} ${site.url} (${reason})`));
  }
  section('Removed: no longer made with Angular', removed.map(({ site, reason, imageDeleted }) =>
    `${site.name} ${site.url} (${reason})${dryRun ? '' : imageDeleted ? '; screenshot deleted' : ''}`));
  section('Needs a look: landed on a login page with no Angular. Add to `bot/overrides.json` to keep for good, or remove with `node bot/check.js remove <url>`', report.keptLogin);
  section('Duplicates after redirect', report.duplicates);
  section("Kept, couldn't be checked (blocked, timeout or error)", report.inconclusive);
  section('Kept via bot/overrides.json', report.keptOverride);
  section('Version not updated (looks wrong)', report.versionSuspicious);
  section('Version updated', report.versionChanged);
  section('URL updated (redirect)', report.urlChanged);
  if (entry) out.push(`\nChangelog: added ${entry.added}, removed ${entry.removed}, checked ${entry.checked}.`);

  const text = out.join('\n') + '\n';
  console.log(`\n${text}`);
  if (reportFile) fs.writeFileSync(reportFile, text, 'utf8');
};

const addSite = async (url, { force = false } = {}) => {
  let version = 'Unknown';
  try {
    if (!force) {
      const r = await detectAngular(url);
      if (r.status !== ANGULAR) {
        console.log(r.status === INCONCLUSIVE
          ? `Couldn't check (${r.reason}). If you know it's Angular, re-run with --force.`
          : 'Not made with Angular. Not added.');
        return;
      }
      version = r.version || 'Unknown';
      console.log(`Angular detected via ${r.evidence}${r.version ? ` (v${r.version})` : ''}.`);
    }
    const image = await takeScreenshot(url);
    const today = todayMidnightISO();
    const sites = readJson(paths.sites, []);
    sites.unshift({
      created_at: today,
      category: '', // https://support.google.com/googleplay/android-developer/answer/9859673?hl=en#zippy=%2Capps
      image,
      name: '',
      submitter: 'lalithpolepeddi',
      updated_at: today,
      url,
      version,
    });
    writeSiteFiles(sites, { sitesChanged: true });
    updateChangelog({ added: 1 });
    console.log(`Added ${url} with screenshot src/assets/img/${image}.`);
    console.log('Fill in its "name" and "category" in sites.json. Its page is created automatically once it has a name.');
  } finally {
    await closeBrowser();
  }
};

const removeSite = (url) => {
  const sites = readJson(paths.sites, []);
  const site = sites.find((s) => s.url === url);
  if (!site) {
    console.error(`${url} is not in sites.json`);
    process.exitCode = 1;
    return;
  }
  const kept = sites.filter((s) => s !== site);
  writeSiteFiles(kept, { sitesChanged: true });
  const imageDeleted = deleteImage(site.image, kept);
  updateChangelog({ removed: 1 });
  console.log(`Removed ${site.name} (${url})${imageDeleted ? `, deleted src/assets/img/${site.image}` : ''}.`);
};

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

if (require.main === module) {
  const args = process.argv.slice(2);
  const flag = (name) => args.includes(name);
  const value = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : null);
  const [command, url] = args;

  const run = async () => {
    if (command === 'add' && url) return addSite(url, { force: flag('--force') });
    if (command === 'remove' && url) return removeSite(url);
    if (!command || command.startsWith('--')) return checkAll({ dryRun: flag('--dry-run'), reportFile: value('--report') });
    console.error('Usage: node bot/check.js [--dry-run] [--report <file>] | add <url> [--force] | remove <url>');
    process.exitCode = 1;
  };
  run().catch((e) => { console.error(e); process.exitCode = 1; });
}

module.exports = { detectAngular, checkAll, addSite, removeSite };
