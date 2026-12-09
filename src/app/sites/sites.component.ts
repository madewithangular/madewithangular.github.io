import { Component, inject, ChangeDetectionStrategy } from '@angular/core';
import { Title } from '@angular/platform-browser';
import { HeaderComponent } from '../header/header.component';
import { FooterComponent } from '../footer/footer.component';
import { SitesHeroComponent } from '../sites-hero/sites-hero.component';
import { SiteListComponent } from '../site-list/site-list.component';

// Keep in sync with <title> in src/index.html.
const LIST_TITLE = 'Websites Built with Angular: Real-World Examples | Made with Angular';

@Component({
  selector: 'app-sites',
  imports: [
    HeaderComponent,
    SitesHeroComponent,
    SiteListComponent,
    FooterComponent,
  ],
  templateUrl: './sites.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './sites.component.css'
})
export class SitesComponent {
  constructor() {
    inject(Title).setTitle(LIST_TITLE);
  }
}
