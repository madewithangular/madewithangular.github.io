import { Routes } from '@angular/router';
import { SitesComponent } from './sites/sites.component';
import { SiteDetailComponent } from './site-detail/site-detail.component';

export const routes: Routes = [
  {
    path: 'sites',
    component: SitesComponent,
  },
  {
    path: 'sites/:slug',
    component: SiteDetailComponent,
  },
  {
    path: '',
    redirectTo: '/sites',
    pathMatch: 'full',
  },
];
