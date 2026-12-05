// Parse the generated in-browser step code for every action type, so a quoting slip fails here and not in a paid browser.
import { buildStepCode, type PageAction } from '../src/lib/pageTools';
const actions: PageAction[] = [
  { type: 'goto', url: 'https://example.com' }, { type: 'fill', ref: 'f1e1', text: 'a "quoted" name' }, { type: 'click', ref: 'f1e2' },
  { type: 'select', ref: 'f1e3', value: 'Contains' }, { type: 'press', key: 'Enter' }, { type: 'wait', seconds: 3 }, { type: 'observe' }, { type: 'evidence', ref: 'f1e4' },
];
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
for (const a of actions) new AsyncFunction('page', 'context', 'browser', buildStepCode(a, { screenshot: true }));
console.log('step code parses for', actions.length, 'action types');
