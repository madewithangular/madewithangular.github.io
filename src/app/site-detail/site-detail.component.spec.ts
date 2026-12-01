import { TestBed } from '@angular/core/testing';
import { provideRouter, Router } from '@angular/router';
import { RouterTestingHarness } from '@angular/router/testing';
import { Title } from '@angular/platform-browser';

import { SiteDetailComponent } from './site-detail.component';
import { sites } from '../sites';

describe('SiteDetailComponent', () => {
  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [provideRouter([{ path: 'sites/:slug', component: SiteDetailComponent }])],
    });
  });

  it('answers the question for a listed site and sets the page title', async () => {
    const site = sites.find((s) => s.slug)!;
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl(`/sites/${site.slug}`);

    const el = harness.routeNativeElement as HTMLElement;
    expect(el.querySelector('h1')?.textContent).toContain(`Is ${site.name} built with Angular?`);
    expect(el.textContent).toContain(`Yes. ${site.name}`);
    expect(TestBed.inject(Title).getTitle()).toContain(site.name);
  });

  it('shows "not found" for an unknown slug', async () => {
    const harness = await RouterTestingHarness.create();
    await harness.navigateByUrl('/sites/does-not-exist');
    expect((harness.routeNativeElement as HTMLElement).textContent).toContain('Site not found');
    expect(TestBed.inject(Router).url).toBe('/sites/does-not-exist');
  });
});
