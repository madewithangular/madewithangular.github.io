import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';

import { SiteComponent } from './site.component';

describe('SiteComponent', () => {
  let component: SiteComponent;
  let fixture: ComponentFixture<SiteComponent>;

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [SiteComponent],
      providers: [provideRouter([])],
    })
    .compileComponents();

    fixture = TestBed.createComponent(SiteComponent);
    component = fixture.componentInstance;
    component.site = {
      name: 'Example',
      slug: 'example',
      category: 'Travel',
      url: 'https://example.com/',
      image: 'example.com.jpg',
      version: '1.8.2',
    };
    fixture.detectChanges();
  });

  it('should create', () => {
    expect(component).toBeTruthy();
  });

  it('labels 1.x versions as AngularJS and links to the site page', () => {
    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('AngularJS v1.8.2');
    expect(el.querySelector('a[href="/sites/example"]')).toBeTruthy();
  });
});
