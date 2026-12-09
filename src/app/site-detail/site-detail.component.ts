import { Component, DestroyRef, inject, ChangeDetectionStrategy } from '@angular/core';
import { DatePipe, DOCUMENT } from '@angular/common';
import { ActivatedRoute, RouterLink } from '@angular/router';
import { Meta, Title } from '@angular/platform-browser';
import { HeaderComponent } from '../header/header.component';
import { FooterComponent } from '../footer/footer.component';
import { Site, sites, angularLabel } from '../sites';

const SITE_PAGE = 'https://www.madewithangular.com/sites';

// Page for one listed site (/sites/:slug). Prerendered from routes.txt, which the bot regenerates
// from sites.json. Sets its own title, description, canonical, social tags and JSON-LD; restores the
// list page's versions when navigating away.
@Component({
  selector: 'app-site-detail',
  imports: [DatePipe, RouterLink, HeaderComponent, FooterComponent],
  changeDetection: ChangeDetectionStrategy.Eager,
  templateUrl: './site-detail.component.html',
})
export class SiteDetailComponent {
  private title = inject(Title);
  private meta = inject(Meta);
  private doc = inject(DOCUMENT);

  site: Site | undefined;
  label = '';
  related: Site[] = [];

  // Snapshot of the head as the list page had it, restored on destroy.
  private original = {
    title: this.title.getTitle(),
    canonical: this.doc.querySelector('link[rel="canonical"]')?.getAttribute('href') ?? '',
    jsonLd: this.doc.querySelector('script[type="application/ld+json"]')?.textContent ?? '',
    tags: ['name="description"', 'property="og:title"', 'property="og:description"', 'property="og:url"', 'name="twitter:title"', 'name="twitter:description"']
      .map((sel) => ({ sel, content: this.meta.getTag(sel)?.content ?? '' })),
  };

  constructor() {
    inject(ActivatedRoute).paramMap.subscribe((params) => this.load(params.get('slug')));
    inject(DestroyRef).onDestroy(() => this.restoreHead());
  }

  hostname(url: string): string {
    try { return new URL(url).hostname.replace(/^www\./, ''); } catch { return url; }
  }

  private load(slug: string | null) {
    this.site = sites.find((s) => s.slug === slug);
    if (!this.site) {
      this.title.setTitle('Site not found | Made with Angular');
      this.meta.updateTag({ name: 'robots', content: 'noindex' });
      return;
    }
    const s = this.site;
    this.label = angularLabel(s.version);
    this.related = sites.filter((o) => o !== s && o.slug && o.category === s.category).slice(0, 6);
    this.setHead(s);
  }

  private setHead(s: Site) {
    const url = `${SITE_PAGE}/${s.slug}`;
    const verified = new Date(s.updated_at).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
    const title = `Is ${s.name} built with Angular? Yes, ${this.label} | Made with Angular`;
    const description = `${s.name} (${this.hostname(s.url)}) is built with ${this.label}, verified ${verified}. Made with Angular re-checks every listed site each month.`;

    this.title.setTitle(title);
    this.meta.updateTag({ name: 'description', content: description });
    this.meta.updateTag({ property: 'og:title', content: title });
    this.meta.updateTag({ property: 'og:description', content: description });
    this.meta.updateTag({ property: 'og:url', content: url });
    this.meta.updateTag({ name: 'twitter:title', content: title });
    this.meta.updateTag({ name: 'twitter:description', content: description });
    this.doc.querySelector('link[rel="canonical"]')?.setAttribute('href', url);

    const ld = this.doc.querySelector('script[type="application/ld+json"]');
    if (ld) {
      ld.textContent = JSON.stringify({
        '@context': 'https://schema.org',
        '@graph': [
          {
            '@type': 'WebPage',
            '@id': `${url}#webpage`,
            url,
            name: title,
            description,
            dateModified: s.updated_at,
            isPartOf: { '@id': 'https://www.madewithangular.com/#website' },
            about: { '@id': `${url}#site` },
            breadcrumb: {
              '@type': 'BreadcrumbList',
              itemListElement: [
                { '@type': 'ListItem', position: 1, name: 'Websites built with Angular', item: SITE_PAGE },
                { '@type': 'ListItem', position: 2, name: s.name, item: url },
              ],
            },
          },
          {
            '@type': 'WebSite',
            '@id': `${url}#site`,
            name: s.name,
            url: s.url,
            ...(s.category && s.category !== 'By Google' ? { genre: s.category } : {}),
            description: `${s.name} is built with ${this.label}.`,
          },
        ],
      }, null, 2);
    }
  }

  private restoreHead() {
    const o = this.original;
    this.title.setTitle(o.title);
    o.tags.forEach(({ sel, content }) => this.meta.getTag(sel)?.setAttribute('content', content));
    this.meta.removeTag('name="robots"');
    this.meta.addTag({ name: 'robots', content: 'index, follow, max-image-preview:large, max-snippet:-1' });
    this.doc.querySelector('link[rel="canonical"]')?.setAttribute('href', o.canonical);
    const ld = this.doc.querySelector('script[type="application/ld+json"]');
    if (ld) ld.textContent = o.jsonLd;
  }
}
