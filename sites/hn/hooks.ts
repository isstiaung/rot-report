import type { SiteHooks } from '@info-diet/core';

/**
 * A story's author sits in the row after the story (`tr.athing` + subtext row), a comment's inside the comment.
 * One `site.json` extractor can't do both (no fallback list in the spec), so stories get their author here.
 */
const hooks: Partial<SiteHooks> = {
  item(item, el, ctx) {
    if (!item.author && !el.classList.contains('comtr')) {
      const author = ctx.extract({ from: 'next_sibling', selector: ".subtext a[href^='user?id=']", attr: 'href', regex: 'id=([^&#]+)' }, el);
      if (author) item.author = author;
    }
    return item;
  },
};

export default hooks;
