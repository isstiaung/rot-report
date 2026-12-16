import { siteFixtureSuite } from '@info-diet/core/harness';
import hooks from './hooks';
import def from './site.json';

siteFixtureSuite(import.meta.dirname, def, hooks);
