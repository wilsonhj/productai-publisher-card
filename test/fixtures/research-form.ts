import { initAutomaticComparison } from '../../src/reader/compare.js';

// A fake worksheet research form: the smallest DOM that initAutomaticComparison touches.
export class ResearchNode {
  tag: string;
  children: ResearchNode[] = [];
  attrs: Record<string, string> = {};
  textContent = '';
  className = '';
  target = '';
  rel = '';
  ownerDocument = { createElement: (tag: string): ResearchNode => new ResearchNode(tag) };
  constructor(tag: string) { this.tag = tag; }
  append(...children: ResearchNode[]) { this.children.push(...children); }
  replaceChildren(...children: ResearchNode[]) { this.children = children; }
  setAttribute(name: string, value: string) { this.attrs[name] = value; }
  get childElementCount() { return this.children.length; }
  get descendants(): ResearchNode[] { return this.children.flatMap(child => [child, ...child.descendants]); }
}

export function researchForm(request: typeof fetch, mode = 'fixture') {
  const status = new ResearchNode('p');
  const results = new ResearchNode('div');
  const button = { disabled: false };
  const listeners: Record<string, (event: { preventDefault(): void }) => Promise<void>> = {};
  const form = {
    hidden: true,
    dataset: { cardId: 'scarlett-2i2', mode },
    elements: { prompt: { value: 'Compare sound cards' }, zip: { value: '' } },
    querySelector(selector: string) {
      return selector === '.research-status' ? status : selector === '.research-results' ? results : button;
    },
    addEventListener(type: string, listener: (event: { preventDefault(): void }) => Promise<void>, capture = false) {
      listeners[capture ? type + ':capture' : type] = listener;
    },
  };
  initAutomaticComparison(form, request);
  return {
    form, results, status, button,
    invalidField: () => listeners['invalid:capture']?.({ preventDefault() {} }),
    submit: () => listeners.submit({ preventDefault() {} }),
  };
}
