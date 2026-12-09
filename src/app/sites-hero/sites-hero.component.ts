import { Component, ChangeDetectionStrategy } from '@angular/core';
import { DatePipe } from '@angular/common';
import changelogData from '../../../changelog.json';
import { sites } from '../sites';

// Well-known names to mention in the intro, in order of preference. Only ones still listed are shown,
// so removing a site from sites.json never leaves a stale name in the copy.
const NOTABLE = [
  { name: 'Google Cloud console', label: 'Google Cloud' },
  { name: 'Citibank', label: 'Citi' },
  { name: 'Delta Air Lines', label: 'Delta' },
  { name: 'Ryanair', label: 'Ryanair' },
  { name: 'UPS Tracking', label: 'UPS' },
  { name: 'Capital One', label: 'Capital One' },
  { name: 'Adobe Fonts', label: 'Adobe Fonts' },
];

@Component({
  selector: 'app-sites-hero',
  imports: [DatePipe],
  templateUrl: './sites-hero.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './sites-hero.component.css'
})
export class SitesHeroComponent {
  status = changelogData[0];
  count = sites.length;
  notable = NOTABLE.filter((n) => sites.some((s) => s.name === n.name)).slice(0, 4).map((n) => n.label);

  get notableText(): string {
    const n = this.notable;
    return n.length > 1 ? `${n.slice(0, -1).join(', ')} and ${n[n.length - 1]}` : n.join('');
  }
}
