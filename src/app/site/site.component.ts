import { Component, Input, ChangeDetectionStrategy } from '@angular/core';
import { RouterLink } from '@angular/router';
import { angularLabel } from '../sites';

@Component({
  selector: 'app-site',
  imports: [RouterLink],
  templateUrl: './site.component.html',
  changeDetection: ChangeDetectionStrategy.Eager,
  styleUrl: './site.component.css'
})
export class SiteComponent {
  @Input() site!: {
    name: string;
    slug?: string;
    category: string;
    url: string;
    image: string;
    version: string;
  };

  get label(): string {
    return angularLabel(this.site.version);
  }
}
